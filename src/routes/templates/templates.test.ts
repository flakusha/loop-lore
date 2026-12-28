// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Route tests for the unified prompt-template API (FEAT-065):
 * CRUD, presets, apply, and import/export.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertChats, insertPromptTemplates, insertUsers, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { promptTemplateRoutes, } from "./index";

/**
 * @param db
 * @param userId
 * @param userRole
 */
function makeApp(db: Kysely<DB>, userId: string | null, userRole = "user",): Elysia {
  return new Elysia({ name: "test-prompt-templates", },)
    .derive({ as: "scoped", }, () => ({ userId, userRole, }),)
    .use(promptTemplateRoutes({ database: db, },),) as unknown as Elysia;
}

const IMAGE_BODY = {
  name: "Cinematic portrait",
  modality: "image",
  description: "Moody portrait skeleton",
  payload: {
    templateBody: "{{subject}}, cinematic lighting, 85mm",
    negativePrompt: "blurry",
  },
};

const LLM_BODY = {
  name: "Roleplay system",
  modality: "llm",
  payload: {
    sections: [{ identifier: "system", role: "system", content: "", enabled: true, priority: 0, },],
  },
};

const WORKFLOW_BODY = {
  name: "Anima txt2img",
  modality: "workflow",
  payload: {
    name: "Anima",
    category: "txt2img",
    parameters: [],
    requiredNodes: [],
    body: {
      "1": { class_type: "KSampler", inputs: { seed: 1, }, },
      "2": { class_type: "SaveImage", inputs: { images: ["1", 0,], }, },
    },
  },
};

