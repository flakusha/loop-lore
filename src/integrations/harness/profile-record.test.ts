// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pure behavioural tests for the fail-closed `parseStoredProfiles` validator:
 * one malformed field or unknown key invalidates the whole stored row.
 */
import { describe, expect, it, } from "bun:test";
import {
  HARNESS_AUTH_MODES,
  HARNESS_CAPABILITIES,
  HARNESS_FLAVORS,
  HARNESS_TIERS,
  HARNESS_TRANSPORTS,
} from "../../config/schema/harness";
import { type HarnessProfileOverride, parseStoredProfiles, } from "./profile-record";

const fullProfile: HarnessProfileOverride = {
  name: "primary",
  flavor: "omp",
  transport: "acp",
  authMode: "subscription",
  tiers: {
    good: { model: "anthropic/claude-sonnet-4", capabilities: ["tools", "thinking",], },
    fast: { model: "openai/gpt-4.1-mini", capabilities: ["tools",], },
  },
  enabled: true,
};

const minimalProfile: HarnessProfileOverride = {
  name: "draft",
  flavor: "opencode",
  transport: "acp",
  tiers: {},
  enabled: false,
};

const withProfilePatch = (patch: Record<string, unknown>,): unknown => ({
  ...fullProfile,
  ...patch,
});

const withTiers = (tiers: unknown,): unknown => ({ ...fullProfile, tiers, });

describe("parseStoredProfiles", () => {
  it("accepts a full override with tiers, capabilities and authMode", () => {
    expect(parseStoredProfiles([fullProfile,],),).toEqual([{
      name: "primary",
      flavor: "omp",
      transport: "acp",
      authMode: "subscription",
      tiers: {
        good: { model: "anthropic/claude-sonnet-4", capabilities: ["tools", "thinking",], },
        fast: { model: "openai/gpt-4.1-mini", capabilities: ["tools",], },
      },
      enabled: true,
    },],);
  });

  it("accepts a minimal override without authMode or tier entries", () => {
    expect(parseStoredProfiles([minimalProfile,],),).toEqual([minimalProfile,],);
  });

  it("returns an empty array for an empty row", () => {
    expect(parseStoredProfiles([],),).toEqual([],);
  });

  it("preserves order across multiple valid overrides", () => {
    expect(parseStoredProfiles([fullProfile, minimalProfile,],),).toEqual([fullProfile, minimalProfile,],);
  });

  it("accepts every known flavor, transport, authMode, tier and capability", () => {
    for (const flavor of HARNESS_FLAVORS) {
      const record: HarnessProfileOverride = { ...minimalProfile, flavor, };
      expect(parseStoredProfiles([record,],),).toEqual([record,],);
    }

    for (const transport of HARNESS_TRANSPORTS) {
      const record: HarnessProfileOverride = { ...minimalProfile, transport, };
      expect(parseStoredProfiles([record,],),).toEqual([record,],);
    }

    for (const authMode of HARNESS_AUTH_MODES) {
      const record: HarnessProfileOverride = { ...minimalProfile, authMode, };
      expect(parseStoredProfiles([record,],),).toEqual([record,],);
    }

    for (const tier of HARNESS_TIERS) {
      for (const capability of HARNESS_CAPABILITIES) {
        const record: HarnessProfileOverride = {
          ...minimalProfile,
          tiers: { [tier]: { model: "provider/model", capabilities: [capability,], }, },
        };

        expect(parseStoredProfiles([record,],),).toEqual([record,],);
      }
    }
  });

  it("rejects non-array rows", () => {
    const inputs: unknown[] = [null, undefined, "[]", 42, true, { ...fullProfile, },];
    for (const input of inputs) {
      expect(parseStoredProfiles(input,),).toBeNull();
    }
  });

  it("rejects non-object and array entries", () => {
    const inputs: unknown[] = [null, undefined, "primary", 7, false, [], [fullProfile,],];
    for (const input of inputs) {
      expect(parseStoredProfiles([input,],),).toBeNull();
    }
  });

  it("rejects unknown profile keys including credential shapes", () => {
    for (const key of ["command", "argv", "env", "apiKey", "token", "extra",]) {
      expect(parseStoredProfiles([withProfilePatch({ [key]: "secret", },),],),).toBeNull();
    }
  });

  it("rejects blank or non-string names", () => {
    for (const name of ["", "   ", "\t\n", 12, null,]) {
      expect(parseStoredProfiles([withProfilePatch({ name, },),],),).toBeNull();
    }
  });

  it("rejects non-boolean enabled", () => {
    for (const enabled of ["true", 1, null, undefined,]) {
      expect(parseStoredProfiles([withProfilePatch({ enabled, },),],),).toBeNull();
    }
  });

  it("rejects unknown or non-string flavor and transport", () => {
    for (const flavor of ["unknown", "", 12, null, undefined,]) {
      expect(parseStoredProfiles([withProfilePatch({ flavor, },),],),).toBeNull();
    }

    for (const transport of ["http", "", 12, null, undefined,]) {
      expect(parseStoredProfiles([withProfilePatch({ transport, },),],),).toBeNull();
    }
  });

  it("rejects unknown or non-string authMode", () => {
    for (const authMode of ["oauth", "", 12, null,]) {
      expect(parseStoredProfiles([withProfilePatch({ authMode, },),],),).toBeNull();
    }
  });

  it("rejects non-object tiers maps", () => {
    for (const tiers of [null, undefined, [], "{}", 42,]) {
      expect(parseStoredProfiles([withTiers(tiers,),],),).toBeNull();
    }
  });

  it("rejects unknown tier keys", () => {
    expect(parseStoredProfiles([withTiers({
      good: { model: "provider/model", capabilities: ["tools",], },
      cheap: { model: "provider/cheap", capabilities: ["tools",], },
    },),],),).toBeNull();
  });

  it("rejects malformed tier entries", () => {
    const entries: unknown[] = [
      null,
      [],
      "provider/model",
      {},
      { model: 12, capabilities: ["tools",], },
      { model: "provider/model", },
      { model: "provider/model", capabilities: "tools", },
      { model: "provider/model", capabilities: ["vision",], },
      { model: "provider/model", capabilities: [42,], },
      { model: "provider/model", capabilities: ["tools",], argv: "--secret", },
    ];

    for (const entry of entries) {
      expect(parseStoredProfiles([withTiers({ good: entry, },),],),).toBeNull();
    }
  });

  it("rejects the whole row when one of two entries is malformed", () => {
    const malformed = withProfilePatch({ name: "", },);
    expect(parseStoredProfiles([fullProfile, malformed,],),).toBeNull();
    expect(parseStoredProfiles([malformed, minimalProfile,],),).toBeNull();
  });
});
