// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { RepetitionAnalysis, RepetitionDetectionConfig, } from "../types";
import { analyzeRepetition, } from "./analyze";

// ── Streaming repetition detection ─────────────────────────

/**
 * Accumulator for real-time repetition detection on streaming text.
 * Maintains a rolling buffer and checks for patterns at intervals.
 */
export class StreamingRepetitionDetector {
  private buffer: string[] = [];
  private tail = "";
  private totalChars = 0;
  private config: RepetitionDetectionConfig;
  private lastCheckLength = 0;

  /**
   * @param config
   */
  constructor(config: RepetitionDetectionConfig,) {
    this.config = config;
  }

  /**
   * Add a chunk of text to the buffer and check for repetition.
   * Returns an analysis if the minimum threshold is met.
   * @param chunk
   * @returns The analysis when repetition was detected, else null.
   */
  addChunk(chunk: string,): RepetitionAnalysis | null {
    this.buffer.push(chunk,);
    this.totalChars += chunk.length;
    // ponytail: tail bounded to 2x windowSize — n-gram gaps beyond
    // windowSize are ignored anyway; counts are window-local, add a
    // streaming fingerprint ledger if cross-window counts ever matter.
    const tailLength = Math.max(this.config.minChars, 2 * this.config.windowSize,);
    this.tail = (this.tail + chunk).slice(-tailLength,);

    // Only check after crossing the minChars threshold and then every windowSize chars
    if (this.totalChars < this.config.minChars) { return null; }
    if (this.totalChars - this.lastCheckLength < this.config.windowSize / 2) { return null; }

    this.lastCheckLength = this.totalChars;

    const analysis = analyzeRepetition(this.tail, this.config,);
    return analysis.detected ? analysis : null;
  }

  /** */
  /**
   * @returns {string}
   */
  getBufferText(): string {
    return this.buffer.join("",);
  }

  /** */
  /**
   * @returns {number}
   */
  getTotalChars(): number {
    return this.totalChars;
  }

  /** */
  /**
   * @returns {void}
   */
  reset(): void {
    this.buffer = [];
    this.tail = "";
    this.totalChars = 0;
    this.lastCheckLength = 0;
  }
}
