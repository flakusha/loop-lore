// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 261
// Cohesive single-purpose NPC viewer root; splitting its fetch/render helpers
// would fragment one Alpine component for a gate unblock.

/**
 * NPC Management UI — Alpine.js Component
 *
 * Provides NPC viewer, relationship map, faction relations, and karma display
 * from real HTTP routes. An optional injected fetcher allows deterministic tests.
 * Follows rpg-stats.ts pattern: extends ChatState via (globalThis as any).
 */
import type {
  NpcData,
  NpcFaction,
  NpcInventoryItem,
  NpcKarma,
  NpcScheduleEntry,
} from "./chat-types/npc";

import { t, } from "./i18n";
import { jsonParseOr, } from "./json";
import {
  fetchActorKarma,
  fetchFactionMembers,
  fetchFactionStanding,
  fetchNpcActors,
  fetchNpcStates,
  fetchWorldFactions,
  npcErrorKey,
  npcErrorStatus,
  type NpcFetcher,
} from "./npc-api";
import { npcDisplay, STANDING_TIERS, } from "./npc-display";
import { npcRelationshipsPanel, } from "./npc-relationships";

/** Parse the `npc_states.inventory` JSON blob into viewer inventory rows. */
function parseInventory(raw: string | undefined,): NpcInventoryItem[] {
  if (!raw) { return []; }
  const parsed = jsonParseOr<unknown>(raw, null,);
  if (!Array.isArray(parsed,)) { return []; }
  const items: NpcInventoryItem[] = [];
  for (const entry of parsed) {
    if (!entry || typeof entry !== "object") { continue; }
    const row = entry as Record<string, unknown>;
    const id = typeof row.id === "string" ? row.id : null;
    if (!id) { continue; }
    items.push({
      id,
      name: typeof row.name === "string" ? row.name : id,
      category: typeof row.category === "string" ? row.category : "",
      quantity: typeof row.quantity === "number" ? row.quantity : 1,
    },);
  }

  return items;
}

/** Parse the `npc_states.schedule` JSON blob (movement pattern + target location). */
function parseSchedule(raw: string | undefined,): NpcScheduleEntry[] {
  if (!raw) { return []; }
  const parsed = jsonParseOr<unknown>(raw, null,);
  if (!parsed || typeof parsed !== "object") { return []; }
  const schedule = parsed as Record<string, unknown>;
  const activity = typeof schedule.movementPattern === "string" ? schedule.movementPattern : "";
  if (!activity) { return []; }
  return [{
    startTime: "",
    endTime: "",
    activity,
    location: typeof schedule.targetLocationId === "string" ? schedule.targetLocationId : "",
  },];
}

/** Optional seam for unit tests (injected fetcher + explicit world scope). */
export interface NpcManagementOptions {
  fetcher?: NpcFetcher;
  worldId?: string;
}

