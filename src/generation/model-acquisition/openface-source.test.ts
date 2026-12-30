// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, } from "bun:test";
import type { Kysely, } from "kysely";
import { mkdtemp, rm, } from "node:fs/promises";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  assertOpenFaceRepo,
  OPENFACE_API_ORIGIN,
  OPENFACE_HANDOFF_NOTE,
  OPENFACE_MANIFEST_ONLY_NOTE,
  openFaceManifestUrl,
  openFaceSource,
} from "./openface-source";
import { COMFYUI_MODELS_DIR_ENV, createModelDownloadService, } from "./service";

interface FetchCall {
  url: string;
  headers: Headers;
}

function makeFetch(calls: FetchCall[], body: unknown, status = 200,): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit,) => {
    calls.push({
      url: typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
      headers: new Headers(init?.headers,),
    },);

    return new Response(JSON.stringify(body,), {
      status,
      headers: { "content-type": "application/json", },
    },);
  }) as unknown as typeof fetch;
}

const REPO = "models/acme/demo";
const MANIFEST_URL = `${OPENFACE_API_ORIGIN}/api/v1/repos/${REPO}`;
const SHA = "d".repeat(64,);
const INFO = "c".repeat(64,);
const MANIFEST = {
  schema: "openface.manifest.v1",
  type: "models",
  org: "acme",
  repo: "demo",
  infohash_v2: INFO,
  files: [
    { path: "model.safetensors", size: 1024, sha256: SHA, },
    { path: "sub/config.json", sizeBytes: 42, sha256: "not-a-sha", },
  ],
};

describe("openFaceSource.list", () => {
  it("maps manifest paths, sizes, sha256 and infohash with the main default revision", async () => {
    const calls: FetchCall[] = [];
    expect(openFaceManifestUrl(REPO,),).toBe(MANIFEST_URL,);
    const result = await openFaceSource.list({ repo: REPO, fetchImpl: makeFetch(calls, MANIFEST,), },);

    expect(result,).toEqual({
      ok: true,
      revision: "main",
      files: [
        { path: "model.safetensors", sizeBytes: 1024, sha256: SHA, infohash: INFO, },
        { path: "sub/config.json", sizeBytes: 42, infohash: INFO, },
      ],
    },);

    expect(calls[0]!.url,).toBe(MANIFEST_URL,);
    expect(calls[0]!.headers.has("authorization",),).toBe(false,);
  });

  it("reads real OpenFace snake_case size_bytes manifest shape", async () => {
    const calls: FetchCall[] = [];
    const result = await openFaceSource.list({
      repo: REPO,
      fetchImpl: makeFetch(calls, {
        manifest: {
          name: "DeepSeek-V4.1-Flash-1017-EXL3-EAQ-v1-2.9-bpw",
          type: "model",
          infohash_v2: INFO,
          files: [
            {
              path: "model.safetensors",
              size_bytes: 123456789,
              sha256: SHA,
              pieces_root: "abc123",
              format: "safetensors",
            },
          ],
        },
      },),
    },);

    expect(result,).toEqual({
      ok: true,
      revision: "main",
      files: [{ path: "model.safetensors", sizeBytes: 123456789, sha256: SHA, infohash: INFO, },],
    },);
  });

  it("reads a nested manifest and lets a per-file infohash override the root", async () => {
    const calls: FetchCall[] = [];
    const perFile = "f".repeat(64,);
    const result = await openFaceSource.list({
      repo: REPO,
      revision: "v1.0",
      fetchImpl: makeFetch(calls, {
        manifest: {
          infohash_v2: INFO,
          files: [{ path: "nested/a.bin", size: 7, sha256: SHA.toUpperCase(), infohash_v2: perFile, },],
        },
      },),
    },);

    expect(result,).toEqual({
      ok: true,
      revision: "v1.0",
      files: [{ path: "nested/a.bin", sizeBytes: 7, sha256: SHA, infohash: perFile, },],
    },);
  });

  it("fails cleanly on HTTP errors, malformed payloads and network errors", async () => {
    const statusFailure = await openFaceSource.list({
      repo: REPO,
      fetchImpl: makeFetch([], { error: "nope", }, 503,),
    },);

    expect(statusFailure,).toMatchObject({
      ok: false,
      error: "OpenFace manifest request failed [503]",
      status: 503,
    },);

    const payloads: unknown[] = [null, {}, { files: "nope", }, { files: [{},], }, { files: ["nope",], },];
    for (const body of payloads) {
      const result = await openFaceSource.list({ repo: REPO, fetchImpl: makeFetch([], body,), },);
      expect(result.ok,).toBe(false,);
      if (!result.ok) { expect(result.error,).toContain("malformed OpenFace manifest",); }
    }

    const unsafe = await openFaceSource.list({
      repo: REPO,
      fetchImpl: makeFetch([], { files: [{ path: "../escape", size: 1, },], },),
    },);

    expect(unsafe.ok,).toBe(false,);
    if (!unsafe.ok) { expect(unsafe.error,).toContain("unsafe path",); }

    const offline = (async () => {
      throw new Error("offline",);
    }) as unknown as typeof fetch;

    const networkFailure = await openFaceSource.list({ repo: REPO, fetchImpl: offline, },);
    expect(networkFailure.ok,).toBe(false,);
    if (!networkFailure.ok) { expect(networkFailure.error,).toBe("OpenFace manifest request failed",); }
  });
});

