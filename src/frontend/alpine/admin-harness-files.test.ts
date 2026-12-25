// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Harness tab sandbox file tree: row shaping, editor links, and the failure
 * classification.
 *
 * The slice had no dedicated test file, so a change to it was only covered by
 * the full-suite run. These cases pin the shapes the markup depends on (the
 * size label, the editor URI) and the failure messages: `feFetch` REJECTS on
 * a non-2xx, so a 403 arrives on the thrown error, not on a Response.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { readFileSync, } from "node:fs";
import { join, } from "node:path";
import { formatSize, } from "../../utils/format-size";
import type { ApiFetchMock, } from "../tests/test-types";
import {
  buildFileRows,
  classifySandboxFileRead,
  editorFileRoot,
  type HarnessFilesState,
  loadHarnessFile,
  loadHarnessFiles,
  resetHarnessFileView,
  sandboxEditorHref,
  sandboxFileViewErrorKey,
  type SandboxFileViewStatus,
} from "./admin-harness-files";
import { HarnessSandboxFileReadNullable, } from "./admin-harness-schema";
import { parseOr, } from "./validation";

const globalState = globalThis as unknown as {
  apiFetch?: ApiFetchMock;
  showToast?: (type: string, message: string,) => void;
  __EDITOR_FILE_ROOT__?: unknown;
};

const localeHost = globalThis as unknown as { __localeStrings?: unknown };

const originalFetch = globalState.apiFetch;
const originalToast = globalState.showToast;
const originalFileRoot = globalState.__EDITOR_FILE_ROOT__;
const originalLocale = localeHost.__localeStrings;

let calls: string[] = [];
let handler: ApiFetchMock = async () => Response.json({ root: "", path: "", entries: [], },);

// `t()` resolves against the server-injected catalog; seed it from the real
// en.json so the messages render translated.
const EN = JSON.parse(
  readFileSync(join(import.meta.dir, "../../public/locales/en.json",), "utf8",),
) as Record<string, unknown>;

beforeEach(() => {
  calls = [];
  handler = async () => Response.json({ root: "", path: "", entries: [], },);
  globalState.apiFetch = (url, opts,) => {
    calls.push(url,);
    return handler(url, opts,);
  };

  globalState.showToast = () => {};
  globalState.__EDITOR_FILE_ROOT__ = "/srv/repo";
  localeHost.__localeStrings = EN;
},);

afterEach(() => {
  globalState.apiFetch = originalFetch;
  globalState.showToast = originalToast;
  globalState.__EDITOR_FILE_ROOT__ = originalFileRoot;
  localeHost.__localeStrings = originalLocale;
},);

/** An error shaped like the one `feFetch` rejects with. */
function thrown(status: number,): Error & { status?: number } {
  return Object.assign(new Error(`HTTP ${status}`,), { status, },);
}

/** A live slice state for the given run. */
function filesState(runId = "run-1",): HarnessFilesState {
  return {
    harnessRunId: runId,
    harnessFilesOpen: false,
    loadingHarnessFiles: false,
    harnessFilesError: "",
    harnessFilesRoot: "",
    harnessFilesPath: "",
    harnessFileRows: [],
    harnessFileViewStatus: "idle",
    harnessFileViewPath: "",
    harnessFileViewText: "",
    harnessFileViewTruncated: false,
    harnessFileViewError: "",
  };
}

describe("formatSize", () => {
  test("bytes read in bytes", () => {
    expect(formatSize(0,),).toBe("0 B",);
    expect(formatSize(512,),).toBe("512 B",);
    expect(formatSize(1023,),).toBe("1023 B",);
  });

  test("larger sizes read in the biggest unit that fits", () => {
    expect(formatSize(1024,),).toBe("1.0 KB",);
    expect(formatSize(1024 * 1024,),).toBe("1.0 MB",);
    expect(formatSize(1024 ** 3,),).toBe("1.0 GB",);
    expect(formatSize(1024 ** 4,),).toBe("1.0 TB",);
    // Past the largest unit the scale stops at TB.
    expect(formatSize(1024 ** 5,),).toBe("1024.0 TB",);
  });

  test("an impossible size renders a dash", () => {
    expect(formatSize(-1,),).toBe("—",);
    expect(formatSize(Number.NaN,),).toBe("—",);
    expect(formatSize(Number.POSITIVE_INFINITY,),).toBe("—",);
  });
});

