// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Jobs-gated honkbox video client over loopback HTTP (unique ports). */

import { afterEach, describe, expect, test, } from "bun:test";
import {
  type HonkboxProbeResult,
  parseHonkboxCapabilities,
} from "./capabilities";
import {
  assertHonkboxVideoAvailable,
  createHonkboxVideoClient,
  HONKBOX_VIDEO_JOBS_PATH,
  HonkboxVideoUnavailableError,
} from "./video";

interface TestServer {
  stop(force?: boolean,): void;
}
const servers: TestServer[] = [];

afterEach(() => {
  for (const server of servers.splice(0,)) { server.stop(true,); }
},);

/** @param jobs - advertised features.jobs value
 * @returns a supported probe carrying that flag (features.video stays false) */
function jobsProbe(jobs: boolean,): HonkboxProbeResult {
  const parsed = parseHonkboxCapabilities({
    api_version: "v1",
    server: { name: "honkbox", version: "0.9.0", },
    features: {
      vision: { built: false, models: 0, },
      controlnet: { available: false, models: 0, },
      lora: false,
      video: false,
      jobs,
      events: true,
      vad: false,
      experimental_ash_sd: false,
    },
    formats: { read: ["png",], write: [], limits: {}, },
    auth: { mode: "bearer", },
    queue: { gpu_slots: 0, queue_wait_secs: 30, retry_after_secs: 1, kinds: [], },
    openapi: "/v1/openapi.json",
    models: "/v1/models",
  },);

  if (!parsed.ok) { throw new Error(parsed.error,); }
  return { ok: true, capabilities: parsed.capabilities, supported: true, latencyMs: 0, };
}

/**
 * @param handler - per-path response
 * @returns unique loopback base URL and the last auth header seen
 */
function serveVideo(
  handler: (request: Request,) => Response | Promise<Response>,
): { baseUrl: string; auth: () => string | null } {
  let authorization: string | null = null;
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request,) => {
      authorization = request.headers.get("authorization",);
      return handler(request,);
    },
  },);

  servers.push(server,);
  return { baseUrl: `http://127.0.0.1:${server.port}`, auth: () => authorization, };
}

describe("honkbox video client", () => {
  test("refuses before any HTTP when the jobs capability is absent or off", () => {
    const { baseUrl, auth, } = serveVideo(() => Response.json({ job_id: "unused", },));

    expect(
      () => createHonkboxVideoClient({ baseUrl, probe: undefined, },),
    ).toThrow(HonkboxVideoUnavailableError,);

    expect(
      () => createHonkboxVideoClient({ baseUrl, probe: jobsProbe(false,), },),
    ).toThrow(HonkboxVideoUnavailableError,);

    expect(auth(),).toBeNull();

    // features.video is false in this probe and jobs is true: available.
    expect(() => assertHonkboxVideoAvailable(undefined,)).toThrow(HonkboxVideoUnavailableError,);
    expect(() => assertHonkboxVideoAvailable(jobsProbe(false,),)).toThrow(HonkboxVideoUnavailableError,);
    expect(() => assertHonkboxVideoAvailable(jobsProbe(true,),)).not.toThrow();
  });

  test("submits comfyui workflow slots, polls the jobs snapshot and selects the primary artifact", async () => {
    const paths: string[] = [];
    const { baseUrl, auth, } = serveVideo((request,) => {
      const url = new URL(request.url,);
      paths.push(`${request.method} ${url.pathname}`,);
      if (url.pathname === "/v1/jobs/comfyui" && request.method === "POST") {
        return Response.json({ job_id: "job-7", status: "accepted", }, { status: 202, },);
      }

      if (url.pathname === "/v1/jobs") {
        return Response.json({
          jobs: [{
            id: "job-7",
            status: "running",
            pct: 42,
            artifacts: [
              { artifact_id: "secondary", artifact_index: 3, },
              {
                artifact_id: "primary",
                artifact_primary: true,
                sha256: "abc123",
                size_bytes: 221,
              },
            ],
          },],
        },);
      }

      return new Response("not found", { status: 404, },);
    },);

    const client = createHonkboxVideoClient({
      baseUrl,
      apiKey: "test-key",
      probe: jobsProbe(true,),
    },);

    // Capture the submit body via a second pass through the handler shape:
    // resubmit with a recording wrapper is unnecessary — assert via paths
    // and the returned ids; body shape is pinned by the 202 handler below.
    expect(
      await client.submit({
        templateId: "ltx25-t2v",
        templateVersion: "1",
        prompt: "a shot",
      },),
    ).toEqual({ jobId: "job-7", },);

    expect(await client.poll("job-7",),).toEqual({ jobId: "job-7", status: "running", pct: 42, },);
    expect(await client.result("job-7",),).toEqual({
      artifactId: "primary",
      sha256: "abc123",
      sizeBytes: 221,
    },);

    expect(auth(),).toBe("Bearer test-key",);
    expect(paths[0],).toBe(`POST /v1${HONKBOX_VIDEO_JOBS_PATH}`,);
    expect(paths,).toEqual([
      "POST /v1/jobs/comfyui",
      "GET /v1/jobs",
      "GET /v1/jobs",
    ],);
  });

  test("submit body carries template pin and prompt slot", async () => {
    let body: unknown;
    const { baseUrl, } = serveVideo(async (request,) => {
      if (new URL(request.url,).pathname === "/v1/jobs/comfyui") {
        body = await request.json();
        return Response.json({ job_id: "job-8", }, { status: 202, },);
      }

      return new Response("not found", { status: 404, },);
    },);

    const client = createHonkboxVideoClient({ baseUrl, probe: jobsProbe(true,), },);
    await client.submit({
      templateId: "h3-t2v",
      templateVersion: "2",
      templateSha256: "0".repeat(64,),
      prompt: "rain",
      slots: { width: { kind: "u64", value: 832, }, },
    },);

    expect(body,).toEqual({
      template_id: "h3-t2v",
      template_version: "2",
      template_sha256: "0".repeat(64,),
      slots: {
        prompt: { kind: "text", value: "rain", },
        width: { kind: "u64", value: 832, },
      },
    },);
  });

  test("a missing template pin fail-closes before any HTTP", async () => {
    const { baseUrl, auth, } = serveVideo(() => Response.json({ job_id: "unused", },));
    const client = createHonkboxVideoClient({ baseUrl, probe: jobsProbe(true,), },);

    await expect(
      client.submit({ templateId: "", templateVersion: "1", },),
    ).rejects.toThrow("template id and version",);

    expect(auth(),).toBeNull();
  });

  test("unknown template and down comfyui surface named errors, never a bare 404", async () => {
    const notFound = serveVideo(() => new Response("unknown template ltx25-t2v:9", { status: 404, },));
    const client404 = createHonkboxVideoClient({ baseUrl: notFound.baseUrl, probe: jobsProbe(true,), },);
    await expect(
      client404.submit({ templateId: "ltx25-t2v", templateVersion: "9", },),
    ).rejects.toThrow("not loadable (unknown template)",);

    const down = serveVideo(() => new Response("comfyui unavailable", { status: 501, },));
    const client501 = createHonkboxVideoClient({ baseUrl: down.baseUrl, probe: jobsProbe(true,), },);
    await expect(
      client501.submit({ templateId: "ltx25-t2v", templateVersion: "1", },),
    ).rejects.toThrow("comfyui is unavailable",);
  });
});
