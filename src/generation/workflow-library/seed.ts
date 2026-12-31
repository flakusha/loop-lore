// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 600

/**
 * Seeds the workflow library from `configs/workflows/*.json` on boot.
 *
 * INSERT-IF-ABSENT, never update. The DB is the source of truth once a row
 * exists; `configs/` only contributes workflows that are not in the library
 * yet. That gives the operator both behaviours they need from one rule:
 *
 *   - dropping a new workflow into configs/ and restarting imports it;
 *   - editing a workflow in the admin UI is NOT clobbered on next restart.
 *
 * A re-syncing seed would silently revert every web edit on every restart,
 * and a delete-propagating seed would make a git branch switch destructive.
 * Neither is acceptable, so neither is implemented.
 *
 * ONE exception: a row that declares NO parameters while its body still
 * carries `{{placeholders}}` can never be built — `buildWorkflowGraph`
 * rejects it. The seed derives the parameters the body needs and writes them
 * back, which repairs the rows seeded before the parameters were derived.
 * An edited row is untouched: once it declares its own parameters, it is no
 * longer the broken shape.
 *
 * Filenames stay ids, so `configs/workflows/txt2img.json` imports as
 * `txt2img` and the existing loader's names remain valid.
 *
 * A UI-format file dropped in the scanned directory is converted against
 * the pinned object-info snapshot at seed time (no live server) and lands
 * as the same row shape an API-format file produces; see `readUiPayload`
 * for the loss/dead-node policy. API-format files are unchanged.
 */
import type { Kysely, } from "kysely";
import { readdir, readFile, } from "node:fs/promises";
import { basename, extname, join, } from "node:path";
import type { DB, } from "../../db/schema";
import type { ImageEditCategory, } from "../../image-edit/types";
import { getLogger, } from "../../logger";
import { jsonParseOr, jsonStringifyOr, } from "../../utils";
import { convertWorkflow, } from "../comfyui-converter/index";
import { loadPinnedObjectInfo, } from "../comfyui-converter/schema-authority";
import {
  type ApiGraph,
  type ObjectInfoSnapshot,
  type UiWorkflow,
  UNREFERENCED_LIVE_CLASSES,
} from "../comfyui-converter/types";
import { deriveParameters as deriveMarkedParameters, } from "../comfyui-params/derive";
import { sniffWorkflowFormat, } from "../comfyui-params/ingest";
import { comboErrors, runAcceptanceProbe, } from "../comfyui-params/probe";
import type { DeriveResult, } from "../comfyui-params/types";
import type { WorkflowPayload, } from "../template-types";
import { configureWorkflowLoaderDirs, } from "../workflow-loader/loader";
import { findDeadNodes, isValidWorkflow, } from "../workflow-loader/workflow-validation";
import { applyNodeOverrides, } from "../workflow-substitutor";
import { BINDINGS_FILE, loadWorkflowBindings, parametersForSpec, } from "./binding-config";
import type { WorkflowBindingConfig, WorkflowBindingSpec, } from "./bindings";
import { resolveWorkflowDirs, } from "./folder";
import { invalidateWorkflowRegistry, } from "./hydrate";
import {
  baseWorkflowId,
  deriveParameters,
  hasLiteralBatchSizeInput,
  hasUnboundPromptInput,
  refreshStalePromptBindings,
  repairParameters,
} from "./seed-parameters";
import { CATEGORIES, validateWorkflowPayload, } from "./validate";

/**
 * Sinks that make a graph a video workflow. The image-edit library has no
 * video pipeline, so seeding one under a default `txt2img` category hands the
 * image provider a graph it cannot submit. A node-class rule stays
 * deterministic and leaves the shipped SaveImage/SaveImageAdvanced graphs
 * alone.
 */
const VIDEO_SINK_CLASSES: ReadonlySet<string> = new Set([
  "DaSiWaH3ClipAssemble",
  "DaSiWa_EnhancedVideoCombine",
  "SaveVideo",
  "VHS_VideoCombine",
],);

