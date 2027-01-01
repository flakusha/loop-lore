// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Read-only client commands for plans + IVSS scenarios (GET only).
 * Descriptors + dispatch are exported for the orchestrator to wire into
 * client-command-list / client-commands; this module registers nothing.
 */
import {
  getPlan,
  getScenario,
  listPlanLinks,
  listPlans,
  listScenarios,
  type PlanningIvssResult,
  type PlanningIvssRow,
} from "../planning-ivss-api";
import { type CommandDescriptor, } from "./api";
import type { ChatHost, } from "./types";

/** Client-only commands this module adds to the completion/help strip. */
export const PLANNING_IVSS_COMMANDS: CommandDescriptor[] = [
  { name: "plans", descriptionKey: "commands.plans", },
  { name: "plan", descriptionKey: "commands.plan", },
  { name: "ivss", descriptionKey: "commands.ivss", },
];

/** @param row - loose server row @param key - field to read */
function field(row: PlanningIvssRow, key: string,): string {
  const value = row[key];
  return value === undefined || value === null ? "" : String(value,);
}

/** @param host - chat widget host @param content - system message text */
function say(host: ChatHost, content: string,): void {
  host.addMessage({ id: crypto.randomUUID(), role: "system", content, },);
}

/** Render one result as a system row (or an error line). */
function report<T,>(host: ChatHost, result: PlanningIvssResult<T>, format: (data: T,) => string,): void {
  if (!result.ok) {
    host.showError(result.error,);
    return;
  }

  say(host, format(result.data,),);
}

/** Flat `key: value` lines for object payloads. */
function summaryLines(row: PlanningIvssRow,): string {
  const lines = Object.entries(row,)
    .filter(([, value,],) => value !== undefined && value !== null && typeof value !== "object")
    .map(([key, value,],) => `${key}: ${String(value,)}`);

  return lines.length > 0 ? lines.join("\n",) : "(no data)";
}

/** @param value - unknown payload field */
function asRows(value: unknown,): PlanningIvssRow[] {
  return Array.isArray(value,) ? (value as PlanningIvssRow[]) : [];
}

/** Tree summary counts for one IVSS scenario detail payload. */
function scenarioSummary(row: PlanningIvssRow,): string {
  const scenes = asRows(row.scenes,);
  const shots = scenes.reduce((n, s,) => n + asRows(s.shots,).length, 0,);
  const fragments = scenes.reduce((n, s,) => n + asRows(s.fragments,).length, 0,);
  const lines = [
    `${field(row, "title",) || field(row, "id",)} (${field(row, "status",)})`,
    `scenes: ${scenes.length}, shots: ${shots}, fragments: ${fragments}, references: ${
      asRows(row.references,).length
    }, docs: ${asRows(row.docs,).length}`,
    ...scenes.map((s,) =>
      `- ${field(s, "id",)} [${field(s, "mode",)}] shots=${asRows(s.shots,).length} fragments=${
        asRows(s.fragments,).length
      }`
    ),
  ];

  return lines.join("\n",);
}

/**
 * Handle the read-only planning/IVSS slash verbs.
 * @param host - chat widget host (token, transcript sinks)
 * @param text - trimmed input starting with `/`
 * @returns true when the text was one of these commands
 */
export async function dispatchPlanningIvssCommand(host: ChatHost, text: string,): Promise<boolean> {
  const parts = text.trim().split(/\s+/,).filter(Boolean,);
  const verb = parts[0];
  const arg = parts[1];
  if (verb === "/plans") {
    const result = await listPlans(host.sessionToken,);
    report(
      host,
      result,
      (rows,) =>
        rows.length === 0
          ? "No plans."
          : `Plans (${rows.length}):\n${
            rows.map((r,) =>
              `- ${field(r, "id",)} ${field(r, "title",)} [${field(r, "state",)}${
                field(r, "kind",) ? ` ${field(r, "kind",)}` : ""
              }]`
            ).join("\n",)
          }`,
    );

    return true;
  }

  if (verb === "/plan") {
    if (!arg) {
      host.showError("Usage: /plan <id>",);
      return true;
    }

    const result = await getPlan({ id: arg, sessionToken: host.sessionToken, },);
    if (!result.ok) {
      host.showError(result.error,);
      return true;
    }

    const links = await listPlanLinks({ id: arg, sessionToken: host.sessionToken, },);
    const linkText = links.ok
      ? links.data.length === 0
        ? "links: (none)"
        : `links (${links.data.length}):\n${
          links.data.map((l,) => `- ${field(l, "from_id",)} -> ${field(l, "to_id",)} [${field(l, "relation",)}]`).join(
            "\n",
          )
        }`
      : `links: unavailable (${links.error})`;

    say(host, `${summaryLines(result.data,)}\n${linkText}`,);
    return true;
  }

  if (verb === "/ivss") {
    if (!arg) {
      const result = await listScenarios(host.sessionToken,);
      report(
        host,
        result,
        (rows,) =>
          rows.length === 0
            ? "No IVSS scenarios."
            : `IVSS scenarios (${rows.length}):\n${
              rows.map((r,) => `- ${field(r, "id",)} ${field(r, "title",)} [${field(r, "status",)}]`).join("\n",)
            }`,
      );

      return true;
    }

    const result = await getScenario({ id: arg, sessionToken: host.sessionToken, },);
    report(host, result, (row,) => scenarioSummary(row,),);
    return true;
  }

  return false;
}
