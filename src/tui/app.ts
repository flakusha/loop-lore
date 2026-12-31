// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 611
// One AppShell+TUIApp shell; the bounded autostart boot belongs to the shell, not a new module.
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

import fs from "node:fs";
import path from "node:path";
import { readSessionToken, } from "../auth/session-token";
import { loadConfig, } from "../config/load";
import {
  CONFIG_FILES,
  DEFAULT_CONFIG_FILES,
  DOMAIN_CONFIG_EXTENSIONS,
  DOMAINS,
  LOCAL_CONFIG_FILES,
} from "../config/load/constants";
import { domainConfigsDir, explicitConfigFile, findConfigFile, firstExisting, } from "../config/load/fs";
import { TUI_DEFAULTS, } from "../config/sections/tui";
import {
  getEffectiveServerBind,
  resolveDbPath,
  resolveInstanceDir,
  resolveInstanceSlugOrNull,
  setEffectiveServerBind,
} from "../config/state-dir";
import { createLogger, getLogger, setGlobalLogger, } from "../logger";
import { asError, safeJsonParse, } from "../utils";
import { findMainRepoRoot, } from "../utils/git-worktree";
import { configureSymbols, } from "../utils/symbols";
import { AdminStatusOverlay, } from "./admin-status-overlay";
import { bindGlobalKeys, setTuiKeymap, } from "./app-keys";
import { AssetView, } from "./asset-view";
import { BattleLogOverlay, } from "./battle-log-overlay";
import { API_BASE, ChatWidget, } from "./chat";
import { ChatPicker, } from "./chat-picker";
import { targetMessageId, } from "./chat/message-tools-commands";
import { ClaimSoloOverlay, } from "./claim-solo-overlay";
import type { TuiDiagnosticsSnapshot, } from "./diagnostics-overlay";
import { createHarnessView, type HarnessView, } from "./harness";
import { HelpOverlay, } from "./help-overlay";
import { ensureTuiLogFile, tuiLogPath, } from "./log-path";
import { LoginOverlay, } from "./login-overlay";
import { escapeMarkup, } from "./markup";
import { MessageActionsOverlay, } from "./message-actions-overlay";
import { formatProviderHealth, HEALTH_UNAVAILABLE, } from "./models-display";
import { ModelsOverlay, } from "./models-overlay";
import { NotificationsOverlay, } from "./notifications-overlay";
import { wireOverlayShowHide, } from "./overlay-wiring";
import {
  type Component,
  initThemeSync,
  onTerminalAppearanceChange,
  onThemeChange,
  ProcessTerminal,
  setTheme,
  TUI,
} from "./pi";
import { QuickReactOverlay, } from "./quick-react-overlay";
import { SearchOverlay, } from "./search-overlay";
import { SettingsOverlay, } from "./settings-overlay";
import { AppShell, } from "./shell";
import { UserKeysOverlay, } from "./user-keys-overlay";

import "../config/feature-flag";

import { setTuiLocale, tuiT, } from "./i18n";

import { getApiBase, } from "../utils/api-base";
import { getOwnActiveCount, getQuotaState, setApiBase, } from "./chat/api";
import { loadEscalations, loadPendingPermissions, loadQueue, } from "./harness/api";
import {
  LOCAL_SERVER_STARTING,
  requestLocalServerStop,
  type StartLocalServer,
  startLocalServer,
  whenServerReady,
} from "./local-server";

import { loadPublicProviders, setServerReadyGate, } from "./models-api";
export { tuiLogPath, } from "./log-path";
export { AppShell, };
/** Status line painted when `[tui].enabled` is false; the shell exits right after. */
export const TUI_DISABLED_STATUS = "TUI disabled by config — set [tui].enabled = true to start";

