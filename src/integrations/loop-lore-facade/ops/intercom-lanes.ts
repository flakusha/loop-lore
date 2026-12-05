// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 360

// src/integrations/loop-lore-facade/ops/intercom-lanes.ts — process-local lane
// claim/release plus read-only research discovery
// (TASK-harness-inter-agent-messaging-lanes, lane-ops half).
//
// The in-process Map is the contention authority; the `.tmp/intercom/LANE-*.md`
// marker is only a visibility artefact, never an arbitrary path. Both are
// derived from the injected root and a name that passes INTERCOM_SAFE_NAME.
// No DB, no migration, no route, no new dependency.

import { type Static, } from "@sinclair/typebox";
import { Value, } from "@sinclair/typebox/value";
import { t, } from "elysia";
import type { Kysely, } from "kysely";
import type { Stats, } from "node:fs";
import { lstat, mkdir, readdir, readFile, unlink, writeFile, } from "node:fs/promises";
import { dirname, join, resolve, } from "node:path";
import { chatPolicy, } from "../../../api-governance/rate-limiting/policies";
import type { Config, } from "../../../config/schema";
import type { DB, } from "../../../db/schema";
import { type FacadeRegistry, } from "../registry";
import type { FacadeContext, FacadeOp, FacadeResult, } from "../types";
import {
  INTERCOM_LANE_FILE_PREFIX,
  INTERCOM_OPS,
  INTERCOM_SAFE_NAME,
  type IntercomLaneClaimPayload,
  type IntercomLaneReleasePayload,
  type IntercomResearchDiscoverPayload,
  type IntercomResearchMatch,
} from "./intercom-types";
import { badBodyResult, callerIdentity, READ_ONLY_ANNOTATIONS, } from "./shared";

/** Shared registration deps — the same shape HandlerOpts carries. */
export interface IntercomLanesFacadeDeps {
  database: Kysely<DB>;
  config: Config;
}

/** Injection seam: tests point every marker and scan at an isolated root. */
export interface IntercomLanesOpts {
  root?: string;
}

interface LaneClaim {
  readonly lane: string;
  readonly owner: string;
  readonly claimedAt: string;
}

interface LaneMarker {
  readonly owner: string | null;
  readonly claimedAt: string | null;
}

/** Process-local claims, keyed by resolved root AND lane name. */
const claims = new Map<string, LaneClaim>();

/** Exactly the two read-only discovery roots, relative to opts.root. */
const DISCOVERY_DIRS = [".tmp/research", ".plan",] as const;

const DEFAULT_DISCOVERY_LIMIT = 25;
const MAX_DISCOVERY_LIMIT = 100;
const MAX_QUERY_LENGTH = 200;
/** Bounds work per call; the 2 MB ticket index is deliberately scanned. */
const MAX_SCAN_FILES = 2_000;
const MAX_SCAN_BYTES = 4 * 1024 * 1024;

const LaneBody = t.Object({ name: t.String({ minLength: 1, maxLength: 64, },), },);
const DiscoverBody = t.Object({
  query: t.String({ minLength: 1, maxLength: MAX_QUERY_LENGTH, },),
  limit: t.Optional(t.Number(),),
},);

/** Shared typed rejection — every lane refusal has the same envelope. */
function reject(status: number, code: string, message: string,): FacadeResult {
  return { ok: false, status, json: { error: code, message, }, };
}

function errorCode(error: unknown,): string | undefined {
  if (!(error instanceof Error) || !("code" in error)) { return undefined; }
  return typeof error.code === "string" ? error.code : undefined;
}

function markerBody(claim: LaneClaim,): string {
  return `# ${INTERCOM_LANE_FILE_PREFIX}${claim.lane}\n\n` +
    `owner: ${encodeURIComponent(claim.owner,)}\nclaimedAt: ${claim.claimedAt}\n`;
}

/**
 * Read a marker without trusting its contents. A missing file is null; an
 * unparseable owner is `{ owner: null }`, which no caller may claim or delete.
 * @param file - the deterministic marker path
 * @returns the marker owner (decoded) and claim time, or null when absent
 */
async function readMarker(file: string,): Promise<LaneMarker | null> {
  let text: string;
  try {
    text = await readFile(file, "utf8",);
  } catch (error) {
    if (errorCode(error,) === "ENOENT") { return null; }
    throw error;
  }

  const owner = text.match(/^owner: (\S+)$/m,)?.[1];
  const claimedAt = text.match(/^claimedAt: (\S+)$/m,)?.[1] ?? null;
  if (owner === undefined) { return { owner: null, claimedAt, }; }
  try {
    return { owner: decodeURIComponent(owner,), claimedAt, };
  } catch {
    return { owner: null, claimedAt, };
  }
}

