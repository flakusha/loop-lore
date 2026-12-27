// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeResponseJson, } from "../../utils";
import { filterActorsByKind, } from "../actor-kind";
import type {
  AvailableActor,
  ChatParticipant,
  ChatParticipantsState,
  GroupTurnOrder,
} from "./chat-types/participants-state";
import { apiFetch, } from "./htmx";
import { t, } from "./i18n";
import { jsonBody, } from "./json";
import type { ChatState, } from "./types";

/** Memo entry for the participants-panel filtered getters, keyed on state identity. */
interface FilteredMemo {
  participants: ChatParticipant[];
  availableActors: AvailableActor[];
  query: string;
  kind: string;
  memberKind: string;
  availableRows: AvailableActor[] | null;
  participantRows: ChatParticipant[] | null;
}
const filteredMemo = new WeakMap<object, FilteredMemo>();

/**
 * Read or create this state object's memo entry.
 *
 * @param state Chat state owning the filtered getters.
 * @returns The entry for `state`.
 */
function memoFor(state: object,): FilteredMemo {
  let memo = filteredMemo.get(state,);
  if (!memo) {
    memo = {
      participants: [],
      availableActors: [],
      query: "",
      kind: "",
      memberKind: "",
      availableRows: null,
      participantRows: null,
    };

    filteredMemo.set(state, memo,);
  }

  return memo;
}

/**
 * Group-Chat Participant Panel (C1 — chat-type matrix UI remainder).
 *
 * Manages the participant sidebar for group chats: list, add, remove, and
 * adjust talkativity/initiative. Backed by the existing participants REST API.
 * `loadParticipants()` also refreshes `_chatParticipants` so @mention
 * autocomplete stays in sync.
 */
