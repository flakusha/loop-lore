// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 290
/**
 * TUI Global Keyboard Shortcuts (pi-tui)
 *
 * Every key the shell answers when no focused component claims it first.
 * Registered as one pi-tui input listener on the engine; pi-tui dispatches
 * focused-component keys BEFORE this listener (after an optional
 * `capturesInput` preflight), so a text field typing `q` never quits and the
 * chat picker's create prompt can swallow its own Escape.
 */

import { getLogger, } from "../logger";
import type { AdminStatusOverlay, } from "./admin-status-overlay";
import type { AssetView, } from "./asset-view";
import type { BattleLogOverlay, } from "./battle-log-overlay";
import type { ChatWidget, } from "./chat";
import type { ChatPicker, } from "./chat-picker";
import type { ClaimSoloOverlay, } from "./claim-solo-overlay";
import type { HarnessView, } from "./harness";
import type { HelpOverlay, } from "./help-overlay";
import { tuiT, } from "./i18n";
import type { LoginOverlay, } from "./login-overlay";
import type { ModelsOverlay, } from "./models-overlay";
import type { NotificationsOverlay, } from "./notifications-overlay";
import { type KeyId, matchesKey, type TUI, } from "./pi";
import type { SearchOverlay, } from "./search-overlay";
import type { SettingsOverlay, } from "./settings-overlay";
import type { UserKeysOverlay, } from "./user-keys-overlay";

let keymapOverrides: Readonly<Record<string, KeyId>> = {};

/** Apply `[tui].keymap` overrides for global actions (env/default keys stay intact). */
export function setTuiKeymap(overrides?: Readonly<Record<string, string>>,): void {
  keymapOverrides = (overrides ?? {}) as Readonly<Record<string, KeyId>>;
}

/** Resolve a global action's key descriptor, falling back to the shipped binding. */
function keyFor(action: string, fallback: KeyId,): KeyId {
  return keymapOverrides[action] ?? fallback;
}

/** The slice of `TUIApp` the bindings need. */
export interface KeyBindingHost {
  tui: TUI;
  chat: ChatWidget;
  assets: AssetView;
  battleLog: BattleLogOverlay;
  chatPicker: ChatPicker;
  harness: HarnessView;
  help: HelpOverlay;
  models: ModelsOverlay;
  settings: SettingsOverlay;
  admin: AdminStatusOverlay;
  login: LoginOverlay;
  claimSolo: ClaimSoloOverlay;
  userKeys: UserKeysOverlay;
  search: SearchOverlay;
  notifications: NotificationsOverlay;
  /** True while a text field is reading (chat input or picker prompt): `q`
   *  is ordinary text there and must not quit. */
  isTyping(): boolean;
  updateStatus(msg: string,): void;
  refreshProviderHealth(): void;
  shutdown(): never;
}

/** What an exclusive full-screen overlay must offer to be closable in a chain. */
export interface FullScreenOverlay {
  isVisible(): boolean;
  /** Close if open, reporting whether it was. */
  dismiss(): boolean;
}

/**
 * Bind the shell's global shortcuts on `host.tui`.
 *
 * @param host - the app shell
 * @returns the unsubscribe for tests
 */
