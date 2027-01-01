/**
 * Workflow Loader Tests
 *
 * Pins directory scan, validation skips, substitution, and errors.
 *
 * getWorkflowLoader is a process-global singleton (first workflowsDir wins),
 * so this file resets it in beforeAll (resetWorkflowLoaderForTests, mirroring
 * resetHealthCache) and uses its own fixture directory — otherwise
 * image-engine/convenience tests that bind it to configs/workflows (which
 * ships img2img) make the fixture assertions see a ghost workflow.
 */
import { afterAll, beforeAll, describe, expect, it, } from "bun:test";
import { mkdir, mkdtemp, rm, stat, utimes, writeFile, } from "node:fs/promises";
import { join, } from "node:path";
import { createLogger, } from "../../logger/index.js";
import { NotFoundError, } from "../../routes/http-utils/status";
import {
  configureWorkflowLoaderDirs,
  describeUnloadableWorkflow,
  getWorkflowLoader,
  resetWorkflowLoaderForTests,
} from "./loader.js";

/** The fixture dir of this run. It is per-run (mkdtemp), so a leftover file
 * of an earlier run cannot poison the exact-set assertion and two parallel
 * runs never share a directory. */
let DIR = "";
// Node "5" must be linked from, and node "6" is a terminal sink, or strict
// ingest rejects the fixture as a graph with a dead node.
const WORKFLOW = {
  "5": { class_type: "CLIPTextEncode", inputs: { text: "{{prompt}}", cfg: 1, }, },
  "6": { class_type: "SaveImage", inputs: { images: ["5", 0,], }, },
};

/** A graph whose node "5" is linked from nothing and is not a terminal sink. */
const WORKFLOW_WITH_DEAD_NODE = {
  "5": { class_type: "CLIPTextEncode", inputs: { text: "{{prompt}}", cfg: 1, }, },
};

/** A Note-only stub: ComfyUI rejects Note at submit, so ingest must skip it. */
const WORKFLOW_NOTE_ONLY = {
  "1": { class_type: "Note", inputs: { text: "PLACEHOLDER", }, },
};

/** An upstream editor save: UI format (nodes array), not an API graph. */
const WORKFLOW_UI_FORMAT = {
  nodes: [{ id: 1, type: "KSampler", pos: [0, 0,], size: [0, 0,], inputs: [], outputs: [], },],
};

async function fixtures(): Promise<void> {
  await mkdir(DIR, { recursive: true, },);
  await writeFile(`${DIR}/txt2img.json`, JSON.stringify(WORKFLOW,),);
  await writeFile(`${DIR}/broken.json`, "{not json",);
  await writeFile(`${DIR}/empty.json`, "{}",);
  await writeFile(`${DIR}/readme.txt`, "ignored",);
  await writeFile(`${DIR}/deadnode.json`, JSON.stringify(WORKFLOW_WITH_DEAD_NODE,),);
  await writeFile(`${DIR}/noteonly.json`, JSON.stringify(WORKFLOW_NOTE_ONLY,),);
  await writeFile(`${DIR}/uiformat.json`, JSON.stringify(WORKFLOW_UI_FORMAT,),);
}

beforeAll(async () => {
  resetWorkflowLoaderForTests();
  await mkdir(".tmp", { recursive: true, },);
  DIR = await mkdtemp(join(".tmp", "wf-fixtures-loader-",),);
  await fixtures();
},);

// The fixture dir belongs to this run alone (mkdtemp), so the cleanup cannot
// race a parallel run that writes into the same directory.
afterAll(async () => {
  await rm(DIR, { recursive: true, force: true, },);
},);

function inputOf(workflow: unknown, nodeId: string,): Record<string, unknown> {
  if (!workflow || typeof workflow !== "object") { throw new Error("not a workflow object",); }
  const node = (workflow as Record<string, unknown>)[nodeId];
  if (!node || typeof node !== "object" || !("inputs" in node)) {
    throw new Error(`node ${nodeId} has no inputs`,);
  }

  const inputs: unknown = node.inputs;
  if (!inputs || typeof inputs !== "object") { throw new Error("inputs not an object",); }
  return inputs as Record<string, unknown>;
}

