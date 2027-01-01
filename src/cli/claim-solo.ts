// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 350

/**
 * `bun run user:claim-solo`: migrate an existing solo/demo user into a normal
 * credentialed account in place (same user/actor id, no data move). Explicit
 * operator action only; never runs at boot.
 */
import "../config/instance-flag";
import type { Kysely, } from "kysely";
import { hashPassword, } from "../auth/password";
import { loadConfig, } from "../config/load";
import type { Config, } from "../config/schema";
import { getDatabase, } from "../db";
import { UserRole, UserStatus, } from "../db/enums";
import type { DB, } from "../db/schema";
import { createLogger, getLogger, } from "../logger";
import { jsonStringifyOr, safeJsonStringify, } from "../utils";
import { promptPassword, } from "./login";
import { flag, object, option, optional, runScript, string, withDefault, } from "./parser";

const USERNAME_RE = /^[a-zA-Z0-9._-]{3,32}$/;
const MIN_PASSWORD_LENGTH = 8;
const ROLE_MAP = {
  admin: UserRole.Admin,
  user: UserRole.User,
  creator: UserRole.Creator,
  moderator: UserRole.Moderator,
  player: UserRole.Player,
} as const satisfies Record<string, UserRole>;

const claimSoloParser = object({
  username: option("--username", string(),),
  displayName: optional(option("--display-name", string(),),),
  passwordEnv: optional(option("--password-env", string(),),),
  userId: optional(option("--user-id", string(),),),
  role: withDefault(option("--role", string(),), "admin",),
  dryRun: withDefault(flag("--dry-run",), false,),
  wipeProviderKeys: withDefault(flag("--wipe-provider-keys",), false,),
  json: withDefault(flag("--json",), false,),
},);

export type ClaimSoloRole = keyof typeof ROLE_MAP;

export interface ClaimSoloOptions {
  username: string;
  password: string;
  displayName?: string;
  role?: ClaimSoloRole;
  demoUsername?: string;
  userId?: string;
  dryRun?: boolean;
  /** Opt-in destructive deletion of the claimed user's encrypted BYO provider keys. */
  wipeProviderKeys?: boolean;
}

export interface ClaimSoloResult {
  userId: string;
  username: string;
  displayName: string;
  role: ClaimSoloRole;
  previousUsername: string;
  revokedSessions: number;
  revokedApiKeys: number;
  dryRun: boolean;
}

interface SoloCandidate {
  id: string;
  username: string;
  display_name: string;
}

export function validateClaimUsername(value: string,): string {
  const username = value.trim();
  if (!USERNAME_RE.test(username,)) {
    throw new Error(
      "Invalid --username: use 3-32 chars matching [a-zA-Z0-9._-] (no spaces).",
    );
  }

  return username;
}

