// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";

import { until, } from "../test-support";
import {
  dispatchFrame,
  openChatStream,
  openSendStream,
  type StreamCallbacks,
  streamText,
  toolCallSummary,
} from "./stream";
import { applyStreamRow, } from "./stream-row";
import type { ChatHost, } from "./types";

/** Bun augments fetch with `preconnect`; a plain stub needs this cast. */
function asFetch(respond: () => Promise<Response>,): typeof fetch {
  return respond as unknown as typeof fetch;
}

/** Collector with a promise that resolves on either terminal event. */
function collector(): StreamCallbacks & { updates: string[]; settled: Promise<string> } {
  const updates: string[] = [];
  const { promise, resolve, } = Promise.withResolvers<string>();
  return {
    updates,
    settled: promise,
    onUpdate(content,) {
      updates.push(content,);
    },
    onDone() {
      resolve("done",);
    },
    onError(message,) {
      resolve(`error: ${message}`,);
    },
  };
}

/** SSE Response from a list of raw frames. */
function sseResponse(frames: string[],): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller,) {
        for (const frame of frames) { controller.enqueue(encoder.encode(`${frame}\n\n`,),); }
        controller.close();
      },
    },),
    { status: 200, headers: { "Content-Type": "text/event-stream", }, },
  );
}

describe("streamText", () => {
  it("strips tags, decodes entities and keeps block boundaries", () => {
    expect(
      streamText("<p>Hello &amp; &lt;world&gt; &quot;q&quot;</p><br>next",),
    ).toBe('Hello & <world> "q"\n\nnext',);
  });
});

describe("dispatchFrame", () => {
  it("routes update and terminal frames", () => {
    const cb = collector();
    expect(dispatchFrame("event: stream-update\ndata: <p>one</p>", cb,),).toBe(false,);
    expect(dispatchFrame(": keepalive", cb,),).toBe(false,);
    expect(dispatchFrame("event: stream-done\ndata: {}", cb,),).toBe(true,);
    expect(cb.updates,).toEqual(["one",],);
  });

  it("passes markdown payloads through verbatim in markdown mode", () => {
    const cb = collector();
    expect(dispatchFrame("event: stream-update\ndata: **bold** stay", cb, true,),).toBe(false,);
    expect(cb.updates,).toEqual(["**bold** stay",],);
  });

  it("strips a rendered-bubble fallback even in markdown mode", () => {
    const cb = collector();
    dispatchFrame(
      'event: stream-update\ndata: <div class="message assistant"><p>hi</p></div>',
      cb,
      true,
    );

    expect(cb.updates,).toEqual(["hi",],);
  });

  it("still summarises tool_call payloads in markdown mode", () => {
    const summaries: string[] = [];
    const cb = { ...collector(), onToolCall: (summary: string,) => summaries.push(summary,), };
    dispatchFrame(
      "event: tool_call\ndata: <details><summary>Call <code>ls</code></summary></details>",
      cb,
      true,
    );

    expect(summaries,).toEqual(["Call ls",],);
  });

  it("routes stream-thinking to onThinking without replacing the assistant row", () => {
    const cb = collector();
    const thinking: string[] = [];
    const withThinking = { ...cb, onThinking: (content: string,) => thinking.push(content,), };
    dispatchFrame("event: stream-update\ndata: **Hello**", withThinking, true,);
    dispatchFrame("event: stream-thinking\ndata: hmm thought", withThinking, true,);
    dispatchFrame("event: stream-update\ndata: **Hello** world", withThinking, true,);

    expect(cb.updates,).toEqual(["**Hello**", "**Hello** world",],);
    expect(thinking,).toEqual(["hmm thought",],);
  });

  it("strips thinking payloads as HTML outside markdown mode", () => {
    const thinking: string[] = [];
    const cb = { ...collector(), onThinking: (content: string,) => thinking.push(content,), };
    dispatchFrame("event: stream-thinking\ndata: <p>hmm</p>", cb,);

    expect(thinking,).toEqual(["hmm",],);
  });

  it("reports stream-error with its payload", () => {
    const cb = collector();
    expect(dispatchFrame("event: stream-error\ndata: boom", cb,),).toBe(true,);
    expect(cb.settled,).resolves.toBe("error: boom",);
  });
});

