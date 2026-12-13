// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Read-only sandbox tree of a harness run: one level per GET, drilled with
 * Enter on a directory and Backspace to the parent. The HTTP call lives in
 * ./api; this pane only lists, navigates and repaints — no writes.
 */
import { formatTime, } from "../../utils/date";
import { escapeMarkup, } from "../markup";
import { MenuList, } from "../menu";
import { matchesKey, } from "../pi";
import { loadSandboxFiles, type SandboxEntry, type SandboxFilesView, } from "./api";

/** Key that opens the highlighted run's sandbox from the run list. */
export const FILES_KEY = "f";
/** How many entries the block shows at once. */
const MAX_VISIBLE = 5;

/**
 * Format one sandbox entry: name, kind, size and the server's mtime.
 * @param entry - one entry from the sandbox listing
 * @returns blessed markup for the files block
 */
export function formatSandboxEntry(entry: SandboxEntry,): string {
  const modified = formatTime({ date: entry.mtimeMs, style: "compact", },);
  const kind = entry.type === "dir" ? "dir" : "file";

  return `{cyan-fg}${escapeMarkup(entry.name,)}{/cyan-fg}  ${kind}  ${entry.size} B  ${modified}`;
}

/** Reject malformed wire rows instead of painting undefined into the list. */
function isEntry(value: unknown,): value is SandboxEntry {
  if (value === null || typeof value !== "object") { return false; }
  const entry = value as SandboxEntry;

  return typeof entry.name === "string" && typeof entry.path === "string" &&
    (entry.type === "dir" || entry.type === "file") &&
    typeof entry.size === "number" && typeof entry.mtimeMs === "number";
}

/** Observation only: listing and navigation, no sandbox writes. */
export class HarnessFiles {
  private view: SandboxFilesView | null = null;
  private runId: string | null = null;
  private requestedPath: string | null = null;
  private loadSeq = 0;
  private sessionToken: string | undefined;
  /** Last load failure, rendered as a message, never thrown. */
  private error: string | null = null;
  private readonly menu: MenuList;
  private readonly requestRender: () => void;

  /**
   * @param onRequestRender - repaint hook called after a drill or parent load
   */
  constructor(onRequestRender?: () => void,) {
    this.requestRender = onRequestRender ?? ((): void => {
      /* no host wired: tests read render() directly */
    });

    this.menu = new MenuList({
      rows: () => this.rows(),
      onSelect: (index,) => this.drill(index,),
      vi: true,
    },);

    this.menu.setHeight(MAX_VISIBLE,);
  }

  /** @returns true when a listing is loaded */
  hasView(): boolean {
    return this.view !== null;
  }

  /** @returns the current listing, or null after a refusal */
  getView(): SandboxFilesView | null {
    return this.view;
  }

  /** @returns the run whose sandbox is listed */
  getRunId(): string | null {
    return this.runId;
  }

  /** @returns the highlighted entry index */
  getCursor(): number {
    return this.menu.getCursor();
  }

  /**
   * Load one level of a run's sandbox.
   * @param sessionToken - admin session token
   * @param runId - run whose sandbox is listed
   * @param relPath - subdirectory, empty for the root
   * @throws never — a failure lands on the rendered message
   */
  async load(
    sessionToken: string | undefined,
    runId: string,
    relPath: string,
  ): Promise<void> {
    this.sessionToken = sessionToken;
    this.runId = runId;
    this.requestedPath = relPath;
    const seq = ++this.loadSeq;

    const result = await loadSandboxFiles(sessionToken, runId, relPath,);
    if (seq !== this.loadSeq || runId !== this.runId || relPath !== this.requestedPath) { return; }
    if (!result.ok) {
      this.view = null;
      this.error = result.error;
      this.menu.resetCursor();
      this.requestRender();
      return;
    }

    this.error = null;
    this.view = {
      root: typeof result.data.root === "string" ? result.data.root : "",
      path: typeof result.data.path === "string" ? result.data.path : "",
      entries: Array.isArray(result.data.entries,)
        ? result.data.entries.filter((entry,) => isEntry(entry,))
        : [],
    };

    this.menu.resetCursor();
    this.requestRender();
  }

  /**
   * Enter opens a directory, Backspace returns to its parent; j/k navigate.
   * @param data - raw key data from pi-tui
   */
  handleInput(data: string,): void {
    if (matchesKey(data, "backspace",)) {
      this.up();
      return;
    }

    this.menu.handleInput(data,);
  }

  /**
   * The load error, when there is no listing to show it beside.
   * @returns the message, or null when the listing loaded fine
   */
  loadError(): string | null {
    return this.view === null ? this.error : null;
  }

  /**
   * Render the files block: header, location, keys and entries.
   * @param width - inner width of the overlay frame
   * @param focused - true when the Up/Down cursor is on this list
   * @returns the block rows, empty while no listing is loaded
   */
  render(width: number, focused: boolean,): readonly string[] {
    if (this.view === null) { return []; }

    const marker = focused ? " ←" : "";
    const location = this.view.path === "" ? "root" : escapeMarkup(this.view.path,);
    const lines: string[] = [
      `{bold}Sandbox files${marker}{/bold}`,
      `{gray-fg}run ${escapeMarkup(this.runId ?? "",)}  root ${escapeMarkup(this.view.root,)}  ${location}{/gray-fg}`,
      "{gray-fg}[Enter] open dir [Backspace] up [Tab] switch list{/gray-fg}",
      ...this.menu.render(width,),
    ];

    return lines;
  }

  private rows(): string[] {
    return (this.view?.entries ?? []).map((entry,) => formatSandboxEntry(entry,));
  }

  private drill(index: number,): void {
    const entry = this.view?.entries[index];
    if (entry?.type !== "dir" || this.runId === null) { return; }

    void this.load(this.sessionToken, this.runId, entry.path,);
  }

  private up(): void {
    if (this.view === null || this.view.path === "" || this.runId === null) { return; }

    const parent = this.view.path.split("/",).filter(Boolean,).slice(0, -1,).join("/",);
    void this.load(this.sessionToken, this.runId, parent,);
  }
}
