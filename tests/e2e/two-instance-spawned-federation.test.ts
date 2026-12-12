// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Spawned two-process federation smoke: boots the REAL server
 * (`bun run src/server/index.ts`) twice on one host with env-only
 * per-instance differentiation (distinct LOOP_LORE_INSTANCE + state dir,
 * PORT=0 ephemeral binds, no SERVER_PUBLIC_ORIGIN), discovers each bound
 * port from the child's own listen log, then proves through production
 * wiring:
 *   1. /api/instance-state advertises the ACTUAL bound port (gap-4: the
 *      bound port is published onto config.server after serve()).
 *   2. /.well-known/nodeinfo links derive from httpsPort (gap-3), never 0.
 *   3. Admin peer-save on each side (loopback + sharedToken) probes the
 *      peer reachable/trusted over a real socket.
 *   4. One mesh leg A→B (reserve → seal → deliver) stores on the peer.
 *
 * The in-process sibling (two-instance-federation.test.ts) hand-patches
 * publicOrigin/port around Bun.serve; this file never patches — it only
 * spawns, waits, and speaks HTTP/public module helpers.
 */

import { pushEnvelope, } from "@/federation/delivery";
import { createMeshEncryption, } from "@/federation/encryption";
import { sealContent, } from "@/federation/envelope";
import { requestReservation, } from "@/federation/fan-out";
import { type PeerPost, postPeerJson, } from "@/federation/peer-fetch";
import type { Subprocess, } from "bun";
import { afterAll, describe, expect, test, } from "bun:test";
import { mkdtempSync, rmSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, resolve, } from "node:path";
import { createClient, } from "./helpers/client";

const PSK = "spawned-two-instance-psk";
const PEER_TOKEN = "spawned-loopback-peer-token";
const BYOK_KEY = "spawned-byok-encryption-key-0123456789";
const JWT_SECRET = "spawned-jwt-secret-at-least-32-characters";
const CSRF_SECRET = "spawned-csrf-secret-at-least-32-chars";
const REPO_ROOT = resolve(import.meta.dir, "..", "..",);

/** Subset of GET /api/instance-state this smoke asserts on. */
interface InstanceStateBody {
  instanceId: string;
  nodeRole: string;
}

/** Subset of GET /.well-known/nodeinfo this smoke asserts on. */
interface NodeinfoBody {
  links: { href: string }[];
}

interface SpawnedInstance {
  slug: string;
  proc: Subprocess<"ignore", "pipe", "pipe">;
  log: { text: string };
  exited: { code: number | null };
  origin: string;
  port: number;
}

const stateRoot = mkdtempSync(join(tmpdir(), "loop-lore-spawned-fed-",),);
const children: SpawnedInstance[] = [];

/**
 * @param stream Child stdout/stderr pipe
 * @param log Accumulator appended in place
 */
function drain(stream: ReadableStream<Uint8Array> | null, log: { text: string },): void {
  if (stream === null) { return; }
  void (async () => {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value, } = await reader.read();
      if (done) { break; }
      log.text += decoder.decode(value, { stream: true, },);
    }
  })();
}

/**
 * @param slug Instance slug (also LOOP_LORE_INSTANCE)
 * @returns Child env: inherited process env with per-instance overrides
 */
function childEnv(slug: string,): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value,] of Object.entries(process.env,)) {
    if (value !== undefined) { env[key] = value; }
  }

  // The test preload (tests/setup-globals.ts) exports a shared
  // LOOP_LORE_DB_PATH; inherited, it would beat the per-instance state dir
  // and both children would open one DB file. Explicit upload dir likewise.
  delete env["LOOP_LORE_DB_PATH"];
  delete env["ASSETS_UPLOAD_DIR"];
  return {
    ...env,
    LOOP_LORE_INSTANCE: slug,
    LOOP_LORE_STATE_DIR: join(stateRoot, slug, "state",),
    PORT: "0",
    HOST: "127.0.0.1",
    FEDERATION_ENABLED: "true",
    // No cron in the smoke: the scheduler starts (in createApp) before
    // migrations run on a fresh DB, which races its first ticks.
    CRON_ENABLED: "false",
    MESH_PSK: PSK,
    BYO_KEY_ENCRYPTION_KEY: BYOK_KEY,
    AUTH_JWT_SECRET: JWT_SECRET,
    AUTH_CSRF_SECRET: CSRF_SECRET,
    TELEMETRY_PII_SECRET: "spawned-telemetry-pii-secret-32chars!!",
    NSFW_PII_SECRET: "spawned-nsfw-pii-secret-32-chars!!!!!",
    NSFW_FLAG_REPORTER_HASH_SECRET: "spawned-reporter-hash-secret-32chars!",
    NO_PROXY: "127.0.0.1,localhost",
    no_proxy: "127.0.0.1,localhost",
  };
}

/**
 * @param slug Instance slug
 * @returns Spawned production server (not yet known-bound)
 */
function spawnInstance(slug: string,): SpawnedInstance {
  const proc = Bun.spawn(["bun", "run", "src/server/index.ts",], {
    cwd: REPO_ROOT,
    env: childEnv(slug,),
    stdout: "pipe",
    stderr: "pipe",
  },);

  const log = { text: "", };
  drain(proc.stdout, log,);
  drain(proc.stderr, log,);
  const instance: SpawnedInstance = {
    slug,
    proc,
    log,
    exited: { code: null, },
    origin: "",
    port: 0,
  };

  void proc.exited.then((code,) => {
    instance.exited.code = code;
  },);

  children.push(instance,);
  return instance;
}

