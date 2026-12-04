// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * PermissionQueue tests: auto-allow vs park, FIFO listing, human decisions,
 * typed failures, and withdrawal on connection death.
 *
 * Resource contract (parallel-safe): in-memory only — a per-test sandbox
 * directory (mkdtemp) feeds the policy's realpath check and is removed in
 * afterEach; the connection registry is a per-test Map. No DB, no ports,
 * no shared globals, order-independent.
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { mkdtempSync, rmSync, } from "node:fs";
import { createLogger, getChildLogger, type LogEntry, type Logger, setGlobalLogger, } from "../../logger";
import { PermissionAskGoneError, PermissionDecisionRefusedError, type PermissionOutcome, } from "./adapter-types";
import { PERMISSION_FAILURE, } from "./permission-failure";
import { advertisedPermissionOptions, answerCarriesDecision, wirePermissionOutcome, } from "./permission-outcome";
import type { PermissionRespondable, } from "./permission-queue";
import { PermissionQueue, } from "./permission-queue";

// TODO(env): bun-only — `bun:test` is Bun's test-runner API; add a node shim
// (node:test) when a node test target lands.

// The queue logs every auto-allow, park, and decision through the module
// child logger; a silent global logger exercises those real call sites
// (line coverage) without console noise or IO.
setGlobalLogger(createLogger({ console: false, dbEnabled: false, level: "error", },),);

/** The log entries the current test captured. */
const logEntries: LogEntry[] = [];

/** The child logger the queue logs through (flushed by the log assertions). */
let capture: Logger | null = null;

/**
 * Install a capturing global logger, so the queue's log entries are readable.
 * The queue logs through the memoized `harness-permission` child, so the
 * capture transport rides that child.
 */
function captureLogs(): void {
  const logger = createLogger({ console: false, dbEnabled: false, level: "info", },);
  setGlobalLogger(logger,);
  capture = getChildLogger("harness-permission",);
  capture?.addTransport({
    name: "capture",
    write: (entry,) => {
      logEntries.push(entry,);
      return Promise.resolve();
    },
    flush: () => Promise.resolve(),
  },);
}

/** Shared parent for per-test sandboxes (the repo's .tmp scratchpad). */
const TMP_ROOT = ".tmp/harness-permission-queue";

/** The decider every existing case uses: an admin may decide any ask. */
const ADMIN = { userId: "admin", isAdmin: true, };

/** Sandboxes created by the current test; removed after each. */
const sandboxes: string[] = [];

/** Per-test connection registry: profile → the outcomes it was sent. */
interface Harness {
  queue: PermissionQueue;
  outcomes: Map<string, PermissionOutcome[]>;
  root: string;
}

/**
 * A harness with one live profile "p" whose connection records every
 * outcome and answers with the wire shape the decision maps onto;
 * `dropConnection` simulates the connection dying.
 * @param advertised - the options the connection's harness advertised
 */
function harness(advertised: { optionId: string; kind: string }[] = [],): Harness & { dropConnection: () => void } {
  const root = mkdtempSync(TMP_ROOT,);
  sandboxes.push(root,);
  const outcomes = new Map<string, PermissionOutcome[]>();
  const options = advertisedPermissionOptions({ options: advertised, },);
  let live = true;
  const connectionFor = (profile: string,): PermissionRespondable | undefined => {
    if (!live) { return undefined; }
    return {
      respondPermission: (outcome,) => {
        const log = outcomes.get(profile,) ?? [];
        log.push(outcome,);
        outcomes.set(profile, log,);
        // Mirror the production adapter: a decision no advertised option can
        // carry is refused on the wire, never reported as delivered.
        const answer = wirePermissionOutcome(outcome, options,);
        if (!answerCarriesDecision(answer, outcome, options,)) {
          throw new PermissionDecisionRefusedError(answer,);
        }

        return answer;
      },
    };
  };

  return {
    queue: new PermissionQueue({ connection: connectionFor, },),
    outcomes,
    root,
    dropConnection: () => {
      live = false;
    },
  };
}

