// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import fs from "node:fs";
import { join, } from "node:path";
import { buildStatusLine, probeConfigFiles, } from "./status-segments";

const SCRATCH_PARENT = join(process.cwd(), ".tmp",);
let dir = "";

beforeEach(() => {
  fs.mkdirSync(SCRATCH_PARENT, { recursive: true, },);
  dir = fs.mkdtempSync(join(SCRATCH_PARENT, "status-segments-",),);
},);

afterEach(() => {
  if (dir !== "") { fs.rmSync(dir, { recursive: true, force: true, },); }
},);

describe("buildStatusLine", () => {
  test("includes only present segments and packs to the requested width", () => {
    const full = buildStatusLine("ready", "ok", "H:q1", "gen 1", "http://localhost:3000", 200,);
    expect(full,).toContain("Loop Lore  |  ready",);
    expect(full,).toContain("|  ok",);
    expect(full,).toContain("|  H:q1",);
    expect(full,).toContain("|  gen 1",);
    expect(full,).toContain("http://localhost:3000",);

    const minimal = buildStatusLine("idle", "", "", "", "http://localhost:3000", 200,);
    expect(minimal,).toContain("Loop Lore  |  idle",);
    expect(minimal,).not.toContain("|  ok",);

    const narrow = buildStatusLine("ready", "ok", "H:q1", "gen 1", "http://localhost:3000", 20,);
    expect(Array.from(narrow,).length,).toBeLessThanOrEqual(20,);
  });
});

describe("probeConfigFiles", () => {
  test("reports candidate config paths and existence flags", () => {
    const empty = probeConfigFiles(dir,);
    const labels = empty.map((row,) => row.label);
    expect(labels,).toContain("project config",);
    expect(labels,).toContain("project local config",);
    expect(labels,).toContain("env config",);
    expect(empty.find((row,) => row.label === "project config")?.exists,).toBe(false,);

    fs.writeFileSync(join(dir, "config.yaml",), "server: {}\n",);
    fs.writeFileSync(join(dir, "config.local.yaml",), "server: {}\n",);
    fs.mkdirSync(join(dir, "configs",), { recursive: true, },);
    fs.writeFileSync(join(dir, "configs", "config.server.yaml",), "server: {}\n",);

    const populated = probeConfigFiles(dir,);
    expect(populated.find((row,) => row.label === "project config")?.exists,).toBe(true,);
    expect(populated.find((row,) => row.label === "project local config")?.exists,).toBe(true,);
    expect(populated.find((row,) => row.label === "domain config (server)")?.exists,).toBe(true,);
  });
});
