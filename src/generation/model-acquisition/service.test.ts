// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the model-acquisition service and the direct HF downloader.
 *
 * Stubbed fetch + a temp models root: plan resolves the ComfyUI folder and
 * file facts, start writes through a temp file, a SHA-256 mismatch and a
 * cross-host redirect fail the job, cancel removes the partial file, unsafe
 * repo paths are rejected, and the HF token never reaches a job view.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { createHash, } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, } from "node:fs/promises";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { clearHonkboxCapabilitiesCache, } from "../../integrations/honkbox/capabilities";
import { createTestDb, } from "../../test-utils/create-test-db";
import { downloadSourceFiles, } from "./direct-download";
import { assertHfRepoPath, } from "./hf-source";
import {
  COMFYUI_MODELS_DIR_ENV,
  createModelDownloadService,
  HF_TOKEN_ENV,
  type ModelDownloadJobView,
  type ModelDownloadService,
  resolveComfyUIDestination,
} from "./service";


// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * Tests for the model-acquisition service and the direct HF downloader.
 *
 * Stubbed fetch + a temp models root: plan resolves the ComfyUI folder and
 * file facts, start writes through a temp file, a SHA-256 mismatch and a
 * cross-host redirect fail the job, cancel removes the partial file, unsafe
 * repo paths are rejected, and the HF token never reaches a job view.
 */

const TOKEN = "hf_unit_test_secret_value";
const REPO = "owner/model";
const LIST_URL = `https://huggingface.co/api/models/${REPO}/tree/main?recursive=true`;
const FILE_PATH = "model.safetensors";
const FILE_URL = `https://huggingface.co/${REPO}/resolve/main/${FILE_PATH}`;
const BYTES = new TextEncoder().encode("fake weights",);
const SHA = createHash("sha256",).update(BYTES,).digest("hex",);

/** @param value - JSON-able body @returns a JSON Response */
function jsonResponse(value: unknown,): Response {
  return new Response(JSON.stringify(value,), { headers: { "content-type": "application/json", }, },);
}

/** @param handlers - per-URL response factory @returns a fetch-shaped stub */
function makeFetch(
  handlers: Record<string, (init?: RequestInit,) => Response | Promise<Response>>,
): typeof fetch {
  const impl = async (input: RequestInfo | URL, init?: RequestInit,): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const handler = handlers[url];
    if (!handler) { return new Response("unexpected url", { status: 404, },); }
    return await handler(init,);
  };

  return impl as unknown as typeof fetch;
}

/** @param path - existing file @returns its sha256 */
async function shaOf(path: string,): Promise<string> {
  const hash = createHash("sha256",);
  for await (const chunk of Bun.file(path,).stream()) { hash.update(chunk,); }
  return hash.digest("hex",);
}

/** @param service - the service @param id - job id @returns the terminal job view */
async function waitForJob(service: ModelDownloadService, id: string,): Promise<ModelDownloadJobView> {
  for (let attempt = 0; attempt < 400; attempt++) {
    const result = await service.get(id,);
    if (!result.ok) { throw new Error(result.error,); }
    if (result.job.state !== "running") { return result.job; }
    await Bun.sleep(5,);
  }

  throw new Error("job did not finish",);
}

/** @param tree - listing entries @returns the standard listing handler */
function listing(tree: unknown,): () => Response {
  return () => jsonResponse(tree,);
}

/** @param init - fetch init carrying the abort signal @returns a stream that never ends on its own */
function stalledStream(init?: RequestInit,): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller,) {
      controller.enqueue(BYTES,);
      const onAbort = () => {
        try {
          controller.error(new DOMException("Aborted", "AbortError",),);
        } catch {
          // Stream already closed; nothing to error.
        }
      };

      if (init?.signal?.aborted) { onAbort(); }
      else { init?.signal?.addEventListener("abort", onAbort, { once: true, },); }
    },
  },);

  return new Response(stream,);
}

