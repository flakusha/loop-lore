// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Travel Routes Service — Fractal Locations (TASK-travel-routes-schema-and-crud).
 *
 * CRUD over travel_routes and travel_route_stops, plus the link to a moving
 * transport location. Pre-requisite for the scheduler (T6) which advances
 * travel_progress, and for actor position (T5) which follows the route.
 *
 * Invariants:
 *  - Routes belong to exactly one world.
 *  - Stops are ordered (stop_order unique per route).
 *  - Attaching a transport (kind='transport', mobility_mode != 'static')
 *    sets locations.current_route_id.
 *  - Detaching clears it (and zeros travel_progress so the next attach
 *    starts fresh).
 */
import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import type { DB, } from "../db";
import type { TransportKind, } from "../db/enums-story/world";
import { TaggedError, } from "../errors/tagged";
import { jsonStringifyOr, } from "../utils";
import type { TravelRouteStopRow, } from "../validation/schemas/travel-wire";

/** Machine-readable reason for a travel-route-domain rejection. */
export type TravelRouteErrorTag =
  | "travel-route-not-found"
  | "location-not-found"
  | "cross-world-stop"
  | "invalid-transport";

/**
 * Raised by {@link TravelRouteService} for expected business denials:
 * `travel-route-not-found`/`location-not-found` map to HTTP 404,
 * `cross-world-stop`/`invalid-transport` to 400.
 */
export class TravelRouteError extends TaggedError<TravelRouteErrorTag> {
  /** @param tag - why the operation was rejected */
  constructor(
    public override readonly tag: TravelRouteErrorTag,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options,);
  }
}

export interface CreateTravelRouteInput {
  worldId: string;
  name: string;
  kind: TransportKind;
  loop?: boolean;
  secondsPerUnit?: number;
  waypoints?: Array<{ x: number; y: number; z?: number }>;
}

export interface AddStopInput {
  routeId: string;
  locationId: string;
  stopOrder: number;
  dwellSeconds?: number;
  coordX?: number | null;
  coordY?: number | null;
  coordZ?: number | null;
}

export class TravelRouteService {
  constructor(private readonly db: Kysely<DB>,) {}

  async createRoute(input: CreateTravelRouteInput,): Promise<string> {
    const id = randomUUID();
    await this.db
      .insertInto("travel_routes",)
      .values({
        id,
        world_id: input.worldId,
        name: input.name,
        kind: input.kind,
        waypoints: jsonStringifyOr(input.waypoints ?? [], "[]",),
        loop: input.loop ? 1 : 0,
        seconds_per_unit: input.secondsPerUnit ?? 60,
      } as never,)
      .execute();

    return id;
  }

  /**
   * @param input - the route, the location to stop at, and its order/dwell
   * @returns the new stop row's id
   * @throws {TravelRouteError} If the route or location is missing or cross-world.
   */
  async addStop(input: AddStopInput,): Promise<string> {
    // Validate route scope: the location must be in the same world as the route.
    const route = await this.db
      .selectFrom("travel_routes",)
      .where("id", "=", input.routeId,)
      .select("world_id",)
      .executeTakeFirst();

    if (!route) { throw new TravelRouteError("travel-route-not-found", "travel route not found",); }
    const loc = await this.db
      .selectFrom("locations",)
      .where("id", "=", input.locationId,)
      .select("world_id",)
      .executeTakeFirst();

    if (!loc) { throw new TravelRouteError("location-not-found", "location not found",); }
    if (loc.world_id !== route.world_id) {
      throw new TravelRouteError("cross-world-stop", "cross-world stop rejected",);
    }

    const id = randomUUID();
    await this.db
      .insertInto("travel_route_stops",)
      .values({
        id,
        route_id: input.routeId,
        location_id: input.locationId,
        stop_order: input.stopOrder,
        dwell_seconds: input.dwellSeconds ?? 0,
        coord_x: input.coordX ?? null,
        coord_y: input.coordY ?? null,
        coord_z: input.coordZ ?? null,
      } as never,)
      .execute();

    return id;
  }

  async getStops(routeId: string,): Promise<TravelRouteStopRow[]> {
    return await this.db
      .selectFrom("travel_route_stops",)
      .where("route_id", "=", routeId,)
      .select(["id", "location_id", "stop_order", "dwell_seconds", "coord_x", "coord_y", "coord_z",],)
      .orderBy("stop_order",)
      .execute();
  }

