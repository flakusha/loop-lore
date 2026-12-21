// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Schema-level regression tests for `src/routes/nsfw-moderation/shared.ts`.
 *
 * Bug: BUG-resolveflagbody-schema-allows-upheld-but-service-type-expect
 *
 * The `resolveFlagBody` schema must accept the three resolved statuses the
 * `NsfwModerationService.resolveFlag` type allows. The canonical contract
 * is in `src/nsfw/moderation-service/types.ts` and uses:
 *   `"resolved" | "dismissed" | "confirmed"`.
 *
 * The schema previously accepted `"upheld"` instead of `"confirmed"`,
 * creating a mismatch between the API boundary and the service contract.
 * These tests pin the schema enum so future drift is caught at unit
 * level (no need to boot the full HTTP layer).
 */
import { Value, } from "@sinclair/typebox/value";
import { beforeAll, describe, expect, test, } from "bun:test";
import { createLogger, } from "../../logger";
import { moderationClientError, moderationServerError, resolveFlagBody, } from "./shared";

describe("resolveFlagBody schema", () => {
  test("accepts status='confirmed' (canonical disposition)", () => {
    expect(Value.Check(resolveFlagBody, { resolution: "spam confirmed", status: "confirmed", },),)
      .toBe(true,);
  });

  test("accepts status='resolved'", () => {
    expect(Value.Check(resolveFlagBody, { resolution: "kept", status: "resolved", },),)
      .toBe(true,);
  });

  test("accepts status='dismissed'", () => {
    expect(Value.Check(resolveFlagBody, { resolution: "false positive", status: "dismissed", },),)
      .toBe(true,);
  });

  test("rejects status='upheld' (legacy value not in service contract)", () => {
    expect(Value.Check(resolveFlagBody, { resolution: "kept", status: "upheld", },),)
      .toBe(false,);
  });

  test("rejects an unknown status", () => {
    expect(Value.Check(resolveFlagBody, { resolution: "kept", status: "approved", },),)
      .toBe(false,);
  });

  test("rejects a missing resolution", () => {
    expect(Value.Check(resolveFlagBody, { status: "confirmed", },),).toBe(false,);
  });

  test("rejects a missing status", () => {
    expect(Value.Check(resolveFlagBody, { resolution: "kept", },),).toBe(false,);
  });

  test("rejects a non-string status", () => {
    expect(Value.Check(resolveFlagBody, { resolution: "kept", status: 42, },),).toBe(false,);
  });
});

/**
 * Error-mapping helpers used by the moderation route catch blocks.
 *
 * Contract: a curated domain denial (plain Error, no `code`, no driver
 * markers) keeps its message at 400 via `moderationClientError`; anything
 * infra-shaped (non-Error values, Error with a string `code`, SQL/fs text
 * in the message) is answered with the generic 500 so driver text never
 * reaches the wire. `moderationServerError` always answers the generic 500
 * for reads.
 */
describe("moderationClientError / moderationServerError", () => {
  beforeAll(() => {
    createLogger({ level: "error", },);
  },);

  /**
   * @param res
   */
  async function bodyOf(res: Response,): Promise<{ error: string; code: string }> {
    return res.json() as Promise<{ error: string; code: string }>;
  }

  test("moderationClientError keeps a curated Error message at 400", async () => {
    const res = moderationClientError("resolveFlag", new Error("flag already resolved",),);
    expect(res.status,).toBe(400,);
    const body = await bodyOf(res,);
    expect(body.error,).toBe("flag already resolved",);
    expect(body.code,).toBe("BAD_REQUEST",);
  });

  test("moderationClientError maps a non-Error thrown value to the generic 500", async () => {
    const res = moderationClientError("resolveFlag", "sqlite disaster",);
    expect(res.status,).toBe(500,);
    const body = await bodyOf(res,);
    expect(body.error,).toBe("Internal server error",);
    expect(body.code,).toBe("SERVER_ERROR",);
    expect(body.error,).not.toContain("sqlite disaster",);
  });

  test("moderationClientError maps an Error carrying a string code to the generic 500", async () => {
    const infra = new Error("constraint failed somewhere",);
    (infra as Error & { code: string }).code = "SQLITE_CONSTRAINT";
    const res = moderationClientError("setRatingOverride", infra,);
    expect(res.status,).toBe(500,);
    const body = await bodyOf(res,);
    expect(body.error,).toBe("Internal server error",);
    expect(body.error,).not.toContain("constraint failed",);
  });

  test("moderationClientError maps SQL-marker text without a code to the generic 500", async () => {
    const res = moderationClientError("resolveFlag", new Error("no such table: nsfw_flags",),);
    expect(res.status,).toBe(500,);
    const body = await bodyOf(res,);
    expect(body.error,).toBe("Internal server error",);
    expect(body.error,).not.toContain("nsfw_flags",);
  });

  test("moderationServerError answers the generic 500 even for a curated Error", async () => {
    const res = moderationServerError("listFlags", new Error("curated read denial",),);
    expect(res.status,).toBe(500,);
    const body = await bodyOf(res,);
    expect(body.error,).toBe("Internal server error",);
    expect(body.error,).not.toContain("curated read denial",);
  });

  test("moderationServerError hides a non-Error value entirely", async () => {
    const res = moderationServerError("listFlags", 42,);
    expect(res.status,).toBe(500,);
    const body = await bodyOf(res,);
    expect(body.error,).toBe("Internal server error",);
  });
});
