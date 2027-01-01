/**
 * Quest status transition tests — machine enforcement in transitionQuestStatus.
 *
 * Covers questStatusMachine validity checks and questProgressValidator
 * composite pair enforcement on the shared transition path.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { QuestProgressStatus, QuestStatus, } from "../../db/enums-story";
import type { DB, } from "../../db/schema";
import { TransitionError, } from "../../db/state";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertChats, insertUsers, insertWorlds, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import {
  collectScoresAndVariance,
  countByStatus,
  requireQuestTransition,
  skippedResult,
  transitionQuestStatus,
  varianceResult,
} from "./story-utils";

let db: Kysely<DB>;
let worldId: string;
let actorId: string;

/**
 * @param initialStatus
 */
async function insertQuest(initialStatus: QuestStatus = QuestStatus.Active,): Promise<string> {
  const id = crypto.randomUUID();
  await db
    .insertInto("quests",)
    .values({
      id,
      world_id: worldId,
      creator_id: actorId,
      name: `test-quest-${id}`,
      description: null,
      type: "collection",
      status: initialStatus,
      target: 5,
      rewards: "{}",
      narrative_hooks: "[]",
    },)
    .execute();

  return id;
}

/**
 * @param questId
 * @param status
 */
async function insertProgressRow(questId: string, status: QuestProgressStatus,): Promise<void> {
  await db
    .insertInto("quest_progress",)
    .values({
      id: crypto.randomUUID(),
      quest_id: questId,
      chat_id: "chat-1",
      status,
      contributed_events: "[]",
    },)
    .execute();
}

beforeAll(async () => {
  createLogger({ level: "error", },);
  const testDb = await createTestDb();
  db = testDb.db;
  const userId = uid();
  await insertUsers(db, "quest-tester", "Quest Tester", { id: userId, secret_hash: "hash", } as never,);
  actorId = uid();
  await insertActors(db, "Quest Creator", { id: actorId, owner_id: userId, } as never,);
  worldId = uid();
  await insertWorlds(db, userId, "Quest Test World", { id: worldId, } as never,);
  await insertChats(db, "Quest Chat", userId, { id: "chat-1", } as never,);
},);

afterAll(async () => {
  await db.destroy();
},);

describe("transitionQuestStatus", () => {
  test("allows legal transition active → failed", async () => {
    const questId = await insertQuest();
    await transitionQuestStatus(db, questId, QuestStatus.Failed, QuestProgressStatus.Failed,);

    const row = await db.selectFrom("quests",).select("status",).where("id", "=", questId,).executeTakeFirst();
    expect(row?.status,).toBe(QuestStatus.Failed,);
  });

  test("throws TransitionError for illegal re-transition from terminal state", async () => {
    const questId = await insertQuest(QuestStatus.Failed,);
    await expect(
      transitionQuestStatus(db, questId, QuestStatus.Completed, QuestProgressStatus.Completed,),
    ).rejects.toThrow(TransitionError,);
  });

  test("throws TransitionError for illegal abandoned → failed move", async () => {
    const questId = await insertQuest(QuestStatus.Abandoned,);
    await expect(
      transitionQuestStatus(db, questId, QuestStatus.Failed, QuestProgressStatus.Failed,),
    ).rejects.toThrow(TransitionError,);
  });

  test("throws for invalid quest/progress composite pair", async () => {
    // failed quest with a still-active progress row is not an allowed pair
    const questId = await insertQuest(QuestStatus.Active,);
    await insertProgressRow(questId, QuestProgressStatus.Active,);
    await expect(
      transitionQuestStatus(db, questId, QuestStatus.Failed, QuestProgressStatus.Active,),
    ).rejects.toThrow(/Invalid composite state/,);
  });

  test("allows re-activation of an abandoned quest", async () => {
    const questId = await insertQuest(QuestStatus.Abandoned,);
    await expect(
      transitionQuestStatus(db, questId, QuestStatus.Active, QuestProgressStatus.Active,),
    ).resolves.toBeUndefined();
  });

  test("throws when quest does not exist", async () => {
    await expect(
      transitionQuestStatus(db, "no-such-quest", QuestStatus.Failed, QuestProgressStatus.Failed,),
    ).rejects.toThrow(/Quest not found/,);
  });
});

describe("requireQuestTransition", () => {
  test("returns current status for a valid move", async () => {
    const questId = await insertQuest();
    const from = await requireQuestTransition(db, questId, QuestStatus.Completed,);
    expect(from,).toBe(QuestStatus.Active,);
  });

  test("throws TransitionError for a terminal re-transition", async () => {
    const questId = await insertQuest(QuestStatus.Completed,);
    await expect(requireQuestTransition(db, questId, QuestStatus.Failed,),).rejects.toThrow(TransitionError,);
  });
});

describe("skippedResult", () => {
  test("defaults actual to an empty object and keeps the reason", () => {
    const expected = { score: 7, };
    const result = skippedResult(expected, "fixture missing",);
    expect(result,).toEqual({ status: "skipped", expected, actual: {}, reason: "fixture missing", },);
  });

  test("preserves an explicit actual payload", () => {
    const expected = { score: 7, };
    const actual = { score: 3, };
    const result = skippedResult(expected, "partial run", actual,);
    expect(result.status,).toBe("skipped",);
    expect(result.expected,).toEqual(expected,);
    expect(result.actual,).toEqual(actual,);
    expect(result.reason,).toBe("partial run",);
  });
});

describe("countByStatus", () => {
  test("returns zero counts for empty input", () => {
    expect(countByStatus([],),).toEqual({ passed: 0, failed: 0, skipped: 0, },);
  });

  test("counts known statuses and ignores unknown ones", () => {
    const results = [
      { status: "passed", },
      { status: "passed", },
      { status: "failed", },
      { status: "skipped", },
      { status: "bogus", },
    ];

    expect(countByStatus(results,),).toEqual({ passed: 2, failed: 1, skipped: 1, },);
  });
});

describe("varianceResult", () => {
  test("builds a passed result and drops the reason", () => {
    const expected = { variance: 2, };
    const result = varianceResult([1, 3, 2,], 2, true, expected, "ignored when passed",);
    expect(result,).toEqual({
      status: "passed",
      expected,
      actual: { scores: [1, 3, 2,], variance: 2, },
      reason: undefined,
    },);
  });

  test("builds a failed result and keeps the reason", () => {
    const expected = { variance: 1, };
    const result = varianceResult([1, 5,], 4, false, expected, "spread too wide",);
    expect(result,).toEqual({
      status: "failed",
      expected,
      actual: { scores: [1, 5,], variance: 4, },
      reason: "spread too wide",
    },);
  });
});

describe("collectScoresAndVariance", () => {
  test("calls the callback once per iteration in order and returns max - min", () => {
    const seen: number[] = [];
    const { scores, variance, } = collectScoresAndVariance((i,) => {
      seen.push(i,);
      return 10 + 3 * i;
    }, 3,);

    expect(seen,).toEqual([0, 1, 2,],);
    expect(scores,).toEqual([10, 13, 16,],);
    expect(variance,).toBe(6,);
  });

  test("reports zero variance for a constant callback", () => {
    const { scores, variance, } = collectScoresAndVariance(() => 4.5, 2,);
    expect(scores,).toEqual([4.5, 4.5,],);
    expect(variance,).toBe(0,);
  });
});
