// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 520

/**
 * Operator action panels for the harness overlay: permission asks,
 * escalations, the turn queue and settings, with their keys and rendered
 * blocks. Pure client state — HTTP lives in ./api, formatting in ./display.
 */
import { escapeMarkup, } from "../markup";
import { MenuList, } from "../menu";
import {
  cancelQueueTurn,
  decideEscalation,
  decidePermission,
  type Escalation,
  type HarnessFetchResult,
  loadEscalations,
  loadPendingPermissions,
  loadQueue,
  loadSettings,
  type PendingPermission,
  type PermissionDecision,
  type QueuedTurn,
  saveSettings,
} from "./api";
import {
  formatEscalation,
  formatPendingPermission,
  formatQueueTurn,
  formatSettingsProfile,
  formatSettingsSummary,
} from "./display";
import type { HarnessSettingsView, } from "./types";

/** Key that approves the highlighted ask. */
export const APPROVE_KEY = "a";
/** Key that denies the highlighted ask. */
export const DENY_KEY = "d";
/** How many asks the block shows at once. */
const MAX_VISIBLE = 5;

/**
 * The parked asks plus the operator's approve/deny action keys.
 */
export class PendingPermissions {
  private items: PendingPermission[] = [];
  /** Last failure (load or decision), rendered as a message, never thrown. */
  private error: string | null = null;
  /** True while a decision is in flight — a second keypress must not re-post it. */
  private deciding = false;
  private readonly menu: MenuList;

  constructor() {
    this.menu = new MenuList({
      rows: () => this.rows(),
      onSelect: () => {
        /* the overlay decides on explicit keys, not on Enter */
      },
      vi: true,
    },);

    this.menu.setHeight(MAX_VISIBLE,);
  }

  /** @returns the parked asks, oldest first */
  getItems(): PendingPermission[] {
    return this.items;
  }

  /** @returns the ask the approve/deny keys act on */
  highlighted(): PendingPermission | undefined {
    return this.items[this.menu.getCursor()];
  }

  /** @returns true when at least one ask is parked */
  hasItems(): boolean {
    return this.items.length > 0;
  }

  /**
   * Load the queue.
   * @param sessionToken - admin session token
   * @throws never — a failure lands on the rendered message
   */
  async load(sessionToken: string | undefined,): Promise<void> {
    const result = await loadPendingPermissions(sessionToken,);
    if (!result.ok) {
      this.items = [];
      this.error = result.error;
      this.menu.resetCursor();
      return;
    }

    this.error = null;
    // The payload is not schema-validated on the TUI side (the web surface
    // validates it); a malformed body must not leave the queue undefined.
    this.items = Array.isArray(result.data.items,) ? result.data.items : [];
    this.menu.resetCursor();
  }

  /**
   * Decide the highlighted ask, then reload the queue.
   * @param decision - `approve` or `deny`
   * @param sessionToken - admin session token
   * @throws never — a failure lands on the rendered message
   */
  async decide(decision: PermissionDecision, sessionToken: string | undefined,): Promise<void> {
    const target = this.highlighted();
    if (!target) { return; }

    // One decision at a time. The queue drops the ask once it is decided, so
    // a second keypress while the first is in flight would race it into a
    // 404 — the same guard the web panel keeps on its buttons.
    if (this.deciding) { return; }

    this.deciding = true;
    try {
      const result = await decidePermission(target.id, decision, sessionToken,);
      if (!result.ok) {
        this.error = result.error;
        return;
      }

      await this.load(sessionToken,);
    } finally {
      this.deciding = false;
    }
  }

  /** Route the navigation keys to the pending cursor. */
  handleInput(data: string,): void {
    this.menu.handleInput(data,);
  }

  /**
   * The load error, when the queue could not be read at all.
   * @returns the message, or null when the queue loaded fine
   */
  loadError(): string | null {
    return this.items.length === 0 ? this.error : null;
  }

