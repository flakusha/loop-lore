// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 440

// ── Inventory panel state (Phase 1: display; Phase 2: equipment loadout; trading arrives in Phase 3).
// Drives:
//   GET    /api/v1/actors/:actorId/items                       (list, paginated)
//   POST   /api/v1/actors/:actorId/items/:itemId/equip
//   POST   /api/v1/actors/:actorId/items/:itemId/unequip
//   POST   /api/v1/actors/:actorId/items/:itemId/transfer       { toActorId, quantity }
//   GET    /api/v1/actors/:actorId/items/equipped
//   GET    /api/v1/actors/:actorId/items/carry
//   DELETE /api/v1/actors/:actorId/items/:entityId              (drop)
// Sorting/filtering/view reuse src/frontend/inventory/inventory-grid.ts.
// No SSE for item lists exists in the codebase (hx-sse ext is loaded but no
// list subscribes to one), so the panel refreshes by re-fetching after
// mutations instead of holding a stream.
import { safeResponseJson, } from "../../utils";
import {
  filterItems,
  type InventoryFilter,
  type InventoryItem,
  type InventorySortKey,
  type InventoryView,
  sortItems,
} from "../inventory/inventory-grid.js";
import { clearSelection, reduceSelection, selectAllVisible, } from "./chat-utils/selection";
import { apiFetch, } from "./htmx.js";
import { t, } from "./i18n.js";
import { jsonBody, } from "./json.js";
import { log as rootLog, } from "./logger.js";

const log = rootLog.child({ module: "inventory", },);

/** Alpine scope for the inventory panel. */
export interface InventoryState {
  _invActorId: string | null;
  items: InventoryItem[];
  loading: boolean;
  loadError: string;
  /** True when the actor is missing or the server denied access (401/403/404). */
  accessDenied: boolean;
  view: InventoryView;
  sort: InventorySortKey;
  typeFilter: string;
  rarityFilter: string;
  equippedOnly: boolean;
  usableOnly: boolean;
  selectedId: string | null;
  /** Ids ticked for the bulk delete toolbar (independent of the details row). */
  selectedIds: string[];
  _itemSelectionAnchorId: string | null;
  bulkDeleting: boolean;
  /** True after the first bulk-delete click; the next click executes. */
  confirmBulkDelete: boolean;
  busy: boolean;
  message: string;
  error: string;
  equipped: InventoryItem[];
  equippedLoading: boolean;
  equippedError: string;
  /** Point the panel at an actor; clears rows when the actor changes. */
  setActorId(actorId: string,): void;
  /** Rows after the active filter + sort. */
  visibleItems(): InventoryItem[];
  /** Active filter object derived from the scalar fields. */
  activeFilter(): InventoryFilter;
  /** Row currently shown in the details panel, if any. */
  selectedItem(): InventoryItem | null;
  /** Select a row by id (no-op when the id is unknown). */
  select(itemId: string,): void;
  /**
   * Move the row selection `delta` rows within the visible list (epic
   * Phase 3 inventory ↑/↓ navigation). Wraps nothing: clamps at both ends;
   * with no selection yet, ↓ picks the first row and ↑ the last. When the
   * panel element is given, focuses the new row's details button so
   * keyboard and screen-reader focus follow the selection.
   */
  moveSelection(delta: number, panel?: ParentNode,): void;
  /** Reload rows from the server. */
  load(): Promise<void>;
  /** Equip the row, then reload. */
  equip(itemId: string,): Promise<void>;
  /** Unequip the row, then reload. */
  unequip(itemId: string,): Promise<void>;
  /** Drop (DELETE) the row, then reload. */
  drop(itemId: string,): Promise<void>;
  /** Toggle one row in the bulk-delete selection; shift selects a visible range. */
  toggleItemSelection(itemId: string, shiftKey?: boolean,): void;
  /** Tick every currently visible row. */
  selectAllVisibleItems(): void;
  /** Clear the bulk-delete selection. */
  clearItemSelection(): void;
  /** POST selected ids to the batch delete endpoint, then reload. */
  bulkDeleteItems(): Promise<void>;
  /** Transfer `quantity` of the `itemId` row to `toActorId`, then reload. */
  transfer(transfer: { itemId: string; toActorId: string; quantity: number },): Promise<void>;
  /** Reload equipped rows from the server. */
  loadEquipped(): Promise<void>;
  /** Flip grid/list view. */
  toggleView(): void;
}

