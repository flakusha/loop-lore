// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Read-only sandbox tree of a harness run: one level per GET, drilled with
 * Enter on a directory and Backspace to the parent. The HTTP call lives in
 * ./api; this pane only lists, navigates and repaints — no writes.
 */
import { formatTime, } from "../../utils/date";
import { glyph, } from "../glyphs";
import { escapeMarkup, } from "../markup";
import { MenuList, } from "../menu";
import { matchesKey, } from "../pi";
import {
  loadSandboxFileContent,
  loadSandboxFiles,
  type SandboxEntry,
  type SandboxFileReadView,
  type SandboxFilesView,
} from "./api";

/** Key that opens the highlighted run's sandbox from the run list. */
export const FILES_KEY = "f";
/** How many entries the block shows at once. */
const MAX_VISIBLE = 5;
/** How many content lines an opened file shows before the truncation note. */
const MAX_FILE_LINES = 40;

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
  /** Capped content of the file opened with Enter; null shows the listing. */
  private fileView: SandboxFileReadView | null = null;
  private fileSeq = 0;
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
    // A new listing invalidates any in-flight file read for the old view.
    this.fileSeq += 1;
    this.fileView = null;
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
      if (this.fileView !== null) {
        this.closeFile();
      } else {
        this.up();
      }

      return;
    }

    if (this.fileView !== null) {
      if (matchesKey(data, "escape",)) { this.closeFile(); }
      return;
    }

    this.menu.handleInput(data,);
  }

  /**
   * Load the capped content of one sandbox file (Enter on a file entry).
   * @param relPath - the entry's path, relative to the sandbox root
   * @throws never — a failure lands on the rendered message
   */
  private async loadFileContent(relPath: string,): Promise<void> {
    const runId = this.runId;
    if (runId === null) { return; }

    const seq = ++this.fileSeq;
    this.fileView = null;
    const result = await loadSandboxFileContent(this.sessionToken, runId, relPath,);
    if (seq !== this.fileSeq || runId !== this.runId || !result.ok) { return; }

    const data = result.data as Partial<SandboxFileReadView> | undefined;
    if (typeof data?.path !== "string" || typeof data.text !== "string") { return; }

    this.fileView = { path: data.path, text: data.text, truncated: data.truncated === true, };
    this.requestRender();
  }

  private closeFile(): void {
    // Invalidate any in-flight read so a late response cannot reopen the file.
    this.fileSeq += 1;
    this.fileView = null;
    this.requestRender();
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

    const marker = focused ? ` ${glyph("arrowLeft",)}` : "";
    const location = this.view.path === "" ? "root" : escapeMarkup(this.view.path,);
    if (this.fileView !== null) {
      const text = escapeMarkup(this.fileView.text,).split("\n",);
      const shown = text.slice(0, MAX_FILE_LINES,);
      const lines: string[] = [
        `{bold}Sandbox file${marker}{/bold}`,
        `{gray-fg}run ${escapeMarkup(this.runId ?? "",)}  ${escapeMarkup(this.fileView.path,)}{/gray-fg}`,
        "{gray-fg}[Backspace] back to listing{/gray-fg}",
        ...shown,
      ];

      if (this.fileView.truncated || text.length > shown.length) {
        lines.push("{gray-fg}(output truncated){/gray-fg}",);
      }

      return lines;
    }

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
    if (entry === undefined || this.runId === null) { return; }

    if (entry.type === "dir") {
      void this.load(this.sessionToken, this.runId, entry.path,);
      return;
    }

    void this.loadFileContent(entry.path,);
  }

  private up(): void {
    if (this.view === null || this.view.path === "" || this.runId === null) { return; }

    const parent = this.view.path.split("/",).filter(Boolean,).slice(0, -1,).join("/",);
    void this.load(this.sessionToken, this.runId, parent,);
  }
}
