// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 260
// Three POST routes share one ticket-store adapter.

/**
 * RSI task surface: `POST /api/v1/agent/tasks/{create,list,update}`.
 *
 * A thin adapter over `.plan/tickets/*.md` and the existing agent_actions
 * ownership records: no second state store and no git issue creation. All
 * three routes carry the same `agent:tickets` guard as the ticket lifecycle.
 */
import { Elysia, t, } from "elysia";
import fs from "node:fs";
import { join, resolve, } from "node:path";
import { AgentTokenScope, } from "../../db/enums";
import { lintBriefing, } from "../../plan/briefing-linter";
import { HttpStatus, jsonError, jsonResponse, } from "../../routes/http-utils";
import { ErrorResponse, } from "../../validation/schemas";
import { requireAgentScope, } from "./auth";
import { agentTokenOf, } from "./commit";
import { MIN_TICKET_SCORE, } from "./tickets";
import {
  auditTicketAction,
  CLOSE_ACTION,
  closeMarkdown,
  filedBy,
  hasLinkedReference,
  OPEN_ACTION,
  readStatus,
  SLUG_RE,
} from "./tickets-helpers";
import type { AgentRouteOpts, } from "./types";

const UPDATE_ACTION = "tasks_update";
const SHARED_ERRORS = { 401: ErrorResponse, 403: ErrorResponse, 422: ErrorResponse, 429: ErrorResponse, };

// ponytail: local mirror of the pinned giwt status-vocab; import it if this
// route ever needs the full alias/fixup logic as a runtime dependency.
const STATUSES = [
  "Not Started",
  "In Progress",
  "Blocked",
  "Done",
  "Wontfix",
  "Postponed",
] as const;

interface CreateBody {
  slug: string;
  markdown: string;
  force?: boolean;
}

interface ListBody {
  status?: string;
}

interface UpdateBody {
  slug: string;
  status: string;
  resolution?: string;
  reference?: string;
}

interface TaskSummary {
  slug: string;
  status: string;
}

/** @param status - caller value
 * @returns true for a canonical ticket status */
function isKnownStatus(status: string,): boolean {
  return (STATUSES as readonly string[]).includes(status,);
}

/** @param dir - ticket directory
 * @returns sorted slugs of plain markdown tickets */
function listSlugs(dir: string,): string[] {
  if (!fs.existsSync(dir,)) { return []; }
  return fs.readdirSync(dir,)
    .filter((name,) => name.endsWith(".md",) && SLUG_RE.test(name.slice(0, -3,),))
    .map((name,) => name.slice(0, -3,))
    .sort();
}

/** @param opts - database, tickets dir and limiter seams
 * @param prefix - mount prefix (`/api/v1` in production)
 * @returns Elysia plugin with the three POST task routes */
