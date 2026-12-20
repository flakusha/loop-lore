// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Admin profile CRUD tests: redaction, credential refusal, the draft activation
 * guard, `validateAcpProfiles` round-trip, audit and stored-row reload.
 * One owned in-memory DB plus the shared settings singleton, reset per test.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, } from "bun:test";
import { deleteConfig, getConfigValue, } from "../../admin/config";
import type { HarnessConfig, } from "../../config/schema/harness";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import {
  applyStoredHarnessSettings,
  CredentialInDbSettingsError,
  FILE_COMMAND_REFUSAL_CODE,
  getHarnessAdminSettings,
  HARNESS_SETTINGS_ACKS_KEY,
  HARNESS_SETTINGS_PROFILES_KEY,
  initHarnessAdminSettings,
  resetHarnessAdminSettings,
} from "./admin-settings";
import type { HarnessProfileChanges, } from "./profile-crud";
import {
  FileCommandRequiredError,
  HARNESS_PROFILE_CRUD_AUDIT_TOOL,
  saveHarnessProfile,
} from "./profile-crud";

const FILE_SECRET = "sk-file-only-credential-value";
const FILE: HarnessConfig = {
  acp: {
    enabled: true,
    profiles: [
      {
        name: "file-backed",
        command: ["fake-harness", "--acp", "--token", FILE_SECRET,],
        fs: false,
        tiers: { good: { model: "provider/model", capabilities: ["tools",], }, },
      },
    ],
  },
};

const TIERS: NonNullable<HarnessProfileChanges["tiers"]> = {
  good: { model: "provider/model", capabilities: ["tools",], },
};

const DRAFT: HarnessProfileChanges = { flavor: "omp", transport: "acp", tiers: TIERS, };

let fixture: TestDb;

beforeAll(async () => {
  fixture = await createTestDb();
},);

afterAll(async () => {
  await destroyTestDb(fixture,);
},);

beforeEach(async () => {
  resetHarnessAdminSettings();
  initHarnessAdminSettings(FILE.acp,);
  await deleteConfig(fixture.db, HARNESS_SETTINGS_PROFILES_KEY,);
  await deleteConfig(fixture.db, HARNESS_SETTINGS_ACKS_KEY,);
},);

afterEach(() => {
  resetHarnessAdminSettings();
},);