  /**
   * Render the pending block: header, the asks and the key hint.
   * @param width - inner width of the overlay frame
   * @param focused - true when the Up/Down cursor is on this list
   * @returns the block rows, empty when nothing is parked
   */
  render(width: number, focused: boolean,): readonly string[] {
    if (this.items.length === 0) { return []; }

    const marker = focused ? " ←" : "";
    const lines: string[] = [
      `{bold}Pending requests${marker}{/bold}`,
      ...this.menu.render(width,),
    ];

    if (this.error !== null) {
      lines.push(`{red-fg}Last action failed: ${escapeMarkup(this.error,)}{/red-fg}`,);
    }

    lines.push(
      `{gray-fg}[${APPROVE_KEY}] approve  [${DENY_KEY}] deny  [Tab] switch list{/gray-fg}`,
    );

    return lines;
  }

  private rows(): string[] {
    return this.items.map((item,) => formatPendingPermission(item,));
  }
}

/** Key that cancels the highlighted queued turn. */
export const CANCEL_KEY = "x";
/** Key that flips the harness master switch. */
export const SETTINGS_KEY = "s";
/** Key that toggles the highlighted profile's ToS acknowledgement. */
export const ACK_KEY = "t";
/** Key that shows the highlighted run's sandbox file listing. */
export const FILES_KEY = "f";

/**
 * Pending repo-access escalations: the approve/deny keys and their block.
 * Approving grants one later root change; nothing is auto-approved here.
 */
export class Escalations {
  private items: Escalation[] = [];
  private error: string | null = null;
  private busy = false;
  private readonly menu: MenuList;

  constructor() {
    this.menu = new MenuList({
      rows: () => this.rows(),
      onSelect: () => {
        /* decisions use explicit keys, not Enter */
      },
      vi: true,
    },);

    this.menu.setHeight(3,);
  }

  /** @returns the parked requests, oldest first */
  getItems(): Escalation[] {
    return this.items;
  }

  /** @returns the request the decision keys act on */
  highlighted(): Escalation | undefined {
    return this.items[this.menu.getCursor()];
  }

  /** @returns true when at least one request is parked */
  hasItems(): boolean {
    return this.items.length > 0;
  }

  /** Route the navigation keys to this list. */
  handleInput(data: string,): void {
    this.menu.handleInput(data,);
  }

  /** @returns a load/action error when the block is empty, else null */
  loadError(): string | null {
    return this.items.length === 0 ? this.error : null;
  }

  /**
   * Load the pending escalations.
   * @param sessionToken - admin session token
   * @throws never — a failure lands on the rendered message
   */
  async load(sessionToken: string | undefined,): Promise<void> {
    const result = await loadEscalations(sessionToken,);
    if (!result.ok) {
      this.items = [];
      this.error = result.error;
      this.menu.resetCursor();
      return;
    }

    this.error = null;
    this.items = Array.isArray(result.data.items,) ? result.data.items : [];
    this.menu.resetCursor();
  }

  /**
   * Approve or deny the highlighted request, then reload the list.
   * @param decision - `approve` or `deny`
   * @param sessionToken - admin session token
   * @throws never — a failure lands on the rendered message
   */
  async decide(decision: PermissionDecision, sessionToken: string | undefined,): Promise<void> {
    const target = this.highlighted();
    if (!target || this.busy) { return; }

    this.busy = true;
    try {
      const result = await decideEscalation(target.id, decision, sessionToken,);
      if (!result.ok) {
        this.error = result.error;
        return;
      }

      await this.load(sessionToken,);
    } finally {
      this.busy = false;
    }
  }

  /**
   * Render the escalation block.
   * @param width - inner width of the overlay frame
   * @param focused - true when Up/Down drive this list
   * @returns the block rows
   */
  render(width: number, focused: boolean,): readonly string[] {
    const lines: string[] = [`{bold}Escalations${focused ? " ←" : ""}{/bold}`,];
    if (this.hasItems()) {
      lines.push(...this.menu.render(width,),);
    } else {
      lines.push("{gray-fg}No escalations pending{/gray-fg}",);
    }

    if (this.error !== null) {
      lines.push(`{red-fg}Last action failed: ${escapeMarkup(this.error,)}{/red-fg}`,);
    }

    lines.push(`{gray-fg}[${APPROVE_KEY}] approve  [${DENY_KEY}] deny  [Tab] switch list{/gray-fg}`,);
    return lines;
  }

