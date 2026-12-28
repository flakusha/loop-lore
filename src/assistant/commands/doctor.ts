// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/assistant/commands/doctor.ts
//
// /doctor — render the setup-state checks as guided setup output.
//
// Read-only: reports `setupChecks` (the same module the setup-state endpoint
// and the boot readiness line consume), changes nothing. SECRET RULE: output
// carries check ids + ok/off + static next steps only — the raw `hint` text
// is never rendered, because provider errors and thrown messages can carry
// paths or secret-adjacent values.

import { MIN_PII_SECRET_LENGTH, } from "../../config/load/pii-safety";
import { type SetupCheck, setupChecks, } from "../../routes/setup/checks";
import { msg, sys, } from "./i18n/system-message";
import {
  type CommandResult,
  registerCommand,
  type SystemMessageDescriptor,
  type SystemMessageParam,
} from "./registry";

/**
 * Operator-safe next step per stable check id. Static text on purpose: never
 * interpolated with env values, probe errors, or filesystem paths.
 */
const NEXT_STEPS: Record<string, SystemMessageDescriptor> = {
  "env.pii": msg("assistant.doctor.nextEnvPii", { min: MIN_PII_SECRET_LENGTH, },),
  "provider.health": msg("assistant.doctor.nextProviderHealth",),
  "smk": msg("assistant.doctor.nextSmk",),
  "model.roles": msg("assistant.doctor.nextModelRoles",),
  "native": msg("assistant.doctor.nextNative",),
  "tls": msg("assistant.doctor.nextTls",),
};

/** Guidance for a check id the map does not know yet (never the raw hint). */
const FALLBACK_STEP = msg("assistant.doctor.nextFallback",);

/**
 * Render setup checks as guided output: ids + ok/off + next steps only.
 * @param checks - The `setupChecks` probe results, in stable order
 * @returns Report descriptor listing every check with guidance for the failing ones
 */
export function renderDoctorReport(checks: SetupCheck[],): SystemMessageDescriptor {
  const passed = checks.filter((check,) => check.ok).length;
  const lines: SystemMessageParam[] = [msg("assistant.doctor.summary", { passed, total: checks.length, },), "",];
  for (const check of checks) {
    if (check.ok) {
      lines.push(msg("assistant.doctor.okLine", { id: check.id, },),);
    } else {
      lines.push(msg("assistant.doctor.offLine", { id: check.id, step: NEXT_STEPS[check.id] ?? FALLBACK_STEP, },),);
    }
  }

  return msg("assistant.doctor.report", { lines, },);
}

registerCommand("doctor", async (_args, ctx,): Promise<CommandResult> => {
  if (!ctx.config) {
    return sys("assistant.doctor.noConfig",);
  }

  const checks = await setupChecks(ctx.config, ctx.db,);
  return sys(renderDoctorReport(checks,),);
}, { capabilities: ["read-chat",], },);
