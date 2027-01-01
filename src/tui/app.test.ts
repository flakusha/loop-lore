// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * App shell (pi-tui): AppShell layout (status bar survival, sidebar split)
 * and the global key router in app-keys.ts, driven through a real (headless)
 * TUI with `injectDebugInput`.
 *
 * The TUIApp constructor itself is NOT exercised end-to-end here: it wires the
 * real config loader, the real provider-health fetch and `tui.start()`; the
 * disabled-config gate and factory are covered by the config seams elsewhere.
 * What needs the engine is the key router, and it only needs `addInputListener`
 * + `injectDebugInput`, which work on an unstarted TUI.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { dirname, join, } from "node:path";
import { writeSessionToken, } from "../auth/session-token";
import { resetEffectiveServerBindForTests, resolveInstanceDir, } from "../config/state-dir";
import { createLogger, getLogger, setGlobalLogger, } from "../logger";
import { safeFetch, } from "../utils";
import { AdminStatusOverlay, } from "./admin-status-overlay";
import {
  AppShell,
  createTUIApp,
  firstRunStatus,
  NO_PROVIDERS_STATUS,
  NOT_SIGNED_IN_STATUS,
  packStatusSegments,
  SERVER_STARTING_STATUS,
  SERVER_UNREACHABLE_STATUS,
  TUIApp,
  tuiLogPath,
} from "./app";
import { bindGlobalKeys, formatTuiKey, setTuiKeymap, TUI_KEY_DEFAULTS, tuiKeyFor, } from "./app-keys";
import type { KeyBindingHost, } from "./app-keys";
import { AssetView, setFetch as setAssetFetch, } from "./asset-view";
import { BattleLogOverlay, } from "./battle-log-overlay";
import { ChatWidget, } from "./chat";
import { ChatPicker, } from "./chat-picker";
import { setFetch as setToolsFetch, targetMessageId, } from "./chat/message-tools-commands";
import { ClaimSoloOverlay, } from "./claim-solo-overlay";
import { createHarnessView, } from "./harness";
import { HelpOverlay, } from "./help-overlay";
import { LoginOverlay, } from "./login-overlay";
import { MenuList, } from "./menu";
import { MessageActionsOverlay, } from "./message-actions-overlay";
import { setFetch as setModelsFetch, setServerReadyGate, } from "./models-api";
import { ModelsOverlay, } from "./models-overlay";
import { NotificationsOverlay, } from "./notifications-overlay";
import { initThemeSync, onTerminalAppearanceChange, ProcessTerminal, theme, TUI, visibleWidth, } from "./pi";
import { QuickReactOverlay, } from "./quick-react-overlay";
import { SearchOverlay, } from "./search-overlay";
import { SettingsOverlay, } from "./settings-overlay";
import { stripRows, tick, until, } from "./test-support";
import { UserKeysOverlay, } from "./user-keys-overlay";

import { API_BASE, setApiBase, } from "./chat/api";
import type { StartLocalServer, } from "./local-server";

interface HostLog {
  status: string[];
  healthRefreshes: number;
  exits: number;
}

function buildHost(): { host: KeyBindingHost; log: HostLog } {
  const chat = new ChatWidget({},);
  const assets = new AssetView({},);
  const battleLog = new BattleLogOverlay({ entries: () => chat.battleCards.entries(), },);
  const harness = createHarnessView({},);
  const chatPicker = new ChatPicker({ onSelect: () => {}, },);
  const models = new ModelsOverlay({},);
  const settings = new SettingsOverlay({
    onSignIn: () => {},
    onKeys: () => {},
    onAdmin: () => {},
    onModels: () => {},
    onClaimSolo: () => {},
    onRefresh: () => {},
  },);

  const admin = new AdminStatusOverlay({},);
  const help = new HelpOverlay();
  const login = new LoginOverlay({},);
  const claimSolo = new ClaimSoloOverlay({},);
  const userKeys = new UserKeysOverlay({},);
  const search = new SearchOverlay({ sessionToken: undefined, },);
  const notifications = new NotificationsOverlay({ sessionToken: undefined, },);
  const messageActions = new MessageActionsOverlay({ chat, },);
  const quickReact = new QuickReactOverlay({ getTargetMessageId: () => targetMessageId(chat,), },);
  const log: HostLog = { status: [], healthRefreshes: 0, exits: 0, };

  const host: KeyBindingHost = {
    tui: new TUI(new ProcessTerminal(),),
    chat,
    assets,
    battleLog,
    chatPicker,
    harness,
    models,
    settings,
    admin,
    help,
    login,
    claimSolo,
    userKeys,
    search,
    notifications,
    messageActions,
    quickReact,
    isTyping: () => {
      if (
        login.isTyping() || claimSolo.isTyping() || userKeys.isTyping() || search.isEditing() ||
        settings.isTyping() || models.isTyping()
      ) { return true; }

      if (chatPicker.isPromptOpen()) { return true; }
      if (
        settings.isVisible() || admin.isVisible() || models.isVisible() ||
        harness.isVisible() || chatPicker.isVisible() || help.isVisible() || claimSolo.isVisible() ||
        battleLog.isVisible() || search.isVisible() || notifications.isVisible() ||
        messageActions.isVisible() || quickReact.isVisible()
      ) { return false; }

      return chat.isInputFocused();
    },
    updateStatus: (msg,) => log.status.push(msg,),
    refreshProviderHealth: () => {
      log.healthRefreshes++;
    },
    shutdown: (): never => {
      log.exits++;
      throw new Error("exit",);
    },
  };

  return { host, log, };
}

