// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { expect, test, } from "bun:test";
import { BACKENDS, detect, preflight, } from "./index";

test("backend registry has unique ids and an install hint for every entry", () => {
  expect(BACKENDS.length,).toBeGreaterThan(0,);
  expect(new Set(BACKENDS.map((entry,) => entry.id),).size,).toBe(BACKENDS.length,);
  for (const entry of BACKENDS) {
    expect(entry.installHint.length,).toBeGreaterThan(0,);
    if (entry.binaries.length === 0) {
      expect(entry.provisionMode,).not.toBe("self",);
    }
  }
});

test("detect reports builtin, advised-missing and unknown ids", () => {
  expect(detect("sqlite",),).toBe("builtin",);
  expect(detect("comfyui",),).toBe("missing",);
  expect(detect("bogus" as never,),).toBe("unavailable",);
});

test("detect follows binary availability for self-provisioned backends", () => {
  for (const entry of BACKENDS.filter((backend,) => backend.provisionMode === "self")) {
    const onPath = entry.binaries.every((binary,) => Boolean(Bun.which(binary,),));
    expect(detect(entry.id,),).toBe(onPath ? "found" : "missing",);
  }
});

test("preflight reports every backend with a hint only when missing", () => {
  const report = preflight();
  expect(report.map((row,) => row.id),).toEqual(BACKENDS.map((entry,) => entry.id),);
  for (const row of report) {
    const entry = BACKENDS.find((candidate,) => candidate.id === row.id)!;
    expect(row.status,).toBe(detect(row.id,),);
    expect(row.hint,).toBe(row.status === "missing" ? entry.installHint : undefined,);
  }
});
