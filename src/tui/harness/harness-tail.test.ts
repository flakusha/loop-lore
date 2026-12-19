// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Unit tests for the read-only SSE tail pane. */
import { afterEach, describe, expect, it, } from "bun:test";
import { formatTailJobs, formatTailRun, HarnessTail, setTailFetch, } from "./harness-tail";

const realFetch = globalThis.fetch;

function streamResponse(chunks: readonly string[], status = 200,): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller,) {
      const enc = new TextEncoder();
      for (const chunk of chunks) { controller.enqueue(enc.encode(chunk,),); }
      controller.close();
    },
  },);

  return new Response(body, { status, },);
}

async function tick(ms = 10,): Promise<void> {
  await new Promise((resolve,) => setTimeout(resolve, ms,));
}

afterEach(() => {
  setTailFetch((url, init,) => globalThis.fetch(url, init,));
  globalThis.fetch = realFetch;
},);

describe("formatTailRun", () => {
  it("formats run event compactly", () => {
    expect(formatTailRun({ profile: "omp-main", result: "ok", task: "do thing", },),).toBe(
      "[run] omp-main ok do thing",
    );
  });
});

describe("formatTailJobs", () => {
  it("formats jobs count", () => {
    expect(formatTailJobs({ items: [{ id: "j1", }, { id: "j2", },], },),).toBe("[jobs] 2 pending",);
  });
});

describe("HarnessTail", () => {
  it("connects and renders run/jobs events", async () => {
    setTailFetch(async () =>
      streamResponse([
        "event: run\n",
        'data: {"profile":"omp-main","result":"ok","task":"ship it","runId":"r1"}\n',
        "\n",
        "event: jobs\n",
        'data: {"items":[{"id":"j1"}]}\n',
        "\n",
      ],)
    );

    const pane = new HarnessTail(() => undefined);
    await pane.load("tok",);
    await tick();

    expect(pane.loadError(),).toBeNull();
    expect(pane.getItems(),).toEqual(["[run] omp-main ok ship it", "[jobs] 1 pending",],);
    const rows = pane.render(80, false,).join("\n",);
    expect(rows,).toContain("Tail",);
    expect(rows,).toContain("[run] omp-main ok ship it",);
    expect(rows,).toContain("[jobs] 1 pending",);
  });

  it("marks a server-closed stream as disconnected instead of stopping silently", async () => {
    setTailFetch(async () =>
      streamResponse([
        "event: run\n",
        'data: {"profile":"omp-main","result":"ok","task":"ship it"}\n',
        "\n",
      ],)
    );

    const pane = new HarnessTail(() => undefined);
    await pane.load("tok",);
    await tick();

    const rows = pane.render(80, false,).join("\n",);
    expect(rows,).toContain("[run] omp-main ok ship it",);
    expect(rows,).toContain("disconnected",);
  });

  it("surfaces 403 as unavailable", async () => {
    setTailFetch(async () => new Response("forbidden", { status: 403, },));
    const pane = new HarnessTail(() => undefined);
    await pane.load("tok",);

    expect(pane.hasItems(),).toBe(false,);
    expect(pane.loadError(),).toBe("admin only",);
  });

  it("surfaces 503 as unavailable", async () => {
    setTailFetch(async () => new Response("nope", { status: 503, },));
    const pane = new HarnessTail(() => undefined);
    await pane.load("tok",);

    expect(pane.loadError(),).toBe("harness runtime not composed",);
  });

  it("ignores keepalive comments and malformed payloads", async () => {
    setTailFetch(async () =>
      streamResponse([
        ": keepalive\n",
        "\n",
        "event: run\n",
        "data: {not json}\n",
        "\n",
        "event: run\n",
        'data: {"profile":"p","result":"ok","task":"t"}\n',
        "\n",
      ],)
    );

    const pane = new HarnessTail(() => undefined);
    await pane.load(undefined,);
    await tick();

    expect(pane.getItems(),).toEqual(["[run] p ok t",],);
  });

  it("stop aborts without throwing", async () => {
    setTailFetch((_url, init,) =>
      new Promise<Response>((_resolve, reject,) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError",),),);
      },)
    );

    const pane = new HarnessTail(() => undefined);
    const p = pane.load("tok",);
    pane.stop();
    await p;
    await tick();

    expect(pane.loadError(),).toBeNull();
    expect(pane.getItems(),).toEqual([],);
  });

  it("caps an unterminated line, drops the frame and releases the reader", async () => {
    let signal: AbortSignal | undefined;
    let released = false;
    let renders = 0;
    setTailFetch((_url, init,) => {
      signal = init?.signal ?? undefined;
      const body = new ReadableStream<Uint8Array>({
        start(controller,) {
          controller.enqueue(new TextEncoder().encode("x".repeat(64 * 1024 + 1,),),);
          controller.close();
        },
      },);

      const getReader = body.getReader.bind(body,);
      Object.defineProperty(body, "getReader", {
        value: () => {
          const reader = getReader();
          const releaseLock = reader.releaseLock.bind(reader,);
          reader.releaseLock = () => {
            released = true;
            releaseLock();
          };

          return reader;
        },
      },);

      return Promise.resolve(new Response(body,),);
    },);

    const pane = new HarnessTail(() => {
      renders++;
    },);

    await pane.load("tok",);
    await tick();

    expect(pane.loadError(),).toBe("stream unavailable",);
    expect(pane.getItems(),).toEqual([],);
    expect(signal?.aborted,).toBe(true,);
    expect(released,).toBe(true,);
    expect(renders,).toBeGreaterThanOrEqual(2,);
  });

  it("caps pending data lines when the blank terminator never arrives", async () => {
    let signal: AbortSignal | undefined;
    setTailFetch((_url, init,) => {
      signal = init?.signal ?? undefined;
      const chunks = [
        "event: run\n",
        ...Array.from({ length: 65, }, () => 'data: {"profile":"p","result":"ok","task":"t"}\n',),
        "\n", // must never dispatch: the frame overflowed
      ];

      return Promise.resolve(streamResponse(chunks,),);
    },);

    const pane = new HarnessTail(() => undefined);
    await pane.load("tok",);
    await tick();

    expect(pane.loadError(),).toBe("stream unavailable",);
    expect(pane.getItems(),).toEqual([],);
    expect(signal?.aborted,).toBe(true,);
  });
});
