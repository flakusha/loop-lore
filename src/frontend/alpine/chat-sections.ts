// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── Chat sections (multi-location sectioning) — manage panel ────
//
// Additive chat sectioning: sections divide a chat's message stream into
// ordered groups (optionally bound to a location). The panel lists sections,
// lets the user create/delete/reorder them, picks the "active" section, and
// assigns/clears that section on individual messages.
import { safeResponseJson, } from "../../utils";
import { formatDisplayDate, } from "./chat-utils/time";
import { apiFetch, } from "./htmx";
import { jsonBody, } from "./json";
import { log as rootLog, } from "./logger";
import type { ChatState, } from "./types";

const log = rootLog.child({ module: "chat-sections", },);

/** */
export interface ChatSectionRow {
  id: string;
  label: string;
  description: string | null;
  location_id: string | null;
  sort_index: number;
}

export const chatSections: Partial<ChatState> & ThisType<ChatState> = {
  _sections: [] as ChatSectionRow[],
  _sectionsLoading: false,
  _sectionsOpen: false,
  _activeSectionId: null as string | null,
  _newSectionLabel: "",
  _newSectionDesc: "",

  /**
   * @returns {void}
   */
  toggleSectionsPanel() {
    this._sectionsOpen = !this._sectionsOpen;
    if (this._sectionsOpen && this.activeChat) {
      this.loadSections();
    }
  },

  /**
   * @returns {Promise<void>}
   */
  async loadSections() {
    const chatId = this.activeChat;
    if (!chatId) { return; }
    this._sectionsLoading = true;
    try {
      const res = await apiFetch(`/api/v1/chats/${chatId}/sections`,);
      if (!res.ok) { return; }
      const body = await safeResponseJson(res,) as any;
      if (body === null) { throw new Error("Malformed JSON response",); }
      // Stale-response guard: the user switched chats while this fetch was in flight.
      if (this.activeChat !== chatId) { return; }
      this._sections = (body.data as ChatSectionRow[]) || [];
      // Keep active section valid.
      if (!this._activeSectionId || this._sections.every((s,) => s.id !== this._activeSectionId)) {
        this._activeSectionId = this._sections[0]?.id ?? null;
      }
    } catch (error) {
      if (this.activeChat !== chatId) { return; }
      log.warn("loadSections failed", { error: String(error,), },);
    } finally {
      if (this.activeChat === chatId) { this._sectionsLoading = false; }
    }
  },

  /**
   * @returns {Promise<void>}
   */
  async createSection() {
    if (!this.activeChat || !this._newSectionLabel.trim()) { return; }
    try {
      const res = await apiFetch(`/api/v1/chats/${this.activeChat}/sections`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ label: this._newSectionLabel.trim(), description: this._newSectionDesc || null, },),
      },);

      if (res.ok) {
        this._newSectionLabel = "";
        this._newSectionDesc = "";
        await this.loadSections();
      }
    } catch (error) {
      log.warn("createSection failed", { error: String(error,), },);
    }
  },

  /**
   * @param {string} sectionId
   * @returns {Promise<void>}
   */
  async deleteSection(sectionId: string,) {
    if (!this.activeChat) { return; }
    try {
      const res = await apiFetch(`/api/v1/chats/${this.activeChat}/sections/${sectionId}`, { method: "DELETE", },);
      if (res.ok) {
        if (this._activeSectionId === sectionId) { this._activeSectionId = null; }
        await this.loadSections();
      }
    } catch (error) {
      log.warn("deleteSection failed", { error: String(error,), },);
    }
  },

  /**
   * @param {string} sectionId
   * @param {-1 | 1} dir
   * @returns {Promise<void>}
   */
  async moveSection(sectionId: string, dir: -1 | 1,) {
    if (!this.activeChat) { return; }
    const idx = this._sections.findIndex((s,) => s.id === sectionId);
    const target = idx + dir;
    if (idx === -1 || target < 0 || target >= this._sections.length) { return; }
    const reordered = Array.from(this._sections, (s,) => ({ ...s, }),);
    const tmp = reordered[idx]!;
    reordered[idx] = reordered[target]!;
    reordered[target] = tmp;
    try {
      const res = await apiFetch(`/api/v1/chats/${this.activeChat}/sections/reorder`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ sectionIds: Array.from(reordered, (s,) => s.id,), },),
      },);

      if (res.ok) { await this.loadSections(); }
    } catch (error) {
      log.warn("moveSection failed", { error: String(error,), },);
    }
  },

  /**
   * @param {string | null} sectionId
   * @returns {string}
   */
  sectionLabel(sectionId: string | null,): string {
    if (!sectionId) { return "Unassigned"; }
    return this._sections.find((s,) => s.id === sectionId)?.label ?? "Unknown";
  },

  /**
   * Return the section row to display as a divider before the message at
   * `index`, or null when no divider is needed. A divider renders when the
   * message's section differs from the previous message's section (or the
   * message is the first in the stream with an assigned section).
   * @param index Index within the rendered (grouped) message list.
   * @param sectionId Section of the message at that index.
   */
  sectionDividerFor(index: number, sectionId: string | null,): ChatSectionRow | null {
    if (!sectionId) { return null; }
    const section = this._sections.find((s,) => s.id === sectionId);
    if (!section) { return null; }
    if (index === 0) { return section; }
    const prev = this.groupedMessages[index - 1];
    if (!prev?.section_id || prev.section_id !== sectionId) { return section; }
    return null;
  },

  /**
   * Scroll the message list to the first message of a section.
   * @param sectionId
   */
  jumpToSection(sectionId: string,) {
    const target = this.groupedMessages.find((m,) => m.section_id === sectionId);
    if (!target) { return; }
    const el = this.$el?.querySelector?.(`[data-message-id="${CSS.escape(target.id,)}"]`,);
    if (el) { el.scrollIntoView({ behavior: "smooth", block: "start", },); }
  },

  /**
   * Divider meta: message count and start time for a section, shown next to
   * the location label ("📍 The Dark Forest — 12 msgs · 14:32"). Both derive
   * from the loaded message stream; count is the same figure the story map
   * shows, time is the first message's `created_at`.
   * @param sectionId Section to summarize.
   * @returns `{ count, startTime }` (startTime `null` when the section is empty).
   */
  sectionDividerMeta(sectionId: string,): { count: number; startTime: string | null } {
    let count = 0;
    let startTime: string | null = null;
    for (const msg of this.groupedMessages) {
      if (msg.section_id !== sectionId) { continue; }
      count += 1;
      if (startTime === null) { startTime = msg.created_at ?? null; }
    }

    return { count, startTime, };
  },

  /**
   * Format an ISO timestamp for divider display (HH:MM).
   * @param iso
   */
  formatSectionTime(iso: string | null,): string {
    if (!iso) { return ""; }
    return formatDisplayDate(iso, "time",);
  },

  /**
   * @param {string} messageId
   * @param {string | null} sectionId
   * @returns {Promise<void>}
   */
  async assignMessageToSection(messageId: string, sectionId: string | null,) {
    if (!this.activeChat) { return; }
    try {
      await apiFetch(`/api/v1/chats/${this.activeChat}/messages/${messageId}/section`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ sectionId, },),
      },);
    } catch (error) {
      log.warn("assignMessageToSection failed", { error: String(error,), },);
    }
  },
};
