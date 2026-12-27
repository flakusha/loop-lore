// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../config/schema";
import { createConfigSchema, } from "../config/schema-class";
import type { DB, } from "../db/schema";
import { MAX_MESSAGE_ATTACHMENTS, } from "../validation/schemas/messages";
import { capabilitiesRoutes, } from "./capabilities";

const BASE = "http://localhost";

/** Build the derived-context app (userId/userRole) around the route. */
function makeApp(config: Config, userId: string | null,): Elysia {
  return new Elysia({ name: "test-capabilities", },)
    .derive(() => ({ userId, userRole: "user", }))
    .use(capabilitiesRoutes({ database: {} as Kysely<DB>, config, },),) as unknown as Elysia;
}

describe("capabilitiesRoutes", () => {
  const config = createConfigSchema().defaults as Config;

  test("returns 401 without userId (same gate as sibling chat routes)", async () => {
    const app = makeApp(config, null,);
    const res = await app.handle(new Request(`${BASE}/api/capabilities`,),);
    expect(res.status,).toBe(401,);
  });

  test("serves the default limits and a private cache header", async () => {
    const app = makeApp(config, "user-1",);
    const res = await app.handle(new Request(`${BASE}/api/capabilities`,),);
    expect(res.status,).toBe(200,);
    expect(res.headers.get("cache-control",),).toBe("private, max-age=300",);
    const body = (await res.json()) as { maxUploadBytes: number; maxAttachmentsPerMessage: number };
    expect(body.maxUploadBytes,).toBe(config.assets.maxFileSize,);
    expect(body.maxAttachmentsPerMessage,).toBe(MAX_MESSAGE_ATTACHMENTS,);
  });

  test("reflects an overridden assets.maxFileSize (hot-applied admin value)", async () => {
    const overridden = { ...config, assets: { ...config.assets, maxFileSize: 2048, }, } as Config;
    const app = makeApp(overridden, "user-1",);
    const res = await app.handle(new Request(`${BASE}/api/capabilities`,),);
    const body = (await res.json()) as { maxUploadBytes: number };
    expect(body.maxUploadBytes,).toBe(2048,);
  });

  test("never exposes config beyond the shared envelope and the two limit numbers", async () => {
    const app = makeApp(config, "user-1",);
    const res = await app.handle(new Request(`${BASE}/api/capabilities`,),);
    const body = (await res.json()) as Record<string, unknown>;
    // `meta` is the shared jsonResponse envelope (http-utils/responses.ts).
    expect(Object.keys(body,).sort(),).toEqual(["maxAttachmentsPerMessage", "maxUploadBytes", "meta",],);
  });
});