/** Audio-only sinks are as unusable as video sinks in the image-edit library. */
const AUDIO_SINK_CLASSES: ReadonlySet<string> = new Set(["SaveAudio",],);
/**
 * Category for a seeded file, from its name.
 *
 * A bare API-format graph has no category field. The shipped files are named
 * after the category they implement (`img2img.json` is an img2img workflow), so
 * that name is the category. Anything else falls back to txt2img, which the
 * operator can correct in the admin UI.
 *
 * Getting this wrong is not cosmetic: `SDServerEditProvider.execute` switches
 * on `template.category` to pick a dispatch, so a mislabelled workflow runs
 * the wrong pipeline.
 * @param id - Workflow id (the file's basename)
 */
function categoryFor(id: string,): ImageEditCategory {
  const base = baseWorkflowId(id,);
  return CATEGORIES.includes(base as ImageEditCategory,) ? base as ImageEditCategory : "txt2img";
}

/**
 * Workflow ids backed by a non-empty UI original in `originals/`.
 *
 * The API graph for such an id is a generated artifact, not a source: the
 * seed converts the original first and only falls back to the API file when
 * the original cannot produce a row (INSERT-IF-ABSENT then keeps the first
 * successful row).
 * @param scanDir - Workflow directory that may hold an `originals/` child
 * @returns Target workflow ids (`<name>-v1`) with a non-empty original
 */
async function originalIds(scanDir: string,): Promise<Set<string>> {
  const ids = new Set<string>();
  let entries: string[];
  try {
    entries = await readdir(join(scanDir, "originals",),);
  } catch {
    return ids;
  }

  for (const entry of entries) {
    if (!entry.endsWith("-wf.json",)) { continue; }
    const text = await readFile(join(scanDir, "originals", entry,), "utf8",);
    const parsed = jsonParseOr<UiWorkflow | null>(text, null,);
    // Image sinks only: video/audio originals keep the existing file/config
    // path, whose library policy differs from the image-edit seed.
    if (parsed !== null && (parsed.nodes ?? []).length > 0 && outputKindForUi(parsed,) === "image") {
      ids.add(`${entry.slice(0, -"-wf.json".length,)}-v1`,);
    }
  }

  return ids;
}

/**
 * Note that a committed API graph is only a generated fallback.
 *
 * Transition note, not a compatibility alias: API graphs remain the runtime
 * contract, but the file under `configs/workflows/` is regenerated from the
 * UI original by `scripts/build-workflow-api.ts`. The log is removed with the
 * generated corpus.
 * @param id - Workflow id that also has a UI original
 */
function logDeprecatedApiSource(id: string,): void {
  getLogger().child({ module: "workflow-library-seed", },).info(
    "API workflow graph is a deprecated source; a UI original exists",
    { id, },
  );
}

/** What the seed did, for logging and for the boot caller. */
export interface SeedOutcome {
  imported: string[];
  /** Rows whose missing parameters were derived and written back. */
  repaired: string[];
  /** Seeded rows whose empty prompt inputs were re-bound from the disk source. */
  refreshed: string[];
  skipped: { id: string; reason: string }[];
}

/**
 * Owner for seeded rows.
 *
 * `prompt_templates.owner_id` is NOT NULL and cascades on user delete, so a
 * seeded workflow must belong to a real user row.
 *
 * Both `solo` and `admin` qualify. A default install runs in solo mode, where
 * the operator's account has `role = 'solo'` and there is *no* admin user until
 * the avatar seeder runs several steps later — matching on `admin` alone made
 * the seed silently skip on every fresh install, which a booted server proved
 * (`no admin user to own seeded workflows; skipping seed`) even though the unit
 * tests, which create an admin, passed. Oldest first so the choice is stable
 * across restarts.
 */
let ownerId: string | null = null;

