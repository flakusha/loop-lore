// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import {
  emptyEnqueueDraft,
  ENQUEUE_FIELDS,
  enqueuePromptLabel,
  formatProfilePickerLines,
  isAcceptedEffort,
  resolveProfilePick,
  sortedProfileOptions,
} from "./enqueue-form";

describe("enqueue-form", () => {
  it("exposes the canonical field order and a blank draft", () => {
    expect(ENQUEUE_FIELDS[0],).toBe("profile",);
    expect(ENQUEUE_FIELDS.at(-1,),).toBe("batchId",);
    const draft = emptyEnqueueDraft();
    expect(Object.keys(draft,),).toEqual([...ENQUEUE_FIELDS,],);
    expect(draft.prompt,).toBe("",);
  });

  it("labels required/optional fields and validates effort", () => {
    expect(enqueuePromptLabel("profile",),).toContain("required",);
    expect(enqueuePromptLabel("effort",),).toContain("low|medium|high",);
    expect(enqueuePromptLabel("batchId",),).toContain("optional",);
    expect(isAcceptedEffort("high",),).toBe(true,);
    expect(isAcceptedEffort("ultra",),).toBe(false,);
  });

  it("sorts picker options by flavor then name and numbers the lines", () => {
    const options = sortedProfileOptions([
      { name: "zeta", flavor: "z", },
      { name: "beta", flavor: "a", },
      { name: "alpha", flavor: "a", },
    ],);

    expect(options.map((o,) => o.name),).toEqual(["alpha", "beta", "zeta",],);
    expect(formatProfilePickerLines(options,),).toEqual([
      "  1. alpha (a)",
      "  2. beta (a)",
      "  3. zeta (z)",
    ],);

    expect(formatProfilePickerLines([],),).toEqual([],);
  });

  it("resolves a bare in-range number to that profile and leaves free text", () => {
    const options = sortedProfileOptions([
      { name: "beta", flavor: "a", },
      { name: "alpha", flavor: "a", },
    ],);

    expect(resolveProfilePick("2", options,),).toBe("beta",);
    expect(resolveProfilePick(" 1 ", options,),).toBe("alpha",);
    expect(resolveProfilePick("9", options,),).toBe("9",);
    expect(resolveProfilePick("custom", options,),).toBe("custom",);
  });
});
