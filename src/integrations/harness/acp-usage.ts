// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Usage updates and cost draining for one ACP session. */

import { AcpBase, type AcpUsageNote, } from "./acp-base";
import { type HarnessTurnResult, type HarnessUsageReport, } from "./adapter-types";

/** Raw usage object from a prompt response. */
export interface RawUsage {
  inputTokens?: unknown;
  outputTokens?: unknown;
  totalTokens?: unknown;
}

/**
 * How long a turn waits for a `usage_update` the harness sends AFTER the
 * prompt response. The cost rides a SESSION notification, so the response can
 * overtake it; the wait is bounded and only runs when the harness has shown
 * it reports costs or context fill (or has not been probed yet).
 */
const USAGE_DRAIN_MS = 250;

export abstract class AcpUsage extends AcpBase {
  /** Record a reported cost and release a waiter parked on this session's usage. */
  protected override noteUsage(note: AcpUsageNote,): void {
    // A cost-less update never clears a reported cost: the session keeps the
    // latest cost the harness REPORTED, and null means it never reported one.
    if (note.costUsd !== null) {
      this.sessionCostUsd = note.costUsd;
      this.turnCostUsd = note.costUsd;
      this.usageState = "costing";
    }

    if (note.used != null) { this.sessionContextUsed = note.used; }
    if (note.size != null) { this.sessionContextSize = note.size; }
    this.usageWaiter?.();
  }

  /**
   * Normalize the wire usage object (token counts only).
   *
   * The COST does not come from here: the stable ACP v1 `PromptResponse` has
   * no `usage` property at all, so a conformant harness never carries one.
   * @param usage - raw usage from the prompt response
   * @returns usage, or null when the response carried none.
   */
  protected toUsage(usage: RawUsage | null | undefined,): HarnessTurnResult["usage"] {
    if (!usage) { return null; }
    const num = (v: unknown,): number => (typeof v === "number" && Number.isFinite(v,) ? v : 0);
    return {
      inputTokens: num(usage.inputTokens,),
      outputTokens: num(usage.outputTokens,),
      totalTokens: num(usage.totalTokens,),
    };
  }

  /**
   * Wait, bounded, for the next usage notification of this session.
   * The ACP cost rides a session notification, so a harness may report it
   * after the prompt response; without this wait the late report is dropped.
   */
  protected async drainUsage(): Promise<void> {
    await new Promise<void>((resolve,) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const waiter = (): void => {
        if (timer !== undefined) { clearTimeout(timer,); }
        this.usageWaiter = null;
        resolve();
      };

      timer = setTimeout(waiter, USAGE_DRAIN_MS,);
      this.usageWaiter = waiter;
    },);
  }

  /**
   * Quota reports, when the harness publishes them.
   * @returns normalized reports, or null when the harness has no quota surface.
   */
  async fetchUsageReports(): Promise<HarnessUsageReport[] | null> {
    try {
      await this.ensureSession();
      return await this.fetchQuotaReports();
    } catch {
      return null; // No quota surface is a normal condition, not a failure.
    }
  }
}