describe("getWorkflowLoader", () => {
  it("lists only valid workflows and substitutes vars", async () => {
    createLogger({ level: "error", },);
    await fixtures();
    const loader = getWorkflowLoader(DIR,);
    // deadnode.json has a dead CLIPTextEncode; noteonly.json has no real sink.
    expect(await loader.listWorkflows(),).toEqual(["txt2img",],);
    const loaded = await loader.loadWorkflow({ name: "txt2img", vars: { prompt: "cat", }, },);
    expect(inputOf(loaded, "5",).text,).toBe("cat",);
  });

  it("fails closed naming unbound placeholders when vars are supplied", async () => {
    await fixtures();
    const loader = getWorkflowLoader(DIR,);
    await expect(loader.loadWorkflow({ name: "txt2img", vars: {}, },),)
      .rejects.toThrow(/prompt/,);

    await expect(loader.loadWorkflow({ name: "txt2img", vars: { other: 1, }, },),)
      .rejects.toThrow(/prompt/,);
  });

  it("refuses to load a workflow with a dead node", async () => {
    await fixtures();
    const loader = getWorkflowLoader(DIR,);
    expect(await loader.listWorkflows(),).not.toContain("deadnode",);
    await expect(loader.loadWorkflow({ name: "deadnode", },),).rejects.toThrowError("not found",);
  });

  it("refuses to load a Note-only placeholder", async () => {
    await fixtures();
    const loader = getWorkflowLoader(DIR,);
    expect(await loader.listWorkflows(),).not.toContain("noteonly",);
    await expect(loader.loadWorkflow({ name: "noteonly", },),).rejects.toThrowError("not found",);
  });

  it("applies node overrides and returns raw workflows", async () => {
    await fixtures();
    const loader = getWorkflowLoader(DIR,);
    const loaded = await loader.loadWorkflow({
      name: "txt2img",
      nodeOverrides: new Map([["5", { cfg: 9, },],],),
    },);

    expect(inputOf(loaded, "5",).cfg,).toBe(9,);
    expect(await loader.getRawWorkflow("missing",),).toBeNull();
  });

  it("reloads an overwritten workflow without a directory mtime change", async () => {
    const dir = await mkdtemp(".tmp/wf-loader-mtime-",);
    const file = join(dir, "graph.json",);
    const graph = (text: string,) => ({
      "5": { class_type: "CLIPTextEncode", inputs: { text, }, },
      "6": { class_type: "SaveImage", inputs: { images: ["5", 0,], }, },
    });

    try {
      await writeFile(file, JSON.stringify(graph("FIRST",),),);
      const dirMtimeBefore = (await stat(dir,)).mtimeMs;

      resetWorkflowLoaderForTests();
      const loader = getWorkflowLoader(dir,);
      expect(inputOf(await loader.loadWorkflow({ name: "graph", },), "5",).text,).toBe("FIRST",);

      await writeFile(file, JSON.stringify(graph("SECOND",),),);
      // Force a strictly newer file mtime without touching the directory.
      const later = new Date(Date.now() + 60_000,);
      await utimes(file, later, later,);
      expect((await stat(dir,)).mtimeMs,).toBe(dirMtimeBefore,);

      expect(inputOf(await loader.loadWorkflow({ name: "graph", },), "5",).text,).toBe("SECOND",);
    } finally {
      resetWorkflowLoaderForTests();
      await rm(dir, { recursive: true, force: true, },);
    }
  });

  it("throws for unknown workflows", async () => {
    await fixtures();
    const loader = getWorkflowLoader(DIR,);
    await expect(loader.loadWorkflow({ name: "nope", },),).rejects.toThrowError("not found",);
  });

  it("throws a typed 404-shaped error for unknown workflows", async () => {
    await fixtures();
    const loader = getWorkflowLoader(DIR,);
    let caught: unknown;
    try {
      await loader.loadWorkflow({ name: "typed-missing", },);
    } catch (error) {
      caught = error;
    }

    expect(caught,).toBeInstanceOf(NotFoundError,);
    expect((caught as Error).message,).toContain("not found",);
  });
});

describe("multi-dir loader (operator folder + shipped corpus)", () => {
  it("merges dirs, shadows same-name workflows from the best dir, and reconfigures", async () => {
    resetWorkflowLoaderForTests();
    const operator = await mkdtemp(join(".tmp", "wf-loader-operator-",),);
    try {
      const shadow = JSON.parse(JSON.stringify(WORKFLOW,),) as typeof WORKFLOW;
      shadow["5"].inputs.text = "operator";
      await writeFile(join(operator, "txt2img.json",), JSON.stringify(shadow,),);
      await writeFile(join(operator, "operator-only.json",), JSON.stringify(WORKFLOW,),);

      const loader = getWorkflowLoader([operator, DIR,],);
      expect(await loader.listWorkflows(),).toContain("operator-only",);
      const raw = await loader.getRawWorkflow("txt2img",);
      expect(inputOf(raw, "5",).text,).toBe("operator",);

      configureWorkflowLoaderDirs([operator, DIR,],);
      expect(getWorkflowLoader(),).toBe(loader,);
      configureWorkflowLoaderDirs([DIR,],);
      expect(getWorkflowLoader().workflowDirs(),).toEqual([DIR,],);
      const shipped = await getWorkflowLoader().getRawWorkflow("txt2img",);
      expect(inputOf(shipped, "5",).text,).toBe("{{prompt}}",);
    } finally {
      await rm(operator, { recursive: true, force: true, },);
      resetWorkflowLoaderForTests();
    }
  });
});

describe("describeUnloadableWorkflow", () => {
  it("names UI format and the seed remedy for upstream editor saves", async () => {
    await fixtures();
    const loader = getWorkflowLoader(DIR,);
    // The loader skips the file rather than loading or converting it.
    expect(await loader.listWorkflows(),).not.toContain("uiformat",);
    expect(await loader.getRawWorkflow("uiformat",),).toBeNull();

    const message = describeUnloadableWorkflow(WORKFLOW_UI_FORMAT,);
    expect(message,).toContain("ComfyUI UI format",);
    expect(message,).toContain("/api/admin/comfyui-workflows/folder/seed",);
    expect(message,).not.toContain("Invalid workflow format",);
  });

  it("keeps the generic message for input that is still-invalid either way", () => {
    expect(describeUnloadableWorkflow(WORKFLOW_WITH_DEAD_NODE,),)
      .toBe("Invalid workflow format, skipping",);

    expect(describeUnloadableWorkflow(WORKFLOW_NOTE_ONLY,),)
      .toBe("Invalid workflow format, skipping",);

    expect(describeUnloadableWorkflow({},),).toBe("Invalid workflow format, skipping",);
  });
});