describe("model acquisition service", () => {
  let db: Kysely<DB>;
  let root: string;
  // A config stub: the direct path reads nothing from it (honkbox is disabled in these tests).
  const config = {} as Config;

  beforeAll(async () => {
    ({ db, } = await createTestDb());
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "model-acquisition-",),);
    await mkdir(join(root, "checkpoints",), { recursive: true, },);
  },);

  afterEach(async () => {
    await rm(root, { recursive: true, force: true, },);
  },);

  /** @param fetchImpl - transport stub @param token - HF token in the env */
  function makeService(fetchImpl: typeof fetch, token: string | undefined = TOKEN,): ModelDownloadService {
    return createModelDownloadService({
      database: db,
      config,
      env: { [COMFYUI_MODELS_DIR_ENV]: root, ...(token !== undefined ? { [HF_TOKEN_ENV]: token, } : {}), },
      fetchImpl,
      honkbox: false,
      idFactory: () => `job-${Math.random().toString(36,).slice(2,)}`,
      now: () => Date.now(),
    },);
  }

  test("plan resolves the role folder and the listed file facts", async () => {
    const service = makeService(
      makeFetch({
        [LIST_URL]: listing([{
          type: "file",
          path: FILE_PATH,
          size: BYTES.length,
          lfs: { oid: SHA, size: BYTES.length, },
        },],),
      },),
    );

    const result = await service.plan({ repo: REPO, role: "checkpoint", },);

    expect(result.ok,).toBe(true,);
    if (!result.ok) { return; }
    expect(result.plan.backend,).toBe("direct",);
    expect(result.plan.folder,).toBe("checkpoints",);
    expect(result.plan.directory,).toBe(join(root, "checkpoints",),);
    expect(result.plan.files,).toEqual([{ path: FILE_PATH, sizeBytes: BYTES.length, sha256: SHA, existing: false, },],);
    expect(result.plan.totalBytes,).toBe(BYTES.length,);
    expect(result.plan.fit,).toBeNull();
    expect(result.plan.fitsOnDisk,).toBe(true,);
    expect(JSON.stringify(result.plan,),).not.toContain(TOKEN,);
  });

  test("start downloads into the folder and records progress", async () => {
    const service = makeService(makeFetch({
      [LIST_URL]: listing([{
        type: "file",
        path: FILE_PATH,
        size: BYTES.length,
        lfs: { oid: SHA, size: BYTES.length, },
      },],),
      [FILE_URL]: () => new Response(BYTES,),
    },),);

    const started = await service.start({ repo: REPO, role: "checkpoint", },);
    expect(started.ok,).toBe(true,);
    if (!started.ok) { return; }

    const job = await waitForJob(service, started.job.id,);
    expect(job.state,).toBe("done",);
    expect(job.bytesDone,).toBe(BYTES.length,);
    expect(await shaOf(join(root, "checkpoints", FILE_PATH,),),).toBe(SHA,);
    expect((await readdir(join(root, "checkpoints",),)).some((name,) => name.includes(".part-",)),).toBe(false,);
  });

  test("a sha256 mismatch fails the job without leaving a file", async () => {
    const wrong = "0".repeat(64,);
    const service = makeService(makeFetch({
      [LIST_URL]: listing([{
        type: "file",
        path: FILE_PATH,
        size: BYTES.length,
        lfs: { oid: wrong, size: BYTES.length, },
      },],),
      [FILE_URL]: () => new Response(BYTES,),
    },),);

    const started = await service.start({ repo: REPO, role: "checkpoint", },);
    expect(started.ok,).toBe(true,);
    if (!started.ok) { return; }

    const job = await waitForJob(service, started.job.id,);
    expect(job.state,).toBe("failed",);
    expect(job.error,).toContain("sha256 mismatch",);
    expect(job.error,).not.toContain(TOKEN,);
    expect(JSON.stringify(job,),).not.toContain(TOKEN,);
    expect(await readdir(join(root, "checkpoints",),),).toEqual([],);
  });

  test("cancel aborts the stream and removes the partial file", async () => {
    const service = makeService(makeFetch({
      [LIST_URL]: listing([{ type: "file", path: FILE_PATH, lfs: { oid: SHA, size: 1024, }, },],),
      [FILE_URL]: (init,) => stalledStream(init,),
    },),);

    const started = await service.start({ repo: REPO, role: "checkpoint", },);
    expect(started.ok,).toBe(true,);
    if (!started.ok) { return; }

    let observed = started.job;
    for (let attempt = 0; attempt < 200 && observed.bytesDone === 0; attempt++) {
      await Bun.sleep(5,);
      const polled = await service.get(started.job.id,);
      if (polled.ok) { observed = polled.job; }
    }

    const cancelled = await service.cancel(started.job.id,);
    expect(cancelled.ok,).toBe(true,);
    const job = await waitForJob(service, started.job.id,);
    expect(job.state,).toBe("cancelled",);
    expect(await readdir(join(root, "checkpoints",),),).toEqual([],);
  });

  test("the token is sent to HuggingFace only, never to the CDN hop", async () => {
    const cdnUrl = "https://cdn-lfs.huggingface.co/signed/file";
    const base = makeFetch({
      [LIST_URL]: listing([{
        type: "file",
        path: FILE_PATH,
        size: BYTES.length,
        lfs: { oid: SHA, size: BYTES.length, },
      },],),
      [FILE_URL]: () => new Response(null, { status: 302, headers: { location: cdnUrl, }, },),
      [cdnUrl]: () => new Response(BYTES,),
    },);

    const seen: { host: string; auth: string | null }[] = [];
    const recording: typeof fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit,): Promise<Response> => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        seen.push({ host: new URL(url,).hostname, auth: new Headers(init?.headers,).get("authorization",), },);
        return await base(input, init,);
      },
      // Bun fetch type carries a preconnect method the stub never uses.
      { preconnect: () => undefined, },
    );

    const service = makeService(recording,);
    const started = await service.start({ repo: REPO, role: "checkpoint", },);
    expect(started.ok,).toBe(true,);
    if (!started.ok) { return; }
    const job = await waitForJob(service, started.job.id,);
    expect(job.state,).toBe("done",);

    expect(seen[0],).toEqual({ host: "huggingface.co", auth: `Bearer ${TOKEN}`, },);
    expect(seen.at(-1,),).toEqual({ host: "cdn-lfs.huggingface.co", auth: null, },);
    expect(JSON.stringify(job,),).not.toContain(TOKEN,);
  });

  test("a redirect off HuggingFace fails the job", async () => {
    const service = makeService(makeFetch({
      [LIST_URL]: listing([{ type: "file", path: FILE_PATH, size: BYTES.length, },],),
      [FILE_URL]: () => new Response(null, { status: 302, headers: { location: "https://evil.example/file", }, },),
    },),);

    const started = await service.start({ repo: REPO, role: "checkpoint", },);
    expect(started.ok,).toBe(true,);
    if (!started.ok) { return; }
    const job = await waitForJob(service, started.job.id,);
    expect(job.state,).toBe("failed",);
    expect(job.error,).toContain("refusing non-HuggingFace host",);
  });

  test("traversal names are rejected at every layer", async () => {
    expect(() => assertHfRepoPath("../escape",)).toThrow();
    expect(() => assertHfRepoPath("a/../../b",)).toThrow();

    const destination = await resolveComfyUIDestination({
      modelsRoot: root,
      role: "checkpoint",
      folder: "../escape",
    },);

    expect(destination.ok,).toBe(false,);

    const service = makeService(
      makeFetch({ [LIST_URL]: listing([{ type: "file", path: "../../escape", size: 1, },],), },),
    );

    const planned = await service.plan({ repo: REPO, role: "checkpoint", },);
    expect(planned.ok,).toBe(false,);
    if (planned.ok) { return; }
    expect(planned.error,).toContain("unsafe path",);

    const badRepo = await service.plan({ repo: "owner/../model", role: "checkpoint", },);
    expect(badRepo.ok,).toBe(false,);
  });

  test("an unset models root is a not-configured failure", async () => {
    const service = createModelDownloadService({ database: db, config, env: {}, honkbox: false, },);
    const result = await service.plan({ repo: REPO, role: "checkpoint", },);
    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect(result.code,).toBe("not-configured",);
  });

  test("plan and start acquire from ModelScope with its own revision and token", async () => {
    const msList = `https://modelscope.cn/api/v1/models/${REPO}/repo/files?Revision=master&Recursive=true`;
    const msFile = `https://modelscope.cn/api/v1/models/${REPO}/repo?Revision=master&FilePath=${FILE_PATH}`;
    const msToken = "ms_unit_test_secret";
    const base = makeFetch({
      [msList]: listing({
        Code: 200,
        Data: { Files: [{ Type: "blob", Path: FILE_PATH, Size: BYTES.length, Sha256: SHA, },], },
      },),
      [msFile]: () => new Response(BYTES,),
    },);

    const seen: { host: string; auth: string | null }[] = [];
    const recording: typeof fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit,): Promise<Response> => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        seen.push({ host: new URL(url,).hostname, auth: new Headers(init?.headers,).get("authorization",), },);
        return await base(input, init,);
      },
      { preconnect: () => undefined, },
    );

    const service = createModelDownloadService({
      database: db,
      config: {
        generation: { localModels: { sources: { modelscope: true, default: "modelscope", }, }, },
      } as Config,
      env: { [COMFYUI_MODELS_DIR_ENV]: root, MODELSCOPE_TOKEN: msToken, },
      fetchImpl: recording,
      honkbox: false,
      idFactory: () => "job-ms",
      now: () => Date.now(),
    },);

    const planned = await service.plan({ repo: REPO, source: "modelscope", role: "checkpoint", files: [FILE_PATH,], },);
    expect(planned.ok,).toBe(true,);
    if (!planned.ok) { return; }
    expect(planned.plan.source,).toBe("modelscope",);
    expect(planned.plan.revision,).toBe("master",);
    expect(planned.plan.files,).toEqual([{
      path: FILE_PATH,
      sizeBytes: BYTES.length,
      sha256: SHA,
      existing: false,
    },],);

    expect(JSON.stringify(planned.plan,),).not.toContain(msToken,);

    const started = await service.start({ repo: REPO, source: "modelscope", role: "checkpoint", },);
    expect(started.ok,).toBe(true,);
    if (!started.ok) { return; }
    const job = await waitForJob(service, started.job.id,);
    expect(job.source,).toBe("modelscope",);
    expect(job.state,).toBe("done",);
    expect(await shaOf(join(root, "checkpoints", FILE_PATH,),),).toBe(SHA,);
    expect(seen.length,).toBeGreaterThanOrEqual(2,);
    for (const call of seen) {
      expect(call.host,).toBe("modelscope.cn",);
      expect(call.auth,).toBe(`Bearer ${msToken}`,);
    }

    expect(JSON.stringify(job,),).not.toContain(msToken,);
  });

  test("downloadSourceFiles defaults to HuggingFace and rejects a disallowed host", async () => {
    const dest = join(root, "direct",);
    const ok = await downloadSourceFiles({
      repo: REPO,
      files: [{ path: FILE_PATH, sha256: SHA, sizeBytes: BYTES.length, },],
      destinationDir: dest,
      fetchImpl: makeFetch({ [FILE_URL]: () => new Response(BYTES,), },),
    },);

    expect(ok.ok,).toBe(true,);

    const msUrl = `https://modelscope.cn/api/v1/models/${REPO}/repo?Revision=master&FilePath=${FILE_PATH}`;
    const refused = await downloadSourceFiles({
      source: "modelscope",
      repo: REPO,
      files: [{ path: FILE_PATH, },],
      destinationDir: join(root, "refused",),
      fetchImpl: makeFetch({
        [msUrl]: () => new Response(null, { status: 302, headers: { location: FILE_URL, }, },),
      },),
    },);

    expect(refused.ok,).toBe(false,);
    if (!refused.ok) { expect(refused.error,).toContain("refusing non-ModelScope host",); }
  });

  test("plan and start acquire from Hugging Bay with signed redirect and completion callback", async () => {
    const hbToken = "hb_unit_test_secret";
    const resolveUrl = `https://huggingbay.xyz/api/v1/resolve?repo=${encodeURIComponent(REPO,)}`;
    const planUrl = "https://huggingbay.xyz/api/v1/artifacts/art-1/download-plan";
    const downloadUrl = "https://huggingbay.xyz/api/downloads/art-1/model.safetensors";
    const completionUrl = "https://huggingbay.xyz/api/download-completions/art-1/model.safetensors";
    const signedUrl = "https://cdn.huggingbay-storage.example/signed/model.safetensors?sig=1";
    const seen: { url: string; method: string; host: string; auth: string | null; completion: string | null }[] = [];
    const base = makeFetch({
      [resolveUrl]: () => jsonResponse({ artifactId: "art-1", },),
      [planUrl]: () =>
        jsonResponse({
          schemaVersion: "hugging-bay.artifact-download-plan.v1",
          serve: { downloadReady: true, },
          serveExplanation: { serveVerdict: "ready", },
          files: [{
            path: FILE_PATH,
            sizeBytes: BYTES.length,
            sha256: SHA,
            downloadUrl: "/api/downloads/art-1/model.safetensors",
          },],
        },),
      [downloadUrl]: () =>
        new Response(null, {
          status: 302,
          headers: { location: signedUrl, "x-hugging-bay-completion-token": "tok-123", },
        },),
      [signedUrl]: () => new Response(BYTES,),
      [completionUrl]: () => jsonResponse({ ok: true, },),
    },);

    const recording: typeof fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit,): Promise<Response> => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const headers = new Headers(init?.headers,);
        seen.push({
          url,
          method: (init?.method ?? "GET").toUpperCase(),
          host: new URL(url,).hostname,
          auth: headers.get("authorization",),
          completion: headers.get("x-hugging-bay-completion-token",),
        },);

        return await base(input, init,);
      },
      { preconnect: () => undefined, },
    );

    const service = createModelDownloadService({
      database: db,
      config: {
        generation: { localModels: { sources: { huggingbay: true, default: "huggingbay", }, }, },
      } as Config,
      env: { [COMFYUI_MODELS_DIR_ENV]: root, HUGGINGBAY_API_KEY: hbToken, },
      fetchImpl: recording,
      honkbox: false,
      idFactory: () => "job-hb",
      now: () => Date.now(),
    },);

    const planned = await service.plan({ repo: REPO, source: "huggingbay", role: "checkpoint", },);
    expect(planned.ok,).toBe(true,);
    if (!planned.ok) { return; }
    expect(planned.plan.source,).toBe("huggingbay",);
    expect(planned.plan.revision,).toBe("main",);
    expect(planned.plan.files,).toEqual([{
      path: FILE_PATH,
      sizeBytes: BYTES.length,
      sha256: SHA,
      existing: false,
    },],);

    expect(JSON.stringify(planned.plan,),).not.toContain(hbToken,);

    const started = await service.start({ repo: REPO, source: "huggingbay", role: "checkpoint", },);
    expect(started.ok,).toBe(true,);
    if (!started.ok) { return; }
    const job = await waitForJob(service, started.job.id,);
    expect(job.state,).toBe("done",);
    expect(job.source,).toBe("huggingbay",);
    expect(await shaOf(join(root, "checkpoints", FILE_PATH,),),).toBe(SHA,);

    // API calls carry token; signed CDN URL does not.
    for (const call of seen) {
      if (call.host === "huggingbay.xyz") {
        expect(call.auth,).toBe(`Bearer ${hbToken}`,);
      } else {
        expect(call.auth,).toBeNull();
      }
    }

    const completion = seen.find((call,) => call.url === completionUrl && call.method === "POST");
    expect(completion?.completion,).toBe("tok-123",);
    expect(JSON.stringify(job,),).not.toContain(hbToken,);
  });

  test("an unknown source is rejected as invalid", async () => {
    const service = makeService(makeFetch({},),);
    const result = await service.plan({
      repo: REPO,
      role: "checkpoint",
      source: "bogus" as unknown as "huggingface",
    },);

    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect(result.code,).toBe("invalid",);
    expect(result.error,).toContain("unknown model source",);
  });

  test("huggingface: false rejects default and explicit HF requests without fetching", async () => {
    const hfDisabled = {
      generation: { localModels: { sources: { huggingface: false, }, }, },
    } as Config;

    const fetchImpl = makeFetch({},);
    const service = createModelDownloadService({
      database: db,
      config: hfDisabled,
      env: { [COMFYUI_MODELS_DIR_ENV]: root, [HF_TOKEN_ENV]: TOKEN, },
      fetchImpl,
      honkbox: false,
    },);

    for (const source of [undefined, "huggingface",] as const) {
      const plan = await service.plan({ repo: REPO, role: "checkpoint", ...(source ? { source, } : {}), },);
      expect(plan.ok,).toBe(false,);
      if (!plan.ok) {
        expect(plan.code,).toBe("invalid",);
        expect(plan.error,).toContain(source === undefined ? "no model source is enabled" : "disabled",);
      }

      const start = await service.start({ repo: REPO, role: "checkpoint", ...(source ? { source, } : {}), },);
      expect(start.ok,).toBe(false,);
      if (!start.ok) { expect(start.code,).toBe("invalid",); }
    }
  });

  test("a disabled non-HF source is rejected with the invalid code", async () => {
    const service = makeService(makeFetch({},),);
    for (const method of ["plan", "start",] as const) {
      const result = await service[method]({ repo: REPO, role: "checkpoint", source: "modelscope", },);
      expect(result.ok,).toBe(false,);
      if (!result.ok) {
        expect(result.code,).toBe("invalid",);
        expect(result.error,).toContain("model source is disabled: modelscope",);
      }
    }
  });

  test("configured default source routes requests when HF is disabled", async () => {
    const msList = `https://modelscope.cn/api/v1/models/${REPO}/repo/files?Revision=master&Recursive=true`;
    const msFile = `https://modelscope.cn/api/v1/models/${REPO}/repo?Revision=master&FilePath=${FILE_PATH}`;
    const config = {
      generation: {
        localModels: {
          sources: { huggingface: false, modelscope: true, default: "modelscope", },
        },
      },
    } as Config;

    const service = createModelDownloadService({
      database: db,
      config,
      env: { [COMFYUI_MODELS_DIR_ENV]: root, MODELSCOPE_TOKEN: "ms_token", },
      fetchImpl: makeFetch({
        [msList]: listing({
          Code: 200,
          Data: { Files: [{ Type: "blob", Path: FILE_PATH, Size: BYTES.length, Sha256: SHA, },], },
        },),
        [msFile]: () => new Response(BYTES,),
      },),
      honkbox: false,
      idFactory: () => "job-default-ms",
      now: () => Date.now(),
    },);

    const planned = await service.plan({ repo: REPO, role: "checkpoint", },);
    expect(planned.ok,).toBe(true,);
    if (!planned.ok) { return; }
    expect(planned.plan.source,).toBe("modelscope",);

    const started = await service.start({ repo: REPO, role: "checkpoint", },);
    expect(started.ok,).toBe(true,);
    if (!started.ok) { return; }
    const job = await waitForJob(service, started.job.id,);
    expect(job.source,).toBe("modelscope",);
    expect(job.state,).toBe("done",);
  });

  test("honkbox pass-through prefers honkbox for ModelScope when hosted", async () => {
    const msToken = "ms_honkbox_secret";
    const baseUrl = "http://honkbox.test/v1";
    const bodies: unknown[] = [];
    const fetchImpl: typeof fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit,): Promise<Response> => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url === `${baseUrl}/capabilities`) {
          return jsonResponse({
            api_version: "v1",
            server: { name: "honkbox", version: "0.9.0", },
            features: {
              vision: { built: false, models: 0, },
              controlnet: { available: false, models: 0, },
              lora: false,
              video: false,
              decisions: false,
              audio_cpp: { built: false, stt_families: [], tts_families: [], },
              rerank: false,
              python_sidecar: false,
              texture_postprocess: false,
              fizgig: false,
              residency_control: false,
              jobs: true,
              events: true,
              vad: false,
              experimental_ash_sd: false,
            },
            formats: {
              read: ["png",],
              write: [{ format: "png", compression: false, },],
              limits: { output_compression: { min: 0, max: 100, applies_to: "jpeg", }, body_bytes: 1, },
            },
            auth: { mode: "bearer", },
            queue: {
              gpu_slots: 1,
              queue_wait_secs: 30,
              retry_after_secs: 1,
              kinds: [{ kind: "sd", queue_cap: 4, ttl_secs: 30, },],
            },
            downloads: {
              providers: [{ provider: "hf", implemented: true, }, { provider: "model_scope", implemented: true, },],
            },
            model_catalog_search: { sources: ["hf", "modelscope",], },
          },);
        }

        if (url.startsWith(`${baseUrl}/model-catalog/search?`,)) {
          return jsonResponse({
            source: "hf",
            query: REPO,
            results: [{ source: "hf", model_id: REPO, files: [], },],
            limit: 10,
            truncated: false,
          },);
        }

        if (url === `${baseUrl}/downloads`) {
          const body = JSON.parse(String(init?.body ?? "null",),);
          bodies.push(body,);
          if (body?.dry_run === true) {
            return new Response(
              JSON.stringify({
                provider: "model_scope",
                revision: "master",
                files: [{ path: FILE_PATH, bytes_total: BYTES.length, expected_sha256: SHA, },],
                notes: [],
              },),
              { status: 200, headers: { "content-type": "application/json", }, },
            );
          }

          return new Response(JSON.stringify({ id: "hb-1", state: "queued", },), {
            status: 202,
            headers: { "content-type": "application/json", },
          },);
        }

        return new Response("unexpected url: " + url, { status: 404, },);
      },
      { preconnect: () => undefined, },
    );

    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as typeof fetch;
    clearHonkboxCapabilitiesCache();
    try {
      const service = createModelDownloadService({
        database: db,
        config: {
          generation: {
            providers: { openaiCompatible: [{ name: "honkbox", baseUrl, },], },
            localModels: { sources: { modelscope: true, default: "huggingface", }, },
          },
        } as Config,
        env: { [COMFYUI_MODELS_DIR_ENV]: root, MODELSCOPE_TOKEN: msToken, },
        fetchImpl,
        idFactory: () => "job-ms-honkbox",
        now: () => Date.now(),
      },);

      const planned = await service.plan({
        repo: REPO,
        source: "modelscope",
        role: "checkpoint",
        files: [FILE_PATH,],
      },);

      expect(planned.ok,).toBe(true,);
      if (!planned.ok) { return; }
      expect(planned.plan.backend,).toBe("honkbox",);
      expect(planned.plan.source,).toBe("modelscope",);
      expect(planned.plan.revision,).toBe("master",);
      expect(planned.plan.files,).toEqual([{
        path: FILE_PATH,
        sizeBytes: BYTES.length,
        sha256: SHA,
        existing: false,
      },],);

      expect(bodies.length,).toBe(1,);
      const body = bodies[0] as Record<string, unknown>;
      expect(body.provider,).toBe("model_scope",);
      expect(body.token_env,).toBe("MODELSCOPE_TOKEN",);
      expect(body.repo,).toBe(REPO,);
      expect(body.kind,).toBe("sd",);
      expect(body.path,).toBe(FILE_PATH,);
      expect(body.dry_run,).toBe(true,);
      // ModelScope revision is passed through as-is (builder allows non-HF).
      expect(body.revision,).toBe("master",);
      expect(JSON.stringify(planned.plan,),).not.toContain(msToken,);

      const started = await service.start({
        repo: REPO,
        source: "modelscope",
        role: "checkpoint",
        files: [FILE_PATH,],
      },);

      expect(started.ok,).toBe(true,);
      if (!started.ok) { return; }
      expect(started.job.backend,).toBe("honkbox",);
      expect(started.job.source,).toBe("modelscope",);
      // start() launches runHonkboxJob in the background; wait for its /downloads call.
      await new Promise((resolve,) => setTimeout(resolve, 0,));
      expect(bodies.length,).toBe(3,);
      const runBody = bodies[2] as Record<string, unknown>;
      expect(runBody.provider,).toBe("model_scope",);
      expect(runBody.token_env,).toBe("MODELSCOPE_TOKEN",);
      expect(runBody.revision,).toBe("master",);
      expect(runBody.dry_run,).toBeUndefined();
    } finally {
      globalThis.fetch = originalFetch;
      clearHonkboxCapabilitiesCache();
    }
  });

  test("honkbox pass-through falls back to direct for ModelScope when not hosted", async () => {
    const msList = `https://modelscope.cn/api/v1/models/${REPO}/repo/files?Revision=master&Recursive=true`;
    const baseUrl = "http://honkbox.test/v1";
    const fetchImpl: typeof fetch = Object.assign(
      async (input: RequestInfo | URL, _init?: RequestInit,): Promise<Response> => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url === `${baseUrl}/capabilities`) {
          return jsonResponse({
            api_version: "v1",
            server: { name: "honkbox", version: "0.9.0", },
            features: {
              vision: { built: false, models: 0, },
              controlnet: { available: false, models: 0, },
              lora: false,
              video: false,
              decisions: false,
              audio_cpp: { built: false, stt_families: [], tts_families: [], },
              rerank: false,
              python_sidecar: false,
              texture_postprocess: false,
              fizgig: false,
              residency_control: false,
              jobs: true,
              events: true,
              vad: false,
              experimental_ash_sd: false,
            },
            formats: {
              read: ["png",],
              write: [{ format: "png", compression: false, },],
              limits: { output_compression: { min: 0, max: 100, applies_to: "jpeg", }, body_bytes: 1, },
            },
            auth: { mode: "bearer", },
            queue: {
              gpu_slots: 1,
              queue_wait_secs: 30,
              retry_after_secs: 1,
              kinds: [{ kind: "sd", queue_cap: 4, ttl_secs: 30, },],
            },
            downloads: {
              providers: [{ provider: "hf", implemented: true, }, { provider: "model_scope", implemented: true, },],
            },
            model_catalog_search: { sources: ["hf", "modelscope",], },
          },);
        }

        if (url.startsWith(`${baseUrl}/model-catalog/search?`,)) {
          return jsonResponse({ source: "hf", query: REPO, results: [], limit: 10, truncated: false, },);
        }

        if (url === msList) {
          return jsonResponse({
            Code: 200,
            Data: { Files: [{ Type: "blob", Path: FILE_PATH, Size: BYTES.length, Sha256: SHA, },], },
          },);
        }

        return new Response("unexpected url: " + url, { status: 404, },);
      },
      { preconnect: () => undefined, },
    );

    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as typeof fetch;
    clearHonkboxCapabilitiesCache();
    try {
      const service = createModelDownloadService({
        database: db,
        config: {
          generation: {
            providers: { openaiCompatible: [{ name: "honkbox", baseUrl, },], },
            localModels: { sources: { modelscope: true, default: "huggingface", }, },
          },
        } as Config,
        env: { [COMFYUI_MODELS_DIR_ENV]: root, },
        fetchImpl,
        honkbox: true,
        idFactory: () => "job-ms-direct",
        now: () => Date.now(),
      },);

      const planned = await service.plan({ repo: REPO, source: "modelscope", role: "checkpoint", },);
      expect(planned.ok,).toBe(true,);
      if (!planned.ok) { return; }
      expect(planned.plan.backend,).toBe("direct",);
      expect(planned.plan.source,).toBe("modelscope",);
    } finally {
      globalThis.fetch = originalFetch;
      clearHonkboxCapabilitiesCache();
    }
  });

  test("honkbox pass-through keeps HuggingFace behavior unchanged", async () => {
    const baseUrl = "http://honkbox.test/v1";
    const bodies: unknown[] = [];
    const fetchImpl: typeof fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit,): Promise<Response> => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url === `${baseUrl}/capabilities`) {
          return jsonResponse({
            api_version: "v1",
            server: { name: "honkbox", version: "0.9.0", },
            features: {
              vision: { built: false, models: 0, },
              controlnet: { available: false, models: 0, },
              lora: false,
              video: false,
              decisions: false,
              audio_cpp: { built: false, stt_families: [], tts_families: [], },
              rerank: false,
              python_sidecar: false,
              texture_postprocess: false,
              fizgig: false,
              residency_control: false,
              jobs: true,
              events: true,
              vad: false,
              experimental_ash_sd: false,
            },
            formats: {
              read: ["png",],
              write: [{ format: "png", compression: false, },],
              limits: { output_compression: { min: 0, max: 100, applies_to: "jpeg", }, body_bytes: 1, },
            },
            auth: { mode: "bearer", },
            queue: {
              gpu_slots: 1,
              queue_wait_secs: 30,
              retry_after_secs: 1,
              kinds: [{ kind: "sd", queue_cap: 4, ttl_secs: 30, },],
            },
            downloads: {
              providers: [{ provider: "hf", implemented: true, }, { provider: "model_scope", implemented: true, },],
            },
            model_catalog_search: { sources: ["hf", "modelscope",], },
          },);
        }

        if (url.startsWith(`${baseUrl}/model-catalog/search?`,)) {
          return jsonResponse({
            source: "hf",
            query: REPO,
            results: [{ source: "hf", model_id: REPO, files: [], },],
            limit: 10,
            truncated: false,
          },);
        }

        if (url === `${baseUrl}/downloads`) {
          const body = JSON.parse(String(init?.body ?? "null",),);
          bodies.push(body,);
          return new Response(
            JSON.stringify({
              provider: "hf",
              revision: "main",
              files: [{ path: FILE_PATH, bytes_total: BYTES.length, expected_sha256: SHA, },],
              notes: [],
            },),
            { status: 200, headers: { "content-type": "application/json", }, },
          );
        }

        return new Response("unexpected url: " + url, { status: 404, },);
      },
      { preconnect: () => undefined, },
    );

    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as typeof fetch;
    clearHonkboxCapabilitiesCache();
    try {
      const service = createModelDownloadService({
        database: db,
        config: { generation: { providers: { openaiCompatible: [{ name: "honkbox", baseUrl, },], }, }, } as Config,
        env: { [COMFYUI_MODELS_DIR_ENV]: root, [HF_TOKEN_ENV]: TOKEN, },
        fetchImpl,
        idFactory: () => "job-hf-honkbox",
        now: () => Date.now(),
      },);

      const planned = await service.plan({ repo: REPO, role: "checkpoint", files: [FILE_PATH,], },);
      expect(planned.ok,).toBe(true,);
      if (!planned.ok) { return; }
      expect(planned.plan.backend,).toBe("honkbox",);
      expect(planned.plan.source,).toBe("huggingface",);

      const body = bodies[0] as Record<string, unknown>;
      expect(body.provider,).toBeUndefined();
      expect(body.token_env,).toBe(HF_TOKEN_ENV,);
      // "main" is not a 40-hex HF commit; honkbox plan omits it (existing HF behavior).
      expect(body.revision,).toBeUndefined();
    } finally {
      globalThis.fetch = originalFetch;
      clearHonkboxCapabilitiesCache();
    }
  });

  test("huggingbay and openface do not take the honkbox path", async () => {
    const baseUrl = "http://honkbox.test/v1";
    const fetchImpl: typeof fetch = Object.assign(
      async (input: RequestInfo | URL, _init?: RequestInit,): Promise<Response> => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url === `${baseUrl}/capabilities`) {
          return jsonResponse({
            api_version: "v1",
            server: { name: "honkbox", version: "0.9.0", },
            features: {
              vision: { built: false, models: 0, },
              controlnet: { available: false, models: 0, },
              lora: false,
              video: false,
              decisions: false,
              audio_cpp: { built: false, stt_families: [], tts_families: [], },
              rerank: false,
              python_sidecar: false,
              texture_postprocess: false,
              fizgig: false,
              residency_control: false,
              jobs: true,
              events: true,
              vad: false,
              experimental_ash_sd: false,
            },
            formats: {
              read: ["png",],
              write: [{ format: "png", compression: false, },],
              limits: { output_compression: { min: 0, max: 100, applies_to: "jpeg", }, body_bytes: 1, },
            },
            auth: { mode: "bearer", },
            queue: {
              gpu_slots: 1,
              queue_wait_secs: 30,
              retry_after_secs: 1,
              kinds: [{ kind: "sd", queue_cap: 4, ttl_secs: 30, },],
            },
            downloads: {
              providers: [{ provider: "hf", implemented: true, }, { provider: "model_scope", implemented: true, },],
            },
            model_catalog_search: { sources: ["hf", "modelscope", "huggingbay", "openface",], },
          },);
        }

        if (url.startsWith(`${baseUrl}/model-catalog/search?`,)) {
          // hosted for any repo — but source must still not take honkbox path.
          return jsonResponse({
            source: "hf",
            query: REPO,
            results: [{ source: "hf", model_id: REPO, files: [], },],
            limit: 10,
            truncated: false,
          },);
        }

        if (url === `https://huggingbay.xyz/api/v1/resolve?repo=${encodeURIComponent(REPO,)}`) {
          return jsonResponse({ artifactId: "art-1", },);
        }

        if (url === "https://huggingbay.xyz/api/v1/artifacts/art-1/download-plan") {
          return jsonResponse({
            schemaVersion: "hugging-bay.artifact-download-plan.v1",
            serve: { downloadReady: true, },
            serveExplanation: { serveVerdict: "ready", },
            files: [{
              path: FILE_PATH,
              sizeBytes: BYTES.length,
              sha256: SHA,
              downloadUrl: "/api/downloads/art-1/model.safetensors",
            },],
          },);
        }

        return new Response("unexpected url: " + url, { status: 404, },);
      },
      { preconnect: () => undefined, },
    );

    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchImpl as typeof fetch;
    clearHonkboxCapabilitiesCache();
    try {
      const service = createModelDownloadService({
        database: db,
        config: {
          generation: {
            providers: { openaiCompatible: [{ name: "honkbox", baseUrl, },], },
            localModels: { sources: { huggingbay: true, openface: true, default: "huggingface", }, },
          },
        } as Config,
        env: { [COMFYUI_MODELS_DIR_ENV]: root, },
        fetchImpl,
        idFactory: () => "job-hb-honkbox",
        now: () => Date.now(),
      },);

      const planned = await service.plan({ repo: REPO, source: "huggingbay", role: "checkpoint", },);
      expect(planned.ok,).toBe(true,);
      if (!planned.ok) { return; }
      expect(planned.plan.backend,).toBe("direct",);
      expect(planned.plan.source,).toBe("huggingbay",);

      const started = await service.start({ repo: REPO, source: "openface", role: "checkpoint", },);
      expect(started.ok,).toBe(false,);
      if (started.ok) { return; }
      expect(started.code,).toBe("invalid",);
    } finally {
      globalThis.fetch = originalFetch;
      clearHonkboxCapabilitiesCache();
    }
  });
});