describe("buildFileRows", () => {
  test("every entry gets a pre-formatted size", () => {
    const rows = buildFileRows({
      root: "src",
      path: "",
      entries: [
        { name: "notes.md", path: "src/notes.md", type: "file", size: 2048, mtimeMs: 1, },
        { name: "sub", path: "src/sub", type: "dir", size: 0, mtimeMs: 2, },
      ],
    },);

    expect(rows,).toHaveLength(2,);
    expect(rows[0]!.sizeLabel,).toBe("2.0 KB",);
    expect(rows[0]!.name,).toBe("notes.md",);
    expect(rows[1]!.sizeLabel,).toBe("0 B",);
  });
});

describe("editorFileRoot", () => {
  test("the server-seeded root is the editor root", () => {
    expect(editorFileRoot(),).toBe("/srv/repo",);
  });

  test("no seeded root means open-in-editor is unavailable", () => {
    globalState.__EDITOR_FILE_ROOT__ = undefined;
    expect(editorFileRoot(),).toBe("",);
  });
});

describe("sandboxEditorHref", () => {
  test("an editor link points at the entry under the sandbox root", () => {
    expect(sandboxEditorHref("/srv/repo", "src", "notes.md",),).toBe(
      "vscode://file//srv/repo/src/notes.md",
    );
  });

  test("no editor root means no link", () => {
    expect(sandboxEditorHref("", "src", "notes.md",),).toBe("",);
  });
});

describe("loadHarnessFiles", () => {
  test("a listing fills the rows and the root", async () => {
    handler = async () =>
      Response.json({
        root: "src",
        path: "",
        entries: [{ name: "notes.md", path: "src/notes.md", type: "file", size: 12, mtimeMs: 1, },],
      },);

    const state = filesState();
    await loadHarnessFiles(state, "run-1", "",);

    expect(calls,).toEqual(["/api/v1/harness/runs/run-1/files",],);
    expect(state.harnessFilesRoot,).toBe("src",);
    expect(state.harnessFileRows,).toHaveLength(1,);
    expect(state.harnessFileRows[0]!.sizeLabel,).toBe("12 B",);
    expect(state.harnessFilesError,).toBe("",);
    expect(state.loadingHarnessFiles,).toBe(false,);
  });

  test("a subdirectory is asked for by path", async () => {
    const state = filesState();
    await loadHarnessFiles(state, "run-1", "src/deep",);

    expect(calls,).toEqual(["/api/v1/harness/runs/run-1/files?path=src%2Fdeep",],);
  });

  test("a 403 response says the caller lacks permission", async () => {
    handler = async () => new Response("{}", { status: 403, },);

    const state = filesState();
    await loadHarnessFiles(state, "run-1", "",);

    expect(state.harnessFilesError,).toBe("You do not have permission to view harness data.",);
    expect(state.harnessFileRows,).toEqual([],);
  });

  test("a rejected request names the failure instead of the network", async () => {
    handler = async () => {
      throw thrown(403,);
    };

    const state = filesState();
    await loadHarnessFiles(state, "run-1", "",);

    expect(state.harnessFilesError,).toBe("You do not have permission to view harness data.",);
  });

  test("a request that never got an answer says the server is unreachable", async () => {
    handler = async () => {
      throw new Error("offline",);
    };

    const state = filesState();
    await loadHarnessFiles(state, "run-1", "",);

    expect(state.harnessFilesError,).toBe(
      "Could not reach the harness API. Check that the server is running.",
    );
  });

  test("a response the schema rejects reports the shape failure", async () => {
    handler = async () => Response.json({ root: 42, },);

    const state = filesState();
    await loadHarnessFiles(state, "run-1", "",);

    expect(state.harnessFilesError,).toBe("Could not load the sandbox file tree.",);
  });

  test("a stale response is discarded", async () => {
    handler = async () =>
      Response.json({
        root: "src",
        path: "",
        entries: [{ name: "notes.md", path: "src/notes.md", type: "file", size: 12, mtimeMs: 1, },],
      },);

    // The user switched runs while the listing was in flight.
    const state = filesState("run-2",);
    await loadHarnessFiles(state, "run-1", "",);

    expect(state.harnessFilesRoot,).toBe("",);
    expect(state.harnessFileRows,).toEqual([],);
  });
});

describe("classifySandboxFileRead", () => {
  test("binary, not-found, refused and transport failures stay distinct", () => {
    expect(classifySandboxFileRead(400, "Sandbox file read refused (binary)",),).toBe("binary",);
    expect(classifySandboxFileRead(404, "Sandbox file read refused (not-found)",),).toBe("not-found",);
    expect(classifySandboxFileRead(400, "Sandbox file read refused (escape)",),).toBe("refused",);
    expect(classifySandboxFileRead(500, "boom",),).toBe("refused",);
    expect(classifySandboxFileRead(0, "",),).toBe("error",);
  });
});

