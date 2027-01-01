// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { previewEscapeState, } from "./preview-escape";

interface EscapeHost {
  addEventListener(type: string, fn: (e: { key: string },) => void,): void;
  removeEventListener(type: string, fn: (e: { key: string },) => void,): void;
  querySelector(selector: string,): { classList: { remove(name: string,): void } } | null;
}

function makeHost(options: { modalPresent?: boolean } = {},) {
  const modalPresent = options.modalPresent ?? true;
  let open = true;
  const listeners = new Set<(e: { key: string },) => void>();
  const removedClasses: string[] = [];
  const host: EscapeHost = {
    addEventListener: (_type, fn,) => {
      listeners.add(fn,);
    },
    removeEventListener: (_type, fn,) => {
      listeners.delete(fn,);
    },
    querySelector: (selector,) => {
      if (!modalPresent || selector !== "#preview-modal") { return null; }
      return {
        classList: {
          remove: (name: string,) => {
            removedClasses.push(name,);
            open = false;
          },
        },
      };
    },
  };

  return {
    host,
    listeners,
    removedClasses,
    isOpen: () => open,
    dispatch: (key: string,) => {
      for (const fn of [...listeners,]) { fn({ key, },); }
    },
  };
}

function makeTrigger() {
  let focuses = 0;
  return {
    trigger: {
      focus: () => {
        focuses++;
      },
    },
    focuses: () => focuses,
  };
}

describe("previewEscapeState", () => {
  test("Escape closes the modal, detaches the listener, and restores focus", () => {
    const state = previewEscapeState();
    const { host, listeners, removedClasses, isOpen, dispatch, } = makeHost();
    const { trigger, focuses, } = makeTrigger();

    state.arm(trigger, host,);
    expect(listeners.size,).toBe(1,);

    // Other keys leave the modal and its listener untouched.
    dispatch("Enter",);
    expect(isOpen(),).toBe(true,);
    expect(listeners.size,).toBe(1,);
    expect(focuses(),).toBe(0,);

    dispatch("Escape",);
    expect(removedClasses,).toEqual(["open",],);
    expect(isOpen(),).toBe(false,);
    expect(listeners.size,).toBe(0,);
    expect(focuses(),).toBe(1,);
  });

  test("Escape still detaches and restores focus when the modal element is absent", () => {
    const state = previewEscapeState();
    const { host, listeners, removedClasses, dispatch, } = makeHost({ modalPresent: false, },);
    const { trigger, focuses, } = makeTrigger();

    state.arm(trigger, host,);
    dispatch("Escape",);

    expect(removedClasses,).toEqual([],);
    expect(listeners.size,).toBe(0,);
    expect(focuses(),).toBe(1,);
  });

  test("Escape closes the modal when there is no opening trigger", () => {
    const state = previewEscapeState();
    const { host, listeners, removedClasses, isOpen, dispatch, } = makeHost();

    state.arm(null, host,);
    dispatch("Escape",);

    expect(isOpen(),).toBe(false,);
    expect(removedClasses,).toEqual(["open",],);
    expect(listeners.size,).toBe(0,);
  });

  test("re-arming detaches the previous listener and uses the latest trigger", () => {
    const state = previewEscapeState();
    const first = makeHost();
    const second = makeHost();
    const firstTrigger = makeTrigger();
    const secondTrigger = makeTrigger();

    state.arm(firstTrigger.trigger, first.host,);
    state.arm(secondTrigger.trigger, second.host,);

    expect(first.listeners.size,).toBe(0,);
    expect(second.listeners.size,).toBe(1,);

    // The first host's handler is gone, so dispatching there has no effect.
    first.dispatch("Escape",);
    expect(first.isOpen(),).toBe(true,);
    expect(firstTrigger.focuses(),).toBe(0,);

    second.dispatch("Escape",);
    expect(second.isOpen(),).toBe(false,);
    expect(secondTrigger.focuses(),).toBe(1,);
    expect(firstTrigger.focuses(),).toBe(0,);
    expect(second.listeners.size,).toBe(0,);
  });
});
