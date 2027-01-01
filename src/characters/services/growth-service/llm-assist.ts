// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * LLM-Assist pass — proposes growth_log entries from recent chat context.
 *
 * Per `.plan/epics/epic-character-growth.md` D6: this pass is **opt-in**
 * (per character via `actors.llm_assist_enabled`), **off by default**,
 * and produces **pending** entries that require author/GM `confirm`
 * before they apply to ground-truth tables.
 *
 * The pass calls the shared aux pipeline (`callAux`), builds a bounded prompt
 * from the supplied chat context, and parses a strict JSON proposal. Any
 * missing provider, aux failure, or invalid response degrades to
 * `{ entryId: null }` — no proposed entry is written.
 */
import type { Kysely, } from "kysely";
import { callAux, } from "../../../aux-pipeline";
import type { AuxCallResult, } from "../../../aux-pipeline/types";
import { loadConfig, } from "../../../config/load";
import type { DB, } from "../../../db/schema";
import { getLogger, } from "../../../logger";
import { jsonParseOr, } from "../../../utils";
import {
  GrowthAxis,
  GrowthEventType,
} from "../../spec/growth";
import { insertGrowthLog, } from "./crud";

/** Maximum chat-context characters included in the aux prompt. */
const MAX_CONTEXT_CHARS = 4000;
/** Maximum characters kept from the model's reason field. */
const MAX_REASON_CHARS = 500;

/** Event types the LLM-assist pass may propose. */
const PROPOSAL_EVENT_TYPES: ReadonlySet<GrowthEventType> = new Set([
  GrowthEventType.ArcStageProposed,
  GrowthEventType.Observation,
  GrowthEventType.TraitDrifted,
],);

const VALID_AXES: ReadonlySet<GrowthAxis> = new Set(Object.values(GrowthAxis,),);

const GROWTH_ASSIST_SYSTEM_PROMPT = `You propose at most one character growth event from the chat context.
Reply with ONLY a JSON object:
{"axis": "${GrowthAxis.Arc}", "eventType": "${GrowthEventType.ArcStageProposed}", "reason": "short explanation"}
Allowed axis values: ${Object.values(GrowthAxis,).join("|",)}
Allowed eventType values: ${Array.from(PROPOSAL_EVENT_TYPES,).join("|",)}
Return no commentary or markdown.`;

/** Options for the LLM-assist pass. */
export interface RunLlmAssistOpts {
  actorId: string;
  /** Recent chat context the LLM summarizer should reason over. */
  chatContext: string;
  /** Optional explicit axis / event focus from the caller. */
  hint?: { axis: GrowthAxis; eventType: GrowthEventType };
}

interface GrowthProposal {
  axis: GrowthAxis;
  eventType: GrowthEventType;
  reason: string;
}

/**
 * Parse the aux model's response into a validated proposal, or null when the
 * response is missing required fields, has unknown enum values, or is not JSON.
 * @param content - Raw model response text
 * @returns Validated proposal or null
 */
function parseGrowthProposal(content: string,): GrowthProposal | null {
  const stripped = content.trim()
    .replace(/^```(?:json)?\s*/i, "",)
    .replace(/\s*```$/, "",);

  const parsed = jsonParseOr<unknown>(stripped, null,);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed,)) { return null; }
  const record = parsed as Record<string, unknown>;

  const axis = record.axis;
  const eventType = record.eventType;
  if (typeof axis !== "string" || !VALID_AXES.has(axis as GrowthAxis,)) { return null; }
  if (
    typeof eventType !== "string" ||
    !PROPOSAL_EVENT_TYPES.has(eventType as GrowthEventType,)
  ) {
    return null;
  }

  const reason = typeof record.reason === "string"
    ? record.reason.trim().slice(0, MAX_REASON_CHARS,)
    : "";

  return {
    axis: axis as GrowthAxis,
    eventType: eventType as GrowthEventType,
    reason,
  };
}

/**
 * Run the LLM-assist pass for an actor. Returns the inserted pending
 * entry id, or `{ entryId: null }` when the pass is disabled
 * (`llm_assist_enabled` is false), refused (static mode), or the aux call
 * fails/returns an unusable proposal.
 * @param db - Database handle
 * @param opts - Actor, bounded chat context, optional axis/event hint
 * @returns Inserted pending entry id, or null
 */
export async function runLlmAssist(
  db: Kysely<DB>,
  opts: RunLlmAssistOpts,
): Promise<{ entryId: string | null }> {
  // 1. Read the actor's growth mode + llm_assist_enabled flag.
  const actorRow = await db
    .selectFrom("actors",)
    .where("id", "=", opts.actorId,)
    .select(["growth_mode", "llm_assist_enabled",],)
    .executeTakeFirst();

  if (!actorRow) { return { entryId: null, }; }

  if (!actorRow.llm_assist_enabled) {
    return { entryId: null, };
  }

  if (actorRow.growth_mode === "static") {
    return { entryId: null, };
  }

  // 2. Ask the shared aux pipeline for a bounded proposal.
  const context = opts.chatContext.slice(0, MAX_CONTEXT_CHARS,);
  let response: AuxCallResult | null = null;
  try {
    const config = loadConfig();
    response = await callAux(
      "growth-assist",
      config,
      db,
      [
        { role: "system", content: GROWTH_ASSIST_SYSTEM_PROMPT, },
        { role: "user", content: `Chat context:\n${context}`, },
      ],
      { temperature: 0, maxTokens: 300, },
    );
  } catch (error) {
    getLogger().child({ module: "growth-llm-assist", },).debug("Growth aux call failed", {
      actorId: opts.actorId,
      cause: error instanceof Error ? error.message : String(error,),
    },);

    return { entryId: null, };
  }

  if (!response) { return { entryId: null, }; }

  const proposal = parseGrowthProposal(response.content,);
  if (!proposal) {
    getLogger().child({ module: "growth-llm-assist", },).debug(
      "Growth aux response was not a valid proposal",
      { actorId: opts.actorId, },
    );

    return { entryId: null, };
  }

  // 3. Persist as pending; caller hints win over model-proposed fields.
  const entry = await insertGrowthLog(db, {
    actorId: opts.actorId,
    axis: opts.hint?.axis ?? proposal.axis,
    eventType: opts.hint?.eventType ?? proposal.eventType,
    status: "pending",
    reason: proposal.reason,
  },);

  return { entryId: entry.id, };
}