/**
 * Claim a lane for the server-resolved caller. Idempotent for the same owner,
 * 409 for anyone else; the marker is created only when absent.
 * @param opts - the facade context, lane name and resolved root
 * @returns the claim payload
 */
async function claimLane(opts: {
  ctx: FacadeContext;
  name: string;
  root: string;
},): Promise<FacadeResult> {
  const { ctx, name, root, } = opts;
  if (!INTERCOM_SAFE_NAME.test(name,)) { return reject(400, "invalid_lane_name", `unsafe lane name "${name}"`,); }
  const owner = callerIdentity(ctx,).userId;
  const key = `${root}\0${name}`;
  const held = claims.get(key,);
  if (held) {
    if (held.owner !== owner) {
      return reject(409, "lane_claimed", `lane "${name}" is held by another owner`,);
    }

    const existing: IntercomLaneClaimPayload = {
      op: INTERCOM_OPS.claimLane,
      lane: held.lane,
      owner: held.owner,
      claimedAt: held.claimedAt,
    };

    return { ok: true, status: 200, json: existing, };
  }

  const file = join(root, ".tmp", "intercom", `${INTERCOM_LANE_FILE_PREFIX}${name}.md`,);
  const marker = await readMarker(file,);
  if (marker && marker.owner !== owner) {
    return reject(409, "lane_claimed", `lane "${name}" is held by another owner`,);
  }

  const claim: LaneClaim = {
    lane: name,
    owner,
    claimedAt: marker?.claimedAt ?? new Date().toISOString(),
  };

  if (!marker) {
    try {
      await mkdir(dirname(file,), { recursive: true, },);
      // wx: never overwrite a marker another process created in the gap.
      await writeFile(file, markerBody(claim,), { encoding: "utf8", flag: "wx", },);
    } catch (error) {
      if (errorCode(error,) === "EEXIST") {
        return reject(409, "lane_claimed", `lane "${name}" is held by another owner`,);
      }

      throw error;
    }
  }

  claims.set(key, claim,);
  const payload: IntercomLaneClaimPayload = {
    op: INTERCOM_OPS.claimLane,
    lane: claim.lane,
    owner: claim.owner,
    claimedAt: claim.claimedAt,
  };

  return { ok: true, status: 200, json: payload, };
}

/**
 * Release a lane held by the caller, deleting the marker only when its owner
 * matches. A marker belonging to somebody else is never removed.
 * @param opts - the facade context, lane name and resolved root
 * @returns the release payload
 */
async function releaseLane(opts: {
  ctx: FacadeContext;
  name: string;
  root: string;
},): Promise<FacadeResult> {
  const { ctx, name, root, } = opts;
  if (!INTERCOM_SAFE_NAME.test(name,)) { return reject(400, "invalid_lane_name", `unsafe lane name "${name}"`,); }
  const owner = callerIdentity(ctx,).userId;
  const key = `${root}\0${name}`;
  const held = claims.get(key,);
  if (!held) { return reject(404, "lane_not_claimed", `lane "${name}" is not claimed`,); }
  if (held.owner !== owner) {
    return reject(409, "lane_claimed", `lane "${name}" is held by another owner`,);
  }

  const file = join(root, ".tmp", "intercom", `${INTERCOM_LANE_FILE_PREFIX}${name}.md`,);
  const marker = await readMarker(file,);
  if (marker && marker.owner !== owner) {
    return reject(409, "lane_claimed", `lane "${name}" is held by another owner`,);
  }

  let markerDeleted = false;
  if (marker) {
    try {
      await unlink(file,);
      markerDeleted = true;
    } catch (error) {
      if (errorCode(error,) !== "ENOENT") { throw error; }
    }
  }

  claims.delete(key,);
  const payload: IntercomLaneReleasePayload = {
    op: INTERCOM_OPS.releaseLane,
    lane: name,
    released: true,
    markerDeleted,
  };

  return { ok: true, status: 200, json: payload, };
}

/** Yield regular files under one scan root, never following symlinks. */
async function* walkFiles(absDir: string, relDir: string,): AsyncGenerator<{ abs: string; rel: string }> {
  let stat: Stats;
  try {
    stat = await lstat(absDir,);
  } catch (error) {
    if (errorCode(error,) === "ENOENT") { return; }
    throw error;
  }

  if (!stat.isDirectory()) { return; }
  for (const entry of await readdir(absDir, { withFileTypes: true, },)) {
    if (entry.isSymbolicLink()) { continue; }
    const abs = join(absDir, entry.name,);
    const rel = `${relDir}/${entry.name}`;
    if (entry.isDirectory()) { yield* walkFiles(abs, rel,); }
    else if (entry.isFile()) {
      yield { abs, rel, };
    }
  }
}

/**
 * Read-only name/content scan over exactly `.tmp/research` and `.plan`.
 * @param opts - the query, clamped limit and resolved root
 * @returns relative paths with one line number per matching file
 */