describe("admin ACP profile CRUD", () => {
  it("persists redacted fields through system_config and keeps file credentials off the wire", async () => {
    const view = await saveHarnessProfile(fixture.db, {
      action: "add",
      name: "file-backed",
      changes: { flavor: "codex", tiers: TIERS, enabled: false, },
    },);

    expect(view.profiles[0],).toMatchObject({
      name: "file-backed",
      flavor: "codex",
      enabled: false,
      fileCommandRequired: false,
    },);

    expect(JSON.stringify(view,),).not.toContain(FILE_SECRET,);

    const stored = await getConfigValue(fixture.db, HARNESS_SETTINGS_PROFILES_KEY,);
    expect(stored,).toContain("codex",);
    expect(stored,).not.toContain("command",);
    expect(stored,).not.toContain(FILE_SECRET,);
  });

  it("round-trips add, edit and delete of a draft with its acknowledgement", async () => {
    await saveHarnessProfile(fixture.db, { action: "add", name: "draft", changes: DRAFT, },);
    const added = getHarnessAdminSettings().profiles.find((p,) => p.name === "draft");
    expect(added,).toMatchObject({ enabled: false, fileCommandRequired: true, },);

    await saveHarnessProfile(fixture.db, {
      action: "edit",
      name: "draft",
      changes: { flavor: "claude-code", tosGrayzoneAcknowledged: true, },
    },);

    expect(getHarnessAdminSettings().profiles.find((p,) => p.name === "draft"),).toMatchObject({
      flavor: "claude-code",
      tosGrayzoneAcknowledged: true,
    },);

    expect(await getConfigValue(fixture.db, HARNESS_SETTINGS_ACKS_KEY,),).toBe(
      JSON.stringify({ draft: true, },),
    );

    await saveHarnessProfile(fixture.db, { action: "delete", name: "draft", },);
    expect(getHarnessAdminSettings().profiles.map((p,) => p.name),).toEqual(["file-backed",],);
    expect(await getConfigValue(fixture.db, HARNESS_SETTINGS_ACKS_KEY,),).toBe("{}",);
  });

  it("refuses credential-shaped patches before any config write", async () => {
    const patch = {
      action: "add",
      name: "draft",
      changes: { ...DRAFT, command: ["fake-harness", "--token", "sk-abcdefghijklmnop",], },
    } as unknown as Parameters<typeof saveHarnessProfile>[1];

    const refusal = await saveHarnessProfile(fixture.db, patch,).catch((error: unknown,) => error);
    expect(refusal,).toBeInstanceOf(CredentialInDbSettingsError,);
    // The refusal never echoes the rejected credential value into logs/output.
    expect(String(refusal,),).not.toContain("sk-abcdefghijklmnop",);
    expect(await getConfigValue(fixture.db, HARNESS_SETTINGS_PROFILES_KEY,),).toBeUndefined();
  });

  it("refuses to enable a draft with file_command_required and writes no command", async () => {
    await saveHarnessProfile(fixture.db, { action: "add", name: "draft", changes: DRAFT, },);

    await expect(saveHarnessProfile(fixture.db, {
      action: "edit",
      name: "draft",
      changes: { enabled: true, },
    },),).rejects.toBeInstanceOf(FileCommandRequiredError,);

    const stored = await getConfigValue(fixture.db, HARNESS_SETTINGS_PROFILES_KEY,);
    expect(stored,).not.toContain("command",);
    expect(stored,).toContain('"enabled":false',);
    expect(getHarnessAdminSettings().profiles.find((p,) => p.name === "draft")?.enabled,).toBe(false,);
  });

  it("rejects invalid profile fields through validateAcpProfiles before writing", async () => {
    await expect(saveHarnessProfile(fixture.db, {
      action: "add",
      name: "draft",
      changes: { ...DRAFT, flavor: "bogus" as never, },
    },),).rejects.toThrow(/unknown harness flavor/,);

    expect(await getConfigValue(fixture.db, HARNESS_SETTINGS_PROFILES_KEY,),).toBeUndefined();
  });

  it("audits an accepted CRUD write with structured, credential-free tags", async () => {
    await saveHarnessProfile(fixture.db, { action: "add", name: "draft", changes: DRAFT, },);

    const rows = await fixture.db.selectFrom("tool_call_audit",).selectAll().execute();
    const row = rows.find((r,) => r.tool === HARNESS_PROFILE_CRUD_AUDIT_TOOL && r.tags.includes("profile=draft",));
    expect(row?.verdict,).toBe("allowed",);
    expect(row?.tags,).toContain("action=add",);
    expect(row?.tags,).toContain("profile=draft",);
    expect(JSON.stringify(row,),).not.toContain(FILE_SECRET,);
  });

  it("reloads stored CRUD records at startup", async () => {
    await saveHarnessProfile(fixture.db, { action: "add", name: "draft", changes: DRAFT, },);
    resetHarnessAdminSettings();
    initHarnessAdminSettings(FILE.acp,);
    await applyStoredHarnessSettings(fixture.db,);

    expect(getHarnessAdminSettings().profiles.find((p,) => p.name === "draft"),).toMatchObject({
      flavor: "omp",
      enabled: false,
      fileCommandRequired: true,
    },);
  });

  it("names the refusal code in the actionable message", async () => {
    await saveHarnessProfile(fixture.db, { action: "add", name: "draft", changes: DRAFT, },);
    const refusal = new FileCommandRequiredError("draft",);
    expect(refusal.code,).toBe(FILE_COMMAND_REFUSAL_CODE,);
    expect(refusal.message,).toContain(FILE_COMMAND_REFUSAL_CODE,);
    expect(refusal.message,).toContain("config.yaml",);
  });
});