export const chatParticipants: Partial<ChatParticipantsState> & ThisType<ChatState> = {
  _participants: [] as ChatParticipant[],
  _availableActors: [] as AvailableActor[],
  _participantQuery: "",
  _participantKind: "all",
  _memberKind: "all",
  _participantsBusy: false,
  _selectedAddActorId: null as string | null,
  _selectedAddRole: "member",
  _turnOrder: null as GroupTurnOrder | null,

  get isGroupChat(): boolean {
    return this.currentChat?.type === "group";
  },

  /** @returns {AvailableActor[]} */
  get filteredAvailableActors(): AvailableActor[] {
    const memo = memoFor(this,);
    if (
      memo.availableRows && memo.availableActors === this._availableActors &&
      memo.participants === this._participants &&
      memo.query === this._participantQuery && memo.kind === this._participantKind
    ) {
      return memo.availableRows;
    }

    const memberIds = new Set<string>();
    for (const p of this._participants) { memberIds.add(p.actor_id,); }
    const q = (this._participantQuery || "").toLowerCase();
    const out: AvailableActor[] = [];
    for (const a of this._availableActors) {
      if (memberIds.has(a.id,)) { continue; }
      if (q && !(a.display_name || "").toLowerCase().includes(q,)) { continue; }
      out.push(a,);
    }

    const availableRows = filterActorsByKind(out, this._participantKind,);
    memo.participants = this._participants;
    memo.availableActors = this._availableActors;
    memo.query = this._participantQuery;
    memo.kind = this._participantKind;
    memo.availableRows = availableRows;

    return availableRows;
  },

  /** @returns {ChatParticipant[]} */
  get filteredParticipants(): ChatParticipant[] {
    const memo = memoFor(this,);
    if (
      memo.participantRows && memo.participants === this._participants &&
      memo.memberKind === this._memberKind
    ) {
      return memo.participantRows;
    }

    const participantRows = filterActorsByKind(this._participants, this._memberKind,);
    memo.participants = this._participants;
    memo.memberKind = this._memberKind;
    memo.participantRows = participantRows;

    return participantRows;
  },

  /**
   * @returns {Promise<void>}
   */
  async loadParticipants() {
    const chatId = this.activeChat;
    if (!chatId) { return; }
    try {
      const res = await apiFetch(`/api/v1/chats/${chatId}/participants`,);
      if (!res.ok) { return; }
      const participants = (await safeResponseJson(res,)) as ChatParticipant[];
      if (participants === null) { throw new Error("Malformed JSON response",); }
      // Stale-response guard: the user switched chats while this fetch was in flight.
      if (this.activeChat !== chatId) { return; }
      this._participants = participants;
      // Keep @mention autocomplete source in sync (subset shape).
      this._chatParticipants = Array.from(participants, (p: ChatParticipant,) => {
        return {
          actor_id: p.actor_id,
          name: p.display_name,
          display_name: p.display_name,
          actor_type: p.actor_type,
        };
      },);
    } catch {
      /* ignore */
    }
  },

  /**
   * @returns {Promise<void>}
   */
  async loadTurnOrder() {
    const chatId = this.activeChat;
    if (!chatId || !this.isGroupChat) { return; }
    try {
      const res = await apiFetch(`/api/v1/chats/${chatId}/turn-order`,);
      if (!res.ok) { return; }
      const body = (await safeResponseJson(res,)) as { turnOrder: GroupTurnOrder | null };
      if (body === null) { throw new Error("Malformed JSON response",); }
      // Stale-response guard: the user switched chats while this fetch was in flight.
      if (this.activeChat !== chatId) { return; }
      this._turnOrder = body.turnOrder;
    } catch {
      /* ignore */
    }
  },

  /**
   * @returns {Promise<void>}
   */
  async loadAvailableActors() {
    if (!this.activeChat || !this.isGroupChat) { return; }
    try {
      const res = await apiFetch("/api/v1/actors",);
      if (!res.ok) { return; }
      // GET /api/v1/actors answers with a { data: [...] } envelope.
      const body = (await safeResponseJson(res,)) as { data?: AvailableActor[] };
      if (body === null) { throw new Error("Malformed JSON response",); }
      this._availableActors = body.data ?? [];
    } catch {
      /* ignore */
    }
  },

  /**
   * @param {string} actorId
   * @param {unknown} role
   * @returns {Promise<void>}
   */
  async addParticipant(actorId: string, role = "member",) {
    if (!actorId || !this.activeChat) { return; }
    this._participantsBusy = true;
    try {
      const res = await apiFetch(`/api/v1/chats/${this.activeChat}/participants`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ actorId, role, },),
      },);

      if (res.ok) {
        this._selectedAddActorId = null;
        this._participantQuery = "";
        await this.loadParticipants();
        this.$dispatch?.("show-toast", { type: "success", message: t("participants.added",), },);
      } else {
        let errorMessage: string | undefined;
        try {
          const body = (await safeResponseJson(res,)) as { error?: string };
          if (body === null) { throw new Error("Malformed JSON response",); }
          errorMessage = body.error;
        } catch { /* non-JSON error body */ }

        this.$dispatch?.("show-toast", {
          type: "error",
          message: errorMessage || t("participants.failedAdd",),
        },);
      }
    } catch {
      this.$dispatch?.("show-toast", { type: "error", message: t("participants.failedAdd",), },);
    } finally {
      this._participantsBusy = false;
    }
  },

  /**
   * @param {string} actorId
   * @returns {Promise<void>}
   */
  async removeParticipant(actorId: string,) {
    if (!actorId || !this.activeChat) { return; }
    this._participantsBusy = true;
    try {
      const res = await apiFetch(`/api/v1/chats/${this.activeChat}/participants/${actorId}`, {
        method: "DELETE",
      },);

      if (res.ok || res.status === 204) {
        await this.loadParticipants();
        this.$dispatch?.("show-toast", { type: "success", message: t("participants.removed",), },);
      } else {
        this.$dispatch?.("show-toast", { type: "error", message: t("participants.failedRemove",), },);
      }
    } catch {
      this.$dispatch?.("show-toast", { type: "error", message: t("participants.failedRemove",), },);
    } finally {
      this._participantsBusy = false;
    }
  },

  /**
   * @param {string} actorId
   * @param {number} value
   * @returns {Promise<void>}
   */
  async updateParticipantTalkativity(actorId: string, value: number,) {
    if (!actorId || !this.activeChat) { return; }
    const clamped = Math.min(10, Math.max(1, Math.round(value,),),);
    const res = await apiFetch(`/api/v1/chats/${this.activeChat}/participants/${actorId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", },
      body: jsonBody({ talkativity: clamped, },),
    },);

    if (res.ok) {
      const p = this._participants.find((x,) => x.actor_id === actorId);
      if (p) { p.talkativity = clamped; }
    } else {
      this.$dispatch?.("show-toast", { type: "error", message: t("participants.failedUpdate",), },);
    }
  },

  /**
   * @param {string} actorId
   * @param {number} value
   * @returns {Promise<void>}
   */
  async updateParticipantInitiative(actorId: string, value: number,) {
    if (!actorId || !this.activeChat) { return; }
    const res = await apiFetch(`/api/v1/chats/${this.activeChat}/participants/${actorId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", },
      body: jsonBody({ initiative: value, },),
    },);

    if (res.ok) {
      const p = this._participants.find((x,) => x.actor_id === actorId);
      if (p) { p.initiative = value; }
    } else {
      this.$dispatch?.("show-toast", { type: "error", message: t("participants.failedUpdate",), },);
    }
  },

  /**
   * Actor ids currently driven by a human in this chat (T8 speaker
   * attribution). A participant row whose `impersonate_actor_id` is set
   * means its owner speaks *as* that actor, so the viewer marks the
   * actor's messages with the human-played badge.
   * @returns {Set<string>} impersonated actor ids (empty for direct chats)
   */
  impersonatedActorIds() {
    const ids = new Set<string>();
    for (const p of this._participants ?? []) {
      if (p.impersonate_actor_id) { ids.add(p.impersonate_actor_id,); }
    }

    return ids;
  },
};
