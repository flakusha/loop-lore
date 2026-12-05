// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// hint: Logic changed on both sides. Requires understanding intent of each change.
// size-allow: 432
// Single Alpine component closure: poll/lifecycle, click+keyboard input and
// the zone-aware writeback share closed-over root/timer/observer/selection
// state; hit-test/cell math stays inline for the shared pointer+keyboard seam,
// zone reads live in ./zones, layout+render pass in ./render, draw core in
// ./draw, persistence leg in ./writeback.

/**
 * 2D Game Canvas — Alpine component rendering the chat's latest extracted
 * game state (see docs/spec/game-canvas.md §Canvas Rendering Rules).
 *
 * Registered on globalThis (NOT Alpine.data) so x-data="gameCanvas()"
 * resolves, mirroring src/frontend/alpine/chat/index.ts. Drawing helpers
 * live in ./draw (pure functions over a 2D context).
 */

import { parseGridTransform, } from "../../../game-state/grid-transform";
import { safeResponseJson, } from "../../../utils";
import { apiFetch, } from "../htmx";
import { activeChatId, } from "../story-state/derived";
import type { GameCanvasEntity, GameStateBody, } from "./draw";
import { canvasBorders, containerWidth, MAX_RENDER_CELLS, renderScene, } from "./render";
import { createCanvasWriteback, } from "./writeback";
import { type CanvasZone, loadZoneLayer, } from "./zones";

const POLL_INTERVAL_MS = 15_000;
const MIN_CELL = 16;
const MAX_CELL = 48;

/** Canvas-root selector — teardown is scoped to these, never whole chat scopes. */
export const GAME_CANVAS_ROOT_SELECTOR = "[x-data='gameCanvas()']";
/** Alpine component state shape for the game canvas partial. */
export interface GameCanvasComponent {
  chatId: string | null;
  gameState: GameStateBody | null;
  analysis: GameStateBody["analysis"] | null;
  selected: GameCanvasEntity | null;
  /** Index of the token under the keyboard cursor (-1 = none). */
  cursorIndex: number;
  /** Text mirrored into the single polite aria-live region. */
  announcement: string;
  /** Last good zone layer; a failed read never clears it. */
  zones: CanvasZone[];
  loading: boolean;
  error: string | null;
  init(): Promise<void>;
  destroy(): void;
  refresh(): Promise<void>;
  onCanvasClick(event: MouseEvent,): void;
  /** Shared hit-test + selection seam; x/y are drawn CSS-pixel grid coords. */
  selectAt(x: number, y: number,): void;
  /** Move the keyboard cursor through tokens, wrapping at both ends. */
  cycleToken(delta: number,): void;
  /** Select the token under the cursor via selectAt (no second hit test). */
  activateToken(): void;
  /** Arrow keys cycle tokens; Enter/Space selects the current one. */
  onCanvasKeydown(event: KeyboardEvent,): void;
  /** Locate the canvas element (raw closure scope has no Alpine $refs proxy). */
  _canvas(): HTMLCanvasElement | null;
  /** Redraw the canvas from the current gameState (private render pass). */
  _draw(): void;
  /** Cell size: floor(container width / grid width) clamped to 16–48 px. */
  _cellSize(canvas: HTMLCanvasElement,): number;
}

/** Clamp a grid coordinate to the rendered cell range (shared by both paths). */
function clampCell(value: number, cells: number,): number {
  return Math.min(Math.max(value, 0,), cells - 1,);
}

/** Screen-reader description of a token. */
function describeToken(entity: GameCanvasEntity, verb: string,): string {
  return `${verb} ${entity.name}, ${entity.kind}, at (${entity.x}, ${entity.y})`;
}

