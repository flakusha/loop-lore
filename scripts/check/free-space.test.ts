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
    cargoDirs: ["cargo-aaa", "cargo-bbb",],
    cargoRoot: "/tmp",
  };

  test("below floor -> message names path, free, floor and cleanup hint", () => {
    const message = buildFreeSpaceMessage(facts,);
    expect(message,).toContain("/tmp/cargo-abc123",);
    expect(message,).toContain("3.0 GiB",);
    expect(message,).toContain("8.5 GiB",);
    expect(message,).toContain("85.0 GiB",);
    expect(message,).toContain("cargo-aaa",);
    expect(message,).toContain("cargo-bbb",);
    expect(message,).toContain("2 existing cargo target dir(s)",);
    expect(message,).toContain("rm -rf /tmp/cargo-aaa /tmp/cargo-bbb",);
    expect(message,).toContain("RAM-backed",);
  });

  test("no existing dirs -> cleanup hint degrades to (none)", () => {
    const message = buildFreeSpaceMessage({ ...facts, cargoDirs: [], },);
    expect(message,).toContain("0 existing cargo target dir(s)",);
    expect(message,).toContain("(none)",);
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