describe("promptTemplateRoutes", () => {
  let db: Kysely<DB>;
  const userId = uid();
  const otherId = uid();
  const actorId = uid();
  const chatId = uid();

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
    await insertUsers(db, `user-${userId}`, "Template User", { id: userId, } as never,);
    await insertUsers(db, `user-${otherId}`, "Other User", { id: otherId, } as never,);
    // The LLM apply path renders through PromptAssembler, which needs a real
    // actor and chat — a preset row is not enough to reach the assembler.
    await insertActors(db, "Alice", { id: actorId, user_id: userId, system_prompt: "Actor prompt.", } as never,);
    await insertChats(db, "Template chat", userId, { id: chatId, } as never,);
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  test("401 for every endpoint without a session", async () => {
    const app = makeApp(db, null,);
    const list = await app.handle(new Request("http://localhost/api/templates",),);
    expect(list.status,).toBe(401,);
    const create = await app.handle(
      new Request("http://localhost/api/templates", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify(IMAGE_BODY,),
      },),
    );

    expect(create.status,).toBe(401,);
  });

  test("create → list → get → patch → delete round-trip", async () => {
    const app = makeApp(db, userId,);
    const created = await app.handle(
      new Request("http://localhost/api/templates", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify(IMAGE_BODY,),
      },),
    );

    expect(created.status,).toBe(200,);
    const row = ((await created.json()) as { template: { id: string } }).template;
    expect(row.id.length,).toBeGreaterThan(0,);

    const list = await app.handle(new Request("http://localhost/api/templates?modality=image",),);
    expect(list.status,).toBe(200,);
    const listBody = (await list.json()) as { templates: { id: string }[] };
    expect(listBody.templates.some((t,) => t.id === row.id),).toBe(true,);

    const got = await app.handle(new Request(`http://localhost/api/templates/${row.id}`,),);
    expect(got.status,).toBe(200,);
    const gotBody = (await got.json()) as { template: { payload: { templateBody: string } } };
    expect(gotBody.template.payload.templateBody,).toBe(IMAGE_BODY.payload.templateBody,);

    const patched = await app.handle(
      new Request(`http://localhost/api/templates/${row.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ name: "Renamed", },),
      },),
    );

    expect(patched.status,).toBe(200,);
    expect(((await patched.json()) as { template: { name: string } }).template.name,).toBe("Renamed",);

    const deleted = await app.handle(
      new Request(`http://localhost/api/templates/${row.id}`, { method: "DELETE", },),
    );

    expect(deleted.status,).toBe(204,);
    const gone = await app.handle(new Request(`http://localhost/api/templates/${row.id}`,),);
    expect(gone.status,).toBe(404,);
  });

  test("rejects unknown modality on create", async () => {
    const app = makeApp(db, userId,);
    const res = await app.handle(
      new Request("http://localhost/api/templates", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ name: "Bad", modality: "smell", payload: {}, },),
      },),
    );

    expect(res.status,).toBe(422,);
  });

  test("list includes LLM presets", async () => {
    const app = makeApp(db, userId,);
    const res = await app.handle(new Request("http://localhost/api/templates?modality=llm",),);
    expect(res.status,).toBe(200,);
    const body = (await res.json()) as { templates: { id: string; isPreset: boolean }[] };
    const preset = body.templates.find((t,) => t.id === "preset-roleplay");
    expect(preset?.isPreset,).toBe(true,);
  });

  test("preset detail is readable and read-only", async () => {
    const app = makeApp(db, userId,);
    const got = await app.handle(
      new Request("http://localhost/api/templates/preset-roleplay",),
    );

    expect(got.status,).toBe(200,);
    const body = (await got.json()) as { template: { isPreset: boolean; modality: string } };
    expect(body.template.isPreset,).toBe(true,);
    expect(body.template.modality,).toBe("llm",);

    const patch = await app.handle(
      new Request("http://localhost/api/templates/preset-roleplay", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ name: "Hijacked", },),
      },),
    );

    expect(patch.status,).toBe(404,);
  });

  test("apply renders image template variables", async () => {
    const app = makeApp(db, userId,);
    const created = await app.handle(
      new Request("http://localhost/api/templates", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify(IMAGE_BODY,),
      },),
    );

    const { id, } = ((await created.json()) as { template: { id: string } }).template;
    const applied = await app.handle(
      new Request(`http://localhost/api/templates/${id}/apply`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ context: { subject: "a lone lighthouse", }, },),
      },),
    );

    expect(applied.status,).toBe(200,);
    const body = (await applied.json()) as { prompt: string; negativePrompt: string };
    expect(body.prompt,).toBe("a lone lighthouse, cinematic lighting, 85mm",);
    expect(body.negativePrompt,).toBe("blurry",);
  });

  test("apply returns 404 for a missing template", async () => {
    const app = makeApp(db, userId,);
    const res = await app.handle(
      new Request("http://localhost/api/templates/tmpl-missing/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({},),
      },),
    );

    expect(res.status,).toBe(404,);
  });

  /**
   * Create a template through the API, then apply it in one step.
   * @param opts
   * @param opts.app - App carrying the session under test
   * @param opts.template - Template body to create
   * @param opts.apply - Apply request body
   */
  async function createThenApply(
    { app, template, apply, }: { app: Elysia; template: unknown; apply: unknown },
  ): Promise<Response> {
    const created = await app.handle(
      new Request("http://localhost/api/templates", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify(template,),
      },),
    );

    expect(created.status,).toBe(200,);
    const { id, } = ((await created.json()) as { template: { id: string } }).template;
    return await app.handle(
      new Request(`http://localhost/api/templates/${id}/apply`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify(apply,),
      },),
    );
  }

  test("apply rejects an LLM template without an actor and chat", async () => {
    const res = await createThenApply({ app: makeApp(db, userId,), template: LLM_BODY, apply: {}, },);
    expect(res.status,).toBe(400,);
    const body = (await res.json()) as { error: string };
    expect(body.error,).toContain("requires actorId and chatId",);
  });

  test("apply assembles an LLM template against the actor and chat", async () => {
    const res = await createThenApply({
      app: makeApp(db, userId,),
      template: LLM_BODY,
      apply: { actorId, chatId, },
    },);

    expect(res.status,).toBe(200,);
    const body = (await res.json()) as {
      messages: { role: string; content: string }[];
      systemPrompt: string;
      tokenCount: number;
      tokenBudget: number;
    };

    // The override template supplies an empty system section, so the actor's
    // own system prompt is what must survive into the assembled messages.
    const rendered = body.messages.map((m,) => m.content).join("\n",);
    expect(rendered,).toContain("Actor prompt.",);
    expect(body.tokenCount,).toBeGreaterThan(0,);
  });

  test("apply refuses a foreign actor with 403 without rendering", async () => {
    const foreignActor = uid();
    await insertActors(db, "Mallory", { id: foreignActor, user_id: otherId, system_prompt: "Secret.", } as never,);
    const res = await createThenApply({
      app: makeApp(db, userId,),
      template: LLM_BODY,
      apply: { actorId: foreignActor, chatId, },
    },);

    expect(res.status,).toBe(403,);
    const body = (await res.json()) as { error: string };
    expect(JSON.stringify(body,),).not.toContain("Secret.",);
  });

  test("apply refuses a chat the caller cannot access with 404", async () => {
    const foreignChat = uid();
    await insertChats(db, "Private chat", otherId, { id: foreignChat, visibility: "private", } as never,);
    const res = await createThenApply({
      app: makeApp(db, userId,),
      template: LLM_BODY,
      apply: { actorId, chatId: foreignChat, },
    },);

    expect(res.status,).toBe(404,);
  });

  test("apply rejects a workflow template instead of rendering the graph", async () => {
    const res = await createThenApply({ app: makeApp(db, userId,), template: WORKFLOW_BODY, apply: {}, },);
    expect(res.status,).toBe(400,);
    const body = (await res.json()) as { error: string };
    // The message must point at the surface that actually runs a graph;
    // silently stringifying the ComfyUI JSON is the bug this guards.
    expect(body.error,).toContain("not prompt bodies",);
  });

  test("apply rejects a row whose payload does not match its modality", async () => {
    // Written straight to the DB: the create endpoint shape-checks payloads,
    // so a mismatched row can only come from a legacy or direct write.
    const id = await insertPromptTemplates(db, userId, "Corrupt video", {
      modality: "video",
      payload: JSON.stringify({ body: 42, },),
    },);

    const res = await makeApp(db, userId,).handle(
      new Request(`http://localhost/api/templates/${id}/apply`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({},),
      },),
    );

    expect(res.status,).toBe(400,);
    expect(((await res.json()) as { error: string }).error,).toContain("malformed",);
  });

  test("ownership: another user cannot see, patch, or delete", async () => {
    const appA = makeApp(db, userId,);
    const created = await appA.handle(
      new Request("http://localhost/api/templates", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify(IMAGE_BODY,),
      },),
    );

    const { id, } = ((await created.json()) as { template: { id: string } }).template;

    const appB = makeApp(db, otherId,);
    const got = await appB.handle(new Request(`http://localhost/api/templates/${id}`,),);
    expect(got.status,).toBe(404,);
    const patched = await appB.handle(
      new Request(`http://localhost/api/templates/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ name: "Stolen", },),
      },),
    );

    expect(patched.status,).toBe(404,);
    const deleted = await appB.handle(
      new Request(`http://localhost/api/templates/${id}`, { method: "DELETE", },),
    );

    expect(deleted.status,).toBe(404,);
  });

  test("import/export round-trip preserves payloads and skips invalid", async () => {
    const appA = makeApp(db, userId,);
    const pack = {
      version: 1,
      exportedBy: userId,
      templates: [
        { ...IMAGE_BODY, name: "Pack A", },
        { name: "Bad", modality: "image", payload: {}, },
      ],
    };

    const imp = await appA.handle(
      new Request("http://localhost/api/templates/import", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify(pack,),
      },),
    );

    expect(imp.status,).toBe(200,);
    const impBody = (await imp.json()) as { imported: number; skipped: number };
    expect(impBody.imported,).toBe(1,);
    expect(impBody.skipped,).toBe(1,);

    const exp = await appA.handle(new Request("http://localhost/api/templates/export",),);
    expect(exp.status,).toBe(200,);
    const exported = (await exp.json()) as {
      version: number;
      exportedBy: string;
      templates: { name: string; payload: { templateBody: string } }[];
    };

    expect(exported.version,).toBe(1,);
    expect(exported.exportedBy,).toBe(userId,);
    const packed = exported.templates.find((t,) => t.name === "Pack A");
    expect(packed?.payload.templateBody,).toBe(IMAGE_BODY.payload.templateBody,);
  });

  /**
   * @param name - unique workflow name for the fixture
   * @param fence - optional license/review fields on the request
   * @returns POST request against the generic template surface
   */
  function workflowPost(name: string, fence: Record<string, unknown> = {},): Request {
    return new Request("http://localhost/api/templates", {
      method: "POST",
      headers: { "Content-Type": "application/json", },
      body: JSON.stringify({ ...WORKFLOW_BODY, name, ...fence, },),
    },);
  }

  test("generic workflow create records the license fence", async () => {
    const res = await makeApp(db, userId,).handle(
      workflowPost("Fenced generic workflow", { license: "  Apache-2.0  ", params_reviewed: true, },),
    );

    expect(res.status,).toBe(200,);
    const { template, } = (await res.json()) as { template: { id: string } };
    const row = await db.selectFrom("prompt_templates",).selectAll()
      .where("id", "=", template.id,).executeTakeFirstOrThrow();

    expect(row.license,).toBe("Apache-2.0",);
    expect(row.params_reviewed,).toBe(1,);
  });

  test("generic workflow create keeps the defaults when the fence is omitted", async () => {
    const res = await makeApp(db, userId,).handle(workflowPost("Unfenced generic workflow",),);

    expect(res.status,).toBe(200,);
    const { template, } = (await res.json()) as { template: { id: string } };
    const row = await db.selectFrom("prompt_templates",).selectAll()
      .where("id", "=", template.id,).executeTakeFirstOrThrow();

    expect(row.license,).toBeNull();
    expect(row.params_reviewed,).toBe(0,);
  });

  test("generic workflow create rejects wrong-typed fence fields", async () => {
    const app = makeApp(db, userId,);
    for (const fence of [{ license: 42, }, { params_reviewed: "yes", },]) {
      const res = await app.handle(workflowPost("Bad fence", fence,),);
      expect(res.status,).toBeGreaterThanOrEqual(400,);
      expect(res.status,).toBeLessThan(500,);
    }

    const rows = await db.selectFrom("prompt_templates",).select("id",)
      .where("name", "=", "Bad fence",).execute();

    expect(rows,).toEqual([],);
  });

  test("generic workflow patch writes and preserves fence fields", async () => {
    const app = makeApp(db, userId,);
    const created = await app.handle(workflowPost("Fenced patch",),);
    const { id, } = ((await created.json()) as { template: { id: string } }).template;

    const patched = await app.handle(
      new Request(`http://localhost/api/templates/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ license: "  MIT  ", params_reviewed: true, },),
      },),
    );

    expect(patched.status,).toBe(200,);
    const readRow = async () =>
      await db.selectFrom("prompt_templates",).selectAll()
        .where("id", "=", id,).executeTakeFirstOrThrow();

    let row = await readRow();
    expect(row.license,).toBe("MIT",);
    expect(row.params_reviewed,).toBe(1,);

    // An omitted license keeps the stored value while the review flag clears.
    const partial = await app.handle(
      new Request(`http://localhost/api/templates/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ params_reviewed: false, },),
      },),
    );

    expect(partial.status,).toBe(200,);
    row = await readRow();
    expect(row.license,).toBe("MIT",);
    expect(row.params_reviewed,).toBe(0,);
  });
});