export function tasksRoutes(opts: AgentRouteOpts, prefix = "/api",): Elysia {
  const database = opts.database;
  const ticketsDir = resolve(
    opts.ticketsDir ?? join(opts.repoRoot ?? process.cwd(), ".plan/tickets",),
  );

  const guard = requireAgentScope(AgentTokenScope.Tickets, opts,);
  const pathFor = (slug: string,) => join(ticketsDir, `${slug}.md`,);

  return new Elysia({ name: "agent-tasks", },)
    .post(
      `${prefix}/agent/tasks/create`,
      async (ctx,) => {
        const token = agentTokenOf(ctx,);
        if (!token) { return jsonError({ message: "Agent context missing", status: 500, },); }

        const body: CreateBody = ctx.body;
        // One shared ownership-audit row for this request.
        const audit = (result: string, extra: Record<string, unknown> = {},) =>
          auditTicketAction(database, ctx.request, OPEN_ACTION, token, body.slug, result, extra,);

        const path = pathFor(body.slug,);
        if (!SLUG_RE.test(body.slug,)) {
          await audit("rejected", { reason: "invalid_slug", },);
          return jsonError({ message: "Invalid ticket slug", status: HttpStatus.BadRequest, },);
        }

        if (fs.existsSync(path,)) {
          await audit("rejected", { reason: "duplicate", },);
          return jsonError({ message: "Task already exists", status: HttpStatus.Conflict, },);
        }

        const lint = lintBriefing(body.markdown, {
          kind: body.slug.startsWith("BUG-",) ? "BUG" : undefined,
        },);

        if (lint.score < MIN_TICKET_SCORE && body.force !== true) {
          await audit("rejected", { reason: "low_score", score: lint.score, },);
          return jsonError({
            message: `Briefing scored ${lint.score}/5 (${lint.verdict}); add the missing sections or pass force=true`,
            status: HttpStatus.Conflict,
            data: { score: lint.score, verdict: lint.verdict, suggestions: lint.suggestions, },
          },);
        }

        fs.mkdirSync(ticketsDir, { recursive: true, },);
        fs.writeFileSync(path, body.markdown.endsWith("\n",) ? body.markdown : `${body.markdown}\n`, "utf8",);
        await audit("success", { score: lint.score, },);
        return jsonResponse({
          data: {
            slug: body.slug,
            path,
            score: lint.score,
            verdict: lint.verdict,
            status: readStatus(body.markdown,) ?? "Not Started",
          },
        }, HttpStatus.Created,);
      },
      {
        body: t.Object({
          slug: t.String({ minLength: 1, maxLength: 121, },),
          markdown: t.String({ minLength: 1, },),
          force: t.Optional(t.Boolean(),),
        },),
        response: {
          ...SHARED_ERRORS,
          201: t.Object({
            data: t.Object({
              slug: t.String(),
              path: t.String(),
              score: t.Number(),
              verdict: t.String(),
              status: t.String(),
            },),
          },),
          400: ErrorResponse,
          409: ErrorResponse,
          500: ErrorResponse,
        },
        beforeHandle: [guard,] as any,
        detail: {
          summary: "File a task ticket",
          description:
            "Scores the briefing with the five-axis linter and writes `.plan/tickets/<slug>.md`. Scores below 3 return 409 unless force=true. Ownership is recorded in agent_actions via the shared ticket helpers.",
          tags: ["Agent API", "Tasks",],
        },
      },
    )
    .post(
      `${prefix}/agent/tasks/list`,
      async (ctx,) => {
        const body: ListBody = ctx.body;
        const tasks: TaskSummary[] = listSlugs(ticketsDir,).map((slug,) => ({
          slug,
          status: readStatus(fs.readFileSync(pathFor(slug,), "utf8",),) ?? "Not Started",
        }));

        const filtered = body.status === undefined
          ? tasks
          : tasks.filter((task,) => task.status === body.status);

        return jsonResponse({ data: { tasks: filtered, total: filtered.length, }, },);
      },
      {
        body: t.Object({ status: t.Optional(t.String({ maxLength: 64, },),), },),
        response: {
          ...SHARED_ERRORS,
          200: t.Object({
            data: t.Object({
              tasks: t.Array(t.Object({ slug: t.String(), status: t.String(), },),),
              total: t.Number(),
            },),
          },),
        },
        beforeHandle: [guard,] as any,
        detail: {
          summary: "List task tickets",
          description: "Reads ticket status from the markdown headers; an optional status filters the result.",
          tags: ["Agent API", "Tasks",],
        },
      },
    )
    .post(
      `${prefix}/agent/tasks/update`,
      async (ctx,) => {
        const token = agentTokenOf(ctx,);
        if (!token) { return jsonError({ message: "Agent context missing", status: 500, },); }

        const body: UpdateBody = ctx.body;
        // eslint-disable-next-line local/options-object-params -- local audit shorthand mirrors the positional auditTicketAction call
        const audit = (action: string, result: string, extra: Record<string, unknown> = {},) =>
          auditTicketAction(database, ctx.request, action, token, body.slug, result, extra,);

        if (!SLUG_RE.test(body.slug,)) {
          await audit(UPDATE_ACTION, "rejected", { reason: "invalid_slug", },);
          return jsonError({ message: "Invalid ticket slug", status: HttpStatus.BadRequest, },);
        }

        if (!isKnownStatus(body.status,)) {
          await audit(UPDATE_ACTION, "rejected", { reason: "invalid_status", status: body.status, },);
          return jsonError({
            message: "Unknown task status",
            status: HttpStatus.BadRequest,
            data: { allowed: STATUSES, },
          },);
        }

        if (!(await filedBy(database, body.slug, token.id,))) {
          await audit(UPDATE_ACTION, "forbidden", { reason: "not_owner", },);
          return jsonError({ message: "Only the filing agent may update this task", status: HttpStatus.Forbidden, },);
        }

        const path = pathFor(body.slug,);
        if (!fs.existsSync(path,)) {
          await audit(UPDATE_ACTION, "rejected", { reason: "missing", },);
          return jsonError({ message: "Task not found", status: HttpStatus.NotFound, },);
        }

        const markdown = fs.readFileSync(path, "utf8",);
        const resolution = body.resolution?.trim() ?? "";
        const reference = body.reference?.trim() ?? "";
        if (body.status === "Done" && (resolution === "" || !hasLinkedReference(reference,))) {
          await audit(CLOSE_ACTION, "rejected", { reason: "no_reference_or_resolution", },);
          return jsonError({
            message: "Done requires a resolution and a linked commit or PR",
            status: HttpStatus.BadRequest,
          },);
        }

        const updated = body.status === "Done"
          ? closeMarkdown(markdown, resolution, reference, token.id,)
          : markdown
            .replace(/^\*\*Status:\*\*\s*.+$/im, `**Status:** ${body.status}`,)
            .replace(/^\*\*Status\*\*:\s*.+$/im, `**Status**: ${body.status}`,);

        if (updated === markdown) {
          await audit(UPDATE_ACTION, "rejected", { reason: "no_status_header", },);
          return jsonError({ message: "Task has no Status header", status: HttpStatus.UnprocessableEntity, },);
        }

        fs.writeFileSync(path, updated, "utf8",);
        await audit(body.status === "Done" ? CLOSE_ACTION : UPDATE_ACTION, "success", {
          status: body.status,
        },);

        return jsonResponse({ data: { slug: body.slug, status: body.status, }, },);
      },
      {
        body: t.Object({
          slug: t.String({ minLength: 1, maxLength: 121, },),
          status: t.String({ minLength: 1, maxLength: 64, },),
          resolution: t.Optional(t.String({ maxLength: 10_000, },),),
          reference: t.Optional(t.String({ maxLength: 256, },),),
        },),
        response: {
          ...SHARED_ERRORS,
          200: t.Object({
            data: t.Object({
              slug: t.String(),
              status: t.String(),
            },),
          },),
          400: ErrorResponse,
          404: ErrorResponse,
          500: ErrorResponse,
        },
        beforeHandle: [guard,] as any,
        detail: {
          summary: "Update an own-filed task status",
          description:
            "Accepts the canonical plan status vocabulary; Done requires a resolution and linked reference and reuses the ticket close transform.",
          tags: ["Agent API", "Tasks",],
        },
      },
    );
}
