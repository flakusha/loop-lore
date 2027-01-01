// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, spyOn, test, } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { backupStateBeforeSlugChange, LAST_SLUG_MARKER, } from "./load/state-backup-trigger";
import { BACKUP_STALE_CLAIM_MS, restore, snapshot, } from "./state-backup";

const roots: string[] = [];

function tempRoot(): string {
  fs.mkdirSync(".tmp", { recursive: true, },);
  const root = fs.mkdtempSync(path.join(".tmp", "state-backup-",),);
  roots.push(root,);
  return root;
}

function writeFixture(instanceDir: string,): void {
  fs.mkdirSync(path.join(instanceDir, "uploads",), { recursive: true, },);
  fs.mkdirSync(path.join(instanceDir, "certs",), { recursive: true, },);
  fs.writeFileSync(path.join(instanceDir, "loop-lore.db",), "db",);
  fs.writeFileSync(path.join(instanceDir, "loop-lore.db-wal",), "wal",);
  fs.writeFileSync(path.join(instanceDir, "loop-lore.db-shm",), "shm",);
  fs.writeFileSync(path.join(instanceDir, "uploads", "pic.png",), "png",);
  fs.writeFileSync(path.join(instanceDir, "certs", "key.pem",), "key",);
  fs.writeFileSync(path.join(instanceDir, "certs", "cert.pem",), "cert",);
  fs.writeFileSync(path.join(instanceDir, "config.local.yaml",), "server: {}\n",);
  fs.writeFileSync(path.join(instanceDir, "env",), "HONKBOX_API_KEY=x\n",);
  fs.writeFileSync(path.join(instanceDir, "loop-lore.db.lock",), "lock",);
  fs.writeFileSync(path.join(instanceDir, "env.claim",), "claim",);
}

function backupNames(stateRoot: string,): string[] {
  const dir = path.join(stateRoot, "backups",);
  if (!fs.existsSync(dir,)) { return []; }
  return fs.readdirSync(dir,).filter((name,) => !name.startsWith(".",)).sort();
}

afterEach(() => {
  for (const root of roots.splice(0,)) {
    fs.rmSync(root, { recursive: true, force: true, },);
  }
},);