  private rows(): string[] {
    return this.items.map((item,) => formatEscalation(item,));
  }
}

/**
 * Harness turn queue: list turns and cancel one that has not started.
 * The route remains the authority on the queued-only rule (a turn that
 * started between load and keypress answers 409, surfaced on this block).
 */
export class TurnQueue {
  private items: QueuedTurn[] = [];
  private error: string | null = null;
  private busy = false;
  private readonly menu: MenuList;

  constructor() {
    this.menu = new MenuList({
      rows: () => this.rows(),
      onSelect: () => {
        /* cancellation uses an explicit key, not Enter */
      },
      vi: true,
    },);

    this.menu.setHeight(3,);
  }

  /** @returns the listed turns, newest first */
  getItems(): QueuedTurn[] {
    return this.items;
  }

  /** @returns the turn the cancel key acts on */
  highlighted(): QueuedTurn | undefined {
    return this.items[this.menu.getCursor()];
  }

  /** @returns true when at least one turn is listed */
  hasItems(): boolean {
    return this.items.length > 0;
  }

  /** Route the navigation keys to this list. */
  handleInput(data: string,): void {
    this.menu.handleInput(data,);
  }

  /** @returns a load/action error when the block is empty, else null */
  loadError(): string | null {
    return this.items.length === 0 ? this.error : null;
  }

  /**
   * Load the turn list.
   * @param sessionToken - admin session token
   * @throws never — a failure lands on the rendered message
   */
  async load(sessionToken: string | undefined,): Promise<void> {
    const result = await loadQueue(10, sessionToken,);
    if (!result.ok) {
      this.items = [];
      this.error = result.error;
      this.menu.resetCursor();
      return;
    }

    this.error = null;
    this.items = Array.isArray(result.data.items,) ? result.data.items : [];
    this.menu.resetCursor();
  }

  /**
   * Cancel the highlighted turn, then reload the list.
   * @param sessionToken - admin session token
   * @throws never — a refusal lands on the rendered message
   */
  async cancel(sessionToken: string | undefined,): Promise<void> {
    const target = this.highlighted();
    if (!target || this.busy) { return; }

    if (target.status !== "queued") {
      this.error = "only queued turns can be cancelled";
      return;
    }

    this.busy = true;
    try {
      const result = await cancelQueueTurn(target.id, sessionToken,);
      if (!result.ok) {
        this.error = result.error;
        return;
      }

      await this.load(sessionToken,);
    } finally {
      this.busy = false;
    }
  }

  /**
   * Render the queue block.
   * @param width - inner width of the overlay frame
   * @param focused - true when Up/Down drive this list
   * @returns the block rows
   */
  render(width: number, focused: boolean,): readonly string[] {
    const lines: string[] = [`{bold}Turn queue${focused ? " ←" : ""}{/bold}`,];
    if (this.hasItems()) {
      lines.push(...this.menu.render(width,),);
    } else {
      lines.push("{gray-fg}No queued turns{/gray-fg}",);
    }

    if (this.error !== null) {
      lines.push(`{red-fg}Last action failed: ${escapeMarkup(this.error,)}{/red-fg}`,);
    }

    lines.push(`{gray-fg}[${CANCEL_KEY}] cancel queued turn  [Tab] switch list{/gray-fg}`,);
    return lines;
  }

  private rows(): string[] {
    return this.items.map((item,) => formatQueueTurn(item,));
  }
}

/**
 * Harness master switch and per-profile ToS acknowledgements. Sending the
 * whole ack map matters: the PUT REPLACES the stored map, so a partial patch
 * would silently clear the other profiles' acknowledgements.
 */
export class HarnessSettingsPanel {
  private settings: HarnessSettingsView | null = null;
  private error: string | null = null;
  private busy = false;
  private readonly menu: MenuList;