describe("openChatStream", () => {
  it("sends the bearer header and renders live update frames", async () => {
    let url = "";
    let headers: HeadersInit | undefined;
    const cb = collector();
    openChatStream({
      chatId: "chat/1",
      sessionToken: "tok",
      callbacks: cb,
      fetchFn: async (input, init,) => {
        url = String(input,);
        headers = init?.headers;
        return sseResponse([
          "event: stream-update\ndata: <p>first</p>",
          "event: stream-done\ndata: {}",
        ],);
      },
    },);

    expect(await cb.settled,).toBe("done",);
    expect(url,).toMatch(/\/api\/v1\/generation\/stream\/chat%2F1\?format=md$/,);
    expect((headers as Record<string, string>).Authorization,).toBe("Bearer tok",);
    expect(cb.updates,).toEqual(["first",],);
  });

  it("switches to markdown mode on the acceptance marker", async () => {
    const modes: ("markdown" | "html")[] = [];
    const cb = collector();
    openChatStream({
      chatId: "chat-1",
      callbacks: {
        ...cb,
        onFormat: (mode,) => modes.push(mode,),
      },
      fetchFn: async () =>
        sseResponse([
          "retry: 3000",
          ": format markdown",
          "event: stream-update\ndata: **bold** stay",
          "event: stream-done\ndata: {}",
        ],),
    },);

    expect(await cb.settled,).toBe("done",);
    expect(modes,).toEqual(["markdown",],);
    expect(cb.updates,).toEqual(["**bold** stay",],);
  });

  it("detects the marker when the whole head arrives in one chunk", async () => {
    const modes: ("markdown" | "html")[] = [];
    const cb = collector();
    const encoder = new TextEncoder();
    const response = new Response(
      new ReadableStream({
        start(controller,) {
          // One enqueue carries retry + marker + first frames together; the
          // splitter must still surface the comment line to the detector.
          controller.enqueue(
            encoder.encode(
              "retry: 3000\n\n: format markdown\n\nevent: stream-update\ndata: **md**\n\nevent: stream-done\ndata: {}\n\n",
            ),
          );

          controller.close();
        },
      },),
      { status: 200, },
    );

    openChatStream({
      chatId: "chat-1",
      callbacks: { ...cb, onFormat: (mode,) => modes.push(mode,), },
      fetchFn: async () => response,
    },);

    expect(await cb.settled,).toBe("done",);
    expect(modes,).toEqual(["markdown",],);
    expect(cb.updates,).toEqual(["**md**",],);
  });

  it("keeps the HTML path when the marker is never seen", async () => {
    const modes: ("markdown" | "html")[] = [];
    const cb = collector();
    openChatStream({
      chatId: "chat-1",
      callbacks: { ...cb, onFormat: (mode,) => modes.push(mode,), },
      fetchFn: async () =>
        sseResponse([
          "event: stream-update\ndata: <p>hi</p>",
          "event: stream-done\ndata: {}",
        ],),
    },);

    expect(await cb.settled,).toBe("done",);
    expect(modes,).toEqual([],);
    expect(cb.updates,).toEqual(["hi",],);
  });

  it("ignores comment lines other than the acceptance marker", async () => {
    const modes: ("markdown" | "html")[] = [];
    const cb = collector();
    openChatStream({
      chatId: "chat-1",
      callbacks: { ...cb, onFormat: (mode,) => modes.push(mode,), },
      fetchFn: async () =>
        sseResponse([
          ": keepalive",
          ": format xml",
          "event: stream-update\ndata: <p>hi</p>",
          "event: stream-done\ndata: {}",
        ],),
    },);

    expect(await cb.settled,).toBe("done",);
    expect(modes,).toEqual([],);
    expect(cb.updates,).toEqual(["hi",],);
  });

  it("re-evaluates the marker per connection on reconnect", async () => {
    let call = 0;
    const modes: ("markdown" | "html")[] = [];
    const cb = collector();
    openChatStream({
      chatId: "chat-1",
      callbacks: { ...cb, onFormat: (mode,) => modes.push(mode,), },
      reconnectDelayMs: 0,
      fetchFn: async () => {
        call++;
        return call === 1
          ? sseResponse([
            ": format markdown",
            "event: stream-update\ndata: **md**",
          ],)
          : sseResponse(["event: stream-update\ndata: <p>back to html</p>", "event: stream-done\ndata: {}",],);
      },
    },);

    expect(await cb.settled,).toBe("done",);
    expect(modes,).toEqual(["markdown", "html",],);
    expect(cb.updates,).toEqual(["**md**", "back to html",],);
  });

  it("switches over mid-stream without duplicating the live row", async () => {
    const modes: ("markdown" | "html")[] = [];
    const cb = collector();
    openChatStream({
      chatId: "chat-1",
      callbacks: { ...cb, onFormat: (mode,) => modes.push(mode,), },
      fetchFn: async () =>
        sseResponse([
          "event: stream-update\ndata: <p>first html</p>",
          ": format markdown",
          "event: stream-update\ndata: **bold**",
          "event: stream-done\ndata: {}",
        ],),
    },);

    expect(await cb.settled,).toBe("done",);
    expect(modes,).toEqual(["markdown",],);
    expect(cb.updates,).toEqual(["first html", "**bold**",],);
  });

  it("falls back to onError on a non-ok response", async () => {
    const cb = collector();
    openChatStream({
      chatId: "chat-1",
      callbacks: cb,
      fetchFn: async () => new Response("nope", { status: 404, },),
    },);

    expect(await cb.settled,).toBe("error: HTTP 404",);
    expect(cb.updates,).toEqual([],);
  });

  it("reassembles a frame split across reads", async () => {
    const encoder = new TextEncoder();
    const cb = collector();
    const response = new Response(
      new ReadableStream({
        start(controller,) {
          controller.enqueue(encoder.encode("event: stream-update\ndata: par",),);
          controller.enqueue(encoder.encode("tial\n\n",),);
          controller.enqueue(encoder.encode("event: stream-done\ndata: {}\n\n",),);
          controller.close();
        },
      },),
      { status: 200, },
    );

    openChatStream({ chatId: "chat-1", callbacks: cb, fetchFn: async () => response, },);
    expect(await cb.settled,).toBe("done",);
    expect(cb.updates,).toEqual(["partial",],);
  });

  // A dropped SSE body used to end the stream silently; the terminal events
  // are the only completion signal, so a bare end must reconnect and replay
  // from the last event id the server accepted.
  it("reconnects on a dropped stream and resends the last event id", async () => {
    const sent: (Record<string, string> | undefined)[] = [];
    let call = 0;
    const cb = collector();
    openChatStream({
      chatId: "chat-1",
      callbacks: cb,
      reconnectDelayMs: 0,
      fetchFn: async (_input, init,) => {
        sent.push(init?.headers as Record<string, string> | undefined,);
        call++;
        return call === 1
          ? sseResponse(["event: stream-update\ndata: <p>first</p>",],)
          : sseResponse(["event: stream-done\ndata: {}",],);
      },
    },);

    expect(await cb.settled,).toBe("done",);
    expect(sent[0]?.["Last-Event-ID"],).toBeUndefined();
    expect(sent[1]?.["Last-Event-ID"],).toBe("1",);
  });

  it("reports one error after the reconnect budget is spent", async () => {
    let calls = 0;
    const cb = collector();
    openChatStream({
      chatId: "chat-1",
      callbacks: cb,
      reconnectDelayMs: 0,
      fetchFn: async () => {
        calls++;
        return sseResponse([],);
      },
    },);

    expect(await cb.settled,).toBe("error: generation stream disconnected",);
    // The first try plus three reconnects.
    expect(calls,).toBe(4,);
  });

  it("summarises tool_call events as one line", async () => {
    const tools: string[] = [];
    const cb = collector();
    openChatStream({
      chatId: "chat-1",
      callbacks: { ...cb, onToolCall: (summary,) => tools.push(summary,), },
      fetchFn: async () =>
        sseResponse([
          `event: tool_call\ndata: <details><summary>Call <code>read_file</code></summary><pre>{"path": "src/a.ts"}</pre></details>`,
          "event: stream-done\ndata: {}",
        ],),
    },);

    expect(await cb.settled,).toBe("done",);
    expect(tools,).toHaveLength(1,);
    expect(tools[0],).toStartWith("Call read_file",);
    expect(tools[0],).toContain("src/a.ts",);
    expect(tools[0],).not.toContain("\n",);
  });
});

