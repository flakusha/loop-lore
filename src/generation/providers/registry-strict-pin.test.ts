// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Slice 5 strict-select: pinned (per-turn explicit / per-chat pin) turns
 * dispatch exactly one candidate with no rescue substitution; unpinned
 * auto turns keep the ordered failover chain. Provider names are unique
 * to this suite except the deliberately-restricted `codex` flavor name,
 * unregistered in afterAll.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test, } from "bun:test";
import { loadConfig, } from "../../config/load";
import type { Config, } from "../../config/schema";
import type { ProviderInstanceConfig, } from "../../config/schema/providers";
import {
  getNonprogrammingTosAcks,
  initHarnessAdminSettings,
  resetHarnessAdminSettings,
  saveNonprogrammingTosAck,
} from "../../integrations/harness/admin-settings";
import { TOS_MATRIX_VERSION, } from "../../integrations/harness/provider-tos";
import { createLogger, } from "../../logger";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { MockLLMProvider, } from "../../test-utils/mock-provider";
import { resolveGenerateTarget, } from "../generate-route/resolve-options";
import { AUTO_GEN, INTERACTIVE_TURN, } from "../routing/task-signal";
import { buildFailoverList, registerProvider, resolveProvider, unregisterProvider, } from "./registry";

const PIN_A = "strict-pin-a";
const PIN_B = "strict-pin-b";

function instance(name: string,): ProviderInstanceConfig {
  return {
    name,
    label: name,
    baseUrl: "https://api.example.com/v1",
    apiKey: "test-key",
    model: "m1",
    timeout: 1000,
    retries: 0,
    allowUserApiKey: true,
    models: {},
  };
}

function makeConfig(): Config {
  return {
    ...loadConfig(),
    generation: {
      providers: { openaiCompatible: [instance(PIN_A,), instance(PIN_B,),], },
      defaultProvider: PIN_A,
      defaultModels: { [PIN_A]: "model-a", [PIN_B]: "model-b", codex: "codex-model", },
    },
  } as unknown as Config;
}

let fixture: TestDb;

beforeAll(async () => {
  createLogger({ level: "warn", },);
  fixture = await createTestDb();
  registerProvider(PIN_A, new MockLLMProvider(),);
  registerProvider(PIN_B, new MockLLMProvider(),);
  await fixture.db.insertInto("users",).values({
    id: "user-strict-pin",
    username: "strictpin",
    display_name: "Strict Pin",
    role: "solo",
    status: "active",
    settings: "{}",
  },).execute();

  registerProvider("codex", new MockLLMProvider(),);
},);

afterAll(async () => {
  unregisterProvider(PIN_A,);
  unregisterProvider(PIN_B,);
  unregisterProvider("codex",);
  resetHarnessAdminSettings();
  await destroyTestDb(fixture,);
},);

afterEach(() => {
  resetHarnessAdminSettings();
},);

async function seedChat(id: string, settings: Record<string, unknown>,): Promise<void> {
  await fixture.db.insertInto("chats",).values({
    id,
    name: `Strict Pin ${id}`,
    type: "direct",
    mode: "direct",
    created_by: "user-strict-pin",
    max_turns: null,
    gm_config: JSON.stringify(settings,),
  } as never,).execute();
}

describe("strict-select failover", () => {
  test("pinned chat model is never substituted on provider failure", async () => {
    const cfg = makeConfig();
    const list = buildFailoverList(PIN_A, cfg, INTERACTIVE_TURN, { pinned: true, },);
    expect(list.map((e,) => e.name),).toEqual([PIN_A,],);

    const resolved = await resolveProvider({ provider: PIN_A, model: "model-a", config: cfg, pinned: true, },);
    expect(resolved.resolvedProviderName,).toBe(PIN_A,);
    expect(resolved.pinned,).toBe(true,);
  });

  test("auto chat turn falls through ordered failover chain", () => {
    const cfg = makeConfig();
    const list = buildFailoverList(PIN_A, cfg, AUTO_GEN,);
    expect(list.map((e,) => e.name),).toEqual([PIN_A, PIN_B,],);
  });

  test("fallback never crosses into restricted provider for a chat surface", () => {
    const cfg = makeConfig();
    // `codex` is registered as primary but has no endpoint instance in
    // cfg, so it classifies coding-plan-restricted (flavor default) and
    // is truncated from the interactive pool; the api-key fallback
    // remains. (Same-vendor split: an api-key `codex` *instance* would
    // prove unrestricted-api — see pool.test.ts.)
    const list = buildFailoverList("codex", cfg, INTERACTIVE_TURN,);
    expect(list.map((e,) => e.name),).toEqual([PIN_A, PIN_B,],);
  });
});

