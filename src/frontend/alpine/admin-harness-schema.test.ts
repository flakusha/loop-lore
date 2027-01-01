// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Admin harness permission schema contracts: the parked-ask payload,
 * the permissions list body, and the decision body must accept exactly
 * what the routes emit and reject obvious shape violations.
 *
 * Resource contract (parallel-safe): pure in-memory TypeBox validation —
 * no DOM, no DB, no ports, no shared globals, order-independent.
 */
import { Value, } from "@sinclair/typebox/value";
import { describe, expect, it, } from "bun:test";
import {
  decodeHarnessAdminSignals,
  HarnessAvailabilitySchema,
  HarnessEscalationDecisionResponse,
  HarnessEscalationsResponse,
  HarnessLedgerResponse,
  HarnessLedgerRowSchema,
  HarnessPendingEscalationSchema,
  HarnessPendingPermissionSchema,
  HarnessPermissionDecisionResponse,
  HarnessPermissionsResponse,
  HarnessQueueCancelResponse,
  HarnessQueuedTurnSchema,
  HarnessQueueEnqueueRequest,
  HarnessQueueEnqueueResponse,
  HarnessQueueResponse,
  HarnessQueueTurnStatusSchema,
  HarnessReportRowSchema,
  HarnessReportsNullable,
  HarnessReportsResponse,
  HarnessUsageResponse,
  HarnessUsageRowSchema,
} from "./admin-harness-schema";

/** A well-formed parked ask, as produced by the permission queue. */
const validPending = {
  id: "3f2504e0-4f89-11d3-9a0c-0305e82c3301",
  profile: "p",
  tool: "edit",
  input: { sessionId: "s", kind: "edit", },
  cwd: "/tmp/sandbox",
  arrival: 1_760_000_000_000,
};

describe("admin harness permission schemas", () => {
  it("HarnessPendingPermissionSchema accepts a queued ask (null tool allowed)", () => {
    expect(Value.Check(HarnessPendingPermissionSchema, validPending,),).toBe(true,);
    expect(Value.Check(HarnessPendingPermissionSchema, { ...validPending, tool: null, },),).toBe(true,);
  });

  it("HarnessPendingPermissionSchema rejects missing or mistyped fields", () => {
    expect(Value.Check(HarnessPendingPermissionSchema, { ...validPending, id: 7, },),).toBe(false,);
    const { arrival, ...withoutArrival } = validPending;
    expect(Value.Check(HarnessPendingPermissionSchema, withoutArrival,),).toBe(false,);
  });

  it("HarnessPermissionsResponse wraps the pending-ask array", () => {
    expect(Value.Check(HarnessPermissionsResponse, { items: [validPending,], },),).toBe(true,);
    expect(Value.Check(HarnessPermissionsResponse, { items: [], },),).toBe(true,);
    expect(Value.Check(HarnessPermissionsResponse, { items: [validPending, 3,], },),).toBe(false,);
    expect(Value.Check(HarnessPermissionsResponse, {},),).toBe(false,);
  });

  it("HarnessAvailabilitySchema accepts both verdict arms and rejects shape violations", () => {
    expect(Value.Check(HarnessAvailabilitySchema, { available: true, version: "opencode 9.9.9", },),).toBe(true,);
    expect(Value.Check(HarnessAvailabilitySchema, { available: true, version: null, },),).toBe(true,);
    expect(Value.Check(HarnessAvailabilitySchema, { available: false, reason: "nope", },),).toBe(true,);
    expect(Value.Check(HarnessAvailabilitySchema, { available: true, },),).toBe(false,);
    expect(Value.Check(HarnessAvailabilitySchema, { available: false, },),).toBe(false,);
  });

  it("HarnessPermissionDecisionResponse accepts only { ok: boolean }", () => {
    expect(Value.Check(HarnessPermissionDecisionResponse, { ok: true, },),).toBe(true,);
    expect(Value.Check(HarnessPermissionDecisionResponse, { ok: false, },),).toBe(true,);
    expect(Value.Check(HarnessPermissionDecisionResponse, { ok: "yes", },),).toBe(false,);
  });

  it("escalation queue schemas accept the route bodies", () => {
    const pending = {
      id: "esc-1",
      subjectId: "u-1",
      kind: "user",
      targetPath: "/etc",
      rationale: "need root",
      createdAt: "2026-01-01T00:00:00.000Z",
    };

    expect(Value.Check(HarnessPendingEscalationSchema, pending,),).toBe(true,);
    expect(Value.Check(HarnessPendingEscalationSchema, { ...pending, id: 7, },),).toBe(false,);
    expect(Value.Check(HarnessEscalationsResponse, { items: [pending,], },),).toBe(true,);
    expect(Value.Check(HarnessEscalationsResponse, { items: [pending, 3,], },),).toBe(false,);
    expect(Value.Check(HarnessEscalationDecisionResponse, { ok: true, },),).toBe(true,);
    expect(Value.Check(HarnessEscalationDecisionResponse, { ok: "yes", },),).toBe(false,);
  });
});

