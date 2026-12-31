// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Completion hint formatting for slash commands and argument candidates. */
import { describe, expect, it, } from "bun:test";
import { formatCommandHint, type HintState, } from "./command-hint";

const empty: HintState = {
  argMatches: [],
  argIndex: -1,
  argCommandName: null,
  matches: [],
  index: -1,
  query: null,
  settledCommand: null,
  loading: false,
};

describe("formatCommandHint", () => {
  it("renders argument candidates with the active position", () => {
    const hint = formatCommandHint({
      ...empty,
      argMatches: [{ value: "a1", label: "a1 img.png", },],
      argIndex: 0,
      argCommandName: "asset-delete",
    }, () => null,);

    expect(hint,).toContain("{bold}a1 img.png{/bold}",);
    expect(hint,).toContain("[1/1]",);
  });

  it("reports no matches and a loading state", () => {
    expect(formatCommandHint({ ...empty, query: "/zz", }, () => null,),).toContain("no command matches",);
    expect(formatCommandHint({ ...empty, query: "/zz", loading: true, }, () => null,),).toContain("loading",);
  });
});
