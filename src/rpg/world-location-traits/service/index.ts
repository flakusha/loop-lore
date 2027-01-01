// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * World & Location Traits Service
 *
 * Layer 2 (world) and Layer 3 (location) trait management for characters.
 * World traits apply per-world bonuses/penalties; location traits are
 * more granular per-location effects with equipment overrides.
 *
 * The CRUD / aggregate logic lives in isolated dispatcher modules typed with
 * an explicit `db` handle. `WorldLocationTraitsService` remains a class so its
 * methods stay on the prototype.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../../../db/schema";
import { getAllTraitsForActor as getAllTraitsForActorDispatch, } from "./aggregate";
import {
  createLocationTrait as createLocationTraitDispatch,
  deleteLocationTrait as deleteLocationTraitDispatch,
  getLocationTraits as getLocationTraitsDispatch,
  updateLocationTrait as updateLocationTraitDispatch,
} from "./location-traits";
import type {
  CreateLocationTraitInput,
  CreateWorldTraitInput,
  LocationTraitRow,
  UpdateLocationTraitInput,
  UpdateWorldTraitInput,
  WorldTraitRow,
} from "./types";
import {
  createWorldTrait as createWorldTraitDispatch,
  deleteWorldTrait as deleteWorldTraitDispatch,
  getWorldTraits as getWorldTraitsDispatch,
  updateWorldTrait as updateWorldTraitDispatch,
} from "./world-traits";

export type {
  CreateLocationTraitInput,
  CreateWorldTraitInput,
  LocationTraitRow,
  UpdateLocationTraitInput,
  UpdateWorldTraitInput,
  WorldTraitCategory,
  WorldTraitRow,
} from "./types";

/**
 * World & Location Traits Service
 *
 * Layer 2 (world) and Layer 3 (location) trait management for characters.
 */
export class WorldLocationTraitsService {
  /**
   * @param db
   */
  constructor(private readonly db: Kysely<DB>,) {}

  // ── World Traits (Layer 2) ───────────────────────────
  /**
   * @param input
   * @returns the stored world trait row
   */
  async createWorldTrait(
    input: CreateWorldTraitInput,
  ): Promise<WorldTraitRow> {
    return createWorldTraitDispatch(this.db, input,);
  }

  /**
   * @param actorId
   * @param worldId
   * @returns the world traits recorded in that world
   */
  async getWorldTraits(
    actorId: string,
    worldId: string,
  ): Promise<WorldTraitRow[]> {
    return getWorldTraitsDispatch(this.db, actorId, worldId,);
  }

  /**
   * @param id
   * @param input
   * @returns the trait after the update, or undefined when no such trait exists
   */
  async updateWorldTrait(
    id: string,
    input: UpdateWorldTraitInput,
  ): Promise<WorldTraitRow | undefined> {
    return updateWorldTraitDispatch(this.db, id, input,);
  }

  /**
   * @param id
   * @returns true when the trait was deleted
   */
  async deleteWorldTrait(id: string,): Promise<boolean> {
    return deleteWorldTraitDispatch(this.db, id,);
  }

  // ── Location Traits (Layer 3) ────────────────────────
  /**
   * @param input
   * @returns the stored location trait row
   */
  async createLocationTrait(
    input: CreateLocationTraitInput,
  ): Promise<LocationTraitRow> {
    return createLocationTraitDispatch(this.db, input,);
  }

  /**
   * @param actorId
   * @param locationId
   * @returns the traits recorded at that location
   */
  async getLocationTraits(
    actorId: string,
    locationId: string,
  ): Promise<LocationTraitRow[]> {
    return getLocationTraitsDispatch(this.db, actorId, locationId,);
  }

  /**
   * @param id
   * @param input
   * @returns the trait after the update, or undefined when no such trait exists
   */
  async updateLocationTrait(
    id: string,
    input: UpdateLocationTraitInput,
  ): Promise<LocationTraitRow | undefined> {
    return updateLocationTraitDispatch(this.db, id, input,);
  }

  /**
   * @param id
   * @returns true when the trait was deleted
   */
  async deleteLocationTrait(id: string,): Promise<boolean> {
    return deleteLocationTraitDispatch(this.db, id,);
  }

  // ── Aggregate queries ────────────────────────────────
  /**
   * @param actorId
   * @returns the actor's world and location traits, grouped by layer
   */
  async getAllTraitsForActor(
    actorId: string,
  ): Promise<{
    worldTraits: WorldTraitRow[];
    locationTraits: LocationTraitRow[];
  }> {
    return getAllTraitsForActorDispatch(this.db, actorId,);
  }
}