/** Screen-reader text for the latest diff analysis. */
function describeAnalysis(analysis: GameStateBody["analysis"] | null,): string {
  if (!analysis) { return ""; }
  return `Moved: ${analysis.movements.length} · Added: ${analysis.added.length} · Removed: ${analysis.removed.length}`;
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
  const writeSelection = createCanvasWriteback(() => destroyed);
  // One observer at a time: the container is replaced on htmx swaps, so
  // re-observing swaps the target instead of stacking observers.
  let resizeObserver: ResizeObserver | null = null;
  let observedTarget: Element | null = null;
  // Pending resize-triggered redraw handle; canceled on destroy to avoid a
  // redraw landing after teardown (and the observer-loop it can cause).
  let resizeFrame: number | ReturnType<typeof setTimeout> | null = null;
  /** Current device pixel ratio (1 when the browser reports none). */
  const currentDpr = (): number => {
    const dpr = globalThis.devicePixelRatio;
    return typeof dpr === "number" && dpr > 0 ? dpr : 1;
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
      if (resizeFrame !== null) { return; } // duplicate frame guard
      const schedule = (cb: () => void,): number | ReturnType<typeof setTimeout> => {
        if (typeof globalThis.requestAnimationFrame === "function") {
          return globalThis.requestAnimationFrame(cb,);
        }

        return globalThis.setTimeout(cb, 0,);
      };

      resizeFrame = schedule(() => {
        resizeFrame = null;
        if (destroyed) { return; }
        component._draw();
      },);
    },);

    resizeObserver.observe(target,);
  };