describe("snapshot", () => {
  test("copies state files and excludes lock/claim files", () => {
    const root = tempRoot();
    const instanceDir = path.join(root, "alpha",);
    writeFixture(instanceDir,);

    const dest = snapshot(instanceDir, root, "alpha",);

    expect(dest,).not.toBeNull();
    expect(path.dirname(dest!,),).toBe(path.join(root, "backups",),);
    expect(path.basename(dest!,).startsWith("alpha-",),).toBe(true,);
    expect(fs.readFileSync(path.join(dest!, "loop-lore.db",), "utf8",),).toBe("db",);
    expect(fs.readFileSync(path.join(dest!, "loop-lore.db-wal",), "utf8",),).toBe("wal",);
    expect(fs.readFileSync(path.join(dest!, "loop-lore.db-shm",), "utf8",),).toBe("shm",);
    expect(fs.readFileSync(path.join(dest!, "uploads", "pic.png",), "utf8",),).toBe("png",);
    expect(fs.readFileSync(path.join(dest!, "certs", "key.pem",), "utf8",),).toBe("key",);
    expect(fs.readFileSync(path.join(dest!, "certs", "cert.pem",), "utf8",),).toBe("cert",);
    expect(fs.readFileSync(path.join(dest!, "config.local.yaml",), "utf8",),).toBe("server: {}\n",);
    expect(fs.readFileSync(path.join(dest!, "env",), "utf8",),).toBe("HONKBOX_API_KEY=x\n",);
    expect(fs.existsSync(path.join(dest!, "loop-lore.db.lock",),),).toBe(false,);
    expect(fs.existsSync(path.join(dest!, "env.claim",),),).toBe(false,);
    expect(backupNames(root,).some((name,) => name.endsWith(".tmp",)),).toBe(false,);
  });

  test("keeps uploads/ but excludes harness/ shards without invalidating the change signature", () => {
    const root = tempRoot();
    const instanceDir = path.join(root, "alpha",);
    writeFixture(instanceDir,);
    fs.mkdirSync(path.join(instanceDir, "harness", "spill",), { recursive: true, },);
    fs.writeFileSync(path.join(instanceDir, "harness", "executions.jsonl.gz",), "shard",);
    fs.writeFileSync(path.join(instanceDir, "harness", "spill", "blob.bin",), "blob",);

    const first = snapshot(instanceDir, root, "alpha",)!;
    expect(fs.readFileSync(path.join(first, "uploads", "pic.png",), "utf8",),).toBe("png",);
    expect(fs.existsSync(path.join(first, "harness",),),).toBe(false,);
    expect(fs.readFileSync(path.join(first, "loop-lore.db",), "utf8",),).toBe("db",);
    expect(fs.readFileSync(path.join(first, "certs", "key.pem",), "utf8",),).toBe("key",);

    // Excluded harness shards never trigger a new snapshot.
    fs.writeFileSync(path.join(instanceDir, "harness", "executions.jsonl.gz",), "shard2",);
    expect(snapshot(instanceDir, root, "alpha",),).toBe(first,);
    expect(backupNames(root,),).toEqual([path.basename(first,),],);

    // Uploads are part of the snapshot and trigger a new snapshot on change.
    fs.writeFileSync(path.join(instanceDir, "uploads", "pic2.png",), "png2",);
    const second = snapshot(instanceDir, root, "alpha",);
    expect(second,).not.toBe(first,);
    expect(fs.readFileSync(path.join(second!, "uploads", "pic2.png",), "utf8",),).toBe("png2",);
  });

  test("unchanged content is skipped and a change takes a new snapshot", async () => {
    const root = tempRoot();
    const instanceDir = path.join(root, "alpha",);
    writeFixture(instanceDir,);

    const first = snapshot(instanceDir, root, "alpha",);
    const second = snapshot(instanceDir, root, "alpha",);

    expect(first,).not.toBeNull();
    expect(second,).toBe(first,);
    expect(backupNames(root,).length,).toBe(1,);

    fs.writeFileSync(path.join(instanceDir, "loop-lore.db",), "changed",);
    await Bun.sleep(2,);
    const third = snapshot(instanceDir, root, "alpha",);

    expect(third,).not.toBeNull();
    expect(third,).not.toBe(first,);
    expect(backupNames(root,).length,).toBe(2,);
    expect(fs.readFileSync(path.join(third!, "loop-lore.db",), "utf8",),).toBe("changed",);
  });

  test("retention keeps the last three backups by default and rotates the oldest", async () => {
    const root = tempRoot();
    const instanceDir = path.join(root, "alpha",);
    fs.mkdirSync(instanceDir, { recursive: true, },);
    const betaDir = path.join(root, "beta",);
    fs.mkdirSync(betaDir, { recursive: true, },);
    fs.writeFileSync(path.join(betaDir, "loop-lore.db",), "beta-db",);
    const betaBackup = snapshot(betaDir, root, "beta",);

    const taken: string[] = [];
    for (let i = 0; i < 5; i++) {
      fs.writeFileSync(path.join(instanceDir, "loop-lore.db",), `v${i}`,);
      await Bun.sleep(2,);
      const dest = snapshot(instanceDir, root, "alpha",);
      expect(dest,).not.toBeNull();
      taken.push(dest!,);
    }

    const alphaNames = backupNames(root,).filter((name,) => name.startsWith("alpha-",));
    expect(alphaNames,).toEqual(taken.slice(-3,).map((p,) => path.basename(p,)),);
    expect(alphaNames.includes(path.basename(taken[0]!,),),).toBe(false,);
    expect(alphaNames.includes(path.basename(taken[1]!,),),).toBe(false,);
    expect(backupNames(root,).includes(path.basename(betaBackup!,),),).toBe(true,);
  });

  test("read-only caller performs no writes", () => {
    const root = tempRoot();
    const instanceDir = path.join(root, "alpha",);
    writeFixture(instanceDir,);

    expect(snapshot(instanceDir, root, "alpha", { skipFirstBootPromotion: true, },),).toBeNull();
    expect(backupNames(root,),).toEqual([],);
  });

  test("copy failure returns null without throwing", () => {
    const root = tempRoot();
    expect(snapshot(path.join(root, "missing",), root, "alpha",),).toBeNull();
    expect(backupNames(root,),).toEqual([],);
  });

  test("explicit keep override rotates down to the requested count", async () => {
    const root = tempRoot();
    const instanceDir = path.join(root, "alpha",);
    fs.mkdirSync(instanceDir, { recursive: true, },);
    const taken: string[] = [];
    for (let i = 0; i < 3; i++) {
      fs.writeFileSync(path.join(instanceDir, "loop-lore.db",), "x".repeat(i + 1,),);
      await Bun.sleep(2,);
      taken.push(snapshot(instanceDir, root, "alpha", { keep: 1, },)!,);
    }

    expect(backupNames(root,),).toEqual([path.basename(taken[2]!,),],);
  });

  test("keep zero never deletes the newest snapshot", () => {
    const root = tempRoot();
    const instanceDir = path.join(root, "alpha",);
    writeFixture(instanceDir,);
    const dest = snapshot(instanceDir, root, "alpha", { keep: 0, },);
    expect(dest,).not.toBeNull();
    expect(fs.existsSync(dest!,),).toBe(true,);
  });

  test("retention does not touch backups of a superstring slug", () => {
    const root = tempRoot();
    const instanceDir = path.join(root, "alpha",);
    writeFixture(instanceDir,);
    const backups = path.join(root, "backups",);
    fs.mkdirSync(backups, { recursive: true, },);
    const other = path.join(backups, "alpha-2-2020-01-01T00-00-00-000Z",);
    fs.mkdirSync(other,);
    snapshot(instanceDir, root, "alpha", { keep: 1, },);
    expect(fs.existsSync(other,),).toBe(true,);
  });

  test("concurrent snapshot loses the claim and creates exactly one backup", () => {
    const root = tempRoot();
    const instanceDir = path.join(root, "alpha",);
    writeFixture(instanceDir,);
    const warn = spyOn(process.stderr, "write",).mockImplementation(() => true);
    try {
      let loser: string | null | undefined;
      const winner = snapshot(instanceDir, root, "alpha", {
        onClaimed: () => {
          loser = snapshot(instanceDir, root, "alpha",);
        },
      },);

      expect(winner,).not.toBeNull();
      expect(loser,).toBeNull();
      expect(backupNames(root,),).toEqual([path.basename(winner!,),],);
      expect(warn,).toHaveBeenCalled();
      expect(String(warn.mock.calls[0]?.[0],),).toContain("claim",);
      expect(fs.existsSync(path.join(root, "backups", ".alpha.claim",),),).toBe(false,);
    } finally {
      warn.mockRestore();
    }
  });

  test("a stale backup claim is reclaimed and the snapshot proceeds", () => {
    const root = tempRoot();
    const instanceDir = path.join(root, "alpha",);
    writeFixture(instanceDir,);
    const backups = path.join(root, "backups",);
    fs.mkdirSync(backups, { recursive: true, },);
    const claim = path.join(backups, ".alpha.claim",);
    fs.writeFileSync(claim, "", { mode: 0o600, },);
    const stale = new Date(Date.now() - BACKUP_STALE_CLAIM_MS - 1_000,);
    fs.utimesSync(claim, stale, stale,);

    const dest = snapshot(instanceDir, root, "alpha",);

    expect(dest,).not.toBeNull();
    expect(backupNames(root,),).toEqual([path.basename(dest!,),],);
    expect(fs.existsSync(claim,),).toBe(false,);
  });

  test("a live claim aged past the stale threshold is not stolen", () => {
    const root = tempRoot();
    const instanceDir = path.join(root, "alpha",);
    writeFixture(instanceDir,);
    const backups = path.join(root, "backups",);
    fs.mkdirSync(backups, { recursive: true, },);
    const claim = path.join(backups, ".alpha.claim",);
    fs.writeFileSync(claim, `${process.pid}\n`, { mode: 0o600, },);
    const stale = new Date(Date.now() - BACKUP_STALE_CLAIM_MS - 60_000,);
    fs.utimesSync(claim, stale, stale,);
    const warn = spyOn(process.stderr, "write",).mockImplementation(() => true);
    try {
      const dest = snapshot(instanceDir, root, "alpha",);
      expect(dest,).toBeNull();
      expect(backupNames(root,),).toEqual([],);
      expect(fs.readFileSync(claim, "utf8",).trim(),).toBe(String(process.pid,),);
    } finally {
      warn.mockRestore();
    }
  });

  test("retention failure leaves the new snapshot intact and does not throw", () => {
    const root = tempRoot();
    const instanceDir = path.join(root, "alpha",);
    writeFixture(instanceDir,);
    const backups = path.join(root, "backups",);
    fs.mkdirSync(backups, { recursive: true, },);
    const old = path.join(backups, "alpha-2020-01-01T00-00-00-000Z",);
    fs.mkdirSync(old,);
    let removals = 0;
    let dest: string | null | undefined;
    expect(() => {
      dest = snapshot(instanceDir, root, "alpha", {
        keep: 1,
        removeBackup: () => {
          removals++;
          throw new Error("disk full",);
        },
      },);
    },).not.toThrow();

    expect(removals,).toBe(1,);
    expect(dest,).not.toBeNull();
    expect(fs.existsSync(dest!,),).toBe(true,);
    expect(fs.readFileSync(path.join(dest!, "loop-lore.db",), "utf8",),).toBe("db",);
    expect(fs.existsSync(old,),).toBe(true,);
  });
});

