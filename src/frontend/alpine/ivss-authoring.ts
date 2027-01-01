// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 354
// Cohesive single-purpose Alpine root for the IVSS scenario authoring tree; splitting
// its state/action handlers would add cross-module coupling for a gate unblock.

/**
 * IVSS scenario authoring tree.
 *
 * `init()` owns the first load (the view is reachable by anonymous visitors,
 * so an `hx-trigger="load"` would 401 on every anonymous render). Every write
 * reloads the tree from the server: rendered order and status always mirror
 * persisted rows instead of a client-side guess.
 */
import {
  CutType,
  FragmentOperation,
  SceneMode,
} from "../../db/enums-generation";
import { apiFetch, } from "./htmx.js";
import { t, } from "./i18n";
import type {
  IvssAssembly,
  IvssAssemblyAccepted,
  IvssAuthoringState,
  IvssFragmentPatch,
  IvssRowKind,
  IvssRunAccepted,
  IvssScenarioDetail,
  IvssScenarioSummary,
  IvssScenePatch,
  IvssShot,
  IvssShotPatch,
} from "./ivss-authoring-types";
import { jsonBody, safeJsonParse, } from "./json";

const PREFIX = "/api/v1/ivss";

/** Strict PATCH whitelists — anything else (status/output on fragments) 400s. */
const SCENE_PATCH_KEYS = ["sortOrder", "locationId", "mode", "durationFrames", "fps", "seed", "status",] as const;
const SHOT_PATCH_KEYS = [
  "sortOrder",
  "startMs",
  "endMs",
  "description",
  "cutType",
  "cameraJson",
  "narration",
] as const;

const FRAGMENT_PATCH_KEYS = [
  "operation",
  "transition",
  "promptSnapshot",
  "galleryAssetId",
  "caption",
  "inputAssets",
  "cutInMs",
  "cutOutMs",
  "sortOrder",
  "seed",
  "durationFrames",
  "mode",
  "workflowId",
  "workflowHash",
  "workflowVersion",
] as const;

/** Keep only whitelisted keys present on `patch` (drops forbidden keys). */
function whitelist<T extends object,>(patch: T, keys: readonly string[],): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const key of keys) {
    if (key in patch) { body[key] = Reflect.get(patch, key,); }
  }

  return body;
}

const JSON_HEADERS = { "Content-Type": "application/json", };

/** Reflect every API action's progress and failure in one place. */
async function withBusy(
  target: Pick<IvssAuthoringState, "busy" | "error">,
  work: () => Promise<void>,
): Promise<void> {
  target.busy = true;
  target.error = "";
  try {
    await work();
  } catch (err) {
    target.error = err instanceof Error ? err.message : String(err,);
  } finally {
    target.busy = false;
  }
}

/** @param res - successful apiFetch response */
async function readJson<T,>(res: Response,): Promise<T> {
  const parsed = safeJsonParse<T>(await res.text(),);
  if (!parsed.ok) { throw parsed.error; }
  return parsed.value;
}

/**
 * Ids of the sibling group a row belongs to, in rendered order.
 * @param tree - currently rendered tree
 * @param kind - row kind
 * @param id - row to locate
 */
function orderedIds(
  tree: IvssScenarioDetail | null,
  kind: IvssRowKind,
  id: string,
): string[] {
  if (!tree) { return []; }
  if (kind === "scene") { return tree.scenes.map((scene,) => scene.id); }
  if (kind === "shot") {
    const owner = tree.scenes.find((scene,) => scene.shots.some((shot,) => shot.id === id));
    return owner ? owner.shots.map((shot,) => shot.id) : [];
  }

  const owner = tree.scenes.find((scene,) => scene.fragments.some((fragment,) => fragment.id === id));
  return owner ? owner.fragments.map((fragment,) => fragment.id) : [];
}