/**
 * The guest tier (`auth.guestAccess`): an account-less visitor may list and
 * read the built-in LLM presets on the flat routes — and nothing else. Every
 * mutation (create/patch/delete), the render endpoint, and the transfer
 * pack I/O stay behind `requireUserId`. The per-modality nested routes
 * carry owner rows only (presets are LLM-only), so they stay
 * authenticated too.
 */
describe("promptTemplateRoutes — guest tier read access", () => {
  let db: Kysely<DB>;
  const userId = uid();

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
    await insertUsers(db, `guest-${userId}`, "Guest Checker", { id: userId, } as never,);
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  test("a guest lists the built-in presets and only those", async () => {
    // Seed one owned row: the guest list must NOT include it.
    const app = makeApp(db, userId,);
    const created = await app.handle(
      new Request("http://localhost/api/templates", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify(IMAGE_BODY,),
      },),
    );

    expect(created.status,).toBe(200,);

    const guest = makeApp(db, null, "guest",);
    const res = await guest.handle(new Request("http://localhost/api/templates",),);
    expect(res.status,).toBe(200,);
    const body = (await res.json()) as { templates: { id: string; isPreset: boolean }[] };
    expect(body.templates.length,).toBeGreaterThan(0,);
    expect(body.templates.every((tpl,) => tpl.isPreset),).toBe(true,);
    expect(body.templates.some((tpl,) => tpl.id === "preset-roleplay"),).toBe(true,);
  });

  test("a guest reads a preset by id but gets 404 for a user-owned row", async () => {
    const app = makeApp(db, userId,);
    const created = await app.handle(
      new Request("http://localhost/api/templates", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify(LLM_BODY,),
      },),
    );

    expect(created.status,).toBe(200,);
    const row = ((await created.json()) as { template: { id: string } }).template;

    const guest = makeApp(db, null, "guest",);
    const preset = await guest.handle(new Request("http://localhost/api/templates/preset-roleplay",),);
    expect(preset.status,).toBe(200,);
    expect(((await preset.json()) as { template: { isPreset: boolean } }).template.isPreset,).toBe(true,);

    const owned = await guest.handle(new Request(`http://localhost/api/templates/${row.id}`,),);
    expect(owned.status,).toBe(404,);
  });

  test("a guest cannot create, update, delete, apply, or transfer", async () => {
    const guest = makeApp(db, null, "guest",);
    const create = await guest.handle(
      new Request("http://localhost/api/templates", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify(IMAGE_BODY,),
      },),
    );

    expect(create.status,).toBe(401,);
    const patch = await guest.handle(
      new Request("http://localhost/api/templates/preset-roleplay", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ name: "Hijacked", },),
      },),
    );

    expect(patch.status,).toBe(401,);
    const del = await guest.handle(
      new Request("http://localhost/api/templates/preset-roleplay", { method: "DELETE", },),
    );

    expect(del.status,).toBe(401,);
    const apply = await guest.handle(
      new Request("http://localhost/api/templates/preset-roleplay/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ context: {}, },),
      },),
    );

    expect(apply.status,).toBe(401,);
    const pack = await guest.handle(new Request("http://localhost/api/templates/export",),);
    expect(pack.status,).toBe(401,);
  });

  test("nested modality routes stay authenticated for a guest", async () => {
    const guest = makeApp(db, null, "guest",);
    const video = await guest.handle(new Request("http://localhost/api/templates/video",),);
    expect(video.status,).toBe(401,);
    const audio = await guest.handle(new Request("http://localhost/api/templates/audio",),);
    expect(audio.status,).toBe(401,);
  });

  test("an anonymous caller without the guest tier keeps the 401 on reads", async () => {
    const anon = makeApp(db, null,);
    const res = await anon.handle(new Request("http://localhost/api/templates",),);
    expect(res.status,).toBe(401,);
  });

  test("a context that never went through the auth derive gets no implicit read", async () => {
    // No derive at all: extractAuth reads `undefined` for both fields. The
    // gate must treat a missing identity as unauthenticated (401), not as
    // an authenticated caller — pins the truthy-id check in
    // requireGuestReadable against extractAuth's `string | null` cast.
    const bare = new Elysia({ name: "test-prompt-templates-bare", },)
      .use(promptTemplateRoutes({ database: db, },),) as unknown as Elysia;

    const list = await bare.handle(new Request("http://localhost/api/templates",),);
    expect(list.status,).toBe(401,);

    const one = await bare.handle(new Request("http://localhost/api/templates/preset-roleplay",),);
    expect(one.status,).toBe(401,);
  });
});

