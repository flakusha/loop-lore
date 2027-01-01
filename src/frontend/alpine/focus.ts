// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 312

/**
 * Focus Management
 *
 * Utilities for keyboard navigation and focus management.
 * Provides WCAG 2.1 compliant focus handling for interactive elements.
 * @param container
 * @returns the first focusable element inside the container, or null if none found.
 */
import { $, asHTMLElement, eventTarget, } from "../dom";

export function getFirstFocusable(container: Element,): HTMLElement | null {
  const focusables = container.querySelectorAll<HTMLElement>(
    'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"]), [role="button"], [role="link"]',
  );

  return focusables[0] ?? null;
}

/**
 * Get the last focusable element within a container.
 * @param container
 * @returns {HTMLElement | null}
 */
export function getLastFocusable(container: Element,): HTMLElement | null {
  const focusables = container.querySelectorAll<HTMLElement>(
    'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"]), [role="button"], [role="link"]',
  );

  return focusables[focusables.length - 1] ?? null;
}

/**
 * Trap focus within a container (for modals, dialogs).
 * Returns a cleanup function to remove event listeners.
 * @param container
 * @returns {() => void}
 */
export function trapFocus(container: Element,): () => void {
  const handleKeyDown = (e: Event,) => {
    // Duck-type key/shiftKey: real KeyboardEvents carry them, and the fake
    // DOM in unit tests (no KeyboardEvent global) fires plain objects.
    const keyEvent = e as KeyboardEvent;
    if (keyEvent.key !== "Tab") { return; }

    const target = eventTarget(e,);
    if (!target || !container.contains(target,)) { return; }

    // Recompute per keypress: modal content is often rendered or fetched
    // after activation, so a snapshot taken here would trap against stale
    // (possibly removed) boundary elements.
    const first = getFirstFocusable(container,);
    const last = getLastFocusable(container,);
    if (!first || !last) { return; }

    if (keyEvent.shiftKey) {
      // Shift + Tab: move backward
      if (target === first) {
        e.preventDefault();
        last.focus();
      }
    } else {
      // Tab: move forward
      if (target === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  container.addEventListener("keydown", handleKeyDown,);

  return () => {
    container.removeEventListener("keydown", handleKeyDown,);
  };
}

/**
 * Focus the first element that matches a selector.
 * Useful for focusing the message input or search field.
 * @param selector
 * @returns {void}
 */
export function focusFirst(selector: string,): void {
  const element = $<HTMLElement>(selector,);
  if (element && typeof element.focus === "function") {
    element.focus();
  }
}

/**
 * Focus the skip-to-content link for keyboard users.
 * Skips to the main content area.
 * @returns {void}
 */
export function focusSkipToContent(): void {
  const skipLink = $<HTMLAnchorElement>(".skip-to-content",);
  if (skipLink) {
    skipLink.focus();
  }
}

/**
 * Focus the main content area.
 * Used after page transitions or modal closes.
 * @returns {void}
 */
export function focusMainContent(): void {
  const main = $<HTMLElement>('[role="main"], #app-root',);
  if (main) {
    main.setAttribute("tabindex", "-1",);
    main.focus();
  }
}

/**
 * Set focus to an element by ID.
 * @param id
 * @returns {void}
 */
export function focusById(id: string,): void {
  const element = $<HTMLElement>(`#${id}`,);
  element?.focus();
}

/**
 * Ensure focus is visible for keyboard navigation.
 * Removes outline-none classes and adds focus-visible styles.
 * @param element
 * @returns {void}
 */
export function ensureVisibleFocus(element: HTMLElement,): void {
  element.classList.remove("focus-hidden",);
  element.classList.add("focus-visible",);
}

/**
 * Check if an element is currently visible in the viewport.
 * @param element
 * @returns {boolean}
 */
export function isInViewport(element: Element,): boolean {
  const rect = element.getBoundingClientRect();
  return (
    rect.top >= 0 &&
    rect.left >= 0 &&
    rect.bottom <= (window.innerHeight || document.documentElement.clientHeight) &&
    rect.right <= (window.innerWidth || document.documentElement.clientWidth)
  );
}

/**
 * Scroll an element into view and focus it.
 * @param element
 * @param offset
 * @returns {void}
 */
export function focusIntoView(element: HTMLElement, offset = 0,): void {
  element.scrollIntoView({ block: "center", inline: "center", },);
  if (offset !== 0) {
    window.scrollBy(0, offset,);
  }

  if (isInViewport(element,)) {
    element.focus();
  }
}

/**
 * Create a portal for moving focus between windows/iframes.
 * Stores the previously focused element and restores it on close.
 */
export class FocusPortal {
  private previousActiveElement: HTMLElement | null = null;

  /**
   * @param container
   */
  enter(container: Element,): void {
    this.previousActiveElement = asHTMLElement(document.activeElement,);
    const first = getFirstFocusable(container,);
    if (first) {
      first.focus();
    }
  }

  /** */
  /**
   * @returns {void}
   */
  exit(): void {
    if (this.previousActiveElement) {
      this.previousActiveElement.focus();
    }

    this.previousActiveElement = null;
  }
}

// Global keyboard navigation helpers
let escapeKeyHandler: (() => void) | null = null;
let activeTrapClose: (() => void) | null = null;

function registerTrapClose(close: () => void,): () => void {
  activeTrapClose = close;
  return () => {
    if (activeTrapClose === close) {
      activeTrapClose = null;
    }
  };
}

/**
 * Register an escape key handler for closing modals/sidebars.
 * Returns a function to unregister the handler.
 * @param handler
 * @returns {() => void}
 */
export function onEscapeKey(handler: () => void,): () => void {
  escapeKeyHandler = handler;
  return () => {
    if (escapeKeyHandler === handler) {
      escapeKeyHandler = null;
    }
  };
}

/**
 * Handle escape key for keyboard navigation.
 * Closes sidebar if open, or calls registered escape handler.
 * @returns {void}
 */
export function handleEscapeKey(): void {
  const sidebar = document.querySelector("#layout-sidebar",);
  if (sidebar?.classList.contains("open",)) {
    globalThis.closeSidebar?.();
    return;
  }

  if (activeTrapClose) {
    activeTrapClose();
    return;
  }

  if (escapeKeyHandler) {
    escapeKeyHandler();
  }
}

// Global focus-trap directives (x-trap / x-trap-return) for modal dialogs.
type TrapEvaluate = (expression: string,) => unknown;
type TrapEvaluateLater = (expression: string,) => (callback: (value: unknown,) => void,) => void;

export interface FocusDirectiveUtilities {
  effect: (callback: () => void,) => void;
  cleanup: (callback: () => void,) => void;
  evaluate: TrapEvaluate;
  evaluateLater: TrapEvaluateLater;
}

type FocusDirectiveHandler = (
  el: HTMLElement,
  binding: { expression?: string },
  utilities: FocusDirectiveUtilities,
) => void;

export interface FocusDirectiveRegistry {
  directive(name: string, handler: FocusDirectiveHandler,): void;
}

const trapReturnTargets = new WeakMap<HTMLElement, HTMLElement | null>();
const trapCloseExpressions = new WeakMap<HTMLElement, string>();
/**
 * Register the x-trap, x-trap-return and x-trap-close Alpine directives.
 * x-trap: `<div x-trap="showModal">` traps Tab focus while the expression is
 * truthy, closes on Escape, and restores focus to the trigger.
 * x-trap-return: `<div x-trap-return="#modal-trigger">` names the element to
 * focus when the trap closes; defaults to the element active before opening.
 * x-trap-close: `<div x-trap-close="closeModal">` closes the trap on Escape by
 * evaluating this expression instead of assigning `<open expression> = false`.
 * A bare method reference is invoked when it evaluates to a function, so the
 * open expression may be read-only (`mergeFor !== null`). Declare it before
 * x-trap: Alpine initialises directives in attribute order.
 * @param alpine - Alpine registry (globalThis.Alpine in the browser)
 */
export function registerFocusDirectives(alpine: FocusDirectiveRegistry,): void {
  alpine.directive("trap-return", (el, binding,) => {
    const raw = binding.expression?.trim() ?? "";
    const selector = raw.replace(/^['"]|['"]$/g, "",);
    const target = selector ? document.querySelector<HTMLElement>(selector,) : null;
    trapReturnTargets.set(el, target,);
  },);

  alpine.directive("trap-close", (el, binding,) => {
    const expression = binding.expression?.trim() ?? "";
    if (expression) { trapCloseExpressions.set(el, expression,); }
  },);

  const trapDirective: FocusDirectiveHandler = (el, binding, utilities,) => {
    if (!trapCloseExpressions.has(el,) && el.hasAttribute("x-trap-close",)) {
      console.warn(
        "[focus] x-trap-close was not registered before x-trap initialized: declare x-trap-close before x-trap (Alpine initialises directives in attribute order).",
      );
    }

    const expression = binding.expression?.trim() ?? "";
    const evaluateOpen = utilities.evaluateLater(expression || "false",);
    let cleanupTrap: (() => void) | null = null;
    let unregisterClose: (() => void) | null = null;
    let returnTarget: HTMLElement | null = null;
    let active = false;

    const deactivate = (restoreFocus: boolean,) => {
      if (!active) { return; }
      active = false;
      cleanupTrap?.();
      cleanupTrap = null;
      unregisterClose?.();
      unregisterClose = null;
      const target = returnTarget;
      returnTarget = null;
      if (restoreFocus) { target?.focus(); }
    };

    const close = () => {
      deactivate(true,);
      const closeExpression = trapCloseExpressions.get(el,);
      if (closeExpression) {
        const result = utilities.evaluate(closeExpression,);
        if (typeof result === "function") { (result as () => void)(); }
        return;
      }

      if (expression) { utilities.evaluate(`${expression} = false`,); }
    };

    const activate = () => {
      if (active) { return; }
      active = true;
      const explicit = trapReturnTargets.get(el,);
      const activeElement = document.activeElement as HTMLElement | null;
      returnTarget = explicit ?? activeElement;
      cleanupTrap = trapFocus(el,);
      getFirstFocusable(el,)?.focus();
      unregisterClose = registerTrapClose(close,);
    };

    utilities.effect(() => {
      evaluateOpen((value,) => {
        if (value) {
          activate();
        } else {
          deactivate(true,);
        }
      },);
    },);

    utilities.cleanup(() => deactivate(true,));
  };

  alpine.directive("trap", trapDirective,);
}

// Auto-register escape key listener if not already done
if (typeof window !== "undefined" && !globalThis.__escapeKeyListenerRegistered) {
  globalThis.__escapeKeyListenerRegistered = true;
  document.addEventListener("keydown", (e: KeyboardEvent,) => {
    if (e.key === "Escape") {
      handleEscapeKey();
    }
  },);
}
