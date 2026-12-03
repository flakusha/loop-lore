// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * thread-principal tests: the per-thread principal, the DATA-LAYER user scope
 * and the secret mount.
 *
 * Resource contract (parallel-safe): one :memory: SQLite per test via
 * createTestDb, one mkdtemp dir per test for the thread dir and the mount,
 * one child process for the env proof; no ports, no sleeps. The state-dir env
 * override is restored in afterEach, so the thread dir never lands in the
 * developer's real state dir.
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import type { Kysely, } from "kysely";
import { mkdtemp, readFile, rm, } from "node:fs/promises";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { encryptValue, } from "../../crypto/byok";
import type { DB, } from "../../db/schema";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertActors, } from "../../test-utils/insert-helpers";
import { JsonRpcProcess, } from "./jsonrpc-process";
import {
  HARNESS_THREAD_ID_ENV,
  harnessThreadId,
  resolveThreadPrincipal,
  type ThreadPrincipal,
} from "./thread-principal";
import {
  HARNESS_SECRET_MOUNT_ENV,
  mountThreadSecrets,
  threadSecretMountEnv,
} from "./thread-secret-mount";
import { threadUserScope, } from "./thread-user-scope";

/** The BYOK master key the fixture's key rows are sealed with. */
const BYOK_KEY = "byok-master-key-0123456789abcdef";

/** The two users the fixture holds: A owns the thread, B is the other one. */
const USER_A = "user-thread-a";
const USER_B = "user-thread-b";

/** The chat the thread's rows belong to. */
const CHAT_ID = "chat-thread-1";

/** The secret the mount holds — it must never reach the child env. */
const SECRET_VALUE = "super-secret-key-value";

/** What the child reports about its own environment. */
interface EnvProbe {
  mount: string | null;
  thread: string | null;
  leaked: boolean;
}

/** The child: it answers with what its environment holds. */
const ENV_CHILD = `
process.stdin.once("data", (line) => {
  const request = JSON.parse(String(line));
  process.stdout.write(JSON.stringify({
    jsonrpc: "2.0",
    id: request.id,
    result: {
      mount: process.env.${HARNESS_SECRET_MOUNT_ENV} ?? null,
      thread: process.env.${HARNESS_THREAD_ID_ENV} ?? null,
      leaked: Object.values(process.env).some((value) => value === "${SECRET_VALUE}"),
    },
  }) + "\\n");
});
`;

let fixture: TestDb;
let db: Kysely<DB>;
let root = "";
let previousStateDir: string | undefined;
let previousInstance: string | undefined;

/**
 * A thread principal bound to one user.
 * @param userId - the user the thread belongs to
 * @returns the principal
 */
function principalFor(userId: string,): ThreadPrincipal {
  const id = harnessThreadId({ userId, chatId: CHAT_ID, actorId: userId, },);
  if (id === null) { throw new Error("the fixture's binding must resolve to a thread id",); }
  return { id, userId, root: join(root, userId,), };
}

beforeEach(async () => {
  fixture = await createTestDb();
  db = fixture.db;
  root = await mkdtemp(join(tmpdir(), "loop-lore-thread-",),);
  // The thread dir lives under the state dir: point it at the fixture's
  // temp dir and restore the env afterwards.
  previousStateDir = process.env.LOOP_LORE_STATE_DIR;
  previousInstance = process.env.LOOP_LORE_INSTANCE;
  process.env.LOOP_LORE_STATE_DIR = root;
  process.env.LOOP_LORE_INSTANCE = "thread-test";

  const keyA = await encryptValue("key-value-a", BYOK_KEY,);
  const keyB = await encryptValue("key-value-b", BYOK_KEY,);
  await db.insertInto("users",).values([
    {
      id: USER_A,
      username: "thread-a",
      display_name: "Thread A",
      role: "user",
      status: "active",
      settings: JSON.stringify({ marker: "a", },),
    },
    {
      id: USER_B,
      username: "thread-b",
      display_name: "Thread B",
      role: "user",
      status: "active",
      settings: JSON.stringify({ marker: "b", },),
    },
  ],).execute();

  await db.insertInto("user_api_keys",).values([
    { id: "key-a", user_id: USER_A, provider_name: "zai", api_key_encrypted: keyA, key_version: 1, },
    { id: "key-b", user_id: USER_B, provider_name: "zai", api_key_encrypted: keyB, key_version: 1, },
  ],).execute();

  await insertActors(db, "Thread A", {
    id: USER_A,
    actor_type: "user",
    agent_type: "none",
    user_id: USER_A,
    owner_id: USER_A,
    settings: "{}",
    import_spec: "raw",
    data_source_format: "json",
    data_raw: null,
  } as never,);

  await db.insertInto("chats",).values({
    id: CHAT_ID,
    name: "Thread Chat",
    type: "direct",
    mode: "direct",
    created_by: USER_A,
    max_turns: null,
  } as never,).execute();

  await db.insertInto("chat_participants",).values({
    chat_id: CHAT_ID,
    actor_id: USER_A,
    role_in_chat: "owner",
  },).execute();
},);