  /**
   * @param locationId - the transport to put on the route
   * @param routeId - the route it should follow
   * @throws {TravelRouteError} If the route/location is missing, cross-world, or the location is not a moving transport.
   */
  async attachTransport(locationId: string, routeId: string,): Promise<void> {
    const route = await this.db
      .selectFrom("travel_routes",)
      .where("id", "=", routeId,)
      .select("world_id",)
      .executeTakeFirst();

    if (!route) { throw new TravelRouteError("travel-route-not-found", "travel route not found",); }
    const loc = await this.db
      .selectFrom("locations",)
      .where("id", "=", locationId,)
      .select(["world_id", "kind", "mobility_mode",],)
      .executeTakeFirst();

    if (!loc) { throw new TravelRouteError("location-not-found", "location not found",); }
    if (loc.world_id !== route.world_id) {
      throw new TravelRouteError("cross-world-stop", "cross-world attach rejected",);
    }

    if (loc.kind !== "transport") {
      throw new TravelRouteError("invalid-transport", "location kind must be 'transport' to attach",);
    }

    if (loc.mobility_mode === "static") {
      throw new TravelRouteError("invalid-transport", "transport must not be static",);
    }

    await this.db.updateTable("locations",).where("id", "=", locationId,).set({
      current_route_id: routeId,
      travel_progress: 0,
    } as never,).execute();
  }

  async detachTransport(locationId: string, routeId?: string,): Promise<void> {
    // Scoped detach: only clear when the location is actually on this route,
    // so a route id from another context cannot clear an unrelated binding.
    let query = this.db.updateTable("locations",).where("id", "=", locationId,);
    if (routeId !== undefined) {
      query = query.where("current_route_id", "=", routeId,);
    }

    await query.set({
      current_route_id: null,
      travel_progress: 0,
    } as never,).execute();
  }

  async getRoutesThroughLocation(
    locationId: string,
  ): Promise<Array<{ id: string; name: string; kind: TransportKind }>> {
    const rows = await this.db
      .selectFrom("travel_route_stops",)
      .innerJoin("travel_routes", "travel_routes.id", "travel_route_stops.route_id",)
      .where("travel_route_stops.location_id", "=", locationId,)
      .select(["travel_routes.id", "travel_routes.name", "travel_routes.kind",],)
      .execute();

    return rows.map((r,) => ({ id: r.id, name: r.name, kind: r.kind, }));
  }

  async progressToLocation(locationId: string,): Promise<{ stopOrder: number; stopLocationId: string } | null> {
    const loc = await this.db
      .selectFrom("locations",)
      .where("id", "=", locationId,)
      .select(["current_route_id", "travel_progress",],)
      .executeTakeFirst();

    if (!loc?.current_route_id) { return null; }
    const stops = await this.getStops(loc.current_route_id,);
    if (stops.length === 0) { return null; }
    const idx = Math.min(Math.floor(loc.travel_progress ?? 0,), stops.length - 1,);
    return { stopOrder: stops[idx]!.stop_order, stopLocationId: stops[idx]!.location_id, };
  }

  async listRoutes(
    worldId: string,
  ): Promise<Array<{ id: string; name: string; kind: TransportKind; loop: number; seconds_per_unit: number }>> {
    const rows = await this.db
      .selectFrom("travel_routes",)
      .where("world_id", "=", worldId,)
      .select(["id", "name", "kind", "loop", "seconds_per_unit",],)
      .orderBy("name", "asc",)
      .execute();

    return rows as Array<{ id: string; name: string; kind: TransportKind; loop: number; seconds_per_unit: number }>;
  }

  async getRoute(
    worldId: string,
    routeId: string,
  ): Promise<
    | { id: string; name: string; kind: TransportKind; loop: number; seconds_per_unit: number; world_id: string }
    | undefined
  > {
    const row = await this.db
      .selectFrom("travel_routes",)
      .where("id", "=", routeId,)
      .where("world_id", "=", worldId,)
      .select(["id", "name", "kind", "loop", "seconds_per_unit", "world_id",],)
      .executeTakeFirst();

    return row as {
      id: string;
      name: string;
      kind: TransportKind;
      loop: number;
      seconds_per_unit: number;
      world_id: string;
    } | undefined;
  }

  /**
   * Delete a stop, scoped to the given route (BUG-travel-route-stop-delete
   * cross-world IDOR: a bare stop id must not be deletable via another
   * route's id).
   * @param routeId - Parent route whose stop is being removed
   * @param stopId - Stop row id
   */
  async removeStop(routeId: string, stopId: string,): Promise<void> {
    await this.db.deleteFrom("travel_route_stops",)
      .where("id", "=", stopId,)
      .where("route_id", "=", routeId,)
      .execute();
  }

  async listStops(routeId: string,): Promise<TravelRouteStopRow[]> {
    return this.getStops(routeId,);
  }
}
