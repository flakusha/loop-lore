// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Per-user workflow selection for generation use cases.
 *
 * Defaults and the supported set per use case live in
 * `configs/workflow-defaults.json`; user overrides live in
 * `users.settings.workflowSelections`. Overrides are validated against the
 * configured set — an unknown id never reaches a generation call. A use case
 * that ships no catalogue (`audio.generate`, whose workflows the operator
 * supplies) has nothing to validate against: its explicit selection is
 * passed through and the loader surfaces a typed error.
 */
import type { Kysely, } from "kysely";
import fs from "node:fs";
import { join, } from "node:path";
import type { DB, } from "../db/schema";
import { jsonParseOr, } from "../utils";
import { getWorkflowLoader, } from "./workflow-loader";

/** Generation use cases that carry a selectable workflow. */
export type WorkflowUseCase =
  | "image.generate"
  | "image.edit"
  | "video.generate"
  | "audio.generate";

/** Configured default and allowed workflow ids for one use case. */
export interface WorkflowSelectionDefaults {
  supported: readonly string[];
  default: string;
}

/** Options for {@link resolveWorkflowForUseCase}. */
export interface ResolveWorkflowOptions {
  database: Kysely<DB>;
  userId: string;
  useCase: WorkflowUseCase;
  fallback?: string;
}

/** Options for {@link getWorkflowCatalog}. */
export interface CatalogOptions {
  database: Kysely<DB>;
  userId: string;
}

/** One use case's catalog row for the frontend selector. */
export interface WorkflowCatalogEntry {
  useCase: WorkflowUseCase;
  selected: string;
  supported: Array<{ id: string; label: string }>;
}

const USE_CASES: readonly WorkflowUseCase[] = [
  "image.generate",
  "image.edit",
  "video.generate",
  "audio.generate",
];

/**
 * Legacy image workflow ids still sent by chat routes; the ComfyUI image
 * engine normalizes them to their shipped -v1 catalog names.
 */
export const LEGACY_IMAGE_WORKFLOWS: readonly string[] = ["txt2img", "img2img",];

/** Human-readable label for an id ("minimax-h3-image" -> "Minimax H3 Image"). */
function labelFor(id: string,): string {
  return id
    .split(/[-_]/,)
    .filter((part,) => part.length > 0)
    .map((part,) => part[0]!.toUpperCase() + part.slice(1,))
    .join(" ",);
}

/**
 * Read the configured defaults from `configs/workflow-defaults.json`.
 * Missing or malformed entries degrade to an empty supported set rather
 * than throwing and taking down the catalog route.
 * @returns Defaults keyed by use case.
 */
export function getWorkflowDefaults(): Record<WorkflowUseCase, WorkflowSelectionDefaults> {
  const file = join(import.meta.dir, "../../configs", "workflow-defaults.json",);
  const raw = jsonParseOr<Partial<Record<WorkflowUseCase, Partial<WorkflowSelectionDefaults>>>>(
    fs.readFileSync(file, "utf8",),
    {},
  );

  const defaults = {} as Record<WorkflowUseCase, WorkflowSelectionDefaults>;

  for (const useCase of USE_CASES) {
    const entry = raw[useCase];
    defaults[useCase] = {
      supported: Array.isArray(entry?.supported,)
        ? entry.supported.filter((id,): id is string => typeof id === "string" && id.length > 0)
        : [],
      default: typeof entry?.default === "string" ? entry.default : "",
    };
  }

  return defaults;
}

/**
 * Validate an explicit image `workflow` request value at the image boundary.
 * A missing value is fine (the engine default applies); a non-string value is
 * an inline graph object, which is not a supported request shape — it passes
 * preflight as a valid graph but would then be looked up as a workflow
 * filename and fail as a misleading 502. A string must name a shipped image
 * catalog id, a legacy alias, or an operator-configured provider workflow;
 * unknown names would otherwise reach the provider loader and fail as 502.
 * @param workflow - the raw request value (typed loose at this boundary)
 * @param providerWorkflows - workflow names configured on ComfyUI providers
 * @returns the 400-class validation message, or undefined when acceptable
 */