afterEach(() => {
  setAssetFetch(safeFetch,);
  setModelsFetch(safeFetch,);
  setToolsFetch(safeFetch,);
  setApiBase(originalApiBase,);
},);

/**
 * Resource contract: every TUIApp constructed here is tracked and stopped in
 * `afterEach` (TUI.stop is idempotent, so the smoke test's own stop is
 * harmless), and any global root logger a test replaces is restored, so a
 * failed test cannot leak render loops or a foreign logger into later tests.
 * `getLogger()` throws before any initialization, hence the try/catch.
 */
const createdApps: TUIApp[] = [];
let savedLogger: ReturnType<typeof getLogger> | null = null;

beforeEach(() => {
  try {
    savedLogger = getLogger();
  } catch {
    savedLogger = null;
  }
},);

afterEach(async () => {
  for (const app of createdApps) {
    app.tui.stop();
  }

  createdApps.length = 0;
  if (savedLogger !== null) {
    setGlobalLogger(savedLogger,);
  }

  // Let in-flight overlay loads settle while this file still owns the seams,
  // so a late fetch cannot bleed into the next file's globalThis.fetch stub
  // in the shared bun test process.
  await tick(6,);
},);

function trackApp(app: TUIApp,): TUIApp {
  createdApps.push(app,);
  return app;
}

const originalApiBase = API_BASE;

beforeAll(() => {
  initThemeSync();
},);

/** Every app test injects a fake handle; no real spawn or network. */
function readyAutostart(apiBase: string = API_BASE,): StartLocalServer {
  return async () => ({
    state: "ready",
    handle: { apiBase, stop: async (): Promise<void> => undefined, },
  });
}

