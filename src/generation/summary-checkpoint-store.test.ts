import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { randomUUID, } from "node:crypto";
import { MessageRole, } from "../db/enums";
import { createLogger, } from "../logger";
import { createTestDb, type TestDb, } from "../test-utils/create-test-db";
import { insertActors, insertChats, insertMessages, insertUsers, } from "../test-utils/insert-helpers";
import { ContextCompactor, } from "./context-compactor";
import type { GenerationMessage, } from "./gen-types-options";
import {
  checkpointFromMetadata,
  checkpointSpan,
  compactMessagesBestEffort,
  compactWithCheckpoint,
  loadCheckpoint,
  SUMMARY_CHECKPOINT_METADATA_KEY,
} from "./summary-checkpoint";

/** Long enough that six rows exceed the 0.85 threshold of a 100-token budget. */
const ROW = "x".repeat(400,);

describe("summary checkpoint persistence", () => {
  let tdb: TestDb;
  let ownerId: string;
  let chatId: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    tdb = await createTestDb();
    ownerId = randomUUID();
    await insertUsers(tdb.db, `owner-${ownerId}`, "Owner", { id: ownerId, } as never,);
    await insertActors(tdb.db, "Owner", { id: ownerId, user_id: ownerId, owner_id: ownerId, } as never,);
    chatId = randomUUID();
    await insertChats(tdb.db, "Checkpoint", ownerId, { id: chatId, type: "direct", mode: "direct", } as never,);
  },);

  afterAll(async () => {
    await tdb.db.destroy();
  },);

  /** Persist `count` history rows and return them as assembled prompt messages. */
  async function history(count: number,): Promise<GenerationMessage[]> {
    const out: GenerationMessage[] = [];
    for (let i = 0; i < count; i++) {
      const content = `${ROW} #${i}`;
      const id = await insertMessages(tdb.db, chatId, ownerId, MessageRole.User, content,);
      out.push({ id, role: "user", content, },);
    }

    return out;
  }

  /** Summarizer that records how often it was actually invoked. */
  function countingSummarizer(): { summarizer: () => string; calls: () => number } {
    let calls = 0;
    return {
      summarizer: () => {
        calls += 1;
        return `SUMMARY-${calls}`;
      },
      calls: () => calls,
    };
  }

  test("reuses one persisted summary for an identical range and branch", async () => {
    const messages = await history(6,);
    const counter = countingSummarizer();
    const compactor = new ContextCompactor({ keepLast: 2, summarizer: counter.summarizer, },);
    const opts = { database: tdb.db, messages, tokenBudget: 100, branchId: "branch-a", compactor, };

    const first = await compactWithCheckpoint(opts,);
    const second = await compactWithCheckpoint(opts,);

    expect(first.compacted,).toBe(true,);
    expect(second.compacted,).toBe(true,);
    expect(second.summary,).toBe(first.summary,);
    // Measured effect: one summary instead of two.
    expect(counter.calls(),).toBe(1,);
  });

  test("best-effort helper compacts an over-budget prompt and leaves a small one alone", async () => {
    const messages = await history(20,);
    const compacted = await compactMessagesBestEffort(tdb.db, undefined, messages, 100,);

    expect(compacted.length,).toBeLessThan(messages.length,);
    expect(compacted.some((m,) => m.content?.includes("[Conversation Summary]",)),).toBe(true,);

    const small: GenerationMessage[] = [{ role: "user", content: "hi", },];
    expect(await compactMessagesBestEffort(tdb.db, undefined, small, 100,),).toEqual(small,);
  });

  test("recomputes after a message is appended to the folded range", async () => {
    const messages = await history(6,);
    const counter = countingSummarizer();
    const compactor = new ContextCompactor({ keepLast: 2, summarizer: counter.summarizer, },);
    const opts = { database: tdb.db, messages, tokenBudget: 100, branchId: "branch-a", compactor, };

    await compactWithCheckpoint(opts,);
    const extra = await history(1,);
    const second = await compactWithCheckpoint({ ...opts, messages: [...messages, ...extra,], },);

    expect(second.compacted,).toBe(true,);
    expect(counter.calls(),).toBe(2,);
  });

  test("never reuses a summary stamped on another branch", async () => {
    const messages = await history(6,);
    const counter = countingSummarizer();
    const compactor = new ContextCompactor({ keepLast: 2, summarizer: counter.summarizer, },);
    const base = { database: tdb.db, messages, tokenBudget: 100, compactor, };

    const first = await compactWithCheckpoint({ ...base, branchId: "branch-a", },);
    const second = await compactWithCheckpoint({ ...base, branchId: "branch-b", },);

    expect(first.summary,).toBe("SUMMARY-1",);
    expect(second.summary,).toBe("SUMMARY-2",);
    expect(counter.calls(),).toBe(2,);

    const anchor = checkpointSpan(compactor.plan(messages, 100,)!.older,)!.anchorId;
    expect((await loadCheckpoint(tdb.db, anchor,))?.branchId,).toBe("branch-b",);
  });

  test("invalidates the checkpoint when a covered message is edited", async () => {
    const messages = await history(6,);
    const counter = countingSummarizer();
    const compactor = new ContextCompactor({ keepLast: 2, summarizer: counter.summarizer, },);
    const opts = { database: tdb.db, messages, tokenBudget: 100, branchId: "branch-a", compactor, };

    await compactWithCheckpoint(opts,);
    const edited = messages.map((m, i,) => i === 0 ? { ...m, content: `${m.content} edited`, } : m);
    await compactWithCheckpoint({ ...opts, messages: edited, },);

    expect(counter.calls(),).toBe(2,);
  });

  test("threads compactionStrategy/keepLast/threshold from config", async () => {
    const messages = await history(10,);
    // 10 rows * ~101 tokens = ~1010 tokens. 0.5 threshold of 1500 = 750 → over.
    const cfg = {
      prompt: {
        compactionStrategy: "truncate",
        compactionKeepLast: 3,
        compactionThreshold: 0.5,
      },
    } as never;

    const result = await compactWithCheckpoint({
      database: tdb.db,
      messages,
      tokenBudget: 1500,
      branchId: "branch-t",
      config: cfg,
    },);

    expect(result.compacted,).toBe(true,);
    expect(result.summary,).toBeUndefined();
    expect(result.messages,).toHaveLength(3,);
    expect(result.messages.some((m,) => m.content?.includes("[Conversation Summary]",)),).toBe(false,);
  });

  test("merges the checkpoint without dropping sibling metadata", async () => {
    const messages = await history(6,);
    const compactor = new ContextCompactor({ keepLast: 2, summarizer: () => "SUMMARY", },);
    const anchor = checkpointSpan(compactor.plan(messages, 100,)!.older,)!.anchorId;
    const sibling = JSON.stringify({ quality: { repetitionRate: 0.25, }, },);
    await tdb.db.updateTable("messages",).set({ metadata: sibling, },).where("id", "=", anchor,).execute();

    await compactWithCheckpoint({
      database: tdb.db,
      messages,
      tokenBudget: 100,
      branchId: "branch-a",
      compactor,
    },);

    const row = await tdb.db
      .selectFrom("messages",)
      .select(["metadata",],)
      .where("id", "=", anchor,)
      .executeTakeFirstOrThrow();

    const doc = JSON.parse(row.metadata ?? "{}",) as Record<string, unknown>;
    expect(doc.quality,).toEqual({ repetitionRate: 0.25, },);
    expect(checkpointFromMetadata(row.metadata,)?.anchorMessageId,).toBe(anchor,);
    expect(doc[SUMMARY_CHECKPOINT_METADATA_KEY],).toBeDefined();
  });
});
