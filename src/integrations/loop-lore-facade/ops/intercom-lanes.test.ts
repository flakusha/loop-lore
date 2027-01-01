// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/integrations/loop-lore-facade/ops/intercom-lanes.test.ts — lane claim,
// release and read-only discovery over an isolated temp root.
//
// Every test builds its own registry and temp root, cleans up in `finally`,
// and never touches a real server, port, env var or global registry.

import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile, } from "node:fs/promises";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import type { Config, } from "../../../config/schema";
import type { DB, } from "../../../db/schema";
import { createLogger, } from "../../../logger";
import { principalKind, } from "../../../middleware/principal-kind";
import { createRequestContext, } from "../../../middleware/types";
import { createTestDb, destroyTestDb, type TestDb, } from "../../../test-utils/create-test-db";
import { createFacadeRegistry, type FacadeRegistry, runFacadeOp, } from "../registry";
import { type FacadeContext, facadeContextFromRequestContext, } from "../types";
import { registerIntercomLanesOps, } from "./intercom-lanes";
import {
  INTERCOM_LANE_FILE_PREFIX,
  INTERCOM_OPS,
  type IntercomLaneClaimPayload,
  type IntercomResearchDiscoverPayload,
} from "./intercom-types";

const ALICE = "intercom-alice";
const BOB = "intercom-bob";

let fixture: TestDb;
let db: Kysely<DB>;
let config: Config;

beforeAll(async () => {
  createLogger({ level: "error", },);
  fixture = await createTestDb();
  db = fixture.db;
  config = {} as Config;
},);

afterAll(async () => {
  await destroyTestDb(fixture,);
},);

async function withRoot<T,>(fn: (root: string,) => Promise<T>,): Promise<T> {
  const root = await mkdtemp(join(tmpdir(), "intercom-lanes-",),);
  try {
    return await fn(root,);
  } finally {
    await rm(root, { recursive: true, force: true, },);
  }
}

function build(root: string,): FacadeRegistry {
  const registry = createFacadeRegistry();
  registerIntercomLanesOps(registry, { database: db, config, }, { root, },);
  return registry;
}

function ctxFor(userId: string, database: Kysely<DB> = db,): FacadeContext {
  const rc = createRequestContext({
    userId,
    userRole: "user",
    sessionId: null,
    principalKind: principalKind("user",),
  },);

  return facadeContextFromRequestContext({ ...rc, requestId: "req-intercom-lanes", }, database, config,);
}

function markerPath(root: string, name: string,): string {
  return join(root, ".tmp", "intercom", `${INTERCOM_LANE_FILE_PREFIX}${name}.md`,);
}

async function exists(path: string,): Promise<boolean> {
  try {
    await lstat(path,);
    return true;
  } catch {
    return false;
  }
}

