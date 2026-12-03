// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Capability-gated honkbox video client over loopback HTTP (unique ports). */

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

const servers: Array<ReturnType<typeof Bun.serve>> = [];

afterEach(() => {
  for (const server of servers.splice(0,)) { server.stop(true,); }
},);

/** @param video - advertised features.video value
 * @returns a supported probe carrying that flag
 */
function videoProbe(video: boolean,): HonkboxProbeResult {
  const parsed = parseHonkboxCapabilities({
    api_version: "v1",
    server: { name: "honkbox", version: "0.9.0", },
    features: {
      vision: { built: false, models: 0, },
      controlnet: { available: false, models: 0, },
      lora: false,
      video,
      jobs: true,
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
  handler: (request: Request,) => Response,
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
  test("refuses before any HTTP when the capability is absent or off", () => {
    const { baseUrl, auth, } = serveVideo(() => Response.json({ job_id: "unused", },));

    expect(
      () => createHonkboxVideoClient({ baseUrl, probe: undefined, },),
    ).toThrow(HonkboxVideoUnavailableError,);

    expect(
      () => createHonkboxVideoClient({ baseUrl, probe: videoProbe(false,), },),
    ).toThrow(HonkboxVideoUnavailableError,);

    expect(auth(),).toBeNull();

    expect(() => assertHonkboxVideoAvailable(undefined,)).toThrow(HonkboxVideoUnavailableError,);
    expect(() => assertHonkboxVideoAvailable(videoProbe(false,),)).toThrow(HonkboxVideoUnavailableError,);
    expect(() => assertHonkboxVideoAvailable(videoProbe(true,),)).not.toThrow();
  });

  test("submits, polls and selects the primary artifact with bearer auth", async () => {
    const paths: string[] = [];
    const { baseUrl, auth, } = serveVideo((request,) => {
      const url = new URL(request.url,);
      paths.push(`${request.method} ${url.pathname}`,);
      if (url.pathname === "/v1/videos/jobs" && request.method === "POST") {
        return Response.json({ job_id: "job-7", },);
      }

      if (url.pathname === "/v1/videos/jobs/job-7") {
        return Response.json({ status: "running", pct: 42, },);
      }

      if (url.pathname === "/v1/videos/jobs/job-7/result") {
        return Response.json([
          { event: "job_result", artifact_id: "secondary", artifact_index: 3, },
          {
            event: "job_result",
            artifact_id: "primary",
            artifact_primary: true,
            sha256: "abc123",
            size_bytes: 221,
          },
        ],);
      }

      return new Response("not found", { status: 404, },);
    },);

    const client = createHonkboxVideoClient({
      baseUrl,
      apiKey: "test-key",
      probe: videoProbe(true,),
    },);

    expect(await client.submit({ workflowId: "h3-local", prompt: "a shot", },),).toEqual({
      jobId: "job-7",
    },);

    expect(await client.poll("job-7",),).toEqual({ jobId: "job-7", status: "running", pct: 42, },);
    expect(await client.result("job-7",),).toEqual({
      artifactId: "primary",
      sha256: "abc123",
      sizeBytes: 221,
    },);

    expect(auth(),).toBe("Bearer test-key",);
    expect(paths[0],).toBe(`POST /v1${HONKBOX_VIDEO_JOBS_PATH}`,);

    expect(paths,).toEqual([
      "POST /v1/videos/jobs",
      "GET /v1/videos/jobs/job-7",
      "GET /v1/videos/jobs/job-7/result",
    ],);
  });

  test("a missing video route surfaces the named error", async () => {
    const { baseUrl, } = serveVideo(() => new Response("no video route", { status: 404, },));
    const client = createHonkboxVideoClient({ baseUrl, probe: videoProbe(true,), },);

    await expect(
      client.submit({ workflowId: "h3-local", prompt: "a shot", },),
    ).rejects.toBeInstanceOf(HonkboxVideoUnavailableError,);
  });
});