/** A well-formed queue turn's common fields, as the queue views emit them. */
const baseTurn = {
  id: "3f2504e0-4f89-11d3-9a0c-0305e82c3302",
  batchId: "batch-1",
  profile: "omp",
  prompt: "do the thing",
  chatId: "chat-1",
  actorId: "actor-1",
  createdAt: "2026-01-01T00:00:00.000Z",
  priority: 7,
};

describe("admin harness turn-queue schemas", () => {
  it("HarnessQueueTurnStatusSchema accepts known statuses only", () => {
    for (const status of ["queued", "running", "completed", "failed", "cancelled",]) {
      expect(Value.Check(HarnessQueueTurnStatusSchema, status,),).toBe(true,);
    }

    expect(Value.Check(HarnessQueueTurnStatusSchema, "moribund",),).toBe(false,);
    expect(Value.Check(HarnessQueueTurnStatusSchema, "",),).toBe(false,);
  });

  it("HarnessQueuedTurnSchema accepts every lifecycle arm", () => {
    expect(Value.Check(HarnessQueuedTurnSchema, { ...baseTurn, status: "queued", },),).toBe(true,);
    expect(
      Value.Check(HarnessQueuedTurnSchema, { ...baseTurn, status: "running", startedAt: "2026-01-02T00:00:00.000Z", },),
    ).toBe(true,);

    expect(Value.Check(HarnessQueuedTurnSchema, {
      ...baseTurn,
      status: "completed",
      startedAt: "2026-01-02T00:00:00.000Z",
      finishedAt: "2026-01-03T00:00:00.000Z",
      resultMessageId: "msg-9",
    },),).toBe(true,);

    expect(Value.Check(HarnessQueuedTurnSchema, {
      ...baseTurn,
      status: "failed",
      startedAt: null,
      finishedAt: "2026-01-03T00:00:00.000Z",
      errorCode: "interrupted",
      errorMessage: "process died",
    },),).toBe(true,);

    expect(Value.Check(HarnessQueuedTurnSchema, { ...baseTurn, status: "cancelled", finishedAt: null, },),).toBe(true,);
  });

  it("HarnessQueuedTurnSchema rejects unknown states and broken state fields", () => {
    // No status / no matching literal arm.
    expect(Value.Check(HarnessQueuedTurnSchema, baseTurn,),).toBe(false,);
    expect(Value.Check(HarnessQueuedTurnSchema, { ...baseTurn, status: "moribund", },),).toBe(false,);
    // Mistyped per-state fields.
    expect(Value.Check(HarnessQueuedTurnSchema, { ...baseTurn, status: "running", startedAt: 42, },),).toBe(false,);
    expect(Value.Check(HarnessQueuedTurnSchema, { ...baseTurn, status: "queued", priority: 1.5, },),).toBe(false,);
    expect(Value.Check(HarnessQueuedTurnSchema, {
      ...baseTurn,
      status: "completed",
      startedAt: "2026-01-02T00:00:00.000Z",
      finishedAt: "2026-01-03T00:00:00.000Z",
      // missing resultMessageId
    },),).toBe(false,);

    expect(Value.Check(HarnessQueuedTurnSchema, {
      ...baseTurn,
      status: "failed",
      startedAt: null,
      finishedAt: "2026-01-03T00:00:00.000Z",
      errorCode: "interrupted",
      // missing errorMessage
    },),).toBe(false,);

    expect(Value.Check(HarnessQueuedTurnSchema, { ...baseTurn, status: "cancelled", finishedAt: 7, },),).toBe(false,);
  });

  it("HarnessQueueResponse wraps the turn array", () => {
    const queued = { ...baseTurn, status: "queued", };
    expect(Value.Check(HarnessQueueResponse, { items: [queued,], },),).toBe(true,);
    expect(Value.Check(HarnessQueueResponse, { items: [], },),).toBe(true,);
    expect(Value.Check(HarnessQueueResponse, { items: [queued, 3,], },),).toBe(false,);
    expect(Value.Check(HarnessQueueResponse, {},),).toBe(false,);
  });

  it("HarnessQueueEnqueueResponse accepts { batchId, turnIds } only", () => {
    expect(Value.Check(HarnessQueueEnqueueResponse, { batchId: "batch-1", turnIds: ["t1", "t2",], },),).toBe(true,);
    expect(Value.Check(HarnessQueueEnqueueResponse, { batchId: "batch-1", turnIds: [], },),).toBe(true,);
    expect(Value.Check(HarnessQueueEnqueueResponse, { batchId: "batch-1", turnIds: [1,], },),).toBe(false,);
    expect(Value.Check(HarnessQueueEnqueueResponse, { batchId: "batch-1", },),).toBe(false,);
    expect(Value.Check(HarnessQueueEnqueueResponse, { turnIds: [], },),).toBe(false,);
  });

  it("HarnessQueueEnqueueRequest accepts turns with the four required fields", () => {
    const turn = { profile: "omp", prompt: "go", chatId: "c1", actorId: "a1", };
    expect(Value.Check(HarnessQueueEnqueueRequest, { turns: [turn,], },),).toBe(true,);
    expect(Value.Check(HarnessQueueEnqueueRequest, { turns: [turn,], batchId: "b1", },),).toBe(true,);
    expect(Value.Check(HarnessQueueEnqueueRequest, { turns: [], },),).toBe(true,);
    expect(Value.Check(HarnessQueueEnqueueRequest, { turns: [{ ...turn, prompt: "", },], },),).toBe(false,);
    expect(Value.Check(HarnessQueueEnqueueRequest, { turns: [{ profile: "omp", },], },),).toBe(false,);
    expect(Value.Check(HarnessQueueEnqueueRequest, {},),).toBe(false,);
  });

  it("HarnessQueueCancelResponse accepts only { ok: boolean }", () => {
    expect(Value.Check(HarnessQueueCancelResponse, { ok: true, },),).toBe(true,);
    expect(Value.Check(HarnessQueueCancelResponse, { ok: false, },),).toBe(true,);
    expect(Value.Check(HarnessQueueCancelResponse, { ok: "yes", },),).toBe(false,);
  });
});