describe("openFaceSource coordinates and hosts", () => {
  it("requires type/org/name and rejects invalid repo coordinates", async () => {
    expect(assertOpenFaceRepo(REPO,),).toBe(REPO,);

    for (const bad of ["owner/model", "models/acme", "models/acme/demo/extra", "models/../demo", "",]) {
      expect(() => assertOpenFaceRepo(bad,)).toThrow("type/org/name",);
    }

    const calls: FetchCall[] = [];
    const result = await openFaceSource.list({ repo: "owner/model", fetchImpl: makeFetch(calls, MANIFEST,), },);
    expect(result.ok,).toBe(false,);
    if (!result.ok) { expect(result.error,).toContain("type/org/name",); }
    expect(calls.length,).toBe(0,);
  });

  it("allows only openface.co and its subdomains", () => {
    for (const host of ["openface.co", "cdn.openface.co", "API.OPENFACE.CO",]) {
      expect(openFaceSource.isAllowedHost(host,),).toBe(true,);
    }

    for (const host of ["evilopenface.co", "openface.co.evil.example", "huggingface.co",]) {
      expect(openFaceSource.isAllowedHost(host,),).toBe(false,);
    }

    expect(openFaceSource.isAuthHost("openface.co",),).toBe(true,);
    expect(openFaceSource.isAuthHost("cdn.openface.co",),).toBe(false,);
  });

  it("exposes the manifest URL, defaults and no-token contract", () => {
    expect(OPENFACE_API_ORIGIN,).toBe("https://openface.co",);
    expect(openFaceSource.id,).toBe("openface",);
    expect(openFaceSource.hostLabel,).toBe("OpenFace",);
    expect(openFaceSource.defaultRevision,).toBe("main",);
    expect(openFaceSource.normalizeRevision(undefined,),).toBe("main",);
    expect(openFaceSource.normalizeRevision("   ",),).toBe("main",);
    expect(openFaceSource.normalizeRevision("v1.0",),).toBe("v1.0",);
    expect(openFaceSource.tokenEnv,).toBeNull();
    expect(openFaceSource.openFile,).toBeUndefined();
    expect(openFaceSource.resolveUrl(REPO, "main", "model.safetensors",),).toBe(MANIFEST_URL,);
  });
});

describe("openface service manifest-only handoff", () => {
  let db: Kysely<DB>;
  let root: string;
  const config = { generation: { localModels: { sources: { openface: true, }, }, }, } as Config;

  beforeAll(async () => {
    ({ db, } = await createTestDb());
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "openface-service-",),);
  },);

  afterEach(async () => {
    await rm(root, { recursive: true, force: true, },);
  },);

  it("plans manifest files with handoff notes and rejects start without another fetch", async () => {
    const calls: FetchCall[] = [];
    const service = createModelDownloadService({
      database: db,
      config,
      env: { [COMFYUI_MODELS_DIR_ENV]: root, },
      fetchImpl: makeFetch(calls, MANIFEST,),
      honkbox: false,
    },);

    const planned = await service.plan({ repo: REPO, source: "openface", role: "checkpoint", },);
    expect(planned.ok,).toBe(true,);
    if (!planned.ok) { return; }
    expect(planned.plan.source,).toBe("openface",);
    expect(planned.plan.revision,).toBe("main",);
    expect(planned.plan.files,).toEqual([
      { path: "model.safetensors", sizeBytes: 1024, sha256: SHA, existing: false, },
      { path: "sub/config.json", sizeBytes: 42, existing: false, },
    ],);

    const notes = planned.plan.notes.join("\n",);
    expect(notes,).toContain(OPENFACE_MANIFEST_ONLY_NOTE,);
    expect(notes,).toContain(OPENFACE_HANDOFF_NOTE,);
    expect(notes,).toContain("openface CLI",);
    expect(notes,).toContain("BitTorrent",);
    expect(notes,).toContain(`file: model.safetensors sha256=${SHA} infohash=${INFO}`,);
    expect(notes,).toContain(`file: sub/config.json infohash=${INFO}`,);
    expect(notes,).not.toContain("/resolve/",);
    expect(calls.length,).toBe(1,);
    expect(calls[0]!.url,).toBe(MANIFEST_URL,);

    const started = await service.start({ repo: REPO, source: "openface", role: "checkpoint", },);
    expect(started.ok,).toBe(false,);
    if (started.ok) { return; }
    expect(started.code,).toBe("invalid",);
    expect(started.error,).toContain(OPENFACE_MANIFEST_ONLY_NOTE,);
    expect(started.error,).toContain(OPENFACE_HANDOFF_NOTE,);
    expect(started.error,).toContain("openface CLI",);
    expect(started.error,).toContain("BitTorrent",);
    expect(calls.length,).toBe(1,);
  });

  it("rejects openface planning when disabled by config", async () => {
    const service = createModelDownloadService({
      database: db,
      config: {} as Config,
      env: { [COMFYUI_MODELS_DIR_ENV]: root, },
      honkbox: false,
    },);

    const planned = await service.plan({ repo: REPO, source: "openface", role: "checkpoint", },);
    expect(planned.ok,).toBe(false,);
    if (planned.ok) { return; }
    expect(planned.code,).toBe("invalid",);
    expect(planned.error,).toContain("disabled",);
  });
});
