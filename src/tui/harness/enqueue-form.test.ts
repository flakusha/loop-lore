// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import {
  emptyEnqueueDraft,
  ENQUEUE_FIELDS,
  enqueuePromptLabel,
  isAcceptedEffort,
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
});
