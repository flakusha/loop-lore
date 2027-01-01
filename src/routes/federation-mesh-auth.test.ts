// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct tests for the mesh peer trust guard extracted for the size budget.
 */
import { describe, expect, test, } from "bun:test";
import { upsertPeer, } from "../federation/coordinator";
import { createTestDb, } from "../test-utils/create-test-db";
import { authorizeMeshPeer, } from "./federation-mesh-auth";

describe("authorizeMeshPeer", () => {
  test("returns the canonical origin for a trusted peer", async () => {
    const { db, } = await createTestDb();
    await upsertPeer(db, { origin: "https://trusted.example", state: "trusted", },);

    const result = await authorizeMeshPeer(db, "https://trusted.example/",);

    expect(result instanceof Response,).toBe(false,);
    expect((result as { origin: string }).origin,).toBe("https://trusted.example",);
  });

  test("rejects a peer that is not trusted with 403", async () => {
    const { db, } = await createTestDb();
    await upsertPeer(db, { origin: "https://pending.example", state: "pending", },);

    const result = await authorizeMeshPeer(db, "https://pending.example",);

    expect(result instanceof Response,).toBe(true,);
    const res = result as Response;
    expect(res.status,).toBe(403,);
    const body = (await res.json()) as { error: string };
    expect(body.error,).toBe("untrusted peer",);
  });

  test("rejects an unusable origin with 400", async () => {
    const { db, } = await createTestDb();

    const result = await authorizeMeshPeer(db, "not a url",);

    expect(result instanceof Response,).toBe(true,);
    const res = result as Response;
    expect(res.status,).toBe(400,);
    const body = (await res.json()) as { error: string };
    expect(body.error,).toBe("invalid envelope origin",);
  });
});