/** A well-formed ledger row, as emitted by `GET /api/v1/harness/ledger`. */
const ledgerRow = {
  profile: "opencode",
  dispatchesInWindow: 7,
  tokensInDay: 12_345,
  quotaResetAt: 1_760_000_000,
};

/** A well-formed `/harness/usage` row, including the breaker snapshot. */
const usageRow = {
  profile: "omp",
  breakerOpen: true,
  breakerTrips: 2,
  breakerCooldownRemainingMs: 1_500,
};

describe("admin harness ledger schema + admin signals", () => {
  it("HarnessLedgerRowSchema accepts numeric and null quota resets", () => {
    expect(Value.Check(HarnessLedgerRowSchema, ledgerRow,),).toBe(true,);
    expect(Value.Check(HarnessLedgerRowSchema, { ...ledgerRow, quotaResetAt: null, },),).toBe(true,);
  });

  it("HarnessLedgerRowSchema rejects mistyped or missing counters", () => {
    expect(Value.Check(HarnessLedgerRowSchema, { ...ledgerRow, tokensInDay: "12345", },),).toBe(false,);
    expect(Value.Check(HarnessLedgerRowSchema, { ...ledgerRow, quotaResetAt: "soon", },),).toBe(false,);
    const { dispatchesInWindow, ...withoutCounter } = ledgerRow;
    expect(Value.Check(HarnessLedgerRowSchema, withoutCounter,),).toBe(false,);
  });

  it("HarnessLedgerResponse wraps the ledger rows and rejects malformed bodies", () => {
    expect(Value.Check(HarnessLedgerResponse, { items: [ledgerRow,], },),).toBe(true,);
    expect(Value.Check(HarnessLedgerResponse, { items: [], },),).toBe(true,);
    expect(Value.Check(HarnessLedgerResponse, { items: [ledgerRow, 3,], },),).toBe(false,);
    expect(Value.Check(HarnessLedgerResponse, {},),).toBe(false,);
  });

  it("HarnessUsageRowSchema accepts breaker state and rejects wrong shapes", () => {
    expect(Value.Check(HarnessUsageRowSchema, usageRow,),).toBe(true,);
    expect(Value.Check(HarnessUsageRowSchema, { ...usageRow, breakerOpen: "yes", },),).toBe(false,);
    const { breakerTrips, ...withoutTrips } = usageRow;
    expect(Value.Check(HarnessUsageRowSchema, withoutTrips,),).toBe(false,);
  });

  it("HarnessUsageResponse wraps decoded usage rows and rejects malformed bodies", () => {
    expect(Value.Check(HarnessUsageResponse, { items: [usageRow,], },),).toBe(true,);
    expect(Value.Check(HarnessUsageResponse, { items: [], },),).toBe(true,);
    expect(Value.Check(HarnessUsageResponse, { items: [{ ...usageRow, breakerOpen: null, },], },),).toBe(false,);
    expect(Value.Check(HarnessUsageResponse, {},),).toBe(false,);
  });

  it("decodeHarnessAdminSignals keeps only admin sample lines, dropping metadata and public families", () => {
    const exposition = [
      "# HELP loop_lore_harness_dispatch_total Harness dispatches",
      "# TYPE loop_lore_harness_dispatch_total counter",
      'loop_lore_harness_dispatch_total{profile="opencode"} 7',
      'loop_lore_harness_profile_dispatch_total{profile="opencode",task="chat"} 5',
      'loop_lore_harness_profile_quota_reset_epoch_seconds{profile="opencode"} 1760000000',
      'loop_lore_harness_profile_info{profile="opencode",version="1.0"} 1',
      'loop_lore_harness_profile_available{profile="opencode"} 1',
      'loop_lore_harness_requests_total{route="ledger"} 42',
      "loop_lore_harness_dispatch_total 3",
      "",
    ].join("\n",);

    expect(decodeHarnessAdminSignals(exposition,),).toEqual([
      'loop_lore_harness_dispatch_total{profile="opencode"} 7',
      'loop_lore_harness_profile_dispatch_total{profile="opencode",task="chat"} 5',
      'loop_lore_harness_profile_quota_reset_epoch_seconds{profile="opencode"} 1760000000',
      'loop_lore_harness_profile_info{profile="opencode",version="1.0"} 1',
      'loop_lore_harness_profile_available{profile="opencode"} 1',
    ],);
  });

  it("decodeHarnessAdminSignals returns no signals for empty or metadata-only scrapes", () => {
    expect(decodeHarnessAdminSignals("",),).toEqual([],);
    const metadata = "# HELP loop_lore_harness_dispatch_total x\n# TYPE loop_lore_harness_dispatch_total counter";
    expect(decodeHarnessAdminSignals(metadata,),).toEqual([],);
  });
});