describe("global key router", () => {
  it("Escape quits when nothing is open", () => {
    const { host, log, } = buildHost();
    bindGlobalKeys(host,);
    expect(() => host.tui.injectDebugInput("\x1b",)).toThrow("exit",);
    expect(log.exits,).toBe(1,);
  });

  it("Escape closes the top overlay before quitting", () => {
    const { host, log, } = buildHost();
    bindGlobalKeys(host,);
    host.chatPicker.show();
    host.tui.injectDebugInput("\x1b",);
    expect(host.chatPicker.isVisible(),).toBe(false,);
    expect(log.exits,).toBe(0,);
    expect(host.chat.isInputFocused(),).toBe(true,);
  });

  it("q quits only while no text field is typing", () => {
    const { host, log, } = buildHost();
    bindGlobalKeys(host,);
    host.chat.focusInput();
    expect(() => host.tui.injectDebugInput("q",)).not.toThrow();
    expect(log.exits,).toBe(0,);

    host.chat.handleTab(); // focus moves to the transcript
    expect(() => host.tui.injectDebugInput("q",)).toThrow("exit",);
  });

  it("? opens the help overlay without quitting and toggles it closed", () => {
    const { host, log, } = buildHost();
    bindGlobalKeys(host,);
    host.chat.handleTab(); // transcript focus: `?` is no longer text
    host.tui.injectDebugInput("?",);
    expect(log.exits,).toBe(0,);
    expect(host.help.isVisible(),).toBe(true,);
    host.tui.injectDebugInput("?",);
    expect(host.help.isVisible(),).toBe(false,);
  });

  it("F4 opens the help overlay", () => {
    const { host, } = buildHost();
    bindGlobalKeys(host,);
    host.tui.injectDebugInput("\x1bOS",); // F4
    expect(host.help.isVisible(),).toBe(true,);
  });

  it("? is ordinary text while an input is focused", () => {
    const { host, log, } = buildHost();
    bindGlobalKeys(host,);
    host.chat.focusInput();
    host.tui.injectDebugInput("?",);
    expect(log.status,).toEqual([],);
    expect(log.exits,).toBe(0,);
  });

  function terminalBattle() {
    return {
      battleId: "battle-1",
      summary: {
        battleId: "battle-1",
        over: true,
        winner: "player" as const,
        rounds: 1,
        survivors: [],
        fallen: [],
        lines: ["**Combat over - the party win!**",],
      },
    };
  }

  it("b opens the battle log only when a battle is remembered", () => {
    const { host, } = buildHost();
    bindGlobalKeys(host,);

    // Typing: ordinary text, nothing opens.
    host.chat.focusInput();
    host.tui.injectDebugInput("b",);
    expect(host.battleLog.isVisible(),).toBe(false,);

    // Transcript focus with a remembered battle opens it.
    host.chat.battleCards.remember(terminalBattle(), "summary text",);
    host.chat.handleTab();
    host.tui.injectDebugInput("b",);
    expect(host.battleLog.isVisible(),).toBe(true,);
  });

  it("r opens quick react for the last message and flashes when none exists", () => {
    const { host, log, } = buildHost();
    bindGlobalKeys(host,);
    host.chat.handleTab(); // transcript focus: r is no longer text

    host.tui.injectDebugInput("r",);
    expect(host.quickReact.isVisible(),).toBe(false,);
    expect(log.status.at(-1,),).toBe("No message to react to",);

    setToolsFetch(
      <T,>(_url: string,): Promise<{ ok: true; data: T; status: number; headers: Headers }> =>
        Promise.resolve({ ok: true, data: { data: [], } as T, status: 200, headers: new Headers(), },),
    );

    host.chat.messages = [{ id: "m-1", role: "assistant", content: "hi", },];
    host.tui.injectDebugInput("r",);
    expect(host.quickReact.isVisible(),).toBe(true,);
    expect(host.quickReact.messageId,).toBe("m-1",);

    host.tui.injectDebugInput("\x1b",);
    expect(host.quickReact.isVisible(),).toBe(false,);
  });

  it("b does not open the battle log over another overlay", () => {
    const { host, } = buildHost();
    bindGlobalKeys(host,);
    host.chat.battleCards.remember(terminalBattle(), "summary text",);
    host.chat.handleTab();
    host.help.show();
    host.tui.injectDebugInput("b",);
    expect(host.battleLog.isVisible(),).toBe(false,);
  });

  it("Escape closes the battle log and returns focus to the input", () => {
    const { host, log, } = buildHost();
    bindGlobalKeys(host,);
    host.chat.battleCards.remember(terminalBattle(), "summary text",);
    host.chat.handleTab();
    host.tui.injectDebugInput("b",);
    expect(host.battleLog.isVisible(),).toBe(true,);

    host.tui.injectDebugInput("\x1b",);
    expect(host.battleLog.isVisible(),).toBe(false,);
    expect(host.chat.isInputFocused(),).toBe(true,);
    expect(log.exits,).toBe(0,);
  });

  it("F1 toggles the picker; F3 refreshes the harness on open", async () => {
    const { host, log, } = buildHost();
    bindGlobalKeys(host,);
    let refreshes = 0;
    host.harness.refresh = async () => {
      refreshes++;
    };

    host.tui.injectDebugInput("\x1bOP",); // F1
    expect(host.chatPicker.isVisible(),).toBe(true,);

    host.tui.injectDebugInput("\x1b[13~",); // F3 (xterm)
    expect(host.chatPicker.isVisible(),).toBe(false,);
    expect(host.harness.isVisible(),).toBe(true,);
    expect(log.status.at(-1,),).toBe("Harness: visible",);

    await new Promise((resolve,) => setImmediate(resolve,));
    expect(refreshes,).toBe(1,);
  });

  it("q types into chat while the asset sidebar is visible", () => {
    const { host, log, } = buildHost();
    bindGlobalKeys(host,);
    host.assets.toggle();
    expect(host.assets.isVisible(),).toBe(true,);
    expect(host.chat.isInputFocused(),).toBe(true,);
    expect(() => host.tui.injectDebugInput("q",)).not.toThrow();
    expect(log.exits,).toBe(0,);
  });

  it("F2 toggles the asset sidebar and reports state", () => {
    const { host, log, } = buildHost();
    bindGlobalKeys(host,);
    host.tui.injectDebugInput("\x1bOQ",); // F2
    expect(host.assets.isVisible(),).toBe(true,);
    expect(log.status.at(-1,),).toBe("Assets: visible",);
    host.tui.injectDebugInput("\x1bOQ",);
    expect(host.assets.isVisible(),).toBe(false,);
  });

  it("F2 is ignored while a full-screen overlay is open", () => {
    const { host, log, } = buildHost();
    bindGlobalKeys(host,);
    host.settings.refresh = async () => {};
    host.settings.show();
    host.tui.injectDebugInput("\x1bOQ",); // F2
    expect(host.assets.isVisible(),).toBe(false,);
    expect(log.status,).toEqual([],);
  });

  it("F7 toggles settings and Esc dismisses it without quitting", () => {
    const { host, log, } = buildHost();
    bindGlobalKeys(host,);
    host.settings.refresh = async () => {};
    host.tui.injectDebugInput("\x1b[18~",); // F7
    expect(host.settings.isVisible(),).toBe(true,);
    host.tui.injectDebugInput("\x1b",);
    expect(host.settings.isVisible(),).toBe(false,);
    expect(log.exits,).toBe(0,);
  });

  it("F8 toggles the read-only admin dashboard", () => {
    const { host, } = buildHost();
    bindGlobalKeys(host,);
    host.admin.refresh = async () => {};
    host.tui.injectDebugInput("\x1b[19~",); // F8
    expect(host.admin.isVisible(),).toBe(true,);
    host.tui.injectDebugInput("\x1b[19~",);
    expect(host.admin.isVisible(),).toBe(false,);
  });

  it("q dismisses settings while the chat input is focused", () => {
    const { host, log, } = buildHost();
    bindGlobalKeys(host,);
    host.settings.refresh = async () => {};
    host.tui.injectDebugInput("\x1b[18~",);
    expect(host.chat.isInputFocused(),).toBe(true,);
    host.tui.injectDebugInput("q",);
    expect(host.settings.isVisible(),).toBe(false,);
    expect(log.exits,).toBe(0,);
  });

  it("F5 refreshes provider health and the active chat", async () => {
    const { host, log, } = buildHost();
    bindGlobalKeys(host,);
    let loads = 0;
    host.chat.loadMessages = async () => {
      loads++;
    };

    host.chat.setChatId("chat-1",);

    host.tui.injectDebugInput("\x1b[15~",); // F5
    await new Promise((resolve,) => setImmediate(resolve,));
    expect(log.healthRefreshes,).toBe(1,);
    expect(loads,).toBe(1,);
  });

  it("F5 is ignored while a full-screen overlay is open", async () => {
    const { host, log, } = buildHost();
    bindGlobalKeys(host,);
    let loads = 0;
    host.chat.loadMessages = async () => {
      loads++;
    };

    host.chat.setChatId("chat-1",);
    host.settings.refresh = async () => {};
    host.settings.show();

    host.tui.injectDebugInput("\x1b[15~",); // F5
    const nextTick = Promise.withResolvers<void>();
    setImmediate(nextTick.resolve,);
    await nextTick.promise;
    expect(log.healthRefreshes,).toBe(0,);
    expect(loads,).toBe(0,);
    expect(log.status,).toEqual([],);
  });

  it("Ctrl+L re-probes the appearance and clears the message display", () => {
    const { host, log, } = buildHost();
    bindGlobalKeys(host,);
    let probes = 0;
    host.tui.terminal.refreshAppearance = () => {
      probes++;
    };

    host.chat.addMessage({ id: "1", role: "user", content: "x", },);
    host.tui.injectDebugInput("\x0c",);
    expect(probes,).toBe(1,);
    expect(host.chat.itemCount,).toBe(0,);
    expect(log.status.at(-1,),).toBe("display cleared",);
  });

  it("Tab routes to the chat widget only without overlays", () => {
    const { host, } = buildHost();
    bindGlobalKeys(host,);
    host.tui.injectDebugInput("\t",);
    expect(host.chat.isInputFocused(),).toBe(false,);

    host.chatPicker.show();
    host.tui.injectDebugInput("\t",);
    // Focus unchanged: the overlay owned the key.
    expect(host.chat.isInputFocused(),).toBe(false,);
  });
});