/** @returns the Alpine component object for `x-data` */
export function ivssAuthoring(): IvssAuthoringState {
  /** Bumped per list load; a stale response is dropped before it writes state. */
  let scenariosLoads = 0;
  return {
    scenarios: [],
    scenarioId: "",
    tree: null,
    error: "",
    busy: false,
    modes: Object.values(SceneMode,),
    operations: Object.values(FragmentOperation,),
    cutTypes: Object.values(CutType,),
    draftScenario: { worldId: "", title: "", },
    draftScene: {
      mode: SceneMode.TextToVideo,
      durationFrames: 120,
      fps: 24,
      locationId: "",
      seed: "",
    },
    draftShot: {
      sceneId: "",
      startMs: 0,
      endMs: 2000,
      description: "",
      cutType: CutType.HardCut,
    },
    draftFragment: {
      sceneId: "",
      shotId: "",
      operation: FragmentOperation.Render,
      workflowId: "",
      workflowHash: "",
      transition: CutType.HardCut,
      seed: "",
      durationFrames: 120,
      promptSnapshot: "",
    },
    assemblies: [],
    runJob: null,
    draftAssembly: { workflowId: "", workflowHash: "", workflowVersion: "", },

    init(): Promise<void> {
      if (!globalThis.__USER_ID) {
        this.error = t("errors.signInToAuthorIvss",);
        return Promise.resolve();
      }

      return this.loadScenarios();
    },

    loadScenarios(): Promise<void> {
      const load = ++scenariosLoads;
      return withBusy(this, async () => {
        try {
          const list = await readJson<IvssScenarioSummary[]>(
            await apiFetch(`${PREFIX}/scenarios`,),
          );

          if (load === scenariosLoads) { this.scenarios = list; }
        } catch (err) {
          if (load !== scenariosLoads) { return; }
          throw err;
        }
      },);
    },

    loadTree(): Promise<void> {
      if (!this.scenarioId) { return Promise.resolve(); }
      const id = this.scenarioId;
      if (this.tree !== null && this.tree.id !== id) { this.assemblies = []; }
      return withBusy(this, async () => {
        try {
          const tree = await readJson<IvssScenarioDetail>(
            await apiFetch(`${PREFIX}/scenarios/${encodeURIComponent(id,)}`,),
          );

          if (this.scenarioId !== id) { return; }
          this.tree = tree;
        } catch (err) {
          if (this.scenarioId !== id) { return; }
          throw err;
        }
      },);
    },

    createScenario(): Promise<void> {
      const { worldId, title, } = this.draftScenario;
      return withBusy(this, async () => {
        const created = await readJson<IvssScenarioSummary>(
          await apiFetch(`${PREFIX}/scenarios`, {
            method: "POST",
            headers: JSON_HEADERS,
            body: jsonBody({ worldId, title, },),
          },),
        );

        this.scenarioId = created.id;
        await this.loadScenarios();
        await this.loadTree();
      },);
    },

    addScene(): Promise<void> {
      const scenarioId = this.scenarioId;
      if (!scenarioId) { return Promise.resolve(); }
      const draft = this.draftScene;
      return withBusy(this, async () => {
        const body: Record<string, unknown> = {
          mode: draft.mode,
          durationFrames: draft.durationFrames,
          fps: draft.fps,
        };

        if (draft.locationId) { body.locationId = draft.locationId; }
        if (draft.seed) { body.seed = draft.seed; }
        await apiFetch(`${PREFIX}/scenarios/${encodeURIComponent(scenarioId,)}/scenes`, {
          method: "POST",
          headers: JSON_HEADERS,
          body: jsonBody(body,),
        },);

        await this.loadTree();
      },);
    },

    addShot(sceneId: string,): Promise<void> {
      if (!sceneId) { return Promise.resolve(); }
      const draft = this.draftShot;
      return withBusy(this, async () => {
        await apiFetch(`${PREFIX}/scenes/${encodeURIComponent(sceneId,)}/shots`, {
          method: "POST",
          headers: JSON_HEADERS,
          body: jsonBody({
            startMs: draft.startMs,
            endMs: draft.endMs,
            description: draft.description,
            cutType: draft.cutType,
          },),
        },);

        await this.loadTree();
      },);
    },

    addFragment(sceneId: string, shotId: string | null,): Promise<void> {
      if (!sceneId) { return Promise.resolve(); }
      const draft = this.draftFragment;
      return withBusy(this, async () => {
        const body: Record<string, unknown> = {
          operation: draft.operation,
          workflowId: draft.workflowId,
          workflowHash: draft.workflowHash,
          transition: draft.transition,
        };

        if (shotId) { body.shotId = shotId; }
        if (draft.seed) { body.seed = draft.seed; }
        if (draft.durationFrames) { body.durationFrames = draft.durationFrames; }
        if (draft.promptSnapshot) { body.promptSnapshot = draft.promptSnapshot; }
        await apiFetch(`${PREFIX}/scenes/${encodeURIComponent(sceneId,)}/fragments`, {
          method: "POST",
          headers: JSON_HEADERS,
          body: jsonBody(body,),
        },);

        await this.loadTree();
      },);
    },

    runFragment(fragmentId: string,): Promise<void> {
      if (!fragmentId) { return Promise.resolve(); }
      return withBusy(this, async () => {
        const accepted = await readJson<IvssRunAccepted>(
          await apiFetch(`${PREFIX}/fragments/${encodeURIComponent(fragmentId,)}/run`, {
            method: "POST",
            headers: JSON_HEADERS,
            body: jsonBody({},),
          },),
        );

        this.runJob = { fragmentId: accepted.fragmentId, jobId: accepted.jobId, };
        await this.loadTree();
      },);
    },

    loadAssemblies(): Promise<void> {
      const scenarioId = this.scenarioId;
      if (!scenarioId) { return Promise.resolve(); }
      return withBusy(this, async () => {
        const list = await readJson<IvssAssembly[]>(
          await apiFetch(`${PREFIX}/scenarios/${encodeURIComponent(scenarioId,)}/assemblies`,),
        );

        if (this.scenarioId !== scenarioId) { return; }
        this.assemblies = list;
      },);
    },

    startAssembly(): Promise<void> {
      const scenarioId = this.scenarioId;
      if (!scenarioId) { return Promise.resolve(); }
      const { workflowId, workflowHash, workflowVersion, } = this.draftAssembly;
      return withBusy(this, async () => {
        const body: Record<string, unknown> = { workflowId, workflowHash, };
        if (workflowVersion) { body.workflowVersion = workflowVersion; }
        await readJson<IvssAssemblyAccepted>(
          await apiFetch(`${PREFIX}/scenarios/${encodeURIComponent(scenarioId,)}/assembly`, {
            method: "POST",
            headers: JSON_HEADERS,
            body: jsonBody(body,),
          },),
        );

        await this.loadAssemblies();
      },);
    },

    shotsFor(sceneId: string,): IvssShot[] {
      if (!this.tree || !sceneId) { return []; }
      return this.tree.scenes.find((scene,) => scene.id === sceneId)?.shots ?? [];
    },

    /** Scene change invalidates the previously picked shot. */
    onFragmentSceneChange(): void {
      this.draftFragment.shotId = "";
    },

    patchScene(id: string, patch: IvssScenePatch,): Promise<void> {
      if (!id) { return Promise.resolve(); }
      return withBusy(this, async () => {
        await apiFetch(`${PREFIX}/scenes/${encodeURIComponent(id,)}`, {
          method: "PATCH",
          headers: JSON_HEADERS,
          body: jsonBody(whitelist(patch, SCENE_PATCH_KEYS,),),
        },);

        await this.loadTree();
      },);
    },

    patchShot(id: string, patch: IvssShotPatch,): Promise<void> {
      if (!id) { return Promise.resolve(); }
      return withBusy(this, async () => {
        await apiFetch(`${PREFIX}/shots/${encodeURIComponent(id,)}`, {
          method: "PATCH",
          headers: JSON_HEADERS,
          body: jsonBody(whitelist(patch, SHOT_PATCH_KEYS,),),
        },);

        await this.loadTree();
      },);
    },

    patchFragment(id: string, patch: IvssFragmentPatch,): Promise<void> {
      if (!id) { return Promise.resolve(); }
      return withBusy(this, async () => {
        await apiFetch(`${PREFIX}/fragments/${encodeURIComponent(id,)}`, {
          method: "PATCH",
          headers: JSON_HEADERS,
          body: jsonBody(whitelist(patch, FRAGMENT_PATCH_KEYS,),),
        },);

        await this.loadTree();
      },);
    },

    move(kind: IvssRowKind, id: string, delta: number,): Promise<void> {
      const ids = orderedIds(this.tree, kind, id,);
      const at = ids.indexOf(id,);
      const to = at + delta;
      if (at < 0 || to < 0 || to >= ids.length) { return Promise.resolve(); }
      const next = ids.slice();
      const [moved,] = next.splice(at, 1,);
      if (moved === undefined) { return Promise.resolve(); }
      next.splice(to, 0, moved,);
      return withBusy(this, async () => {
        await apiFetch(`${PREFIX}/reorder`, {
          method: "POST",
          headers: JSON_HEADERS,
          body: jsonBody({ kind, ids: next, },),
        },);

        await this.loadTree();
      },);
    },

    remove(kind: IvssRowKind, id: string,): Promise<void> {
      if (!confirm(t("toasts.confirmDeleteIvssRow", { kind, id, },),)) { return Promise.resolve(); }
      return withBusy(this, async () => {
        await apiFetch(`${PREFIX}/${kind}s/${encodeURIComponent(id,)}`, {
          method: "DELETE",
        },);

        await this.loadTree();
      },);
    },
  };
}

(globalThis as unknown as Record<string, unknown>).ivssAuthoring = ivssAuthoring;