  constructor() {
    this.menu = new MenuList({
      rows: () => this.rows(),
      onSelect: () => {
        /* toggles use explicit keys, not Enter */
      },
      vi: true,
    },);

    this.menu.setHeight(3,);
  }

  /** @returns the loaded settings, or null when unavailable */
  getSettings(): HarnessSettingsView | null {
    return this.settings;
  }

  /** @returns the profile the acknowledgement key acts on */
  highlighted(): HarnessSettingsView["profiles"][number] | undefined {
    return this.settings?.profiles[this.menu.getCursor()];
  }

  /** Route the navigation keys to the profile list. */
  handleInput(data: string,): void {
    this.menu.handleInput(data,);
  }

  /**
   * Load the settings view.
   * @param sessionToken - admin session token
   * @throws never — a failure lands on the rendered message
   */
  async load(sessionToken: string | undefined,): Promise<void> {
    this.apply(await loadSettings(sessionToken,), true,);
  }

  /**
   * Flip the master switch. Enabling is refused while any provider ToS is
   * pending: the operator must acknowledge it first, per profile, with `t`.
   * @param sessionToken - admin session token
   * @throws never — a failure lands on the rendered message
   */
  async toggleEnabled(sessionToken: string | undefined,): Promise<void> {
    const settings = this.settings;
    if (!settings || this.busy) { return; }

    if (!settings.enabled && settings.profiles.some((p,) => !p.tosGrayzoneAcknowledged)) {
      this.error = "acknowledge pending provider ToS first (Tab to Settings, then t)";
      return;
    }

    this.busy = true;
    try {
      this.apply(await saveSettings({ enabled: !settings.enabled, }, sessionToken,),);
    } finally {
      this.busy = false;
    }
  }

  /**
   * Toggle the highlighted profile's ToS acknowledgement, keeping the other
   * profiles' values in the patch.
   * @param sessionToken - admin session token
   * @throws never — a failure lands on the rendered message
   */
  async toggleAck(sessionToken: string | undefined,): Promise<void> {
    const settings = this.settings;
    const profile = this.highlighted();
    if (!settings || !profile || this.busy) { return; }

    const acknowledgements: Record<string, boolean> = {};
    for (const p of settings.profiles) { acknowledgements[p.name] = p.tosGrayzoneAcknowledged; }
    acknowledgements[profile.name] = !profile.tosGrayzoneAcknowledged;

    this.busy = true;
    try {
      this.apply(await saveSettings({ acknowledgements, }, sessionToken,),);
    } finally {
      this.busy = false;
    }
  }

  /**
   * Render the settings block.
   * @param width - inner width of the overlay frame
   * @param focused - true when Up/Down drive the profile list
   * @returns the block rows
   */
  render(width: number, focused: boolean,): readonly string[] {
    const lines: string[] = [];
    if (this.settings === null) {
      lines.push("{bold}Harness settings{/bold}", "{gray-fg}Settings unavailable{/gray-fg}",);
    } else {
      lines.push(formatSettingsSummary(this.settings,),);
      if (focused) { lines.push(...this.menu.render(width,),); }
    }

    if (this.error !== null) {
      lines.push(`{red-fg}${escapeMarkup(this.error,)}{/red-fg}`,);
    }

    lines.push(`{gray-fg}[${SETTINGS_KEY}] toggle enabled  [${ACK_KEY}] toggle ToS ack  [Tab] switch list{/gray-fg}`,);
    return lines;
  }

  private rows(): string[] {
    return (this.settings?.profiles ?? []).map((p,) => formatSettingsProfile(p,));
  }

  /** Record one settings result; never throw. */
  private apply(result: HarnessFetchResult<HarnessSettingsView>, resetCursor = false,): void {
    if (!result.ok) {
      this.error = result.error;
      if (resetCursor) { this.menu.resetCursor(); }
      return;
    }

    this.settings = result.data;
    this.error = null;
    if (resetCursor) { this.menu.resetCursor(); }
  }
}