/** Test-side read-only fingerprint: path, size and mtime of every entry. */
async function snapshot(root: string,): Promise<string[]> {
  const entries: string[] = [];
  const walk = async (dir: string, rel: string,): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true, },)) {
      const abs = join(dir, entry.name,);
      const name = `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        await walk(abs, name,);
        continue;
      }

      const stat = await lstat(abs,);
      entries.push(`${name}:${stat.size}:${stat.mtimeMs}`,);
    }
  };

  await walk(root, "",);
  return entries.sort();
}

describe("intercom lane ops", () => {
  test("claim is idempotent for one owner and release deletes the marker", async () => {
    await withRoot(async (root,) => {
      const registry = build(root,);
      const ctx = ctxFor(ALICE,);
      const first = await runFacadeOp(registry, ctx, INTERCOM_OPS.claimLane, { name: "lane-a", },);
      expect(first.status,).toBe(200,);
      const claim = first.json as IntercomLaneClaimPayload;
      expect(claim.op,).toBe(INTERCOM_OPS.claimLane,);
      expect(claim.lane,).toBe("lane-a",);
      expect(claim.owner,).toBe(ALICE,);
      expect(await readFile(markerPath(root, "lane-a",), "utf8",),).toContain(`owner: ${ALICE}`,);

      const again = await runFacadeOp(registry, ctx, INTERCOM_OPS.claimLane, { name: "lane-a", },);
      expect(again.status,).toBe(200,);
      expect((again.json as IntercomLaneClaimPayload).claimedAt,).toBe(claim.claimedAt,);

      const released = await runFacadeOp(registry, ctx, INTERCOM_OPS.releaseLane, { name: "lane-a", },);
      expect(released.status,).toBe(200,);
      expect(released.json,).toEqual({
        op: INTERCOM_OPS.releaseLane,
        lane: "lane-a",
        released: true,
        markerDeleted: true,
      },);

      expect(await exists(markerPath(root, "lane-a",),),).toBe(false,);

      const twice = await runFacadeOp(registry, ctx, INTERCOM_OPS.releaseLane, { name: "lane-a", },);
      expect(twice.status,).toBe(404,);
    },);
  });

  test("a second owner cannot claim or release a held lane, including concurrently", async () => {
    await withRoot(async (root,) => {
      const registry = build(root,);
      const race = await Promise.all([
        runFacadeOp(registry, ctxFor(ALICE,), INTERCOM_OPS.claimLane, { name: "race", },),
        runFacadeOp(registry, ctxFor(BOB,), INTERCOM_OPS.claimLane, { name: "race", },),
      ],);

      expect(race.map((result,) => result.status).sort(),).toEqual([200, 409,],);

      const winner = race.find((result,) => result.ok);
      if (!winner) { throw new Error("no claim won the race",); }
      const winnerId = (winner.json as IntercomLaneClaimPayload).owner;
      const loser = winnerId === ALICE ? BOB : ALICE;
      expect(await readFile(markerPath(root, "race",), "utf8",),).toContain(`owner: ${winnerId}`,);

      const otherClaim = await runFacadeOp(registry, ctxFor(loser,), INTERCOM_OPS.claimLane, { name: "race", },);
      expect(otherClaim.status,).toBe(409,);
      const otherRelease = await runFacadeOp(registry, ctxFor(loser,), INTERCOM_OPS.releaseLane, { name: "race", },);
      expect(otherRelease.status,).toBe(409,);
      expect(await exists(markerPath(root, "race",),),).toBe(true,);

      const release = await runFacadeOp(registry, ctxFor(winnerId,), INTERCOM_OPS.releaseLane, { name: "race", },);
      expect(release.status,).toBe(200,);
      expect(await exists(markerPath(root, "race",),),).toBe(false,);
    },);
  });

  test("unsafe names and body-supplied owners are refused or ignored", async () => {
    await withRoot(async (root,) => {
      const registry = build(root,);
      const ctx = ctxFor(ALICE,);
      for (const name of ["", "../escape", "/abs", "a/b", "a\\b", "..", "x".repeat(65,), " spaced",]) {
        const result = await runFacadeOp(registry, ctx, INTERCOM_OPS.claimLane, { name, },);
        expect(result.status,).toBe(400,);
      }

      const release = await runFacadeOp(registry, ctx, INTERCOM_OPS.releaseLane, { name: "../escape", },);
      expect(release.status,).toBe(400,);
      expect(await exists(join(root, ".tmp",),),).toBe(false,);

      const spoof = await runFacadeOp(registry, ctx, INTERCOM_OPS.claimLane, { name: "spoof", owner: BOB, },);
      expect(spoof.ok,).toBe(true,);
      expect((spoof.json as IntercomLaneClaimPayload).owner,).toBe(ALICE,);
    },);
  });

  test("a foreign or unparseable marker is never claimed or deleted", async () => {
    await withRoot(async (root,) => {
      const registry = build(root,);
      const dir = join(root, ".tmp", "intercom",);
      await mkdir(dir, { recursive: true, },);
      await writeFile(join(dir, "LANE-manual.md",), "# manual\nowner: someone-else\n",);
      await writeFile(join(dir, "LANE-broken.md",), "# no owner line\n",);

      for (const name of ["manual", "broken",]) {
        const claim = await runFacadeOp(registry, ctxFor(ALICE,), INTERCOM_OPS.claimLane, { name, },);
        expect(claim.status,).toBe(409,);
        const release = await runFacadeOp(registry, ctxFor(ALICE,), INTERCOM_OPS.releaseLane, { name, },);
        expect(release.status,).toBe(404,);
      }

      expect(await readFile(join(dir, "LANE-manual.md",), "utf8",),).toContain("someone-else",);
      expect(await readFile(join(dir, "LANE-broken.md",), "utf8",),).toContain("no owner line",);
    },);
  });

  test("discovery is bounded, relative, scoped and read-only", async () => {
    await withRoot(async (root,) => {
      const registry = build(root,);
      const ctx = ctxFor(ALICE,);
      await mkdir(join(root, ".tmp", "research",), { recursive: true, },);
      await mkdir(join(root, ".plan", "tickets",), { recursive: true, },);
      await mkdir(join(root, ".tmp", "other",), { recursive: true, },);
      for (let i = 0; i < 105; i += 1) {
        await writeFile(join(root, ".tmp", "research", `hit-${String(i,).padStart(3, "0",)}.md`,), "needle here\n",);
      }

      await writeFile(join(root, ".plan", "tickets", "plan-hit.md",), "planonly-token\n",);
      const outside = join(root, ".tmp", "other", "outside.md",);
      await writeFile(outside, "outsidetoken\n",);
      await symlink(outside, join(root, ".tmp", "research", "linked.md",),);
      const before = await snapshot(root,);

      const capped = await runFacadeOp(registry, ctx, INTERCOM_OPS.researchDiscover, { query: "needle", limit: 200, },);
      expect(capped.status,).toBe(200,);
      const cappedPayload = capped.json as IntercomResearchDiscoverPayload;
      expect(cappedPayload.limit,).toBe(100,);
      expect(cappedPayload.matches.length,).toBe(100,);
      expect(cappedPayload.matches.every((match,) => match.path.startsWith(".tmp/research/",)),).toBe(true,);
      expect(cappedPayload.matches.every((match,) => !match.path.startsWith("/",)),).toBe(true,);
      expect(cappedPayload.matches.every((match,) => !match.path.includes("linked.md",)),).toBe(true,);

      const defaulted = await runFacadeOp(registry, ctx, INTERCOM_OPS.researchDiscover, { query: "needle", },);
      expect((defaulted.json as IntercomResearchDiscoverPayload).matches.length,).toBe(25,);

      const planOnly = await runFacadeOp(registry, ctx, INTERCOM_OPS.researchDiscover, { query: "planonly-token", },);
      expect((planOnly.json as IntercomResearchDiscoverPayload).matches,).toEqual([{
        path: ".plan/tickets/plan-hit.md",
        line: 1,
      },],);

      const escaped = await runFacadeOp(registry, ctx, INTERCOM_OPS.researchDiscover, { query: "outsidetoken", },);
      expect((escaped.json as IntercomResearchDiscoverPayload).matches,).toEqual([],);

      const blank = await runFacadeOp(registry, ctx, INTERCOM_OPS.researchDiscover, { query: "   ", },);
      expect(blank.status,).toBe(400,);
      expect(await snapshot(root,),).toEqual(before,);
    },);
  });

  test("op handlers never access the database", async () => {
    await withRoot(async (root,) => {
      const registry = build(root,);
      const throwingDb = new Proxy({}, {
        get(_target, prop,) {
          throw new Error(`unexpected DB access: ${String(prop,)}`,);
        },
      },) as unknown as Kysely<DB>;

      const ctx = { ...ctxFor(ALICE,), database: throwingDb, };

      const claimOp = registry.resolve(INTERCOM_OPS.claimLane,);
      const releaseOp = registry.resolve(INTERCOM_OPS.releaseLane,);
      const discoverOp = registry.resolve(INTERCOM_OPS.researchDiscover,);
      if (!claimOp || !releaseOp || !discoverOp) { throw new Error("lane ops not registered",); }

      expect((await claimOp.handler(ctx, { name: "db-free", },)).status,).toBe(200,);
      expect((await discoverOp.handler(ctx, { query: "nothing-here", },)).status,).toBe(200,);
      expect((await releaseOp.handler(ctx, { name: "db-free", },)).status,).toBe(200,);
    },);
  });
});
