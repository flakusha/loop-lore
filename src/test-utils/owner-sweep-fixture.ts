// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * In-flight rows for the operator owner-sweep tests: one row per swept store
 * for each of three owners — the swept slug, a live sibling and no owner.
 */
import type { Kysely, } from "kysely";
import { GenerationStatus, HarnessQueueTurnStatus, } from "../db/enums";
import { FragmentOperation, FragmentStatus, SceneMode, SceneStatus, } from "../db/enums-generation";
import type { DB, } from "../db/schema";
import {
  insertActors,
  insertChats,
  insertGenerationAttempts,
  insertMessages,
  insertScenarioFragments,
  insertScenarios,
  insertScenarioScenes,
  insertUsers,
  insertWorlds,
} from "./insert-helpers";

/** The three owners the fixture seeds rows for. */
export const SWEEP_TARGET = "retired-a";
export const SWEEP_SIBLING = "live-b";

/** Row ids seeded for the swept slug, one per store. */
export interface SweepTargetIds {
  readonly attempt: string;
  readonly request: string;
  readonly fragment: string;
  readonly job: string;
  readonly journaled: string;
  readonly turn: string;
}

/** Seed one in-flight row per store for each owner; returns the target's ids. */
export async function seedOwnerSweepFixture(db: Kysely<DB>,): Promise<SweepTargetIds> {
  const now = "2026-11-29T00:00:00.000Z";
  const userId = await insertUsers(db, "sweep-user", "Sweep", { id: "sweep-user", },);
  await insertChats(db, "Sweep Chat", userId, { id: "sweep-chat", },);
  await insertActors(db, "AI", { id: "sweep-actor", },);
  await insertMessages(db, "sweep-chat", "sweep-actor", "assistant", "", { id: "sweep-msg", },);
  const worldId = await insertWorlds(db, userId, "Sweep World",);

  const owners: ReadonlyArray<string | null> = [SWEEP_TARGET, SWEEP_SIBLING, null,];
  const tagOf = (owner: string | null,): string => owner ?? "orphan";
  const fragmentIds = new Map<string | null, string>();

  for (const owner of owners) {
    const tag = tagOf(owner,);
    await insertGenerationAttempts(db, "sweep-chat", "sweep-msg", "sweep-actor", `key-${tag}`, "test-model", "test", {
      id: `att-${tag}`,
      status: GenerationStatus.Processing,
      step_index: 0,
      total_steps: 1,
    },);

    await db.updateTable("generation_attempts",).set({ owner_slug: owner, },).where("id", "=", `att-${tag}`,).execute();

    await db.insertInto("request_results",).values({
      id: `req-${tag}`,
      method: "POST",
      route_pattern: "/api/x",
      user_id: userId,
      status: "pending",
      progress: null,
      response_status: null,
      response_headers: null,
      response_body: null,
      error: null,
      started_at: now,
      completed_at: null,
      offloaded_at: null,
      offload_path: null,
      owner_slug: owner,
    },).execute();

    const scenarioId = await insertScenarios(db, worldId, userId, `Scenario ${tag}`,);
    const sceneId = await insertScenarioScenes(db, scenarioId, {
      mode: SceneMode.TextToVideo,
      status: SceneStatus.Rendering,
    },);

    fragmentIds.set(
      owner,
      await insertScenarioFragments(db, sceneId, FragmentOperation.Render, "h3-local", "sha256:abc", {
        status: FragmentStatus.Running,
        error: null,
        owner_slug: owner,
      },),
    );

    await db.insertInto("generation_jobs",).values({
      id: `job-${tag}`,
      kind: "emotion-avatar",
      actor_id: "sweep-actor",
      status: "running",
      payload: "{}",
      results: "[]",
      error_message: null,
      started_at: now,
      completed_at: null,
      owner_slug: owner,
    },).execute();

    await db.insertInto("background_jobs",).values({
      id: `bg-${tag}`,
      kind: "matting",
      owner_id: userId,
      owner_slug: owner,
      status: "pending",
      payload: "{}",
      created_at: now,
      updated_at: now,
    },).execute();

    await db.insertInto("harness_queue_turns",).values({
      id: `turn-${tag}`,
      batch_id: `batch-${tag}`,
      profile: "omp",
      prompt: `prompt-${tag}`,
      status: HarnessQueueTurnStatus.Running,
      chat_id: "sweep-chat",
      actor_id: "sweep-actor",
      requested_by: userId,
      requested_role: "admin",
      turn_key: null,
      owner_slug: owner,
      attempts: 0,
      result_message_id: null,
      error_code: null,
      error_message: null,
      created_at: now,
      started_at: now,
      finished_at: null,
    },).execute();
  }

  const tag = SWEEP_TARGET;
  return {
    attempt: `att-${tag}`,
    request: `req-${tag}`,
    fragment: fragmentIds.get(SWEEP_TARGET,) ?? "unreachable",
    job: `job-${tag}`,
    journaled: `bg-${tag}`,
    turn: `turn-${tag}`,
  };
}

/** One in-flight row as the snapshot comparisons see it. */
export interface SweptRow {
  readonly id: string;
  readonly owner_slug: string | null;
  readonly [column: string]: unknown;
}

/** Snapshot of every in-flight row, for "preview wrote nothing" assertions. */
export async function readSweepSnapshot(db: Kysely<DB>,): Promise<Record<string, ReadonlyArray<SweptRow>>> {
  const attempts = await db.selectFrom("generation_attempts",).selectAll().orderBy("id",).execute();
  const requests = await db.selectFrom("request_results",).selectAll().orderBy("id",).execute();
  const fragments = await db.selectFrom("scenario_fragments",).selectAll().orderBy("id",).execute();
  const jobs = await db.selectFrom("generation_jobs",).selectAll().orderBy("id",).execute();
  const journaled = await db.selectFrom("background_jobs",).selectAll().orderBy("id",).execute();
  const turns = await db.selectFrom("harness_queue_turns",).selectAll().orderBy("id",).execute();

  return { attempts, requests, fragments, jobs, journaled, turns, };
}

/** Audit rows written by an applied owner sweep. */
export async function readOwnerSweepAudit(db: Kysely<DB>,) {
  return await db.selectFrom("log_entries",).selectAll()
    .where("action", "=", "sweep-owner",).orderBy("id",).execute();
}