beforeEach(() => {
  logEntries.length = 0;
  captureLogs();
},);

afterEach(() => {
  logEntries.length = 0;
  setGlobalLogger(createLogger({ console: false, dbEnabled: false, level: "error", },),);
  while (sandboxes.length > 0) { rmSync(sandboxes.pop() ?? "", { recursive: true, force: true, },); }
},);

/** A write-shaped ask (kind edit); the sandbox root is only recorded. */
function editAsk(root: string,) {
  return {
    profile: "p",
    pending: { params: { sessionId: "s", kind: "edit", }, kind: "edit", },
    sandboxRoot: root,
  };
}

describe("PermissionQueue", () => {
  it("auto-allows a read-only in-sandbox ask without queueing it", async () => {
    // The allow rides the harness's advertised allow option: with no option
    // to carry it the production adapter refuses, so there is no auto-allow.
    const h = harness([{ optionId: "allow", kind: "allow_once", },],);
    const result = await h.queue.submit({
      profile: "p",
      pending: { params: { sessionId: "s", path: "notes.md", }, kind: "read", },
      sandboxRoot: h.root,
    },);

    expect(result.decision,).toBe("auto_allow",);
    expect(h.queue.pendingCount(),).toBe(0,);
    expect(h.outcomes.get("p",),).toEqual([{ outcome: "allow_once", },],);
  });

  it("parks a write ask with id/profile/tool/input/cwd/arrival", async () => {
    const h = harness();
    const result = await h.queue.submit(editAsk(h.root,),);

    if (result.decision !== "pending") { throw new Error("expected pending",); }
    const items = h.queue.listPending();
    expect(items,).toHaveLength(1,);
    expect(items[0]?.id,).toBe(result.id,);
    expect(items[0]?.profile,).toBe("p",);
    expect(items[0]?.tool,).toBe("edit",);
    expect(items[0]?.cwd,).toBe(h.root,);
    expect(items[0]?.arrival,).toBeGreaterThan(0,);
    expect(items[0]?.undeliverableReason,).toBeNull();
    expect(h.outcomes.get("p",),).toBeUndefined();
  });

  it("parks an unclassifiable ask instead of guessing", async () => {
    const h = harness();
    const result = await h.queue.submit({
      profile: "p",
      pending: { params: { sessionId: "s", }, kind: null, },
      sandboxRoot: h.root,
    },);

    expect(result.decision,).toBe("pending",);
  });

  it("lists pending asks FIFO by arrival", async () => {
    const h = harness();
    const first = await h.queue.submit(editAsk(h.root,),);
    const second = await h.queue.submit({ ...editAsk(h.root,), profile: "q", },);

    if (first.decision !== "pending" || second.decision !== "pending") { throw new Error("expected pending",); }
    expect(h.queue.listPending().map((e,) => e.id),).toEqual([first.id, second.id,],);
  });

  it("resolves two concurrent asks independently in any order", async () => {
    const h = harness();
    const first = await h.queue.submit(editAsk(h.root,),);
    const second = await h.queue.submit(editAsk(h.root,),);
    if (first.decision !== "pending" || second.decision !== "pending") { throw new Error("expected pending",); }

    expect(h.queue.resolve({ id: second.id, decision: "approve", decider: ADMIN, },),).toEqual({
      ok: false,
      code: "refused",
      message: 'the harness refused the decision - the tool call was refused (profile "p")',
    },);

    expect(h.queue.resolve({ id: first.id, decision: "deny", decider: ADMIN, },),).toEqual({
      ok: true,
      answer: { outcome: "cancelled", },
    },);

    expect(h.queue.pendingCount(),).toBe(0,);
    expect(h.outcomes.get("p",),).toEqual([{ outcome: "allow_once", }, { outcome: "reject_once", },],);
  });

  it("approve answers allow_once and deny answers reject_once", async () => {
    // Both decisions ride what the harness advertised: the allow option
    // carries the approval, and the denial falls back to the protocol's
    // cancellation — the only shape that can carry it.
    const h = harness([{ optionId: "allow", kind: "allow_once", },],);
    const a = await h.queue.submit(editAsk(h.root,),);
    const b = await h.queue.submit({ ...editAsk(h.root,), profile: "q", },);
    if (a.decision !== "pending" || b.decision !== "pending") { throw new Error("expected pending",); }

    expect(h.queue.resolve({ id: a.id, decision: "deny", decider: ADMIN, },),).toEqual({
      ok: true,
      answer: { outcome: "cancelled", },
    },);

    expect(h.queue.resolve({ id: b.id, decision: "approve", decider: ADMIN, },),).toEqual({
      ok: true,
      answer: { outcome: "selected", optionId: "allow", },
    },);

    expect(h.outcomes.get("p",),).toEqual([{ outcome: "reject_once", },],);
    expect(h.outcomes.get("q",),).toEqual([{ outcome: "allow_once", },],);
  });

  it("an unknown request id is a typed failure, not a throw", () => {
    const h = harness();
    expect(h.queue.resolve({ id: "ghost", decision: "approve", decider: ADMIN, },),).toEqual({
      ok: false,
      code: "unknown_request",
      message: 'no pending permission request with id "ghost"',
    },);
  });

  it("a decided ask cannot be decided twice", async () => {
    const h = harness();
    const parked = await h.queue.submit(editAsk(h.root,),);
    if (parked.decision !== "pending") { throw new Error("expected pending",); }
    h.queue.resolve({ id: parked.id, decision: "deny", decider: ADMIN, },);

    const twice = h.queue.resolve({ id: parked.id, decision: "approve", decider: ADMIN, },);
    expect(!twice.ok && twice.code,).toBe("unknown_request",);
  });

  it("approving without a live connection fails typed and keeps the entry", async () => {
    const h = harness();
    const parked = await h.queue.submit(editAsk(h.root,),);
    if (parked.decision !== "pending") { throw new Error("expected pending",); }
    h.dropConnection();

    const result = h.queue.resolve({ id: parked.id, decision: "approve", decider: ADMIN, },);
    if (result.ok) { throw new Error("expected a typed failure",); }
    expect(result.code,).toBe("no_connection",);
    expect(h.queue.pendingCount(),).toBe(1,);
  });

  it("denying without a live connection drops the dead ask", async () => {
    const h = harness();
    const parked = await h.queue.submit(editAsk(h.root,),);
    if (parked.decision !== "pending") { throw new Error("expected pending",); }
    h.dropConnection();

    const result = h.queue.resolve({ id: parked.id, decision: "deny", decider: ADMIN, },);
    if (result.ok) { throw new Error("expected a typed failure",); }
    expect(result.code,).toBe("no_connection",);
    expect(h.queue.pendingCount(),).toBe(0,);
  });

  it("does not report a decision the harness refused as decided", async () => {
    const root = mkdtempSync(TMP_ROOT,);
    sandboxes.push(root,);
    const queue = new PermissionQueue({
      connection: () => ({
        respondPermission: () => {
          throw new PermissionDecisionRefusedError({ outcome: "cancelled", },);
        },
      }),
    },);

    const parked = await queue.submit(editAsk(root,),);
    if (parked.decision !== "pending") { throw new Error("expected pending",); }

    const result = queue.resolve({ id: parked.id, decision: "approve", decider: ADMIN, },);
    if (result.ok) { throw new Error("expected a typed failure",); }
    // A refusal is not a vanished ask: it has its own code.
    expect(result.code,).toBe(PERMISSION_FAILURE.refused,);
    expect(result.message,).toContain("the harness refused the decision",);
    // The ask was answered on the wire, so the row goes with it.
    expect(queue.pendingCount(),).toBe(0,);
  });

  it("reports a denial the harness answered as delivered, with the wire shape", async () => {
    const h = harness();
    const parked = await h.queue.submit({
      profile: "p",
      pending: {
        params: {
          sessionId: "s",
          kind: "edit",
          options: [{ optionId: "allow", name: "Allow", kind: "allow_once", },],
        },
        kind: "edit",
      },
      sandboxRoot: h.root,
    },);

    if (parked.decision !== "pending") { throw new Error("expected pending",); }

    const result = h.queue.resolve({ id: parked.id, decision: "deny", decider: ADMIN, },);

    // No advertised option can carry the denial, so the wire answer is the
    // protocol's cancellation - and the queue reports the denial as DELIVERED,
    // never as an approval.
    expect(result.ok,).toBe(true,);
    if (!result.ok) { throw new Error("expected the denial to be delivered",); }
    expect(result.answer,).toEqual({ outcome: "cancelled", },);
    expect(h.outcomes.get("p",),).toEqual([{ outcome: "reject_once", },],);
  });

  it("delivers a denial the harness cannot carry as the protocol's cancellation", async () => {
    const h = harness([{ optionId: "allow", kind: "allow_once", },],);
    const parked = await h.queue.submit({
      profile: "p",
      pending: {
        params: {
          sessionId: "s",
          kind: "edit",
          options: [{ optionId: "allow", name: "Allow", kind: "allow_once", },],
        },
        kind: "edit",
      },
      sandboxRoot: h.root,
    },);

    if (parked.decision !== "pending") { throw new Error("expected pending",); }

    const result = h.queue.resolve({ id: parked.id, decision: "deny", decider: ADMIN, },);

    // Only allow-polarity options were advertised, so none can carry the
    // denial: the wire answer is the protocol's cancellation. The tool call is
    // refused and the decision IS delivered - never as an approval.
    expect(result.ok,).toBe(true,);
    if (!result.ok) { throw new Error("expected the denial to be delivered",); }
    expect(result.answer,).toEqual({ outcome: "cancelled", },);
    expect(h.outcomes.get("p",),).toEqual([{ outcome: "reject_once", },],);
  });

  it("reports the approval's wire answer when an advertised option carries it", async () => {
    const h = harness([{ optionId: "allow", kind: "allow_once", },],);
    const parked = await h.queue.submit({
      profile: "p",
      pending: {
        params: {
          sessionId: "s",
          kind: "edit",
          options: [{ optionId: "allow", name: "Allow", kind: "allow_once", },],
        },
        kind: "edit",
      },
      sandboxRoot: h.root,
    },);

    if (parked.decision !== "pending") { throw new Error("expected pending",); }

    const result = h.queue.resolve({ id: parked.id, decision: "approve", decider: ADMIN, },);

    // The advertised allow option carries the approval, so the wire answer
    // names it - not the fallback the empty option list would produce.
    expect(result.ok,).toBe(true,);
    if (!result.ok) { throw new Error("expected the approval to be delivered",); }
    expect(result.answer,).toEqual({ outcome: "selected", optionId: "allow", },);
  });

  it("logs the wire answer next to the decision", async () => {
    const h = harness([{ optionId: "allow", kind: "allow_once", },],);
    const parked = await h.queue.submit({
      profile: "p",
      pending: {
        params: {
          sessionId: "s",
          kind: "edit",
          options: [{ optionId: "allow", name: "Allow", kind: "allow_once", },],
        },
        kind: "edit",
      },
      sandboxRoot: h.root,
    },);

    if (parked.decision !== "pending") { throw new Error("expected pending",); }

    h.queue.resolve({ id: parked.id, decision: "approve", decider: ADMIN, },);
    await capture?.flush();

    // The operator reads the log: it names the decision AND the answer that
    // went on the wire, so a decision is never read as the other one.
    const entry = logEntries.find((item,) => item.message === "harness permission decided");
    expect(entry?.meta?.decision,).toBe("approve",);
    expect(entry?.meta?.answer,).toEqual({ outcome: "selected", optionId: "allow", },);
  });

  it("withdrawProfile drops the profile's asks and reports their ids", async () => {
    const h = harness();
    const parked = await h.queue.submit(editAsk(h.root,),);
    await h.queue.submit({ ...editAsk(h.root,), profile: "q", },);
    if (parked.decision !== "pending") { throw new Error("expected pending",); }

    expect(h.queue.withdrawProfile("p",),).toEqual([parked.id,],);
    expect(h.queue.pendingCount(),).toBe(1,);
    expect(h.queue.listPending()[0]?.profile,).toBe("q",);
  });

  it("a connection that rejects the decision fails typed and keeps the entry", async () => {
    const root = mkdtempSync(TMP_ROOT,);
    sandboxes.push(root,);
    const queue = new PermissionQueue({
      connection: () => ({
        respondPermission: () => {
          throw new Error("channel closed",);
        },
      }),
    },);

    const parked = await queue.submit(editAsk(root,),);
    if (parked.decision !== "pending") { throw new Error("expected pending",); }

    const result = queue.resolve({ id: parked.id, decision: "approve", decider: ADMIN, },);
    if (result.ok) { throw new Error("expected a typed failure",); }
    expect(result.code,).toBe("not_delivered",);
    expect(result.message,).toBe('profile "p" did not accept the decision',);
    expect(queue.pendingCount(),).toBe(1,);

    // The row says WHY it is parked: a retry may still deliver the decision.
    expect(queue.listPending()[0]?.undeliverableReason,).toContain("could not be delivered",);
  });

  it("a decision against an ask the harness no longer holds says so and drops the row", async () => {
    const root = mkdtempSync(TMP_ROOT,);
    sandboxes.push(root,);
    const queue = new PermissionQueue({
      connection: () => ({
        respondPermission: () => {
          throw new PermissionAskGoneError();
        },
      }),
    },);

    const parked = await queue.submit(editAsk(root,),);
    if (parked.decision !== "pending") { throw new Error("expected pending",); }

    const result = queue.resolve({ id: parked.id, decision: "approve", decider: ADMIN, },);
    if (result.ok) { throw new Error("expected a typed failure",); }
    expect(result.code,).toBe("ask_gone",);

    // Nothing is left to decide: the row goes with the ask.
    expect(queue.pendingCount(),).toBe(0,);
  });

  it("an auto-allow whose delivery fails transiently parks the ask with the reason", async () => {
    const root = mkdtempSync(TMP_ROOT,);
    sandboxes.push(root,);
    const queue = new PermissionQueue({
      connection: () => ({
        respondPermission: () => {
          throw new Error("channel closed",);
        },
      }),
    },);

    // The runtime submits fire-and-forget: an undeliverable decision must be
    // a parked ask, never a rejection that escapes the queue.
    const result = await queue.submit({
      profile: "p",
      pending: { params: { sessionId: "s", path: "notes.md", }, kind: "read", },
      sandboxRoot: root,
    },);

    expect(result.decision,).toBe("pending",);
    expect(queue.pendingCount(),).toBe(1,);
    expect(queue.listPending()[0]?.undeliverableReason,).toContain("could not be delivered",);
  });

  it("an auto-allow whose ask is gone drops the ask instead of parking a dead row", async () => {
    const root = mkdtempSync(TMP_ROOT,);
    sandboxes.push(root,);
    const queue = new PermissionQueue({
      connection: () => ({
        respondPermission: () => {
          throw new PermissionAskGoneError();
        },
      }),
    },);

    const result = await queue.submit({
      profile: "p",
      pending: { params: { sessionId: "s", path: "notes.md", }, kind: "read", },
      sandboxRoot: root,
    },);

    // The harness no longer holds the ask: there is nothing left to decide,
    // so no row is parked and none can ever clear.
    expect(result.decision,).toBe("withdrawn",);
    expect(queue.pendingCount(),).toBe(0,);
  });

  it("an auto-allow the harness refused logs the wire answer and drops the ask", async () => {
    const root = mkdtempSync(TMP_ROOT,);
    sandboxes.push(root,);
    const queue = new PermissionQueue({
      connection: () => ({
        respondPermission: () => {
          throw new PermissionDecisionRefusedError({ outcome: "cancelled", },);
        },
      }),
    },);

    const result = await queue.submit({
      profile: "p",
      pending: { params: { sessionId: "s", path: "notes.md", }, kind: "read", },
      sandboxRoot: root,
    },);

    // The ask was answered on the wire with a refusal: nothing is left to
    // decide, so no row is parked — and the log names the answer it sent.
    expect(result.decision,).toBe("withdrawn",);
    expect(queue.pendingCount(),).toBe(0,);
    await capture?.flush();
    const entry = logEntries.find((item,) => item.message === "harness permission decision refused");
    expect(entry?.meta?.answer,).toEqual({ outcome: "cancelled", },);
  });

  it("a withdrawal that lands while the ask is classified strands no row", async () => {
    const h = harness();

    // The withdrawal lands while the classification is still in flight: the
    // ask is answered by the cancellation, so parking it would strand a row
    // no decision can ever clear.
    const submitted = h.queue.submit(editAsk(h.root,),);
    h.queue.withdrawProfile("p",);

    const result = await submitted;
    expect(result.decision,).toBe("withdrawn",);
    expect(h.queue.pendingCount(),).toBe(0,);
  });

  it("idle() settles once concurrent submits finish", async () => {
    const h = harness();
    const inFlight = [h.queue.submit(editAsk(h.root,),), h.queue.submit(editAsk(h.root,),),];
    await h.queue.idle();

    for (const settled of await Promise.all(inFlight,)) {
      expect(settled.decision,).toBe("pending",);
    }

    await h.queue.idle(); // idempotent when nothing is in flight
  });

  it("an auto-allowable ask through a missing connection parks, never auto-allows", async () => {
    const h = harness();
    h.dropConnection();
    const result = await h.queue.submit({
      profile: "p",
      pending: { params: { sessionId: "s", path: "notes.md", }, kind: "read", },
      sandboxRoot: h.root,
    },);

    expect(result.decision,).toBe("pending",);
  });
});

