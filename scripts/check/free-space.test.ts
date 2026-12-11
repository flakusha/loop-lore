// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { tmpdir, } from "node:os";

import {
  buildFreeSpaceMessage,
  cargoTargetDirNames,
  defaultFloorBytes,
  floorBytesFromEnv,
  freeSpaceWarning,
  GIB,
} from "./free-space.mjs";

const FLOOR_ENV = "CHECK_FREE_SPACE_FLOOR_BYTES";
let savedFloorEnv: string | undefined;

beforeEach(() => {
  savedFloorEnv = process.env[FLOOR_ENV];
  delete process.env[FLOOR_ENV];
},);

afterEach(() => {
  if (savedFloorEnv === undefined) {
    delete process.env[FLOOR_ENV];
  } else {
    process.env[FLOOR_ENV] = savedFloorEnv;
  }
},);

describe("defaultFloorBytes", () => {
  test("picks the larger of 10 GiB and 10% of the filesystem", () => {
    expect(defaultFloorBytes(10 * GIB,),).toBe(10 * GIB,);
    expect(defaultFloorBytes(5 * GIB,),).toBe(10 * GIB,);
    expect(defaultFloorBytes(200 * GIB,),).toBe(20 * GIB,);
  });
});

describe("floorBytesFromEnv", () => {
  test("positive integer wins", () => {
    process.env[FLOOR_ENV] = "42";
    expect(floorBytesFromEnv(),).toBe(42,);
  });

  test("invalid values are ignored", () => {
    for (const invalid of ["abc", "-5", "0", "1.5", "  ", "",]) {
      process.env[FLOOR_ENV] = invalid;
      expect(floorBytesFromEnv(),).toBeUndefined();
    }
    delete process.env[FLOOR_ENV];
    expect(floorBytesFromEnv(),).toBeUndefined();
  });
});

describe("buildFreeSpaceMessage", () => {
  const facts = {
    path: "/tmp/cargo-abc123",
    fsType: 0x2fc12fc1,
    totalBytes: 85 * GIB,
    freeBytes: 3 * GIB,
    floorBytes: 8.5 * GIB,
    cargoDirs: ["cargo-aaa", "cargo-abc123", "cargo-bbb",],
    cargoRoot: "/tmp",
    excludePath: "/tmp/cargo-abc123",
  };

  test("below floor -> message leads with advisory summary, free, floor, hint", () => {
    const message = buildFreeSpaceMessage(facts,);
    expect(message,).toContain(
      `Low free space (advisory): 3.0 GiB free of 85.0 GiB on /tmp/cargo-abc123, floor 8.5 GiB`,
    );
    expect(message,).toContain("statfs type 0x2fc12fc1",);
    expect(message,).toContain(`Cargo target directories live under the tmp dir (/tmp)`,);
    expect(message,).not.toMatch(/RAM|zram|memory/i,);
  });

  test("listing excludes the in-use dir and never prints a blanket rm command", () => {
    const message = buildFreeSpaceMessage(facts,);
    expect(message,).toContain(
      "Existing cargo target dirs under /tmp (2): cargo-aaa, cargo-bbb",
    );
    expect(message,).toContain("In use: /tmp/cargo-abc123",);
    // Exactly twice: the summary line and the "In use:" line — never in the listing.
    expect(message.split("cargo-abc123",).length - 1,).toBe(2,);
    // No ready-to-run multi-target rm; only the per-directory "<name>" form.
    expect(message,).toContain("one at a time: rm -rf /tmp/<name>",);
    expect(message,).not.toContain("rm -rf /tmp/cargo-aaa",);
    expect(message,).not.toContain("rm -rf /tmp/cargo-aaa /tmp/cargo-bbb",);
  });

  test("excludePath compares joined paths, so same-named dirs under other roots survive", () => {
    const message = buildFreeSpaceMessage({
      ...facts,
      cargoRoot: "/mnt/big",
      cargoDirs: ["cargo-abc123", "cargo-other",],
    },);
    expect(message,).toContain("(2): cargo-abc123, cargo-other",);
  });

  test("no existing dirs -> cleanup hint degrades to (none)", () => {
    const message = buildFreeSpaceMessage({ ...facts, cargoDirs: [], },);
    expect(message,).toContain("(0): (none)",);
    expect(message,).toContain("one at a time",);
  });
});

describe("cargoTargetDirNames", () => {
  test("lists only cargo-* names", () => {
    const names = cargoTargetDirNames("/tmp",);
    for (const name of names) {
      expect(name.startsWith("cargo-",),).toBe(true,);
    }
  });
});

describe("freeSpaceWarning (real statfs against tmpdir)", () => {
  test("never throws and returns undefined or a leveled note", () => {
    const note = freeSpaceWarning(tmpdir(),);
    if (note !== undefined) {
      expect(["warn", "info",],).toContain(note.level,);
      expect(typeof note.message,).toBe("string",);
    }
  });

  test("floor of 1 byte is never tripped", () => {
    expect(freeSpaceWarning(tmpdir(), { floorBytes: 1, },),).toBeUndefined();
  });

  test("floor of Number.MAX_SAFE_INTEGER is tripped with a warn message", () => {
    const note = freeSpaceWarning(tmpdir(), { floorBytes: Number.MAX_SAFE_INTEGER, },);
    expect(note,).toBeDefined();
    expect(note?.level,).toBe("warn",);
    expect(note?.message,).toContain(tmpdir(),);
  });

  test("floor env override applies; invalid env is ignored", () => {
    process.env[FLOOR_ENV] = `${Number.MAX_SAFE_INTEGER}`;
    const note = freeSpaceWarning(tmpdir(),);
    expect(note?.level,).toBe("warn",);

    process.env[FLOOR_ENV] = "not-a-number";
    expect(freeSpaceWarning(tmpdir(),),).toBeUndefined();
  });
});
