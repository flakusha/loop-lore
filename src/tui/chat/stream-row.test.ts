// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { setThinkingRow, type ThinkingRowHost, } from "./stream-row";

type TestHost = ThinkingRowHost & { lines: string[]; sourceIds: Array<string | null>; scrolls: number };

function makeHost(): TestHost {
  const lines: string[] = [];
  const sourceIds: Array<string | null> = [];
  const host: TestHost = {
    scrollToBottom: () => {
      host.scrolls += 1;
    },
    transcriptLines: lines,
    sourceMessageIds: sourceIds,
    thinkingRow: null,
    streamRow: null,
    lines,
    sourceIds,
    scrolls: 0,
  };

  return host;
}

describe("setThinkingRow", () => {
  test("adds, updates and removes a thinking row while keeping source rows aligned", () => {
    const host = makeHost();
    setThinkingRow(host, "thinking...",);
    expect(host.lines,).toHaveLength(1,);
    expect(host.lines[0],).toContain("thinking...",);
    expect(host.thinkingRow,).toBe(0,);
    expect(host.sourceIds,).toEqual([null,],);
    expect(host.scrolls,).toBe(1,);

    setThinkingRow(host, "updated thought",);
    expect(host.lines,).toHaveLength(1,);
    expect(host.lines[0],).toContain("updated thought",);
    expect(host.sourceIds,).toEqual([null,],);

    host.lines.push("assistant stream",);
    host.sourceIds.push("m-1",);
    host.streamRow = 1;
    host.scrolls = 0;
    setThinkingRow(host, null,);
    expect(host.lines,).toEqual(["assistant stream",],);
    expect(host.thinkingRow,).toBeNull();
    expect(host.sourceIds,).toEqual(["m-1",],);
    expect(host.streamRow,).toBe(0,);
    expect(host.scrolls,).toBe(1,);
  });
});
