// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * WorkingRow clock text plus the transcript placement show/hide logic.
 * No terminal, no timers left running: every started clock is stopped.
 */
import { describe, expect, it, } from "bun:test";
import { hideWorkingRow, showWorkingRow, TYPING_ROW, WorkingRow, type WorkingRowHost, } from "./typing-row";

interface Host extends WorkingRowHost {
  syncs: number;
  scrolls: number;
}

function makeHost(): Host {
  const host: Host = {
    transcriptLines: [],
    typingRow: null,
    streamRow: null,
    syncs: 0,
    scrolls: 0,
    syncTranscript() {
      host.syncs += 1;
    },
    scrollToBottom() {
      host.scrolls += 1;
    },
  };

  return host;
}

describe("WorkingRow", () => {
  it("falls back to the static placeholder before start and after stop", () => {
    const clock = new WorkingRow();
    expect(clock.text(),).toBe(TYPING_ROW,);
    clock.start(false, () => {},);
    clock.stop();
    expect(clock.text(),).toBe(TYPING_ROW,);
  });

  it("labels cancelable work generating with the Esc hint", () => {
    const clock = new WorkingRow();
    clock.start(true, () => {},);
    try {
      expect(clock.text(),).toContain("generating 0s",);
      expect(clock.text(),).toContain("Esc: cancel",);
    } finally {
      clock.stop();
    }
  });

  it("labels non-cancelable work working without a hint", () => {
    const clock = new WorkingRow();
    clock.start(false, () => {},);
    try {
      expect(clock.text(),).toContain("working 0s",);
      expect(clock.text(),).not.toContain("Esc",);
    } finally {
      clock.stop();
    }
  });
});

describe("working row placement", () => {
  it("appends exactly one row and scrolls once per show", () => {
    const host = makeHost();
    const clock = new WorkingRow();
    showWorkingRow(host, clock,);
    showWorkingRow(host, clock,);
    try {
      expect(host.transcriptLines.length,).toBe(1,);
      expect(host.typingRow,).toBe(0,);
      expect(host.scrolls,).toBe(1,);
    } finally {
      hideWorkingRow(host, clock,);
    }
  });

  it("removes the row and shifts a stream row below it up", () => {
    const host = makeHost();
    host.transcriptLines.push("earlier message",);
    host.streamRow = 2;
    const clock = new WorkingRow();
    showWorkingRow(host, clock,);
    expect(host.transcriptLines.length,).toBe(2,);

    hideWorkingRow(host, clock,);

    expect(host.typingRow,).toBeNull();
    expect(host.streamRow,).toBe(1,);
    expect(host.transcriptLines,).toEqual(["earlier message",],);
  });

  it("is a no-op when no working row is up", () => {
    const host = makeHost();
    const clock = new WorkingRow();
    hideWorkingRow(host, clock,);
    expect(host.typingRow,).toBeNull();
    expect(host.transcriptLines,).toEqual([],);
  });
});
