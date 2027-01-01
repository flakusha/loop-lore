// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Naming assertions for the extracted email-change handlers module. */
import { describe, expect, it, } from "bun:test";
import {
  handleEmailChangeConfirm,
  handleEmailChangeRequest,
  normalizeAccountEmail,
} from "./account-email-change";

describe("account-email-change exports", () => {
  it("exposes the moved handlers and the shared normalizer", () => {
    expect(typeof handleEmailChangeRequest,).toBe("function",);
    expect(typeof handleEmailChangeConfirm,).toBe("function",);
    expect(typeof normalizeAccountEmail,).toBe("function",);
  });

  it("normalizes addresses identically to the original location", () => {
    expect(normalizeAccountEmail("  ALICE@Example.com ",),).toBe("alice@example.com",);
    expect(normalizeAccountEmail("not-an-email",),).toBeNull();
  });
});