/**
 * Test seam: forget the cached owner id.
 * @returns {void}
 */
export function resetSeedOwnerForTests(): void {
  ownerId = null;
}

async function resolveOwner(database: Kysely<DB>,): Promise<string | null> {
  if (ownerId !== null) { return ownerId; }
  const owner = await database
    .selectFrom("users",)
    .select("id",)
    .where("role", "in", ["solo", "admin",],)
    .orderBy("created_at", "asc",)
    .executeTakeFirst();

  // A miss is not cached: on a fresh install the seed runs before the first
  // user exists, and caching the miss made every later seed call skip too,
  // so the workflows never landed even once the operator's account did.
  if (!owner) { return null; }
  ownerId = owner.id;
  return ownerId;
}

/** Output kind for a UI file, from its node types (top level plus subgraph definitions). */
function outputKindForUi(workflow: UiWorkflow,): string {
  const types: string[] = [];

  for (const node of workflow.nodes ?? []) { types.push(node.type,); }
  for (const definition of workflow.definitions?.subgraphs ?? []) {
    for (const node of definition.nodes ?? []) { types.push(node.type,); }
  }

  if (types.some((type,) => VIDEO_SINK_CLASSES.has(type,))) { return "video"; }
  if (types.some((type,) => AUDIO_SINK_CLASSES.has(type,))) { return "audio"; }
  return "image";
}

/** Probe overrides for a converted body: node.input -> its first {{placeholder}}. */
function placeholderOverrides(body: WorkflowPayload["body"],): DeriveResult["overrides"] {
  const overrides = new Map<string, Record<string, string>>();

  for (const [nodeId, node,] of Object.entries(body,)) {
    for (const [input, value,] of Object.entries(node.inputs,)) {
      if (typeof value !== "string") { continue; }
      const match = /\{\{([^}]+)\}\}/.exec(value,);
      if (!match) { continue; }
      const fields = overrides.get(nodeId,) ?? {};
      fields[input] = `{{${match[1]}}}`;
      overrides.set(nodeId, fields,);
    }
  }

  return overrides;
}

/**
 * Convert one UI-format file against the pinned snapshot into a payload.
 *
 * Seed-time conversion policy (P4): conversion losses gate exactly like
 * ingest (P2) — any unresolved/pruned input on a surviving node skips
 * the row, named; there is no seed allowlist. Dead auxiliary nodes are
 * pruned and logged FIRST (file-loader plan §3.5), so losses recorded
 * only on pruned nodes do not gate; no-sink-at-all still rejects. Parameters come from the body placeholders via the same
 * derivation the API path uses, so a converted row has the API row shape.
 * The acceptance probe (including the empty-combo check) must be green.
 */