// ── Component Registration ──────────────────────────────────
globalThis.npcManagementState = function(opts: NpcManagementOptions = {},) {
  const fetcher = opts.fetcher;
  return {
    ...npcDisplay,
    ...npcRelationshipsPanel,
    ...(opts.worldId ? { worldId: opts.worldId, } : {}),
    _npcFetcher: fetcher,

    // NPC Viewer
    npcs: [] as NpcData[],
    selectedNpcId: null as string | null,
    npcSearch: "",
    npcFilter: "all",
    loadingNpcs: false,
    npcsError: "",

    // Factions
    factions: [] as NpcFaction[],
    selectedFactionId: null as string | null,
    loadingFactions: false,
    factionsError: "",

    // Karma
    karma: null as NpcKarma | null,
    npcKarmaActorId: null as string | null,
    loadingKarma: false,
    karmaError: "",

    // Active panel
    npcActivePanel: "viewer" as "viewer" | "relationships" | "factions" | "karma",

    // Standing tiers
    standingTiers: STANDING_TIERS,

    init() {
      this.loadNpcs();
      this.loadFactions();
      this.loadKarma();
    },

    /** Selected actor used for karma and faction standing reads. */
    get karmaActorId(): string | null {
      return this.npcKarmaActorId ?? this.selectedNpcId ?? this.relationshipActorId ?? this.npcs[0]?.id ?? null;
    },

    // ── NPC Viewer ──────────────────────────────────────────
    async loadNpcs() {
      this.loadingNpcs = true;
      this.npcsError = "";
      try {
        const rows = await fetchNpcActors(fetcher,);
        const states = this.worldId ? await fetchNpcStates(this.worldId, fetcher,) : [];

        const stateByActor = new Map(states.map((s,) => [s.actor_id, s,]),);
        this.npcs = rows.map((a,) => {
          const state = stateByActor.get(a.id,);
          return {
            id: a.id,
            name: a.display_name,
            role: a.actor_type,
            location: state?.location_id ?? "",
            disposition: "neutral" as const,
            dispositionScore: 0,
            description: a.description ?? "",
            stats: state ? [{ name: "health", value: state.health, },] : [],
            inventory: parseInventory(state?.inventory,),
            schedule: parseSchedule(state?.schedule,),
            factionId: this.factions.find((f,) => f.members.some((m,) => m.id === a.id))?.id ?? null,
            portrait: a.avatar_asset_id,
          };
        },);

        if (this.npcs.length > 0 && !this.selectedNpcId) {
          this.selectedNpcId = this.npcs[0]!.id;
          this.npcKarmaActorId = this.selectedNpcId;
        }

        void this.loadKarma();
        if (this.selectedFactionId) { void this.loadFactionStanding(this.selectedFactionId,); }
      } catch (e) {
        this.npcs = [];
        this.npcsError = t(npcErrorKey(npcErrorStatus(e,),),);
      } finally {
        this.loadingNpcs = false;
      }
    },

    selectNpc(id: string,) {
      this.selectedNpcId = id;
      this.npcKarmaActorId = id;
      if (this.npcActivePanel === "karma") { void this.loadKarma(); }
      if (this.selectedFactionId) { void this.loadFactionStanding(this.selectedFactionId,); }
    },

    get selectedNpc(): NpcData | null {
      return this.npcs.find((n,) => n.id === this.selectedNpcId) ?? null;
    },

    get filteredNpcs(): NpcData[] {
      const result: NpcData[] = [];
      const q = this.npcSearch.trim().toLowerCase();
      for (const n of this.npcs) {
        if (
          q && !n.name.toLowerCase().includes(q,) && !n.role.toLowerCase().includes(q,) &&
          !n.location.toLowerCase().includes(q,)
        ) {
          continue;
        }

        if (this.npcFilter !== "all" && n.disposition !== this.npcFilter) {
          continue;
        }

        result.push(n,);
      }

      return result;
    },

    // ── Factions ────────────────────────────────────────────
    async loadFactions() {
      this.loadingFactions = true;
      this.factionsError = "";
      if (!this.worldId) {
        this.factions = [];
        this.factionsError = t("errors.notFound",);
        this.loadingFactions = false;
        return;
      }

      const worldId = this.worldId;
      try {
        const rows = await fetchWorldFactions(worldId, fetcher,);
        this.factions = [];
        for (const f of rows) {
          const members = await fetchFactionMembers(worldId, f.id, fetcher,);
          this.factions.push({
            id: f.id,
            name: f.name,
            icon: "",
            description: f.description ?? "",
            standing: 0,
            disposition: "neutral" as const,
            tier: "",
            benefits: [],
            quests: [],
            members: members.map((m,) => ({
              id: m.actorId,
              name: m.name ?? m.actorId,
              role: m.role,
            })),
          },);
        }

        const factionByActor = new Map<string, string>();
        for (const faction of this.factions) {
          for (const member of faction.members) {
            if (!factionByActor.has(member.id,)) { factionByActor.set(member.id, faction.id,); }
          }
        }

        for (const npc of this.npcs) {
          npc.factionId = factionByActor.get(npc.id,) ?? null;
        }

        if (this.factions.length > 0 && !this.selectedFactionId) {
          this.selectedFactionId = this.factions[0]!.id;
        }

        if (this.selectedFactionId) {
          await this.loadFactionStanding(this.selectedFactionId,);
        }
      } catch (e) {
        this.factions = [];
        this.factionsError = t(npcErrorKey(npcErrorStatus(e,),),);
      } finally {
        this.loadingFactions = false;
      }
    },

    selectFaction(id: string,) {
      this.selectedFactionId = id;
      void this.loadFactionStanding(id,);
    },

    /** Load tenant-scoped standing for the active actor with one faction. */
    async loadFactionStanding(factionId: string,) {
      const actorId = this.karmaActorId;
      if (!this.worldId || !actorId) { return; }
      try {
        const standing = await fetchFactionStanding(this.worldId, actorId, factionId, fetcher,);
        const faction = this.factions.find((f,) => f.id === factionId);
        if (faction) {
          faction.standing = standing.standing;
          faction.tier = standing.tier;
        }
      } catch (e) {
        this.factionsError = t(npcErrorKey(npcErrorStatus(e,),),);
      }
    },

    get selectedFaction(): NpcFaction | null {
      return this.factions.find((f,) => f.id === this.selectedFactionId) ?? null;
    },

    // ── Karma ───────────────────────────────────────────────
    async loadKarma() {
      this.loadingKarma = true;
      this.karmaError = "";
      const actorId = this.karmaActorId;
      if (!this.worldId || !actorId) {
        this.karma = null;
        this.loadingKarma = false;
        return;
      }

      try {
        const profile = await fetchActorKarma(this.worldId, actorId, fetcher,);
        this.karma = {
          overall: profile.overall,
          categories: Object.entries(profile.categories,).map(([name, value,],) => ({
            name,
            value,
            label: this.getKarmaLabel(value,),
          })),
          titles: profile.tier ? [profile.tier,] : [],
        };
      } catch (e) {
        this.karma = null;
        this.karmaError = t(npcErrorKey(npcErrorStatus(e,),),);
      } finally {
        this.loadingKarma = false;
      }
    },

    selectKarmaActor(id: string,) {
      this.npcKarmaActorId = id;
      void this.loadKarma();
    },
  };
};
