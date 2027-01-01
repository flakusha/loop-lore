// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 316
// Cohesive world-feature wire types shared by the TUI/frontend contract.

import type {
  PartyStatus,
  TravelStatusPayload,
} from "../../validation/schemas/travel-wire";

/**
 * One world invite row returned by GET /api/v1/worlds/:worldId/invites.
 * Mirrors the backend `WorldInviteRow` in src/chat/world-invites.ts.
 */
export interface WorldInviteRow {
  id: string;
  worldId: string;
  code: string;
  createdAt: string;
  expiresAt: string | null;
  maxUses: number | null;
  uses: number;
  status: string;
}

/** */
export interface WorldEditState {
  loading: boolean;
  error: boolean;
  activeTab: string;
  world: { id: string; name: string; description: string | null; lore: string | null; tags: string[] } | null;
  tagsStr: string;
  locations: {
    id: string;
    name: string;
    description: string | null;
    parent_location_id: string | null;
  }[];
  locationsLoaded: boolean;
  loadingLocations: boolean;
  showAddForm: boolean;
  newLocName: string;
  newLocDesc: string;
  newLocParentId: string;
  newLocConnections: string[];
  editingLocationId: string;
  expandedLoc: string;
  editLocName: string;
  editLocDesc: string;
  locationSearch: string;
  items: {
    id: string;
    name: string;
    description: string | null;
    category: string;
    rarity: string;
    value: number;
    weight: number;
    stackable: boolean;
    max_stack: number;
    properties: Record<string, unknown> | null;
  }[];
  itemsLoaded: boolean;
  loadingItems: boolean;
  newItemName: string;
  newItemDesc: string;
  newItemCategory: string;
  newItemRarity: string;
  newItemValue: string;
  newItemWeight: string;
  expandedItem: string;
  editItemName: string;
  editItemDesc: string;
  editItemCategory: string;
  editItemRarity: string;
  editItemValue: string;
  editItemWeight: string;
  locName(locId: string | null,): string;
  instances: {
    id: string;
    item_id: string;
    location_id: string | null;
    owner_actor_id: string | null;
    quantity: number;
    visibility: string;
    created_at: string;
  }[];
  instancesLoaded: boolean;
  loadingInstances: boolean;
  instancesError: string;
  placeLocationId: string;
  placeQuantity: string;
  worldId: string | null;
  invites: WorldInviteRow[];
  loadingInvites: boolean;
  invitesLoaded: boolean;
  invitesError: string;
  newInviteMaxUses: string;
  showInviteForm: boolean;
  init(): void;
  saveWorld(): Promise<void>;
  locationsError: string;
  _locationsLoadToken: number;
  selectedLocationIds: string[];
  selectionAnchor: string | null;
  confirmBulkDeleteLocations: boolean;
  bulkDeleting: boolean;
  bulkReparenting: boolean;
  reparentTargetId: string;
  toggleLocationSelection(locId: string, shiftKey?: boolean,): void;
  selectAllLocations(): void;
  clearLocationSelection(): void;
  bulkLocationAction(path: string, payload: Record<string, unknown>, successMessage: string,): Promise<void>;
  bulkDeleteLocations(): Promise<void>;
  bulkReparentLocations(): Promise<void>;
  loadLocations(): Promise<void>;
  addLocation(): Promise<void>;
  deleteLocation(locId: string,): Promise<void>;
  expandLoc(locId: string,): void;
  saveLocation(locId: string,): Promise<void>;
  filterLocations(): void;
  loadItems(): Promise<void>;
  addItem(): Promise<void>;
  expandItem(itemId: string,): void;
  saveItem(itemId: string,): Promise<void>;
  deleteItem(itemId: string,): Promise<void>;
  loadInstances(itemId: string,): Promise<void>;
  placeInstance(itemId: string,): Promise<void>;
  destroyInstance(instanceId: string,): Promise<void>;
  loadInvites(): Promise<void>;
  createInvite(): Promise<void>;
  copyInviteCode(code: string,): void;
  revokeInvite(inviteId: string,): Promise<void>;
}