describe("restore", () => {
  test("refuses a non-empty target without force and restores with force or into an empty target", () => {
    const root = tempRoot();
    const instanceDir = path.join(root, "alpha",);
    writeFixture(instanceDir,);
    const backup = snapshot(instanceDir, root, "alpha",)!;

    const nonEmpty = path.join(root, "target",);
    fs.mkdirSync(nonEmpty, { recursive: true, },);
    fs.writeFileSync(path.join(nonEmpty, "keep.txt",), "mine",);
    expect(restore(backup, nonEmpty,),).toBe(false,);
    expect(fs.existsSync(path.join(nonEmpty, "loop-lore.db",),),).toBe(false,);
    expect(fs.readFileSync(path.join(nonEmpty, "keep.txt",), "utf8",),).toBe("mine",);

    expect(restore(backup, nonEmpty, { force: true, },),).toBe(true,);
    expect(fs.readFileSync(path.join(nonEmpty, "loop-lore.db",), "utf8",),).toBe("db",);

    const empty = path.join(root, "empty",);
    fs.mkdirSync(empty, { recursive: true, },);
    expect(restore(backup, empty,),).toBe(true,);
    expect(fs.readFileSync(path.join(empty, "env",), "utf8",),).toBe("HONKBOX_API_KEY=x\n",);

    const missing = path.join(root, "fresh",);
    expect(restore(backup, missing,),).toBe(true,);
    expect(fs.readFileSync(path.join(missing, "certs", "key.pem",), "utf8",),).toBe("key",);
  });
});

