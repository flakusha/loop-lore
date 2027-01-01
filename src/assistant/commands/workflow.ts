// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// `/workflow` — drive config-driven assistant workflows from chat.
//
// Subcommands: `status` (default), `cancel`, `confirm`. Step values arrive
// as plain messages while a run is active (see the dispatch hook in
// `src/routes/messages/command.ts`). Confirmation dispatches: entity
// workflows (`assistant-create` backend) feed the assembled prompt into
// `/create`'s generate → quality-gates → preview flow; other backends return
// the dispatch envelope for the caller to POST.

import { ChatParticipantRole, } from "../../db/enums";
import { resolveProvider, } from "../../generation/providers/registry";
import { jsonParseOr, } from "../../utils";
import {
  fetchUnrevealedShadowNotes,
  formatShadowSteering,
} from "../prompt/sections/gm-notes";
import { withShadowSteering, } from "../workflow-routing";
import {
  assemblePrompt,
  buildStep,
  confirmAndDispatch,
  confirmRun,
  previewSteps,
} from "../workflow-runner";
import {
  cancelSession,
  getSession,
  missingStepIds,
  nextStepId,
  type WorkflowSession,
} from "../workflow-session";
import {
  cancelPersistedSession,
  deletePersistedSession,
  loadPersistedSession,
  saveSession,
} from "../workflow-session-store";
import { runCreateGeneration, } from "./create";
import { msg, sys, } from "./i18n/system-message";
import {
  type CommandContext,
  type CommandHandler,
  type CommandResult,
  registerCommand,
  type SystemMessageDescriptor,
  type SystemMessageParam,
} from "./registry";

/**
 * Render the step preview for a freshly started run.
 * @param session - Active session
 * @returns Preview descriptor with steps + recommendations
 */
export function formatWorkflowPreview(session: WorkflowSession,): SystemMessageDescriptor {
  const lines: SystemMessageParam[] = [msg("assistant.workflow.previewHeader", { name: session.workflow.name, },),];
  for (const step of previewSteps(session.workflow,)) {
    const recs = step.recommendations.length > 0
      ? msg("assistant.workflow.stepRecommendations", { items: step.recommendations.join("; ",), },)
      : "";

    const opts = step.options !== undefined
      ? msg("assistant.workflow.stepOptions", { options: step.options.join(" | ",), },)
      : "";

    lines.push(msg("assistant.workflow.previewStep", {
      name: step.name,
      description: step.description ?? "",
      options: opts,
      recommendations: recs,
    },),);
  }

  return msg("assistant.workflow.preview", { lines, footer: msg("assistant.workflow.previewFooter",), },);
}

/**
 * Render run progress after a step fill.
 * @param session - Active session
 * @returns Progress descriptor + next-step prompt or confirmation prompt
 */
export function formatWorkflowProgress(session: WorkflowSession,): SystemMessageDescriptor {
  const filled = Object.keys(session.run.values,).length;
  const total = session.workflow.steps.length;
  const next = nextStepId(session,);
  if (next === undefined) {
    return msg("assistant.workflow.allStepsFilled", {
      name: session.workflow.name,
      total,
      prompt: assemblePrompt(session.workflow, session.run,),
      footer: msg("assistant.workflow.confirmFooter",),
    },);
  }

  const step = session.workflow.steps.find((s,) => s.id === next)!;
  return msg("assistant.workflow.stepSaved", {
    name: session.workflow.name,
    current: filled + 1,
    total,
    stepName: step.name,
    description: step.description
      ? msg("assistant.workflow.stepDescription", { description: step.description, },)
      : "",
  },);
}

/**
 * Fill the next unfilled step from a plain message.
 * @param session - Active session
 * @param value - Raw message content
 * @returns Progress descriptor, or the validation error message
 */
export function fillNextStep(session: WorkflowSession, value: string,): SystemMessageDescriptor {
  const next = nextStepId(session,);
  if (next === undefined) {
    return msg("assistant.workflow.allFilled",);
  }

  try {
    buildStep(session.workflow, session.run, next, value,);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error,);
    return msg("assistant.workflow.stepRejected", { reason, },);
  }

  return formatWorkflowProgress(session,);
}

/**
 * Active run for a command: memory first, persisted second (restart cover).
 * @param ctx - Command context
 * @returns Live or rehydrated session, or undefined
 */
async function activeSession(ctx: CommandContext,): Promise<WorkflowSession | undefined> {
  const live = getSession(ctx.chatId,);
  if (live) { return live; }
  if (!ctx.db || !ctx.config) { return undefined; }
  const workflows = Object.values(ctx.config.templates?.workflows?.workflows ?? {},);
  return loadPersistedSession(ctx.db, ctx.chatId, workflows,);
}

/**
 * Confirm a fully-filled run and dispatch.
 * Entity workflows (`assistant-create` backend) feed the assembled prompt
 * into `/create` generation (preview, never direct persist); other backends
 * return the dispatch envelope for the caller to POST.
 * @param session - Active session
 * @param ctx - Command context
 * @returns Dispatch result or graceful degradation
 */
