// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Default-seam coverage for server autostart: the real health probe against a
 * live loopback stub, and the https ephemeral-port instance error. Spawn is
 * always stubbed - no server child process is started.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { resetEffectiveServerBindForTests, setEffectiveServerBind, } from "../config/state-dir";
import {
  ensureLocalServer,
  resetAutostartForTests,
  type ServerChild,
  setAutostartSeamsForTests,
  type SpawnOptions,
} from "./server-autostart";

const ENV_KEYS = ["LOOP_LORE_INSTANCE", "LOOP_LORE_NO_AUTOSTART", "LOOP_LORE_API_BASE_URL", "PORT",] as const;

beforeEach(() => {
  for (const key of ENV_KEYS) {
    delete process.env[key];
  }
},);

afterEach(async () => {
  await resetAutostartForTests();
  for (const key of ENV_KEYS) {
    delete process.env[key];
  }
},);

/** Spawn seam that records the attempt and fails the test loudly. */
function unexpectedSpawn(spawns: SpawnOptions[],): (options: SpawnOptions,) => ServerChild {
  return (options,) => {
    spawns.push(options,);
    throw new Error("unexpected spawn",);
  };
}

describe("server-autostart default seams", () => {
  test("https loopback on an ephemeral port without an instance → actionable error, no spawn", async () => {
    const spawns: SpawnOptions[] = [];
    setAutostartSeamsForTests({
      probe: async () => false,
      spawn: unexpectedSpawn(spawns,),
      tls: () => ({ keyPath: "/tmp/key.pem", certPath: "/tmp/cert.pem", caPem: "-----BEGIN CERTIFICATE-----", }),
    },);

    setEffectiveServerBind({ port: 0, },);
    try {
      await expect(
        ensureLocalServer({ apiBase: "https://127.0.0.1:0", },),
      ).rejects.toThrow(/could not resolve the instance directory/,);

      expect(spawns,).toHaveLength(0,);
    } finally {
      resetEffectiveServerBindForTests();
    }
  });

  test("default probe treats a healthy loopback server as reachable", async () => {
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => new Response("ok",),
    },);

    try {
      const spawns: SpawnOptions[] = [];
      setAutostartSeamsForTests({ spawn: unexpectedSpawn(spawns,), },);
      expect(await ensureLocalServer({ apiBase: `http://127.0.0.1:${server.port}`, },),).toBeUndefined();
      expect(spawns,).toHaveLength(0,);
    } finally {
      server.stop(true,);
    }
  });
});
