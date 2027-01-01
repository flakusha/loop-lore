// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Transcript copy binding descriptors: `TranscriptPane` dispatches copy keys through this table. */
import { describe, expect, it, } from "bun:test";

import { TranscriptPane, } from "./transcript";
import { TRANSCRIPT_COPY_BINDINGS, TRANSCRIPT_COPY_KEYS, } from "./transcript-copy";

describe("transcript copy bindings", () => {
  it("exposes distinct trigger keys", () => {
    const keys = Object.values(TRANSCRIPT_COPY_BINDINGS,).map((b,) => b.key);
    expect(new Set(keys,).size,).toBe(keys.length,);

    expect(TRANSCRIPT_COPY_KEYS["y"],).toBe("copyMessage",);
    expect(TRANSCRIPT_COPY_KEYS["Y"],).toBe("copyTranscript",);
  });

  it("drives TranscriptPane copy dispatch from the descriptor table", () => {
    const copied: string[] = [];
    const pane = new TranscriptPane();
    pane.scroll.setLines(["row",],);
    pane.onCopyMessage = () => copied.push("message",);
    pane.onCopyTranscript = () => copied.push("transcript",);

    for (const [action, binding,] of Object.entries(TRANSCRIPT_COPY_BINDINGS,)) {
      pane.handleInput(binding.key,);
      expect(copied.at(-1,),).toBe(action === "copyMessage" ? "message" : "transcript",);
    }

    // Copy keys never scroll the viewport.
    const nonCopy = ["x", "\x1b[A", "\x1b[B",];
    for (const data of nonCopy) {
      pane.handleInput(data,);
    }

    expect(copied,).toHaveLength(2,);
  });
});
