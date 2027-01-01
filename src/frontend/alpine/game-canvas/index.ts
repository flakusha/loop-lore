// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 460
// Single Alpine component (state + poll + teardown); drawing helpers already split into ./draw.

/**
 * 2D Game Canvas — Alpine component rendering the chat's latest extracted
 * game state (see docs/spec/game-canvas.md §Canvas Rendering Rules).
 *
 * Registered on globalThis (NOT Alpine.data) so x-data="gameCanvas()"
 * resolves, mirroring src/frontend/alpine/chat/index.ts. Drawing helpers
 * live in ./draw (pure functions over a 2D context).
 */

import { parseGridTransform, } from "../../../game-state/grid-transform";
import { activeChatId, } from "../story-state/derived";
import { clampCell, describeAnalysis, describeToken, } from "./a11y";
import { pointerToPixels, resolveAt, } from "./click";
import type { GameCanvasEntity, GameStateBody, } from "./draw";
import { containerWidth, MAX_RENDER_CELLS, renderScene, } from "./render";
import { createCanvasWriteback, } from "./writeback";
import { type CanvasSceneMap, type CanvasZone, fetchCanvasScene, } from "./zones";

const POLL_INTERVAL_MS = 15_000;
const MIN_CELL = 16;
const MAX_CELL = 48;
/** Zoom levels applied over the fitted cell size (1 = fit-to-column). */
const ZOOM_LEVELS: readonly number[] = [1, 1.5, 2, 3,];

/** Canvas-root selector — teardown is scoped to these, never whole chat scopes. */
export const GAME_CANVAS_ROOT_SELECTOR = "[x-data='gameCanvas()']";

/** Grid -> map binding served next to the snapshot (src/game-state/grid-binding). */
interface ServedBinding {
  mapId: string;
  originX: number;
  originY: number;
  cellSize: number;
}

/**
 * Bind a bare grid to the served map so zones draw behind its tokens. A state
 * that already carries a usable transform keeps its own binding.
 * @param body - snapshot from GET /chats/:id/game-state
 * @param binding - binding served next to it, or null
 * @returns the snapshot, bound when it had no transform of its own
 */