afterEach(async () => {
  if (previousStateDir === undefined) {
    delete process.env.LOOP_LORE_STATE_DIR;
  } else {
    process.env.LOOP_LORE_STATE_DIR = previousStateDir;
  }

  if (previousInstance === undefined) {
    delete process.env.LOOP_LORE_INSTANCE;
  } else {
    process.env.LOOP_LORE_INSTANCE = previousInstance;
  }

  await destroyTestDb(fixture,);
  await rm(root, { recursive: true, force: true, },);
},);

describe("threadUserScope — one thread, one user", () => {
  it("reads the bound user's own rows", async () => {
    const scope = threadUserScope({
      database: db,
      principal: principalFor(USER_A,),
      byoKey: { enabled: true, encryptionKey: BYOK_KEY, },
    },);

    expect(await scope.loadSettings(),).toBe(JSON.stringify({ marker: "a", },),);
    expect(await scope.loadApiKeys(),).toEqual({ zai: "key-value-a", },);

    const other = threadUserScope({
      database: db,
      principal: principalFor(USER_B,),
      byoKey: { enabled: true, encryptionKey: BYOK_KEY, },
    },);

    expect(await other.loadSettings(),).toBe(JSON.stringify({ marker: "b", },),);
    expect(await other.loadApiKeys(),).toEqual({ zai: "key-value-b", },);
  });

  it("refuses another user's rows on both paths", async () => {
    const scope = threadUserScope({
      database: db,
      principal: principalFor(USER_A,),
      byoKey: { enabled: true, encryptionKey: BYOK_KEY, },
    },);

    expect(await scope.loadSettings(USER_B,),).toBeNull();
    expect(await scope.loadApiKeys(USER_B,),).toBeNull();
  });
});

describe("the secret mount", () => {
  it("keeps the secret value out of the child env while the mount path rides it", async () => {
    const mount = await mountThreadSecrets({ root, secrets: { zai: SECRET_VALUE, }, },);
    const secretPath = mount.files["zai"];
    expect(secretPath,).toBeDefined();
    expect(await readFile(secretPath!, "utf8",),).toBe(SECRET_VALUE,);

    const threadId = `${USER_A}:${CHAT_ID}:${USER_A}`;
    const transport = new JsonRpcProcess({
      command: [process.execPath, "-e", ENV_CHILD,],
      env: { ...threadSecretMountEnv(mount,), [HARNESS_THREAD_ID_ENV]: threadId, },
      requestTimeoutMs: 5000,
    },);

    try {
      const probe = await transport.request("probe", {},) as EnvProbe;
      expect(probe.mount,).toBe(mount.dir,);
      expect(probe.thread,).toBe(threadId,);
      expect(probe.leaked,).toBe(false,);
    } finally {
      transport.close();
    }
  });
});

describe("resolveThreadPrincipal", () => {
  it("resolves a participant's thread under the state dir", async () => {
    const resolution = await resolveThreadPrincipal({
      database: db,
      binding: { userId: USER_A, chatId: CHAT_ID, actorId: USER_A, },
    },);

    expect(resolution.ok,).toBe(true,);
    if (!resolution.ok) { return; }
    expect(resolution.principal.userId,).toBe(USER_A,);
    expect(String(resolution.principal.id,),).toBe(`${USER_A}:${CHAT_ID}:${USER_A}`,);
    expect(resolution.principal.root.startsWith(root,),).toBe(true,);
  });

  it("denies an unknown user and a caller that is not a chat participant", async () => {
    const unknown = await resolveThreadPrincipal({
      database: db,
      binding: { userId: "user-nobody", chatId: CHAT_ID, actorId: "user-nobody", },
    },);

    expect(unknown.ok,).toBe(false,);
    expect(unknown.ok === false ? unknown.code : "",).toBe("unknown_user",);

    const outsider = await resolveThreadPrincipal({
      database: db,
      binding: { userId: USER_B, chatId: CHAT_ID, actorId: USER_B, },
    },);

    expect(outsider.ok,).toBe(false,);
    expect(outsider.ok === false ? outsider.code : "",).toBe("chat_not_owned",);
  });
});