describe("applyStreamRow", () => {
  it("appends one cyan-markup row and returns its index", () => {
    const lines = ["existing",];
    expect(applyStreamRow(null, lines, "hello",),).toBe(1,);
    expect(lines,).toEqual(["existing", "{cyan-fg}hello{/cyan-fg}",],);
  });

  it("escapes braces in streamed content", () => {
    const lines: string[] = [];
    applyStreamRow(null, lines, "a{b}c",);
    expect(lines,).toEqual(["{cyan-fg}a{open}b{close}c{/cyan-fg}",],);
  });

  it("replaces the live row in place when a new snapshot arrives", () => {
    const lines = ["before", "{cyan-fg}old{/cyan-fg}",];
    expect(applyStreamRow(1, lines, "new",),).toBe(1,);
    expect(lines,).toEqual(["before", "{cyan-fg}new{/cyan-fg}",],);
  });

  it("removes the live row on a null snapshot", () => {
    const lines = ["before", "{cyan-fg}old{/cyan-fg}",];
    expect(applyStreamRow(1, lines, null,),).toBeNull();
    expect(lines,).toEqual(["before",],);
  });

  it("renders markdown snapshots through formatMarkdown in markdown mode", () => {
    const lines: string[] = [];
    applyStreamRow(null, lines, "**bold** plain", true,);
    expect(lines,).toEqual(["{cyan-fg}{bold}bold{/bold} plain{/cyan-fg}",],);
  });

  it("escapes markup lookalikes in markdown mode", () => {
    const lines: string[] = [];
    applyStreamRow(null, lines, "**{bold}evil{/bold}**", true,);
    expect(lines[0],).toContain("{open}bold{close}evil{open}/bold{close}",);
  });

  it("removes the markdown row on a null snapshot", () => {
    const lines = ["{cyan-fg}{bold}old{/bold}{/cyan-fg}",];
    expect(applyStreamRow(0, lines, null, true,),).toBeNull();
    expect(lines,).toEqual([],);
  });

  it("leaves the transcript alone when there is no row to remove", () => {
    const lines = ["before",];
    expect(applyStreamRow(null, lines, null,),).toBeNull();
    expect(lines,).toEqual(["before",],);
  });
});

