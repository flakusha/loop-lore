// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Free-tier ToS ack persistence: one `system_config` row keyed by
 * version:flavor:model, with one structured audit row per save. Serial by
 * file — the settings singleton is process-shared and reset per case.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, } from "bun:test";
import { deleteConfig, getConfigValue, } from "../../admin/config";
import { type HarnessConfig, } from "../../config/schema/harness";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import {
  applyStoredHarnessSettings,
  FREE_TIER_TOS_AUDIT_TOOL,
  getFreeTierTosAcks,
  HARNESS_SETTINGS_FREE_TIER_ACKS_KEY,
  initHarnessAdminSettings,
  readFreeTierTosAck,
  resetHarnessAdminSettings,
  saveFreeTierTosAck,
} from "./admin-settings";
import { FREE_TIER_TOS_VERSION, freeTierAckKey, } from "./free-tier-tos";

const FILE_CONFIG: HarnessConfig = {
  acp: { enabled: false, profiles: [], },
};

describe("free-tier ToS acknowledgement store", () => {
  let fixture: TestDb;

  beforeAll(async () => {
    fixture = await createTestDb();
  },);

  afterAll(async () => {
    await destroyTestDb(fixture,);
  },);

  afterEach(() => {
    resetHarnessAdminSettings();
  },);

  it("round-trips a version:flavor:model ack and audits it", async () => {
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
    expect(row?.chat_id,).toBe("",);
    expect(row?.user_id,).toBe("",);
  });

  it("revoking an ack writes a denied audit row and clears the read", async () => {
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

  it("reloads stored acks at startup", async () => {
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
});
