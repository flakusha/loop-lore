// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the JSON success helpers (positional paginated + non-object created).
 */
import { describe, expect, test, } from "bun:test";
import { API_META, jsonCreated, jsonNoContent, jsonPaginated, jsonResponse, jsonValidationError, } from "./responses";

describe("jsonPaginated positional form", () => {
  test("builds pagination from positional args", async () => {
    const res = jsonPaginated([{ id: "a", },], 1, 1, 20,);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { data: unknown[]; pagination: { total: number; totalPages: number } };
    expect(body.data,).toHaveLength(1,);
    expect(body.pagination.total,).toBe(1,);
    expect(body.pagination.totalPages,).toBe(1,);
  });
});

describe("jsonCreated non-object payload", () => {
  test("wraps a string payload under data", async () => {
    const res = jsonCreated("hello",);
    expect(res.status,).toBe(201,);
    const body = await res.json() as { data: unknown };
    expect(body.data,).toBe("hello",);
  });
});

describe("jsonNoContent", () => {
  test("returns 204 with null body", () => {
    const res = jsonNoContent();
    expect(res.status,).toBe(204,);
    expect(res.body,).toBeNull();
  });
});

describe("jsonResponse", () => {
  test("defaults to 200 and merges meta into object bodies", async () => {
    const res = jsonResponse({ ok: true, },);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { ok: boolean; meta: unknown };
    expect(body.ok,).toBe(true,);
    expect(body.meta,).toEqual(API_META,);
  });

  test("uses custom status", async () => {
    const res = jsonResponse({ ok: true, }, 202,);
    expect(res.status,).toBe(202,);
    const body = await res.json() as { ok: boolean; meta: unknown };
    expect(body.ok,).toBe(true,);
  });

  test("passes arrays through without merging meta", async () => {
    const data = [1, 2, 3,];
    const res = jsonResponse(data,);
    expect(res.status,).toBe(200,);
    const body = await res.json() as unknown;
    expect(body,).toEqual([1, 2, 3,],);
  });

  test("passes primitives through without merging meta", async () => {
    const res = jsonResponse("ok",);
    expect(res.status,).toBe(200,);
    const body = await res.json() as unknown;
    expect(body,).toBe("ok",);
  });
});

describe("jsonValidationError", () => {
  test("returns 422 with validation envelope", async () => {
    const details = [{ field: "name", message: "Required", },];
    const res = jsonValidationError(details,);
    expect(res.status,).toBe(422,);
    const body = await res.json() as { error: string; code: string; details: unknown[]; meta: unknown };
    expect(body,).toEqual({
      error: "Validation failed",
      code: "VALIDATION_ERROR",
      details,
      meta: API_META,
    },);
  });

  test("uses custom message", async () => {
    const res = jsonValidationError([], "Bad input",);
    const body = await res.json() as { error: string; code: string; details: unknown[] };
    expect(body.error,).toBe("Bad input",);
    expect(body.code,).toBe("VALIDATION_ERROR",);
    expect(body.details,).toEqual([],);
  });
});
