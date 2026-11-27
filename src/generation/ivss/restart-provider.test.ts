// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { mkdtemp, rm, } from "node:fs/promises";
import { tmpdir, } from "node:os";
import { join, } from "node:path";

import type { Config, } from "../../config/schema";
import { createIvssRestartProvider, RESTART_PROVIDER_BUDGET_MS, } from "./restart-provider";

// Resource contract: each test owns its own ephemeral-port HTTP stub and a
// temp upload dir; nothing is shared between tests.

describe("createIvssRestartProvider", () => {
  let uploadDir: string;

  beforeEach(async () => {
    uploadDir = await mkdtemp(join(tmpdir(), "ivss-provider-",),);
  },);

  afterEach(async () => {
    await rm(uploadDir, { recursive: true, force: true, },);
  },);

  /** Minimal config cast: only the fields the provider factory reads. */
  const configWith = (video: unknown,): Config =>
    ({
      assets: { uploadDir, },
      generation: { providers: { video, }, },
    }) as Config;

  const comfyProvider = (baseUrl: string,) => ({
    name: "test-comfy",
    baseUrl,
    apiFamily: "comfyui",
    workflow: "txt2video",
    timeout: 500,
    generationTimeout: 500,
  });

  /** History stub serving one canned answer per prompt id. */
  const serveHistory = (
    responder: (promptId: string,) => { status: number; body: unknown } | undefined,
  ): { url: string; stop: () => Promise<void> } => {
    const server = Bun.serve({
      port: 0,
      fetch: async (request,) => {
        const promptId = new URL(request.url,).pathname.replace("/history/", "",);
        const answer = responder(promptId,);
        if (!answer) { return new Response("not found", { status: 404, },); }
        return Response.json(answer.body, { status: answer.status, },);
      },
    },);

    return { url: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true,), };
  };

  test("exposes the documented 10s boot budget", () => {
    expect(RESTART_PROVIDER_BUDGET_MS,).toBe(10_000,);
  });

  test("returns null without a ComfyUI video provider", () => {
    expect(createIvssRestartProvider({ config: configWith([],), },),).toBeNull();
    expect(
      createIvssRestartProvider({ config: { assets: { uploadDir, }, } as Config, },),
    ).toBeNull();
  });

  test("returns null on an invalid provider URL", () => {
    expect(
      createIvssRestartProvider({ config: configWith([comfyProvider("not a url",),],), },),
    ).toBeNull();
  });

  test("a finished poll with files yields done with refs", async () => {
    const history = serveHistory(() => ({
      status: 200,
      body: {
        "prompt-1": {
          status: { status_str: "success", completed: true, },
          outputs: {
            "9": { videos: [{ filename: "clip.webm", },], files: [{ filename: "l.latent", },], },
          },
        },
      },
    }));

    try {
      const provider = createIvssRestartProvider({
        config: configWith([comfyProvider(history.url,),],),
      },);

      expect(provider,).not.toBeNull();

      const verdict = await provider!.poll("prompt-1",);
      expect(verdict,).toEqual({
        done: true,
        refs: [
          { kind: "video", file: { filename: "clip.webm", }, },
          { kind: "other", file: { filename: "l.latent", }, },
        ],
      },);

      expect(provider!.uploadDir,).toBe(uploadDir,);
    } finally {
      await history.stop();
    }
  });

  test("unfinished, failed-with-error and empty-files results yield done false", async () => {
    const history = serveHistory((promptId,) => ({
      status: 200,
      body: promptId === "p-unknown"
        ? {}
        : promptId === "p-failed"
        ? { "p-failed": { status: { status_str: "error", completed: true, }, error: "boom", }, }
        : { "p-empty": { status: { status_str: "success", completed: true, }, outputs: {}, }, },
    }));

    try {
      const provider = createIvssRestartProvider({
        config: configWith([comfyProvider(history.url,),],),
      },)!;

      expect(await provider.poll("p-unknown",),).toEqual({ done: false, },);
      expect(await provider.poll("p-failed",),).toEqual({ done: false, },);
      expect(await provider.poll("p-empty",),).toEqual({ done: false, },);
    } finally {
      await history.stop();
    }
  });

  test("a rejecting poll propagates", async () => {
    const history = serveHistory(() => undefined);

    try {
      const provider = createIvssRestartProvider({
        config: configWith([comfyProvider(history.url,),],),
      },)!;

      await expect(provider.poll("any",),).rejects.toThrow();
    } finally {
      await history.stop();
    }
  });

  test("a silent poll rejects after the injected budget", async () => {
    // Accepts the connection but never answers inside the injected budget.
    const server = Bun.serve({
      port: 0,
      fetch: () => new Promise<Response>(() => {},),
    },);

    try {
      const provider = createIvssRestartProvider({
        config: configWith([comfyProvider(`http://127.0.0.1:${server.port}`,),],),
        budgetMs: 50,
      },)!;

      await expect(provider.poll("slow",),).rejects.toThrow(
        "ComfyUI restart poll exceeded 50ms",
      );
    } finally {
      server.stop(true,);
    }
  });
});