export function validateClaimPassword(value: string,): string {
  if (value.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`,);
  }

  return value;
}

function parseClaimRole(value: string,): ClaimSoloRole {
  if (Object.hasOwn(ROLE_MAP, value,)) { return value as ClaimSoloRole; }
  const allowed = Object.keys(ROLE_MAP,).join(", ",);
  throw new Error(
    `Invalid --role ${jsonStringifyOr(value, String(value,),)}. Allowed: ${allowed} (solo is not allowed).`,
  );
}

async function findSoloCandidate(
  db: Kysely<DB>,
  demoUsername: string | undefined,
  userId?: string,
): Promise<SoloCandidate> {
  if (userId !== undefined) {
    const row = await db
      .selectFrom("users",)
      .select(["id", "username", "display_name", "role", "status",],)
      .where("id", "=", userId,)
      .executeTakeFirst();

    if (!row) {
      throw new Error(`No user found for --user-id ${jsonStringifyOr(userId, userId,)}.`,);
    }

    if (row.role !== UserRole.Solo || row.status !== UserStatus.Active) {
      throw new Error(
        `User ${
          jsonStringifyOr(userId, userId,)
        } is not an active solo user (role=${row.role}, status=${row.status}); refusing to modify.`,
      );
    }

    return { id: row.id, username: row.username, display_name: row.display_name, };
  }

  const rows = await db
    .selectFrom("users",)
    .select(["id", "username", "display_name",],)
    .where("role", "=", UserRole.Solo,)
    .where("status", "=", UserStatus.Active,)
    .orderBy("created_at", "asc",)
    .execute();

  if (rows.length === 0) {
    throw new Error(
      "No active solo user found. Nothing to claim (solo mode may never have been used on this instance). If already claimed, sign in with the claimed credentials.",
    );
  }

  const onlyRow = rows[0];
  if (rows.length === 1 && onlyRow !== undefined) { return onlyRow; }

  const demoMatch = demoUsername
    ? rows.filter((row,) => row.username === demoUsername)
    : [];

  const onlyDemo = demoMatch[0];
  if (demoMatch.length === 1 && onlyDemo !== undefined) { return onlyDemo; }

  const ids = rows.map((row,) => `${row.username} (${row.id})`).join(", ",);
  throw new Error(
    `Ambiguous solo users (${rows.length}): ${ids}. Refusing to modify without an explicit single candidate; pass --user-id <id>.`,
  );
}

async function ensureActorRow(trx: Kysely<DB>, user: SoloCandidate, displayName: string,): Promise<void> {
  const existing = await trx
    .selectFrom("actors",)
    .select("id",)
    .where("id", "=", user.id,)
    .executeTakeFirst();

  if (existing) { return; }
  await trx
    .insertInto("actors",)
    .values({
      id: user.id,
      user_id: user.id,
      owner_id: user.id,
      actor_type: "user",
      display_name: displayName,
      agent_type: "none",
      settings: "{}",
    },)
    .execute();
}

async function countRows(
  db: Kysely<DB>,
  table: "sessions" | "user_api_keys",
  userId: string,
): Promise<number> {
  const row = await db
    .selectFrom(table,)
    .select((eb,) => eb.fn.countAll<number>().as("count",))
    .where("user_id", "=", userId,)
    .executeTakeFirst();

  return Number(row?.count ?? 0,);
}

/**
 * Promote a solo user in place to a normal credentialed account.
 * Keeps user/actor id stable; revokes existing sessions. Encrypted BYO provider
 * keys (`user_api_keys`) are preserved unless `wipeProviderKeys` is true.
 */
export async function claimSoloUser(
  db: Kysely<DB>,
  options: ClaimSoloOptions,
): Promise<ClaimSoloResult> {
  const username = validateClaimUsername(options.username,);
  const password = validateClaimPassword(options.password,);
  const role = parseClaimRole(options.role ?? "admin",);
  const displayName = options.displayName?.trim() || username;
  const userId = options.userId?.trim() || undefined;

  const candidate = await findSoloCandidate(db, options.demoUsername, userId,);
  const wipeProviderKeys = options.wipeProviderKeys === true;
  if (candidate.username !== username) {
    const conflict = await db
      .selectFrom("users",)
      .select("id",)
      .where("username", "=", username,)
      .executeTakeFirst();

    if (conflict && conflict.id !== candidate.id) {
      throw new Error(`Username ${jsonStringifyOr(username, username,)} is already taken.`,);
    }
  }

  if (options.dryRun) {
    const revokedSessions = await countRows(db, "sessions", candidate.id,);
    const revokedApiKeys = wipeProviderKeys ? await countRows(db, "user_api_keys", candidate.id,) : 0;

    return {
      userId: candidate.id,
      username,
      displayName,
      role,
      previousUsername: candidate.username,
      revokedSessions,
      revokedApiKeys,
      dryRun: true,
    };
  }

  const secretHash = await hashPassword(password,);

  return await db.transaction().execute(async (trx,) => {
    const fresh = await trx
      .selectFrom("users",)
      .select(["id", "username", "display_name", "role", "status",],)
      .where("id", "=", candidate.id,)
      .executeTakeFirst();

    if (!fresh || fresh.role !== UserRole.Solo || fresh.status !== UserStatus.Active) {
      throw new Error("Solo user candidate changed before update; refusing to modify.",);
    }

    if (fresh.username !== username) {
      const conflict = await trx
        .selectFrom("users",)
        .select("id",)
        .where("username", "=", username,)
        .executeTakeFirst();

      if (conflict && conflict.id !== fresh.id) {
        throw new Error(`Username ${jsonStringifyOr(username, username,)} is already taken.`,);
      }
    }

    await trx
      .updateTable("users",)
      .set({
        username,
        display_name: displayName,
        secret_hash: secretHash,
        role: ROLE_MAP[role],
      },)
      .where("id", "=", fresh.id,)
      .where("role", "=", UserRole.Solo,)
      .executeTakeFirstOrThrow();

    await ensureActorRow(trx, candidate, displayName,);

    const deletedSessions = await trx
      .deleteFrom("sessions",)
      .where("user_id", "=", fresh.id,)
      .executeTakeFirst();

    const deletedProviderKeys = wipeProviderKeys
      ? await trx
        .deleteFrom("user_api_keys",)
        .where("user_id", "=", fresh.id,)
        .executeTakeFirst()
      : undefined;

    return {
      userId: fresh.id,
      username,
      displayName,
      role,
      previousUsername: fresh.username,
      revokedSessions: Number(deletedSessions.numDeletedRows ?? 0n,),
      revokedApiKeys: Number(deletedProviderKeys?.numDeletedRows ?? 0n,),
      dryRun: false,
    };
  },);
}

function readPasswordFromEnv(name: string,): string {
  const value = process.env[name];
  if (value === undefined) {
    throw new Error(
      `--password-env ${jsonStringifyOr(name, name,)} is set but that environment variable is not present.`,
    );
  }

  return value;
}

async function resolvePassword(passwordEnv: string | undefined,): Promise<string> {
  if (passwordEnv !== undefined) { return readPasswordFromEnv(passwordEnv,); }
  if (!process.stdin.isTTY) {
    throw new Error(
      "No --password-env provided and stdin is not a TTY. Set --password-env <ENV_NAME> to a secret env var.",
    );
  }

  const password = await promptPassword(process.stdin,);
  return password;
}

export async function runClaimSoloCli(argv = process.argv.slice(2,),): Promise<number> {
  createLogger();
  try {
    const args = runScript(claimSoloParser, {
      programName: "user:claim-solo",
      args: argv,
      brief: "Claim the solo/demo user in place (set handle/password, keep data).",
      help: "option",
      description:
        "Selects an active solo user, sets username/password/role in place (same user id), and revokes DB sessions. Encrypted BYO provider keys are preserved unless --wipe-provider-keys is passed (opt-in, destructive; never deletes under --dry-run). No data move. No --force. Password is read from --password-env or TTY prompt (never printed).",
    },);

    const password = await resolvePassword(args.passwordEnv,);
    let demoUsername = "demo";
    try {
      const config: Config = loadConfig(process.cwd(), { skipFirstBootPromotion: true, },);
      demoUsername = config.auth.demoUsername ?? "demo";
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err,);
      process.stderr.write(
        `warning: could not load config (${msg}); falling back to demo username "demo". Pass --user-id to select the solo user explicitly.\n`,
      );
    }

    let db: Kysely<DB>;
    try {
      db = getDatabase();
    } catch (err) {
      throw new Error(`Failed to open database: ${err instanceof Error ? err.message : String(err,)}`,);
    }

    const result = await claimSoloUser(db, {
      username: args.username,
      password,
      displayName: args.displayName,
      role: parseClaimRole(args.role,),
      demoUsername,
      userId: args.userId,
      dryRun: args.dryRun,
      wipeProviderKeys: args.wipeProviderKeys,
    },);

    const note = result.dryRun
      ? "Dry run; no changes written."
      : `DB sessions revoked; session-backed JWTs will be rejected on next auth; ${
        args.wipeProviderKeys
          ? "encrypted BYO provider keys wiped"
          : "encrypted BYO provider keys preserved (pass --wipe-provider-keys to delete them)"
      }; sign in with the new password.`;

    const payload = {
      ok: true,
      ...result,
      note,
    };

    try {
      getLogger().child({ module: "cli.claim-solo", },).info(
        result.dryRun ? "claim-solo dry-run" : "claim-solo claimed",
        {
          userId: result.userId,
          role: result.role,
          revokedSessions: result.revokedSessions,
          revokedApiKeys: result.revokedApiKeys,
          dryRun: result.dryRun,
        },
      );
    } catch {
      // Logging must not hide the command result.
    }

    const rendered = safeJsonStringify(payload, args.json ? undefined : 2,);
    process.stdout.write(`${rendered.ok ? rendered.value : jsonStringifyOr(payload,)}\n`,);
    return 0;
  } catch (error) {
    process.stderr.write(`error: ${error instanceof Error ? error.message : String(error,)}\n`,);
    return 2;
  }
}

if (import.meta.main) {
  process.exit(await runClaimSoloCli(),);
}
