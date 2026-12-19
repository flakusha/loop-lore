// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { createInstallPromptController, initInstallPrompt, } from "./install-prompt";

interface MockPromptEvent {
  preventDefaultCalls: number;
  promptCalls: number;
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
  preventDefault: () => void;
}

function makePromptEvent(
  outcome: "accepted" | "dismissed" = "accepted",
  promptImpl: () => Promise<void> = () => Promise.resolve(),
): MockPromptEvent {
  const event = {
    preventDefaultCalls: 0,
    promptCalls: 0,
    preventDefault() {
      this.preventDefaultCalls += 1;
    },
    prompt() {
      this.promptCalls += 1;
      return promptImpl();
    },
    userChoice: Promise.resolve({ outcome, platform: "web", },),
  };

  return event;
}

function makeUi() {
  return {
    shown: false,
    showCalls: 0,
    hideCalls: 0,
    show() {
      this.shown = true;
      this.showCalls += 1;
    },
    hide() {
      this.shown = false;
      this.hideCalls += 1;
    },
  };
}

function makeElement(hidden: boolean = true,) {
  const listeners = new Map<string, (() => void)[]>();
  return {
    hidden,
    listeners,
    addEventListener(type: string, listener: () => void,) {
      const list = listeners.get(type,) ?? [];
      list.push(listener,);
      listeners.set(type, list,);
    },
    click() {
      for (const listener of listeners.get("click",) ?? []) { listener(); }
    },
  };
}

function makeTarget() {
  const listeners = new Map<string, ((event: Event,) => void)[]>();
  return {
    listeners,
    addEventListener(type: string, listener: (event: Event,) => void,) {
      const list = listeners.get(type,) ?? [];
      list.push(listener,);
      listeners.set(type, list,);
    },
    dispatch(type: string, event: Event,) {
      for (const listener of listeners.get(type,) ?? []) { listener(event,); }
    },
  };
}

describe("createInstallPromptController", () => {
  test("stays hidden until beforeinstallprompt and suppresses the mini-infobar", () => {
    const ui = makeUi();
    const controller = createInstallPromptController(ui,);
    expect(ui.shown,).toBe(false,);
    expect(ui.showCalls,).toBe(0,);

    const event = makePromptEvent();
    controller.handleBeforeInstallPrompt(event as unknown as Event,);

    expect(event.preventDefaultCalls,).toBe(1,);
    expect(ui.shown,).toBe(true,);
    expect(ui.showCalls,).toBe(1,);
  });

  test("install calls prompt once and clears the deferred prompt", async () => {
    const ui = makeUi();
    const controller = createInstallPromptController(ui,);
    const event = makePromptEvent("accepted",);
    controller.handleBeforeInstallPrompt(event as unknown as Event,);

    await controller.install();
    expect(event.promptCalls,).toBe(1,);
    expect(ui.shown,).toBe(false,);
    expect(ui.hideCalls,).toBe(1,);

    await controller.install();
    expect(event.promptCalls,).toBe(1,);
  });

  test("repeated install clicks before user choice call prompt only once", async () => {
    const ui = makeUi();
    const controller = createInstallPromptController(ui,);
    const event = makePromptEvent("dismissed",);
    controller.handleBeforeInstallPrompt(event as unknown as Event,);

    await Promise.all([controller.install(), controller.install(),],);
    expect(event.promptCalls,).toBe(1,);
    expect(ui.shown,).toBe(false,);
  });

  test("appinstalled clears the deferred prompt and hides the action", async () => {
    const ui = makeUi();
    const controller = createInstallPromptController(ui,);
    const event = makePromptEvent();
    controller.handleBeforeInstallPrompt(event as unknown as Event,);

    controller.handleAppInstalled();
    expect(ui.shown,).toBe(false,);
    await controller.install();
    expect(event.promptCalls,).toBe(0,);
  });

  test("dismiss clears the deferred prompt and hides the action", async () => {
    const ui = makeUi();
    const controller = createInstallPromptController(ui,);
    const event = makePromptEvent();
    controller.handleBeforeInstallPrompt(event as unknown as Event,);

    controller.dismiss();
    expect(ui.shown,).toBe(false,);
    await controller.install();
    expect(event.promptCalls,).toBe(0,);
  });

  test("install prompt failures are non-fatal", async () => {
    const ui = makeUi();
    const controller = createInstallPromptController(ui,);
    const event = makePromptEvent("accepted", () => Promise.reject(new Error("denied",),),);
    controller.handleBeforeInstallPrompt(event as unknown as Event,);

    await controller.install();
    expect(ui.shown,).toBe(false,);
  });
});

describe("initInstallPrompt", () => {
  test("wires beforeinstallprompt, appinstalled, install and dismiss controls", async () => {
    const host = makeElement(true,);
    const installButton = makeElement(false,);
    const dismissButton = makeElement(false,);
    const doc = {
      getElementById: (id: string,) =>
        id === "pwa-install-host"
          ? host
          : id === "pwa-install-button"
          ? installButton
          : id === "pwa-install-dismiss"
          ? dismissButton
          : null,
    };

    const target = makeTarget();

    initInstallPrompt(
      doc as unknown as Parameters<typeof initInstallPrompt>[0],
      target as unknown as Parameters<typeof initInstallPrompt>[1],
    );

    expect(host.hidden,).toBe(true,);

    const event = makePromptEvent();
    target.dispatch("beforeinstallprompt", event as unknown as Event,);
    expect(event.preventDefaultCalls,).toBe(1,);
    expect(host.hidden,).toBe(false,);

    installButton.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(event.promptCalls,).toBe(1,);
    expect(host.hidden,).toBe(true,);

    const installedEvent = makePromptEvent();
    target.dispatch("beforeinstallprompt", installedEvent as unknown as Event,);
    expect(host.hidden,).toBe(false,);
    target.dispatch("appinstalled", new Event("appinstalled",),);
    expect(host.hidden,).toBe(true,);

    const dismissedEvent = makePromptEvent();
    target.dispatch("beforeinstallprompt", dismissedEvent as unknown as Event,);
    expect(host.hidden,).toBe(false,);
    dismissButton.click();
    expect(host.hidden,).toBe(true,);
    installButton.click();
    await Promise.resolve();
    expect(dismissedEvent.promptCalls,).toBe(0,);
  });

  test("is a no-op when the shell controls are absent", () => {
    const doc = { getElementById: () => null, };
    const target = makeTarget();
    expect(() =>
      initInstallPrompt(
        doc as unknown as Parameters<typeof initInstallPrompt>[0],
        target as unknown as Parameters<typeof initInstallPrompt>[1],
      )
    ).not.toThrow();

    expect(target.listeners.size,).toBe(0,);
  });
});
