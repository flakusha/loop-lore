// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 321
/**
 * Planning Service — CRUD + state machine for plan items.
 *
 * Plan items are user-owned steps in a multi-step workflow.
 * State machine: todo → doing → done, with blocked as a side state.
 */
import type { Kysely, } from "kysely";
import {
  PlanItemKind,
  PlanItemState,
  planItemStateMachine,
  PlanLinkRelation,
  RecurrenceUnit,
} from "../db/enums-story/plans";
import type { DB, } from "../db/schema";
import { uid, } from "../utils";
import { parseExpiryMs, toDate, } from "../utils/date";

// ── Types ──────────────────────────────────────────────────

export interface CreatePlanItemInput {
  owner_id: string;
  chat_id?: string | null;
  title: string;
  kind?: PlanItemKind;
  position?: number;
  parent_id?: string | null;
  due_at?: string | null;
  priority?: number;
  recurrence_unit?: RecurrenceUnit | null;
  recurrence_interval?: number | null;
  quest_id?: string | null;
}

export interface UpdatePlanItemInput {
  title?: string;
  kind?: PlanItemKind;
  position?: number;
  parent_id?: string | null;
  due_at?: string | null;
  priority?: number;
  recurrence_unit?: RecurrenceUnit | null;
  recurrence_interval?: number | null;
  quest_id?: string | null;
}

