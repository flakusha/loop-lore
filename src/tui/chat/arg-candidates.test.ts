// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Argument candidate resolution for settled slash commands. */
import { describe, expect, it, } from "bun:test";
import { filterArgCandidates, loadArgCandidates, } from "./arg-candidates";

describe("loadArgCandidates", () => {
  it("returns null for commands without argument completion", async () => {
    const host = { chatId: "c1", sessionToken: "tok", } as Parameters<typeof loadArgCandidates>[0];
    expect(await loadArgCandidates(host, "assets",),).toBeNull();
  });

  it("returns no asset candidates when the chat is unset", async () => {
    const host = { chatId: null, sessionToken: "tok", } as Parameters<typeof loadArgCandidates>[0];
    expect(await loadArgCandidates(host, "asset-delete",),).toEqual([],);
  });
});

describe("filterArgCandidates", () => {
  it("filters by value or label substring", () => {
    const rows = [{ value: "a1", label: "hero.png", },];
    expect(filterArgCandidates(rows, "HERO",),).toEqual(rows,);
    expect(filterArgCandidates(rows, "a1",),).toEqual(rows,);
    expect(filterArgCandidates(rows, "",),).toHaveLength(1,);
  });
});
