// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * The chat's working row: the "… working 3s" placeholder shown while a send
 * or a client-side job runs. The clock repaints it once a second; the widget
 * owns the row index and the transcript mutation through this narrow host.
 */

/** Fallback row text before the elapsed clock starts. */
export const TYPING_ROW = "{italic}{yellow}... typing{/yellow}{/italic}";

/** Widget surface the working row needs. */
export interface WorkingRowHost {
  transcriptLines: string[];
  /** Index of the working row, or null when none is up. */
  typingRow: number | null;
  /** Index of the live stream row, shifted when the working row above it goes. */
  streamRow: number | null;
  /** Index of the live thinking row when the host tracks one. */
  thinkingRow?: number | null;
  /** Rewrap and repaint the transcript lines. */
  syncTranscript(): void;
  scrollToBottom(): void;
}

/** Elapsed clock + one-second repaint of the working row. */
export class WorkingRow {
  private startedAt: number | null = null;
  private cancelable = false;
  private timer: ReturnType<typeof setInterval> | null = null;

  /**
   * Start the clock and the repaint loop.
   * @param cancelable - whether Esc aborts the work behind the row
   * @param repaint - repaints the row with the current elapsed time
   */
  start(cancelable: boolean, repaint: () => void,): void {
    this.stop();
    this.startedAt = Date.now();
    this.cancelable = cancelable;
    const timer = setInterval(repaint, 1_000,);
    // Never hold the process open for a repaint (bun timers have unref).
    (timer as { unref?: () => void }).unref?.();
    this.timer = timer;
  }

  /** Stop the repaint and reset the clock. */
  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer,);
      this.timer = null;
    }

    this.startedAt = null;
    this.cancelable = false;
  }

  /** @returns the row text at the current elapsed time */
  text(): string {
    if (this.startedAt === null) { return TYPING_ROW; }
    const seconds = Math.max(0, Math.floor((Date.now() - this.startedAt) / 1000,),);
    const label = this.cancelable ? "generating" : "working";
    const hint = this.cancelable ? " · Esc: cancel" : "";
    return `{italic}{yellow}… ${label} ${seconds}s${hint}{/yellow}{/italic}`;
  }
}

/**
 * Append the working row and start its elapsed counter.
 * @param host - the widget's transcript surface
 * @param clock - the widget's working-row clock
 * @param cancelable - whether Esc aborts the work behind the row
 */
export function showWorkingRow(host: WorkingRowHost, clock: WorkingRow, cancelable = false,): void {
  if (host.typingRow !== null) { return; }
  host.typingRow = host.transcriptLines.length;
  clock.start(cancelable, () => {
    if (host.typingRow === null) {
      clock.stop();
      return;
    }

    host.transcriptLines[host.typingRow] = clock.text();
    host.syncTranscript();
  },);

  host.transcriptLines.push(clock.text(),);
  host.scrollToBottom();
}

/**
 * Remove the working row if present and stop its clock.
 * @param host - the widget's transcript surface
 * @param clock - the widget's working-row clock
 */
export function hideWorkingRow(host: WorkingRowHost, clock: WorkingRow,): void {
  const row = host.typingRow;
  clock.stop();
  if (row === null) { return; }
  host.typingRow = null;
  host.transcriptLines.splice(row, 1,);
  if (host.streamRow !== null && host.streamRow > row) { host.streamRow -= 1; }
  if (host.thinkingRow != null && host.thinkingRow > row) { host.thinkingRow -= 1; }
  host.scrollToBottom();
}
