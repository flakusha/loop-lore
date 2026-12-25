// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Deferred PWA install prompt (W14).
 *
 * Captures the browser's `beforeinstallprompt` event so the shell can expose
 * one dismissible Install action instead of relying on the browser's automatic
 * mini-infobar. Unsupported browsers never fire the event, so the control stays
 * hidden. No notification-permission request or backend work.
 */
import { log as rootLog, } from "../alpine/logger";

const log = rootLog.child({ module: "pwa", },);

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

export interface InstallPromptUi {
  show(): void;
  hide(): void;
}

export interface InstallPromptController {
  handleBeforeInstallPrompt(event: Event,): void;
  handleAppInstalled(): void;
  install(): Promise<void>;
  dismiss(): void;
}

/**
 * State machine for the deferred install event: show only while a prompt is
 * held; consume the prompt at most once; clear on choice, appinstalled, or
 * dismissal.
 * @param ui
 * @returns {InstallPromptController}
 */
export function createInstallPromptController(ui: InstallPromptUi,): InstallPromptController {
  let deferred: BeforeInstallPromptEvent | null = null;

  const clear = (): void => {
    deferred = null;
    ui.hide();
  };

  return {
    handleBeforeInstallPrompt(event: Event,): void {
      // Suppress the browser's automatic mini-infobar; the shell action owns
      // the install affordance.
      event.preventDefault();
      deferred = event as BeforeInstallPromptEvent;
      ui.show();
    },

    handleAppInstalled(): void {
      clear();
    },

    async install(): Promise<void> {
      const promptEvent = deferred;
      if (!promptEvent) { return; }
      // A beforeinstallprompt event is single-use; clear before awaiting so
      // repeated clicks cannot call prompt() again on a spent event.
      clear();
      try {
        await promptEvent.prompt();
        const choice = await promptEvent.userChoice;
        log.debug("install prompt choice", {
          outcome: choice.outcome,
          platform: choice.platform,
        },);
      } catch (error) {
        log.warn("install prompt failed", {
          error: error instanceof Error ? error.message : String(error,),
        },);
      }
    },

    dismiss(): void {
      clear();
    },
  };
}

interface InstallPromptElementsDocument {
  getElementById(id: string,): Element | null;
}

interface InstallPromptEventTarget {
  addEventListener(type: string, listener: (event: Event,) => void,): void;
}

/**
 * Bind the shell's deferred Install control to beforeinstallprompt and
 * appinstalled. Safe to call without a DOM (unit tests, non-browser runtimes).
 * @param doc
 * @param target
 * @returns {void}
 */
export function initInstallPrompt(
  doc: InstallPromptElementsDocument | undefined = typeof document === "undefined"
    ? undefined
    : document,
  target: InstallPromptEventTarget | undefined = globalThis as unknown as InstallPromptEventTarget,
): void {
  if (!doc || typeof doc.getElementById !== "function") { return; }
  const host = doc.getElementById("pwa-install-host",);
  const installButton = doc.getElementById("pwa-install-button",);
  const dismissButton = doc.getElementById("pwa-install-dismiss",);
  if (!host || !installButton || !dismissButton) { return; }

  const hostElement = host as HTMLElement;
  const controller = createInstallPromptController({
    show: () => {
      hostElement.hidden = false;
    },
    hide: () => {
      hostElement.hidden = true;
    },
  },);

  target?.addEventListener("beforeinstallprompt", (event: Event,) => {
    controller.handleBeforeInstallPrompt(event,);
  },);

  target?.addEventListener("appinstalled", () => {
    controller.handleAppInstalled();
  },);

  installButton.addEventListener("click", () => {
    void controller.install();
  },);

  dismissButton.addEventListener("click", () => {
    controller.dismiss();
  },);
}