async function readUiPayload(
  workflow: UiWorkflow,
  id: string,
  spec: WorkflowBindingSpec | undefined,
  policy: WorkflowBindingConfig["bindingPolicy"],
  loadSnapshot: () => Promise<ObjectInfoSnapshot>,
): Promise<{ ok: true; payload: WorkflowPayload; unreferencedLive: string[] } | { ok: false; reason: string }> {
  let snapshot: ObjectInfoSnapshot;
  try {
    snapshot = await loadSnapshot();
  } catch (error) {
    return { ok: false, reason: `pinned object-info snapshot unavailable: ${String(error,)}`, };
  }

  let converted;
  try {
    converted = convertWorkflow(workflow, snapshot,);
  } catch (error) {
    return { ok: false, reason: `conversion failed: ${error instanceof Error ? error.message : String(error,)}`, };
  }

  let body = { ...converted.graph, } as WorkflowPayload["body"];
  if (Object.keys(body,).length === 0) {
    return { ok: false, reason: "converted workflow has no nodes (placeholder graph, not a workflow)", };
  }

  // Prune-and-log dead auxiliary nodes BEFORE the loss gate: a loss on a
  // node that does not survive into the row must not block it (§3.5).
  // findDeadNodes already excludes TERMINAL_SINK_CLASSES, which spreads
  // UNREFERENCED_LIVE_CLASSES, so the live-class filter/exemption below
  // is defensive (vacuous today) — kept so a future findDeadNodes change
  // cannot silently prune editor-live control nodes.
  const dead = findDeadNodes(body,);
  const pruned = dead.filter((nodeId,) => !UNREFERENCED_LIVE_CLASSES.has(body[nodeId]?.class_type ?? "",));
  for (const nodeId of pruned) { delete body[nodeId]; }
  if (pruned.length > 0) {
    getLogger().child({ module: "workflow-library-seed", },).warn(
      "pruned dead auxiliary nodes from converted workflow",
      { id, pruned, },
    );
  }

  const unreferencedLive = dead.filter((nodeId,) => !pruned.includes(nodeId,));

  // Loss gate (P2 semantics): losses naming surviving nodes skip the row.
  const losses = [
    ...converted.report.unresolvedInputs
      .filter((loss,) => Object.hasOwn(body, loss.node,))
      .map((loss,) => `unresolved input: ${loss.node}.${loss.input}`),
    ...converted.report.prunedDangling
      .filter((loss,) => Object.hasOwn(body, loss.node,))
      .map((loss,) => `pruned dangling input: ${loss.node}.${loss.input} (from ${loss.from})`),
  ];

  if (losses.length > 0) { return { ok: false, reason: losses.join("; ",), }; }

  // The editor save carries [p] marks, not {{placeholders}}: derive the marks
  // against the converted graph, inject them as whole-string placeholders,
  // then reuse the API-file parameter derivation so a UI row and its generated
  // API row declare the same parameters.
  try {
    const marked = deriveMarkedParameters({
      workflow,
      converted: body as ApiGraph,
      workflowId: id,
      snapshot,
    },);

    const overrides = new Map<string, Record<string, unknown>>();
    for (const [nodeId, fields,] of marked.overrides) {
      overrides.set(nodeId, { ...fields, },);
    }

    body = applyNodeOverrides(body, overrides,);
  } catch (error) {
    return {
      ok: false,
      reason: `parameter derivation failed: ${error instanceof Error ? error.message : String(error,)}`,
    };
  }

  const derived = deriveParameters(id, body,);
  const payload: WorkflowPayload = {
    body,
    category: categoryFor(id,),
    parameters: parametersForSpec(spec, derived, policy,),
    ...(spec === undefined ? {} : { bindings: spec, }),
    requiredNodes: [...new Set(Object.values(body,).map((node,) => node.class_type),),].toSorted(),
  };

  const overrides = placeholderOverrides(body,);
  try {
    const probe = runAcceptanceProbe({
      workflowId: id,
      graph: body,
      derived: { parameters: derived, overrides, },
      snapshot,
      expectedOutputKind: outputKindForUi(workflow,),
    },);

    if (!probe.ok) { return { ok: false, reason: probe.errors.join("; ",), }; }
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error,), };
  }

  // L5: the probe validated `derived`, but the payload stores the
  // spec-merged final set. Re-run combo membership against
  // payload.parameters so a spec-declared select default outside its
  // combo options skips by name instead of seeding unchecked.
  // Reachability today: UI files cannot co-occur with a spec —
  // `loadWorkflowBindings` rejects the whole config when a spec id\u0027s
  // graph is not API-valid, so `spec` is undefined on this path until
  // the loader admits UI graphs. Also note `spec.bindings` rules whose
  // parameter has no `{{}}` placeholder in the body never enter the
  // binding list below (built from `placeholderOverrides` only), so
  // their defaults stay unchecked here — placeholder binding itself is
  // still validated by `validateWorkflowPayload` downstream.
  if (spec !== undefined) {
    const bindings = [...overrides,].flatMap(([nodeId, fields,],) =>
      Object.entries(fields,).map(([inputName, token,],) => ({
        nodeId,
        inputName,
        parameterName: token.slice(2, -2,),
      }))
    );

    const finalErrors = comboErrors({ graph: body, snapshot, bindings, parameters: payload.parameters, },);
    if (finalErrors.length > 0) { return { ok: false, reason: finalErrors.join("; ",), }; }
  }

  // M1(a): a converted video/audio row whose id names no image-edit
  // category lands under the txt2img fallback (CATEGORIES has no
  // video/audio member) — category drives provider dispatch, so make
  // the mislabel loud in the log. (b) defaults-membership gating and
  // (c) taxonomy widening are operator-policy follow-ups, deferred.
  const outputKind = outputKindForUi(workflow,);
  if (outputKind !== "image" && !CATEGORIES.includes(baseWorkflowId(id,) as ImageEditCategory,)) {
    getLogger().child({ module: "workflow-library-seed", },).warn(
      "converted non-image workflow seeded under txt2img category fallback",
      { id, outputKind, category: payload.category, },
    );
  }

  return { ok: true, payload, unreferencedLive, };
}

