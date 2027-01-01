// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Database-backed behavior tests for readChatPin/readActorPin: per-chat
 * `gm_config` and per-actor `settings` pin parsing, missing rows and
 * cross-row isolation.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { TestDb, } from "../../test-utils/create-test-db";
import { createTestDb, destroyTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertChats, insertUsers, } from "../../test-utils/insert-helpers";
import { readActorPin, readChatPin, } from "./pool-pin";

const USER_ID = "pool-pin-user";

let fixture: TestDb;

beforeEach(async () => {
  fixture = await createTestDb();
  await insertUsers(fixture.db, "pool-pin-user", "Pool Pin User", { id: USER_ID, },);
},);

afterEach(async () => {
  await destroyTestDb(fixture,);
},);

describe("readChatPin", () => {
  test("reads provider and model from a chat gm_config JSON blob", async () => {
    await insertChats(fixture.db, "Pinned chat", USER_ID, {
      id: "chat-pin-json",
      gm_config: JSON.stringify({ provider: "p1", model: "m1", assistantRole: "gm", },),
    },);

    expect(await readChatPin(fixture.db, "chat-pin-json",),).toEqual({ provider: "p1", model: "m1", },);
  });

  test("accepts the modelId alias in gm_config", async () => {
    await insertChats(fixture.db, "Alias chat", USER_ID, {
      id: "chat-pin-alias",
      gm_config: JSON.stringify({ provider: "p2", modelId: "m2", },),
    },);

    expect(await readChatPin(fixture.db, "chat-pin-alias",),).toEqual({ provider: "p2", model: "m2", },);
  });

  test("returns an empty pin for unset, unrelated or malformed config", async () => {
    await insertChats(fixture.db, "Plain chat", USER_ID, { id: "chat-pin-null", gm_config: null, },);
    await insertChats(fixture.db, "Unrelated chat", USER_ID, {
      id: "chat-pin-other",
      gm_config: JSON.stringify({ streaming: 1, },),
    },);

    await insertChats(fixture.db, "Broken chat", USER_ID, {
      id: "chat-pin-broken",
      gm_config: "not json",
    },);

    expect(await readChatPin(fixture.db, "chat-pin-null",),).toEqual({},);
    expect(await readChatPin(fixture.db, "chat-pin-other",),).toEqual({},);
    expect(await readChatPin(fixture.db, "chat-pin-broken",),).toEqual({},);
  });

  test("returns an empty pin for a missing chat row", async () => {
    expect(await readChatPin(fixture.db, "chat-does-not-exist",),).toEqual({},);
  });
});

describe("readActorPin", () => {
  test("reads provider and model from an actor settings JSON blob", async () => {
    await insertActors(fixture.db, "Pinned actor", {
      id: "actor-pin-json",
      settings: JSON.stringify({ provider: "p3", model: "m3", },),
    },);

    expect(await readActorPin(fixture.db, "actor-pin-json",),).toEqual({ provider: "p3", model: "m3", },);
  });

  test("accepts the modelId alias and keeps each actor's pin isolated", async () => {
    await insertActors(fixture.db, "Alias actor", {
      id: "actor-pin-alias",
      settings: JSON.stringify({ provider: "p4", modelId: "m4", },),
    },);

    await insertActors(fixture.db, "Second actor", {
      id: "actor-pin-second",
      settings: JSON.stringify({ provider: "p5", model: "m5", },),
    },);

    expect(await readActorPin(fixture.db, "actor-pin-alias",),).toEqual({ provider: "p4", model: "m4", },);
    expect(await readActorPin(fixture.db, "actor-pin-second",),).toEqual({ provider: "p5", model: "m5", },);
  });

  test("returns an empty pin for unset or unrelated actor settings", async () => {
    await insertActors(fixture.db, "Unset actor", { id: "actor-pin-unset", settings: "{}", },);
    await insertActors(fixture.db, "Other keys actor", {
      id: "actor-pin-other",
      settings: JSON.stringify({ avatarFocusX: 0.5, },),
    },);

    expect(await readActorPin(fixture.db, "actor-pin-unset",),).toEqual({},);
    expect(await readActorPin(fixture.db, "actor-pin-other",),).toEqual({},);
  });

  test("returns an empty pin for a missing actor row", async () => {
    expect(await readActorPin(fixture.db, "actor-does-not-exist",),).toEqual({},);
  });
});
