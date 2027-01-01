// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Isolated tests for the single native to lean-ctx reroute seam. No process
 * env mutation, no real spawn, no DB: the VENDOR command is injected.
 */
import { describe, expect, test, } from "bun:test";
import type { ExternalProcess, } from "../../harness/external-tools";
import { rerouteNativeToolCall, } from "./tool-execution";

/** Minimal spawn stand-in — never touches the filesystem or process env. */
function fakeProcess(stdout: string, code = 0,): ExternalProcess {
  const encoder = new TextEncoder();
  return {
    stdout: new ReadableStream<Uint8Array>({
      start(controller,) {
        controller.enqueue(encoder.encode(stdout,),);
        controller.close();
      },
    },),
    stderr: new ReadableStream<Uint8Array>({
      start(controller,) {
        controller.close();
      },
    },),
    exited: Promise.resolve(code,),
    kill: () => {/* nothing to kill */},
  };
}

const nativeFailure = { content: '{"error":"ctx_read is not allowed for this role"}', isError: true, };

describe("native tool reroute seam", () => {
  test("retries an eligible failed shape through the VENDOR-declared lean-ctx tool", async () => {
    const result = await rerouteNativeToolCall({
      toolName: "ctx_read",
      params: { path: "src/harness/tool-registry.ts", },
      nativeResult: nativeFailure,
      allowedToolNames: ["ctx_call",],
      enabled: true,
      spawn: () => fakeProcess("file bytes",),
      cwd: "/tmp",
    },);

    expect(result.content,).toBe("file bytes",);
    expect(result.isError,).not.toBe(true,);
  });

  test("fails closed when the target was not advertised to this principal", async () => {
    const result = await rerouteNativeToolCall({
      toolName: "ctx_read",
      params: {},
      nativeResult: nativeFailure,
      allowedToolNames: ["rtk_run",],
      enabled: true,
      spawn: () => fakeProcess("must not run",),
    },);

    expect(result,).toBe(nativeFailure,);
  });

  test("fails closed when the vendored retry itself fails", async () => {
    const result = await rerouteNativeToolCall({
      toolName: "ctx_glob",
      params: {},
      nativeResult: nativeFailure,
      allowedToolNames: ["ctx_call",],
      enabled: true,
      spawn: () => fakeProcess("", 1,),
    },);

    expect(result,).toBe(nativeFailure,);
  });
});
