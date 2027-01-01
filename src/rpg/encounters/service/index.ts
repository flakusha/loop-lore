// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Encounter Service
 *
 * Manages structured NSFW encounters:
 * - Create encounters with phases and outcomes
 * - Advance through phases
 * - Track participants and content tags
 * - Record outcomes and completion
 *
 * Encounters are the mechanical framework for adult scenes.
 *
 * The concrete CRUD / phase logic lives in isolated dispatcher module
 * (crud, phases) threaded with an explicit `db` handle. `EncounterService`
 * remains a class so its methods stay on the prototype.
 */
import type { Kysely, } from "kysely";
import type { NsfwEncounterType, } from "../../../db/enums";
import type { DB, } from "../../../db/schema";
import { assertNsfwConfigEnabled, } from "../../../nsfw/capability-gate";
import type { ListWindowOpts, } from "../../shared/rpg-service-utils";
import {
  createEncounter as createEncounterDispatch,
  deleteEncounter as deleteEncounterDispatch,
  getEncounter as getEncounterDispatch,
  listEncounters as listEncountersDispatch,
} from "./crud";
import { advancePhase as advancePhaseDispatch, } from "./phases";
import type {
  AdvancePhaseResult,
  CreateEncounterOpts,
  NsfwEncounter,
} from "./types";

export type {
  AdvancePhaseResult,
  ArousalEffect,
  CreateEncounterOpts,
  EncounterOutcome,
  EncounterPhase,
  NsfwEncounter,
  OutcomeEffects,
} from "./types";

// ── Service ────────────────────────────────────────────────

/** */
export class EncounterService {
  /**
   * @param db
   */
  constructor(private readonly db: Kysely<DB>,) {}

  /**
   * Create a new NSFW encounter.
   * @param opts
   * @returns the stored encounter at its opening phase
   */
  async createEncounter(opts: CreateEncounterOpts,): Promise<NsfwEncounter> {
    assertNsfwConfigEnabled();
    return createEncounterDispatch(this.db, opts,);
  }

  /**
   * Get an encounter by ID.
   * @param encounterId
   * @returns the encounter, or null when no such ID exists
   */
  async getEncounter(encounterId: string,): Promise<NsfwEncounter | null> {
    return getEncounterDispatch(this.db, encounterId,);
  }

  /**
   * Advance an encounter to the next phase.
   *
   * Returns triggered outcomes if the encounter completes.
   * @param encounterId
   * @returns the new phase plus any outcomes the completed encounter triggered
   */
  async advancePhase(encounterId: string,): Promise<AdvancePhaseResult> {
    assertNsfwConfigEnabled();
    return advancePhaseDispatch(this.db, encounterId,);
  }

  /**
   * Get all encounters for a world.
   * @param worldId
   * @param opts
   * @param opts.completed
   * @param opts.type
   * @param opts.limit - Optional page size cap.
   * @param opts.offset - Optional row offset.
   * @returns the world's encounters, narrowed by any supplied filter
   */
  async listEncounters(
    worldId: string,
    opts?: { completed?: boolean; type?: NsfwEncounterType } & ListWindowOpts,
  ): Promise<NsfwEncounter[]> {
    return listEncountersDispatch(this.db, worldId, opts,);
  }

  /**
   * Delete an encounter.
   * @param encounterId
   * @returns true when the encounter was deleted
   */
  async deleteEncounter(encounterId: string,): Promise<boolean> {
    assertNsfwConfigEnabled();
    return deleteEncounterDispatch(this.db, encounterId,);
  }
}