describe("PermissionQueue — two threads on ONE profile", () => {
  /**
   * A queue whose resolver answers each ask on its OWN thread's connection;
   * a shared (thread-less) ask resolves to nothing, so a decision that
   * reaches a thread's child proves the thread-aware lookup.
   */
  function threaded(advertised: { optionId: string; kind: string }[],) {
    const root = mkdtempSync(TMP_ROOT,);
    sandboxes.push(root,);
    const options = advertisedPermissionOptions({ options: advertised, },);
    const sent = new Map<string, PermissionOutcome[]>();
    const queue = new PermissionQueue({
      connection: (_profile, threadId,) => {
        if (threadId === undefined) { return undefined; }
        return {
          respondPermission: (outcome,) => {
            const seen = sent.get(threadId,) ?? [];
            seen.push(outcome,);
            sent.set(threadId, seen,);
            const answer = wirePermissionOutcome(outcome, options,);
            if (!answerCarriesDecision(answer, outcome, options,)) {
              throw new PermissionDecisionRefusedError(answer,);
            }

            return answer;
          },
        };
      },
    },);

    return { queue, sent, root, };
  }

  /** A write-shaped ask bound to one thread, owned by one user. */
  function threadAsk(root: string, threadId: string, ownerUserId = "user-a",) {
    return {
      profile: "p",
      threadId,
      ownerUserId,
      pending: { params: { sessionId: "s", kind: "edit", }, kind: "edit", },
      sandboxRoot: root,
    };
  }

  it("answers a thread's parked decision on that thread's own connection", async () => {
    const { queue, sent, root, } = threaded([{ optionId: "allow", kind: "allow_once", },],);
    const a = await queue.submit(threadAsk(root, "t-a",),);
    const b = await queue.submit(threadAsk(root, "t-b",),);
    if (a.decision !== "pending" || b.decision !== "pending") { throw new Error("expected both asks to park",); }

    expect(queue.listPending().map((entry,) => entry.threadId),).toEqual(["t-a", "t-b",],);
    expect(queue.resolve({ id: a.id, decision: "approve", decider: ADMIN, },).ok,).toBe(true,);
    expect(sent.get("t-a",),).toEqual([{ outcome: "allow_once", },],);
    // The OTHER thread's child never saw a decision.
    expect(sent.get("t-b",),).toBeUndefined();
    expect(queue.pendingCount(),).toBe(1,);
  });

  it("auto-allows a thread's read ask on the thread's own connection", async () => {
    const { queue, sent, root, } = threaded([{ optionId: "allow", kind: "allow_once", },],);
    const result = await queue.submit({
      profile: "p",
      threadId: "t-a",
      pending: { params: { sessionId: "s", path: "notes.md", }, kind: "read", },
      sandboxRoot: root,
    },);

    expect(result.decision,).toBe("auto_allow",);
    expect(sent.get("t-a",),).toEqual([{ outcome: "allow_once", },],);
    expect(sent.get("t-b",),).toBeUndefined();
  });

  it("a withdrawal from one thread leaves the other thread's ask pending", async () => {
    const { queue, sent, root, } = threaded([{ optionId: "allow", kind: "allow_once", },],);
    const a = await queue.submit(threadAsk(root, "t-a",),);
    const b = await queue.submit(threadAsk(root, "t-b",),);
    if (a.decision !== "pending" || b.decision !== "pending") { throw new Error("expected both asks to park",); }

    expect(queue.withdrawProfile("p", "t-b",),).toEqual([b.id,],);
    expect(queue.pendingCount(),).toBe(1,);
    expect(queue.listPending()[0]?.id,).toBe(a.id,);

    // Thread A's ask survives and is still decidable — on thread A's child.
    expect(queue.resolve({ id: a.id, decision: "approve", decider: ADMIN, },).ok,).toBe(true,);
    expect(sent.get("t-a",),).toEqual([{ outcome: "allow_once", },],);
    expect(sent.get("t-b",),).toBeUndefined();
  });

  it("lets only the owner or an admin decide an ask - the id is not the authority", async () => {
    const { queue, sent, root, } = threaded([{ optionId: "allow", kind: "allow_once", },],);
    const a = await queue.submit(threadAsk(root, "t-a", "user-a",),);
    if (a.decision !== "pending") { throw new Error("expected the ask to park",); }

    // Another user's thread cannot decide it: a typed failure, never a throw.
    const foreign = queue.resolve({ id: a.id, decision: "approve", decider: { userId: "user-b", isAdmin: false, }, },);
    expect(foreign.ok,).toBe(false,);
    expect(foreign.ok === false ? foreign.code : "",).toBe("not_owner",);
    expect(sent.get("t-a",),).toBeUndefined();
    expect(queue.pendingCount(),).toBe(1,);

    // The owner decides their own ask.
    const own = queue.resolve({ id: a.id, decision: "approve", decider: { userId: "user-a", isAdmin: false, }, },);
    expect(own.ok,).toBe(true,);
    expect(sent.get("t-a",),).toEqual([{ outcome: "allow_once", },],);
    expect(queue.pendingCount(),).toBe(0,);
  });

  it("refuses a non-admin a shared ask, which no thread owns", async () => {
    const root = mkdtempSync(TMP_ROOT,);
    sandboxes.push(root,);
    const queue = new PermissionQueue({ connection: () => undefined, },);
    const shared = await queue.submit({
      profile: "p",
      pending: { params: { sessionId: "s", kind: "edit", }, kind: "edit", },
      sandboxRoot: root,
    },);

    if (shared.decision !== "pending") { throw new Error("expected the ask to park",); }

    const refused = queue.resolve({
      id: shared.id,
      decision: "approve",
      decider: { userId: "user-a", isAdmin: false, },
    },);

    expect(refused.ok,).toBe(false,);
    expect(refused.ok === false ? refused.code : "",).toBe("not_owner",);

    // An admin passes the owner check and reaches the delivery step (this
    // queue has no connection, so the ask is dropped as unreachable).
    const admin = queue.resolve({ id: shared.id, decision: "deny", decider: ADMIN, },);
    expect(admin.ok,).toBe(false,);
    expect(admin.ok === false ? admin.code : "",).toBe("no_connection",);
    expect(queue.pendingCount(),).toBe(0,);
  });
});