describe("sandboxFileViewErrorKey + HarnessSandboxFileReadNullable", () => {
  test("each failure state maps to its own i18n key", () => {
    expect(sandboxFileViewErrorKey("binary",),).toBe("harness.fileViewBinary",);
    expect(sandboxFileViewErrorKey("not-found",),).toBe("harness.fileViewNotFound",);
    expect(sandboxFileViewErrorKey("refused",),).toBe("harness.fileViewRefused",);
    expect(sandboxFileViewErrorKey("error",),).toBe("harness.fileReadError",);
  });

  test("the nullable read schema accepts a file read and null, rejects garbage", () => {
    expect(parseOr(HarnessSandboxFileReadNullable, { path: "a.txt", text: "hi", truncated: false, }, null,),).not
      .toBeNull();

    expect(parseOr(HarnessSandboxFileReadNullable, null, null,),).toBeNull();
    expect(parseOr(HarnessSandboxFileReadNullable, { nope: 1, }, null,),).toBeNull();
  });
});

describe("loadHarnessFile", () => {
  test("a text read fills path, text and the truncated flag", async () => {
    handler = async () => Response.json({ path: "src/notes.md", text: "hi <b>there</b>", truncated: true, },);

    const state = filesState();
    await loadHarnessFile(state, "run-1", "src/notes.md",);

    expect(calls,).toEqual(["/api/v1/harness/runs/run-1/file?path=src%2Fnotes.md",],);
    expect(state.harnessFileViewStatus,).toBe("ready",);
    expect(state.harnessFileViewPath,).toBe("src/notes.md",);
    expect(state.harnessFileViewText,).toBe("hi <b>there</b>",);
    expect(state.harnessFileViewTruncated,).toBe(true,);
    expect(state.harnessFileViewError,).toBe("",);
  });

  test("a binary refusal lands in the binary state, not the generic error", async () => {
    handler = async () =>
      new Response(
        JSON.stringify({ message: "Sandbox file read refused (binary)", },),
        { status: 400, headers: { "Content-Type": "application/json", }, },
      );

    const state = filesState();
    await loadHarnessFile(state, "run-1", "blob.bin",);

    expect(state.harnessFileViewStatus,).toBe("binary",);
    expect(state.harnessFileViewError,).toBe("This file is binary and cannot be displayed as text.",);
    expect(state.harnessFileViewText,).toBe("",);
  });

  test("a 404 lands in the not-found state", async () => {
    handler = async () =>
      new Response(
        JSON.stringify({ message: "Sandbox file read refused (not-found)", },),
        { status: 404, headers: { "Content-Type": "application/json", }, },
      );

    const state = filesState();
    await loadHarnessFile(state, "run-1", "gone.txt",);

    expect(state.harnessFileViewStatus,).toBe("not-found",);
    expect(state.harnessFileViewError,).toBe("File not found in the sandbox.",);
  });

  test("a thrown refusal is classified from its status and server message", async () => {
    handler = async () => {
      throw Object.assign(new Error("refused",), {
        status: 400,
        body: { message: "Sandbox file read refused (binary)", },
      },);
    };

    const state = filesState();
    await loadHarnessFile(state, "run-1", "blob.bin",);

    expect(state.harnessFileViewStatus,).toBe("binary",);
    expect(state.harnessFileViewError,).toBe("This file is binary and cannot be displayed as text.",);
  });

  test("a stale response never overwrites the viewer of the selected run", async () => {
    handler = async () => Response.json({ path: "a.txt", text: "late", truncated: false, },);

    const state = filesState("run-2",);
    state.harnessFileViewStatus = "ready";
    state.harnessFileViewPath = "keep.txt";
    state.harnessFileViewText = "keep";
    await loadHarnessFile(state, "run-1", "a.txt",);

    expect(calls,).toEqual([],);
    expect(state.harnessFileViewStatus,).toBe("ready",);
    expect(state.harnessFileViewPath,).toBe("keep.txt",);
    expect(state.harnessFileViewText,).toBe("keep",);
  });

  test("reset returns the viewer to idle", async () => {
    const state = filesState();
    Object.assign(state, {
      harnessFileViewStatus: "ready" as SandboxFileViewStatus,
      harnessFileViewPath: "a.txt",
      harnessFileViewText: "x",
    },);

    resetHarnessFileView(state,);

    expect(state.harnessFileViewStatus,).toBe("idle",);
    expect(state.harnessFileViewPath,).toBe("",);
    expect(state.harnessFileViewText,).toBe("",);
  });
});