export interface PlanItemRow {
  id: string;
  owner_id: string;
  chat_id: string | null;
  title: string;
  state: PlanItemState;
  kind: PlanItemKind;
  position: number;
  parent_id: string | null;
  due_at: string | null;
  priority: number;
  recurrence_unit: RecurrenceUnit | null;
  recurrence_interval: number | null;
  quest_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface PlanLinkRow {
  from_id: string;
  to_id: string;
  relation: PlanLinkRelation;
  created_at: string;
}

export interface PlanningService {
  list(ownerId: string, chatId?: string,): Promise<PlanItemRow[]>;
  get(id: string,): Promise<PlanItemRow | null>;
  create(input: CreatePlanItemInput,): Promise<PlanItemRow>;
  update(id: string, input: UpdatePlanItemInput,): Promise<PlanItemRow | null>;
  advance(id: string, target: PlanItemState,): Promise<PlanItemRow | null>;
  delete(id: string,): Promise<boolean>;
  addLink(fromId: string, toId: string, relation: PlanLinkRelation,): Promise<PlanLinkRow>;
  listLinks(planItemId: string,): Promise<PlanLinkRow[]>;
}

// ── Service ────────────────────────────────────────────────

/**
 * @param database
 * @returns a `PlanningService` bound to this database
 */
export function createPlanningService(database: Kysely<DB>,): PlanningService {
  return {
    async list(ownerId: string, chatId?: string,): Promise<PlanItemRow[]> {
      let query = database
        .selectFrom("plan_items",)
        .selectAll()
        .where("owner_id", "=", ownerId,)
        .orderBy("position", "asc",)
        .orderBy("created_at", "asc",);

      if (chatId) {
        query = query.where("chat_id", "=", chatId,) as typeof query;
      }

      const rows = await query.execute();
      return rows.map(toPlanItemRow,);
    },

    async get(id: string,): Promise<PlanItemRow | null> {
      const row = await database
        .selectFrom("plan_items",)
        .selectAll()
        .where("id", "=", id,)
        .executeTakeFirst();

      if (!row) { return null; }
      return toPlanItemRow(row,);
    },

    async create(input: CreatePlanItemInput,): Promise<PlanItemRow> {
      assertScheduling({
        due_at: input.due_at,
        priority: input.priority,
        recurrence_unit: input.recurrence_unit,
        recurrence_interval: input.recurrence_interval,
      },);

      const id = uid();
      const now = new Date().toISOString();
      const row = await database
        .insertInto("plan_items",)
        .values({
          id,
          owner_id: input.owner_id,
          chat_id: input.chat_id ?? null,
          title: input.title,
          state: PlanItemState.Todo,
          kind: input.kind ?? PlanItemKind.Step,
          position: input.position ?? 0,
          parent_id: input.parent_id ?? null,
          due_at: input.due_at ?? null,
          priority: input.priority ?? 0,
          recurrence_unit: input.recurrence_unit ?? null,
          recurrence_interval: input.recurrence_interval ?? null,
          quest_id: input.quest_id ?? null,
          created_at: now,
          updated_at: now,
        },)
        .returningAll()
        .executeTakeFirstOrThrow();

      return toPlanItemRow(row,);
    },

    async update(id: string, input: UpdatePlanItemInput,): Promise<PlanItemRow | null> {
      const existing = await this.get(id,);
      if (!existing) { return null; }

      // Validate the merged view: a partial update that leaves unit/interval
      // half-set (or clears due_at under a recurrence) is rejected.
      assertScheduling({
        due_at: input.due_at !== undefined ? input.due_at : existing.due_at,
        priority: input.priority,
        recurrence_unit: input.recurrence_unit !== undefined ? input.recurrence_unit : existing.recurrence_unit,
        recurrence_interval: input.recurrence_interval !== undefined
          ? input.recurrence_interval
          : existing.recurrence_interval,
      },);

      const now = new Date().toISOString();
      const row = await database
        .updateTable("plan_items",)
        .set({
          ...(input.title !== undefined ? { title: input.title, } : {}),
          ...(input.kind !== undefined ? { kind: input.kind, } : {}),
          ...(input.position !== undefined ? { position: input.position, } : {}),
          ...(input.parent_id !== undefined ? { parent_id: input.parent_id, } : {}),
          ...(input.due_at !== undefined ? { due_at: input.due_at, } : {}),
          ...(input.priority !== undefined ? { priority: input.priority, } : {}),
          ...(input.recurrence_unit !== undefined ? { recurrence_unit: input.recurrence_unit, } : {}),
          ...(input.recurrence_interval !== undefined ? { recurrence_interval: input.recurrence_interval, } : {}),
          ...(input.quest_id !== undefined ? { quest_id: input.quest_id, } : {}),
          updated_at: now,
        },)
        .where("id", "=", id,)
        .returningAll()
        .executeTakeFirst();

      if (!row) { return null; }
      return toPlanItemRow(row,);
    },

    async advance(id: string, target: PlanItemState,): Promise<PlanItemRow | null> {
      const item = await this.get(id,);
      if (!item) { return null; }
      planItemStateMachine.transition(item.state, target,);
      const now = new Date();
      const nowIso = now.toISOString();

      return database.transaction().execute(async (trx,) => {
        const row = await trx
          .updateTable("plan_items",)
          .set({ state: target, updated_at: nowIso, },)
          .where("id", "=", id,)
          .returningAll()
          .executeTakeFirst();

        if (!row) { return null; }

        // Spawn only on the transition INTO done. The state machine already
        // forbids done→done, so a double-advance cannot double-spawn.
        if (target === PlanItemState.Done && item.state !== PlanItemState.Done) {
          await spawnNextOccurrence(trx, item, now,);
        }

        return toPlanItemRow(row,);
      },);
    },

    async delete(id: string,): Promise<boolean> {
      const result = await database
        .deleteFrom("plan_items",)
        .where("id", "=", id,)
        .executeTakeFirst();

      return Number(result.numDeletedRows,) > 0;
    },

    /**
     * Create a plan link; a duplicate (same from/to/relation) resolves to the
     * existing row instead of erroring.
     * @param fromId - Source plan item id
     * @param toId - Target plan item id
     * @param relation - Link relation
     * @returns The inserted or existing link row
     * @throws When neither an insert nor an existing row is observable
     */
    async addLink(fromId: string, toId: string, relation: PlanLinkRelation,): Promise<PlanLinkRow> {
      const now = new Date().toISOString();
      // Idempotent: `onConflict doNothing` yields no returned row for a
      // duplicate, so fall back to the existing link instead of throwing.
      const inserted = await database
        .insertInto("plan_links",)
        .values({ from_id: fromId, to_id: toId, relation, created_at: now, },)
        .onConflict((oc,) => oc.doNothing())
        .returningAll()
        .executeTakeFirst();

      const row = inserted ?? await database
        .selectFrom("plan_links",)
        .selectAll()
        .where("from_id", "=", fromId,)
        .where("to_id", "=", toId,)
        .where("relation", "=", relation,)
        .executeTakeFirst();

      if (!row) { throw new Error("plan link insert returned no row and no existing link",); }

      return {
        ...row,
        relation: row.relation as PlanLinkRelation,
      };
    },

    async listLinks(planItemId: string,): Promise<PlanLinkRow[]> {
      const rows = await database
        .selectFrom("plan_links",)
        .selectAll()
        .where((eb,) => eb.or([eb("from_id", "=", planItemId,), eb("to_id", "=", planItemId,),],))
        .execute();

      return rows.map((r,) => ({
        ...r,
        relation: r.relation as PlanLinkRelation,
      }));
    },
  };
}

// ── Scheduling helpers ─────────────────────────────────────

/** A selected `plan_items` row before enum narrowing. */
type PlanItemSelectRow = Omit<PlanItemRow, "state" | "kind" | "recurrence_unit"> & {
  state: string;
  kind: string;
  recurrence_unit: string | null;
};

/**
 * @param row
 * @returns the row with its text enums narrowed to their vocabularies
 */
function toPlanItemRow(row: PlanItemSelectRow,): PlanItemRow {
  return {
    ...row,
    state: row.state as PlanItemState,
    kind: row.kind as PlanItemKind,
    recurrence_unit: row.recurrence_unit as RecurrenceUnit | null,
  };
}

/**
 * Validate the scheduling fields of a create input or of the merged view an
 * update would persist.
 * @param input
 * @throws When a field is malformed or the recurrence pair is incomplete
 */
function assertScheduling(input: {
  due_at?: string | null;
  priority?: number;
  recurrence_unit?: RecurrenceUnit | null;
  recurrence_interval?: number | null;
},): void {
  if (input.due_at !== undefined && input.due_at !== null && parseExpiryMs(input.due_at,) === null) {
    throw new Error("due_at must be an ISO date",);
  }

  if (input.priority !== undefined && !Number.isInteger(input.priority,)) {
    throw new Error("priority must be an integer",);
  }

  const unit = input.recurrence_unit ?? null;
  const interval = input.recurrence_interval ?? null;

  if ((unit === null) !== (interval === null)) {
    throw new Error("recurrence_unit and recurrence_interval must be set together",);
  }

  if (unit !== null && !Object.values(RecurrenceUnit,).includes(unit,)) {
    throw new Error("recurrence_unit must be day, week or month",);
  }

  if (interval !== null && (!Number.isInteger(interval,) || interval <= 0)) {
    throw new Error("recurrence_interval must be a positive integer",);
  }

  if (unit !== null && (input.due_at === undefined || input.due_at === null)) {
    throw new Error("recurrence requires due_at",);
  }
}

/**
 * Calendar-aware interval arithmetic on an ISO instant. Month steps clamp to
 * the target month's last day (Jan 31 + 1 month = Feb 28), so a monthly card
 * never skips a month.
 * @param iso
 * @param unit
 * @param interval
 * @throws When iso is not a valid date
 * @returns the shifted ISO instant
 */
export function addRecurrence(iso: string, unit: RecurrenceUnit, interval: number,): string {
  const date = toDate(iso,);
  if (Number.isNaN(date.getTime(),)) { throw new Error("due_at must be an ISO date",); }

  switch (unit) {
    case RecurrenceUnit.Day:
      date.setUTCDate(date.getUTCDate() + interval,);
      break;
    case RecurrenceUnit.Week:
      date.setUTCDate(date.getUTCDate() + interval * 7,);
      break;
    case RecurrenceUnit.Month: {
      const day = date.getUTCDate();
      date.setUTCDate(1,);
      date.setUTCMonth(date.getUTCMonth() + interval,);
      const daysInMonth = toDate(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0,),).getUTCDate();
      date.setUTCDate(Math.min(day, daysInMonth,),);
      break;
    }
  }

