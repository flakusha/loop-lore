// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * SSE progress fan-out for POST /api/v1/image-edit/run: reuses the shipped
 * `ImageEditExecuteOpts.onProgress` seam (which ComfyUIEditProvider feeds from
 * `subscribeProgress`), emits terminal done/error frames and closes the stream,
 * and leaves non-streaming JSON callers unchanged.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../../../src/db/schema";
import { createLogger, } from "../../../../src/logger";
import { createTestDb, } from "../../../../src/test-utils/create-test-db";
import { streamImageEditProgress, } from "./progress-stream";
import { comfyuiProvider, handleRun, } from "./routes";
import { templateRegistry, } from "./template-registry";
import type {
  ImageEditExecuteOpts,
  ImageEditProgress,
  ImageEditRequest,
  ImageEditResult,
  WorkflowTemplate,
} from "./types";

/** Create logger once per process; ignore re-initialization. */
function createLoggerSafe(): void {
  try {
    createLogger({ level: "error", },);
  } catch {
    // Already initialized — ignore.
  }
}

const template: WorkflowTemplate = {
  id: `progress-stream-${crypto.randomUUID()}`,
  name: "Progress Stream Fixture",
  description: "fixture for SSE progress delivery",
  category: "txt2img",
  backends: ["comfyui",],
  required_nodes: [],
  parameters: [],
  build: () => ({}),
};

const results: ImageEditResult[] = [{
  id: "asset-1",
  filename: "out.png",
  url: "/api/v1/assets/asset-1/raw",
  mimeType: "image/png",
},];

let db: Kysely<DB>;
let originalExecute: typeof comfyuiProvider.execute;
let executeImpl: (
  request: ImageEditRequest,
  tpl: WorkflowTemplate,
  opts: ImageEditExecuteOpts,
) => Promise<ImageEditResult[]>;

function run(headers?: Record<string, string>,): Promise<Response> {
  return handleRun(
    new Request("http://localhost/api/v1/image-edit/run", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers, },
      body: JSON.stringify({ template_id: template.id, backend: "comfyui", params: {}, },),
    },),
    {
      database: db,
      userId: "progress-owner",
      userRole: "user", // Config-file hydration reads the real loader (which seeds instance env
      // into process.env); this test exercises the progress path only.
      loadFileTemplates: async () => {},
    },
  );
}

interface SseFrame {
  event: string;
  data: unknown;
}

/** Reads until the SSE stream closes, so an unclosed stream fails by timeout. */
async function readFrames(res: Response,): Promise<SseFrame[]> {
  expect(res.headers.get("content-type",),).toContain("text/event-stream",);
  const text = await res.text();
  return text.trimEnd().split("\n\n",).map((frame,) => {
    const [eventLine = "", dataLine = "",] = frame.split("\n",);
    return {
      event: eventLine.replace(/^event: /, "",),
      data: JSON.parse(dataLine.replace(/^data: /, "",),),
    };
  },);
}

beforeAll(async () => {
  createLoggerSafe();
  ({ db, } = await createTestDb());
  templateRegistry.register(template,);
  originalExecute = comfyuiProvider.execute;
  comfyuiProvider.execute = (request, tpl, opts,) => executeImpl(request, tpl, opts,);
},);

beforeEach(() => {
  executeImpl = async () => results;
},);

afterAll(async () => {
  comfyuiProvider.execute = originalExecute;
  templateRegistry.unregister(template.id,);
  await db.destroy();
},);

describe("POST /api/v1/image-edit/run SSE progress", () => {
  test("fans out onProgress events and closes with the unchanged result envelope", async () => {
    const emitted: ImageEditProgress[] = [
      { status: "pending", message: "Building workflow...", },
      { status: "running", progress: 0.5, message: "Executing node...", },
      { status: "completed", progress: 1, },
    ];

    executeImpl = async (_request, _tpl, opts,) => {
      for (const progress of emitted) { opts.onProgress?.(progress,); }
      return results;
    };

    const frames = await readFrames(await run({ accept: "text/event-stream", },),);
    expect(frames.map((frame,) => frame.event),).toEqual([
      "progress",
      "progress",
      "progress",
      "done",
    ],);

    expect(frames.slice(0, 3,).map((frame,) => frame.data),).toEqual(emitted,);
    expect(frames[3]?.data,).toEqual({
      data: results,
      meta: { api_version: "1", },
    },);
  });

  test("emits a terminal error frame and closes the stream on provider failure", async () => {
    executeImpl = async (_request, _tpl, opts,) => {
      opts.onProgress?.({ status: "running", progress: 0.2, },);
      throw new Error("socket failed; polling fallback exhausted",);
    };

    const frames = await readFrames(await run({ accept: "text/event-stream", },),);
    expect(frames.map((frame,) => frame.event),).toEqual(["progress", "error",],);
    expect(frames[1]?.data,).toEqual({
      error: "Image edit failed: socket failed; polling fallback exhausted",
    },);
  });

  test("non-streaming callers keep the JSON response shape and get no progress hook", async () => {
    let received: ImageEditExecuteOpts | undefined;
    executeImpl = async (_request, _tpl, opts,) => {
      received = opts;
      return results;
    };

    const res = await run();
    expect(res.headers.get("content-type",),).toContain("application/json",);
    expect(await res.json(),).toEqual({
      data: results,
      meta: { api_version: "1", },
    },);

    expect(received?.onProgress,).toBeUndefined();
  });

  test("streamImageEditProgress is opt-in and emits progress frames directly", async () => {
    expect(streamImageEditProgress(
      new Request("http://localhost/api/v1/image-edit/run", {
        method: "POST",
        headers: { accept: "application/json", },
      },),
      async () => results,
    ),).toBeNull();

    const res = streamImageEditProgress(
      new Request("http://localhost/api/v1/image-edit/run", {
        method: "POST",
        headers: { accept: "text/event-stream", },
      },),
      async (onProgress,) => {
        onProgress({ status: "running", progress: 0.25, },);
        return results;
      },
    );

    if (!res) { throw new Error("expected SSE response",); }
    const frames = await readFrames(res,);
    expect(frames.map((frame,) => frame.event),).toEqual(["progress", "done",],);
    expect(frames[0]?.data,).toEqual({ status: "running", progress: 0.25, },);
  });
});
