// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import type { AcpProfileConfig, } from "../../config/schema/harness";
import { HarnessAcpError, } from "./adapter-types";
import {
  resetHarnessAdminSettings,
} from "./admin-settings";
import { fakeFactory, } from "./fakes";
import { createHarnessFixture, type HarnessFixture, } from "./harness-fixture";
import { OmpAcpAdapter, } from "./omp";
import { ProfileBreaker, } from "./profile-breaker";
import { ProfileRegistry, } from "./profile-registry";
import { ProfileSelector, } from "./profile-selector";
import { UsageLedger, } from "./usage-ledger";

const fixtures: HarnessFixture[] = [];

afterEach(async () => {
  while (fixtures.length > 0) { await fixtures.pop()?.cleanup(); }
  resetHarnessAdminSettings();
},);

beforeEach(() => {
  resetHarnessAdminSettings();
},);

function cfg(name: string, good: string, fast: string,): AcpProfileConfig {
  return {
    name,
    command: ["fake", name,],
    tiers: {
      good: { model: good, capabilities: ["tools", "thinking",], },
      fast: { model: fast, capabilities: ["tools",], },
    },
    tosGrayzoneAcknowledged: true,
  };
}

describe("autoroute runTurn scenarios (composite fixture)", () => {
  it("rotates across scripted adapter failures and attributes the winning turn", async () => {
    const fx = await createHarnessFixture({ server: { FAKE_MODELS: "m1,m2", }, },);
    fixtures.push(fx,);

    const a = cfg("a", "a/good", "a/bad",);
    const b = cfg("b", "b/good", "b/works",);
    const specs = {
      a: { models: ["a/good", "a/bad",], failPrompt: "prompt" as const, },
      b: { models: ["b/good", "b/works",], reply: "attributed", },
    };

    const { factory, } = fakeFactory(specs,);
    const registry = new ProfileRegistry({ acp: { enabled: true, profiles: [a, b,], }, factory, },);
    const selector = new ProfileSelector(
      {
        registry,
        ledger: new UsageLedger((): number => 1),
        breaker: new ProfileBreaker(registry.healthThresholds.bind(registry,), (): number => 1,),
      },
    );

    const turn = await selector.runTurn(
      { taskType: "mechanical", needsCapabilities: [], },
      "hi",
      factory,
    );

    expect(turn.profile,).toBe("b",);
    expect(turn.model,).toBe("b/works",);
    expect(turn.result.text,).toBe("attributed",);

    await fx.db.insertInto("system_config",).values({
      key: "autoroute-runturn-winner",
      value: `${turn.profile}:${turn.model}`,
    },).execute();

    const row = await fx.db
      .selectFrom("system_config",)
      .select("value",)
      .where("key", "=", "autoroute-runturn-winner",)
      .executeTakeFirstOrThrow();

    expect(row.value,).toBe("b:b/works",);

    const adapter = new OmpAcpAdapter({ command: fx.server.argv, requestTimeoutMs: 5000, },);
    const adapterModels = await adapter.enumerateModels();
    expect(adapterModels,).toEqual(["m1", "m2",],);
  });

  it("stops rotation on a failure carrying proven side effects", async () => {
    const fx = await createHarnessFixture();
    fixtures.push(fx,);

    const a = cfg("a", "a/good", "a/fast",);
    const b = cfg("b", "b/good", "b/works",);
    const sideEffectError = new HarnessAcpError("prompt", "tool already ran", {
      sideEffects: { toolCalls: 1, toolResults: 1, },
    },);

    const { factory, logs, } = fakeFactory({
      a: {
        models: ["a/good", "a/fast",],
        sideEffectError,
      },
      b: { models: ["b/good", "b/works",], },
    },);

    const registry = new ProfileRegistry({ acp: { enabled: true, profiles: [a, b,], }, factory, },);
    const selector = new ProfileSelector({
      registry,
      ledger: new UsageLedger((): number => 1),
      breaker: new ProfileBreaker(registry.healthThresholds.bind(registry,), (): number => 1,),
    },);

    await expect(
      selector.runTurn({ taskType: "mechanical", needsCapabilities: [], }, "hi", factory,),
    ).rejects.toThrow("tool already ran",);

    expect(logs.get("b",)?.prompts ?? [],).toHaveLength(0,);
  });
});
