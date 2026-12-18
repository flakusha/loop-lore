// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// `/harness <profile> <prompt>` - run one turn on an external ACP harness
// (TASK-harness-production-dispatch-path-runturn-caller-tasktype-mem).
//
// This is the production caller of the outbound ACP stack: it hands the
// prompt to the composed runtime, and the turn's transcript lands in this
// chat as message rows (the assistant answer plus one row per finished tool
// call). The isolation gate, the ToS dispatch guard and the permission queue
// all sit inside the dispatch - this command never reaches around them.

import { WIRE_EFFORT_LEVELS, } from "../../aux-pipeline/effort-levels";
import { ChatParticipantRole, } from "../../db/enums";
import { type HarnessEffortLevel, } from "../../integrations/harness/adapter-types";
import { getHarnessAdminFileConfig, } from "../../integrations/harness/admin-settings";
import {
  dispatchHarnessTurn,
  type DispatchHarnessTurnOptions,
  HarnessDispatchError,
} from "../../integrations/harness/dispatch";
import { isConfiguredHarnessModel, } from "../../integrations/harness/model-config";
import { getHarnessRuntime, } from "../../integrations/harness/runtime";
import { toNumberOr, } from "../../utils/parse-number";
import { type CommandContext, type CommandResult, registerCommand, } from "./registry";

/** A harness turn may run for minutes - the guard's default 10s is too short. */
const HARNESS_LIMITS = { timeoutMs: 600_000, memoryMb: 512, };

/** How to call the command, with the profiles this server knows. */
function usage(): string {
  const profiles = getHarnessAdminFileConfig().profiles.map((profile,) => profile.name);
  const known = profiles.length > 0 ? profiles.join(", ",) : "none configured";
  return [
    "**Usage:** `/harness <profile> <prompt>`",
    "**Options:** `--model <provider/id> --priority <number> --effort <none|low|medium|high> --persona <id>` before the profile.",
    "",
    `Runs one turn on an external ACP harness and answers in this chat. Configured profiles: ${known}.`,
  ].join("\n",);
}

/** Narrow a raw flag value to the shared wire effort vocabulary. */
function isEffortLevel(value: string,): value is HarnessEffortLevel {
  return (WIRE_EFFORT_LEVELS as readonly string[]).includes(value,);
}

/**
 * Run the turn the caller asked for, or explain why it did not run.
 * @param args - the profile name, then the prompt words
 * @param ctx - the chat binding and the caller's identity
 * @returns the command result (the turn's answer lands as chat rows).
 */
async function runHarnessTurn(args: string[], ctx: CommandContext,): Promise<CommandResult> {
  const runtime = getHarnessRuntime();
  if (!runtime) {
    return {
      handled: true,
      systemMessage: "**Harness unavailable:** the ACP integration is disabled or not configured.",
    };
  }

  const options: { model?: string; priority?: number; effort?: HarnessEffortLevel; persona?: string } = {};
  let words = args;
  while (
    words.length >= 2 &&
    (words[0] === "--model" || words[0] === "--priority" || words[0] === "--effort" || words[0] === "--persona")
  ) {
    const [flag, value, ...tail] = words;
    if (value === undefined) { break; }
    if (flag === "--effort") {
      if (!isEffortLevel(value,)) {
        return {
          handled: true,
          systemMessage: `**Harness dispatch refused** (invalid_effort): "${value}" is not one of ${
            WIRE_EFFORT_LEVELS.join(", ",)
          }`,
        };
      }

      options.effort = value;
    } else if (flag === "--priority") {
      const priority = toNumberOr(value, Number.NaN,);
      if (!Number.isFinite(priority,)) {
        return {
          handled: true,
          systemMessage: `**Harness dispatch refused** (invalid_priority): "${value}" is not a number`,
        };
      }

      options.priority = priority;
    } else if (flag === "--persona") {
      options.persona = value;
    } else {
      options.model = value;
    }

    words = tail;
  }

  const [profile, ...rest] = words;
  const prompt = rest.join(" ",).trim();
  if (!profile || !prompt) { return { handled: true, systemMessage: usage(), }; }
  if (!ctx.db || !ctx.userId) {
    return {
      handled: true,
      systemMessage: "**Harness unavailable:** this chat has no authenticated actor.",
    };
  }

  if (options.model !== undefined && !isConfiguredHarnessModel(options.model, profile,)) {
    return {
      handled: true,
      systemMessage:
        `**Harness dispatch refused** (model_not_allowed): model "${options.model}" is not configured for profile "${profile}"`,
    };
  }

  try {
    const dispatchOptions: DispatchHarnessTurnOptions & { model?: string; priority?: number } = {
      runtime,
      role: ctx.userRole ?? null,
      userId: ctx.userId,
      profile,
      prompt,
      database: ctx.db,
      chatId: ctx.chatId,
      // The turn answers AS the chat's character; without one (a chat with no
      // persona) the caller's own actor carries the rows.
      actorId: ctx.currentCharacter?.id ?? ctx.userId,
      ...(options.model !== undefined ? { model: options.model, } : {}),
      ...(options.priority !== undefined ? { priority: options.priority, } : {}),
      ...(options.effort !== undefined ? { effort: options.effort, } : {}),
      ...(options.persona !== undefined ? { personaId: options.persona, } : {}),
    };

    const outcome = await dispatchHarnessTurn(dispatchOptions,);

    return {
      handled: true,
      systemMessage:
        `**Harness turn complete** - ${outcome.turn.profile} / ${outcome.turn.tier} / ${outcome.turn.model}.`,
      action: "harness-open",
      actionPayload: { tab: "harness", },
    };
  } catch (error) {
    if (error instanceof HarnessDispatchError) {
      return {
        handled: true,
        systemMessage: `**Harness dispatch refused** (${error.code}): ${error.message}`,
      };
    }

    throw error;
  }
}

registerCommand("harness", runHarnessTurn, {
  requiredRole: ChatParticipantRole.Member,
  // The turn runs an external process on the server and writes into the chat.
  // The ADMISSION decision is the dispatch's isolation gate, not this tag: an
  // admin runs the turn directly, a plain member runs it under its own
  // thread binding (a per-thread principal, a secret mount, the thread's dir
  // as the FS root). Without a binding the gate refuses the caller, so the
  // admin-only posture is kept where it decides.
  capabilities: ["write-chat",],
  limits: HARNESS_LIMITS,
},);
