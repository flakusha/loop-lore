// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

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
  NpcKarma,
} from "./chat-types/npc";

import { t, } from "./i18n";
import {
  fetchActorKarma,
  fetchFactionStanding,
  fetchNpcActors,
  fetchWorldFactions,
  npcErrorKey,
  npcErrorStatus,
  type NpcFetcher,
} from "./npc-api";
import { npcDisplay, STANDING_TIERS, } from "./npc-display";
import { npcRelationshipsPanel, } from "./npc-relationships";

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
        this.npcs = rows.map((a,) => ({
          id: a.id,
          name: a.display_name,
          role: a.actor_type,
          location: "",
          disposition: "neutral" as const,
          dispositionScore: 0,
          description: a.description ?? "",
          stats: [],
          inventory: [],
          schedule: [],
          factionId: null,
          portrait: a.avatar_asset_id,
        }));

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

      try {
        const rows = await fetchWorldFactions(this.worldId, fetcher,);
        this.factions = rows.map((f,) => ({
          id: f.id,
          name: f.name,
          icon: "",
          description: f.description ?? "",
          standing: 0,
          disposition: "neutral" as const,
          tier: "",
          benefits: [],
          quests: [],
          members: [],
        }));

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