/** The world summary the world page header/panels need. */
export interface WorldSummary {
  id: string;
  name: string;
  description: string | null;
  kind: string;
}

/** The SSE `conditions` event payload (routes/worlds/world-stream.ts). */
export interface WorldConditionsSnapshot {
  timeOfDay: string | null;
  weather: string | null;
  season: string | null;
  temperature: number | null;
  day: number | null;
  forecast: WorldForecastEntry[];
}

/** One forecast day of the SSE `conditions` event payload. */
export interface WorldForecastEntry {
  day: number;
  weather: string;
  season: string;
  temperature: number;
}

/** A location row as the world page list needs it. */
export interface WorldLocationLite {
  id: string;
  name: string;
  description: string | null;
  parent_location_id: string | null;
  connections: string;
  coord_x: number | null;
  coord_y: number | null;
}

/** GET /worlds/:worldId/locations/:locId/details payload (location-explorer route). */
export interface WorldLocationDetail {
  id: string;
  name: string;
  description: string | null;
  parent_location_id: string | null;
  parent: { id: string; name: string } | null;
  connections: Array<{ id: string; name: string }>;
  state: {
    description_override: string | null;
    atmosphere: string | null;
    npcs_present: string;
    items_available: string;
    time_of_day: string | null;
    weather: string | null;
    hazards: string;
  } | null;
}

/** A chat the current user participates in (GET /worlds/:worldId/chats). */
export interface WorldChatLite {
  id: string;
  name: string;
  current_location_id: string | null;
  location_name: string | null;
}

/** One node of GET /worlds/:worldId/locations/:locId/path (root-first, self last). */
export interface LocationPathNode {
  id: string;
  parent_location_id: string | null;
  path: string;
  depth: number;
  name?: string;
}

/** GET /worlds/:worldId/npcs-at/:locationId row. */
export interface NpcPresent {
  actorId: string;
  displayName: string;
}

/** A transport following a route (GET /worlds/:worldId/travel/status). */
export type { TransportStatus, } from "../../validation/schemas/travel-wire";

/** A party walking a stored route (GET /worlds/:worldId/travel/status). */
export type { PartyStatus, } from "../../validation/schemas/travel-wire";

/** The whole travel-status payload. */
export type { TravelStatusPayload, } from "../../validation/schemas/travel-wire";

/** One in-flight transport rendered as a progress row. */
export interface TransportProgress {
  name: string;
  pct: number;
  routeName: string;
  nextStopName: string | null;
  hazards: string[];
}

/** One 047 adjacency edge as served to the world page (discovery-filtered
 * server-side; locked edges never reach a player here). */
export interface WorldEdgeLink {
  id: string;
  from_id: string;
  to_id: string;
  mode: string;
  game_hours: number;
  requires_discovery: boolean;
}

/** GET /worlds/:worldId/lore-entries row (camelCase projection). */
export interface WorldLoreEntry {
  id: string;
  name: string | null;
  content: string;
  /** Raw JSON string of trigger keys; parse with `parseLoreKeys`. */
  keys: string | null;
  enabled: string;
  constant: number | null;
  priority: number | null;
  comment: string | null;
  /** 084: serialized reveal-condition JSON; null = not secret. */
  revealCondition?: string | null;
  /** 084: timeline slug scoping; null = every timeline. */
  timelineId?: string | null;
  /** 084: canonical ItemRarity tier ('common' when unset). */
  rarity?: string | null;
}

/** The merged world-page Alpine state. Mixins fill disjoint slices. */
export interface WorldPageState {
  // ── core (world.ts) ──
  worldId: string;
  world: WorldSummary | null;
  worldLoading: boolean;
  worldError: boolean;
  locations: WorldLocationLite[];
  locationsLoading: boolean;
  sseConnected: boolean;
  _conditionsSse: EventSource | null;
  init(): () => void;
  loadWorld(): Promise<void>;
  loadLocations(): Promise<void>;
  connectConditionsStream(): void;
  applyConditions(snapshot: WorldConditionsSnapshot,): void;
  locationById(id: string,): WorldLocationLite | undefined;
  connectionIdsOf(location: WorldLocationLite,): string[];