async function discover(opts: {
  query: string;
  limit: number;
  root: string;
},): Promise<FacadeResult> {
  const { query, limit, root, } = opts;
  const needle = query.trim().toLowerCase();
  if (needle === "") { return reject(400, "invalid_query", "query must not be blank",); }

  const matches: IntercomResearchMatch[] = [];
  let scanned = 0;
  scan: for (const dir of DISCOVERY_DIRS) {
    for await (const file of walkFiles(join(root, dir,), dir,)) {
      if (scanned >= MAX_SCAN_FILES) { break scan; }
      scanned += 1;
      const stat = await lstat(file.abs,);
      if (stat.size > MAX_SCAN_BYTES) { continue; }
      const content = await readFile(file.abs, "utf8",);
      const at = content.toLowerCase().indexOf(needle,);
      if (at >= 0) {
        matches.push({ path: file.rel, line: content.slice(0, at,).split("\n",).length, },);
      } else if (file.rel.toLowerCase().includes(needle,)) {
        matches.push({ path: file.rel, line: 0, },);
      }

      if (matches.length >= limit) { break scan; }
    }
  }

  matches.sort((a, b,) => a.path.localeCompare(b.path,) || a.line - b.line);
  const payload: IntercomResearchDiscoverPayload = {
    op: INTERCOM_OPS.researchDiscover,
    query,
    limit,
    matches,
  };

  return { ok: true, status: 200, json: payload, };
}

/**
 * Register the three lane-management ops on a facade registry.
 * @param registry - the target facade registry
 * @param _deps - shared facade deps; these ops intentionally never touch the DB
 * @param opts - root override for isolated tests (defaults to process.cwd())
 * @throws Error when the registry rejects an op
 */
export function registerIntercomLanesOps(
  registry: FacadeRegistry,
  _deps: IntercomLanesFacadeDeps,
  opts: IntercomLanesOpts = {},
): void {
  const root = resolve(opts.root ?? process.cwd(),);

  const ops: FacadeOp[] = [
    {
      name: INTERCOM_OPS.claimLane,
      domain: "delegation",
      summary: "Claim a process-local intercom lane",
      description: "Claims LANE-<name> for the server-resolved caller. Idempotent for the same owner, " +
        "409 for a different owner. Writes only the deterministic .tmp/intercom/LANE-<name>.md marker.",
      scope: "chat-write",
      ratePolicy: chatPolicy,
      bodySchema: LaneBody,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false, },
      handler: async (ctx: FacadeContext, body: unknown,): Promise<FacadeResult> => {
        if (!Value.Check(LaneBody, body,)) { return badBodyResult(INTERCOM_OPS.claimLane,); }
        return claimLane({ ctx, name: (body as Static<typeof LaneBody>).name, root, },);
      },
    },
    {
      name: INTERCOM_OPS.releaseLane,
      domain: "delegation",
      summary: "Release a process-local intercom lane",
      description: "Releases a lane held by the caller and deletes its marker only when the marker owner " +
        "matches. A claim held by another owner is refused with 409.",
      scope: "chat-write",
      ratePolicy: chatPolicy,
      bodySchema: LaneBody,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false, },
      handler: async (ctx: FacadeContext, body: unknown,): Promise<FacadeResult> => {
        if (!Value.Check(LaneBody, body,)) { return badBodyResult(INTERCOM_OPS.releaseLane,); }
        return releaseLane({ ctx, name: (body as Static<typeof LaneBody>).name, root, },);
      },
    },
    {
      name: INTERCOM_OPS.researchDiscover,
      domain: "delegation",
      summary: "Read-only discovery over research and plan documents",
      description: "Searches only .tmp/research and .plan beneath the configured root. Never writes, " +
        "never follows symlinks, returns relative paths only, and caps results at 100 (default 25).",
      scope: "read",
      ratePolicy: chatPolicy,
      bodySchema: DiscoverBody,
      annotations: READ_ONLY_ANNOTATIONS,
      handler: async (_ctx: FacadeContext, body: unknown,): Promise<FacadeResult> => {
        if (!Value.Check(DiscoverBody, body,)) { return badBodyResult(INTERCOM_OPS.researchDiscover,); }
        const parsed = body as Static<typeof DiscoverBody>;
        const requested = parsed.limit;
        const limit = requested === undefined || !Number.isFinite(requested,)
          ? DEFAULT_DISCOVERY_LIMIT
          : Math.min(MAX_DISCOVERY_LIMIT, Math.max(1, Math.floor(requested,),),);

        return discover({ query: parsed.query, limit, root, },);
      },
    },
  ];

  for (const op of ops) {
    const registered = registry.register(op,);
    if (!registered.ok) { throw new Error(registered.message,); }
  }
}