/** A well-formed tooling report row, as served by `GET /api/v1/harness/reports`. */
const reportRow = {
  id: "rpt-1",
  ts: "2026-12-07T00:00:00.000Z",
  source: "harness",
  category: "spawn",
  tool: "omp",
  attempt: 1,
  max_attempts: 3,
  detail: "binary missing",
  duration_ms: 12,
  profile: "omp-main",
  branch: "dev",
  git_sha: "abc123",
  instance_id: "local",
  dedupe_key: "spawn:omp",
  count: 2,
  last_seen: "2026-12-07T00:00:01.000Z",
};

describe("admin harness tooling report schemas", () => {
  it("HarnessReportRowSchema accepts a wire row and rejects mistyped columns", () => {
    expect(Value.Check(HarnessReportRowSchema, reportRow,),).toBe(true,);
    expect(Value.Check(HarnessReportRowSchema, { ...reportRow, attempt: "1", },),).toBe(false,);
    const { id, ...withoutId } = reportRow;
    expect(Value.Check(HarnessReportRowSchema, withoutId,),).toBe(false,);
  });

  it("HarnessReportsResponse wraps report rows and rejects malformed bodies", () => {
    expect(Value.Check(HarnessReportsResponse, { items: [reportRow,], total: 1, },),).toBe(true,);
    expect(Value.Check(HarnessReportsResponse, { items: [], total: 0, },),).toBe(true,);
    expect(Value.Check(HarnessReportsResponse, { items: [reportRow, 3,], total: 2, },),).toBe(false,);
    expect(Value.Check(HarnessReportsResponse, { items: [], },),).toBe(false,);
  });

  it("HarnessReportsNullable accepts a list or null for parseOr fallback", () => {
    expect(Value.Check(HarnessReportsNullable, { items: [reportRow,], total: 1, },),).toBe(true,);
    expect(Value.Check(HarnessReportsNullable, null,),).toBe(true,);
    expect(Value.Check(HarnessReportsNullable, {},),).toBe(false,);
  });
});