  // ── time/weather widget (time-weather.ts) ──
  timeOfDay: string | null;
  weather: string | null;
  season: string | null;
  temperature: number | null;
  /** 1-based world-day the snapshot describes. */
  conditionsDay: number | null;
  forecast: WorldForecastEntry[];
  readonly hasConditions: boolean;
  readonly timeIcon: string;
  readonly weatherIcon: string;
  /** Icon for an arbitrary (forecast) weather value. */
  iconForWeather(value: string | null,): string;
  readonly seasonIcon: string;
  readonly isNightNow: boolean;
  readonly forecastAvailable: boolean;
  readonly hasSeason: boolean;

  // ── location details (location-details.ts) ──
  selectedLocationId: string;
  detail: WorldLocationDetail | null;
  detailLoading: boolean;
  detailError: boolean;
  detailNpcs: NpcPresent[];
  /** Ancestor names (root-first) from the /path feed; empty when unavailable. */
  detailPath: string[];
  showItems: boolean;
  readonly detailHazards: string[];
  readonly detailItems: string[];
  /** Resource panel data source — unavailable until the engine lands. */
  readonly resourcesAvailable: boolean;
  /** Shared <option> view-model consumed by location-options.html. */
  readonly optionItems: WorldLocationLite[];

  // ── lore editor (world-lore.ts) ──
  loreEntries: WorldLoreEntry[];
  loreLoading: boolean;
  loreError: boolean;
  loreFormOpen: boolean;
  loreEditingId: string | null;
  loreBusy: boolean;
  loreMessage: string;
  /** Client-side reveal-condition validation feedback (empty = valid). */
  loreFormError: string;
  loreForm: {
    name: string;
    keys: string;
    content: string;
    priority: string;
    constant: boolean;
    revealCondition: string;
    rarity: string;
    timelineId: string;
  };
  /** Canonical rarity tiers for the editor dropdown (ItemRarity scale). */
  readonly loreRarityTiers: readonly string[];
  loadLore(): Promise<void>;
  openLoreForm(id: string | null,): void;
  cancelLoreForm(): void;
  saveLore(): Promise<void>;
  deleteLore(id: string,): Promise<void>;
  parseLoreKeys(raw: string | null | undefined,): string[];
  readonly loreGroups: { constant: WorldLoreEntry[]; enabled: WorldLoreEntry[]; disabled: WorldLoreEntry[] };
  selectLocation(id: string,): Promise<void>;
  loadLocationDetail(id: string,): Promise<void>;
  loadLocationPath(id: string,): Promise<string[]>;

  // ── quick actions (location-actions.ts) ──
  worldChats: WorldChatLite[];
  chatsLoading: boolean;
  loadWorldChats(): Promise<void>;
  chatsAt(locationId: string | null,): WorldChatLite[];
  moveChatTo(chatId: string, locationId: string,): Promise<void>;
  navigateExplore(): void;

  // ── travel interface (travel-interface.ts) ──
  originId: string;
  destinationId: string;
  travelMethodId: string;
  /** 047 adjacency edges visible to this caller (undiscovered ones are
   * hidden server-side for players); lazy-loaded once per page. */
  edgeLinks: WorldEdgeLink[];
  edgesLoaded: boolean;
  edgesLoading: boolean;
  loadGraphEdges(): Promise<void>;
  readonly edgeInfoLabel: string;
  travelStatus: TravelStatusPayload | null;
  travelLoading: boolean;
  showTravelConfirm: boolean;
  travelChatId: string;
  travelBusy: boolean;
  travelMessage: string;
  loadTravelStatus(): Promise<void>;
  readonly destinations: WorldLocationLite[];
  readonly travelEtaLabel: string;
  readonly travelConnected: boolean;
  readonly edgeToDestination: WorldEdgeLink | undefined;
  readonly transportProgresses: TransportProgress[];
  readonly partyStatuses: PartyStatus[];
  openTravelConfirm(): void;
  confirmTravel(): Promise<void>;
}
