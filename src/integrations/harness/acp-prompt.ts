// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Prompt turns, structured content prompts and cancellation. */

import { isElicitationParams, toAcpError, } from "./acp-base";
import { normalizePromptInput, } from "./acp-content";
import { AcpSessionControl, } from "./acp-session-control";
import { type RawUsage, } from "./acp-usage";
import {
  HarnessAcpError,
  type HarnessPromptContent,
  type HarnessPromptInput,
  type HarnessTurnResult,
} from "./adapter-types";
import { TurnTranscriptCollector, } from "./turn-transcript";

export abstract class AcpPrompt extends AcpSessionControl {
  /**
   * Run one prompt turn and collect the response.
   * @throws {HarnessAcpError} kind `prompt` on failure
   */
  async prompt(input: HarnessPromptInput,): Promise<HarnessTurnResult> {
    const content = normalizePromptInput(input,);
    const dispatched = Promise.withResolvers<void>();
    this.promptDispatched = dispatched.promise;
    // Reset BEFORE the handshake: a session-setup failure must not inherit
    // the previous turn's tool counts as proven side effects.
    this.transcript = new TurnTranscriptCollector();
    this.turnCostUsd = null;
    try {
      const sessionId = (await this.ensureSession()).sessionId;
      const requestPromise = this.rpc!.request("session/prompt", {
        sessionId,
        prompt: content,
      },);

      dispatched.resolve();
      const response = await requestPromise as { stopReason?: unknown; usage?: RawUsage | null };

      // The harness may report the cost AFTER the response (the ACP cost
      // rides a session notification, not the PromptResponse), so the turn
      // waits - bounded - for that report instead of dropping it. The wait
      // runs only while the harness may still report one: a harness that
      // reported a cost keeps being waited for, one that was probed and never
      // reported a cost is not waited for again - UNLESS it reports context
      // fill (used/size), which rides the same notification and is likewise
      // learned per session: once any fill has been reported (session values
      // non-null, including one arriving pre-response this turn), a costless
      // turn keeps draining so a late fill-only update is not dropped.
      // Harnesses that never reported fill keep the costless fast path.
      const reportsContext = this.sessionContextUsed !== null || this.sessionContextSize !== null;
      if (this.turnCostUsd === null && (this.usageState !== "costless" || reportsContext)) {
        await this.drainUsage();
        if (this.usageState === "unknown") { this.usageState = "costless"; }
      }

      const transcript = this.transcript.snapshot();
      return {
        text: transcript.text,
        stopReason: typeof response.stopReason === "string" ? response.stopReason : "unknown",
        usage: this.toUsage(response.usage,),
        costUsd: this.sessionCostUsd,
        contextUsed: this.sessionContextUsed,
        contextSize: this.sessionContextSize,
        acpSessionId: sessionId,
        transcript,
      };
    } catch (error) {
      dispatched.resolve();
      const failure = toAcpError("prompt", error,);
      const transcript = this.transcript.snapshot();
      const toolCalls = transcript.toolCalls.length;
      const toolResults = transcript.toolResults.length;
      if (toolCalls === 0 && toolResults === 0) { throw failure; }
      throw new HarnessAcpError(failure.kind, failure.message, {
        cause: failure,
        sideEffects: { toolCalls, toolResults, },
      },);
    }
  }

  /** Structured form of {@link prompt} for callers with image/resource blocks. */
  async promptContent(blocks: HarnessPromptContent[],): Promise<HarnessTurnResult> {
    return this.prompt(blocks,);
  }

  /**
   * Cancel the in-flight prompt turn via the `session/cancel` notification.
   * @throws {HarnessAcpError} kind `session` when no live session exists
   */
  async cancel(): Promise<void> {
    if (!this.rpc || !this.session) {
      throw new HarnessAcpError("session", "no live ACP session to cancel",);
    }

    await this.promptDispatched;
    this.rpc.notify("session/cancel", { sessionId: this.session.sessionId, },);

    // A cancelled turn MUST answer every parked ask with the protocol's
    // cancelled outcome (vendored v1 schema, `RequestPermissionOutcome`) —
    // or, for a parked form elicitation, the elicitation spec's `cancel`.
    const open = this.permission;
    if (open) {
      this.permission = null;
      open.respond(
        isElicitationParams(open.pending.params,) ? { action: "cancel", } : { outcome: { outcome: "cancelled", }, },
      );

      this.opts.onPermissionWithdrawn?.();
    }
  }
}