it("models filter claims q and Esc before the shell, then lets a second Esc dismiss", () => {
  setModelsFetch(<T,>(): Promise<{ ok: true; data: T; status: 200; headers: Headers }> =>
    Promise.resolve({ ok: true, data: { roles: [], } as T, status: 200, headers: new Headers(), },)
  );

  const { host, log, } = buildHost();
  bindGlobalKeys(host,);
  host.models.show();
  host.tui.setFocus(host.models,);
  host.tui.injectDebugInput("/",);
  expect(host.isTyping(),).toBe(true,);
  expect(() => host.tui.injectDebugInput("q",)).not.toThrow();
  expect(log.exits,).toBe(0,);
  expect(host.models.isVisible(),).toBe(true,);
  host.tui.injectDebugInput("\x1b",);
  expect(host.isTyping(),).toBe(false,);
  expect(host.models.isVisible(),).toBe(true,);
  host.tui.injectDebugInput("\x1b",);
  expect(host.models.isVisible(),).toBe(false,);
  expect(log.exits,).toBe(0,);
  host.tui.stop();
});

it("ignores unknown and invalid [tui].keymap overrides with warnings; duplicates keep the last binding", () => {
  const warnings: string[] = [];
  const logger = getLogger() as unknown as { warn: (message: string,) => void };
  const originalWarn = logger.warn;
  logger.warn = (message,) => warnings.push(message,);
  try {
    setTuiKeymap({ bogusAction: "f11", search: "", notifications: "f12", help: "f12", },);
    expect(tuiKeyFor("search",),).toBe(TUI_KEY_DEFAULTS.search,);
    expect(tuiKeyFor("notifications",),).toBe(TUI_KEY_DEFAULTS.notifications,);
    expect(tuiKeyFor("help",),).toBe("f12",);
    expect(warnings.join("\n",),).toContain("bogusAction",);
    expect(warnings.join("\n",),).toContain("f12",);
  } finally {
    logger.warn = originalWarn;
    setTuiKeymap();
  }
});

