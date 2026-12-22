// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * admin-settings store tests: layering (file flag vs override), stored-row
 * leniency, and the save round-trip — valid acknowledgements pass
 * `validateAcpProfiles` and persist; non-boolean values throw before
 * anything is written (TASK-harness-tos-acknowledgement-frontend-confirmation
 * contract for the "existing config save path").
 *
 * Serial-by-file: the module-level settings singleton is shared, so every
 * case resets it first.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, } from "bun:test";
import { deleteConfig, getConfigValue, } from "../../admin/config";
import { type AcpProfileConfig, type HarnessConfig, } from "../../config/schema/harness";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import {
  ackedUsesForProfile,
  applyStoredHarnessSettings,
  CredentialInDbSettingsError,
  FREE_TIER_TOS_AUDIT_TOOL,
  getFreeTierTosAcks,
  getHarnessAdminFileConfig,
  getHarnessAdminSettings,
  getNonprogrammingTosAcks,
  HARNESS_SECRET_PROFILE_FIELDS,
  HARNESS_SETTINGS_ACKS_KEY,
  HARNESS_SETTINGS_ENABLED_KEY,
  HARNESS_SETTINGS_FREE_TIER_ACKS_KEY,
  HARNESS_SETTINGS_NONPROGRAMMING_ACKS_KEY,
  harnessAdminSettings,
  initHarnessAdminSettings,
  isHarnessAdminSettingsSeeded,
  NONPROGRAMMING_TOS_AUDIT_TOOL,
  readFreeTierTosAck,
  resetHarnessAdminSettings,
  saveFreeTierTosAck,
  saveHarnessAdminSettings,
  saveNonprogrammingTosAck,
} from "./admin-settings";
import { fakeFactory, } from "./fakes";
import { FREE_TIER_TOS_VERSION, freeTierAckKey, } from "./free-tier-tos";
import { ProfileBreaker, } from "./profile-breaker";
import { ProfileRegistry, } from "./profile-registry";
import { HARNESS_TOS_UNACKNOWLEDGED, ProfileSelector, type TurnRequirement, } from "./profile-selector";
import { UsageLedger, } from "./usage-ledger";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * admin-settings store tests: layering (file flag vs override), stored-row
 * leniency, and the save round-trip — valid acknowledgements pass
 * `validateAcpProfiles` and persist; non-boolean values throw before
 * anything is written (TASK-harness-tos-acknowledgement-frontend-confirmation
 * contract for the "existing config save path").
 *
 * Serial-by-file: the module-level settings singleton is shared, so every
 * case resets it first.
 */
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { legacyAckedUses, resolveAckedUse, } from "./admin-settings-validation";
import { TOS_MATRIX_VERSION, } from "./provider-tos";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * admin-settings store tests: layering (file flag vs override), stored-row
 * leniency, and the save round-trip — valid acknowledgements pass
 * `validateAcpProfiles` and persist; non-boolean values throw before
 * anything is written (TASK-harness-tos-acknowledgement-frontend-confirmation
 * contract for the "existing config save path").
 *
 * Serial-by-file: the module-level settings singleton is shared, so every
 * case resets it first.
 */
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * admin-settings store tests: layering (file flag vs override), stored-row
 * leniency, and the save round-trip — valid acknowledgements pass
 * `validateAcpProfiles` and persist; non-boolean values throw before
 * anything is written (TASK-harness-tos-acknowledgement-frontend-confirmation
 * contract for the "existing config save path").
 *
 * Serial-by-file: the module-level settings singleton is shared, so every
 * case resets it first.
 */
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * admin-settings store tests: layering (file flag vs override), stored-row
 * leniency, and the save round-trip — valid acknowledgements pass
 * `validateAcpProfiles` and persist; non-boolean values throw before
 * anything is written (TASK-harness-tos-acknowledgement-frontend-confirmation
 * contract for the "existing config save path").
 *
 * Serial-by-file: the module-level settings singleton is shared, so every
 * case resets it first.
 */