/** Decode the paginated list body; the generic entity shape is `{ data }`. */
function rowsFromBody(body: unknown,): InventoryItem[] {
  if (body && typeof body === "object" && Array.isArray((body as { data?: unknown }).data,)) {
    return (body as { data: InventoryItem[] }).data;
  }

  return Array.isArray(body,) ? (body as InventoryItem[]) : [];
}

/**
 * Normalize the equipped endpoint body: raw `selectAll` rows (snake_case)
 * rather than the CRUD list's camelCase shape. Bare `{ data }` wrap and
 * camelCase pass-through stay accepted.
 * @param body Decoded response body.
 * @returns Equipped rows in `InventoryItem` shape.
 */
function normalizeEquipped(body: unknown,): InventoryItem[] {
  const rows = rowsFromBody(body,);
  return rows.map((row,) => {
    const record = row as unknown as Record<string, unknown>;
    const itemType = record["itemType"] ?? record["item_type"];
    const equipped = record["equipped"] ?? "equipped";
    return {
      ...row,
      itemType: typeof itemType === "string" ? itemType : "misc",
      equipped: typeof equipped === "string" || typeof equipped === "boolean" ? equipped : "equipped",
    } as InventoryItem;
  },);
}

/** 401/403/404 mean the actor is missing or not the caller's; hide the panel. */
const isActorDenied = (status: number,): boolean => status === 401 || status === 403 || status === 404;

/** POST/DELETE helper: false on transport error or non-2xx. */
async function mutate(url: string, init: RequestInit,): Promise<{ ok: boolean; message?: string }> {
  try {
    const res = await apiFetch(url, init,);
    if (res.ok) { return { ok: true, }; }
    const body = ((await safeResponseJson(res,)) ?? ({})) as { message?: string };
    return { ok: false, message: body.message, };
  } catch (error) {
    log.error("Inventory mutation failed", error instanceof Error ? error : undefined, { url, },);
    const message = error instanceof Error ? error.message : undefined;
    return { ok: false, message, };
  }
}

