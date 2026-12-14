// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Read-only sandbox pane: encoded GET, refusal, malformed body, formatting,
 * escaping and navigation. The fetch seam is restored after every test; no
 * ports, no subprocess, no DB and no writes.
 */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import { formatTime, } from "../../utils/date";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import { tick, } from "../test-support";
import { loadSandboxFileContent, loadSandboxFiles, type SandboxEntry, type SandboxFilesView, setFetch, } from "./api";
import { FILES_KEY, formatSandboxEntry, HarnessFiles, } from "./harness-files";

const MTIME = Date.parse("2026-01-01T00:00:00.000Z",);

const DIR: SandboxEntry = {
  name: "sub",
  path: "sub",
  type: "dir",
  size: 0,
  mtimeMs: MTIME,
};

const FILE: SandboxEntry = {
  name: "notes.md",
  path: "notes.md",
  type: "file",
  size: 42,
  mtimeMs: MTIME,
};

const ROOT: SandboxFilesView = {
  root: "tree/harness-tui-1207/.harness/run-1",
  path: "",
  entries: [DIR, FILE,],
};

const SUB: SandboxFilesView = {
  ...ROOT,
  path: "sub",
  entries: [{ ...FILE, name: "deep.md", path: "sub/deep.md", },],
};

interface Call {
  path: string;
  query: string | null;
  method: string;
}

/** Answer sandbox GETs from the fixture, recording decoded path and query. */
function route(viewForPath: (path: string,) => SandboxFilesView,): Call[] {
  const calls: Call[] = [];
  const fetchStub = async (url: string, opts?: SafeFetchOptions,) => {
    const parsed = new URL(url,);
    calls.push({
      path: parsed.pathname,
      query: parsed.searchParams.get("path",),
      method: opts?.method ?? "GET",
    },);

    return {
      ok: true,
      data: viewForPath(parsed.searchParams.get("path",) ?? "",),
      status: 200,
      headers: new Headers(),
    } as FetchResult<unknown>;
  };

  setFetch(fetchStub as Parameters<typeof setFetch>[0],);
  return calls;
}

/** A fetch stub that refuses every sandbox read. */
function refuse(): void {
  const fetchStub = async () =>
    ({
      ok: false,
      error: new Error("forbidden",),
      status: 403,
      headers: new Headers(),
    }) as FetchResult<unknown>;

  setFetch(fetchStub as Parameters<typeof setFetch>[0],);
}

/** One sandbox GET held pending by {@link deferSandboxLoads}. */
interface PendingSandbox {
  path: string;
  query: string | null;
  resolve: (result: FetchResult<unknown>,) => void;
}

/** Fetch stub whose sandbox GETs stay pending until the test resolves them. */
function deferSandboxLoads(): PendingSandbox[] {
  const pending: PendingSandbox[] = [];
  const fetchStub = (url: string,) => {
    const parsed = new URL(url,);
    return new Promise<FetchResult<unknown>>((resolve,) => {
      pending.push({
        path: parsed.pathname,
        query: parsed.searchParams.get("path",),
        resolve,
      },);
    },);
  };

  setFetch(fetchStub as Parameters<typeof setFetch>[0],);
  return pending;
}

/** Successful result for a deferred stub (listing or file body). */
function sandboxPage(data: unknown,): FetchResult<unknown> {
  return {
    ok: true,
    data,
    status: 200,
    headers: new Headers(),
  } as FetchResult<unknown>;
}

afterEach(() => {
  setFetch(safeFetch,);
},);