it("packs status segments by priority, dropping low-priority segments before the API base", () => {
  const segments = [
    { priority: 100, text: " Loop Lore  |  ready", },
    { priority: 60, text: "  |  health", },
    { priority: 40, text: "  |  generation", },
    { priority: 90, text: "  |  http://localhost:3000 ", },
  ];

  expect(packStatusSegments(segments, 200,),).toBe(segments.map((segment,) => segment.text).join("",),);
  const packed = packStatusSegments(segments, 55,);
  expect(packed,).not.toContain("generation",);
  expect(packed,).not.toContain("health",);
  expect(packed,).toContain("http://localhost:3000",);
  expect(packed.length,).toBeLessThanOrEqual(55,);
  expect(packStatusSegments(segments, 10,).length,).toBeLessThanOrEqual(10,);
});

it("resolves remappable global keys from [tui].keymap and formats help labels", () => {
  setTuiKeymap({ search: "f12", },);
  try {
    expect(tuiKeyFor("search",),).toBe("f12",);
    expect(tuiKeyFor("notifications",),).toBe(TUI_KEY_DEFAULTS.notifications,);
    expect(TUI_KEY_DEFAULTS.search,).toBe("f9",);
    expect(formatTuiKey("f12",),).toBe("F12",);
    expect(formatTuiKey("ctrl+l",),).toBe("Ctrl+L",);
    expect(formatTuiKey("pageDown",),).toBe("PageDown",);
  } finally {
    setTuiKeymap();
  }
});

describe("AppShell layout", () => {
  it("renders body rows plus a full-width status bar that survives re-render", () => {
    const chat = new ChatWidget({},);
    const assets = new AssetView({},);
    const shell = new AppShell({ chat, assets, terminalRows: () => 12, },);
    shell.setStatus(" Loop Lore  |  ready",);

    const first = shell.render(40,) as string[];
    expect(first,).toHaveLength(12,);
    const statusRow = first.at(-1,)!;
    expect(statusRow,).toContain(theme.getBgAnsi("statusLineBg",),);
    expect(statusRow,).toContain(theme.getFgOnBgAnsi("text", "statusLineBg",),);
    expect(stripRows([statusRow,],)[0]!.length,).toBe(40,);

    const again = shell.render(40,) as string[];
    expect(stripRows([again.at(-1,)!,],)[0],).toContain("ready",);
  });

  it("splits the body 70/30 with a divider while the sidebar is visible", () => {
    const chat = new ChatWidget({},);
    const assets = new AssetView({},);
    const shell = new AppShell({ chat, assets, terminalRows: () => 10, },);

    const without = shell.render(100,) as string[];
    expect(without[0],).not.toContain("│",);

    assets.show();
    const withSidebar = shell.render(100,) as string[];
    expect(withSidebar[0],).toContain("│",);
    expect(stripRows(withSidebar,).every((row,) => row.length === 100),).toBe(true,);
  });

  // Below 25 columns (chat min 20 + divider 1 + sidebar min 4) the split
  // cannot fit: the chat takes the full width for that frame and the sidebar
  // column is skipped rather than silently clipped by the engine at flush.
  it("renders the chat at full width without the sidebar below the 25-column split minimum", () => {
    const chat = new ChatWidget({},);
    const assets = new AssetView({},);
    const shell = new AppShell({ chat, assets, terminalRows: () => 10, },);
    shell.setStatus(" Loop Lore  |  ready",);
    assets.show();

    for (const width of [10, 20, 24,]) {
      const rows = shell.render(width,) as string[];
      expect(rows.every((row,) => visibleWidth(row,) <= width),).toBe(true,);
      expect(rows[0],).not.toContain("│",);
    }

    // Still padded to exactly the frame width at a comfortable size.
    const wide = shell.render(80,) as string[];
    expect(wide.every((row,) => visibleWidth(row,) <= 80),).toBe(true,);
    expect(wide[0],).toContain("│",);
  });

  it("keeps the asset sidebar reachable as a one-line strip below the split minimum", () => {
    const chat = new ChatWidget({},);
    const assets = new AssetView({},);
    const shell = new AppShell({ chat, assets, terminalRows: () => 10, },);
    shell.setStatus("ready",);
    assets.show();

    const rows = stripRows(shell.render(20,) as string[],);
    expect(rows.every((row,) => visibleWidth(row,) <= 20),).toBe(true,);
    expect(rows.at(-2,),).toContain("No assets",);
    expect(rows.at(-1,),).toContain("ready",);
  });
});