/** Build a state with defaults; no auto-load so tests skip the side effect. */
export const stateFromActor = (actorId: string | null = null,): InventoryState => ({
  _invActorId: actorId,
  items: [],
  loading: false,
  loadError: "",
  accessDenied: false,
  view: "grid",
  sort: "name",
  typeFilter: "",
  rarityFilter: "",
  equippedOnly: false,
  usableOnly: false,
  selectedId: null,
  selectedIds: [],
  _itemSelectionAnchorId: null,
  bulkDeleting: false,
  confirmBulkDelete: false,
  busy: false,
  message: "",
  error: "",
  equipped: [],
  equippedLoading: false,
  equippedError: "",

  setActorId(actorId: string,) {
    if (this._invActorId === actorId) { return; }
    this._invActorId = actorId;
    this.items = [];
    this.selectedId = null;
    this.selectedIds = [];
    this._itemSelectionAnchorId = null;
    this.confirmBulkDelete = false;
    this.loadError = "";
    this.accessDenied = false;
    this.message = "";
    this.error = "";
    this.equipped = [];
    this.equippedError = "";
  },

  visibleItems() {
    return sortItems(filterItems(this.items, this.activeFilter(),), this.sort,);
  },

  activeFilter() {
    const filter: InventoryFilter = {};
    if (this.typeFilter.trim()) { filter.type = this.typeFilter.trim(); }
    if (this.rarityFilter.trim()) { filter.rarity = this.rarityFilter.trim(); }
    if (this.equippedOnly) { filter.equippedOnly = true; }
    if (this.usableOnly) { filter.usableOnly = true; }
    return filter;
  },

  selectedItem() {
    return this.items.find((item,) => item.id === this.selectedId) ?? null;
  },

  select(itemId: string,) {
    if (this.items.some((item,) => item.id === itemId)) { this.selectedId = itemId; }
  },

  moveSelection(delta: number, panel?: ParentNode,) {
    const rows = this.visibleItems();
    if (rows.length === 0) {
      // Nothing visible: drop the stale selection so the details panel does
      // not keep showing a filtered-out or deleted item.
      this.selectedId = null;
      return;
    }

    const current = rows.findIndex((row,) => row.id === this.selectedId);
    const index = current === -1
      ? (delta > 0 ? 0 : rows.length - 1)
      : Math.min(rows.length - 1, Math.max(0, current + delta,),);

    const next = rows[index];
    if (!next) { return; }
    this.select(next.id,);

    if (panel) {
      const row = panel.querySelector(`[data-item-id="${next.id}"]`,);
      row?.querySelector<HTMLElement>("button",)?.focus();
    }
  },

  async load() {
    const actorId = this._invActorId;
    if (!actorId) { return; }
    this.loading = true;
    this.loadError = "";
    try {
      const res = await apiFetch(`/api/v1/actors/${actorId}/items`,);
      if (this._invActorId !== actorId) { return; }
      if (!res.ok) {
        if (isActorDenied(res.status,)) { this.accessDenied = true; }
        this.loadError = t("status.inventoryLoadFailed",);
        return;
      }

      this.accessDenied = false;

      const parsed2 = await safeResponseJson(res,) as any;
      if (this._invActorId !== actorId) { return; }
      if (parsed2 === null) { throw new Error("Malformed JSON response",); }
      this.items = rowsFromBody(parsed2,);
      if (this.selectedId && !this.items.some((item,) => item.id === this.selectedId)) {
        this.selectedId = null;
      }

      if (this.selectedIds.length > 0) {
        const present = new Set(this.items.map((item,) => item.id),);
        const kept = this.selectedIds.filter((id,) => present.has(id,));
        if (kept.length !== this.selectedIds.length) { this.confirmBulkDelete = false; }
        this.selectedIds = kept;
      }
    } catch (error) {
      if (this._invActorId !== actorId) { return; }
      const status = (error as { status?: number }).status;
      if (typeof status === "number" && isActorDenied(status,)) {
        this.accessDenied = true;
        this.items = [];
        this.selectedId = null;
        this.selectedIds = [];
        this._itemSelectionAnchorId = null;
        this.confirmBulkDelete = false;
        return;
      }

      log.error("Failed to load inventory", error instanceof Error ? error : undefined, { actorId, },);
      this.loadError = typeof status === "number" && error instanceof Error && error.message
        ? error.message
        : t("status.inventoryLoadFailed",);
    } finally {
      if (this._invActorId === actorId) { this.loading = false; }
    }
  },

  async equip(itemId: string,) {
    await runItemOp(this, "status.inventoryEquipFailed", `/api/v1/actors/${this._invActorId}/items/${itemId}/equip`, {
      method: "POST",
    },);
  },

  async unequip(itemId: string,) {
    await runItemOp(
      this,
      "status.inventoryUnequipFailed",
      `/api/v1/actors/${this._invActorId}/items/${itemId}/unequip`,
      { method: "POST", },
    );
  },

  async drop(itemId: string,) {
    await runItemOp(this, "status.inventoryDropFailed", `/api/v1/actors/${this._invActorId}/items/${itemId}`, {
      method: "DELETE",
    },);
  },

  toggleItemSelection(itemId: string, shiftKey = false,) {
    this.confirmBulkDelete = false;
    const visibleIds = this.visibleItems().map((item,) => item.id);
    const result = reduceSelection(
      this.selectedIds,
      this._itemSelectionAnchorId,
      visibleIds,
      shiftKey,
      itemId,
    );

    this.selectedIds = result.ids;
    this._itemSelectionAnchorId = result.anchor;
  },

  selectAllVisibleItems() {
    this.confirmBulkDelete = false;
    this.selectedIds = selectAllVisible(this.visibleItems().map((item,) => item.id),);
  },

  clearItemSelection() {
    this.confirmBulkDelete = false;
    this.selectedIds = clearSelection();
    this._itemSelectionAnchorId = null;
  },

  async bulkDeleteItems() {
    const actorId = this._invActorId;
    const ids = [...this.selectedIds,];
    if (!actorId || ids.length === 0 || this.bulkDeleting) { return; }
    if (!this.confirmBulkDelete) {
      this.confirmBulkDelete = true;
      return;
    }

    this.confirmBulkDelete = false;
    this.bulkDeleting = true;
    this.error = "";
    this.message = "";
    try {
      const res = await apiFetch(`/api/v1/actors/${actorId}/items/batch/delete`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ ids, },),
      },);

      if (this._invActorId !== actorId) { return; }
      if (!res.ok) {
        if (isActorDenied(res.status,)) { this.accessDenied = true; }
        this.error = t("status.inventoryDropFailed",);
        return;
      }

      const result = await safeResponseJson(res,) as {
        ok?: boolean;
        succeeded?: string[];
        failed?: { id: string; reason?: string }[];
      } | null;

      if (this._invActorId !== actorId) { return; }
      if (result === null || !Array.isArray(result.failed,)) {
        throw new Error("Malformed JSON response",);
      }

      if (result.failed.length === 0) {
        this.clearItemSelection();
      } else {
        this.selectedIds = result.failed.map((failure,) => failure.id);
        this._itemSelectionAnchorId = null;
        this.confirmBulkDelete = false;
        this.error = t("toasts.failed",);
      }

      await this.load();
      await this.loadEquipped();
    } catch (error) {
      if (this._invActorId !== actorId) { return; }
      const status = (error as { status?: number }).status;
      if (typeof status === "number" && isActorDenied(status,)) {
        this.accessDenied = true;
      }

      log.error("Failed to bulk delete inventory items", error instanceof Error ? error : undefined, { actorId, },);
      this.error = typeof status === "number" && error instanceof Error && error.message
        ? error.message
        : t("toasts.networkError",);
    } finally {
      this.bulkDeleting = false;
      this.confirmBulkDelete = false;
    }
  },

  async transfer({ itemId, toActorId, quantity, }: { itemId: string; toActorId: string; quantity: number },) {
    if (!Number.isInteger(quantity,) || quantity < 1) {
      this.error = t("status.inventoryTransferFailed",);

      return;
    }

    await runItemOp(
      this,
      "status.inventoryTransferFailed",
      `/api/v1/actors/${this._invActorId}/items/${itemId}/transfer`,
      { method: "POST", headers: { "Content-Type": "application/json", }, body: jsonBody({ toActorId, quantity, },), },
    );
  },

  async loadEquipped() {
    const actorId = this._invActorId;
    if (!actorId) { return; }
    this.equippedLoading = true;
    this.equippedError = "";
    try {
      const res = await apiFetch(`/api/v1/actors/${actorId}/items/equipped`,);
      if (this._invActorId !== actorId) { return; }
      if (!res.ok) {
        if (isActorDenied(res.status,)) { this.accessDenied = true; }
        this.equippedError = t("status.inventoryEquippedFailed",);
        return;
      }

      this.accessDenied = false;

      const parsed = await safeResponseJson(res,) as any;
      if (this._invActorId !== actorId) { return; }
      if (parsed === null) { throw new Error("Malformed JSON response",); }
      this.equipped = normalizeEquipped(parsed,);
    } catch (error) {
      if (this._invActorId !== actorId) { return; }
      const status = (error as { status?: number }).status;
      if (typeof status === "number" && isActorDenied(status,)) {
        this.accessDenied = true;
        this.equipped = [];
        return;
      }

      log.error("Failed to load equipped items", error instanceof Error ? error : undefined, { actorId, },);
      this.equippedError = typeof status === "number" && error instanceof Error && error.message
        ? error.message
        : t("status.inventoryEquippedFailed",);
    } finally {
      if (this._invActorId === actorId) { this.equippedLoading = false; }
    }
  },

  toggleView() {
    this.view = this.view === "grid" ? "list" : "grid";
  },
});