describe("HarnessFiles", () => {
  it("loads the canonical endpoint with encoded run id and path", async () => {
    const calls = route(() => ROOT);
    const files = new HarnessFiles();

    await files.load("tok", "run/1", "notes ?.md",);

    expect(calls[0],).toEqual({
      path: "/api/v1/harness/runs/run%2F1/files",
      query: "notes ?.md",
      method: "GET",
    },);

    expect(files.getView(),).toEqual(ROOT,);
    expect(files.getRunId(),).toBe("run/1",);
    expect(FILES_KEY,).toBe("f",);
  });

  it("reports a refusal as no view with an error message", async () => {
    refuse();
    const files = new HarnessFiles();

    await files.load("tok", "run-1", "",);

    expect(files.hasView(),).toBe(false,);
    expect(files.loadError(),).toBe("admin only",);
    expect(files.render(60, true,),).toEqual([],);
  });

  it("keeps valid rows from a malformed body", async () => {
    route(() =>
      ({
        root: 1,
        path: null,
        entries: [null, FILE,],
      }) as unknown as SandboxFilesView
    );

    const files = new HarnessFiles();

    await files.load("tok", "run-1", "",);

    const rows = files.render(60, false,).join("\n",);
    expect(rows,).toContain("notes.md",);
    expect(rows,).not.toContain("undefined",);
    expect(files.getView()?.path,).toBe("",);
    expect(files.getView()?.entries,).toEqual([FILE,],);
  });

  it("renders compact rows with the repo's date formatter", async () => {
    route(() => ROOT);
    const files = new HarnessFiles();
    await files.load("tok", "run-1", "",);

    const rows = files.render(60, true,).join("\n",);
    expect(rows,).toContain("Sandbox files ←",);
    expect(rows,).toContain("run run-1",);
    expect(rows,).toContain("42 B",);
    expect(rows,).toContain(formatTime({ date: MTIME, style: "compact", },),);
    expect(rows,).toContain("[Enter] open dir [Backspace] up",);
  });

  it("escapes braces from the wire body in a row", () => {
    const line = formatSandboxEntry({ ...FILE, name: "{evil}", },);

    expect(line,).toContain("{open}evil{close}",);
    expect(line,).not.toContain("{evil}",);
  });

  it("navigates j/k, drills into dirs and returns with Backspace, never posting", async () => {
    const calls = route((path,) => path === "sub" ? SUB : ROOT);
    const files = new HarnessFiles();

    await files.load("tok", "run-1", "",);
    files.handleInput("j",);
    expect(files.getCursor(),).toBe(1,);
    files.handleInput("k",);
    expect(files.getCursor(),).toBe(0,);

    files.handleInput("\r",); // Enter on the dir
    await tick(2,);
    expect(calls[1]?.query,).toBe("sub",);
    expect(files.getView()?.path,).toBe("sub",);

    files.handleInput("\x7f",); // Backspace
    await tick(2,);
    expect(calls[2]?.query,).toBe("",);
    expect(files.getView()?.path,).toBe("",);

    files.handleInput("j",);
    files.handleInput("\r",); // Enter on a file fetches content, not a listing
    await tick(2,);
    expect(calls.filter((call,) => call.path.endsWith("/files",)),).toHaveLength(3,);
    expect(calls.every((call,) => call.method === "GET"),).toBe(true,);
  });

  it("ignores a slow root load resolving after a fast drill-down", async () => {
    const pending = deferSandboxLoads();
    const files = new HarnessFiles();

    const rootLoad = files.load("tok", "run-1", "",);
    const subLoad = files.load("tok", "run-1", "sub",);

    pending.find((call,) => call.query === "sub")?.resolve(sandboxPage(SUB,),);
    await subLoad;
    pending.find((call,) => call.query === "")?.resolve(sandboxPage(ROOT,),);
    await rootLoad;

    expect(files.getView(),).toEqual(SUB,);
    const rows = files.render(60, false,).join("\n",);
    expect(rows,).toContain("deep.md",);
    expect(rows,).not.toContain("notes.md",);
  });

  it("ignores a load resolving after the run switched", async () => {
    const pending = deferSandboxLoads();
    const files = new HarnessFiles();
    const otherRun: SandboxFilesView = { ...ROOT, root: "tree/harness-tui-1207/.harness/run-2", };

    const staleLoad = files.load("tok", "run-1", "",);
    const currentLoad = files.load("tok", "run-2", "",);

    pending.find((call,) => call.path.includes("run-2",))?.resolve(sandboxPage(otherRun,),);
    await currentLoad;
    pending.find((call,) => call.path.includes("run-1",))?.resolve(sandboxPage(ROOT,),);
    await staleLoad;

    expect(files.getRunId(),).toBe("run-2",);
    expect(files.getView(),).toEqual(otherRun,);
  });
});

