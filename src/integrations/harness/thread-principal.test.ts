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
import { existsSync, } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile, } from "node:fs/promises";
import { tmpdir, } from "node:os";
import { dirname, join, } from "node:path";
import { resolveInstanceDir, } from "../../config/state-dir";
import { encryptValue, } from "../../crypto/byok";
import type { DB, } from "../../db/schema";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertActors, } from "../../test-utils/insert-helpers";
import { JsonRpcProcess, } from "./jsonrpc-process";
import { resolveThreadBinding, } from "./thread-binding";
import {
  HARNESS_THREAD_ID_ENV,
  type HarnessThreadId,
  harnessThreadId,
  resolveThreadPrincipal,
  threadDirFor,
  type ThreadPrincipal,
} from "./thread-principal";
import {
  HARNESS_SECRET_MOUNT_ENV,
  mountThreadSecrets,
  threadSecretMountDir,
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

/** A character actor the caller impersonates: it has no participant row. */
const CHARACTER_ID = "actor-thread-character";

/** The secret the mount holds — it must never reach the child env. */
const SECRET_VALUE = "super-secret-key-value";

/** What the child reports about its own environment. */
interface EnvProbe {
  mount: string | null;
  thread: string | null;
  leaked: boolean;
  anthropic: string | null;
  provider: string | null;
}

/** The server-side provider keys a THREAD child must never inherit. */
const SERVER_ANTHROPIC_KEY = "server-anthropic-key";
const SERVER_PROVIDER_KEY = "server-provider-key";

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
      anthropic: process.env.ANTHROPIC_API_KEY ?? null,
      provider: process.env.LLM_PROVIDER_API_KEY ?? null,
    },
  }) + "\\n");
});
`;

let fixture: TestDb;
let db: Kysely<DB>;
let root = "";
let previousStateDir: string | undefined;
let previousInstance: string | undefined;
let previousByokEnabled: string | undefined;
let previousByokKey: string | undefined;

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
  previousByokEnabled = process.env.BYO_KEY_ENABLED;
  previousByokKey = process.env.BYO_KEY_ENCRYPTION_KEY;
  process.env.BYO_KEY_ENABLED = "true";
  process.env.BYO_KEY_ENCRYPTION_KEY = BYOK_KEY;
  process.env.ANTHROPIC_API_KEY = SERVER_ANTHROPIC_KEY;
  process.env.LLM_PROVIDER_API_KEY = SERVER_PROVIDER_KEY;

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

  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.LLM_PROVIDER_API_KEY;
  if (previousByokEnabled === undefined) {
    delete process.env.BYO_KEY_ENABLED;
  } else {
    process.env.BYO_KEY_ENABLED = previousByokEnabled;
  }

  if (previousByokKey === undefined) {
    delete process.env.BYO_KEY_ENCRYPTION_KEY;
  } else {
    process.env.BYO_KEY_ENCRYPTION_KEY = previousByokKey;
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
      // The shared/admin path still inherits the server env exactly as before.
      expect(probe.anthropic,).toBe(SERVER_ANTHROPIC_KEY,);
      expect(probe.provider,).toBe(SERVER_PROVIDER_KEY,);
    } finally {
      transport.close();
    }
  });

  it("keeps the SERVER's provider keys out of a thread child's env", async () => {
    const mount = await mountThreadSecrets({ root, secrets: { zai: SECRET_VALUE, }, },);
    const threadId = `${USER_A}:${CHAT_ID}:${USER_A}`;
    const transport = new JsonRpcProcess({
      command: [process.execPath, "-e", ENV_CHILD,],
      env: { ...threadSecretMountEnv(mount,), [HARNESS_THREAD_ID_ENV]: threadId, },
      minimalEnv: true,
      requestTimeoutMs: 5000,
    },);

    try {
      const probe = await transport.request("probe", {},) as EnvProbe;
      expect(probe.anthropic,).toBeNull();
      expect(probe.provider,).toBeNull();
      expect(probe.leaked,).toBe(false,);
      // The thread's own mount path and subject still ride the child env.
      expect(probe.mount,).toBe(mount.dir,);
      expect(probe.thread,).toBe(threadId,);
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

  it("resolves a thread whose ACTOR is a character the caller impersonates", async () => {
    // The impersonated character carries NO chat_participants row of its own
    // (`chat_participants.impersonate_actor_id` only references it), so the
    // production /harness shape must bind the thread to the USER.
    await insertActors(db, "Oracle", {
      id: CHARACTER_ID,
      actor_type: "character",
      agent_type: "ai",
      owner_id: USER_A,
      settings: "{}",
      import_spec: "raw",
      data_source_format: "json",
      data_raw: null,
    } as never,);

    const resolution = await resolveThreadPrincipal({
      database: db,
      binding: { userId: USER_A, chatId: CHAT_ID, actorId: CHARACTER_ID, },
    },);

    expect(resolution.ok,).toBe(true,);
    if (!resolution.ok) { return; }
    expect(resolution.principal.userId,).toBe(USER_A,);
    expect(String(resolution.principal.id,),).toBe(`${USER_A}:${CHAT_ID}:${CHARACTER_ID}`,);
  });

  it("refuses a caller who is not a participant even when the actor is one", async () => {
    await insertActors(db, "Shared", {
      id: CHARACTER_ID,
      actor_type: "character",
      agent_type: "ai",
      owner_id: USER_A,
      settings: "{}",
      import_spec: "raw",
      data_source_format: "json",
      data_raw: null,
    } as never,);

    await db.insertInto("chat_participants",).values({
      chat_id: CHAT_ID,
      actor_id: CHARACTER_ID,
      role_in_chat: "member",
    },).execute();

    // USER_B is not a participant of the chat: an actor that IS one must not
    // admit them into a thread.
    const resolution = await resolveThreadPrincipal({
      database: db,
      binding: { userId: USER_B, chatId: CHAT_ID, actorId: CHARACTER_ID, },
    },);

    expect(resolution.ok,).toBe(false,);
    expect(resolution.ok === false ? resolution.code : "",).toBe("chat_not_owned",);
  });
});

describe("resolveThreadBinding", () => {
  it("resolves the principal and the keys WITHOUT materializing the mount", async () => {
    const resolution = await resolveThreadBinding({
      database: db,
      userId: USER_A,
      chatId: CHAT_ID,
      actorId: USER_A,
    },);

    expect(resolution.ok,).toBe(true,);
    if (!resolution.ok) { return; }

    const id = `${USER_A}:${CHAT_ID}:${USER_A}` as HarnessThreadId;
    const root = threadDirFor(resolveInstanceDir(process.env,), USER_A, id,);
    expect(resolution.principal.root,).toBe(root,);
    // Nothing is written before the isolation gate allows the turn.
    expect(existsSync(threadSecretMountDir(root,),),).toBe(false,);
    expect(existsSync(threadSecretMountDir(resolution.principal.root,),),).toBe(false,);
  });
});

describe("the refusals of a thread", () => {
  it("denies an empty user id and an incomplete binding", async () => {
    const noUser = await resolveThreadPrincipal({
      database: db,
      binding: { userId: null, chatId: CHAT_ID, actorId: USER_A, },
    },);

    expect(noUser.ok,).toBe(false,);
    expect(noUser.ok === false ? noUser.code : "",).toBe("unknown_user",);

    const noChat = await resolveThreadPrincipal({
      database: db,
      binding: { userId: USER_A, chatId: "", actorId: USER_A, },
    },);

    expect(noChat.ok,).toBe(false,);
    expect(noChat.ok === false ? noChat.code : "",).toBe("unknown_user",);
  });

  it("denies a thread dir that cannot be created", async () => {
    const id = `${USER_A}:${CHAT_ID}:${USER_A}` as HarnessThreadId;
    const dir = threadDirFor(resolveInstanceDir(process.env,), USER_A, id,);
    // A FILE where the thread dir must be: the dir cannot be created.
    await mkdir(dirname(dir,), { recursive: true, },);
    await writeFile(dir, "not a dir",);

    const resolution = await resolveThreadPrincipal({
      database: db,
      binding: { userId: USER_A, chatId: CHAT_ID, actorId: USER_A, },
    },);

    expect(resolution.ok,).toBe(false,);
    expect(resolution.ok === false ? resolution.code : "",).toBe("root_unresolved",);
  });

  it("denies a thread when the key store cannot be read", async () => {
    // The principal rows read fine; the key store is the failure.
    const database = {
      selectFrom: (table: string,) => {
        if (table === "user_api_keys") { throw new Error("key store offline",); }

        return db.selectFrom(table as never,);
      },
    } as unknown as Kysely<DB>;

    const resolution = await resolveThreadBinding({
      database,
      userId: USER_A,
      chatId: CHAT_ID,
      actorId: USER_A,
    },);

    expect(resolution.ok,).toBe(false,);
    expect(resolution.ok === false ? resolution.code : "",).toBe("keys_unreadable",);
  });

  it("denies an unknown user", async () => {
    const resolution = await resolveThreadBinding({
      database: db,
      userId: "user-nobody",
      chatId: CHAT_ID,
      actorId: "user-nobody",
    },);

    expect(resolution.ok,).toBe(false,);
    expect(resolution.ok === false ? resolution.code : "",).toBe("unknown_user",);
  });
});
