// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * World Map Zones — Alpine view for world-detail.html (read-only) and the
 * world-edit Zones tab (read view plus the owner-gated rect editor).
 *
 * Lists the world maps (GET /api/v1/worlds/:id/maps) and each map zones
 * (GET .../maps/:mapId/zones), rendering tile rectangles as SVG. Clicking the
 * map resolves the zone at that tile through the real point-resolve endpoint
 * (GET .../maps/:mapId/zone-at?x&y&z). The editor half lives in
 * world-map-edit.ts and writes through the existing owner-gated zone routes.
 *
 * Registered on globalThis as `worldMapZones` (the same pattern
 * world-timeline-bar/worldState use) so x-data resolves from the pages bundle.
 */
import { safeResponseJson, } from "../../utils";
import { feFetch, } from "../fe-fetch";
import { log as rootLog, } from "./logger";
import { zoneEditor, } from "./world-map-edit";
import type { MapWire, MapZoneGroup, ZoneEditorState, ZoneWire, } from "./world-map-edit";

const log = rootLog.child({ module: "world-map-zones", },);

/** Escape zone names before they go through x-html (SVG inner markup).
 * KEPT SVG-specific (canonical escapeHtml adoption): SVG `<text>` content
 * is XML text — `& < >` only; quotes are legal there and entity-encoding
 * them would change rendered labels for zero security gain. */
function escapeSvgText(value: string,): string {
  return value
    .replaceAll("&", "&amp;",)
    .replaceAll("<", "&lt;",)
    .replaceAll(">", "&gt;",)
    .replaceAll('"', "&quot;",);
}

/** Coerce an API numeric field into a finite, non-negative SVG number. */
function svgNumber(value: unknown,): number {
  const parsed = Number(value,);
  return Number.isFinite(parsed,) ? Math.max(0, parsed,) : 0;
}

interface WorldMapZonesState extends ZoneEditorState {
  loading: boolean;
  loadError: boolean;
  /** Zone name resolved for the last picked tile; null when off-map. */
  resolvedZone: string | null;
  /** Map the last pick was made on; null before the first pick. */
  resolvedMap: string | null;
  resolveError: boolean;
  init(): Promise<void>;
  svgInner(group: MapZoneGroup,): string;
  pick(event: MouseEvent, group: MapZoneGroup,): Promise<void>;
}

/** Zone fill palette: the theme accent tokens, cycled per zone. */
const ZONE_COLORS = [
  "--accent-blue",
  "--accent-green",
  "--accent-yellow",
  "--accent-purple",
  "--accent-red",
  "--accent-primary",
];

/**
 * @param worldId the world whose maps are listed
 * @returns the Alpine component state
 */
function worldMapZonesImpl(worldId: string,): WorldMapZonesState {
  return {
    ...zoneEditor(),
    worldId,
    groups: [],
    loading: true,
    loadError: false,
    resolvedZone: null,
    resolvedMap: null,
    resolveError: false,

    async init() {
      try {
        const res = await feFetch(`/api/v1/worlds/${encodeURIComponent(this.worldId,)}/maps`,);
        if (!res.ok) {
          this.loadError = true;
          return;
        }

        const mapsBody = (await safeResponseJson(res,)) as { data: MapWire[] }; // server MapListResponse envelope
        if (mapsBody === null) { throw new Error("Malformed JSON response",); }
        const groups: MapZoneGroup[] = [];
        for (const map of mapsBody.data ?? []) {
          const zonesRes = await feFetch(
            `/api/v1/worlds/${encodeURIComponent(this.worldId,)}/maps/${encodeURIComponent(map.id,)}/zones`,
          );

          const zonesBody = (await safeResponseJson(zonesRes,)) as { data: ZoneWire[] }; // ZoneListResponse envelope
          if (zonesBody === null) { throw new Error("Malformed JSON response",); }
          const zones = zonesRes.ok ? zonesBody.data ?? [] : [];
          groups.push({ map, zones, },);
        }

        this.groups = groups;
      } catch (error) {
        log.warn("map zone load failed", { error: String(error,), },);
        this.loadError = true;
      } finally {
        this.loading = false;
      }
    },

    /**
     * Inner SVG markup for one map: a surface rect plus one labeled rect per
     * zone, colored by cycling the accent palette. Bound via x-html because
     * Alpine `<template>` nodes do not parse inside SVG.
     */
    svgInner(group: MapZoneGroup,): string {
      const zoneRects = group.zones.map((zone, index,) => {
        const color = `var(${ZONE_COLORS[index % ZONE_COLORS.length]})`;
        const label = escapeSvgText(zone.name,);
        const x = svgNumber(zone.x,);
        const y = svgNumber(zone.y,);
        return `<rect class="map-zone-rect" x="${x}" y="${y}" width="${svgNumber(zone.width,)}" ` +
          `height="${svgNumber(zone.height,)}" fill="${color}" stroke="${color}"></rect>` +
          `<text class="map-zone-label" x="${x + 1}" y="${y + 3}">${label}</text>`;
      },);

      return `<rect class="map-zone-surface" x="0" y="0" width="${svgNumber(group.map.width,)}" ` +
        `height="${svgNumber(group.map.height,)}"></rect>${zoneRects.join("",)}`;
    },

    async pick(event: MouseEvent, group: MapZoneGroup,): Promise<void> {
      const rect = (event.currentTarget as SVGElement).getBoundingClientRect(); // well-known DOM node
      if (rect.width === 0 || rect.height === 0) { return; }
      const x = Math.floor((event.clientX - rect.left) / rect.width * group.map.width,);
      const y = Math.floor((event.clientY - rect.top) / rect.height * group.map.height,);

      this.resolveError = false;
      this.resolvedMap = group.map.name;
      this.resolvedZone = null;
      try {
        const url = `/api/v1/worlds/${encodeURIComponent(this.worldId,)}/maps/` +
          `${encodeURIComponent(group.map.id,)}/zone-at?x=${x}&y=${y}&z=0`;

        const res = await feFetch(url,);
        if (!res.ok) {
          this.resolveError = true;
          return;
        }

        const zoneBody = (await safeResponseJson(res,)) as { data: ZoneWire | null }; // ZoneAtPointResponse envelope
        if (zoneBody === null) { throw new Error("Malformed JSON response",); }
        this.resolvedZone = zoneBody.data?.name ?? null;
      } catch (error) {
        log.warn("zone-at resolve failed", { error: String(error,), },);
        this.resolveError = true;
      }
    },
  };
}

(globalThis as unknown as Record<string, unknown>)["worldMapZones"] = worldMapZonesImpl;

export { worldMapZonesImpl as worldMapZones, };
export type { MapWire, WorldMapZonesState, ZoneWire, };
