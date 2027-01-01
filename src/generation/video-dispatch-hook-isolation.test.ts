// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Regression test for the shared pre-dispatch hook leak: a test file that
 * reset the process-global hook used to leave it permanently replaced, so a
 * sibling file outcome depended on file execution order.
 *
 * The reset is a scoped window - it hands back a disposer that restores the
 * exact prior hook. This pins that contract with a local spy: if a permanent
 * clobber returns, the prior hook is not back after the window closes.
 */
import { describe, expect, test, } from "bun:test";
import {
  __resetVideoPreDispatchHookForTests,
  runVideoPreDispatchHook,
  setVideoPreDispatchHook,
} from "./video-dispatch-gate";

describe("video dispatch gate — hook registry isolation", () => {
  test("a test-file reset never permanently clobbers the shared hook", async () => {
    const calls: string[] = [];
    const restoreAmbient: (() => void) | undefined = __resetVideoPreDispatchHookForTests();

    try {
      // Stands in for the production registration (the route registers its
      // release hook on the shared seam at module load).
      setVideoPreDispatchHook(async () => {
        calls.push("registered",);
      },);

      // A test file opens a reset window ...
      const restore: (() => void) | undefined = __resetVideoPreDispatchHookForTests();
      await runVideoPreDispatchHook("box-a",);
      expect(calls,).toEqual([],);

      // ... and closes it: the prior hook must be back, not the no-op.
      restore?.();
      await runVideoPreDispatchHook("box-a",);
      expect(calls,).toEqual(["registered",],);
    } finally {
      // Leave the shared seam exactly as this file found it.
      restoreAmbient?.();
    }
  });
});