describe("HarnessFiles file view", () => {
  /** Stub that answers listings with ROOT and /file with a fixed body. */
  function routeFile(body: unknown,): Call[] {
    const calls: Call[] = [];
    const fetchStub = async (url: string, opts?: SafeFetchOptions,) => {
      const parsed = new URL(url,);
      calls.push({
        path: parsed.pathname,
        query: parsed.searchParams.get("path",),
        method: opts?.method ?? "GET",
      },);

      const data = parsed.pathname.endsWith("/file",) ? body : ROOT;
      return { ok: true, data, status: 200, headers: new Headers(), } as FetchResult<unknown>;
    };

    setFetch(fetchStub as Parameters<typeof setFetch>[0],);
    return calls;
  }

  it("Enter on a file loads the capped content and renders it escaped", async () => {
    const calls = routeFile({ path: "notes.md", text: "hello {evil} \n second", truncated: true, },);
    const files = new HarnessFiles();
    await files.load("tok", "run-1", "",);

    files.handleInput("j",); // cursor on notes.md
    files.handleInput("\r",);
    await tick(2,);

    expect(calls,).toContainEqual({ path: "/api/v1/harness/runs/run-1/file", query: "notes.md", method: "GET", },);
    const rows = files.render(60, true,).join("\n",);
    expect(rows,).toContain("Sandbox file",);
    expect(rows,).toContain("notes.md",);
    expect(rows,).toContain("hello {open}evil{close}",);
    expect(rows,).toContain("second",);
    expect(rows,).toContain("(output truncated)",);
  });

  it("Backspace and Esc return to the listing without a new fetch", async () => {
    const calls = routeFile({ path: "notes.md", text: "body", truncated: false, },);
    const files = new HarnessFiles();
    await files.load("tok", "run-1", "",);

    files.handleInput("j",);
    files.handleInput("\r",);
    await tick(2,);
    expect(files.render(60, true,).join("\n",),).toContain("[Backspace] back to listing",);

    files.handleInput("\x7f",); // Backspace
    expect(files.render(60, true,).join("\n",),).toContain("Sandbox files",);

    files.handleInput("\r",); // reopen
    await tick(2,);
    files.handleInput("\x1b",); // Esc
    expect(files.render(60, true,).join("\n",),).toContain("Sandbox files",);
    expect(calls.filter((call,) => call.path.endsWith("/file",)),).toHaveLength(2,);
  });

  it("clears the file view and ignores stale reads on a new open or load", async () => {
    const calls = routeFile({ path: "notes.md", text: "body", truncated: false, },);
    const files = new HarnessFiles();
    await files.load("tok", "run-1", "",);

    files.handleInput("j",);
    files.handleInput("\r",); // file read 1
    await tick(2,);
    files.handleInput("\x7f",); // Backspace closes, cursor unchanged
    files.handleInput("\r",); // file read 2 — same entry, newer seq wins
    await tick(4,);
    expect(calls.filter((call,) => call.path.endsWith("/file",)),).toHaveLength(2,);
    expect(files.render(60, true,).join("\n",),).toContain("body",);

    await files.load("tok", "run-1", "sub",);
    expect(files.render(60, true,).join("\n",),).toContain("Sandbox files",);
  });

  it("ignores a stale file read resolving after a newer open", async () => {
    const pending: { query: string | null; resolve: (r: FetchResult<unknown>,) => void }[] = [];
    const fetchStub = (url: string,) => {
      const parsed = new URL(url,);
      if (parsed.pathname.endsWith("/file",)) {
        return new Promise<FetchResult<unknown>>((resolve,) => {
          pending.push({ query: parsed.searchParams.get("path",), resolve, },);
        },);
      }

      return Promise.resolve(sandboxPage(ROOT,),);
    };

    setFetch(fetchStub as Parameters<typeof setFetch>[0],);
    const files = new HarnessFiles();
    await files.load("tok", "run-1", "",);

    files.handleInput("j",);
    files.handleInput("\r",); // file read 1
    files.handleInput("\r",); // file read 2, newer seq

    pending[0]?.resolve(sandboxPage({ path: "notes.md", text: "stale", truncated: false, },),);
    await tick(2,);
    expect(files.render(60, true,).join("\n",),).not.toContain("stale",);

    pending[1]?.resolve(sandboxPage({ path: "notes.md", text: "fresh", truncated: false, },),);
    await tick(2,);
    expect(files.render(60, true,).join("\n",),).toContain("fresh",);
  });

  it("closing the file invalidates an in-flight read", async () => {
    const pending: { resolve: (r: FetchResult<unknown>,) => void }[] = [];
    const fetchStub = (url: string,) => {
      const parsed = new URL(url,);
      if (parsed.pathname.endsWith("/file",)) {
        return new Promise<FetchResult<unknown>>((resolve,) => {
          pending.push({ resolve, },);
        },);
      }

      return Promise.resolve(sandboxPage(ROOT,),);
    };

    setFetch(fetchStub as Parameters<typeof setFetch>[0],);
    const files = new HarnessFiles();
    await files.load("tok", "run-1", "",);

    files.handleInput("j",);
    files.handleInput("\r",); // read 1 held pending
    files.handleInput("\r",); // read 2 held pending, newer seq
    pending[1]?.resolve(sandboxPage({ path: "notes.md", text: "now", truncated: false, },),);
    await tick(2,);
    files.handleInput("\x7f",); // Backspace closes the opened file
    expect(files.render(60, true,).join("\n",),).toContain("Sandbox files",);
    pending[0]?.resolve(sandboxPage({ path: "notes.md", text: "late", truncated: false, },),);
    await tick(2,);
    expect(files.render(60, true,).join("\n",),).not.toContain("late",);
    expect(files.render(60, true,).join("\n",),).toContain("Sandbox files",);
  });

  it("ignores a malformed or refused file body instead of painting it", async () => {
    routeFile({ path: "notes.md", },);
    const files = new HarnessFiles();
    await files.load("tok", "run-1", "",);

    files.handleInput("j",);
    files.handleInput("\r",);
    await tick(2,);
    expect(files.render(60, true,).join("\n",),).toContain("Sandbox files",);
  });
});

