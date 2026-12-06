// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 450
/**
 * TUI App Shell (pi-tui)
 *
 * One pi-tui engine whose root child is an `AppShell` component: chat column
 * (optionally split 70/30 with the asset sidebar) above a one-row status bar.
 * The full-screen overlays (chat picker, harness, models) are the same
 * components shown through `TUI.showOverlay(..., { fullscreen: true })`.
 *
 * Global shortcuts: Esc/q/Ctrl+C quit (Esc closes overlays first), Tab focus
 * switch, F1/F2/F3/F5/F6/F7/F8 — see `app-keys.ts`.
 */

import { readSessionToken, } from "../auth/session-token";
import { loadConfig, } from "../config/load";
import { TUI_DEFAULTS, } from "../config/sections/tui";
import { setEffectiveServerBind, } from "../config/state-dir";
import { createLogger, getLogger, setGlobalLogger, } from "../logger";
import { AdminStatusOverlay, } from "./admin-status-overlay";
import { tagsToAnsi, } from "./ansi";
import { bindGlobalKeys, } from "./app-keys";
import { AssetView, } from "./asset-view";
import { API_BASE, ChatWidget, } from "./chat";
import { ChatPicker, } from "./chat-picker";
import { createHarnessView, type HarnessView, } from "./harness";
import { ensureTuiLogFile, tuiLogPath, } from "./log-path";
import { LoginOverlay, } from "./login-overlay";
import { escapeMarkup, } from "./markup";
import { formatProviderHealth, HEALTH_UNAVAILABLE, } from "./models-display";
import { ModelsOverlay, } from "./models-overlay";
import {
  type Component,
  type OverlayHandle,
  padding,
  ProcessTerminal,
  truncateToWidth,
  TUI,
  visibleWidth,
} from "./pi";
import { SettingsOverlay, } from "./settings-overlay";
import { UserKeysOverlay, } from "./user-keys-overlay";

import "../config/feature-flag";

import { tuiT, } from "./i18n";

import { getApiBase, } from "../utils/api-base";
import { setApiBase, } from "./chat/api";
import {
  LOCAL_SERVER_STARTING,
  requestLocalServerStop,
  type StartLocalServer,
  startLocalServer,
  whenServerReady,
} from "./local-server";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 450
import { loadPublicProviders, setServerReadyGate, } from "./models-api";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 450
/**
 * TUI App Shell (pi-tui)
 *
 * One pi-tui engine whose root child is an `AppShell` component: chat column
 * (optionally split 70/30 with the asset sidebar) above a one-row status bar.
 * The full-screen overlays (chat picker, harness, models) are the same
 * components shown through `TUI.showOverlay(..., { fullscreen: true })`.
 *
 * Global shortcuts: Esc/q/Ctrl+C quit (Esc closes overlays first), Tab focus
 * switch, F1/F2/F3/F5/F6/F7/F8 — see `app-keys.ts`.
 */
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 450

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 480

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 450
/**
 * TUI App Shell (pi-tui)
 *
 * One pi-tui engine whose root child is an `AppShell` component: chat column
 * (optionally split 70/30 with the asset sidebar) above a one-row status bar.
 * The full-screen overlays (chat picker, harness, models) are the same
 * components shown through `TUI.showOverlay(..., { fullscreen: true })`.
 *
 * Global shortcuts: Esc/q/Ctrl+C quit (Esc closes overlays first), Tab focus
 * switch, F1/F2/F3/F5/F6/F7/F8 — see `app-keys.ts`.
 */
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 450
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 450
/**
 * TUI App Shell (pi-tui)
 *
 * One pi-tui engine whose root child is an `AppShell` component: chat column
 * (optionally split 70/30 with the asset sidebar) above a one-row status bar.
 * The full-screen overlays (chat picker, harness, models) are the same
 * components shown through `TUI.showOverlay(..., { fullscreen: true })`.
 *
 * Global shortcuts: Esc/q/Ctrl+C quit (Esc closes overlays first), Tab focus
 * switch, F1/F2/F3/F5/F6/F7/F8 — see `app-keys.ts`.
 */
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 450
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 480
/**
 * TUI App Shell (pi-tui)
 *
 * One pi-tui engine whose root child is an `AppShell` component: chat column
 * (optionally split 70/30 with the asset sidebar) above a one-row status bar.
 * The full-screen overlays (chat picker, harness, models) are the same
 * components shown through `TUI.showOverlay(..., { fullscreen: true })`.
 *
 * Global shortcuts: Esc/q/Ctrl+C quit (Esc closes overlays first), Tab focus
 * switch, F1/F2/F3/F5/F6/F7/F8 — see `app-keys.ts`.
 */