export function imageWorkflowValidationError(
  workflow: unknown,
  providerWorkflows: readonly string[],
): string | undefined {
  if (workflow === undefined) { return undefined; }

  if (typeof workflow !== "string") {
    return "workflow must be a workflow name string; inline workflow graphs are not supported";
  }

  const defaults = getWorkflowDefaults();
  const known = new Set<string>([
    ...defaults["image.generate"].supported,
    ...defaults["image.edit"].supported,
    ...LEGACY_IMAGE_WORKFLOWS,
    ...providerWorkflows,
  ],);

  if (known.has(workflow,)) { return undefined; }

  const names = [...known,].sort().join(", ",);
  return `Unknown image workflow "${workflow}". Supported image workflows: ${names}`;
}

/**
 * Read one user's persisted selections, dropping unknown use cases and
 * non-string values.
 * @param database - Kysely DB handle.
 * @param userId - Owner of the settings row.
 * @returns Validated use-case-to-workflow map (possibly empty).
 */
export async function getUserWorkflowSelections(
  database: Kysely<DB>,
  userId: string,
): Promise<Partial<Record<WorkflowUseCase, string>>> {
  const user = await database
    .selectFrom("users",)
    .select("settings",)
    .where("id", "=", userId,)
    .executeTakeFirst();

  if (!user) { return {}; }

  const settings = jsonParseOr<Record<string, unknown>>(user.settings ?? "", {},);
  const raw = settings.workflowSelections;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw,)) { return {}; }

  const stored = raw as Record<string, unknown>;
  const selections: Partial<Record<WorkflowUseCase, string>> = {};
  for (const useCase of USE_CASES) {
    const id = stored[useCase];
    if (typeof id === "string" && id.length > 0) { selections[useCase] = id; }
  }

  return selections;
}

/**
 * Resolve the workflow for a use case: validated user override, then the
 * configured default, then the caller's fallback.
 * @param options
 * @returns Workflow id, or undefined when nothing is configured.
 */
export async function resolveWorkflowForUseCase({
  database,
  userId,
  useCase,
  fallback,
}: ResolveWorkflowOptions,): Promise<string | undefined> {
  const configured = getWorkflowDefaults()[useCase];
  if (!configured) { return fallback; }

  const stored = (await getUserWorkflowSelections(database, userId,))[useCase];
  // ponytail: an empty supported list means "no shipped catalogue for this
  // use case" (audio workflows are operator-supplied), not "nothing allowed" —
  // honour the stored id and let the loader/provider surface a typed error
  // instead of silently running a default, the way getWorkflowCatalog keeps
  // an explicit id.
  if (stored && (configured.supported.length === 0 || configured.supported.includes(stored,))) {
    return stored;
  }

  return configured.default || fallback;
}

/**
 * Build the per-user catalog from workflows actually loaded from disk. An
 * explicit selection is kept verbatim even when unknown — substituting the
 * default would persist a stale id back through the settings UI.
 * @param options
 * @returns One entry per use case.
 */
export async function getWorkflowCatalog({
  database,
  userId,
}: CatalogOptions,): Promise<WorkflowCatalogEntry[]> {
  const defaults = getWorkflowDefaults();
  const selections = await getUserWorkflowSelections(database, userId,);
  const available = new Set(await getWorkflowLoader().listWorkflows(),);

  return USE_CASES.map((useCase,) => {
    const configured = defaults[useCase];
    const supported = configured.supported.filter((id,) => available.has(id,));

    const stored = selections[useCase];
    // ponytail: no validity recheck — an explicit id survives rejection so the
    // loader can surface a typed error instead of silently running a default.
    const selected = stored ?? (available.has(configured.default,) ? configured.default : "");

    return {
      useCase,
      selected,
      supported: supported.map((id,) => ({ id, label: labelFor(id,), })),
    };
  },);
}