  return date.toISOString();
}

/**
 * The single row a completed recurring card spawns: the first occurrence
 * strictly after `now`. Missed occurrences collapse into that ONE catch-up
 * row rather than backfilling every miss.
 * @param item - the card just completed
 * @param now
 * @returns the next due instant, or null when the card does not recur
 */
function nextOccurrenceDueAt(item: PlanItemRow, now: Date,): string | null {
  if (!item.due_at || !item.recurrence_unit || !item.recurrence_interval) { return null; }

  let next = addRecurrence(item.due_at, item.recurrence_unit, item.recurrence_interval,);
  while ((parseExpiryMs(next,) ?? Number.POSITIVE_INFINITY) <= now.getTime()) {
    next = addRecurrence(next, item.recurrence_unit, item.recurrence_interval,);
  }

  return next;
}

/**
 * Insert the next occurrence as a `todo` at the owner's tail position.
 * @param trx - the transaction that also writes the `done` transition
 * @param item - the card just completed
 * @param now
 */
async function spawnNextOccurrence(
  trx: Kysely<DB>,
  item: PlanItemRow,
  now: Date,
): Promise<void> {
  const dueAt = nextOccurrenceDueAt(item, now,);
  if (!dueAt) { return; }

  const tail = await trx
    .selectFrom("plan_items",)
    .select((eb,) => eb.fn.max("position",).as("max_position",))
    .where("owner_id", "=", item.owner_id,)
    .executeTakeFirst();

  const maxPosition = (tail?.max_position as number | null | undefined) ?? -1;

  const nowIso = now.toISOString();
  await trx
    .insertInto("plan_items",)
    .values({
      id: uid(),
      owner_id: item.owner_id,
      chat_id: item.chat_id,
      title: item.title,
      state: PlanItemState.Todo,
      kind: item.kind,
      position: maxPosition + 1,
      parent_id: item.parent_id,
      due_at: dueAt,
      priority: item.priority,
      recurrence_unit: item.recurrence_unit,
      recurrence_interval: item.recurrence_interval,
      quest_id: item.quest_id,
      created_at: nowIso,
      updated_at: nowIso,
    },)
    .execute();
}
