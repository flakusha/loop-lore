// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Typed auth_required mapping tests: pure values, no ACP process or network. */
import { describe, expect, it, } from "bun:test";
import { ACP_AUTH_REQUIRED_REASON, isAcpAuthRequired, } from "./acp-auth-required";
import { HarnessAuthRequiredError, } from "./adapter-types";
import { toHarnessDispatchError, } from "./dispatch";

/** Credential-shaped text that must never reach a message or log. */
const SECRET = "sk-opencode-zen-secret-value";

describe("ACP auth_required mapping", () => {
  it("detects auth markers without inspecting non-auth failures", () => {
    expect(isAcpAuthRequired(new Error(`auth_required: ${SECRET}`,),),).toBe(true,);
    expect(isAcpAuthRequired(new Error("Authentication required",),),).toBe(true,);
    expect(isAcpAuthRequired(new Error("connection timed out",),),).toBe(false,);
    expect(isAcpAuthRequired("auth_required",),).toBe(false,);
  });

  it("builds a typed error carrying profile, flavor and a fixed reason only", () => {
    const error = new HarnessAuthRequiredError({
      profile: "zen",
      flavor: "opencode",
      reason: ACP_AUTH_REQUIRED_REASON,
    },);

    expect(error.kind,).toBe("auth_required",);
    expect({ profile: error.profile, flavor: error.flavor, reason: error.reason, },).toEqual({
      profile: "zen",
      flavor: "opencode",
      reason: ACP_AUTH_REQUIRED_REASON,
    },);

    expect(error.message,).toContain("zen",);
    expect(error.message,).toContain("opencode",);
    expect(error.message,).toContain(ACP_AUTH_REQUIRED_REASON,);
    expect(error.message,).not.toContain(SECRET,);
  });

  it("maps to an actionable dispatch refusal; other failures stay generic", () => {
    const refusal = toHarnessDispatchError(
      new HarnessAuthRequiredError({
        profile: "zen",
        flavor: "opencode",
        reason: ACP_AUTH_REQUIRED_REASON,
      },),
    );

    expect(refusal.code,).toBe("auth_required",);
    expect(refusal.message,).toContain(ACP_AUTH_REQUIRED_REASON,);
    expect(refusal.message,).not.toContain(SECRET,);
    expect(toHarnessDispatchError(new Error("spawn boom",),).code,).toBe("turn_failed",);
  });
});