describe("strict-select ToS gate", () => {
  test("chat strict-pick of restricted provider warns and blocks without admin ack; click-through proceeds with ack and does not re-grant", async () => {
    capturedAckSeed();
    const cfg = makeConfig();
    await expect(
      resolveProvider({ provider: "codex", model: "codex-model", config: cfg, pinned: true, },),
    ).rejects.toThrow(/tos_nonprogramming_unacknowledged:codex/,);

    await seedCodexAck(true,);
    const resolved = await resolveProvider({
      provider: "codex",
      model: "codex-model",
      config: cfg,
      pinned: true,
    },);

    expect(resolved.resolvedProviderName,).toBe("codex",);
    // Proceeding under the ack does not write a new grant.
    expect(getNonprogrammingTosAcks()[`${TOS_MATRIX_VERSION}:codex:chat`],).toBe(true,);

    await seedCodexAck(false,);
    await expect(
      resolveProvider({ provider: "codex", model: "codex-model", config: cfg, pinned: true, },),
    ).rejects.toThrow(/tos_nonprogramming_unacknowledged:codex/,);
  });
});

function capturedAckSeed(): void {
  initHarnessAdminSettings({
    enabled: true,
    profiles: [
      {
        name: "codex",
        command: ["codex", "--acp",],
        harness: "codex",
        transport: "acp",
        tiers: { good: { model: "test/model", capabilities: ["tools",], }, },
        sandboxRoot: process.cwd(),
      } as never,
    ],
  },);
}

async function seedCodexAck(acknowledged: boolean,): Promise<void> {
  // agentic-tool-use is `allowed` for codex: acknowledging it is refused.
  for (const use of ["chat", "roleplay", "assistant", "background-aux",] as const) {
    await saveNonprogrammingTosAck(fixture.db, { profile: "codex", use, acknowledged, },);
  }
}

describe("pin precedence", () => {
  test("per-turn explicit provider beats per-chat pin", async () => {
    const cfg = makeConfig();
    await seedChat("chat-pin-explicit", { provider: PIN_B, model: "model-b", },);
    const target = await resolveGenerateTarget({
      input: { provider: PIN_A, modelId: "model-a", chatId: "chat-pin-explicit", },
      cfg,
      database: fixture.db,
    },);

    expect(target.provider,).toBe(PIN_A,);
    expect(target.model,).toBe("model-a",);
    expect(target.pinned,).toBe(true,);
  });

  test("scenario ranking considered only when no pin or role assignment exists", async () => {
    const cfg = makeConfig();
    await seedChat("chat-pin-only", { provider: PIN_B, model: "model-b", },);
    const pinned = await resolveGenerateTarget({
      input: { chatId: "chat-pin-only", },
      cfg,
      database: fixture.db,
    },);

    expect(pinned.provider,).toBe(PIN_B,);
    expect(pinned.pinned,).toBe(true,);

    // No pin on this chat (no row at all): falls through to the role
    // chain / server default, unpinned.
    const unpinned = await resolveGenerateTarget({
      input: { chatId: "chat-no-pin-row", },
      cfg,
      database: fixture.db,
    },);

    expect(unpinned.pinned,).toBe(false,);
    expect(unpinned.provider,).not.toBe(PIN_B,);
  });
});
