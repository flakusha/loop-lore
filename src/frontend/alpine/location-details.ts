// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Location details panel mixin for the world page (TASK-location-details).
 * Loads the enriched detail feed from the location-explorer route
 * (`GET /worlds/:worldId/locations/:locId/details` — description, parent,
 * connections, location state) plus the NPCs present from the story-states
 * feed (`GET /worlds/:worldId/npcs-at/:locId`). The quick actions live in
 * location-actions.ts; this slice is the read-only picture of a place.
 */
import { parseJsonList, } from "../../utils";
import { fetchWorldJson, } from "./world-fetch";
import type {
  LocationPathNode,
  NpcPresent,
  WorldLocationDetail,
  WorldPageState,
} from "./world-types";

/**
 * Resolve /path nodes to display names. The wire nodes carry no name, so
 * callers resolve via the loaded location list (then the detail name for
 * self); the path's last segment and finally the id are fallbacks.
 * @param nodes - root-first path nodes (self last)
 * @param resolveName - id → known name, if any
 * @returns ancestor names in wire order
 */
export function breadcrumbNames(
  nodes: LocationPathNode[],
  resolveName: (id: string,) => string | undefined,
): string[] {
  return nodes.map((node,) => {
    const known = resolveName(node.id,);
    if (known) { return known; }
    if (typeof node.name === "string" && node.name !== "") { return node.name; }
    const segment = node.path.split("/",).filter(Boolean,).at(-1,);
    return segment ?? node.id;
  },);
}

/** Detail + NPC state for the world page. */
export const locationDetails: Partial<WorldPageState> & ThisType<WorldPageState> = {
  selectedLocationId: "",
  detail: null,
  detailLoading: false,
  detailError: false,
  detailNpcs: [],
  detailPath: [],
  showItems: false,

  /** Hazards of the selected location's state, as a string list. */
  /** @returns {string[]} */
  get detailHazards(): string[] {
    return parseJsonList(this.detail?.state?.hazards,);
  },

  /** Items available at the selected location, as a string list. */
  /** @returns {string[]} */
  get detailItems(): string[] {
    return parseJsonList(this.detail?.state?.items_available,);
  },

  /**
   * Whether the resource/extraction panel can show real data. The extraction
   * engine lives on a sibling branch and no resource table is reachable from
   * this build, so the panel always renders its explicit empty state rather
   * than an empty-looking list that reads as "no resources here".
   * @returns {boolean}
   */
  get resourcesAvailable(): boolean {
    return false;
  },

  /**
   * @param id
   * @returns {Promise<void>}
   */
  async selectLocation(id: string,) {
    if (this.selectedLocationId === id && this.detail) { return; }
    this.selectedLocationId = id;
    this.showItems = false;
    await this.loadLocationDetail(id,);
  },

  /**
   * @param id
   * @returns {Promise<void>}
   */
  async loadLocationDetail(id: string,) {
    this.detailLoading = true;
    this.detailError = false;
    try {
      const detailBody = await fetchWorldJson<{ data?: WorldLocationDetail }>(
        this.worldId,
        `/locations/${id}/details`,
      );

      const npcBody = await fetchWorldJson<NpcPresent[]>(this.worldId, `/npcs-at/${id}`,);

      if (detailBody === null || npcBody === null) {
        this.detailError = true;
        return;
      }

      this.detail = detailBody.data ?? null;
      this.detailNpcs = Array.isArray(npcBody,) ? npcBody : [];
      this.detailPath = await this.loadLocationPath(id,);
    } catch {
      this.detailError = true;
    } finally {
      this.detailLoading = false;
    }
  },

  /**
   * Breadcrumb names from GET /locations/:locId/path (root-first, self
   * last). Best-effort: any failure yields an empty breadcrumb rather
   * than failing the whole detail load. Names resolve via the loaded
   * location list, then the already-loaded detail name for self.
   * @param id
   * @returns {Promise<string[]>}
   */
  async loadLocationPath(id: string,): Promise<string[]> {
    const body = await fetchWorldJson<{ data?: LocationPathNode[] }>(
      this.worldId,
      `/locations/${id}/path`,
    );

    const nodes = body?.data;
    if (!Array.isArray(nodes,)) { return []; }
    const byId = new Map((this.locations ?? []).map((loc,) => [loc.id, loc.name,] as const),);
    return breadcrumbNames(
      nodes,
      (nodeId,) => byId.get(nodeId,) ?? (this.detail?.id === nodeId ? this.detail.name : undefined),
    );
  },
};