describe("promptTemplateRoutes — storage failures", () => {
  test("crud and modality routes answer a static 500 without driver text when the DB throws", async () => {
    const secret = "database is locked secret-driver-detail";
    const throwing = new Proxy({}, {
      get(_target, prop,) {
        if (
          prop === "selectFrom" || prop === "insertInto" || prop === "updateTable" ||
          prop === "deleteFrom"
        ) {
          return () => {
            throw new Error(secret,);
          };
        }

        return undefined;
      },
    },) as unknown as Kysely<DB>;

    const app = makeApp(throwing, "throw-user",);
    const headers = { "Content-Type": "application/json", };
    const requests = [
      new Request("http://localhost/api/templates",),
      new Request("http://localhost/api/templates", {
        method: "POST",
        headers,
        body: JSON.stringify(IMAGE_BODY,),
      },),
      new Request("http://localhost/api/templates/throw-missing",),
      new Request("http://localhost/api/templates/throw-missing", {
        method: "PATCH",
        headers,
        body: JSON.stringify({ name: "X", },),
      },),
      new Request("http://localhost/api/templates/throw-missing", { method: "DELETE", },),
      new Request("http://localhost/api/templates/video",),
      new Request("http://localhost/api/templates/video", {
        method: "POST",
        headers,
        body: JSON.stringify({ name: "Throw video", payload: { body: "x", }, },),
      },),
      new Request("http://localhost/api/templates/video/throw-missing",),
      new Request("http://localhost/api/templates/video/throw-missing", {
        method: "PATCH",
        headers,
        body: JSON.stringify({ name: "X", },),
      },),
      new Request("http://localhost/api/templates/video/throw-missing", { method: "DELETE", },),
      new Request("http://localhost/api/templates/video/throw-missing/apply", {
        method: "POST",
        headers,
        body: JSON.stringify({ context: { subject: "Aria", }, },),
      },),
    ];

    for (const request of requests) {
      const res = await app.handle(request,);
      expect(res.status,).toBe(500,);
      const body = (await res.json()) as { error: string };
      expect(body.error,).toBe("Internal server error",);
      expect(JSON.stringify(body,),).not.toContain(secret,);
    }
  });
});
