// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 285

/**
 * Tree Integrity Service — Fractal Locations (TASK-locations-tree-integrity-service).
 *
 * Wraps the location-tree integrity guarantees in a typed, tested API:
 *   - path materialization (single-row repair + recursive subtree walk)
 *   - ancestor / descendant / sibling navigation via recursive CTEs
 *   - subtree-move with cycle + cross-world rejection at the app layer
 *
 * The DB layer (triggers, see 001_init.ts) enforces:
 *   - self-parent rejection (trg_locations_no_self_parent, BEFORE INSERT)
 *   - cross-world parent (trg_locations_cross_world_parent, BEFORE INSERT)
 *   - path auto-materialization (trg_locations_set_path_on_insert / _on_update)
 *
 * Cycle rejection and the depth ceiling (LOCATION_DEPTH_LIMIT) are NOT trigger-
 * enforced: SQLite triggers cannot express the recursive walk, so both live in
 * this service — `insertLocation` and `moveSubtree` enforce depth, and
 * `moveSubtree` rejects cycles.
 *
 * This service exists for: (1) the tests that should pass without DB triggers
 * (e.g. in-memory repos, unit tests), (2) operations that need batched repair
 * after data corruption, (3) read-side queries (ancestors/descendants) that
 * the routes layer previously computed ad-hoc.
 */
import type { Kysely, } from "kysely";
import { sql, } from "kysely";
import { randomUUID, } from "node:crypto";
import type { DB, } from "../db";
import { LOCATION_DEPTH_LIMIT, type LocationKind, type MobilityMode, } from "../db/enums-story/world";
import { TaggedError, } from "../errors/tagged";

export interface LocationTreeNode {
  id: string;
  parent_location_id: string | null;
  path: string;
  depth: number;
}

/** A `LocationTreeNode` plus its immediate children, recursively. `tree()` also emits the display name and the materialized fractal-location fields. */
export type LocationTreeBranch = LocationTreeNode & {
  name: string;
  kind: LocationKind;
  mobility_mode: MobilityMode;
  current_route_id: string | null;
  travel_progress: number;
  children: LocationTreeBranch[];
};

export interface InsertLocationInput {
  worldId: string;
  name: string;
  description?: string;
  kind?: string;
  mobilityMode?: string;
  parentLocationId: string | null;
}

/**
 * Why `moveSubtree` refused a move. `code` lets callers map to HTTP statuses
 * without string-matching messages.
 */
export type LocationMoveReason = "self-parent" | "not-found" | "cross-world" | "cycle" | "depth";

/**
 * Why `insertLocation` (and the HTTP create route, via {@link LocationTreeService.validateParent})
 * refused a prospective location. `tag` lets callers map to HTTP statuses
 * without string-matching messages.
 */
export type LocationInsertReason = "parent-not-found" | "cross-world-parent" | "depth-limit";

/**
 * Typed rejection from `LocationTreeService.insertLocation`:
 * `parent-not-found` / `cross-world-parent` / `depth-limit` are expected
 * business denials mapped to HTTP 400 at the route boundary.
 */
export class LocationInsertError extends TaggedError<LocationInsertReason> {
  /** @param tag - why the insert was rejected */
  constructor(
    public override readonly tag: LocationInsertReason,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options,);
    this.name = "LocationInsertError";
  }
}

/** Typed rejection from `LocationTreeService.moveSubtree`. */
export class LocationMoveError extends Error {
  /**
   * @param code machine-readable rejection reason
   * @param message human-readable detail
   */
  constructor(
    readonly code: LocationMoveReason,
    message: string,
  ) {
    super(message,);
    this.name = "LocationMoveError";
  }
}

export class LocationTreeService {
  constructor(private readonly db: Kysely<DB>,) {}

  /**
   * Compute the canonical path for a location, given its parent's path.
   * @param parentPath
   * @param childId
   * @returns the slash-delimited path, leading and trailing separator included
   */
  static computeChildPath(parentPath: string | null, childId: string,): string {
    // Strip trailing '/' from parent, then format as '/parent/child/' (canonical: leading + trailing).
    const base = parentPath === null ? "" : parentPath.replace(/\/$/, "",);
    return `${base}/${childId}/`;
  }