/**
 * Run an equip/unequip/drop/transfer op: guard actor, mutate, reload on ok.
 * @param state Panel state (this).
 * @param failureKey i18n key for the error message.
 * @param url Operation endpoint.
 * @param init Fetch init for the mutation.
 * @returns {Promise<void>}
 */
async function runItemOp(state: InventoryState, failureKey: string, url: string, init: RequestInit,): Promise<void> {
  if (!state._invActorId) { return; }
  state.busy = true;
  state.error = "";
  state.message = "";
  const result = await mutate(url, init,);
  if (!result.ok) {
    state.error = result.message ?? t(failureKey,); // i18n-dynamic-key
    state.busy = false;
    return;
  }

  state.busy = false;
  await state.load();
  await state.loadEquipped();
}

/**
 * Build the Alpine scope for one actor's inventory panel.
 * @param actorId Owning actor id.
 * @returns Panel state; caller triggers `load()`.
 */
export function inventoryFactory(actorId: string,): InventoryState {
  return stateFromActor(actorId,);
}

/**
 * Opt-in chat panel scope: resolves the actor from the chat page, then reuses
 * the inventory state + routes. No auto-load; `toggle()` is the first fetch.
 */
export interface ChatInventoryState extends InventoryState {
  open: boolean;
  unavailable: boolean;
  actorId: string | null;
  /** Chat participants offered by the compact panel's actor selector. */
  participants: { actorId: string; displayName: string }[];
  /** Opt in/out; the first open resolves the actor and loads both lists. */
  toggle(): void;
  /** Resolve the actor from server-rendered chat state and load both lists. */
  resolve(): Promise<void>;
  /** Inspect a different participant; ownership stays server-gated. */
  selectActor(actorId: string,): Promise<void>;
}