describe("backupStateBeforeSlugChange", () => {
  test("slug change snapshots the old instance dir and updates the marker", () => {
    const root = tempRoot();
    const oldDir = path.join(root, "alpha",);
    writeFixture(oldDir,);
    fs.writeFileSync(path.join(root, LAST_SLUG_MARKER,), "alpha\n",);

    const backup = backupStateBeforeSlugChange(
      { LOOP_LORE_STATE_DIR: root, LOOP_LORE_INSTANCE: "beta", },
    );

    expect(backup,).not.toBeNull();
    expect(path.dirname(backup!,),).toBe(path.join(root, "backups",),);
    expect(path.basename(backup!,).startsWith("alpha-",),).toBe(true,);
    for (
      const rel of [
        "loop-lore.db",
        "loop-lore.db-wal",
        "loop-lore.db-shm",
        "uploads/pic.png",
        "certs/key.pem",
        "config.local.yaml",
        "env",
      ]
    ) {
      expect(fs.existsSync(path.join(backup!, rel,),),).toBe(true,);
    }

    expect(fs.existsSync(path.join(backup!, "loop-lore.db.lock",),),).toBe(false,);
    expect(fs.existsSync(path.join(backup!, "env.claim",),),).toBe(false,);
    expect(fs.existsSync(path.join(root, "beta",),),).toBe(false,);
    expect(fs.readFileSync(path.join(root, LAST_SLUG_MARKER,), "utf8",).trim(),).toBe("beta",);
  });

  test("ephemeral port 0 is a no-op", () => {
    const root = tempRoot();
    const backup = backupStateBeforeSlugChange(
      { LOOP_LORE_STATE_DIR: root, },
      { host: "localhost", port: 0, },
    );

    expect(backup,).toBeNull();
    expect(fs.existsSync(path.join(root, LAST_SLUG_MARKER,),),).toBe(false,);
    expect(fs.existsSync(path.join(root, "backups",),),).toBe(false,);
  });

  test("read-only caller performs no writes", () => {
    const root = tempRoot();
    const backup = backupStateBeforeSlugChange(
      { LOOP_LORE_STATE_DIR: root, LOOP_LORE_INSTANCE: "alpha", },
      undefined,
      { skipFirstBootPromotion: true, },
    );

    expect(backup,).toBeNull();
    expect(fs.existsSync(path.join(root, LAST_SLUG_MARKER,),),).toBe(false,);
    expect(backupNames(root,),).toEqual([],);
  });

  test("failed backup logs a warning and boot continues", () => {
    const root = tempRoot();
    fs.writeFileSync(path.join(root, LAST_SLUG_MARKER,), "missing\n",);
    const warn = spyOn(process.stderr, "write",).mockImplementation(() => true);
    try {
      let backup: string | null = "unset" as unknown as string;
      expect(() => {
        backup = backupStateBeforeSlugChange(
          { LOOP_LORE_STATE_DIR: root, LOOP_LORE_INSTANCE: "beta", },
        );
      },).not.toThrow();

      expect(backup,).toBeNull();
      expect(warn,).toHaveBeenCalled();
      expect(String(warn.mock.calls[0]?.[0],),).toContain("failed",);
      expect(fs.readFileSync(path.join(root, LAST_SLUG_MARKER,), "utf8",).trim(),).toBe("beta",);
    } finally {
      warn.mockRestore();
    }
  });
});
