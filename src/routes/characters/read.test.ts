// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Unit tests for the shared actor visibility loader (`loadVisibleActor`)
 * behind GET /api/actors/:actorId and the card surface: missing and
 * not-visible actors must both answer the same 404 (no existence
 * oracle), while solo/admin bypasses the gate.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertUsers, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import type { AuthFields, } from "../http-utils/handler-context";
import { loadVisibleActor, } from "./read";
import type { HandlerOpts, } from "./types";

function auth(userId: string | null, userRole: string | null,): AuthFields {
  return {
    userId,
    userRole,
    sessionId: null,
    principalKind: "user" as AuthFields["principalKind"],
  };
}

describe("loadVisibleActor", () => {
  let db: Kysely<DB>;
  let sqlite: TestDb["sqlite"];
  let ownerId: string;
  let strangerId: string;
  let publicActorId: string;
  let privateActorId: string;

  beforeAll(async () => {
    ({ db, sqlite, } = await createTestDb());
    ownerId = uid();
    strangerId = uid();
    await insertUsers(db, "owner", "Owner", { id: ownerId, } as never,);
    await insertUsers(db, "stranger", "Stranger", { id: strangerId, } as never,);

    publicActorId = await insertActors(db, "Public Char", {
      actor_type: "npc",
      agent_type: "none",
      owner_id: ownerId,
      user_id: ownerId,
      visibility: "public",
    } as never,);

    privateActorId = await insertActors(db, "Private Char", {
      actor_type: "npc",
      agent_type: "none",
      owner_id: ownerId,
      user_id: ownerId,
      visibility: "private",
    } as never,);
  },);

  afterAll(async () => {
    await sqlite.close();
  },);

  test("visible actor resolves with the row and the non-bypass flag", async () => {
    const result = await loadVisibleActor(
      db as unknown as HandlerOpts["database"],
      publicActorId,
      auth(strangerId, "member",),
    );

    expect(result.ok,).toBe(true,);
    if (result.ok) {
      expect(result.actor.id,).toBe(publicActorId,);
      expect(result.isAdminOrSolo,).toBe(false,);
    }
  });

  test("the owner sees their own non-public actor", async () => {
    const result = await loadVisibleActor(
      db as unknown as HandlerOpts["database"],
      privateActorId,
      auth(ownerId, "member",),
    );

    expect(result.ok,).toBe(true,);
  });

  test("a foreign non-public actor answers the same 404 as a missing actor", async () => {
    const hidden = await loadVisibleActor(
      db as unknown as HandlerOpts["database"],
      privateActorId,
      auth(strangerId, "member",),
    );

    const missing = await loadVisibleActor(
      db as unknown as HandlerOpts["database"],
      uid(),
      auth(strangerId, "member",),
    );

    for (const result of [hidden, missing,]) {
      expect(result.ok,).toBe(false,);
      if (!result.ok) {
        expect(result.response.status,).toBe(404,);
      }
    }

    if (hidden.ok) { throw new Error("expected hidden actor to be rejected",); }
    const body = await hidden.response.json() as { error: string };
    expect(body.error,).toBe("Actor not found",);
  });

  test("admin-equivalent solo role bypasses the visibility gate", async () => {
    const result = await loadVisibleActor(
      db as unknown as HandlerOpts["database"],
      privateActorId,
      auth(strangerId, "solo",),
    );

    expect(result.ok,).toBe(true,);
    if (result.ok) {
      expect(result.isAdminOrSolo,).toBe(true,);
      expect(result.actor.id,).toBe(privateActorId,);
    }
  });

  test("an anonymous caller is scoped by user id for non-public actors", async () => {
    const result = await loadVisibleActor(
      db as unknown as HandlerOpts["database"],
      privateActorId,
      auth(null, "member",),
    );

    expect(result.ok,).toBe(false,);
    if (!result.ok) { expect(result.response.status,).toBe(404,); }
  });
});
