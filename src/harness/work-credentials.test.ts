import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";

import { resolveWorkCredentials, } from "./work-credentials";

describe("resolveWorkCredentials", () => {
  let dir: string;
  let credsDir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "wc-",),);
    credsDir = join(dir, ".loop-lore", "creds",);
    mkdirSync(credsDir, { recursive: true, },);
  },);

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true, },);
  },);

  function writeCreds(userId: string, obj: unknown, mode = 0o600,): void {
    const p = join(credsDir, `${userId}.json`,);
    writeFileSync(p, JSON.stringify(obj,), { mode, },);
    chmodSync(p, mode,);
  }

  const validCreds = {
    authorName: "Alice",
    authorEmail: "alice@example.com",
    coAuthors: [{ name: "Bob", email: "bob@example.com", },],
  };

  test("returns null when no file and no config", async () => {
    const res = await resolveWorkCredentials({ userId: "u1", kind: "user", }, { cwd: dir, credsDir, },);
    expect(res,).toBeNull();
  });

  test("resolves per-user creds file", async () => {
    writeCreds("u1", validCreds,);
    const res = await resolveWorkCredentials({ userId: "u1", kind: "user", }, { cwd: dir, credsDir, },);
    expect(res,).not.toBeNull();
    expect(res!.authorName,).toBe("Alice",);
    expect(res!.coAuthors.length,).toBe(1,);
  });

  test("user-worktree inherits owner creds", async () => {
    writeCreds("u1", validCreds,);
    const res = await resolveWorkCredentials({ userId: "u1", kind: "user-worktree", }, { cwd: dir, credsDir, },);
    expect(res!.authorName,).toBe("Alice",);
  });

  test("regular user cannot read another user's creds", async () => {
    writeCreds("u2", validCreds,);
    const res = await resolveWorkCredentials({ userId: "u1", kind: "user", targetUserId: "u2", }, {
      cwd: dir,
      credsDir,
    },);

    expect(res,).toBeNull();
  });

  test("admin can read another user's creds", async () => {
    writeCreds("u2", validCreds,);
    const res = await resolveWorkCredentials({ userId: "admin", kind: "user", isAdmin: true, targetUserId: "u2", }, {
      cwd: dir,
      credsDir,
    },);

    expect(res!.authorName,).toBe("Alice",);
  });

  test("config-declared path used when per-user missing", async () => {
    const cfgFile = join(dir, "global.json",);
    writeFileSync(cfgFile, JSON.stringify(validCreds,), { mode: 0o600, },);
    chmodSync(cfgFile, 0o600,);
    const res = await resolveWorkCredentials({ userId: "u9", kind: "user", }, {
      cwd: dir,
      credsDir,
      config: { workCredentials: { path: cfgFile, }, },
    },);

    expect(res!.authorName,).toBe("Alice",);
  });

  test("per-user file takes precedence over config path", async () => {
    writeCreds("u1", { ...validCreds, authorName: "PerUser", },);
    const cfgFile = join(dir, "global.json",);
    writeFileSync(cfgFile, JSON.stringify({ ...validCreds, authorName: "Global", },), { mode: 0o600, },);
    chmodSync(cfgFile, 0o600,);
    const res = await resolveWorkCredentials({ userId: "u1", kind: "user", }, {
      cwd: dir,
      credsDir,
      config: { workCredentials: { path: cfgFile, }, },
    },);

    expect(res!.authorName,).toBe("PerUser",);
  });

  test("invalid email throws", async () => {
    writeCreds("u1", { authorName: "Alice", authorEmail: "not-an-email", coAuthors: [], },);
    let threw = false;
    try {
      await resolveWorkCredentials({ userId: "u1", kind: "user", }, { cwd: dir, credsDir, },);
    } catch {
      threw = true;
    }

    expect(threw,).toBe(true,);
  });

  test("missing authorName throws", async () => {
    writeCreds("u1", { authorEmail: "a@b.com", coAuthors: [], },);
    let threw = false;
    try {
      await resolveWorkCredentials({ userId: "u1", kind: "user", }, { cwd: dir, credsDir, },);
    } catch {
      threw = true;
    }

    expect(threw,).toBe(true,);
  });

  test("credential material in value throws", async () => {
    writeCreds("u1", {
      authorName: "Alice",
      authorEmail: "alice@example.com",
      passphraseRef: "sk-abcdefghijklmnopqrstuvwxyz",
      coAuthors: [],
    },);

    let threw = false;
    try {
      await resolveWorkCredentials({ userId: "u1", kind: "user", }, { cwd: dir, credsDir, },);
    } catch {
      threw = true;
    }

    expect(threw,).toBe(true,);
  });

  test("mode warning invoked for open file", async () => {
    writeCreds("u1", validCreds, 0o644,);
    const warnings: string[] = [];
    await resolveWorkCredentials({ userId: "u1", kind: "user", }, {
      cwd: dir,
      credsDir,
      warn: (m,) => warnings.push(m,),
    },);

    expect(warnings.length,).toBe(1,);
  });

  test("invalid principal kind returns null", async () => {
    const res = await resolveWorkCredentials({ userId: "u1", kind: "admin", }, { cwd: dir, credsDir, },);
    expect(res,).toBeNull();
  });
});