const FILE_CONFIG: HarnessConfig = {
  acp: {
    enabled: false,
    profiles: [
      {
        name: "omp-main",
        command: ["omp", "acp",],
        tiers: { good: { model: "test-provider/test-model", capabilities: ["tools",], }, },
        sandboxRoot: process.cwd(),
      },
      {
        name: "codex-sub",
        command: ["codex", "--acp",],
        harness: "codex",
        transport: "acp",
        tiers: { good: { model: "test-provider/test-model", capabilities: ["tools",], }, },
        sandboxRoot: process.cwd(),
      },
      {
        name: "ack-in-file",
        command: ["omp", "acp",],
        tiers: { good: { model: "test-provider/test-model", capabilities: ["tools",], }, },
        sandboxRoot: process.cwd(),
        tosGrayzoneAcknowledged: true,
      },
    ],
  },
};

describe("harness admin settings store", () => {
  let fixture: TestDb;

  beforeAll(async () => {
    fixture = await createTestDb();
  },);

  afterAll(async () => {
    await destroyTestDb(fixture,);
  },);

  it("unseeded view falls back to defaults", () => {
    resetHarnessAdminSettings();
    const view = getHarnessAdminSettings();
    expect(view.enabled,).toBe(false,);
    expect(view.profiles,).toEqual([],);
  });

  it("layers the stored override over the file flag", () => {
    initHarnessAdminSettings(FILE_CONFIG.acp,);
    const view = getHarnessAdminSettings();
    expect(view.enabled,).toBe(false,);
    expect(view.profiles.find((p,) => p.name === "omp-main")?.tosGrayzoneAcknowledged,).toBe(false,);
    expect(view.profiles.find((p,) => p.name === "ack-in-file")?.tosGrayzoneAcknowledged,).toBe(true,);
    expect(view.profiles.find((p,) => p.name === "ack-in-file")?.flavor,).toBe("omp",);
    expect(view.profiles.find((p,) => p.name === "codex-sub")?.flavor,).toBe("codex",);
    expect(view.profiles.find((p,) => p.name === "omp-main")?.transport,).toBe("acp",);
    expect(view.profiles.find((p,) => p.name === "codex-sub")?.transport,).toBe("acp",);
  });

  it("exposes the raw file layer and the singleton behind the accessors", () => {
    resetHarnessAdminSettings();
    initHarnessAdminSettings(FILE_CONFIG.acp,);

    expect(getHarnessAdminFileConfig(),).toBe(FILE_CONFIG.acp,);
    expect(getHarnessAdminSettings(),).toEqual(harnessAdminSettings.get(),);
  });

  it("save round-trips valid acknowledgements through validateAcpProfiles and persists them", async () => {
    resetHarnessAdminSettings();
    initHarnessAdminSettings(FILE_CONFIG.acp,);

    const view = await saveHarnessAdminSettings(fixture.db, { acknowledgements: { "codex-sub": true, }, },);
    expect(view.profiles.find((p,) => p.name === "codex-sub")?.tosGrayzoneAcknowledged,).toBe(true,);

    const stored = await getConfigValue(fixture.db, HARNESS_SETTINGS_ACKS_KEY,);
    expect(stored,).toBe(JSON.stringify({ "codex-sub": true, },),);
  });

  it("persists the enable override as a string row", async () => {
    resetHarnessAdminSettings();
    initHarnessAdminSettings(FILE_CONFIG.acp,);

    const view = await saveHarnessAdminSettings(fixture.db, { enabled: true, },);
    expect(view.enabled,).toBe(true,);
    expect(await getConfigValue(fixture.db, HARNESS_SETTINGS_ENABLED_KEY,),).toBe("true",);
  });

  it("rejects a non-boolean acknowledgement before anything persists", async () => {
    resetHarnessAdminSettings();
    initHarnessAdminSettings(FILE_CONFIG.acp,);
    await deleteConfig(fixture.db, HARNESS_SETTINGS_ACKS_KEY,);

    let threw = "";
    try {
      await saveHarnessAdminSettings(fixture.db, { acknowledgements: { "codex-sub": "yes", }, },);
    } catch (error) {
      threw = String(error,);
    }

    expect(threw,).toContain("boolean",);
    expect(await getConfigValue(fixture.db, HARNESS_SETTINGS_ACKS_KEY,),).toBeUndefined();
    expect(getHarnessAdminSettings().profiles.find((p,) => p.name === "codex-sub")?.tosGrayzoneAcknowledged,).toBe(
      false,
    );
  });

  it("rejects acknowledgements for unknown profile names", async () => {
    resetHarnessAdminSettings();
    initHarnessAdminSettings(FILE_CONFIG.acp,);
    await deleteConfig(fixture.db, HARNESS_SETTINGS_ACKS_KEY,);

    let threw = "";
    try {
      await saveHarnessAdminSettings(fixture.db, { acknowledgements: { "no-such-profile": true, }, },);
    } catch (error) {
      threw = String(error,);
    }

    expect(threw,).toContain("no configured profile named",);
    expect(await getConfigValue(fixture.db, HARNESS_SETTINGS_ACKS_KEY,),).toBeUndefined();
  });

  it("redacts file-only profile credentials from the read view", () => {
    resetHarnessAdminSettings();
    const fileSecret = "sk-file-only-credential-value";
    const envSecret = "sk-placeholder-mcp-env-value";
    initHarnessAdminSettings({
      enabled: false,
      profiles: [{
        name: "keyed",
        command: ["omp", "acp", "--token", fileSecret,],
        mcpServers: [{ name: "tools", command: "tool-mcp", env: [{ name: "API_TOKEN", value: envSecret, },], },],
        tiers: {},
      },],
    },);

    const view = getHarnessAdminSettings();
    expect(JSON.stringify(view,),).not.toContain(fileSecret,);
    expect(JSON.stringify(view,),).not.toContain(envSecret,);
    expect(HARNESS_SECRET_PROFILE_FIELDS,).toEqual(["command", "mcpServers[].env",],);
    const { tosUses, ...profile } = view.profiles[0]!;
    expect(profile,).toEqual({
      name: "keyed",
      authMode: undefined,
      flavor: "omp",
      transport: "acp",
      tosGrayzoneAcknowledged: false,
      nonprogrammingTosAcknowledged: false,
      enabled: true,
      fileCommandRequired: false,
    },);

    expect(tosUses.map((u,) => u.use),).toContain("chat",);
  });

  it("refuses credential material in a DB-backed patch before persisting", async () => {
    resetHarnessAdminSettings();
    initHarnessAdminSettings(FILE_CONFIG.acp,);
    await deleteConfig(fixture.db, HARNESS_SETTINGS_ENABLED_KEY,);
    const patch = { enabled: true, apiKey: "sk-abcdefghijklmnop", } as Parameters<typeof saveHarnessAdminSettings>[1];

    await expect(saveHarnessAdminSettings(fixture.db, patch,),).rejects.toBeInstanceOf(CredentialInDbSettingsError,);
    expect(await getConfigValue(fixture.db, HARNESS_SETTINGS_ENABLED_KEY,),).toBeUndefined();
  });

  it("re-confirming the same acknowledgement is idempotent", async () => {
    resetHarnessAdminSettings();
    initHarnessAdminSettings(FILE_CONFIG.acp,);

    const first = await saveHarnessAdminSettings(fixture.db, { acknowledgements: { "codex-sub": true, }, },);
    const second = await saveHarnessAdminSettings(fixture.db, { acknowledgements: { "codex-sub": true, }, },);
    expect(second,).toEqual(first,);
    expect(await getConfigValue(fixture.db, HARNESS_SETTINGS_ACKS_KEY,),).toBe(
      JSON.stringify({ "codex-sub": true, },),
    );
  });

  it("an explicit false ack revokes a file-level ack and gates the selector", async () => {
    resetHarnessAdminSettings();
    const gated: AcpProfileConfig = {
      name: "gated-revoke",
      command: ["codex", "--acp",],
      harness: "codex",
      transport: "acp",
      tiers: {
        good: { model: "test-provider/test-model", capabilities: ["tools",], },
        fast: { model: "test-provider/test-model", capabilities: ["tools",], },
      },
      tosGrayzoneAcknowledged: true,
      sandboxRoot: process.cwd(),
    };

    initHarnessAdminSettings({ enabled: true, profiles: [gated,], },);

    const { factory, } = fakeFactory({ "gated-revoke": { models: ["test-provider/test-model",], }, },);
    const registry = new ProfileRegistry({ acp: { enabled: true, profiles: [gated,], }, factory, },);
    const selector = new ProfileSelector(
      {
        registry,
        ledger: new UsageLedger(() => 1),
        breaker: new ProfileBreaker(registry.healthThresholds.bind(registry,), () => 1,),
      },
      {},
    );

    const requirement: TurnRequirement = { taskType: "mechanical", needsCapabilities: ["tools",], };

    // File-level true admits before the admin revoke.
    expect(await selector.select(requirement,),).toHaveLength(1,);

    const saved = await saveHarnessAdminSettings(fixture.db, {
      acknowledgements: { "gated-revoke": false, },
    },);

    expect(saved.profiles.find((p,) => p.name === "gated-revoke")?.tosGrayzoneAcknowledged,).toBe(false,);
    expect(getHarnessAdminSettings().profiles.find((p,) => p.name === "gated-revoke")?.tosGrayzoneAcknowledged,)
      .toBe(false,);

    expect(await selector.select(requirement,),).toEqual([],);
    await expect(selector.runTurn(requirement, "hi", factory,),).rejects.toThrow(
      new RegExp(HARNESS_TOS_UNACKNOWLEDGED,),
    );
  });

  it("round-trips a free-tier ack keyed by flavor/model/version and audits it", async () => {
    resetHarnessAdminSettings();
    initHarnessAdminSettings(FILE_CONFIG.acp,);
    await deleteConfig(fixture.db, HARNESS_SETTINGS_FREE_TIER_ACKS_KEY,);

    const input = {
      flavor: "opencode",
      model: "opencode/free",
      version: FREE_TIER_TOS_VERSION,
      acknowledged: true,
    };

    await saveFreeTierTosAck(fixture.db, input,);

    const key = freeTierAckKey(input,);
    expect(getFreeTierTosAcks()[key],).toBe(true,);
    expect(readFreeTierTosAck(input,),).toEqual({
      version: input.version,
      flavor: input.flavor,
      model: input.model,
    },);

    expect(readFreeTierTosAck({ ...input, version: input.version + 1, },),).toBeNull();
    expect(await getConfigValue(fixture.db, HARNESS_SETTINGS_FREE_TIER_ACKS_KEY,),).toBe(
      JSON.stringify({ [key]: true, },),
    );

    const rows = await fixture.db.selectFrom("tool_call_audit",).selectAll().execute();
    const row = rows.find((r,) => r.tool === FREE_TIER_TOS_AUDIT_TOOL);
    expect(row?.verdict,).toBe("allowed",);
    expect(row?.tags,).toContain(`version=${input.version}`,);
    expect(row?.tags,).toContain(`flavor=${input.flavor}`,);
    expect(row?.tags,).toContain(`model=${input.model}`,);
    expect(row?.tags,).toContain("ack=true",);
    expect(row?.rationale,).toContain("opencode/free",);
    expect(row?.chat_id,).toBe("",);
    expect(row?.user_id,).toBe("",);
  });

  it("revoking a free-tier ack writes a denied audit row and clears the read", async () => {
    resetHarnessAdminSettings();
    initHarnessAdminSettings(FILE_CONFIG.acp,);
    await deleteConfig(fixture.db, HARNESS_SETTINGS_FREE_TIER_ACKS_KEY,);

    const input = {
      flavor: "opencode",
      model: "opencode/revoke",
      version: FREE_TIER_TOS_VERSION,
      acknowledged: true,
    };

    await saveFreeTierTosAck(fixture.db, input,);
    await saveFreeTierTosAck(fixture.db, { ...input, acknowledged: false, },);

    expect(getFreeTierTosAcks()[freeTierAckKey(input,)],).toBe(false,);
    expect(readFreeTierTosAck(input,),).toBeNull();

    const rows = await fixture.db.selectFrom("tool_call_audit",).selectAll().execute();
    const audit = rows.filter((r,) => r.tool === FREE_TIER_TOS_AUDIT_TOOL && r.tags.includes("model=opencode/revoke",));
    expect(audit.length,).toBe(2,);
    expect(audit[1]?.verdict,).toBe("denied",);
    expect(audit[1]?.tags,).toContain("ack=false",);
  });

  it("reloads stored free-tier acks at startup", async () => {
    resetHarnessAdminSettings();
    initHarnessAdminSettings(FILE_CONFIG.acp,);
    await deleteConfig(fixture.db, HARNESS_SETTINGS_FREE_TIER_ACKS_KEY,);

    const input = {
      flavor: "codex",
      model: "codex/free",
      version: FREE_TIER_TOS_VERSION,
      acknowledged: true,
    };

    await saveFreeTierTosAck(fixture.db, input,);

    resetHarnessAdminSettings();
    initHarnessAdminSettings(FILE_CONFIG.acp,);
    await applyStoredHarnessSettings(fixture.db,);

    expect(readFreeTierTosAck(input,),).toEqual({
      version: input.version,
      flavor: input.flavor,
      model: input.model,
    },);
  });

  it("non-programming ack override wins over file; explicit false revokes; unknown profile refused; survives applyStored round-trip", async () => {
    resetHarnessAdminSettings();
    initHarnessAdminSettings(FILE_CONFIG.acp,);
    await deleteConfig(fixture.db, HARNESS_SETTINGS_NONPROGRAMMING_ACKS_KEY,);

    // Default: no file flag exists for non-programming acks, so false.
    expect(
      getHarnessAdminSettings().profiles.find((p,) => p.name === "codex-sub")?.nonprogrammingTosAcknowledged,
    ).toBe(false,);

    await saveNonprogrammingTosAck(fixture.db, { profile: "codex-sub", use: "chat", acknowledged: true, },);
    expect(ackedUsesForProfile("codex-sub",).has("chat",),).toBe(true,);
    // Summary stays false: roleplay/assistant/background-aux are `unknown`
    // legacy uses and still unacked.
    expect(
      getHarnessAdminSettings().profiles.find((p,) => p.name === "codex-sub")?.nonprogrammingTosAcknowledged,
    ).toBe(false,);

    expect(await getConfigValue(fixture.db, HARNESS_SETTINGS_NONPROGRAMMING_ACKS_KEY,),).toBe(
      JSON.stringify({ [`${TOS_MATRIX_VERSION}:codex-sub:chat`]: true, },),
    );

    // Explicit false revokes (override wins over the previous grant).
    await saveNonprogrammingTosAck(fixture.db, { profile: "codex-sub", use: "chat", acknowledged: false, },);
    expect(ackedUsesForProfile("codex-sub",).has("chat",),).toBe(false,);
    expect(
      getHarnessAdminSettings().profiles.find((p,) => p.name === "codex-sub")?.nonprogrammingTosAcknowledged,
    ).toBe(false,);

    // Unknown profile refused; nothing new persists for it.
    await expect(
      saveNonprogrammingTosAck(fixture.db, { profile: "no-such-profile", use: "chat", acknowledged: true, },),
    ).rejects.toThrow(/no configured profile named/,);

    expect(Object.keys(getNonprogrammingTosAcks(),).some((k,) => k.includes(":no-such-profile:",)),).toBe(false,);

    // Round-trip: grant again, reset, reload from system_config.
    await saveNonprogrammingTosAck(fixture.db, { profile: "codex-sub", use: "chat", acknowledged: true, },);
    resetHarnessAdminSettings();
    initHarnessAdminSettings(FILE_CONFIG.acp,);
    await applyStoredHarnessSettings(fixture.db,);
    expect(ackedUsesForProfile("codex-sub",).has("chat",),).toBe(true,);
    expect(
      getHarnessAdminSettings().profiles.find((p,) => p.name === "codex-sub")?.nonprogrammingTosAcknowledged,
    ).toBe(false,);
  });

  it("non-programming summary requires every unknown legacy use, not just one", async () => {
    resetHarnessAdminSettings();
    initHarnessAdminSettings(FILE_CONFIG.acp,);
    await deleteConfig(fixture.db, HARNESS_SETTINGS_NONPROGRAMMING_ACKS_KEY,);
    const summary = (): boolean | undefined =>
      getHarnessAdminSettings().profiles.find((p,) => p.name === "codex-sub")?.nonprogrammingTosAcknowledged;

    // agentic-tool-use is `allowed` for codex: never required, never ackable.
    for (const use of ["chat", "roleplay", "assistant", "background-aux",] as const) {
      expect(summary(),).toBe(false,);
      await saveNonprogrammingTosAck(fixture.db, { profile: "codex-sub", use, acknowledged: true, },);
    }

    expect(summary(),).toBe(true,);
  });

  it("non-programming ack grant and revoke each write one audit row with profile tags and no prompt text", async () => {
    resetHarnessAdminSettings();
    initHarnessAdminSettings({
      enabled: true,
      profiles: [{
        name: "audit-sub",
        command: ["codex",],
        harness: "codex",
        transport: "acp",
        tiers: {},
        sandboxRoot: process.cwd(),
      } as never,],
    },);

    // audit-sub: only this test writes non-programming audit rows for it.
    await saveNonprogrammingTosAck(fixture.db, { profile: "audit-sub", use: "chat", acknowledged: true, },);
    await saveNonprogrammingTosAck(fixture.db, { profile: "audit-sub", use: "chat", acknowledged: false, },);

    const rows = await fixture.db.selectFrom("tool_call_audit",).selectAll().execute();
    const audit = rows.filter((r,) =>
      r.tool === NONPROGRAMMING_TOS_AUDIT_TOOL && r.tags.includes("profile=audit-sub",)
    );

    expect(audit.length,).toBe(2,);
    expect(audit[0]?.verdict,).toBe("allowed",);
    expect(audit[0]?.tags,).toContain("flavor=codex",);
    expect(audit[0]?.tags,).toContain("use=chat",);
    expect(audit[0]?.tags,).toContain("ack=true",);
    expect(audit[1]?.verdict,).toBe("denied",);
    expect(audit[1]?.tags,).toContain("ack=false",);
    for (const row of audit) {
      expect(row?.rationale,).not.toContain("prompt",);
      expect(String(row?.tags,),).not.toContain("sk-",);
    }
  });

  it("legacy binary ack maps to the five documented uses and never coding", () => {
    const uses = legacyAckedUses({ "codex-sub": true, }, "codex-sub",);
    expect([...uses,].sort(),).toEqual(["agentic-tool-use", "assistant", "background-aux", "chat", "roleplay",],);
    expect(uses.has("coding",),).toBe(false,);
    expect(uses.has("image-generation",),).toBe(false,);
    expect(legacyAckedUses({ "codex-sub": false, }, "codex-sub",).size,).toBe(0,);
  });

  it("a composite ack for another matrix version is unacknowledged", () => {
    expect(resolveAckedUse({ [`${TOS_MATRIX_VERSION + 1}:codex-sub:chat`]: true, }, "codex-sub", "chat",),)
      .toBe(false,);

    expect(resolveAckedUse({ [`${TOS_MATRIX_VERSION}:codex-sub:chat`]: true, }, "codex-sub", "chat",),)
      .toBe(true,);
  });

  it("per-use acks survive an applyStored round-trip; explicit false revokes one use only", async () => {
    resetHarnessAdminSettings();
    initHarnessAdminSettings(FILE_CONFIG.acp,);
    await deleteConfig(fixture.db, HARNESS_SETTINGS_NONPROGRAMMING_ACKS_KEY,);
    await saveNonprogrammingTosAck(fixture.db, { profile: "codex-sub", use: "chat", acknowledged: true, },);
    await saveNonprogrammingTosAck(fixture.db, { profile: "codex-sub", use: "roleplay", acknowledged: true, },);

    resetHarnessAdminSettings();
    initHarnessAdminSettings(FILE_CONFIG.acp,);
    await applyStoredHarnessSettings(fixture.db,);
    expect(ackedUsesForProfile("codex-sub",).has("chat",),).toBe(true,);
    expect(ackedUsesForProfile("codex-sub",).has("roleplay",),).toBe(true,);

    await saveNonprogrammingTosAck(fixture.db, { profile: "codex-sub", use: "roleplay", acknowledged: false, },);
    expect(ackedUsesForProfile("codex-sub",).has("roleplay",),).toBe(false,);
    expect(ackedUsesForProfile("codex-sub",).has("chat",),).toBe(true,);
  });

  it("ack for a denied use is refused server-side and nothing is written", async () => {
    resetHarnessAdminSettings();
    initHarnessAdminSettings({
      enabled: true,
      profiles: [{
        name: "gemini-sub",
        command: ["gemini",],
        harness: "gemini-cli",
        authMode: "subscription",
        transport: "acp",
        tiers: {},
        sandboxRoot: process.cwd(),
      } as never,],
    },);

    await expect(
      saveNonprogrammingTosAck(fixture.db, { profile: "gemini-sub", use: "chat", acknowledged: true, },),
    ).rejects.toThrow(/cannot be acknowledged/,);

    expect(ackedUsesForProfile("gemini-sub",).size,).toBe(0,);
  });
});

// Resource contract: in-memory store singleton only — reset in afterEach so
// a failed case cannot leak into siblings; no DB, no ports.
describe("isHarnessAdminSettingsSeeded", () => {
  afterEach(() => {
    resetHarnessAdminSettings();
  },);

  it("is false before seeding and true after", () => {
    resetHarnessAdminSettings();
    expect(isHarnessAdminSettingsSeeded(),).toBe(false,);
    initHarnessAdminSettings({ enabled: false, profiles: [], },);
    expect(isHarnessAdminSettingsSeeded(),).toBe(true,);
  });
});
