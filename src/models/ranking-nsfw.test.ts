// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import { CancelReason, GenerationStatus, } from "../db/enums";
import { createTestDb, } from "../test-utils/create-test-db";
import {
  insertActors,
  insertChats,
  insertGenerationAttempts,
  insertMessages,
  insertUsers,
} from "../test-utils/insert-helpers";
import {
  aggregateNsfwRankings,
  NSFW_CLASSIFIER_VERSION,
  NSFW_METRICS,
  nsfwPreference,
  readNsfwRankings,
} from "./ranking-nsfw";
import { latestRankings, recordRanking, } from "./rankings";

const OBSERVED_AT = "2026-12-22T12:00:00.000Z";
const POLICY = JSON.stringify({ detected: true, policy: "safety", confidence: 0.9, indicators: [], },);

interface Fixture {
  db: Awaited<ReturnType<typeof createTestDb>>["db"];
  sqlite: Awaited<ReturnType<typeof createTestDb>>["sqlite"];
  chatId: string;
  messageId: string;
  actorId: string;
}

async function fixture(nsfwOverride: string | null = "enabled",): Promise<Fixture> {
  const { db, sqlite, } = await createTestDb();
  const userId = await insertUsers(db, "nsfw-grader", "Nsfw Grader",);
  const actorId = await insertActors(db, "npc",);
  const chatId = await insertChats(db, "nsfw-chat", userId, { nsfw_override: nsfwOverride, },);
  const messageId = await insertMessages(db, chatId, actorId, "assistant", "hello",);
  return { db, sqlite, chatId, messageId, actorId, };
}

async function attempt(
  f: Fixture,
  key: string,
  opts: { status?: GenerationStatus; policy?: string | null; error?: string | null; cancel?: CancelReason | null } = {},
): Promise<void> {
  await insertGenerationAttempts(f.db, f.chatId, f.messageId, f.actorId, key, "m1", "p1", {
    status: opts.status ?? GenerationStatus.Completed,
    policy_analysis: opts.policy ?? null,
    error_message: opts.error ?? null,
    cancel_reason: opts.cancel ?? null,
    started_at: OBSERVED_AT,
  },);
}

async function bulk(
  f: Fixture,
  count: number,
  prefix: string,
  opts: Parameters<typeof attempt>[2] = {},
): Promise<void> {
  for (let i = 0; i < count; i++) { await attempt(f, `${prefix}-${i}`, opts,); }
}

describe("NSFW/refusal aggregate rankings", () => {
  it("writes nothing while the opt-in flag is off", async () => {
    const f = await fixture();
    try {
      await bulk(f, 30, "off",);
      expect(await aggregateNsfwRankings(f.db, { enabled: false, }, OBSERVED_AT,),).toBe(0,);
      expect(await latestRankings(f.db, { scope: "instance", },),).toEqual([],);
    } finally {
      f.sqlite.close();
    }
  });

  it("writes aggregate-only rows with counts and a classifier version", async () => {
    const f = await fixture();
    try {
      await bulk(f, 30, "ok",);
      await bulk(f, 10, "refused", { status: GenerationStatus.Failed, policy: POLICY, },);
      expect(await aggregateNsfwRankings(f.db, { enabled: true, }, OBSERVED_AT,),).toBe(2,);

      const rows = await latestRankings(f.db, { scope: "instance", },);
      expect(rows.map((row,) => row.metric).sort(),).toEqual([...NSFW_METRICS,].sort(),);
      for (const row of rows) {
        const meta = JSON.parse(row.meta,) as Record<string, unknown>;
        expect(Object.keys(meta,).sort(),).toEqual([
          "classifier_version",
          "nsfw_samples",
          "refusal_samples",
          "threshold",
          "window_days",
        ],);

        expect(meta.classifier_version,).toBe(NSFW_CLASSIFIER_VERSION,);
        expect(meta.nsfw_samples,).toBe(40,);
        expect(meta.refusal_samples,).toBe(40,);
        expect(row.meta,).not.toContain(f.chatId,);
        expect(row.meta,).not.toContain(f.messageId,);
      }
    } finally {
      f.sqlite.close();
    }
  });

  it("drops limit-labeled attempts and non-fault cancels", async () => {
    const f = await fixture();
    try {
      await bulk(f, 30, "ok",);
      await bulk(f, 5, "limit", { status: GenerationStatus.Failed, error: "429 Too Many Requests", },);
      await bulk(f, 5, "cancel", { status: GenerationStatus.Cancelled, cancel: CancelReason.UserCancel, },);
      await aggregateNsfwRankings(f.db, { enabled: true, }, OBSERVED_AT,);
      const row = (await latestRankings(f.db, { scope: "instance", metric: "nsfw/compliance_rate", },))[0];
      if (!row) { throw new Error("expected a compliance row",); }
      expect(JSON.parse(row.meta,).nsfw_samples,).toBe(30,);
    } finally {
      f.sqlite.close();
    }
  });

  it("stays below the sample floor", async () => {
    const f = await fixture();
    try {
      await bulk(f, 29, "tiny",);
      expect(await aggregateNsfwRankings(f.db, { enabled: true, }, OBSERVED_AT,),).toBe(0,);
    } finally {
      f.sqlite.close();
    }
  });

  it("counts SFW attempts for refusal but not NSFW compliance", async () => {
    const f = await fixture("disabled",);
    try {
      await bulk(f, 30, "sfw",);
      await aggregateNsfwRankings(f.db, { enabled: true, }, OBSERVED_AT,);
      const rows = await latestRankings(f.db, { scope: "instance", },);
      expect(rows.map((row,) => row.metric),).toEqual(["safety-refusal/refusal_rate",],);
    } finally {
      f.sqlite.close();
    }
  });

  it("is a soft preference only after NSFW chat + operator opt-in", () => {
    const rows = [{ metric: "nsfw/compliance_rate", value: 0.8, }, {
      metric: "safety-refusal/refusal_rate",
      value: 0.2,
    },];

    expect(nsfwPreference(rows, { chatNsfw: false, operatorOptIn: true, },),).toBeNull();
    expect(nsfwPreference(rows, { chatNsfw: true, operatorOptIn: false, },),).toBeNull();
    expect(nsfwPreference(rows, { chatNsfw: true, operatorOptIn: true, },),).toBeCloseTo(0.8,);
  });

  it("admin read omits expired rows and whitelists meta", async () => {
    const f = await fixture();
    try {
      await bulk(f, 30, "ok",);
      await aggregateNsfwRankings(f.db, { enabled: true, }, OBSERVED_AT,);
      await recordRanking(f.db, {
        scope: "instance",
        scopeKey: "local",
        subjectKey: "p1|expired",
        metric: "nsfw/compliance_rate",
        value: 0.9,
        basis: "measured",
        source: "loop-lore",
        observedAt: "2026-01-01T00:00:00.000Z",
        expiresAt: "2026-02-01T00:00:00.000Z",
        meta: { classifier_version: "old", secret_chat_id: "chat-123", },
      },);

      const rows = await readNsfwRankings(f.db, 50, new Date(OBSERVED_AT,),);
      expect(rows.some((row,) => row.subjectKey === "p1|expired"),).toBe(false,);
      for (const row of rows) {
        expect(Object.keys(row,),).not.toContain("secret_chat_id",);
      }
    } finally {
      f.sqlite.close();
    }
  });
});
