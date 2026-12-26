// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Voice binding contract: create/attach/read/authz and media-type rejection.
 * Uses real migrations, real asset links and per-test databases — no module
 * mocks, so the tests are safe in the full parallel suite.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import { NsfwSection, } from "../../config/sections";
import type { DB, } from "../../db/schema";
import { createTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertUsers, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { createRoutes, } from "./create";
import { readRoutes, } from "./read";
import type { HandlerOpts, } from "./types";
import { updateRoutes, } from "./update";
import {
  attachVoiceSample,
  readVoiceBinding,
  removeVoiceSample,
  settingsWithVoiceDescription,
  VOICE_LINK_LABEL,
} from "./voice";

const OWNER = "11111111-1111-4111-8111-111111111111";
const STRANGER = "22222222-2222-4222-8222-222222222222";

/** @returns Minimal config satisfying the character route options. */
function makeConfig(): Config {
  return { nsfw: new NsfwSection({},), } as unknown as Config;
}

/** @param database - test DB. @param owner - asset owner. @param mimeType - media type. @param visibility - asset visibility. @returns Inserted asset id. */
async function addAsset(
  database: Kysely<DB>,
  owner: string,
  mimeType: string,
  visibility: "private" | "shared" | "public" = "private",
): Promise<string> {
  const id = uid();
  await database.insertInto("assets",).values({
    id,
    owner_id: owner,
    filename: mimeType.startsWith("audio/",) ? "sample.mp3" : "picture.png",
    mime_type: mimeType,
    asset_type: mimeType.startsWith("audio/",) ? "audio" : "image",
    size_bytes: 12,
    storage_path: "/tmp/voice-test-asset",
    visibility,
  },).execute();

  return id;
}

/** @param database - test DB. @param id - actor id. @param owner - actor owner. */
async function addActor(database: Kysely<DB>, id: string, owner: string, settings = "{}",): Promise<void> {
  await insertActors(database, "Voice Actor", {
    id,
    user_id: owner,
    owner_id: owner,
    visibility: "private",
    settings,
  } as never,);
}

/** @param routes - route factory. @param db - test DB. @param userId - caller. @returns Mounted app. */
function mount(
  routes: (opts: HandlerOpts,) => Elysia,
  db: Kysely<DB>,
  userId: string,
): Elysia {
  const app = new Elysia().derive(() => ({ userId, userRole: "user", }));
  return app.use(routes({ database: db, config: makeConfig(), },),) as unknown as Elysia;
}

describe("per-character voice sample", () => {
  let fixture: TestDb;
  const ACTOR = "33333333-3333-4333-8333-333333333333";

  beforeEach(async () => {
    fixture = await createTestDb();
    await insertUsers(fixture.db, "owner", "Owner", { id: OWNER, } as never,);
    await insertUsers(fixture.db, "stranger", "Stranger", { id: STRANGER, } as never,);
  },);

  afterEach(() => {
    fixture.sqlite.close();
  },);

  test("description and audio sample round-trip through the link label", async () => {
    await addActor(fixture.db, ACTOR, OWNER, JSON.stringify({ tags: ["warm",], },),);
    const assetId = await addAsset(fixture.db, OWNER, "audio/mpeg",);

    const attached = await attachVoiceSample({
      database: fixture.db,
      actorId: ACTOR,
      assetId,
      userId: OWNER,
      userRole: "user",
    },);

    expect(attached.ok,).toBe(true,);

    // Hand-roll the description the same way the update route does, to prove
    // unrelated settings keys survive the merge.
    const settings = settingsWithVoiceDescription(JSON.stringify({ tags: ["warm",], },), "soft-spoken",);
    await fixture.db.updateTable("actors",).set({ settings: settings ?? "{}", },).where("id", "=", ACTOR,).execute();

    const binding = await readVoiceBinding({ database: fixture.db, actorId: ACTOR, },);
    expect(binding.description,).toBe("soft-spoken",);
    expect(binding.sampleAssetId,).toBe(assetId,);
    expect(binding.sampleMimeType,).toBe("audio/mpeg",);

    const link = await fixture.db
      .selectFrom("asset_links",)
      .select("label",)
      .where("asset_id", "=", assetId,)
      .where("entity_id", "=", ACTOR,)
      .executeTakeFirst();

    expect(link?.label,).toBe(VOICE_LINK_LABEL,);
  });

  test("rejects foreign, missing and non-audio assets", async () => {
    await addActor(fixture.db, ACTOR, OWNER,);
    const foreign = await addAsset(fixture.db, STRANGER, "audio/mpeg",);
    const image = await addAsset(fixture.db, OWNER, "image/png",);

    expect(
      await attachVoiceSample({
        database: fixture.db,
        actorId: ACTOR,
        assetId: foreign,
        userId: OWNER,
        userRole: "user",
      },),
    ).toEqual({ ok: false, reason: "forbidden", },);

    expect(
      await attachVoiceSample({
        database: fixture.db,
        actorId: ACTOR,
        assetId: image,
        userId: OWNER,
        userRole: "user",
      },),
    ).toEqual({ ok: false, reason: "unsupported-media", },);

    expect(
      await attachVoiceSample({
        database: fixture.db,
        actorId: ACTOR,
        assetId: "missing-asset",
        userId: OWNER,
        userRole: "user",
      },),
    ).toEqual({ ok: false, reason: "not-found", },);
  });

  test("a new sample replaces the previous one", async () => {
    await addActor(fixture.db, ACTOR, OWNER,);
    const first = await addAsset(fixture.db, OWNER, "audio/mpeg",);
    const second = await addAsset(fixture.db, OWNER, "audio/wav",);
    const options = { database: fixture.db, actorId: ACTOR, userId: OWNER, userRole: "user", };
    expect((await attachVoiceSample({ ...options, assetId: first, },)).ok,).toBe(true,);
    expect((await attachVoiceSample({ ...options, assetId: second, },)).ok,).toBe(true,);

    const links = await fixture.db
      .selectFrom("asset_links",)
      .select("asset_id",)
      .where("entity_id", "=", ACTOR,)
      .where("label", "=", VOICE_LINK_LABEL,)
      .execute();

    expect(links,).toHaveLength(1,);
    expect(links[0]?.asset_id,).toBe(second,);
  });

  test("create route stores the description and attaches the sample", async () => {
    const assetId = await addAsset(fixture.db, OWNER, "audio/mpeg",);
    const app = mount(createRoutes, fixture.db, OWNER,);
    const response = await app.handle(
      new Request("http://localhost/api/actors", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({
          displayName: "Vocalist",
          voiceDescription: "low warm narration",
          voiceSampleAssetId: assetId,
        },),
      },),
    );

    expect(response.status,).toBe(201,);
    const { id, } = await response.json() as { id: string };

    const binding = await readVoiceBinding({ database: fixture.db, actorId: id, },);
    expect(binding.description,).toBe("low warm narration",);
    expect(binding.sampleAssetId,).toBe(assetId,);
  });

  test("create route rejects an audio-ineligible sample", async () => {
    const image = await addAsset(fixture.db, OWNER, "image/png",);
    const app = mount(createRoutes, fixture.db, OWNER,);
    const response = await app.handle(
      new Request("http://localhost/api/actors", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ displayName: "Vocalist", voiceSampleAssetId: image, },),
      },),
    );

    expect(response.status,).toBe(422,);
    const row = await fixture.db
      .selectFrom("actors",)
      .select((eb,) => eb.fn.countAll().as("n",))
      .executeTakeFirstOrThrow();

    expect(Number(row.n,),).toBe(0,);
  });

  test("create route rejects an inaccessible voice sample with 403 and writes no actor", async () => {
    const foreign = await addAsset(fixture.db, STRANGER, "audio/mpeg",);
    const app = mount(createRoutes, fixture.db, OWNER,);
    const response = await app.handle(
      new Request("http://localhost/api/actors", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ displayName: "Vocalist", voiceSampleAssetId: foreign, },),
      },),
    );

    expect(response.status,).toBe(403,);
    const row = await fixture.db
      .selectFrom("actors",)
      .select((eb,) => eb.fn.countAll().as("n",))
      .executeTakeFirstOrThrow();

    expect(Number(row.n,),).toBe(0,);
  });

  test("create route attaches a public voice sample owned by another user", async () => {
    const publicAsset = await addAsset(fixture.db, STRANGER, "audio/mpeg", "public",);
    const app = mount(createRoutes, fixture.db, OWNER,);
    const response = await app.handle(
      new Request("http://localhost/api/actors", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ displayName: "PublicVoice", voiceSampleAssetId: publicAsset, },),
      },),
    );

    expect(response.status,).toBe(201,);
    const { id, } = await response.json() as { id: string };
    const binding = await readVoiceBinding({ database: fixture.db, actorId: id, },);
    expect(binding.sampleAssetId,).toBe(publicAsset,);
  });

  test("GET actor exposes the voice binding", async () => {
    await addActor(fixture.db, ACTOR, OWNER, JSON.stringify({ voiceDescription: "bright", },),);
    const assetId = await addAsset(fixture.db, OWNER, "audio/ogg",);
    await attachVoiceSample({ database: fixture.db, actorId: ACTOR, assetId, userId: OWNER, userRole: "user", },);

    const app = mount(readRoutes, fixture.db, OWNER,);
    const response = await app.handle(new Request(`http://localhost/api/actors/${ACTOR}`,),);
    expect(response.status,).toBe(200,);
    const body = await response.json() as { voice: { description: string; sampleAssetId: string } };
    expect(body.voice.description,).toBe("bright",);
    expect(body.voice.sampleAssetId,).toBe(assetId,);
  });

  test("update route merges voice settings and enforces actor ownership", async () => {
    await addActor(fixture.db, ACTOR, OWNER, JSON.stringify({ tags: ["keep-me",], },),);
    const assetId = await addAsset(fixture.db, OWNER, "audio/mpeg",);
    const app = mount(updateRoutes, fixture.db, OWNER,);
    const response = await app.handle(
      new Request(`http://localhost/api/actors/${ACTOR}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({
          contentVersion: 0,
          voiceDescription: "gravelly",
          voiceSampleAssetId: assetId,
        },),
      },),
    );

    expect(response.status,).toBe(200,);

    const actor = await fixture.db
      .selectFrom("actors",)
      .select("settings",)
      .where("id", "=", ACTOR,)
      .executeTakeFirst();

    const settings = JSON.parse(actor?.settings ?? "{}",) as { tags: string[]; voiceDescription: string };
    expect(settings.tags,).toEqual(["keep-me",],);
    expect(settings.voiceDescription,).toBe("gravelly",);

    const strangerApp = mount(updateRoutes, fixture.db, STRANGER,);
    const denied = await strangerApp.handle(
      new Request(`http://localhost/api/actors/${ACTOR}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ contentVersion: 1, voiceDescription: "hijack", },),
      },),
    );

    expect(denied.status,).toBe(403,);
  });

  test("update route rejects an audio-ineligible sample without committing actor changes", async () => {
    await addActor(fixture.db, ACTOR, OWNER, JSON.stringify({ tags: ["keep",], },),);
    const image = await addAsset(fixture.db, OWNER, "image/png",);
    const app = mount(updateRoutes, fixture.db, OWNER,);
    const response = await app.handle(
      new Request(`http://localhost/api/actors/${ACTOR}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({
          contentVersion: 0,
          displayName: "Changed",
          voiceSampleAssetId: image,
        },),
      },),
    );

    expect(response.status,).toBe(422,);
    const actor = await fixture.db
      .selectFrom("actors",)
      .select(["display_name", "row_version", "settings",],)
      .where("id", "=", ACTOR,)
      .executeTakeFirst();

    expect(actor?.display_name,).toBe("Voice Actor",);
    expect(actor?.row_version,).toBe(0,);
    expect(JSON.parse(actor?.settings ?? "{}",),).toEqual({ tags: ["keep",], },);
  });

  test("update route rejects an inaccessible voice sample with 403 and keeps the actor", async () => {
    await addActor(fixture.db, ACTOR, OWNER,);
    const foreign = await addAsset(fixture.db, STRANGER, "audio/mpeg",);
    const app = mount(updateRoutes, fixture.db, OWNER,);
    const response = await app.handle(
      new Request(`http://localhost/api/actors/${ACTOR}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({
          contentVersion: 0,
          displayName: "Changed",
          voiceSampleAssetId: foreign,
        },),
      },),
    );

    expect(response.status,).toBe(403,);
    const actor = await fixture.db
      .selectFrom("actors",)
      .select(["display_name", "row_version",],)
      .where("id", "=", ACTOR,)
      .executeTakeFirst();

    expect(actor?.display_name,).toBe("Voice Actor",);
    expect(actor?.row_version,).toBe(0,);
  });

  test("update route attaches a shared voice sample owned by another user", async () => {
    await insertActors(fixture.db, "Owner Actor", {
      id: OWNER,
      user_id: OWNER,
      owner_id: OWNER,
      visibility: "private",
      settings: "{}",
    } as never,);

    await addActor(fixture.db, ACTOR, OWNER,);
    const shared = await addAsset(fixture.db, STRANGER, "audio/mpeg", "shared",);
    await fixture.db.insertInto("asset_shares",).values({
      id: uid(),
      asset_id: shared,
      shared_with_id: OWNER,
      shared_by_id: OWNER,
    },).execute();

    const app = mount(updateRoutes, fixture.db, OWNER,);
    const response = await app.handle(
      new Request(`http://localhost/api/actors/${ACTOR}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ contentVersion: 0, voiceSampleAssetId: shared, },),
      },),
    );

    expect(response.status,).toBe(200,);
    const binding = await readVoiceBinding({ database: fixture.db, actorId: ACTOR, },);
    expect(binding.sampleAssetId,).toBe(shared,);
  });

  test("remove unlinks the sample but keeps the description", async () => {
    await addActor(fixture.db, ACTOR, OWNER, JSON.stringify({ voiceDescription: "bright", },),);
    const assetId = await addAsset(fixture.db, OWNER, "audio/mpeg",);
    const attached = await attachVoiceSample({
      database: fixture.db,
      actorId: ACTOR,
      assetId,
      userId: OWNER,
      userRole: "user",
    },);

    expect(attached.ok,).toBe(true,);

    const binding = await removeVoiceSample({ database: fixture.db, actorId: ACTOR, },);
    expect(binding.sampleAssetId,).toBeNull();
    expect(binding.description,).toBe("bright",);

    const links = await fixture.db
      .selectFrom("asset_links",)
      .select("asset_id",)
      .where("entity_id", "=", ACTOR,)
      .where("label", "=", VOICE_LINK_LABEL,)
      .execute();

    expect(links,).toHaveLength(0,);
  });

  test("update route removes the sample on an explicit remove flag", async () => {
    await addActor(fixture.db, ACTOR, OWNER,);
    const assetId = await addAsset(fixture.db, OWNER, "audio/mpeg",);
    await attachVoiceSample({
      database: fixture.db,
      actorId: ACTOR,
      assetId,
      userId: OWNER,
      userRole: "user",
    },);

    const app = mount(updateRoutes, fixture.db, OWNER,);
    const response = await app.handle(
      new Request(`http://localhost/api/actors/${ACTOR}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ contentVersion: 0, removeVoiceSample: true, },),
      },),
    );

    expect(response.status,).toBe(200,);
    const binding = await readVoiceBinding({ database: fixture.db, actorId: ACTOR, },);
    expect(binding.sampleAssetId,).toBeNull();
  });

  test("update route rejects a stranger remove flag with 403 and keeps the sample", async () => {
    await addActor(fixture.db, ACTOR, OWNER,);
    const assetId = await addAsset(fixture.db, OWNER, "audio/mpeg",);
    await attachVoiceSample({
      database: fixture.db,
      actorId: ACTOR,
      assetId,
      userId: OWNER,
      userRole: "user",
    },);

    const strangerApp = mount(updateRoutes, fixture.db, STRANGER,);
    const denied = await strangerApp.handle(
      new Request(`http://localhost/api/actors/${ACTOR}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ contentVersion: 0, removeVoiceSample: true, },),
      },),
    );

    expect(denied.status,).toBe(403,);
    const binding = await readVoiceBinding({ database: fixture.db, actorId: ACTOR, },);
    expect(binding.sampleAssetId,).toBe(assetId,);
  });
});