function bindSnapshot(body: GameStateBody, binding: ServedBinding | null,): GameStateBody {
  if (!binding || parseGridTransform(body.state,)) { return body; }
  return {
    ...body,
    state: {
      ...body.state,
      mapId: body.state.mapId ?? binding.mapId,
      originX: binding.originX,
      originY: binding.originY,
      cellSize: binding.cellSize,
    },
  };
}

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
  /** Zoom multiplier over the fitted cell size (1 = fit-to-column). */
  zoomLevel: number;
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
  /** Arrow keys cycle tokens; Enter/Space selects; +/− zoom, 0 resets. */
  onCanvasKeydown(event: KeyboardEvent,): void;
  /** Step zoom along ZOOM_LEVELS; no redraw when already at that end. */
  zoomIn(): void;
  zoomOut(): void;
  resetZoom(): void;
  /** Locate the canvas element (raw closure scope has no Alpine $refs proxy). */
  _canvas(): HTMLCanvasElement | null;
  /** Redraw the canvas from the current gameState (private render pass). */
  _draw(): void;
  /** Cell size: fitted cell (16–48 px) scaled by zoomLevel. */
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
  // Loaded map tile image, cached by asset id so re-minted signed URLs on
  // each poll never re-fetch/replace the same map background.
  let tileKey: string | null = null;
  let tileImage: CanvasImageSource | null = null;
  // Alpine's reactive proxy for this component; mutate through it so
  // x-show bindings update (raw `component` mutations bypass reactivity).
  let reactive: GameCanvasComponent = null as unknown as GameCanvasComponent;
  const writeSelection = createCanvasWriteback(() => destroyed);
  /**
   * Load the bound map tile when the map/asset changes. Absent/unchanged
   * maps keep the current image (or none) without any error surface.
   * @param map - bound map from the scene, or null when unbound
   * @returns {void}
   */
  const syncTile = (map: CanvasSceneMap | null,): void => {
    const url = map?.tileUrl ?? null;
    const key = url ? map?.tileAssetId ?? url : null;
    if (key === tileKey) { return; }
    tileKey = key;
    tileImage = null;
    if (!key || !url) { return; }
    const ImageCtor = (globalThis as { Image?: new() => HTMLImageElement }).Image;
    if (typeof ImageCtor !== "function") { return; }
    const img = new ImageCtor();
    img.onload = () => {
      if (destroyed || tileKey !== key) { return; }
      tileImage = img;
      component._draw();
    };

    img.src = url;
  };

  /**
   * Hand a drawn-space point to the server-owned writeback. A token hit
   * resolves its own cell; bare ground resolves the clicked cell through the
   * same transform (a no-op without a map binding).
   * @param point - drawn CSS-pixel point and the rendered cell size
   * @returns {void}
   */
  const commitAt = (point: { px: number; py: number; cell: number },): void => {
    const state = component.gameState;
    if (!state) { return; }
    const hit = resolveAt(state.state, point.px, point.py, point.cell,);
    writeSelection({
      target: {
        entity: hit.entity,
        cellX: hit.cellX,
        cellY: hit.cellY,
        mapId: typeof state.state.mapId === "string" ? state.state.mapId : null,
      },
      chatId: component.chatId ?? activeChatId(),
      transform: parseGridTransform(state.state,),
    },);
  };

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

  const component: GameCanvasComponent = {
    chatId: null,
    gameState: null,
    analysis: null,
    selected: null,
    cursorIndex: -1,
    announcement: "",
    zones: [],
    zoomLevel: 1,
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
      reactive = this as unknown as GameCanvasComponent;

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
      tileKey = null;
      tileImage = null;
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
        const result = await fetchCanvasScene(chatId, () => destroyed,);
        if (destroyed || result.status === "destroyed") { return; }

        if (result.status === "not-found") {
          // No scene yet for this chat — placeholder, not an error banner.
          component.gameState = null;
          component.analysis = null;
          component.selected = null;
          component.cursorIndex = -1;
          component.zones = [];
          component.announcement = "No game state yet";
          syncTile(null,);
        } else if (result.status === "http-error") {
          component.error = `Game state load failed (${String(result.httpStatus,)})`;
        } else if (result.status === "malformed") {
          throw new Error("Malformed JSON response",);
        } else if (result.status === "failed") {
          throw new Error(result.message,);
        } else {
          const { scene, } = result;
          component.zones = scene.zones ?? [];
          syncTile(scene.map,);
          if (!scene.state) {
            component.gameState = null;
            component.analysis = null;
            component.selected = null;
            component.cursorIndex = -1;
            component.announcement = "No game state yet";
          } else {
            const body = bindSnapshot({
              state: scene.state,
              analysis: scene.analysis ?? { movements: [], added: [], removed: [], },
            }, scene.binding,);

            component.gameState = body;
            component.analysis = body.analysis;
            // Drop a stale selection if the entity vanished from the new state.
            if (component.selected && !body.state.entities.some((e,) => e.id === component.selected?.id)) {
              component.selected = null;
            }

            if (component.cursorIndex >= body.state.entities.length) {
              component.cursorIndex = -1;
            }

            component.announcement = describeAnalysis(component.analysis,);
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
      const cell = component._cellSize(canvas,);
      const { px, py, } = pointerToPixels(state.state, canvas, cell, event,);
      component.selectAt(px, py,);
      // Selection stays local; the server owns both writes and rejects bad hops.
      commitAt({ px, py, cell, },);
    },

    /**
     * The one hit-test + selection seam. Pointer clicks map their coordinates
     * into this CSS-pixel grid space; keyboard activation passes a token's
     * center. Neither path repeats the nearest-token math.
     * @param x - grid-space CSS pixel x
     * @param y - grid-space CSS pixel y
     * @returns {void}
     */
    selectAt(x: number, y: number,): void {
      const state = component.gameState;
      const canvas = component._canvas();
      if (!state || !canvas) { return; }
      const hit = resolveAt(state.state, x, y, component._cellSize(canvas,),);
      reactive.selected = hit.entity;
      reactive.cursorIndex = hit.entity ? state.state.entities.indexOf(hit.entity,) : -1;
      reactive.announcement = hit.entity ? describeToken(hit.entity, "Selected",) : "Selection cleared";
      component._draw();
    },

    /**
     * Move the keyboard cursor through the entity list, wrapping at both ends.
     * @param delta - -1 for previous, +1 for next
     * @returns {void}
     */
    cycleToken(delta: number,): void {
      const entities = component.gameState?.state.entities ?? [];
      if (entities.length === 0) { return; }
      const offset = reactive.cursorIndex + delta;
      reactive.cursorIndex = ((offset % entities.length) + entities.length) % entities.length;
      reactive.announcement = describeToken(entities[reactive.cursorIndex]!, "Focused",);
      component._draw();
    },

    /**
     * Select the token under the keyboard cursor by feeding its center to the
     * shared seam, then commit the same server-owned write a click would.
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
      commitAt({ px: x, py: y, cell, },);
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
        case "+":
        case "=":
          event.preventDefault();
          component.zoomIn();
          break;
        case "-":
        case "_":
          event.preventDefault();
          component.zoomOut();
          break;
        case "0":
          event.preventDefault();
          component.resetZoom();
          break;
      }
    },

    /**
     * Step one zoom level in (max 3x); redraws at the new cell size.
     * @returns {void}
     */
    zoomIn(): void {
      const next = ZOOM_LEVELS.find((level,) => level > reactive.zoomLevel + 1e-9);
      if (next === undefined) { return; }
      reactive.zoomLevel = next;
      component._draw();
    },

    /**
     * Step one zoom level out (min 1x fit); redraws at the new cell size.
     * @returns {void}
     */
    zoomOut(): void {
      const next = ZOOM_LEVELS.filter((level,) => level < reactive.zoomLevel - 1e-9).at(-1,);
      if (next === undefined) { return; }
      reactive.zoomLevel = next;
      component._draw();
    },

    /**
     * Return to the 1x fit-to-column zoom and redraw.
     * @returns {void}
     */
    resetZoom(): void {
      if (reactive.zoomLevel === 1) { return; }
      reactive.zoomLevel = 1;
      component._draw();
    },

    /**
     * Cell size: fitted cell (floor(container / grid) clamped 16–48 px) scaled by zoomLevel.
     * @param canvas - canvas whose container drives the cell size
     * @returns cell size in CSS px
     */
    _cellSize(canvas: HTMLCanvasElement,): number {
      const grid = component.gameState?.state.grid;
      if (!grid || grid.width <= 0) { return MIN_CELL; }
      const cols = Math.min(grid.width, MAX_RENDER_CELLS,);
      const available = containerWidth(canvas, root?.clientWidth,);
      const fitted = Math.min(Math.max(Math.floor(available / grid.width,), MIN_CELL,), MAX_CELL,);
      // Keep the fitted grid inside the container: a wider grid would be
      // scaled down by CSS (max-width), blurring it and skewing click hits.
      // Zoom past fit scrolls instead (the template wraps the canvas).
      const base = cols * fitted > available ? Math.max(Math.floor(available / cols,), 1,) : fitted;
      return Math.max(1, Math.round(base * (reactive?.zoomLevel ?? 1),),);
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
        tileImage,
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