/** First-paint status lines; each fits an 80-column terminal. */
export const NOT_SIGNED_IN_STATUS = tuiT("tui.notSignedIn",);
export const SERVER_UNREACHABLE_STATUS = tuiT("tui.serverUnreachable",);
export const NO_PROVIDERS_STATUS = tuiT("tui.noProviders",);
export const SERVER_STARTING_STATUS = `${LOCAL_SERVER_STARTING} — F5: retry`;
/**
 * Format the compact harness attention badge for the status line.
 * Undefined counts mean "unknown" (fetch failed) and are omitted; a known zero
 * contributes nothing. Returns "" when there is nothing to report.
 * @param counts - pending permissions / queued turns / pending escalations
 * @returns compact badge like `H:!perm q2 esc1`, or ""
 */
export function formatHarnessAttention(
  counts: { permissions: number | undefined; queued: number | undefined; escalations: number | undefined },
): string {
  const parts: string[] = [];
  if ((counts.permissions ?? 0) > 0) { parts.push(`!perm${counts.permissions}`,); }
  if ((counts.queued ?? 0) > 0) { parts.push(`q${counts.queued}`,); }
  if ((counts.escalations ?? 0) > 0) { parts.push(`esc${counts.escalations}`,); }
  return parts.length > 0 ? `H:${parts.join(" ",)}` : "";
}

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

/** Config candidates the loader resolves, as diagnostics rows (paths/status only). */
function probeConfigFiles(cwd: string,): { label: string; path: string; exists: boolean }[] {
  const files: { label: string; path: string; exists: boolean }[] = [];
  const add = (label: string, filePath: string,): void => {
    files.push({ label, path: filePath, exists: fs.existsSync(filePath,), },);
  };

  let explicit: { path: string } | null = null;
  try {
    explicit = explicitConfigFile(cwd,);
  } catch { /* invalid explicit path surfaces as config error */ }

  if (explicit) {
    add("explicit LOOP_LORE_CONFIG", explicit.path,);
  } else {
    const main = findConfigFile(cwd,);
    add("project config", main?.path ?? path.join(cwd, CONFIG_FILES[0] ?? "config.yaml",),);
  }

  const defaults = findConfigFile(cwd, DEFAULT_CONFIG_FILES,);
  if (defaults) { add("project default config", defaults.path,); }

  const local = findConfigFile(cwd, LOCAL_CONFIG_FILES,);
  add("project local config", local?.path ?? path.join(cwd, LOCAL_CONFIG_FILES[0] ?? "config.local.yaml",),);

  const mainRoot = findMainRepoRoot(cwd,);
  const envCandidates = [
    path.join(cwd, "env.yaml",),
    path.join(cwd, "configs", "env.yaml",),
    path.join(cwd, "env.toml",),
    path.join(cwd, "configs", "env.toml",),
  ];

  if (mainRoot && mainRoot !== cwd) {
    envCandidates.push(
      path.join(mainRoot, "env.yaml",),
      path.join(mainRoot, "configs", "env.yaml",),
      path.join(mainRoot, "env.toml",),
      path.join(mainRoot, "configs", "env.toml",),
    );
  }

  add("env config", firstExisting(envCandidates,) ?? envCandidates[0] ?? path.join(cwd, "env.yaml",),);

  const domainDirs = explicit
    ? [domainConfigsDir(cwd, explicit.path,),]
    : mainRoot && mainRoot !== cwd
    ? [path.join(mainRoot, "configs",), path.join(cwd, "configs",),]
    : [path.join(cwd, "configs",),];

  for (const dir of domainDirs) {
    for (const domain of DOMAINS) {
      for (const ext of DOMAIN_CONFIG_EXTENSIONS) {
        const domainPath = path.join(dir, `config.${domain}${ext}`,);
        if (fs.existsSync(domainPath,)) {
          add(`domain config (${domain})`, domainPath,);
          break;
        }
      }
    }
  }

  return files;
}