export async function confirmSession(
  session: WorkflowSession,
  ctx: CommandContext,
): Promise<CommandResult> {
  // Only required steps gate dispatch — optional steps (`required === false`)
  // are auto-skipped, consistent with nextStepId/fillNextStep.
  const missing = missingStepIds(session,);
  if (missing.length > 0) {
    return sys("assistant.workflow.incomplete", { missing: missing.join(", ",), },);
  }

  confirmRun(session.run,);
  let prompt = assemblePrompt(session.workflow, session.run,);
  prompt = withShadowSteering(prompt, await loadShadowSteering(ctx,),);
  let dispatch;
  try {
    dispatch = confirmAndDispatch(session.workflow, session.run, prompt,);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error,);
    return sys("assistant.workflow.dispatchFailed", { reason, },);
  }

  if (dispatch.backend !== "assistant-create") {
    cancelSession(ctx.chatId,);
    if (ctx.db) { await deletePersistedSession(ctx.db, ctx.chatId,); }
    return sys("assistant.workflow.dispatched", { name: session.workflow.name, target: dispatch.target, }, {
      action: "workflow-dispatch",
      actionPayload: { workflowId: session.workflow.id, ...dispatch, prompt, },
    },);
  }

  const token = dispatch.target.split(" ",)[1] ?? "";
  const { db, config, } = ctx;
  if (!db || !config) {
    return sys("assistant.workflow.createUnavailableNoContext",);
  }

  let complete: Parameters<typeof runCreateGeneration>[2];
  let model: string | undefined;
  try {
    const resolved = await resolveProvider({ config: config as never, db, userId: ctx.userId, },);
    complete = resolved.provider.complete.bind(resolved.provider,);
    model = resolved.resolvedModel;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error,);
    return sys("assistant.workflow.createUnavailable", { reason, },);
  }

  const result = await runCreateGeneration([token, prompt,], ctx, complete, model,);
  if (result.action === "create-entity-preview") {
    cancelSession(ctx.chatId,);
    await deletePersistedSession(db, ctx.chatId,);
  }

  return result;
}

/**
 * Load GM shadow-note steering for the chat (GM role only).
 * Non-GM chats get no steering — shadow notes must never leak.
 * @param ctx - Command context
 * @returns Formatted steering block, or empty string
 */
async function loadShadowSteering(ctx: CommandContext,): Promise<string> {
  const { db, } = ctx;
  if (!db) { return ""; }
  const chat = await db
    .selectFrom("chats",)
    .select("gm_config",)
    .where("id", "=", ctx.chatId,)
    .executeTakeFirst();

  const role = chat?.gm_config
    ? jsonParseOr<{ assistantRole?: string }>(chat.gm_config, {},).assistantRole
    : undefined;

  if (role !== "gm") { return ""; }
  return formatShadowSteering(await fetchUnrevealedShadowNotes(db, ctx.chatId,),);
}

/** Register /workflow or one of its top-level aliases with the shared gate. */
function registerWorkflowCommand(name: string, handler: CommandHandler,): void {
  registerCommand(name, handler, {
    requiredRole: ChatParticipantRole.Member,
    capabilities: ["write-chat", "read-lore", "write-world", "write-character", "write-lore", "network",],
  },);
}

/**
 * Cancel the active run for this chat (memory + persisted), reporting whether one existed.
 * @param ctx - Command context
 * @returns Cancellation confirmation or no-active-run message
 */
async function cancelActiveSession(ctx: CommandContext,): Promise<CommandResult> {
  const session = await activeSession(ctx,);
  const hadMemory = session !== undefined;
  if (hadMemory) { cancelSession(ctx.chatId,); }
  const hadPersisted = ctx.db ? await cancelPersistedSession(ctx.db, ctx.chatId,) : false;
  return sys(hadMemory || hadPersisted ? "assistant.workflow.cancelled" : "assistant.workflow.noActiveRun",);
}

/**
 * Confirm the active run for this chat, or report that none is active.
 * @param ctx - Command context
 * @returns Dispatch result or no-active-run hint
 */
async function confirmActiveSession(ctx: CommandContext,): Promise<CommandResult> {
  const session = await activeSession(ctx,);
  if (!session) { return sys("assistant.workflow.noActiveRunHint",); }
  return confirmSession(session, ctx,);
}

/**
 * Amend one step of the active run (`/refine <step> <value>`), resetting prior confirmation.
 * @param args - Positional args: step id followed by the replacement value
 * @param ctx - Command context
 * @returns Updated progress/prompt, usage, or validation error
 */
async function refineActiveSession(args: string[], ctx: CommandContext,): Promise<CommandResult> {
  const session = await activeSession(ctx,);
  if (!session) { return sys("assistant.workflow.noActiveRunHint",); }

  const [stepId, ...valueParts] = args;
  if (!stepId || valueParts.length === 0) {
    const steps = session.workflow.steps.map((step,) => step.id).join(", ",);
    return sys("assistant.workflow.refineUsage", { steps, },);
  }

  try {
    buildStep(session.workflow, session.run, stepId, valueParts.join(" ",),);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error,);
    return sys("assistant.workflow.stepRejected", { reason, },);
  }

  // A changed step invalidates any earlier confirmation.
  session.run.confirmed = false;
  if (ctx.db) { await saveSession(ctx.db, ctx.chatId, session,); }
  return sys(formatWorkflowProgress(session,),);
}

registerWorkflowCommand("workflow", async (args, ctx,): Promise<CommandResult> => {
  const sub = (args[0] ?? "status").toLowerCase();
  if (sub === "cancel") { return cancelActiveSession(ctx,); }

  const session = await activeSession(ctx,);
  if (!session) { return sys("assistant.workflow.noActiveRunHint",); }
  if (sub === "confirm") { return confirmSession(session, ctx,); }
  return sys(formatWorkflowProgress(session,),);
},);

/** Top-level aliases: `/confirm`, `/cancel` and `/refine` drive the per-chat workflow session. */
registerWorkflowCommand("confirm", (_args, ctx,) => confirmActiveSession(ctx,),);
registerWorkflowCommand("cancel", (_args, ctx,) => cancelActiveSession(ctx,),);
registerWorkflowCommand("refine", (args, ctx,) => refineActiveSession(args, ctx,),);
