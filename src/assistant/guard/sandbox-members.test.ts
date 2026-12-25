// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import { FS_READ_MEMBERS, FS_TWO_PATH_MEMBERS, FS_WRITE_MEMBERS, } from "./sandbox-members";

describe("sandbox fs member lists", () => {
  it("keeps read and write members disjoint", () => {
    const write = new Set<string>(FS_WRITE_MEMBERS,);
    expect(FS_READ_MEMBERS.filter((member,) => write.has(member,)),).toEqual([],);
  });

  it("contains no duplicate members in either list", () => {
    expect(new Set(FS_READ_MEMBERS,).size,).toBe(FS_READ_MEMBERS.length,);
    expect(new Set(FS_WRITE_MEMBERS,).size,).toBe(FS_WRITE_MEMBERS.length,);
  });

  it("marks exactly the rename/copy members as two-path and all of them as writes", () => {
    const write = new Set<string>(FS_WRITE_MEMBERS,);
    for (const member of FS_TWO_PATH_MEMBERS) {
      expect(write.has(member,),).toBe(true,);
    }

    expect([...FS_TWO_PATH_MEMBERS,].sort(),).toEqual(["copyFile", "copyFileSync", "rename", "renameSync",],);
  });

  it("intercepts the expected read and write members", () => {
    const read = new Set<string>(FS_READ_MEMBERS,);
    const write = new Set<string>(FS_WRITE_MEMBERS,);
    for (
      const member of [
        "readFile",
        "readFileSync",
        "stat",
        "statSync",
        "readdir",
        "readdirSync",
        "realpath",
        "realpathSync",
      ]
    ) {
      expect(read.has(member,),).toBe(true,);
    }

    for (
      const member of [
        "writeFile",
        "writeFileSync",
        "mkdir",
        "mkdirSync",
        "unlink",
        "unlinkSync",
        "rename",
        "renameSync",
        "copyFile",
        "copyFileSync",
        "open",
        "openSync",
        "createWriteStream",
      ]
    ) {
      expect(write.has(member,),).toBe(true,);
    }
  });
});