describe("theme following", () => {
  it("recolors status and selected menu rows on a light appearance switch and requests a repaint", async () => {
    setModelsFetch(<T,>(): Promise<{ ok: true; data: T; status: 200; headers: Headers }> =>
      Promise.resolve({ ok: true, data: { providers: [], } as T, status: 200, headers: new Headers(), },)
    );

    const app = trackApp(createTUIApp({ startLocalServer: readyAutostart(), },),);
    const shell = (app as unknown as { shell: AppShell }).shell;
    const menu = new MenuList({ rows: () => ["row",], onSelect: () => {}, },);
    const originalRequestRender = app.tui.requestRender.bind(app.tui,);

    try {
      onTerminalAppearanceChange("dark",);
      await until(() => !theme.isLight);
      const darkStatusBg = theme.getBgAnsi("statusLineBg",);
      const darkSelectedBg = theme.getBgAnsi("selectedBg",);
      expect(shell.render(40,).at(-1,)!,).toContain(darkStatusBg,);
      expect((menu.render(20,) as string[])[0]!,).toContain(darkSelectedBg,);

      let repaints = 0;
      app.tui.requestRender = () => {
        repaints++;
      };

      onTerminalAppearanceChange("light",);
      await until(() => theme.isLight);
      const lightStatusBg = theme.getBgAnsi("statusLineBg",);
      const lightSelectedBg = theme.getBgAnsi("selectedBg",);
      expect(lightStatusBg,).not.toBe(darkStatusBg,);
      expect(lightSelectedBg,).not.toBe(darkSelectedBg,);
      expect(shell.render(40,).at(-1,)!,).toContain(lightStatusBg,);
      expect(shell.render(40,).at(-1,)!,).not.toContain(darkStatusBg,);
      expect((menu.render(20,) as string[])[0]!,).toContain(lightSelectedBg,);
      expect(repaints,).toBeGreaterThanOrEqual(1,);
    } finally {
      app.tui.requestRender = originalRequestRender;
      onTerminalAppearanceChange("dark",);
      await until(() => !theme.isLight);
    }
  }, 15000,);
});

describe("TUIApp typing state with overlay filters", () => {
  it("reports typing while the models filter is active", async () => {
    setModelsFetch(<T,>(): Promise<{ ok: true; data: T; status: 200; headers: Headers }> =>
      Promise.resolve({ ok: true, data: { roles: [], } as T, status: 200, headers: new Headers(), },)
    );

    const app = trackApp(createTUIApp({ startLocalServer: readyAutostart(), },),);
    app.models.show();
    app.tui.setFocus(app.models,);
    expect(app.isTyping(),).toBe(false,); // overlay visible, not filtering
    app.tui.injectDebugInput("/",);
    expect(app.isTyping(),).toBe(true,);
    app.tui.injectDebugInput("\x1b",);
    expect(app.isTyping(),).toBe(false,);
    app.tui.stop();
  }, 15000,);
});

describe("TUIApp smoke", () => {
  it("constructs with the engine, widgets and key router wired", async () => {
    setModelsFetch(<T,>(): Promise<{ ok: true; data: T; status: 200; headers: Headers }> =>
      Promise.resolve({ ok: true, data: { providers: [], } as T, status: 200, headers: new Headers(), },)
    );

    const app = trackApp(createTUIApp({ startLocalServer: readyAutostart(), },),);

    expect(app,).toBeInstanceOf(TUIApp,);
    expect(app.chat.getChatId(),).toBeNull();
    expect(app.assets,).toBeDefined();
    expect(app.harness.isVisible(),).toBe(false,);
    expect(app.chatPicker.isVisible(),).toBe(false,);
    expect(app.models.isVisible(),).toBe(false,);
    expect(app.settings.isVisible(),).toBe(false,);
    expect(app.admin.isVisible(),).toBe(false,);
    expect(app.login.isVisible(),).toBe(false,);
    expect(app.userKeys.isVisible(),).toBe(false,);
    expect(app.isTyping(),).toBe(true,); // chat input focused at boot

    app.updateStatus("still here",);
    app.tui.stop();
  }, 15000,);
});

