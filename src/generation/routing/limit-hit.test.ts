// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Metadata-only limit-hit emitter: default-off gate, ledger mapping, redaction. */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { createLogger, getChildLogger, type LogEntry, setGlobalLogger, } from "../../logger";
import { emitLimitHit, type LimitHitEvent, limitHitReasonFromLedger, setLimitHitEventsEnabled, } from "./limit-hit";

setGlobalLogger(createLogger({ console: false, dbEnabled: false, level: "info", },),);

/** Captured structured log entries; cleared before each case. */
const entries: LogEntry[] = [];
/** Resolves when the expected warn line reaches the capture transport. */
let nextEntry: PromiseWithResolvers<LogEntry> | null = null;

getChildLogger("harness-acp",)?.addTransport({
  name: "limit-hit-capture",
  write: (entry,) => {
    entries.push(entry,);
    if (entry.message === "harness limit hit") { nextEntry?.resolve(entry,); }
    return Promise.resolve();
  },
  flush: () => Promise.resolve(),
},);

beforeEach(() => {
  entries.length = 0;
  setLimitHitEventsEnabled(false,);
},);

afterEach(() => {
  setLimitHitEventsEnabled(false,);
},);

/** Await the next limit-hit warn line. */
function captureLimitHit(): Promise<LogEntry> {
  entries.length = 0;
  nextEntry = Promise.withResolvers<LogEntry>();
  return nextEntry.promise;
}

const EVENT: LimitHitEvent = {
  reason: "rate_limited",
  provider: "p",
  model: "p/model",
  task: "harness",
  turnId: "turn-1",
  resetAtMs: 1_234,
};

describe("limit-hit events", () => {
  test("emission is off until explicitly enabled", () => {
    emitLimitHit(EVENT,);
    expect(entries,).toHaveLength(0,);
  });

  test("maps every ledger denial reason", () => {
    expect(limitHitReasonFromLedger("quota",),).toBe("quota_exhausted",);
    expect(limitHitReasonFromLedger("rpm",),).toBe("rpm_exceeded",);
    expect(limitHitReasonFromLedger("tokensPerDay",),).toBe("token_cap_exceeded",);
  });

  test("one structured warn line carries metadata only", async () => {
    const next = captureLimitHit();
    setLimitHitEventsEnabled(true,);
    emitLimitHit({ ...EVENT, prompt: "secret prompt", } as LimitHitEvent,);
    await next;

    const hits = entries.filter((entry,) => entry.message === "harness limit hit");
    expect(hits,).toHaveLength(1,);
    expect(hits[0]?.meta,).toEqual({
      reason: "rate_limited",
      provider: "p",
      model: "p/model",
      task: "harness",
      turnId: "turn-1",
      resetAtMs: 1_234,
    },);
  });
});