  /**
   * Depth (separator count in path) of a given location.
   * @param parentPath
   * @returns the depth a child of `parentPath` would sit at; 1 for a root
   */
  static depth(parentPath: string | null,): number {
    if (parentPath === null || parentPath === "") { return 1; }
    return parentPath.split("/",).length - 2; // '/a/' → 1 separator
  }

  /**
   * Parent checks shared by {@link insertLocation} and the HTTP create route:
   * the parent must exist, live in the same world, and keep the child within
   * LOCATION_DEPTH_LIMIT.
   * @param worldId world the new location will live in
   * @param parentLocationId prospective parent (null = root insert, no checks)
   * @throws {LocationInsertError} `parent-not-found`, `cross-world-parent`, or
   *   `depth-limit` (message names the limit value)
   */
  async validateParent(worldId: string, parentLocationId: string | null,): Promise<void> {
    if (parentLocationId === null) { return; }

    const parent = await this.db
      .selectFrom("locations",)
      .where("id", "=", parentLocationId,)
      .select(["id", "world_id", "path",],)
      .executeTakeFirst();

    if (!parent) { throw new LocationInsertError("parent-not-found", "parent location not found",); }
    if (parent.world_id !== worldId) {
      throw new LocationInsertError("cross-world-parent", "cross-world parent rejected",);
    }

    const prospectiveDepth = LocationTreeService.depth(parent.path,) + 1;
    if (prospectiveDepth > LOCATION_DEPTH_LIMIT) {
      throw new LocationInsertError(
        "depth-limit",
        `location depth exceeds limit (${LOCATION_DEPTH_LIMIT})`,
      );
    }
  }

  /**
   * Insert a Location with depth + cross-world checks at the application layer.
   * The trigger on `path` materializes the path automatically. Returns the new id.
   * @param input
   * @returns the new location's id
   * @throws {LocationInsertError} If the parent is missing, cross-world, or depth limit exceeded.
   */
  async insertLocation(input: InsertLocationInput,): Promise<string> {
    await this.validateParent(input.worldId, input.parentLocationId,);

    const newId = randomUUID();
    await this.db
      .insertInto("locations",)
      .values({
        id: newId,
        world_id: input.worldId,
        name: input.name,
        description: input.description ?? "",
        connections: "[]",
        publication_status: "draft",
        kind: input.kind ?? "region",
        mobility_mode: input.mobilityMode ?? "static",
        parent_location_id: input.parentLocationId,
      } as never,)
      .execute();

    return newId;
  }

  /** Repair a single location's `path` from its parent_location_id (idempotent). */
  /**
   * @param {string} locationId
   * @returns {Promise<string>}
   */
  async repairPath(locationId: string,): Promise<string> {
    return await this.db.transaction().execute(async (trx,) => {
      const row = await trx
        .selectFrom("locations",)
        .where("id", "=", locationId,)
        .select(["id", "parent_location_id",],)
        .executeTakeFirst();

      if (!row) { return ""; }
      let parentPath: string | null = null;
      if (row.parent_location_id) {
        const parent = await trx
          .selectFrom("locations",)
          .where("id", "=", row.parent_location_id,)
          .select("path",)
          .executeTakeFirst();

        parentPath = parent?.path ?? null;
      }

      const newPath = LocationTreeService.computeChildPath(parentPath, row.id,);
      await trx.updateTable("locations",).where("id", "=", row.id,).set({ path: newPath, },).execute();
      return newPath;
    },);
  }

  /** Walk up — root-most first (highest depth = closest to root), excludes self. */
  /**
   * @param {string} locationId
   * @returns {Promise<LocationTreeNode[]>}
   */
  async getAncestors(locationId: string,): Promise<LocationTreeNode[]> {
    const result = await sql<LocationTreeNode>`
      WITH RECURSIVE chain(id, parent_location_id, path, depth) AS (
        SELECT l.id, l.parent_location_id, l.path, 0
          FROM locations l WHERE l.id = ${locationId}
        UNION ALL
        SELECT p.id, p.parent_location_id, p.path, c.depth + 1
          FROM locations p
          JOIN chain c ON c.parent_location_id = p.id
      )
      SELECT id, parent_location_id, path, depth FROM chain
       WHERE depth > 0 ORDER BY depth DESC
    `.execute(this.db,);

    return result.rows as LocationTreeNode[];
  }