/**
 * Read one workflow file into a storable payload, or explain why not.
 *
 * Seeded files are bare API-format graphs; the category and requiredNodes
 * metadata is library metadata the operator edits in the UI, while the
 * parameters are derived from the graph's own placeholders.
 * @param path - File to read
 * @param id - Workflow id (the file's basename)
 */
async function readPayload(
  path: string,
  id: string,
  spec: WorkflowBindingSpec | undefined,
  policy: WorkflowBindingConfig["bindingPolicy"],
  loadSnapshot: () => Promise<ObjectInfoSnapshot>,
): Promise<{ ok: true; payload: WorkflowPayload; unreferencedLive?: string[] } | { ok: false; reason: string }> {
  let text: string;
  try {
    text = await readFile(path, "utf8",);
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error,), };
  }

  const graph = jsonParseOr<unknown>(text, undefined,);
  if (graph === undefined) { return { ok: false, reason: "not valid JSON", }; }
  let format: string | undefined;
  try {
    format = sniffWorkflowFormat(graph,);
  } catch {
    format = undefined;
  }

  if (format === "ui") {
    return readUiPayload(graph as UiWorkflow, id, spec, policy, loadSnapshot,);
  }

  if (!isValidWorkflow(graph,)) {
    return { ok: false, reason: "not a loadable ComfyUI graph (needs a real output sink)", };
  }

  const classes = Object.values(graph as WorkflowPayload["body"],).map((node,) => node.class_type);
  if (classes.some((classType,) => VIDEO_SINK_CLASSES.has(classType,))) {
    return { ok: false, reason: "video workflow is not an image-edit template", };
  }

  if (classes.some((classType,) => AUDIO_SINK_CLASSES.has(classType,))) {
    return { ok: false, reason: "audio workflow is not an image-edit template", };
  }

  return {
    ok: true,
    payload: {
      body: graph as WorkflowPayload["body"],
      // A bare graph carries no category. When the file is named after a
      // category (img2img.json, inpaint.json) that name is the category;
      // otherwise fall back to txt2img, which the admin can correct in the UI.
      // Guessing txt2img unconditionally mislabelled img2img, and
      // `sd-server-provider` dispatches on this value.
      category: categoryFor(basename(path, ".json",),),
      parameters: parametersForSpec(spec, deriveParameters(id, graph as WorkflowPayload["body"],), policy,),
      ...(spec === undefined ? {} : { bindings: spec, }),
      // Declared from the graph itself (same derivation as the admin UI
      // ingest): every seeded export carries the exact node classes its
      // runtime needs, so the live `missingRequiredNodes` check on the admin
      // surface can flag a workflow whose node pack is absent. An empty
      // declaration would make that check vacuous.
      requiredNodes: [...new Set(classes,),].toSorted(),
    },
  };
}

