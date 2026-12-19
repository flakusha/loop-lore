// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// Dynamic import is required: node:os must be mocked before the modules under
// test are loaded, so their `homedir()` binding resolves to the mock.
import { expect, mock, test, } from "bun:test";
import * as realOs from "node:os";

let mockHome = "/home/alice";
mock.module("node:os", () => ({ ...realOs, homedir: () => mockHome, }),);

const { expandPath: expandHonkbox, } = await import("./start-honkbox");
const { expandPath: expandLlama, } = await import("./start-llama");
const { expandPath: expandSd, } = await import("./start-sd");

const IMPLS = [
  ["honkbox", expandHonkbox,],
  ["llama", expandLlama,],
  ["sd", expandSd,],
] as const;

for (const [name, fn,] of IMPLS) {
  test(`${name}: ~ expands to homedir`, () => {
    mockHome = "/home/alice";
    expect(fn("~",),).toBe("/home/alice",);
  });

  test(`${name}: ~/foo expands`, () => {
    mockHome = "/home/alice";
    expect(fn("~/foo/bar",),).toBe("/home/alice/foo/bar",);
  });

  test(`${name}: ~otheruser is NOT expanded`, () => {
    mockHome = "/home/alice";
    expect(fn("~otheruser/foo",),).toBe("~otheruser/foo",);
  });

  test(`${name}: other paths untouched`, () => {
    mockHome = "/home/alice";
    expect(fn("/abs/path",),).toBe("/abs/path",);
    expect(fn("relative",),).toBe("relative",);
  });
}

test("cross-platform homedir values (linux/macos/windows)", () => {
  const homes = ["/home/alice", "/Users/alice", "C:\\Users\\alice",];
  for (const home of homes) {
    mockHome = home;
    for (const [, fn,] of IMPLS) {
      expect(fn("~",),).toBe(home,);
      expect(fn("~/x",),).toBe(`${home}/x`,);
    }
  }
});
