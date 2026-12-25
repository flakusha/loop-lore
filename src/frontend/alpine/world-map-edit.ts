// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Zone rect editor — the write half of `worldMapZones` (world-map.ts), used by
 * the world-edit Zones tab.
 *
 * Creates, replaces and deletes `map_zones` rects through the existing
 * owner-gated routes (POST/PUT/DELETE /api/v1/worlds/:worldId/maps/:mapId/zones)
 * and re-reads the map from the server after every write, so the drawn SVG is
 * never a client-side guess. A refusal keeps the form open and shows the
 * server reason. No new endpoint, no migration.
 */
import { safeResponseJson, } from "../../utils";
import { feFetch, getThrownErrorMessage, } from "../fe-fetch";
import { jsonBody, } from "./json";
import { log as rootLog, } from "./logger";

const log = rootLog.child({ module: "world-map-zones", },);

/** A `world_maps` row as exposed over the wire (snake_case, MapSchemas.Map). */
export interface MapWire {
  id: string;
  name: string;
  width: number;
  height: number;
  map_type: string;
}

/** A `map_zones` row as exposed over the wire (camelCase, MapSchemas.Zone). */
export interface ZoneWire {
  id: string;
  name: string;
  zoneType: string;
  x: number;
  y: number;
  width: number;
  height: number;
  z: number;
  locationId: string | null;
}

/** One map with the zones drawn on it. */
export interface MapZoneGroup {
  map: MapWire;
  zones: ZoneWire[];
}

/** One `locations` row offered as a zone anchor. */
interface LocationOption {
  id: string;
  name: string;
}

/** The rect being created (`zoneId === null`) or replaced. */
interface ZoneDraft {
  mapId: string;
  zoneId: string | null;
  name: string;
  zoneType: string;
  x: number | string;
  y: number | string;
  width: number | string;
  height: number | string;
  z: number | string;
  locationId: string;
}

/** The zone kinds the API accepts (ZoneType in src/db/enums-story/world-license). */
const ZONE_TYPES = [
  "region",
  "city",
  "district",
  "building",
  "dungeon",
  "wilderness",
  "location",
];

/** Parse a form field into a whole number; null when it is not one. */
function toInt(value: unknown,): number | null {
  const text = typeof value === "number" ? String(value,) : String(value ?? "",).trim();
  if (text === "") { return null; }
  const parsed = Number(text,);
  return Number.isInteger(parsed,) ? parsed : null;
}

/** What the editor needs from the map-zones component it extends. */
interface ZoneEditorHost {
  worldId: string;
  groups: MapZoneGroup[];
}

/** The editor half of the map-zones component state. */
export interface ZoneEditorState extends ZoneEditorHost {
  /** Locations offered as zone anchors; loaded on first editor use. */
  locations: LocationOption[];
  /** The zone kinds the API accepts. */
  zoneTypes: string[];
  /** The rect being created or replaced; null while the form is closed. */
  draft: ZoneDraft | null;
  saving: boolean;
  /** True when the last save was refused. */
  saveError: boolean;
  /** The server reason the last save was refused; null when it carried none. */
  saveMessage: string | null;
  /** True when the form holds a field that is not a whole number. */
  invalidRect: boolean;
  /** Zone id whose delete awaits the confirming click; null otherwise. */
  deleteConfirmId: string | null;
  deleting: boolean;
  /** True when the last delete was refused. */
  deleteError: boolean;
  /** The server reason the last delete was refused; null when it carried none. */
  deleteMessage: string | null;
  reloadMap(mapId: string,): Promise<void>;
  loadLocations(): Promise<void>;
  startCreate(group: MapZoneGroup,): void;
  startEdit(group: MapZoneGroup, zone: ZoneWire,): void;
  cancelDraft(): void;
  saveDraft(): Promise<void>;
  askDelete(zoneId: string,): void;
  cancelDelete(): void;
  confirmDelete(group: MapZoneGroup, zone: ZoneWire,): Promise<void>;
}

/**
 * @returns the editor state and methods, merged into the map-zones component
 */