// hint: Structural and logic conflict. Both design and behavior differ.
  // Rebound to the Alpine reactive proxy in init(): methods close over this
  // binding, so their writes notify x-show/x-text instead of mutating the raw
  // object behind the proxy.
  let component: GameCanvasComponent = {
    chatId: null,
    gameState: null,
    analysis: null,
    selected: null,
    cursorIndex: -1,
    announcement: "",
    zones: [],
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
      // `this` is the Alpine proxy when invoked by x-data; write through it.
      component = this as GameCanvasComponent;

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
      if (resizeFrame !== null) {
        if (typeof globalThis.cancelAnimationFrame === "function" && typeof resizeFrame === "number") {
          globalThis.cancelAnimationFrame(resizeFrame,);
        } else {
          globalThis.clearTimeout(resizeFrame as ReturnType<typeof setTimeout>,);
        }

        resizeFrame = null;
      }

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
          allowNon2xx: true,
        },);

        if (destroyed) { return; }

        if (res.status === 404) {
          // No state yet for this chat — placeholder, not an error banner.
          component.gameState = null;
          component.analysis = null;
          component.selected = null;
          component.cursorIndex = -1;
          component.announcement = "No game state yet";
        } else if (!res.ok) {
          component.error = `Game state load failed (${String(res.status,)})`;
        } else {
          const payload = await safeResponseJson(res,) as { data?: GameStateBody } | null;
          if (payload === null) {
            throw new Error("Malformed JSON response",);
          }

          const body = payload.data;
          if (body === undefined || body === null) {
            throw new Error("Malformed JSON response",);
          }

          component.gameState = body;
          component.analysis = body.analysis ?? null;
          // Zone layer: a failed read resolves to null and keeps the last
          // good layer, so a poll failure never blanks the overlay.
          const zones = await loadZoneLayer(body.state, () => destroyed,);
          if (destroyed) { return; }
          if (zones !== null) { component.zones = zones; }
          // Drop a stale selection if the entity vanished from the new state.
          if (component.selected && !body.state.entities.some((e,) => e.id === component.selected?.id)) {
            component.selected = null;
          }

          if (component.cursorIndex >= body.state.entities.length) {
            component.cursorIndex = -1;
          }

          component.announcement = describeAnalysis(component.analysis,);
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
     * Map a pointer event into drawn CSS-pixel grid space, then delegate to
     * the shared hit-test seam. Only coordinate mapping lives here.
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
      component.selectAt(px, py,);
      // Selection stays local; the server owns both writes and rejects bad hops.
      if (component.selected) {
        writeSelection(component.selected, component.chatId ?? activeChatId(),);
      }
    },

    /**
     * The one hit-test + selection seam. Pointer clicks map their coordinates
     * into this CSS-pixel grid space; keyboard activation passes a token's
     * center. Neither path repeats the nearest-token math below.
     * @param x - grid-space CSS pixel x
     * @param y - grid-space CSS pixel y
     * @returns {void}
     */
    selectAt(x: number, y: number,): void {
      const state = component.gameState;
      const canvas = component._canvas();
      if (!state || !canvas) { return; }
      const cell = component._cellSize(canvas,);
      const cols = Math.min(state.state.grid.width, MAX_RENDER_CELLS,);
      const rows = Math.min(state.state.grid.height, MAX_RENDER_CELLS,);

      // Nearest token whose center lies within half a cell of the point.
      let best: GameCanvasEntity | null = null;
      let bestDist = Infinity;
      for (const e of state.state.entities) {
        const ex = clampCell(e.x, cols,);
        const ey = clampCell(e.y, rows,);
        const dist = Math.hypot((ex + 0.5) * cell - x, (ey + 0.5) * cell - y,);
        if (dist < cell / 2 && dist < bestDist) {
          bestDist = dist;
          best = e;
        }
      }

      component.selected = best;
      component.cursorIndex = best ? state.state.entities.indexOf(best,) : -1;
      component.announcement = best ? describeToken(best, "Selected",) : "Selection cleared";
      component._draw();
      // Selection stays local; the server owns both writes and rejects bad hops.
      // A token hit resolves its own cell; bare ground resolves the clicked
      // cell through the same transform (no-op without a map binding).
      writeSelection({
        target: {
          entity: best,
          cellX: best ? best.x : Math.min(Math.max(Math.floor(x / cell,), 0,), cols - 1,),
          cellY: best ? best.y : Math.min(Math.max(Math.floor(y / cell,), 0,), rows - 1,),
          mapId: typeof state.state.mapId === "string" ? state.state.mapId : null,
        },
        chatId: component.chatId ?? activeChatId(),
        transform: parseGridTransform(state.state,),
      },);
    },

    /**
     * Move the keyboard cursor through the entity list, wrapping at both ends.
     * @param delta - -1 for previous, +1 for next
     * @returns {void}
     */
    cycleToken(delta: number,): void {
      const entities = component.gameState?.state.entities ?? [];
      if (entities.length === 0) { return; }
      const offset = component.cursorIndex + delta;
      component.cursorIndex = ((offset % entities.length) + entities.length) % entities.length;
      component.announcement = describeToken(entities[component.cursorIndex]!, "Focused",);
      component._draw();
    },

    /**
     * Select the token under the keyboard cursor by feeding its center to the
     * shared seam — no second hit test.
     * @returns {void}
     */
    activateToken(): void {
      const state = component.gameState;
      const entity = state?.state.entities[component.cursorIndex];
      const canvas = component._canvas();
      if (!state || !entity || !canvas) { return; }
      const cols = Math.min(state.state.grid.width, MAX_RENDER_CELLS,);
      const rows = Math.min(state.state.grid.height, MAX_RENDER_CELLS,);
      const cell = component._cellSize(canvas,);
      const x = (clampCell(entity.x, cols,) + 0.5) * cell;
      const y = (clampCell(entity.y, rows,) + 0.5) * cell;
      component.selectAt(x, y,);
    },

    /**
     * Arrow keys move the token cursor; Enter/Space commits the selection.
     * @param {KeyboardEvent} event
     * @returns {void}
     */
    onCanvasKeydown(event: KeyboardEvent,): void {
      if (event.altKey || event.ctrlKey || event.metaKey) { return; }
      switch (event.key) {
        case "ArrowLeft":
        case "ArrowUp":
          event.preventDefault();
          component.cycleToken(-1,);
          break;
        case "ArrowRight":
        case "ArrowDown":
          event.preventDefault();
          component.cycleToken(1,);
          break;
        case "Enter":
        case " ":
          event.preventDefault();
          component.activateToken();
          break;
      }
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
      const available = containerWidth(canvas, root?.clientWidth,);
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
      renderScene({
        canvas,
        ctx,
        payload: component.gameState,
        zones: component.zones,
        selectedId: component.gameState?.state.entities[component.cursorIndex]?.id ?? component.selected?.id ?? null,
        cell: component._cellSize(canvas,),
        dpr: currentDpr(),
        maxWidth: containerWidth(canvas, root?.clientWidth,),
      },);
    },
  };

  return component;
};

/**
 * Destroy gameCanvas components inside a departing subtree. Only canvas roots
 * are touched — sibling Alpine components in the same swap keep their state.
 * @param root - swapped-out element (or chat scope), may be null
 * @returns nothing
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