describe("first-run status", () => {
  const savedStateDir = process.env.LOOP_LORE_STATE_DIR;
  const savedInstance = process.env.LOOP_LORE_INSTANCE;

  /** Private status row, read only to assert the first-paint hint. */
  interface StatusProbe {
    statusMessage: string;
  }

  function statusOf(app: TUIApp,): string {
    const probe = app as unknown as StatusProbe; // private field; no public accessor
    return probe.statusMessage;
  }

  /** Stub only the public provider route the health refresh uses. */
  function stubHealth(mode: "empty" | "offline",): void {
    setModelsFetch(
      (async () =>
        mode === "offline"
          ? { ok: false, error: new Error("offline",), status: 502, headers: new Headers(), }
          : { ok: true, data: { providers: [], }, status: 200, headers: new Headers(), }) as Parameters<
          typeof setModelsFetch
        >[0],
    );
  }

  beforeEach(() => {
    process.env.LOOP_LORE_STATE_DIR = mkdtempSync(join(tmpdir(), "ll-tui-first-run-",),);
    process.env.LOOP_LORE_INSTANCE = "first-run-test";
  },);

  afterEach(() => {
    if (savedStateDir === undefined) { delete process.env.LOOP_LORE_STATE_DIR; }
    else { process.env.LOOP_LORE_STATE_DIR = savedStateDir; }

    if (savedInstance === undefined) { delete process.env.LOOP_LORE_INSTANCE; }
    else { process.env.LOOP_LORE_INSTANCE = savedInstance; }
  },);

  it("keeps the ready hint visible in an 80-column bar", () => {
    const ready = firstRunStatus(true, "ready",);
    expect(ready.length,).toBeLessThanOrEqual(80,);
    expect(ready,).toContain("F7 settings",);
    expect(ready,).toContain("F8 admin",);
    expect(ready,).toContain("? help",);
  });

  it("paints a bounded starting state before the ready verdict", () => {
    const starting = firstRunStatus(true, "starting",);
    expect(starting.length,).toBeLessThanOrEqual(80,);
    expect(starting,).toContain("starting local server",);
    expect(starting,).toBe(SERVER_STARTING_STATUS,);
  });

  it("swaps the API base and settles from starting to ready", async () => {
    stubHealth("empty",);
    writeSessionToken("jwt-ready",);
    const app = trackApp(createTUIApp({
      startLocalServer: readyAutostart("http://127.0.0.1:4123",),
    },),);

    expect(statusOf(app,),).toContain("starting local server",);
    await until(() => statusOf(app,) === NO_PROVIDERS_STATUS);
    expect(API_BASE,).toBe("http://127.0.0.1:4123",);
  }, 15000,);

  it("degrades a timed-out boot to the unreachable hint", async () => {
    stubHealth("offline",);
    writeSessionToken("jwt-timeout",);
    const app = trackApp(createTUIApp({
      startLocalServer: async () => ({ state: "unavailable", }),
    },),);

    expect(statusOf(app,),).toContain("starting local server",);
    await until(() => statusOf(app,) === SERVER_UNREACHABLE_STATUS);
  }, 15000,);

  it("tells a fresh instance how to sign in", async () => {
    stubHealth("empty",);
    const app = trackApp(createTUIApp({ startLocalServer: readyAutostart(), },),);
    expect(statusOf(app,),).toContain("starting local server",);
    await until(() => statusOf(app,) === NOT_SIGNED_IN_STATUS);
  }, 15000,);

  it("names the next fix for an unreachable server and for no providers", async () => {
    writeSessionToken("jwt-first-run",);

    stubHealth("offline",);
    const offline = trackApp(createTUIApp({ startLocalServer: readyAutostart(), },),);
    await until(() => statusOf(offline,) === SERVER_UNREACHABLE_STATUS);

    stubHealth("empty",);
    const empty = trackApp(createTUIApp({ startLocalServer: readyAutostart(), },),);
    await until(() => statusOf(empty,) === NO_PROVIDERS_STATUS);
  }, 15000,);

  it("keeps config-load error visible and skips autostart", async () => {
    stubHealth("offline",);
    const savedCwd = process.cwd();
    const badDir = mkdtempSync(join(tmpdir(), "ll-tui-badcfg-",),);
    writeFileSync(join(badDir, "config.yaml",), "auth:\n  required: [\n", "utf8",);
    process.chdir(badDir,);
    let autostartCalled = false;
    try {
      const app = trackApp(createTUIApp({
        startLocalServer: async () => {
          autostartCalled = true;
          return { state: "unavailable", error: "should not run", };
        },
      },),);

      expect(statusOf(app,),).toContain("config:",);
      expect(statusOf(app,),).toContain("F7 Diagnostics",);
      expect(autostartCalled,).toBe(false,);
      await Promise.resolve();
      await Promise.resolve();
      expect(statusOf(app,),).toContain("F7 Diagnostics",);
      app.tui.stop();
    } finally {
      process.chdir(savedCwd,);
      rmSync(badDir, { recursive: true, force: true, },);
    }
  }, 15000,);

  it("builds a local diagnostics snapshot with config rows and runtime info", async () => {
    stubHealth("empty",);
    writeSessionToken("jwt-diagnostics",);
    const app = trackApp(createTUIApp({ startLocalServer: readyAutostart(), },),);
    const snapshot = (app as unknown as {
      getDiagnosticsSnapshot(): {
        apiBase: string;
        runtime: string;
        configFiles: readonly { label: string; exists: boolean }[];
      };
    }).getDiagnosticsSnapshot();

    expect(snapshot.apiBase,).toContain("http",);
    expect(snapshot.runtime.startsWith("bun ",),).toBe(true,);
    expect(snapshot.configFiles.some((file,) => file.label === "project config"),).toBe(true,);
  }, 15000,);
});

