// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 280
// Single Alpine component (state + poll + teardown); drawing helpers already split into ./draw.

/**
 * 2D Game Canvas — Alpine component rendering the chat's latest extracted
 * game state (see docs/spec/game-canvas.md §Canvas Rendering Rules).
 *
 * Registered on globalThis (NOT Alpine.data) so x-data="gameCanvas()"
 * resolves, mirroring src/frontend/alpine/chat/index.ts. Drawing helpers
 * live in ./draw (pure functions over a 2D context).
 */

import { safeResponseJson, } from "../../../utils";
import { apiFetch, } from "../htmx";
import { activeChatId, } from "../story-state/derived";
import { drawPlaceholder, drawScene, type GameCanvasEntity, type GameStateBody, } from "./draw";

const POLL_INTERVAL_MS = 15_000;
const MIN_CELL = 16;
const MAX_CELL = 48;
const MAX_RENDER_CELLS = 64;

/** Canvas-root selector — teardown is scoped to these, never whole chat scopes. */
export const GAME_CANVAS_ROOT_SELECTOR = "[x-data='gameCanvas()']";
/** Alpine component state shape for the game canvas partial. */
export interface GameCanvasComponent {
  chatId: string | null;
  gameState: GameStateBody | null;
  analysis: GameStateBody["analysis"] | null;
  selected: GameCanvasEntity | null;
  loading: boolean;
  error: string | null;
  init(): Promise<void>;
  destroy(): void;
  refresh(): Promise<void>;
  onCanvasClick(event: MouseEvent,): void;
  /** Locate the canvas element (raw closure scope has no Alpine $refs proxy). */
  _canvas(): HTMLCanvasElement | null;
  /** Redraw the canvas from the current gameState (private render pass). */
  _draw(): void;
  /** Cell size: floor(container width / grid width) clamped to 16–48 px. */
  _cellSize(canvas: HTMLCanvasElement,): number;
}