export { tuiLogPath, } from "./log-path";
/** Status line painted when `[tui].enabled` is false; the shell exits right after. */
export const TUI_DISABLED_STATUS = "TUI disabled by config — set [tui].enabled = true to start";

/** First-paint status lines; each fits an 80-column terminal. */
export const NOT_SIGNED_IN_STATUS = tuiT("tui.notSignedIn",);
export const SERVER_UNREACHABLE_STATUS = tuiT("tui.serverUnreachable",);
export const NO_PROVIDERS_STATUS = tuiT("tui.noProviders",);
export const SERVER_STARTING_STATUS = `${LOCAL_SERVER_STARTING} — F5: retry`;
/** Provider health known at first paint, before any fetch resolves. */
export type FirstRunHealth = "pending" | "starting" | "unreachable" | "no-providers" | "ready";
const READY_STATUS = tuiT("tui.ready",);

/**
 * Choose one status line: startup wins, then a missing token, then the first
 * health verdict that says what the operator can fix.
 * @param signedIn - whether a stored or configured token exists at boot
 * @param health - provider reachability as known so far
 * @returns the status line
 */
export function firstRunStatus(signedIn: boolean, health: FirstRunHealth,): string {
  if (health === "starting") { return SERVER_STARTING_STATUS; }
  if (!signedIn) { return NOT_SIGNED_IN_STATUS; }
  if (health === "unreachable") { return SERVER_UNREACHABLE_STATUS; }
  if (health === "no-providers") { return NO_PROVIDERS_STATUS; }
  return READY_STATUS;
}

/** Share of the body width the chat column keeps while the sidebar is open. */
const CHAT_WIDTH_SHARE = 0.7;

/** Construction inputs for {@link AppShell}. */
interface AppShellOptions {
  chat: ChatWidget;
  assets: AssetView;
  terminalRows: () => number;
}

/** Exported for layout tests; the shell treats it as an internal detail. */
export class AppShell implements Component {
  readonly #chat: ChatWidget;
  readonly #assets: AssetView;
  readonly #terminalRows: () => number;
  #statusRow = "";

  /** @param options - chat widget, sidebar and terminal row source */
  constructor({ chat, assets, terminalRows, }: AppShellOptions,) {
    this.#chat = chat;
    this.#assets = assets;
    this.#terminalRows = terminalRows;
  }

  /** Remember the status row so a repaint or resize keeps it on screen. */
  setStatus(row: string,): void {
    this.#statusRow = row;
  }

