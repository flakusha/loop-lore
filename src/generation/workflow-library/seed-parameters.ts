// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * The parameters a seeded workflow library row declares.
 *
 * A row that declares no parameters can never be built: `buildWorkflowGraph`
 * rejects a graph whose `{{placeholders}}` all go unresolved, and the seeded
 * rows used to be written with an empty parameter list. The parameters are
 * therefore derived from the graph's own placeholders, and the metadata comes
 * from the builtin template with the same id so the two cannot drift apart.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { builtinTemplates, } from "../../image-edit/templates/builtin";
import type { TemplateParameter, } from "../../image-edit/types";
import { jsonParseOr, jsonStringifyOr, } from "../../utils";
import { toDate, } from "../../utils/date";
import type { ComfyUIWorkflow, } from "../providers/comfyui";
import type { WorkflowPayload, } from "../template-types";
import { collectPlaceholders, PRESERVED_LITERAL_DEFAULTS, } from "../workflow-substitutor";
import type { ValidateWorkflowOptions, } from "./validate";
import { validateWorkflowPayload, } from "./validate";

/**
 * Category and builtin id behind a versioned export (`img2img-v1` -> `img2img`).
 * @param id - workflow id from the file basename
 */
export function baseWorkflowId(id: string,): string {
  return id.replace(/-v\d+$/, "",);
}

/**
 * The parameters a seeded graph needs: one per `{{placeholder}}` in its body.
 *
 * The metadata comes from the builtin template with the same id, so the
 * seeded row and the builtin declare the same parameter (same type, label,
 * default and bounds). A placeholder the builtin does not declare gets a
 * plain string parameter, using any literal the graph used to carry as its
 * default so an unfilled value keeps the shipped behavior.
 * @param id - Workflow id (the file's basename)
 * @param body - The workflow graph
 * @returns {TemplateParameter[]}
 */
export function deriveParameters(id: string, body: ComfyUIWorkflow,): TemplateParameter[] {
  const placeholders = collectPlaceholders(body,);
  const builtin = builtinTemplates.find((template,) => template.id === baseWorkflowId(id,));
  const parameters: TemplateParameter[] = [];
  const declared = new Set<string>();

  for (const parameter of builtin?.parameters ?? []) {
    if (!placeholders.has(parameter.name,)) { continue; }
    parameters.push(parameter,);
    declared.add(parameter.name,);
  }

  for (const name of [...placeholders,].toSorted()) {
    if (declared.has(name,)) { continue; }
    const preserved = PRESERVED_LITERAL_DEFAULTS[name];
    parameters.push({
      name,
      type: typeof preserved === "number" ? "number" : "string",
      label: name,
      default: preserved ?? "",
    },);
  }

  return parameters;
}

/**
 * Derive the parameters a stored row is missing and write them back.
 *
 * Only the broken shape is repaired: no declared parameters while the body
 * still carries `{{placeholders}}`. Such a row can never be built, so the
 * parameters are derived from the row's OWN body — an operator's edit to the
 * body is kept. A row that already declares parameters is left alone.
 * @param database - Kysely handle
 * @param row - The stored row's payload
 * @param id - Workflow id
 * @param options - Converted-mode exemption ids for probe-ingested rows
 * @returns {Promise<boolean>} True when the row was repaired
 */
export async function repairParameters(
  database: Kysely<DB>,
  row: { payload: string },
  id: string,
  options: ValidateWorkflowOptions = {},
): Promise<boolean> {
  const parsed = jsonParseOr<unknown>(row.payload, null,);
  if (!parsed || typeof parsed !== "object") { return false; }

  const payload = parsed as WorkflowPayload;
  if (!payload.body || !Array.isArray(payload.parameters,)) { return false; }
  if (payload.parameters.length > 0) { return false; }

  const placeholders = collectPlaceholders(payload.body,);
  if (placeholders.size === 0) { return false; }

  const parameters = deriveParameters(id, payload.body,);
  if (parameters.length === 0) { return false; }

  const validated = validateWorkflowPayload({ ...payload, parameters, }, options,);
  if (!validated.ok) { return false; }

  await database
    .updateTable("prompt_templates",)
    .set({ payload: jsonStringifyOr(validated.payload,), updated_at: toDate().toISOString(), },)
    .where("id", "=", id,)
    .execute();

  return true;
}

/** Prompt inputs a fresh disk source may bind that stale seeded rows leave empty. */
const PROMPT_INPUT_NAMES = ["prompt", "negative_prompt",] as const;

