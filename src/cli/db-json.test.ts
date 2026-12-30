// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { parseSync, } from "@optique/core";
import { describe, expect, test, } from "bun:test";
import { dbJsonParser, } from "./db-json";

describe("db-json CLI parser", () => {
  test("accepts dump/restore actions and rejects unknown commands", () => {
    const dump = parseSync(dbJsonParser, ["dump", "--gzip",],);
    expect(dump.success,).toBe(true,);
    if (dump.success) { expect(dump.value,).toEqual({ action: "dump", name: undefined, gzip: true, },); }

    const restore = parseSync(dbJsonParser, ["restore", "snap",],);
    expect(restore.success,).toBe(true,);
    if (restore.success) { expect(restore.value,).toEqual({ action: "restore", name: "snap", },); }

    expect(parseSync(dbJsonParser, ["unknown",],).success,).toBe(false,);
  });
});
