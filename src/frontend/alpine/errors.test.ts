// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared error-message helper: the server message wins, the server `error`
 * field is the fallback, and a body carrying neither falls back to the
 * translated key.
 *
 * RESOURCE CONTRACT (parallel-safe): the locale catalog is swapped for the
 * duration of each test and restored afterwards, so nothing leaks into sibling
 * files. No fetch, no files, no shared state.
 */
import { afterEach, beforeEach, expect, test, } from "bun:test";
import { errorFromResponse, } from "./errors";

const localeHost = globalThis as unknown as { __localeStrings?: unknown };

/** The catalog as it was right before the current test ran. */
let savedLocale: unknown;

beforeEach(() => {
  savedLocale = localeHost.__localeStrings;
  localeHost.__localeStrings = { admin: { dbBackup: { loadFailed: "Backup load failed", }, }, };
},);

afterEach(() => {
  localeHost.__localeStrings = savedLocale;
},);

test("returns the server message when the body carries one", async () => {
  const res = Response.json({ message: "backup dir missing", }, { status: 500, },);

  expect(await errorFromResponse(res, "admin.dbBackup.loadFailed",),).toBe("backup dir missing",);
});

test("falls back to the server error field when there is no message", async () => {
  const res = Response.json({ error: "snapshot corrupt", }, { status: 500, },);

  expect(await errorFromResponse(res, "admin.dbBackup.loadFailed",),).toBe("snapshot corrupt",);
});

test("falls back to the translated key when the body carries neither field", async () => {
  const res = Response.json({ code: "SERVER_ERROR", }, { status: 500, },);

  expect(await errorFromResponse(res, "admin.dbBackup.loadFailed",),).toBe("Backup load failed",);
});

test("falls back to the translated key when the body is not JSON", async () => {
  const res = new Response("not json at all", { status: 500, },);

  expect(await errorFromResponse(res, "admin.dbBackup.loadFailed",),).toBe("Backup load failed",);
});