describe("TUI logging", () => {
  function stubHealth(): void {
    setModelsFetch(<T,>(): Promise<{ ok: true; data: T; status: 200; headers: Headers }> =>
      Promise.resolve({ ok: true, data: { providers: [], } as T, status: 200, headers: new Headers(), },)
    );
  }

  // The renderer owns the terminal. A log line written straight to it lands
  // between two frames and corrupts the paint, so the TUI logger keeps its
  // records in a file and carries no console transport at all.
  it("leaves the TUI logger with a file transport and no console transport", () => {
    stubHealth();
    trackApp(createTUIApp({ startLocalServer: readyAutostart(), },),);

    const logger = getLogger() as unknown as { transports: { name: string }[] };
    const names = logger.transports.map((transport,) => transport.name);

    expect(names,).not.toContain("console",);
    expect(names,).toContain("file",);
  });

  // The file transport is only useful if it writes WHERE the TUI says it
  // writes. The marker is unique per run, so a log file left over from an
  // earlier run cannot satisfy the assertion.
  it("writes the TUI's structured log to the TUI log path", async () => {
    stubHealth();
    trackApp(createTUIApp({ startLocalServer: readyAutostart(), },),);

    const marker = `tui log path probe ${Date.now()}-${Math.random()}`;
    const logger = getLogger();
    logger.warn(marker,);

    await logger.flush();

    const logPath = tuiLogPath();
    expect(dirname(logPath,),).toBe(join(resolveInstanceDir(), "logs",),);
    expect(existsSync(logPath,),).toBe(true,);
    expect(readFileSync(logPath, "utf8",),).toContain(marker,);
  });

  it("creates an empty TUI log file at startup without a log entry", () => {
    stubHealth();
    const scratch = join(import.meta.dir, "..", "..", ".tmp",);
    mkdirSync(scratch, { recursive: true, },);
    const stateDir = mkdtempSync(join(scratch, "tui-eager-log-",),);
    const savedStateDir = process.env.LOOP_LORE_STATE_DIR;
    const savedInstance = process.env.LOOP_LORE_INSTANCE;

    resetEffectiveServerBindForTests();
    try {
      process.env.LOOP_LORE_STATE_DIR = stateDir;
      process.env.LOOP_LORE_INSTANCE = "eager-log-test";
      const logPath = tuiLogPath();
      expect(existsSync(logPath,),).toBe(false,);

      trackApp(createTUIApp(),);

      expect(existsSync(logPath,),).toBe(true,);
      expect(readFileSync(logPath, "utf8",),).toBe("",);
    } finally {
      if (savedStateDir === undefined) { delete process.env.LOOP_LORE_STATE_DIR; }
      else { process.env.LOOP_LORE_STATE_DIR = savedStateDir; }

      if (savedInstance === undefined) { delete process.env.LOOP_LORE_INSTANCE; }
      else { process.env.LOOP_LORE_INSTANCE = savedInstance; }

      resetEffectiveServerBindForTests();
      // The bare createTUIApp() above registers the module readiness gate
      // (app.ts keeps it global); restore the no-op default so sibling files
      // in a shared-registry run do not await a boot that never resolves.
      setServerReadyGate();
      rmSync(stateDir, { recursive: true, force: true, },);
    }
  });

  // `createLogger` adopts the global root with `??=`: when a root already
  // exists it returns a fresh LoggerImpl that never becomes the root. This
  // seeds the root from elsewhere first — the shape of a TUI launched from a
  // process that logged during bootstrap.
  it("strips the console transport from a root logger it did not create", () => {
    stubHealth();
    const foreign = createLogger({ level: "error", },);
    setGlobalLogger(foreign,);
    const names = (): string[] =>
      (getLogger() as unknown as { transports: { name: string }[] })
        .transports.map((transport,) => transport.name);

    expect(names(),).toContain("console",);

    trackApp(createTUIApp({ startLocalServer: readyAutostart(), },),);

    expect(names(),).not.toContain("console",);
  });
});

describe("F9 search and F10 notifications overlays", () => {
  it("toggles search without letting typed q quit, and toggles notifications", () => {
    const { host, } = buildHost();
    bindGlobalKeys(host,);
    host.notifications.refresh = async (): Promise<void> => undefined;
    try {
      host.tui.injectDebugInput("\x1b[20~",); // F9
      expect(host.search.isVisible(),).toBe(true,);
      host.tui.setFocus(host.search,);
      expect(() => host.tui.injectDebugInput("q",)).not.toThrow();
      expect(host.search.query,).toBe("q",);
      host.tui.injectDebugInput("\x1b",);
      expect(host.search.isVisible(),).toBe(false,);

      host.tui.injectDebugInput("\x1b[21~",); // F10
      expect(host.notifications.isVisible(),).toBe(true,);
      expect(host.search.isVisible(),).toBe(false,);
      host.tui.injectDebugInput("\x1b[21~",);
      expect(host.notifications.isVisible(),).toBe(false,);
    } finally {
      host.tui.stop();
    }
  });

  it("honours a [tui].keymap override for a global action", () => {
    const { host, } = buildHost();
    setTuiKeymap({ search: "f12", },);
    bindGlobalKeys(host,);
    try {
      host.tui.injectDebugInput("\x1b[20~",); // F9 is overridden away
      expect(host.search.isVisible(),).toBe(false,);
      host.tui.injectDebugInput("\x1b[24~",); // F12 opens search
      expect(host.search.isVisible(),).toBe(true,);
    } finally {
      setTuiKeymap(undefined,);
      host.tui.stop();
    }
  });
});
