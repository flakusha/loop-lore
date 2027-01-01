// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import type { AcpProfileConfig, HarnessFlavor, } from "../../config/schema/harness";
import type { HarnessAdminSettingsView, } from "./admin-settings";
import {
  freeTierTosDenied,
  NONPROGRAMMING_TOS_UNACKNOWLEDGED,
  nonprogrammingTosDenialCode,
  nonprogrammingTosDenied,
} from "./profile-admission";

describe("freeTierTosDenied", () => {
  test("a free id without an ack denies fail-closed", () => {
    expect(freeTierTosDenied({ flavor: "coverage-probe-flavor", model: "coverage-probe-model", free: true, },),).toBe(
      true,
    );
  });

  test("paid and unknown ids keep today behavior", () => {
    expect(freeTierTosDenied({ flavor: "coverage-probe-flavor", model: "coverage-probe-model", free: false, },),).toBe(
      false,
    );

    expect(freeTierTosDenied({ flavor: "coverage-probe-flavor", model: "coverage-probe-model", free: null, },),).toBe(
      false,
    );
  });
});

function profileCfg(name: string, harness?: HarnessFlavor,): AcpProfileConfig {
  return { name, command: ["noop",], tiers: {}, harness, };
}

function effectiveWith(
  name: string,
  flavor: string,
  nonprogrammingTosAcknowledged: boolean,
): HarnessAdminSettingsView {
  return {
    enabled: true,
    profiles: [{
      name,
      flavor,
      transport: "acp",
      tosGrayzoneAcknowledged: false,
      nonprogrammingTosAcknowledged,
      tosUses: [
        {
          use: "chat",
          verdict: "unknown",
          acknowledged: nonprogrammingTosAcknowledged,
          ackKey: `1:${name}:chat`,
          optIn: "admin-ack",
          confidence: "explicit-official",
          sourceKind: "official-help",
        },
        {
          use: "roleplay",
          verdict: "unknown",
          acknowledged: nonprogrammingTosAcknowledged,
          ackKey: `1:${name}:roleplay`,
          optIn: "admin-ack",
          confidence: "explicit-official",
          sourceKind: "official-help",
        },
        {
          use: "assistant",
          verdict: "unknown",
          acknowledged: nonprogrammingTosAcknowledged,
          ackKey: `1:${name}:assistant`,
          optIn: "admin-ack",
          confidence: "explicit-official",
          sourceKind: "official-help",
        },
        {
          use: "background-aux",
          verdict: "unknown",
          acknowledged: nonprogrammingTosAcknowledged,
          ackKey: `1:${name}:background-aux`,
          optIn: "admin-ack",
          confidence: "explicit-official",
          sourceKind: "official-help",
        },
        {
          use: "agentic-tool-use",
          verdict: "allowed",
          acknowledged: true,
          ackKey: `1:${name}:agentic-tool-use`,
          optIn: "none",
          confidence: "explicit-official",
          sourceKind: "official-help",
        },
      ],
      enabled: true,
      fileCommandRequired: false,
    },],
  };
}

describe("nonprogrammingTosDenied", () => {
  test("non-programming pool excludes unacknowledged restricted profile with tos_nonprogramming_unacknowledged; acknowledged restricted admitted; unrestricted/local admitted without ack", () => {
    const codex = profileCfg("codex-sub", "codex",);
    const unacked = effectiveWith("codex-sub", "codex", false,);
    expect(nonprogrammingTosDenied(codex, unacked,),).toBe(true,);
    expect(nonprogrammingTosDenialCode(codex, unacked,),).toBe(
      `${NONPROGRAMMING_TOS_UNACKNOWLEDGED}:codex-sub`,
    );

    expect(NONPROGRAMMING_TOS_UNACKNOWLEDGED,).toBe("tos_nonprogramming_unacknowledged",);

    const acked = effectiveWith("codex-sub", "codex", true,);
    expect(nonprogrammingTosDenied(codex, acked,),).toBe(false,);
    expect(nonprogrammingTosDenialCode(codex, acked,),).toBeNull();

    // Unrestricted (proven API-key codex) and local admitted without ack.
    expect(nonprogrammingTosDenied(codex, unacked, "api-key",),).toBe(false,);
    expect(nonprogrammingTosDenied(profileCfg("omp-local", "omp",), null, "local",),).toBe(false,);
    expect(nonprogrammingTosDenied(profileCfg("omp-main", "omp",), null,),).toBe(false,);

    // Cursor subscription (previously ungated) is denied without ack.
    const cursor = profileCfg("cursor-sub", "cursor",);
    expect(nonprogrammingTosDenied(cursor, effectiveWith("cursor-sub", "cursor", false,),),).toBe(true,);
    expect(nonprogrammingTosDenied(cursor, null, "byok",),).toBe(false,);
  });

  test("profile authMode proves entitlement without an explicit caller authMode", () => {
    const codexApiKey = { ...profileCfg("codex-api", "codex",), authMode: "api-key" as const, };
    expect(nonprogrammingTosDenied(codexApiKey, null,),).toBe(false,);
    expect(nonprogrammingTosDenialCode(codexApiKey, null,),).toBeNull();
    const codexSub = { ...profileCfg("codex-sub2", "codex",), authMode: "subscription" as const, };
    expect(nonprogrammingTosDenied(codexSub, null,),).toBe(true,);
    // Absent authMode keeps the fail-closed restricted default.
    expect(nonprogrammingTosDenied(profileCfg("codex-sub3", "codex",), null,),).toBe(true,);
  });
});