  /**
   * Walk down — direct children first.
   * @param locationId
   * @returns every location below it, breadth-first, excluding the location itself
   */
  async getDescendants(locationId: string,): Promise<LocationTreeNode[]> {
    const result = await sql<LocationTreeNode>`
      WITH RECURSIVE tree(id, parent_location_id, path, depth) AS (
        SELECT l.id, l.parent_location_id, l.path, 0
          FROM locations l WHERE l.id = ${locationId}
        UNION ALL
        SELECT c.id, c.parent_location_id, c.path, t.depth + 1
          FROM locations c
          JOIN tree t ON c.parent_location_id = t.id
      )
      SELECT id, parent_location_id, path, depth FROM tree
       WHERE depth > 0 ORDER BY depth, path
    `.execute(this.db,);

    return result.rows as LocationTreeNode[];
  }

  /**
   * Return every location in a world as a flat parent → children tree.
   * Roots are locations with parent_location_id IS NULL.
   * Each node carries its immediate children.
   * @param worldId
   * @returns the world's root locations, each carrying its own immediate children
   */
  async tree(worldId: string,): Promise<LocationTreeBranch[]> {
    // Load all locations for the world once, then assemble the tree in memory.
    // For ≤ a few thousand locations per world this is fine; if a world grows
    // larger, swap this for a recursive CTE that materializes nodes client-side.
    const all = await this.db
      .selectFrom("locations",)
      .where("world_id", "=", worldId,)
      .select([
        "id",
        "name",
        "parent_location_id",
        "path",
        "kind",
        "mobility_mode",
        "current_route_id",
        "travel_progress",
      ],)
      .orderBy("name", "asc",)
      .execute();

    type Flat = Omit<LocationTreeBranch, "children">;
    const byParent = new Map<string | null, Flat[]>();
    for (const row of all as Flat[]) {
      const key = row.parent_location_id;
      const bucket = byParent.get(key,);
      if (bucket) { bucket.push(row,); }
      else { byParent.set(key, [row,],); }
    }

    const build = (parentId: string | null,): LocationTreeBranch[] => {
      const kids = byParent.get(parentId,) ?? [];
      return kids.map((k,) => ({
        ...k,
        depth: k.path.split("/",).length - 2,
        children: build(k.id,),
      }));
    };

    return build(null,);
  }

  /**
   * Move a subtree under a new parent (cross-world and cycle rejected at the app layer).
   * @param locationId
   * @param newParentId
   * @throws {LocationMoveError} self-parent, not-found, cross-world, cycle, or depth rejection
   */
  async moveSubtree(locationId: string, newParentId: string | null,): Promise<void> {
    let parentDepth = -1;
    if (newParentId === locationId) {
      throw new LocationMoveError("self-parent", "location cannot be its own parent",);
    }

    if (newParentId !== null) {
      // App-layer cross-world check (trigger enforces too; this catches pre-trigger validation paths).
      const rows = await this.db
        .selectFrom("locations",)
        .where("id", "in", [locationId, newParentId,],)
        .select(["id", "world_id",],)
        .execute();

      const self = rows.find((r,) => r.id === locationId);
      const parent = rows.find((r,) => r.id === newParentId);
      if (!self || !parent) { throw new LocationMoveError("not-found", "location or parent not found",); }
      if (self.world_id !== parent.world_id) {
        throw new LocationMoveError("cross-world", "cross-world move rejected",);
      }

      const ancestors = await this.getAncestors(newParentId,);
      if (ancestors.some((a,) => a.id === locationId)) {
        throw new LocationMoveError("cycle", "move would create a cycle",);
      }

      parentDepth = ancestors.length;
    }

    // The INSERT/UPDATE depth triggers inspect only the new parent's path, so a
    // deep subtree moved under a deep parent can slip past them.
    const descendants = await this.getDescendants(locationId,);
    const subtreeHeight = descendants.reduce((max, d,) => Math.max(max, d.depth,), 0,);
    if (parentDepth + 1 + subtreeHeight > LOCATION_DEPTH_LIMIT) {
      throw new LocationMoveError("depth", "move would exceed the location depth limit",);
    }

    await this.db.updateTable("locations",).where("id", "=", locationId,).set({
      parent_location_id: newParentId,
    },).execute();
  }
}