/**
 * Poll the child's listen log for candidate bound ports and probe
 * /api/instance-state until one answers 200 (boot readiness gate lifted).
 * The sleep is only poll cadence against an external OS process — there
 * is no in-process signal or fake clock that can observe its boot.
 * @param instance Spawned instance to discover
 */
async function waitForBoundPort(instance: SpawnedInstance,): Promise<void> {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (instance.exited.code !== null) {
      throw new Error(
        `spawned ${instance.slug} exited ${instance.exited.code} before binding:\n${instance.log.text.slice(-3_000,)}`,
      );
    }

    const candidates = new Set<string>();
    for (const match of instance.log.text.matchAll(/http:\/\/127\.0\.0\.1:(\d+)/g,)) {
      if (match[1] !== undefined && match[1] !== "0") { candidates.add(match[1],); }
    }

    for (const portText of candidates) {
      const port = Number(portText,);
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/instance-state`, {
          signal: AbortSignal.timeout(2_000,),
        },);

        if (res.ok) {
          instance.port = port;
          instance.origin = `http://127.0.0.1:${port}`;
          return;
        }
      } catch { /* not listening yet — next tick */ }
    }

    await Bun.sleep(500,);
  }

  throw new Error(
    `spawned ${instance.slug} never answered /api/instance-state:\n${instance.log.text.slice(-3_000,)}`,
  );
}

/**
 * @param instance Spawned instance to stop (SIGTERM, then SIGKILL)
 */
async function stopInstance(instance: SpawnedInstance,): Promise<void> {
  if (instance.exited.code !== null) { return; }
  instance.proc.kill("SIGTERM",);
  const exited = await Promise.race([
    instance.proc.exited.then(() => true),
    Bun.sleep(5_000,).then(() => false),
  ],);

  if (!exited) {
    instance.proc.kill("SIGKILL",);
    await instance.proc.exited;
  }
}

afterAll(async () => {
  for (const child of children.splice(0,)) { await stopInstance(child,); }
  rmSync(stateRoot, { recursive: true, force: true, },);
},);

describe("spawned two-process local federation", () => {
  test("both processes boot, advertise bound ports, peer-save and deliver A→B", async () => {
    const alpha = spawnInstance("spawn-alpha",);
    const beta = spawnInstance("spawn-beta",);
    await Promise.all([waitForBoundPort(alpha,), waitForBoundPort(beta,),],);

    expect(alpha.origin,).not.toBe(beta.origin,);
    for (const instance of [alpha, beta,]) {
      const res = await fetch(`${instance.origin}/api/instance-state`,);
      expect(res.status,).toBe(200,);
      const state: InstanceStateBody = await res.json();
      // Gap-4: ephemeral bind published — advertised id carries the real port.
      expect(state.instanceId,).toBe(`127.0.0.1:${instance.port}`,);
      expect(state.nodeRole,).toBe("instance",);

      // Gap-3: nodeinfo href derives from the bound httpsPort, never port 0.
      const nodeinfo = await fetch(`${instance.origin}/.well-known/nodeinfo`,);
      const linksBody: NodeinfoBody = await nodeinfo.json();
      const href = linksBody.links[0]?.href ?? "";
      expect(href,).toMatch(/^https:\/\/127\.0\.0\.1:\d+\/nodeinfo\/2\.1$/,);
      expect(href.endsWith(":0",),).toBe(false,);
    }

    // Admin-save each peer (loopback + token) on the other side: the save
    // probe must reach the live peer and store it trusted.
    for (const [host, peer,] of [[alpha, beta,], [beta, alpha,],] as const) {
      const client = createClient(host.origin,);
      expect(await client.login(),).toBe(true,);
      const saved = await client.post("/api/v1/admin/federation/peers", {
        origin: peer.origin,
        sharedToken: PEER_TOKEN,
      },);

      if (!saved.ok) {
        throw new Error(
          `peer-save ${host.origin} -> ${peer.origin} failed: ${saved.status} ${saved.error ?? ""} (${
            saved.code ?? ""
          })`,
        );
      }

      expect(JSON.stringify(saved.data,),).not.toContain(PEER_TOKEN,);
    }

    // One mesh leg A→B over real sockets (sender uses the public helpers;
    // the receiver is the spawned production process).
    const post: PeerPost = (url, body,) => postPeerJson(url, body, undefined, 5_000, PSK,);
    const encryption = createMeshEncryption(PSK,);
    const content = "spawned mesh hello";
    const probe = await sealContent({
      id: "spawned-content",
      origin: alpha.origin,
      content,
      cipher: encryption.psk,
    },);

    const granted = await requestReservation(post, beta.origin, {
      senderOrigin: alpha.origin,
      contentHash: probe.hash,
      sizeBytes: probe.size,
      contentType: "blob",
    }, { meshPsk: PSK, },);

    const envelope = await sealContent({
      id: "spawned-content",
      origin: alpha.origin,
      content,
      cipher: encryption.contentCipher(granted.contentKey,),
    },);

    const verdict = await pushEnvelope(post, beta.origin, envelope, granted.reservationId,);
    expect(verdict,).toBe("stored",);
  }, 180_000,);
});