/** Build the chat-side inventory scope. */
export function chatInventoryFactory(): ChatInventoryState {
  return {
    ...inventoryFactory("",),
    open: false,
    unavailable: false,
    actorId: null,
    participants: [],

    toggle() {
      this.open = !this.open;
      if (this.open && !this.actorId && !this.unavailable) { void this.resolve(); }
    },

    async resolve() {
      const chatRoot = document.querySelector<HTMLElement>("[x-data='chatState()']",);
      const scope = chatRoot && typeof Alpine !== "undefined"
        ? Alpine.$data(chatRoot,) as {
          currentCharacter?: { id?: string } | null;
          _participants?: { actor_id?: string; display_name?: string }[];
        }
        : null;

      // Both sources are server-rendered chat state, never a caller-supplied id.
      const actorId = scope?.currentCharacter?.id ?? scope?._participants?.[0]?.actor_id ?? null;
      const participants = (scope?._participants ?? []).flatMap((participant,) =>
        typeof participant.actor_id === "string" && participant.actor_id
          ? [{ actorId: participant.actor_id, displayName: participant.display_name ?? participant.actor_id, },]
          : []
      );

      // Keep the active character selectable even when it is not a member row.
      if (actorId && !participants.some((participant,) => participant.actorId === actorId)) {
        participants.unshift({ actorId, displayName: actorId, },);
      }

      this.participants = participants;
      this.actorId = actorId;
      if (!actorId) {
        this.unavailable = true;
        return;
      }

      await this.selectActor(actorId,);
    },

    async selectActor(actorId: string,) {
      this.actorId = actorId;
      this.setActorId(actorId,);
      await this.load();
      if (this.accessDenied) { return; }
      await this.loadEquipped();
    },
  };
}

export const inventory = stateFromActor();

(globalThis as Record<string, unknown>).inventoryFactory = inventoryFactory;
(globalThis as Record<string, unknown>).inventory = inventory;
(globalThis as Record<string, unknown>).chatInventoryFactory = chatInventoryFactory;