/**
 * Converted-mode ids for a stored probe-passing row, else none.
 * @param payloadText - Stored row payload JSON
 * @param probeStatus - Stored probe gate state
 * @returns The row's own dead ids when converted, otherwise empty
 */
function convertedExemption(payloadText: string, probeStatus: string,): string[] {
  if (probeStatus !== "passing") { return []; }
  const stored = jsonParseOr<unknown>(payloadText, null,);
  if (typeof stored !== "object" || stored === null || Array.isArray(stored,)) { return []; }
  const body = (stored as { body?: unknown }).body;
  if (typeof body !== "object" || body === null || Array.isArray(body,)) { return []; }
  return findDeadNodes(body as WorkflowPayload["body"],);
}

/**
 * Import any workflow file that is not already in the library.
 *
 * Never throws for a single bad file: a malformed workflow is logged and
 * skipped so one bad JSON cannot stop the server from booting.
 * @param database - Kysely handle
 * @param dir - Single directory to scan (tests/one-off); omit to scan the
 *   resolved dirs: operator folder (env/system_config) first, then the
 *   shipped configs/workflows corpus (see ./folder.ts)
 * @returns {Promise<SeedOutcome>}
 */
export async function seedWorkflowLibrary(
  database: Kysely<DB>,
  dir?: string,
): Promise<SeedOutcome> {
  const log = getLogger().child({ module: "workflow-library-seed", },);
  const outcome: SeedOutcome = { imported: [], repaired: [], refreshed: [], skipped: [], };

  const dirs = await resolveWorkflowDirs(database, dir === undefined ? {} : { explicit: dir, },);
  // The resolved scan also points the file loader at the same dirs, so the
  // folder-based engines see the operator's exports. Explicit-dir calls
  // (tests) must not move the process-global loader.
  if (dir === undefined) { configureWorkflowLoaderDirs(dirs,); }

  const owner = await resolveOwner(database,);
  if (owner === null) {
    log.info("no admin user to own seeded workflows; skipping seed",);
    return outcome;
  }

  // Pinned snapshot, loaded lazily once and only if a UI-format file is
  // seeded — API-format seeding never touches it (back-compat).
  let pinnedSnapshot: ObjectInfoSnapshot | undefined;
  const loadSnapshot = async (): Promise<ObjectInfoSnapshot> => {
    pinnedSnapshot ??= await loadPinnedObjectInfo();
    return pinnedSnapshot;
  };

  const seedDirectory = async (scanDir: string,): Promise<void> => {
    const fromOriginals = basename(scanDir,) === "originals";
    let entries: string[];
    try {
      entries = await readdir(scanDir,);
    } catch (error) {
      log.info("no workflow directory to seed", { dir: scanDir, reason: String(error,), },);
      return;
    }

    const loaded = await loadWorkflowBindings(scanDir,);
    if (!loaded.ok) {
      log.warn(`ignoring invalid bindings config: ${join(scanDir, BINDINGS_FILE,)}`, {
        dir: scanDir,
        errors: loaded.errors,
      },);
    }

    const config = loaded.ok ? loaded.config : null;
    const originals = fromOriginals ? new Set<string>() : await originalIds(scanDir,);

    for (const entry of entries.toSorted()) {
      if (extname(entry,) !== ".json" || entry === BINDINGS_FILE) { continue; }
      if (fromOriginals && !entry.endsWith("-wf.json",)) { continue; }
      const id = fromOriginals
        ? `${entry.slice(0, -"-wf.json".length,)}-v1`
        : entry.replace(/\.json$/, "",);

      const existing = await database
        .selectFrom("prompt_templates",)
        .select(["id", "payload", "probe_status",],)
        .where("id", "=", id,)
        .executeTakeFirst();

      if (existing) {
        if (originals.has(id,)) { logDeprecatedApiSource(id,); }
        // Already in the library — the DB wins, always. Not an error, unless
        // the row still has the broken shape the seed used to write: no
        // declared parameters while its body carries placeholders. That row can
        // never be built, so the missing parameters are derived and written
        // back. A row the operator edited declares its own parameters and is
        // left alone. A probe-passing row revalidates in converted mode: its
        // graph came from the converter.
        const converted = convertedExemption(existing.payload, existing.probe_status,);
        if (await repairParameters(database, existing, id, { unreferencedLive: converted, },)) {
          outcome.repaired.push(id,);
          log.info("repaired workflow parameters", { id, },);
          continue;
        }

        // No-restart update path: a row seeded from an older disk source may
        // carry empty prompt inputs (or a literal batch_size: 1) the current source binds (the qwen
        // TextEncodeQwenImage21 case). Re-reading the source for such rows
        // only, re-bind exactly those inputs from it — the rest of the
        // stored payload (operator edits included) is preserved. This runs
        // on boot seed and on the admin Seed Now re-seed alike, so deploying
        // replaced workflow files needs no restart, only a Seed Now.
        // Precedence is unchanged: this pass scans UI originals first, then
        // the API graph, so a UI original wins when present and the accepted
        // API-format graph remains the fallback source.
        if (hasUnboundPromptInput(existing.payload,) || hasLiteralBatchSizeInput(existing.payload,)) {
          const fresh = await readPayload(
            join(scanDir, entry,),
            id,
            config?.workflows[id],
            config?.bindingPolicy ?? "augment",
            loadSnapshot,
          );

          if (
            fresh.ok &&
            await refreshStalePromptBindings(database, existing, id, fresh.payload.body, {
              unreferencedLive: [...converted, ...(fresh.unreferencedLive ?? []),],
            },)
          ) {
            outcome.refreshed.push(id,);
            log.info("refreshed stale workflow prompt bindings from disk source", { id, },);
            continue;
          }
        }

        outcome.skipped.push({ id, reason: "already in library", },);
        continue;
      }

      const read = await readPayload(
        join(scanDir, entry,),
        id,
        config?.workflows[id],
        config?.bindingPolicy ?? "augment",
        loadSnapshot,
      );

      if (!read.ok) {
        log.warn(`skipping workflow file: ${join(scanDir, entry,)}`, { id, reason: read.reason, },);
        // The originals pass is a source probe, not a catalog entry: the API
        // pass records the canonical skip for ids it also ships.
        if (!fromOriginals) { outcome.skipped.push({ id, reason: read.reason, },); }
        continue;
      }

      const validated = validateWorkflowPayload(
        read.payload,
        read.unreferencedLive === undefined ? {} : { unreferencedLive: read.unreferencedLive, },
      );

      if (!validated.ok) {
        log.warn("skipping invalid workflow", { id, errors: validated.errors, },);
        if (!fromOriginals) { outcome.skipped.push({ id, reason: validated.errors.join("; ",), },); }
        continue;
      }

      await database
        .insertInto("prompt_templates",)
        .values({
          id,
          owner_id: owner,
          modality: "workflow",
          name: id,
          description: null,
          model_family: null,
          payload: jsonStringifyOr(validated.payload,),
        },)
        .execute();

      outcome.imported.push(id,);
      log.info("imported workflow into library", { id, },);
    }
  };

  for (const scanDir of dirs) {
    // UI originals are the source; API graphs are generated fallbacks.
    await seedDirectory(join(scanDir, "originals",),);
    await seedDirectory(scanDir,);
  }

  // Pick up imported/repaired/refreshed rows without a restart: the next
  // registry hydration re-reads the library instead of serving the memoized
  // copy. (The file loader needs no equivalent — it re-stats files by mtime.)
  if (outcome.imported.length > 0 || outcome.repaired.length > 0 || outcome.refreshed.length > 0) {
    invalidateWorkflowRegistry();
  }

  return outcome;
}
