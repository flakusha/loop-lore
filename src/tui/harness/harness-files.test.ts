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
import { loadSandboxFiles, type SandboxEntry, type SandboxFilesView, setFetch, } from "./api";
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
    files.handleInput("\r",); // Enter on a file does nothing
    await tick(2,);
    expect(calls,).toHaveLength(3,);
    expect(calls.every((call,) => call.method === "GET"),).toBe(true,);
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
