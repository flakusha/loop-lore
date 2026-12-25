// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Build-identity routes: the public well-known fingerprint and the
 * admin-gated full breakdown. Exercises the real hashing pipeline against
 * the repository checkout.
 */
import { describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import { buildIdRoutes, } from "./build-id";

function makeApp(userRole: string, hasCapability = userRole === "admin",) {
  const app = new Elysia({ name: `test-build-id-${userRole}`, },);
  app.derive(() => ({
    userId: hasCapability ? "admin-user" : "plain-user",
    userRole,
    permissions: hasCapability ? ["admin.system",] : [],
  }));

  return app.use(buildIdRoutes({ projectRoot: process.cwd(), },),);
}

describe("build-id routes", () => {
  test("public well-known endpoint returns the fingerprint fields", async () => {
    const res = await makeApp("user",).handle(
      new Request("http://localhost/.well-known/loop-lore/build-id",),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as {
      buildHash: string;
      buildHashShort: string;
      gitHead: string;
      builtAt: string;
    };

    expect(body.buildHash,).toMatch(/^[0-9a-f]{64}$/,);
    expect(body.buildHashShort,).toMatch(/^[0-9a-f]+$/,);
    expect(typeof body.gitHead,).toBe("string",);
    expect(typeof body.builtAt,).toBe("string",);
  });

  test("admin endpoint refuses an anonymous caller (401)", async () => {
    const app = new Elysia({ name: "test-build-id-anon", },);
    const res = await app.use(buildIdRoutes({ projectRoot: process.cwd(), },),).handle(
      new Request("http://localhost/api/admin/build-id",),
    );

    expect(res.status,).toBe(401,);
  });

  test("admin endpoint refuses a caller without the admin.system capability (403)", async () => {
    const res = await makeApp("user",).handle(
      new Request("http://localhost/api/admin/build-id",),
    );

    expect(res.status,).toBe(403,);
  });

  test("admin endpoint returns the full breakdown including hashes and manifest", async () => {
    const res = await makeApp("admin",).handle(
      new Request("http://localhost/api/admin/build-id",),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as {
      buildHash: string;
      sourceTreeHash: string;
      lockfileHash: string;
      manifestHash: string;
      manifest: unknown;
    };

    expect(body.buildHash,).toMatch(/^[0-9a-f]{64}$/,);
    expect(body.sourceTreeHash,).toMatch(/^[0-9a-f]{64}$/,);
    expect(body.lockfileHash,).toMatch(/^[0-9a-f]{64}$/,);
    expect(body.manifestHash,).toMatch(/^[0-9a-f]{64}$/,);
    expect(body.manifest,).toBeDefined();
  });
});