describe("model source registry", () => {
  test("resolves all sources and rejects unknown ids", () => {
    expect(MODEL_SOURCE_IDS,).toEqual(["huggingface", "modelscope", "huggingbay", "openface",],);
    expect(isModelSourceId("huggingface",),).toBe(true,);
    expect(isModelSourceId("modelscope",),).toBe(true,);
    expect(isModelSourceId("huggingbay",),).toBe(true,);
    expect(isModelSourceId("openface",),).toBe(true,);
    expect(isModelSourceId("bogus",),).toBe(false,);
    expect(getModelSource("huggingface",).tokenEnv,).toBe(HF_TOKEN_ENV,);
    expect(getModelSource("modelscope",).defaultRevision,).toBe("master",);
    expect(getModelSource("huggingbay",).defaultRevision,).toBe("main",);
    expect(getModelSource("huggingbay",).tokenEnv,).toBe("HUGGINGBAY_API_KEY",);
    expect(getModelSource("openface",).defaultRevision,).toBe("main",);
    expect(getModelSource("openface",).tokenEnv,).toBeNull();
  });
});

test("createHuggingFaceSource binds a configured loopback endpoint and keeps default host guard", () => {
  const defaultSource = createHuggingFaceSource();
  expect(defaultSource.id,).toBe("huggingface",);
  expect(defaultSource.endpoint,).toBeUndefined();
  expect(defaultSource.resolveUrl("org/model", "main", "a.bin",),).toBe(
    "https://huggingface.co/org/model/resolve/main/a.bin",
  );

  const proxied = createHuggingFaceSource({ endpoint: "http://127.0.0.1:8080/", },);
  expect(proxied.endpoint,).toBe("http://127.0.0.1:8080",);
  expect(proxied.resolveUrl("org/model", "main", "a.bin",),).toBe(
    "http://127.0.0.1:8080/org/model/resolve/main/a.bin",
  );
  expect(proxied.isAllowedHost("127.0.0.1",),).toBe(true,);
  expect(proxied.isAllowedHost("huggingface.co",),).toBe(false,);
});