  /** @param width */
  render(width: number,): readonly string[] {
    const total = Math.max(6, this.#terminalRows(),);
    const bodyHeight = total - 1;

    // Below 25 columns (chat min 20 + divider 1 + sidebar min 4) the split
    // cannot fit; give the chat the full width for this frame and skip the
    // sidebar entirely instead of letting the engine clip it at flush.
    const sidebarVisible = this.#assets.isVisible() && width >= 25;
    const chatWidth = sidebarVisible ? Math.max(20, Math.trunc(width * CHAT_WIDTH_SHARE,),) : width;
    const sidebarWidth = sidebarVisible ? Math.max(4, width - chatWidth - 1,) : 0;

    this.#chat.setBodyHeight(bodyHeight,);
    const left = this.#chat.render(chatWidth,);
    const right = sidebarVisible ? this.#assets.render(sidebarWidth,) : [];

    const rows: string[] = [];
    for (let i = 0; i < bodyHeight; i++) {
      const leftRow = left[i] ?? "";
      const leftPad = Math.max(0, chatWidth - visibleWidth(leftRow,),);
      let row = `${leftRow}${padding(leftPad,)}`;
      if (sidebarVisible) {
        const rightRow = right[i] ?? "";
        const rightPad = Math.max(0, sidebarWidth - visibleWidth(rightRow,),);
        const divider = i === 0 ? "\x1b[33m│\x1b[39m" : "│";
        row += divider + `${rightRow}${padding(rightPad,)}`;
      }

      rows.push(row,);
    }

    // Status bar: blue background across the full width, like the old
    // blessed.text status row.
    const statusText = truncateToWidth(this.#statusRow, Math.max(0, width,),);
    const statusPad = Math.max(0, width - visibleWidth(statusText,),);
    rows.push(`\x1b[37m\x1b[44m${statusText}${padding(statusPad,)}\x1b[0m`,);
    return rows;
  }
}

/** Construction inputs for {@link TUIApp}. */
export interface TUIAppOptions {
  /** Test seam; production uses the bounded shared autostart. */
  startLocalServer?: StartLocalServer;
}
/** */
export class TUIApp {
  tui: TUI;
  // Definite-assignment: the [tui].enabled gate returns from the constructor
  // before any widget exists. The shell is unusable in that case by design -
  // the process is on its way out and no caller holds the instance.
  chat!: ChatWidget;
  assets!: AssetView;
  harness!: HarnessView;
  chatPicker!: ChatPicker;
  models!: ModelsOverlay;
  settings!: SettingsOverlay;
  admin!: AdminStatusOverlay;
  login!: LoginOverlay;
  userKeys!: UserKeysOverlay;
  private shell!: AppShell;
  /** Last message written by `updateStatus`, replayed so a health refresh
   * repaints the health segment without erasing the chat id or key hints. */
  private statusMessage = "";
  /** Rendered health segment; empty until the first fetch resolves. */
  private healthSegment = "";
  /** Whether a token was available at boot; first-run hints depend on it. */
  private readonly tokenPresent: boolean;
  /** The first-paint status line, replaceable only by its own health verdict. */
  private firstRunLine = "";
  /** Injected once so every overlay waits on the same bounded boot. */
  private readonly startLocalServer: StartLocalServer;

  /** */
  constructor(options: TUIAppOptions = {},) {
    this.startLocalServer = options.startLocalServer ?? startLocalServer;
    // Only the real boot owns the module-level models gate; tests inject per app.
    if (options.startLocalServer === undefined) { setServerReadyGate(whenServerReady,); }
    let sendTimeoutMs: number | undefined;
    // An unreadable config must not silence the shell: fall back to the
    // default so a broken config file still yields a working TUI.
    let tuiEnabled = TUI_DEFAULTS.enabled;
    try {
      const config = loadConfig();
      // Token and log paths are instance-dir based: pin the effective bind
      // first so the CLI and TUI look in the same directory.
      setEffectiveServerBind(config.server,);
      sendTimeoutMs = config.tui.sendTimeoutMs;
      tuiEnabled = config.tui.enabled;
    } catch (error) {
      getLogger().warn(`tui: failed to load config; using defaults: ${(error as Error).message}`,);
    }

    // The shared token store is authoritative; read it after the bind is
    // pinned so a stored token is found in the same instance dir as the CLI.
    const sessionToken = readSessionToken();
    this.tokenPresent = sessionToken !== undefined && sessionToken !== "";

    this.tui = new TUI(new ProcessTerminal(),);

    // [tui].enabled = false is the deployment kill switch (TASK-tui-enabled-
    // config-flag-never-read). Honour it before any widget exists: the engine
    // has not touched the terminal yet, so plain stdout is still ours.
    if (!tuiEnabled) {
      this.tui.stop();
      process.stdout.write(`${TUI_DISABLED_STATUS}\n`,);
      return process.exit(0,);
    }

    const requestRender = (): void => {
      this.tui.requestRender();
    };

    const focus = (target: Component,): void => {
      this.tui.setFocus(target,);
    };

    const viewportRows = (): number => this.tui.terminal.rows;
    const whenReady = (): Promise<unknown> => this.startLocalServer();

    this.chat = new ChatWidget({
      sessionToken,
      sendTimeoutMs,
      onFocusRequest: focus,
      onRequestRender: requestRender,
      // After /image or /upload the chat has new assets server-side — the
      // sidebar only loads on chat switch, so reload it here to keep the
      // acceptance flow (generate -> sidebar -> attach) actually reachable.
      onAssetsRefresh: () => {
        void this.assets.loadAssets();
      },
      linkAsset: (assetId,) => this.assets.attachAsset(assetId,),
      onChatChange: (chatId,) => {
        this.assets.setChatId(chatId,);
        this.updateStatus(`chat: ${chatId.slice(0, 8,)}... | F2: assets`,);
        void this.chat.loadMessages();
      },
    },);

    // ── Asset view (right sidebar, toggleable) ─────────────
    this.assets = new AssetView({ sessionToken, onRequestRender: requestRender, },);

    // ── Harness view (full-screen overlay, toggleable) ──────
    this.harness = createHarnessView({
      sessionToken,
      onRequestRender: requestRender,
      whenServerReady: whenReady,
      getViewportRows: viewportRows,
    },);

    // ── Chat picker (full-screen overlay, toggleable) ───────
    // Selection routes through `chat.setChatId`, the SAME path the web client
    // uses, so the chat's onChatChange callback stays the single place that
    // re-points the asset view and reloads messages. Binding the two views
    // here as well would be the second binding path and they would drift.
    this.chatPicker = new ChatPicker({
      sessionToken,
      onSelect: (chatId,) => {
        this.chatPicker.hide();
        this.chat.setChatId(chatId,);
        this.updateStatus(`chat: ${chatId.slice(0, 8,)}... | F2: assets`,);
      },
      onHide: () => {
        this.chat.focusInput();
      },
      onRequestRender: requestRender,
      getViewportRows: viewportRows,
    },);

    // ── Models overlay (full-screen, toggleable) ────────────
    // Admin model/provider configuration. Reads and writes through the same
    // `config.tui.sessionToken` as every other view, so a 403 here means the
    // token's user lacks admin.system and the overlay says so rather than
    // failing silently.
    this.models = new ModelsOverlay({
      sessionToken,
      onRequestRender: requestRender,
      getViewportRows: viewportRows,
    },);

    // ── Account / settings surfaces (F7 and F8) ──────────────
    const onTokenChange = (token?: string,): void => {
      this.chat.setSessionToken(token,);
      this.assets.setSessionToken(token,);
      this.harness.setSessionToken(token,);
      this.chatPicker.setSessionToken(token,);
      this.models.setSessionToken(token,);

      this.userKeys.setSessionToken(token,);
      this.admin.setSessionToken(token,);
      this.settings.setSessionToken(token,);
      if (token) { void this.settings.refresh(); }
      this.updateStatus(token ? "Session updated" : "Signed out",);
    };

    this.login = new LoginOverlay({
      whenServerReady: whenReady,
      onRequestRender: requestRender,
      onSignedIn: () => {
        this.login.hide();
        this.chat.focusInput();
      },
      onSessionTokenChange: onTokenChange,
    },);

    this.userKeys = new UserKeysOverlay({
      sessionToken,
      onRequestRender: requestRender,
      getViewportRows: viewportRows,
    },);

    this.admin = new AdminStatusOverlay({
      sessionToken,
      onRequestRender: requestRender,
      whenServerReady: whenReady,
      getViewportRows: viewportRows,
    },);

    this.settings = new SettingsOverlay({
      sessionToken,
      onRequestRender: requestRender,
      whenServerReady: whenReady,
      getViewportRows: viewportRows,
      onSignIn: () => {
        this.settings.hide();
        this.login.show();
      },
      onKeys: () => {
        this.settings.hide();
        this.userKeys.show();
      },
      onAdmin: () => {
        this.settings.hide();
        this.admin.show();
      },
      onModels: () => {
        this.settings.hide();
        this.models.show();
      },
      onRefresh: () => {
        this.refreshProviderHealth();
        void this.settings.refresh();
      },
      onSessionTokenChange: onTokenChange,
    },);

    // The overlays are components shown through the engine; their show/hide
    // state and the engine handles live in one place.
    this.#wireOverlays();

    this.shell = new AppShell({
      chat: this.chat,
      assets: this.assets,
      terminalRows: viewportRows,
    },);

    this.tui.addChild(this.shell,);

    // ── Global keyboard shortcuts ──────────────────────────
    bindGlobalKeys(this,);

    this.chat.focusInput();
    this.firstRunLine = firstRunStatus(this.tokenPresent, "starting",);
    this.updateStatus(this.firstRunLine,);

    // Paint first, then bind the API base to whatever the bounded boot chose.
    // A timeout degrades the hint immediately instead of waiting on a fetch.
    void this.startLocalServer().then((result,) => {
      if (result.state === "ready" && result.handle) {
        setApiBase(result.handle.apiBase || getApiBase(),);
      }

      if (result.state === "unavailable") { this.markUnreachable(this.firstRunLine,); }
      this.refreshProviderHealth(this.firstRunLine,);
    },);

    this.tui.start();
  }

  /** Overlay show/hide plumbing: the engine owns stacking and focus. */
  #wireOverlays(): void {
    for (
      const overlay of [
        this.chatPicker,
        this.harness,
        this.models,
        this.settings,
        this.admin,
        this.login,
        this.userKeys,
      ] as const
    ) {
      const originalShow = overlay.show.bind(overlay,);
      const originalHide = overlay.hide.bind(overlay,);
      let handle: OverlayHandle | null = null;
      overlay.show = (): void => {
        if (handle) { handle.setHidden(false,); }
        else {
          handle = this.tui.showOverlay(overlay, { fullscreen: true, anchor: "top-left", },);
        }

        originalShow();
      };

      overlay.hide = (): void => {
        handle?.setHidden(true,);
        originalHide();
      };
    }
  }

  // ── Status bar ─────────────────────────────────────────────

  /**
   * Write the status bar, splicing in the provider-health segment when one has
   * loaded. The message is remembered so a later health refresh can repaint the
   * bar without clobbering the chat id or the key hints.
   * @param msg - the transient message (chat id, toggle state, hint)
   */
  updateStatus(msg: string,): void {
    this.statusMessage = msg;
    // Leading separator only once the segment exists, so the bar has no double
    // gap before the first fetch resolves.
    const health = this.healthSegment ? `  |  ${this.healthSegment}` : "";
    const raw = ` Loop Lore  |  ${escapeMarkup(msg,)}${health}  |  ${escapeMarkup(API_BASE,)} `;
    this.shell?.setStatus(tagsToAnsi(raw,),);
    this.tui.requestRender();
  }

  /** Degrade the first-paint hint without waiting on a failed health fetch. */
  private markUnreachable(firstPaintLine?: string,): void {
    this.healthSegment = HEALTH_UNAVAILABLE;
    if (firstPaintLine !== undefined && this.statusMessage === firstPaintLine) {
      this.updateStatus(firstRunStatus(this.tokenPresent, "unreachable",),);
      return;
    }

    this.updateStatus(this.statusMessage,);
  }

  /**
   * Refresh the provider-health segment from the PUBLIC provider list.
   *
   * Deliberately separate from `updateStatus`: a failed fetch degrades the
   * segment to a short marker and leaves the message untouched, so an outage
   * of the health route can neither spam the bar nor hide the chat id.
   * @param firstPaintLine - constructor status line, replaceable by the first verdict
   */
  refreshProviderHealth(firstPaintLine?: string,): void {
    void (async () => {
      const result = await loadPublicProviders();
      const providers = result.ok ? result.data.providers ?? [] : [];
      const health: FirstRunHealth = !result.ok
        ? "unreachable"
        : providers.length === 0
        ? "no-providers"
        : "ready";

      const next = result.ok ? formatProviderHealth(providers,) : HEALTH_UNAVAILABLE;

      // The first verdict is the operator's first-run guidance; later user
      // actions own the status line and must not be overwritten by a fetch.
      if (firstPaintLine !== undefined && this.statusMessage === firstPaintLine) {
        this.healthSegment = next;
        this.updateStatus(firstRunStatus(this.tokenPresent, health,),);
        return;
      }

      // Repaint only on a real change: F5 fires this on every chat refresh and
      // an unchanged bar should not redraw.
      if (next === this.healthSegment) { return; }
      this.healthSegment = next;
      this.updateStatus(this.statusMessage,);
    })();
  }

  /** True while a text field owns the keyboard (chat, forms, picker prompt). */
  isTyping(): boolean {
    // Forms and the picker prompt are text surfaces; a full-screen overlay
    // otherwise owns focus even when the chat input still looks focused.
    if (this.login.isTyping() || this.userKeys.isTyping()) { return true; }
    if (this.chatPicker.isPromptOpen()) { return true; }
    if (
      this.settings.isVisible() || this.admin.isVisible() || this.models.isVisible() ||
      this.harness.isVisible() || this.chatPicker.isVisible()
    ) { return false; }

    return this.chat.isInputFocused();
  }

  // ── Shutdown ───────────────────────────────────────────────

  /**
   * Tear down the renderer and exit. Typed `never` because `process.exit` is:
   * callers can `return` straight after it, and the compiler treats the rest
   * of the branch as unreachable.
   * @returns never — the process is gone before this returns
   */
  shutdown(): never {
    requestLocalServerStop();
    this.tui.stop();
    return process.exit(0,);
  }
}

/**
 * Boot the TUI shell: initialize the global logger, then construct the app.
 *
 * The constructor calls loadConfig(), which logs via getLogger(); without the
 * init here a config failure crashes the TUI inside its own catch block (see
 * BUG-tui-app-getlogger-throws-when-running-standalone). Keeping both steps
 * behind this factory is what makes importing the module side-effect free —
 * nothing touches a terminal until a caller asks for the app.
 * @returns {TUIApp} the constructed shell, with its renderer and widgets bound
 * @throws if `new TUIApp()` fails — the constructor's own config-load catch
 *   calls `getLogger()`, which throws when no logger is initialized
 * @param options - injected autostart seam for hermetic tests
 */
export function createTUIApp(options: TUIAppOptions = {},): TUIApp {
  // `console: false` keeps records in this instance's TUI log only — a console write
  // lands between two rendered frames and corrupts the paint. `setGlobalLogger`
  // is load-bearing: `createLogger` adopts the global holder with `??=`
  // (src/logger/index.ts:31), so when a process bootstrapped a root before us the
  // returned instance would never become it and every `getLogger()` caller in the
  // TUI would keep the console transport. Replacing the root is what makes the
  // option the one in force.
  ensureTuiLogFile();
  setGlobalLogger(createLogger({ level: "warn", console: false, jsonlPath: tuiLogPath(), },),);
  return new TUIApp(options,);
}

// Entry-point guard — the idiom every script under scripts/ uses. The TUI
// still auto-starts under `bun run src/tui/app.ts`, and stays inert when a
// test runner or any other tool imports the module.
if (import.meta.main) {
  if (process.argv.includes("--no-autostart",)) { process.env.LOOP_LORE_NO_AUTOSTART = "1"; }
  createTUIApp();
}
