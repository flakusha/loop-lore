// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Reasoning effort on the harness leg: a turn may request a level through
 * the session's advertised effort config option, and a turn that requests
 * none puts nothing extra on the wire.
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import type { AcpProfileConfig, } from "../../config/schema/harness";
import { resetHarnessAdminSettings, } from "./admin-settings";
import { type FakeAcpLogEntry, type FakeAcpServer, startFakeAcp, } from "./fake-acp-server";
import { fakeFactory, } from "./fakes";
import { OmpAcpAdapter, } from "./omp";
import { ProfileBreaker, } from "./profile-breaker";
import { ProfileRegistry, } from "./profile-registry";
import { ProfileSelector, } from "./profile-selector";
import { UsageLedger, } from "./usage-ledger";

/** Servers started by the current test; reaped after each. */
const live: FakeAcpServer[] = [];
/** Adapters created by the current test; reaped after each. */
const adapters: OmpAcpAdapter[] = [];

/** Start a fixture and register it for teardown. */
function serve(env: Parameters<typeof startFakeAcp>[0],): FakeAcpServer {
  const server = startFakeAcp(env,);
  live.push(server,);
  return server;
}

/** Create an adapter on the fixture and register it for teardown. */
function makeAdapter(server: FakeAcpServer,): OmpAcpAdapter {
  const adapter = new OmpAcpAdapter({ requestTimeoutMs: 4000, command: server.argv, },);
  adapters.push(adapter,);
  return adapter;
}

/** The `session/set_config_option` requests the fixture observed. */
function configEntries(log: FakeAcpLogEntry[],) {
  return log.filter((entry,): entry is Extract<FakeAcpLogEntry, { event: "set_config_option" }> =>
    entry.event === "set_config_option"
  );
}

/** One profile advertising both tiers; the fast tier runs `mechanical` turns. */
const profile: AcpProfileConfig = {
  name: "p",
  command: ["fake", "p",],
  tiers: {
    good: { model: "zai/glm", capabilities: ["tools", "thinking",], },
    fast: { model: "zai/flash", capabilities: ["tools",], },
  },
  tosGrayzoneAcknowledged: true,
};

/** A selector over one fake-backed profile. */
function makeSelector() {
  const { factory, logs, } = fakeFactory({ p: { models: ["zai/glm", "zai/flash",], }, },);
  const registry = new ProfileRegistry({ acp: { enabled: true, profiles: [profile,], }, factory, },);
  const selector = new ProfileSelector({
    registry,
    ledger: new UsageLedger((): number => 1),
    breaker: new ProfileBreaker(registry.healthThresholds.bind(registry,), (): number => 1,),
  },);

  return { selector, factory, logs, };
}

beforeEach(() => {
  resetHarnessAdminSettings();
},);

afterEach(() => {
  for (const adapter of adapters.splice(0,)) { adapter.close(); }
  for (const server of live.splice(0,)) { server.stop(); }
  resetHarnessAdminSettings();
},);

describe("harness reasoning effort (fake ACP fixture)", () => {
  it("sets the advertised effort config option for a requested level", async () => {
    const server = serve({
      FAKE_MODELS: "m",
      FAKE_EFFORT_OPTIONS: "none,low,medium,high",
      FAKE_LOG_CONFIG: "1",
    },);

    const adapter = makeAdapter(server,);

    await adapter.setEffort("high",);

    expect(configEntries(server.readLog(),),).toEqual([
      { event: "set_config_option", configId: "effort", value: "high", },
    ],);
  });

  it("puts nothing extra on the wire when the turn requests no level", async () => {
    const server = serve({
      FAKE_MODELS: "m",
      FAKE_EFFORT_OPTIONS: "none,low,medium,high",
      FAKE_LOG_CONFIG: "1",
    },);

    const adapter = makeAdapter(server,);

    const turn = await adapter.prompt("hello",);

    expect(turn.stopReason,).toBe("end_turn",);
    expect(configEntries(server.readLog(),),).toEqual([],);
  });

  it("sends nothing when no advertised option accepts the level", async () => {
    const server = serve({
      FAKE_MODELS: "m",
      FAKE_EFFORT_OPTIONS: "low,high",
      FAKE_LOG_CONFIG: "1",
    },);

    const adapter = makeAdapter(server,);

    await adapter.setEffort("medium",);

    expect(configEntries(server.readLog(),),).toEqual([],);
  });
});

describe("selector threads the requested effort to the adapter", () => {
  it("requests the level on the chosen adapter", async () => {
    const { selector, factory, logs, } = makeSelector();

    await selector.runTurn({ taskType: "mechanical", needsCapabilities: [], effort: "high", }, "hi", factory,);

    expect(logs.get("p",)?.efforts,).toEqual(["high",],);
  });

  it("requests nothing when the turn omits it", async () => {
    const { selector, factory, logs, } = makeSelector();

    await selector.runTurn({ taskType: "mechanical", needsCapabilities: [], }, "hi", factory,);

    expect(logs.get("p",)?.efforts,).toEqual([],);
  });
});