/** Minimal host surface openSendStream touches, plus assertion sinks. */
function streamHost(chatId: string | null,) {
  const state = {
    hidden: 0,
    streams: [] as (string | null)[],
    marks: [] as boolean[],
    thinking: [] as (string | null)[],
  };

  const host = {
    chatId,
    sessionToken: "tok" as string | undefined,
    hideTyping() {
      state.hidden++;
    },
    setStreamContent(content: string | null, markdown = false,) {
      state.streams.push(content,);
      state.marks.push(markdown,);
    },
    setThinkingContent(content: string | null,) {
      state.thinking.push(content,);
    },
  } as unknown as ChatHost;

  return { host, state, };
}

describe("openSendStream", () => {
  it("opens no stream when the host has no active chat", () => {
    const { host, state, } = streamHost(null,);
    const sub = openSendStream(host,);
    expect(state.hidden,).toBe(0,);
    expect(state.streams,).toEqual([],);
    sub.close();
  });

  it("hides typing, renders tokens and clears the row on completion", async () => {
    const { host, state, } = streamHost("chat-1",);
    const originalFetch = globalThis.fetch;
    const frames = [
      "event: stream-update\ndata: <p>first</p>",
      "event: stream-done\ndata: {}",
    ];

    globalThis.fetch = asFetch(async () => sseResponse(frames,));
    try {
      // openSendStream uses the fetch captured at module import; a fresh
      // instance binds the stub without leaking it to sibling suites.
      const fresh = await import(`./stream?open-send-${crypto.randomUUID()}`);
      const sub = fresh.openSendStream(host,);
      await until(() => state.streams.includes(null,));
      expect(state.hidden,).toBe(1,);
      expect(state.streams,).toEqual(["first", null,],);
      sub.close();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("routes thinking frames to the thinking sink and clears it on the first token", async () => {
    const { host, state, } = streamHost("chat-think",);
    const originalFetch = globalThis.fetch;
    const frames = [
      "event: stream-thinking\ndata: pondering",
      "event: stream-thinking\ndata: still pondering",
      "event: stream-update\ndata: <p>answer</p>",
      "event: stream-done\ndata: {}",
    ];

    globalThis.fetch = asFetch(async () => sseResponse(frames,));
    try {
      const fresh = await import(`./stream?open-send-think-${crypto.randomUUID()}`);
      const sub = fresh.openSendStream(host,);
      await until(() => state.streams.includes(null,));
      expect(state.thinking,).toEqual(["pondering", "still pondering", null, null,],);
      expect(state.streams,).toEqual(["answer", null,],);
      sub.close();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("renders markdown snapshots through the host flag on the acceptance marker", async () => {
    const { host, state, } = streamHost("chat-md",);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = asFetch(async () =>
      sseResponse([
        ": format markdown",
        "event: stream-update\ndata: **bold** stay",
        "event: stream-done\ndata: {}",
      ],)
    );

    try {
      const fresh = await import(`./stream?open-send-md-${crypto.randomUUID()}`);
      const sub = fresh.openSendStream(host,);
      await until(() => state.streams.includes(null,));
      expect(state.streams,).toEqual(["**bold** stay", null,],);
      expect(state.marks,).toEqual([true, false,],);
      sub.close();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("clears the row when the stream fails", async () => {
    const { host, state, } = streamHost("chat-2",);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = asFetch(async () => new Response("nope", { status: 500, },));
    try {
      const fresh = await import(`./stream?open-send-err-${crypto.randomUUID()}`);
      const sub = fresh.openSendStream(host,);
      await until(() => state.streams.includes(null,));
      expect(state.streams,).toEqual([null,],);
      sub.close();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("toolCallSummary", () => {
  it("flattens markup and whitespace to one short line", () => {
    expect(toolCallSummary("<div>ls   -la</div>",),).toBe("ls -la",);
  });

  it("truncates a long summary to 99 chars plus an ellipsis", () => {
    expect(toolCallSummary("x".repeat(200,),),).toBe(`${"x".repeat(99,)}…`,);
  });
});