/**
 * Whether a stored payload carries an empty `prompt`/`negative_prompt` input.
 *
 * Gates the disk re-read in the seed: rows without an unbound prompt input
 * keep the cheap already-in-library path and are never re-converted.
 * @param payloadText - Stored row payload JSON
 * @returns {boolean}
 */
export function hasUnboundPromptInput(payloadText: string,): boolean {
  const parsed = jsonParseOr<unknown>(payloadText, null,);
  if (!parsed || typeof parsed !== "object") { return false; }
  const body = (parsed as WorkflowPayload).body;
  if (!body || typeof body !== "object") { return false; }
  return Object.values(body,).some((node,) => PROMPT_INPUT_NAMES.some((name,) => node.inputs?.[name] === ""));
}

/**
 * Whether a stored payload carries a literal `batch_size: 1` latent input.
 *
 * Gates the same disk re-read as {@link hasUnboundPromptInput}: rows
 * seeded before `{{batch_size}}` was bound hold the shipped literal `1`,
 * which a Seed Now must re-bind; any other literal is an operator choice.
 * @param payloadText - Stored row payload JSON
 * @returns {boolean}
 */
export function hasLiteralBatchSizeInput(payloadText: string,): boolean {
  const parsed = jsonParseOr<unknown>(payloadText, null,);
  if (!parsed || typeof parsed !== "object") { return false; }
  const body = (parsed as WorkflowPayload).body;
  if (!body || typeof body !== "object") { return false; }
  return Object.values(body,).some((node,) => node.inputs?.batch_size === 1);
}

/**
 * Re-bind empty prompt inputs on a stale seeded row from the fresh disk source.
 *
 * Surgical by design: only `prompt`/`negative_prompt` inputs that are empty
 * strings in the stored body AND whole-string `{{placeholder}}` bindings in
 * the fresh body are copied over, plus a stored literal `batch_size: 1`
 * re-bound to a fresh `"{{batch_size}}"` (any other batch literal is an
 * operator choice and stays untouched); every other node input, the declared
 * parameters, and all row metadata keep the operator-stored values. Missing
 * parameters for newly bound placeholders are merged in (never replacing
 * declared ones), then the payload is revalidated before writing.
 *
 * ponytail: an operator who deliberately emptied a prompt input gets it
 * re-bound on the next seed — upgrade path is a seeded-row fingerprint so
 * only rows byte-identical to a previous seed refresh wholesale.
 * @param database - Kysely handle
 * @param row - The stored row payload
 * @param id - Workflow id
 * @param freshBody - Body read from the current disk source (UI original conversion or API graph)
 * @param options - Converted-mode exemption ids for validation
 * @returns {Promise<boolean>} True when the row was refreshed
 */
export async function refreshStalePromptBindings(
  database: Kysely<DB>,
  row: { payload: string },
  id: string,
  freshBody: WorkflowPayload["body"],
  options: ValidateWorkflowOptions = {},
): Promise<boolean> {
  const parsed = jsonParseOr<unknown>(row.payload, null,);
  if (!parsed || typeof parsed !== "object") { return false; }

  const payload = parsed as WorkflowPayload;
  if (!payload.body || !Array.isArray(payload.parameters,)) { return false; }

  const body = structuredClone(payload.body,);
  let changed = false;
  for (const [nodeId, freshNode,] of Object.entries(freshBody,)) {
    const node = body[nodeId];
    if (node === undefined) { continue; }
    for (const name of PROMPT_INPUT_NAMES) {
      const fresh = freshNode.inputs?.[name];
      if (
        node.inputs?.[name] === "" &&
        typeof fresh === "string" &&
        /^\{\{[^}]+\}\}$/.test(fresh,)
      ) {
        node.inputs[name] = fresh;
        changed = true;
      }
    }

    const freshBatch = freshNode.inputs?.batch_size;
    if (node.inputs?.batch_size === 1 && freshBatch === "{{batch_size}}") {
      node.inputs.batch_size = freshBatch;
      changed = true;
    }
  }

  if (!changed) { return false; }

  const declared = new Set(payload.parameters.map((parameter,) => parameter.name),);
  const parameters = [
    ...payload.parameters,
    ...deriveParameters(id, body,).filter((parameter,) => !declared.has(parameter.name,)),
  ];

  const validated = validateWorkflowPayload({ ...payload, body, parameters, }, options,);
  if (!validated.ok) { return false; }

  await database
    .updateTable("prompt_templates",)
    .set({ payload: jsonStringifyOr(validated.payload,), updated_at: toDate().toISOString(), },)
    .where("id", "=", id,)
    .execute();

  return true;
}