export function zoneEditor(): ZoneEditorState {
  return {
    worldId: "",
    groups: [],
    locations: [],
    zoneTypes: ZONE_TYPES,
    draft: null,
    saving: false,
    saveError: false,
    saveMessage: null,
    invalidRect: false,
    deleteConfirmId: null,
    deleting: false,
    deleteError: false,
    deleteMessage: null,

    /** Re-read one map zones from the server after a write. */
    async reloadMap(mapId: string,): Promise<void> {
      const group = this.groups.find((candidate,) => candidate.map.id === mapId);
      if (!group) { return; }

      const res = await feFetch(
        `/api/v1/worlds/${encodeURIComponent(this.worldId,)}/maps/${encodeURIComponent(mapId,)}/zones`,
      );

      const body = (await safeResponseJson(res,)) as { data: ZoneWire[] } | null;
      if (body === null) { throw new Error("Malformed JSON response",); }

      group.zones = body.data ?? [];
    },

    /** Load the world locations once, for the anchor select. */
    async loadLocations(): Promise<void> {
      if (this.locations.length > 0) { return; }

      try {
        const res = await feFetch(
          `/api/v1/worlds/${encodeURIComponent(this.worldId,)}/locations?pageSize=200`,
        );

        const body = (await safeResponseJson(res,)) as { data: LocationOption[] } | null;
        this.locations = body?.data ?? [];
      } catch (error) {
        log.warn("zone anchor locations load failed", { error: String(error,), },);
      }
    },

    startCreate(group: MapZoneGroup,): void {
      this.draft = {
        mapId: group.map.id,
        zoneId: null,
        name: "",
        zoneType: "region",
        x: 0,
        y: 0,
        width: 1,
        height: 1,
        z: 0,
        locationId: "",
      };

      this.saveError = false;
      this.saveMessage = null;
      this.invalidRect = false;
      void this.loadLocations();
    },

    startEdit(group: MapZoneGroup, zone: ZoneWire,): void {
      this.draft = {
        mapId: group.map.id,
        zoneId: zone.id,
        name: zone.name,
        zoneType: zone.zoneType,
        x: zone.x,
        y: zone.y,
        width: zone.width,
        height: zone.height,
        z: zone.z,
        locationId: zone.locationId ?? "",
      };

      this.saveError = false;
      this.saveMessage = null;
      this.invalidRect = false;
      void this.loadLocations();
    },

    cancelDraft(): void {
      this.draft = null;
      this.saveError = false;
      this.saveMessage = null;
      this.invalidRect = false;
    },

    /** Create or replace the drafted rect, then re-read the map from the server. */
    async saveDraft(): Promise<void> {
      const draft = this.draft;
      if (draft === null || this.saving) { return; }

      const rect = {
        x: toInt(draft.x,),
        y: toInt(draft.y,),
        width: toInt(draft.width,),
        height: toInt(draft.height,),
        z: toInt(draft.z,),
      };

      if (Object.values(rect,).some((value,) => value === null)) {
        this.invalidRect = true;
        return;
      }

      this.invalidRect = false;
      this.saveError = false;
      this.saveMessage = null;
      this.saving = true;
      const base = `/api/v1/worlds/${encodeURIComponent(this.worldId,)}/maps/${encodeURIComponent(draft.mapId,)}/zones`;
      try {
        await feFetch(draft.zoneId === null ? base : `${base}/${encodeURIComponent(draft.zoneId,)}`, {
          method: draft.zoneId === null ? "POST" : "PUT",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({
            name: draft.name.trim(),
            zoneType: draft.zoneType,
            ...rect,
            locationId: draft.locationId === "" ? null : draft.locationId,
          },),
        },);

        await this.reloadMap(draft.mapId,);
        this.draft = null;
      } catch (error) {
        log.warn("zone save failed", { error: String(error,), },);
        const reason = getThrownErrorMessage(error, "",);
        this.saveError = true;
        this.saveMessage = reason === "" ? null : reason;
      } finally {
        this.saving = false;
      }
    },

    askDelete(zoneId: string,): void {
      this.deleteConfirmId = zoneId;
      this.deleteError = false;
      this.deleteMessage = null;
    },

    cancelDelete(): void {
      this.deleteConfirmId = null;
      this.deleteError = false;
      this.deleteMessage = null;
    },

    /** Delete one zone after its confirming click, then re-read the map. */
    async confirmDelete(group: MapZoneGroup, zone: ZoneWire,): Promise<void> {
      if (this.deleting) { return; }

      this.deleting = true;
      this.deleteError = false;
      this.deleteMessage = null;
      try {
        await feFetch(
          `/api/v1/worlds/${encodeURIComponent(this.worldId,)}/maps/${encodeURIComponent(group.map.id,)}/zones/${
            encodeURIComponent(zone.id,)
          }`,
          { method: "DELETE", },
        );

        await this.reloadMap(group.map.id,);
        this.deleteConfirmId = null;
      } catch (error) {
        log.warn("zone delete failed", { error: String(error,), },);
        const reason = getThrownErrorMessage(error, "",);
        this.deleteError = true;
        this.deleteMessage = reason === "" ? null : reason;
      } finally {
        this.deleting = false;
      }
    },
  };
}
