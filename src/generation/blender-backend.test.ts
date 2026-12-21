// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { beforeEach, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { Config, } from "../config/schema";
import type { DB, } from "../db/schema";
import {
  __resetBlenderBackends,
  type BlenderBackend,
  registerBlenderBackend,
  resolveBlenderBackend,
  unregisterBlenderBackend,
} from "./blender-backend";
import type { HonkboxBlenderTarget, } from "./honkbox-blender-dispatch";

const database = {} as Kysely<DB>;

function makeConfig(backend: "honkbox" | "local" | "none",): Config {
  return { integrations: { blender: { backend, binaryPath: "", }, }, } as unknown as Config;
}

function fakeLocal(
  capabilities: Awaited<ReturnType<BlenderBackend["capabilities"]>> = { available: true, },
): BlenderBackend {
  return {
    id: "local",
    capabilities: async () => capabilities,
    submit: async () => ({ jobId: "local-1", }),
    collect: async () => ({ ok: false, reason: "failed", detail: "not run", }),
    cancel: async () => false,
  };
}

function honkboxTarget(): HonkboxBlenderTarget {
  return {
    endpoint: { baseUrl: "http://127.0.0.1:9/v1", },
    probe: {} as HonkboxBlenderTarget["probe"],
  };
}

beforeEach(() => {
  __resetBlenderBackends();
},);

test('"none" disables the route with a named reason', async () => {
  const resolved = await resolveBlenderBackend({ config: makeConfig("none",), database, },);
  expect(resolved.ok,).toBe(false,);
  if (resolved.ok) { return; }
  expect(resolved.reason,).toContain("disabled",);
});

test("the default honkbox selection refuses when the provider is unavailable", async () => {
  const resolved = await resolveBlenderBackend({
    config: makeConfig("honkbox",),
    database,
    deps: { honkboxTarget: async () => undefined, },
  },);

  expect(resolved.ok,).toBe(false,);
  if (resolved.ok) { return; }
  expect(resolved.reason,).toContain("honkbox",);
});

test("the honkbox selection returns the honkbox adapter", async () => {
  const resolved = await resolveBlenderBackend({
    config: makeConfig("honkbox",),
    database,
    deps: { honkboxTarget: async () => honkboxTarget(), },
  },);

  expect(resolved.ok,).toBe(true,);
  if (!resolved.ok) { return; }
  expect(resolved.backend.id,).toBe("honkbox",);
});

test("the honkbox pin never fails over to a registered local backend", async () => {
  registerBlenderBackend(fakeLocal(),);
  const resolved = await resolveBlenderBackend({
    config: makeConfig("honkbox",),
    database,
    deps: { honkboxTarget: async () => undefined, },
  },);

  expect(resolved.ok,).toBe(false,);
});

test("the local selection requires the blender-local plugin backend", async () => {
  const resolved = await resolveBlenderBackend({ config: makeConfig("local",), database, },);
  expect(resolved.ok,).toBe(false,);
  if (resolved.ok) { return; }
  expect(resolved.reason,).toContain("blender-local plugin",);
});

test("the local selection returns a registered available backend", async () => {
  registerBlenderBackend(fakeLocal(),);
  const resolved = await resolveBlenderBackend({ config: makeConfig("local",), database, },);
  expect(resolved.ok,).toBe(true,);
  if (!resolved.ok) { return; }
  expect(resolved.backend.id,).toBe("local",);
});

test("unregistering the local backend drops it from selection", async () => {
  registerBlenderBackend(fakeLocal(),);
  unregisterBlenderBackend("local",);
  const resolved = await resolveBlenderBackend({ config: makeConfig("local",), database, },);
  expect(resolved.ok,).toBe(false,);
});

test("the local selection refuses an unavailable backend with its reason", async () => {
  registerBlenderBackend(fakeLocal({ available: false, reason: "Requires Blender 4.5.15, found 4.4.0", },),);
  const resolved = await resolveBlenderBackend({ config: makeConfig("local",), database, },);
  expect(resolved.ok,).toBe(false,);
  if (resolved.ok) { return; }
  expect(resolved.reason,).toContain("4.4.0",);
});