(globalThis as unknown as Record<string, unknown>).gameCanvas = function(): GameCanvasComponent {
  // Interval + visibilitychange listener handles, closed over so destroy()
  // can tear both down deterministically.
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let onVisibility: (() => void) | null = null;
  // htmx-swap self-teardown handle (chat-panels.ts pattern): the canvas
  // partial is replaced without an Alpine teardown hook, so the component
  // watches its own element and destroys itself once the swap drops it.
  let detachObserver: MutationObserver | null = null;
  // `root` is the Alpine $el captured at init — a global querySelector
  // would draw into a swapped-in canvas.
  let root: HTMLElement | null = null;
  let destroyed = false;
  // One observer at a time: the container is replaced on htmx swaps, so
  // re-observing swaps the target instead of stacking observers.
  let resizeObserver: ResizeObserver | null = null;
  let observedTarget: Element | null = null;
  /** Current device pixel ratio (1 when the browser reports none). */
  const currentDpr = (): number => {
    const dpr = globalThis.devicePixelRatio;
    return typeof dpr === "number" && dpr > 0 ? dpr : 1;
  };

  /** Border widths of the canvas (zero outside a browser). */
  const canvasBorders = (canvas: HTMLCanvasElement,): { left: number; right: number; top: number } => {
    const computed = globalThis.getComputedStyle?.(canvas,);
    if (!computed) { return { left: 0, right: 0, top: 0, }; }
    return {
      left: Number.parseFloat(computed.borderLeftWidth,) || 0,
      right: Number.parseFloat(computed.borderRightWidth,) || 0,
      top: Number.parseFloat(computed.borderTopWidth,) || 0,
    };
  };

  /**
   * CSS width the grid may occupy: the chat column minus the canvas border
   * (the canvas is content-box sized, so the border sits outside the grid).
   */
  const containerWidth = (canvas: HTMLCanvasElement,): number => {
    const parentWidth = canvas.parentElement?.clientWidth;
    const rootWidth = root?.clientWidth;
    const available = typeof parentWidth === "number" && parentWidth > 0
      ? parentWidth
      : typeof rootWidth === "number" && rootWidth > 0
      ? rootWidth
      : canvas.clientWidth;

    const borders = canvasBorders(canvas,);
    return Math.max(1, available - borders.left - borders.right,);
  };

  /** Redraw when the container size changes (viewport resize). */
  const observeResize = (target: Element,): void => {
    if (observedTarget === target && resizeObserver) { return; }
    resizeObserver?.disconnect();
    observedTarget = target;
    // Absent in non-browser runtimes - the component still draws, just
    // without resize-triggered redraws.
    const Observer = globalThis.ResizeObserver;
    if (!Observer) { return; }
    resizeObserver = new Observer(() => {
      if (destroyed) { return; }
      component._draw();
    },);

    resizeObserver.observe(target,);
  };

  const component: GameCanvasComponent = {
    chatId: null,
    gameState: null,
    analysis: null,
    selected: null,
    loading: false,
    error: null,

    /**
     * @returns {Promise<void>}
     */
    init(): Promise<void> {
      destroyed = false;
      // Alpine injects $el on the component proxy; raw callers have no magic.
      const alpineThis = this as unknown as { $el?: HTMLElement };
      root = alpineThis.$el ?? null;

      onVisibility = () => {
        if (document.visibilityState === "visible") {
          void component.refresh();
        }
      };

      document.addEventListener("visibilitychange", onVisibility,);
      pollTimer = globalThis.setInterval(() => {
        if (document.visibilityState === "visible") {
          void component.refresh();
        }
      }, POLL_INTERVAL_MS,);

      // Nothing calls destroy() when an htmx swap replaces the partial (the
      // VN renderer leans on the chat lifecycle for the same reason), so the
      // component watches its own canvas like chat-panels watches its root:
      // once the element leaves the document the poll loop is dropped.
      const el = component._canvas();
      if (el && detachObserver === null) {
        detachObserver = new MutationObserver(() => {
          if (!document.contains(el,)) { component.destroy(); }
        },);

        detachObserver.observe(document.body, { childList: true, subtree: true, },);
      }

      return component.refresh();
    },

    /**
     * @returns {void}
     */
    destroy(): void {
      destroyed = true;
      root = null;
      resizeObserver?.disconnect();
      resizeObserver = null;
      observedTarget = null;
      if (pollTimer !== null) {
        globalThis.clearInterval(pollTimer,);
        pollTimer = null;
      }

      if (onVisibility) {
        document.removeEventListener("visibilitychange", onVisibility,);
        onVisibility = null;
      }

      if (detachObserver !== null) {
        detachObserver.disconnect();
        detachObserver = null;
      }
    },

    /**
     * @returns {Promise<void>}
     */
    async refresh(): Promise<void> {
      if (destroyed) { return; }
      const chatId = activeChatId();
      if (!chatId) { return; }
      component.chatId = chatId;
      component.loading = true;
      component.error = null;
      try {
        const res = await apiFetch(`/api/v1/chats/${chatId}/game-state`, {
          headers: { Accept: "application/json", },
        },);

        if (destroyed) { return; }

        if (res.status === 404) {
          // No state yet for this chat — placeholder, not an error banner.
          component.gameState = null;
          component.analysis = null;
          component.selected = null;
        } else if (!res.ok) {
          component.error = `Game state load failed (${String(res.status,)})`;
        } else {
          const payload = await safeResponseJson(res,) as GameStateBody;
          if (payload === null) {
            throw new Error("Malformed JSON response",);
          }

          component.gameState = payload;
          component.analysis = payload.analysis ?? null;
          // Drop a stale selection if the entity vanished from the new state.
          if (component.selected && !payload.state.entities.some((e,) => e.id === component.selected?.id)) {
            component.selected = null;
          }
        }
      } catch (error) {
        component.error = error instanceof Error ? error.message : String(error,);
      } finally {
        if (!destroyed) {
          component.loading = false;
          component._draw();
        }
      }
    },

    /**
     * @param {MouseEvent} event
     * @returns {void}
     */
    onCanvasClick(event: MouseEvent,): void {
      const state = component.gameState;
      if (!state) { return; }
      const canvas = component._canvas();
      if (!canvas) { return; }
      const rect = canvas.getBoundingClientRect();
      const cell = component._cellSize(canvas,);
      // Clamp to the same rendered bounds as _draw (grid clamped at 64 cells).
      const cols = Math.min(state.state.grid.width, MAX_RENDER_CELLS,);
      const rows = Math.min(state.state.grid.height, MAX_RENDER_CELLS,);
      const borders = canvasBorders(canvas,);
      // The canvas may be CSS-scaled (max-width: 100%); map the click into
      // the drawn CSS-pixel space before measuring the distance to a token.
      const contentWidth = canvas.clientWidth || rect.width;
      const contentHeight = canvas.clientHeight || rect.height;
      const scaleX = contentWidth > 0 ? (cols * cell) / contentWidth : 1;
      const scaleY = contentHeight > 0 ? (rows * cell) / contentHeight : 1;
      const px = (event.clientX - rect.left - borders.left) * scaleX;
      const py = (event.clientY - rect.top - borders.top) * scaleY;
      // Nearest token whose center lies within half a cell of the click.
      let best: GameCanvasEntity | null = null;
      let bestDist = Infinity;
      for (const e of state.state.entities) {
        const ex = Math.min(Math.max(e.x, 0,), cols - 1,);
        const ey = Math.min(Math.max(e.y, 0,), rows - 1,);
        const dist = Math.hypot((ex + 0.5) * cell - px, (ey + 0.5) * cell - py,);
        if (dist < cell / 2 && dist < bestDist) {
          bestDist = dist;
          best = e;
        }
      }

      component.selected = best;
      component._draw();
    },

    /**
     * Cell size: floor(container width / grid width) clamped to 16–48 px.
     * @param canvas - canvas whose container drives the cell size
     * @returns cell size in CSS px
     */
    _cellSize(canvas: HTMLCanvasElement,): number {
      const grid = component.gameState?.state.grid;
      if (!grid || grid.width <= 0) { return MIN_CELL; }
      const cols = Math.min(grid.width, MAX_RENDER_CELLS,);
      const available = containerWidth(canvas,);
      const cell = Math.min(Math.max(Math.floor(available / grid.width,), MIN_CELL,), MAX_CELL,);
      // Keep the drawn grid inside the container: a wider grid would be
      // scaled down by CSS (max-width), blurring it and skewing click hits.
      if (cols * cell > available) { return Math.max(Math.floor(available / cols,), 1,); }
      return cell;
    },

    /**
     * Locate the canvas inside the captured Alpine $el root (no $refs proxy).
     * @returns the game canvas element, or null when absent
     */
    _canvas(): HTMLCanvasElement | null {
      return root?.querySelector<HTMLCanvasElement>("canvas[data-testid='game-canvas-grid']",) ?? null;
    },

    /**
     * @returns {void}
     */
    _draw(): void {
      const canvas = component._canvas();
      if (!canvas) { return; }
      const ctx = canvas.getContext("2d",);
      if (!ctx) { return; }
      observeResize((root ?? canvas.parentElement ?? canvas) as Element,);
      const payload = component.gameState;
      if (!payload) {
        // Empty/absent state: placeholder text, no grid draw.
        drawPlaceholder(canvas, ctx, currentDpr(), containerWidth(canvas,),);
        return;
      }

      const cols = Math.min(payload.state.grid.width, MAX_RENDER_CELLS,);
      const rows = Math.min(payload.state.grid.height, MAX_RENDER_CELLS,);
      drawScene(
        ctx,
        payload.state,
        cols,
        rows,
        component._cellSize(canvas,),
        component.selected?.id ?? null,
        currentDpr(),
      );
    },
  };

  return component;
};

/**
 * Destroy gameCanvas components inside a departing subtree. Only canvas roots
 * are touched — sibling Alpine components in the same swap keep their state.
 * @param root - swapped-out element (or chat scope), may be null
 */
export function destroyGameCanvasRoots(
  root: (ParentNode & { matches?: (selector: string,) => boolean }) | null | undefined,
): void {
  if (!root) { return; }
  const canvasRoots = Array.from(root.querySelectorAll?.(GAME_CANVAS_ROOT_SELECTOR,) ?? [],) as HTMLElement[];
  if (root.matches?.(GAME_CANVAS_ROOT_SELECTOR,)) {
    canvasRoots.unshift(root as HTMLElement,);
  }

  const alpine = globalThis.Alpine as unknown as {
    $data?: (el: HTMLElement,) => Partial<GameCanvasComponent> | undefined;
    destroy?: (el: HTMLElement,) => void;
  } | undefined;

  for (const el of canvasRoots) {
    // $data merges parent scopes too; the nearest proxy (gameCanvas) supplies
    // destroy, so no unrelated component is torn down here.
    alpine?.$data?.(el,)?.destroy?.();
    alpine?.destroy?.(el,);
  }
}