export function bindGlobalKeys(host: KeyBindingHost,): () => void {
  const {
    chat,
    chatPicker,
    models,
    harness,
    help,
    assets,
    battleLog,
    tui,
    settings,
    admin,
    login,
    claimSolo,
    userKeys,
    search,
    notifications,
  } = host;

  /**
   * Close every full-screen overlay except `keep`.
   *
   * Two of them open at once used to leave the keyboard on the one underneath;
   * only the asset sidebar is left alone — it is not full-screen and does not
   * take the keyboard.
   */
  const closeOtherOverlays = (keep: FullScreenOverlay,): void => {
    for (
      const overlay of [
        chatPicker,
        harness,
        help,
        models,
        settings,
        admin,
        login,
        claimSolo,
        userKeys,
        battleLog,
        search,
        notifications,
      ]
    ) {
      if (overlay !== keep) { overlay.dismiss(); }
    }
  };

  const overlayOpen = (): boolean =>
    chatPicker.isVisible() || harness.isVisible() || help.isVisible() || models.isVisible() ||
    settings.isVisible() || admin.isVisible() || login.isVisible() || claimSolo.isVisible() || userKeys.isVisible() ||
    battleLog.isVisible() || search.isVisible() || notifications.isVisible();

  /** `?` and F4 toggle the full key map. */
  const toggleHelp = (): void => {
    if (help.isVisible()) {
      help.hide();
      chat.focusInput();
    } else {
      closeOtherOverlays(help,);
      help.show();
    }
  };

  // An open overlay swallows the key: Esc/q/Ctrl+C closes it rather than
  // killing the process. With nothing open, the key quits as before. Every
  // overlay has a `dismiss()` so this chain cannot drift out of sync with the
  // toggles. `q` is exempt while a text field is typing (see isTyping).
  let quitArmedUntil = 0;
  const CTRL_C_QUIT_WINDOW_MS = 2000;

  const shutdown = (): never => {
    if (chat.isSending) { void chat.cancelSend(); }
    return host.shutdown();
  };

  const quitOrDismiss = (key: "escape" | "ctrl+c" | "q",): void => {
    if (
      login.dismiss() || claimSolo.dismiss() || userKeys.dismiss() || settings.dismiss() || admin.dismiss() ||
      chatPicker.dismiss() || models.dismiss() || harness.dismiss() || help.dismiss() ||
      battleLog.dismiss() || search.dismiss() || notifications.dismiss()
    ) {
      quitArmedUntil = 0;
      chat.focusInput();
      return;
    }

    if ((key === "escape" || key === "ctrl+c") && chat.isSending) {
      quitArmedUntil = 0;
      void chat.cancelSend();
      host.updateStatus("cancelling...",);
      return;
    }

    if (key === "ctrl+c") {
      const now = Date.now();
      if (now <= quitArmedUntil) {
        quitArmedUntil = 0;
        shutdown();
      } else {
        quitArmedUntil = now + CTRL_C_QUIT_WINDOW_MS;
        host.updateStatus("Press Ctrl+C again to quit",);
      }

      return;
    }

    quitArmedUntil = 0;
    shutdown();
  };

  return tui.addInputListener((data,) => {
    const ctrlC = matchesKey(data, "ctrl+c",);
    if (!ctrlC) { quitArmedUntil = 0; }

    if (matchesKey(data, "escape",)) {
      quitOrDismiss("escape",);
      return { consume: true, };
    }

    if (ctrlC) {
      quitOrDismiss("ctrl+c",);
      return { consume: true, };
    }

    if (data === "q" && !host.isTyping()) {
      quitOrDismiss("q",);
      return { consume: true, };
    }

    // ? / F4 - open the full key map; a help key, never a quit key.
    if ((data === "?" && !host.isTyping()) || matchesKey(data, "f4",)) {
      toggleHelp();
      return { consume: true, };
    }

    // b - open the battle result log when one is remembered and nothing else
    // owns the keyboard; while a text field reads it is ordinary text.
    if (data === "b" && !host.isTyping() && !overlayOpen() && battleLog.hasEntries()) {
      battleLog.show();
      return { consume: true, };
    }

    // F1 - toggle the chat picker. F2/F3 are the asset/harness toggles, F5 is refresh.
    if (matchesKey(data, keyFor("chatPicker", "f1",),)) {
      if (chatPicker.isVisible()) {
        chatPicker.hide();
        chat.focusInput();
      } else {
        closeOtherOverlays(chatPicker,);
        chatPicker.show();
      }

      return { consume: true, };
    }

    // F2 - toggle asset sidebar
    if (matchesKey(data, keyFor("assets", "f2",),)) {
      if (overlayOpen()) { return undefined; }
      assets.toggle();
      host.updateStatus(tuiT(assets.isVisible() ? "tui.assetsVisible" : "tui.assetsHidden",),);
      return { consume: true, };
    }

    // F3 - toggle harness view; refresh on every open
    if (matchesKey(data, keyFor("harness", "f3",),)) {
      if (harness.isVisible()) {
        harness.hide();
        chat.focusInput();
      } else {
        closeOtherOverlays(harness,);
        harness.show();
        void harness.refresh();
      }

      host.updateStatus(tuiT(harness.isVisible() ? "tui.harnessVisible" : "tui.harnessHidden",),);
      return { consume: true, };
    }

    // F6 - toggle the models overlay; F5 is refresh, so F6 is the next free key.
    if (matchesKey(data, keyFor("models", "f6",),)) {
      if (models.isVisible()) {
        models.hide();
        chat.focusInput();
      } else {
        closeOtherOverlays(models,);
        models.show();
      }

      return { consume: true, };
    }

    // F7 - toggle settings; F8 - toggle the read-only admin dashboard.
    if (matchesKey(data, keyFor("settings", "f7",),)) {
      if (settings.isVisible()) {
        settings.hide();
        chat.focusInput();
      } else {
        closeOtherOverlays(settings,);
        settings.show();
      }

      return { consume: true, };
    }

    if (matchesKey(data, keyFor("admin", "f8",),)) {
      if (admin.isVisible()) {
        admin.hide();
        chat.focusInput();
      } else {
        closeOtherOverlays(admin,);
        admin.show();
      }

      return { consume: true, };
    }

    // F9 - cross-surface search; F10 - notifications.
    if (matchesKey(data, keyFor("search", "f9",),)) {
      if (search.isVisible()) {
        search.hide();
        chat.focusInput();
      } else {
        closeOtherOverlays(search,);
        search.show();
      }

      return { consume: true, };
    }

    if (matchesKey(data, keyFor("notifications", "f10",),)) {
      if (notifications.isVisible()) {
        notifications.hide();
        chat.focusInput();
      } else {
        closeOtherOverlays(notifications,);
        notifications.show();
      }

      return { consume: true, };
    }

    // F5 - refresh current chat messages + provider health
    if (matchesKey(data, keyFor("refresh", "f5",),)) {
      if (overlayOpen()) { return undefined; }
      // Health is a second, independent thing F5 refreshes; a chat with no id
      // still gets fresh provider state.
      host.refreshProviderHealth();
      void (async () => {
        const chatId = chat.getChatId();
        if (chatId) {
          host.updateStatus("refreshing messages...",);
          try {
            await chat.loadMessages();
            host.updateStatus(`chat: ${chatId.slice(0, 8,)}...`,);
          } catch (error: unknown) {
            getLogger()
              .child({ module: "tui", },)
              .error(
                "loadMessages failed",
                error instanceof Error ? error : new Error(String(error,),),
              );

            host.updateStatus("load failed",);
          }
        } else {
          host.updateStatus("no active chat",);
        }
      })();

      return { consume: true, };
    }

    // Ctrl+L - re-probe the terminal appearance (terminals without Mode 2031
    // never report a mid-session dark/light flip) and clear the display.
    if (matchesKey(data, "ctrl+l",)) {
      host.tui.terminal.refreshAppearance?.();
      chat.clearMessages();
      host.updateStatus("display cleared",);
      return { consume: true, };
    }

    // Tab: chat completion cycling / input <-> transcript focus switch. An
    // overlay on top owns the keyboard, so Tab passes through untouched.
    if (data === "\t" || matchesKey(data, "tab",)) {
      if (overlayOpen()) { return undefined; }
      chat.handleTab();
      return { consume: true, };
    }

    // Asset sidebar navigation mirrors the old screen-level Left/Right/Enter
    // bindings: they act while the sidebar is visible and no text field is
    // reading and no overlay is stacked on top.
    if (!overlayOpen() && assets.isVisible() && !host.isTyping()) {
      if (matchesKey(data, "left",) || matchesKey(data, "right",) || matchesKey(data, "enter",)) {
        assets.handleInput(data,);
        return { consume: true, };
      }
    }

    return undefined;
  },);
}