/**
 * Apply a just-PATCHed config key live where the shell supports it.
 * `tui.locale` goes through setTuiLocale unless LOOP_LORE_LOCALE pins it
 * (env wins at resolve time), in which case the caller shows the returned
 * note; `tui.theme` goes through setTheme for auto/dark/light. Module-load
 * locale consts keep their boot value either way. Keys are the menu catalog
 * paths (`tui.locale` / `tui.theme`).
 * @param key - catalog field key
 * @param value - typed PATCH value
 * @returns a status note when the value was not applied, else undefined
 */
export function applyTuiConfig(key: string, value: unknown,): string | undefined {
  if (key === "tui.locale") {
    if (process.env.LOOP_LORE_LOCALE) { return "tui.locale pinned by environment (LOOP_LORE_LOCALE)"; }
    setTuiLocale(typeof value === "string" ? value : undefined,);
    return undefined;
  }

  if (key === "tui.theme" && (value === "auto" || value === "dark" || value === "light")) {
    void setTheme(value,);
  }

  return undefined;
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
  help!: HelpOverlay;
  chatPicker!: ChatPicker;
  models!: ModelsOverlay;
  settings!: SettingsOverlay;
  admin!: AdminStatusOverlay;
  login!: LoginOverlay;
  claimSolo!: ClaimSoloOverlay;
  userKeys!: UserKeysOverlay;
  battleLog!: BattleLogOverlay;
  search!: SearchOverlay;
  notifications!: NotificationsOverlay;
  messageActions!: MessageActionsOverlay;
  quickReact!: QuickReactOverlay;
  private shell!: AppShell;
  /** Last message written by `updateStatus`, replayed so a health refresh
   * repaints the health segment without erasing the chat id or key hints. */
  private statusMessage = "";
  /** Rendered health segment; empty until the first fetch resolves. */
  private healthSegment = "";
  /** Rendered harness-attention segment; empty when nothing needs attention. */
  private harnessSegment = "";
  /** Rendered generation active/quota segment; empty until first fetch resolves. */
  private generationSegment = "";
  /** Whether a token was available at boot; first-run hints depend on it. */
  private readonly tokenPresent: boolean;
  /** The first-paint status line, replaceable only by its own health verdict. */
  private firstRunLine = "";
  /** Config load failure kept for status/diagnostics (no secrets). */
  private configError: string | undefined;
  /** Last local-server autostart outcome for diagnostics. */
  private localServerState: "starting" | "ready" | "skipped" | "unavailable" | "not-started" = "not-started";
  /** Last local-server autostart error for diagnostics (no secrets). */
  private localServerError: string | undefined;
  /** Effective auth.required after config load (undefined when config invalid). */
  private configAuthRequired: boolean | undefined;
  /** Injected once so every overlay waits on the same bounded boot. */
  private readonly startLocalServer: StartLocalServer;

  /** */
  constructor(options: TUIAppOptions = {},) {
    this.startLocalServer = options.startLocalServer ?? startLocalServer;
    // Only the real boot owns the module-level models gate; tests inject per app.
    if (options.startLocalServer === undefined) { setServerReadyGate(whenServerReady,); }
    let sendTimeoutMs: number | undefined;
    let harnessRunsLimit: number | undefined;
    // An unreadable config must not silence the shell: fall back to the
    // default so a broken config file still yields a working TUI, but keep
    // the reason so the first paint can say why the defaults are in use.
    let tuiEnabled = TUI_DEFAULTS.enabled;
    let forcedTheme: "auto" | "dark" | "light" = "auto";
    configureSymbols("auto",);
    try {
      const config = loadConfig();
      // Token and log paths are instance-dir based: pin the effective bind
      // first so the CLI and TUI look in the same directory.
      setEffectiveServerBind(config.server,);
      this.configAuthRequired = config.auth.required;
      sendTimeoutMs = config.tui.sendTimeoutMs;
      harnessRunsLimit = config.tui.harnessRunsLimit;
      tuiEnabled = config.tui.enabled;
      configureSymbols(config.tui.symbols,);
      setTuiLocale(config.tui.locale,);
      setTuiKeymap(config.tui.keymap,);
      forcedTheme = config.tui.theme;
    } catch (error) {
      this.configError = asError(error,).message;
      getLogger().warn(`tui: failed to load config; using defaults: ${this.configError}`,);
    }

    // The shared token store is authoritative; read it after the bind is
    // pinned so a stored token is found in the same instance dir as the CLI.
    const sessionToken = readSessionToken();
    this.tokenPresent = sessionToken !== undefined && sessionToken !== "";

    this.tui = new TUI(new ProcessTerminal(),);

    // Resolve the first theme before any widget paints, then follow terminal
    // dark/light reports. The onThemeChange listener rebuilds the cached
    // status row and repaints; every other surface converts tags at render.
    initThemeSync();
    if (forcedTheme !== "auto") { void setTheme(forcedTheme,); }
    this.tui.terminal.onAppearanceChange((appearance,) => {
      onTerminalAppearanceChange(appearance,);
    },);

    onThemeChange(() => {
      this.updateStatus(this.statusMessage,);
    },);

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
      runsLimit: harnessRunsLimit,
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
      const surfaces = [this.chat, this.assets, this.harness, this.chatPicker, this.models,];
      const extras = [this.userKeys, this.admin, this.settings, this.search, this.notifications, this.quickReact,];
      for (const surface of [...surfaces, ...extras,]) { surface.setSessionToken(token,); }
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

    this.claimSolo = new ClaimSoloOverlay({
      whenServerReady: whenReady,
      onRequestRender: requestRender,
      getViewportRows: viewportRows,
      onClaimed: () => {
        this.claimSolo.hide();
        this.updateStatus("Solo account claimed — sign in with the new password",);
        this.login.show();
      },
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
      getDiagnostics: () => this.getDiagnosticsSnapshot(),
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
      onClaimSolo: () => {
        this.settings.hide();
        this.claimSolo.show();
      },
      onRefresh: () => {
        this.refreshProviderHealth();
        void this.settings.refresh();
      },
      onSessionTokenChange: onTokenChange,
      onConfigApplied: (key, value,) => {
        const note = applyTuiConfig(key, value,);
        if (note !== undefined) { this.updateStatus(note,); }
      },
    },);

    this.help = new HelpOverlay();

    // Battle result log: reads the chat-owned store, so it is built after the
    // chat widget and shares its lifecycle (cleared with the transcript).
    this.battleLog = new BattleLogOverlay({
      entries: () => this.chat.battleHistory.entries(),
      logState: (battleId,) => this.chat.battleHistory.state(battleId,),
      onOpenBattle: (battleId,) => {
        void this.chat.battleHistory.ensure(battleId,);
      },
      onRequestRender: requestRender,
      getViewportRows: viewportRows,
    },);

    // ── Search (F9) and notifications (F10) ──────────────────
    this.search = new SearchOverlay({
      sessionToken,
      onOpenHit: (hit,) => {
        this.search.hide();
        if (hit.chatId) {
          this.chat.setChatId(hit.chatId,);
          this.updateStatus(`chat: ${hit.chatId.slice(0, 8,)}...`,);
        }

        this.chat.focusInput();
      },
      onRequestRender: requestRender,
    },);

    this.notifications = new NotificationsOverlay({
      sessionToken,
      onRequestRender: requestRender,
    },);

    this.messageActions = new MessageActionsOverlay({
      chat: this.chat,
      onRequestRender: requestRender,
    },);

    this.quickReact = new QuickReactOverlay({
      sessionToken,
      getTargetMessageId: () => targetMessageId(this.chat,),
      refreshMessages: () => this.chat.loadMessages(),
      onRequestRender: requestRender,
      onStatus: (msg,) => this.updateStatus(msg,),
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
    this.firstRunLine = this.configError === undefined
      ? firstRunStatus(this.tokenPresent, "starting",)
      : `config: ${this.configError} — F7 Diagnostics`;

    this.updateStatus(this.firstRunLine,);

    // Paint first, then bind the API base to whatever the bounded boot chose.
    // A timeout degrades the hint immediately instead of waiting on a fetch.
    // Skip autostart when config is invalid: the server would fail with the
    // same error and the generic unreachable message would hide the cause.
    if (this.configError !== undefined) {
      this.localServerState = "not-started";
      this.localServerError = "skipped: config is invalid";
      this.healthSegment = HEALTH_UNAVAILABLE;
      this.updateStatus(this.firstRunLine,);
    } else {
      this.localServerState = "starting";
      void this.startLocalServer().then((result,) => {
        this.localServerState = result.state;
        this.localServerError = result.error;
        if (result.state === "ready" && result.handle) {
          setApiBase(result.handle.apiBase || getApiBase(),);
        }

        if (result.state === "unavailable") { this.markUnreachable(this.firstRunLine,); }
        this.refreshProviderHealth(this.firstRunLine,);
        this.refreshHarnessAttention();
      },);
    }

    this.tui.start();
  }

  /** Overlay show/hide plumbing: the engine owns stacking and focus. */
  #wireOverlays(): void {
    wireOverlayShowHide(
      [
        this.chatPicker,
        this.harness,
        this.help,
        this.models,
        this.settings,
        this.admin,
        this.login,
        this.claimSolo,
        this.userKeys,
        this.battleLog,
        this.search,
        this.notifications,
        this.messageActions,
        this.quickReact,
      ],
      this.tui,
      this.harness,
      () => this.refreshHarnessAttention(),
    );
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
    const harness = this.harnessSegment ? `  |  ${this.harnessSegment}` : "";
    const generation = this.generationSegment ? `  |  ${this.generationSegment}` : "";
    const raw = ` Loop Lore  |  ${escapeMarkup(msg,)}${health}${harness}${generation}  |  ${escapeMarkup(API_BASE,)} `;
    this.shell?.setStatus(raw,);
    this.tui.requestRender();
  }

  /** Degrade the first-paint hint without waiting on a failed health fetch. */
  private markUnreachable(firstPaintLine?: string,): void {
    this.healthSegment = HEALTH_UNAVAILABLE;
    if (this.configError === undefined && firstPaintLine !== undefined && this.statusMessage === firstPaintLine) {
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
  /**
   * Refresh the compact harness-attention segment. Failures degrade silently:
   * the badge clears only on a definitive empty result, never on a fetch error.
   */
  refreshHarnessAttention(): void {
    void (async () => {
      const token = readSessionToken();
      const perms = await loadPendingPermissions(token,);
      const queue = await loadQueue(50, token,);
      const escalations = await loadEscalations(token,);

      const next = formatHarnessAttention({
        permissions: perms.ok ? perms.data.items.length : undefined,
        queued: queue.ok ? queue.data.items.filter((t,) => t.status === "queued").length : undefined,
        escalations: escalations.ok ? escalations.data.items.length : undefined,
      },);

      if (next === this.harnessSegment) { return; }
      // Keep a previously known badge when every probe failed.
      if (next === "" && !perms.ok && !queue.ok && !escalations.ok) { return; }
      this.harnessSegment = next;
      this.updateStatus(this.statusMessage,);
    })();
  }

  /** Refresh the generation active-count / over-quota status segment. */
  refreshGenerationStatus(): void {
    if (!this.tokenPresent) { return; }
    void (async () => {
      const token = this.chat.sessionToken;
      const active = await getOwnActiveCount(token,);
      const quota = await getQuotaState(token,);
      if (!active.ok && !quota.ok) { return; }

      const activeCount = active.ok ? active.data.count : 0;
      const overQuota = quota.ok ? quota.data.resources.filter((r,) => r.overQuota).length : 0;
      const next = `gen: ${activeCount} active${overQuota > 0 ? ` · ${overQuota} over-quota` : ""}`;
      if (next === this.generationSegment) { return; }
      this.generationSegment = next;
      this.updateStatus(this.statusMessage,);
    })();
  }

  refreshProviderHealth(firstPaintLine?: string,): void {
    // Piggyback: harness attention and generation status share this cadence.
    this.refreshHarnessAttention();
    this.refreshGenerationStatus();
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
        if (this.configError !== undefined) {
          this.updateStatus(this.firstRunLine,);
          return;
        }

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
    if (
      this.login.isTyping() || this.claimSolo.isTyping() || this.userKeys.isTyping() ||
      this.settings.isTyping() || this.models.isTyping()
    ) { return true; }

    if (this.search.isEditing()) { return true; }

    if (this.chatPicker.isPromptOpen()) { return true; }
    if (
      this.settings.isVisible() || this.admin.isVisible() || this.models.isVisible() ||
      this.harness.isVisible() || this.chatPicker.isVisible() || this.help.isVisible() ||
      this.claimSolo.isVisible() || this.battleLog.isVisible() ||
      this.search.isVisible() || this.notifications.isVisible() || this.messageActions.isVisible() ||
      this.quickReact.isVisible()
    ) { return false; }

    return this.chat.isInputFocused();
  }

  /** Local diagnostics snapshot for the F7 Diagnostics view (no secrets). */
  private getDiagnosticsSnapshot(): TuiDiagnosticsSnapshot {
    const bind = getEffectiveServerBind();
    const logPath = tuiLogPath(bind,);
    let logExists = false;
    let logSizeBytes: number | undefined;
    let logMtime: string | undefined;
    try {
      const st = fs.statSync(logPath,);
      logExists = st.isFile();
      logSizeBytes = st.size;
      logMtime = st.mtime.toISOString();
    } catch { /* missing is fine */ }

    let instanceDir: string | undefined;
    let instanceSlug: string | null | undefined;
    let dbPath: string | undefined;
    try {
      instanceDir = resolveInstanceDir(process.env, bind,);
    } catch { /* unresolved */ }

    try {
      instanceSlug = resolveInstanceSlugOrNull(process.env, bind,);
    } catch {
      instanceSlug = undefined;
    }

    try {
      dbPath = resolveDbPath(process.env, bind,);
    } catch { /* unresolved */ }

    const cwd = process.cwd();
    const instancePromotion = instanceDir ? path.join(instanceDir, "config.local.yaml",) : undefined;
    const instanceEnv = instanceDir ? path.join(instanceDir, "env",) : undefined;
    const configFiles = probeConfigFiles(cwd,);

    if (instancePromotion) {
      configFiles.push({
        label: "instance promotion config.local.yaml",
        path: instancePromotion,
        exists: fs.existsSync(instancePromotion,),
      },);
    }

    if (instanceEnv) {
      configFiles.push({ label: "instance env", path: instanceEnv, exists: fs.existsSync(instanceEnv,), },);
    }

    let version: string | undefined;
    try {
      const pkg = safeJsonParse<{ version?: unknown }>(fs.readFileSync(path.join(cwd, "package.json",), "utf8",),);
      if (pkg.ok && typeof pkg.value.version === "string") {
        version = pkg.value.version;
      }
    } catch { /* best effort */ }

    return {
      tuiLogPath: logPath,
      tuiLogExists: logExists,
      tuiLogSizeBytes: logSizeBytes,
      tuiLogMtime: logMtime,
      instanceDir,
      instanceSlug,
      dbPath,
      apiBase: getApiBase(),
      serverState: this.localServerState,
      serverError: this.localServerError,
      configStatus: this.configError ? "invalid (using defaults)" : "loaded",
      configError: this.configError,
      authRequired: this.configAuthRequired,
      authModeEnvSet: process.env.AUTH_REQUIRED !== undefined,
      runModeDev: process.env["LOOP_LORE_RUN_MODE"] === "dev",
      configFiles,
      version,
      runtime: `bun ${Bun.version}`,
      platform: `${process.platform} ${process.arch}`,
    };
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