describe("loadSandboxFiles", () => {
  it("reads the run-files endpoint with the encoded run id and path", async () => {
    const calls = route(() => ROOT);

    const result = await loadSandboxFiles("tok", "run/1", "notes ?.md",);

    expect(calls[0],).toEqual({
      path: "/api/v1/harness/runs/run%2F1/files",
      query: "notes ?.md",
      method: "GET",
    },);

    expect(result,).toEqual({ ok: true, data: ROOT, },);
  });
});

describe("loadSandboxFileContent", () => {
  it("reads the run-file endpoint with the encoded run id and path", async () => {
    const calls: Call[] = [];
    const fetchStub = async (url: string, opts?: SafeFetchOptions,) => {
      const parsed = new URL(url,);
      calls.push({
        path: parsed.pathname,
        query: parsed.searchParams.get("path",),
        method: opts?.method ?? "GET",
      },);

      return {
        ok: true,
        data: { path: "notes ?.md", text: "hello", truncated: false, },
        status: 200,
        headers: new Headers(),
      } as FetchResult<unknown>;
    };

    setFetch(fetchStub as Parameters<typeof setFetch>[0],);
    const result = await loadSandboxFileContent("tok", "run/1", "notes ?.md",);

    expect(calls[0],).toEqual({
      path: "/api/v1/harness/runs/run%2F1/file",
      query: "notes ?.md",
      method: "GET",
    },);

    expect(result,).toEqual({ ok: true, data: { path: "notes ?.md", text: "hello", truncated: false, }, },);
  });
});
