// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, expect, mock, test as bunTest, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../test-utils/isolate-only";
import {
  actorSourceUpdate,
  actorSourceUpdateFactory,
} from "./actor-source-update";
import type { SourceUpdateCheck, } from "./actor-source-update";

// Serial: tests share the module-level fetch log and panel state — --concurrent interleaving breaks them.
const test = bunTest.serial;

// ── Mock ../htmx (must override the real one set by htmx.ts at import) ──
interface Call {
  url: string;
  opts?: RequestInit;
}

let fetchCalls: Call[] = [];
let fetchHandler: ((url: string, opts?: RequestInit,) => Response) | null = null;

if (ISOLATED) {
  mock.module("./htmx", () => ({
    apiFetch: async (url: string, opts?: RequestInit,) => {
      fetchCalls.push({ url, opts, },);
      if (!fetchHandler) { return new Response("{}", { status: 200, },); }
      return fetchHandler(url, opts,);
    },
  }),);
}

const CHECK: SourceUpdateCheck = {
  status: "update_available",
  localVersion: "1.0",
  remoteVersion: "2.0",
  sourceHost: "api.chub.ai",
  diff: [
    { field: "description", localValue: "old", remoteValue: "new", },
    { field: "first_mes", localValue: "old hi", remoteValue: "new hi", },
  ],
};

function resetState(): void {
  actorSourceUpdate._sourceActorId = null;
  actorSourceUpdate.checking = false;
  actorSourceUpdate.applying = false;
  actorSourceUpdate.status = "";
  actorSourceUpdate.diff = [];
  actorSourceUpdate.selectedFields = [];
  actorSourceUpdate.error = "";
  actorSourceUpdate.localVersion = null;
  actorSourceUpdate.remoteVersion = null;
  actorSourceUpdate.sourceHost = "";
  fetchCalls = [];
  fetchHandler = null;
}

describeOrSkip("actorSourceUpdate.check", () => {
  afterEach(resetState,);

  test("renders update_available with diff and selects all diff fields", async () => {
    fetchHandler = () => Response.json(CHECK,);
    actorSourceUpdate.setActorId("actor-1",);
    await actorSourceUpdate.check();

    expect(fetchCalls[0]?.url,).toBe("/api/v1/actors/actor-1/source-update",);
    expect(actorSourceUpdate.status,).toBe("update_available",);
    expect(actorSourceUpdate.describeStatus(actorSourceUpdate.status,),).toBe(
      "characters.sourceUpdateUpdateAvailable",
    );

    expect(actorSourceUpdate.diff,).toEqual(CHECK.diff,);
    expect(actorSourceUpdate.selectedFields,).toEqual(["description", "first_mes",],);
    expect(actorSourceUpdate.checking,).toBe(false,);
  });

  test("unknown status is surfaced as the unknown label state", async () => {
    fetchHandler = () => Response.json({ ...CHECK, status: "unknown", localVersion: null, remoteVersion: null, },);
    actorSourceUpdate.setActorId("actor-1",);
    await actorSourceUpdate.check();

    expect(actorSourceUpdate.status,).toBe("unknown",);
    expect(actorSourceUpdate.describeStatus(actorSourceUpdate.status,),).toBe(
      "characters.sourceUpdateUnknown",
    );
  });

  test("surfaces the endpoint message on failure", async () => {
    fetchHandler = () => Response.json({ message: "unsupported", }, { status: 404, },);
    actorSourceUpdate.setActorId("actor-1",);
    await actorSourceUpdate.check();

    expect(actorSourceUpdate.error,).toBe("unsupported",);
    expect(actorSourceUpdate.checking,).toBe(false,);
  });
},);

describeOrSkip("actorSourceUpdate.apply", () => {
  afterEach(resetState,);

  test("posts only the selected fields and marks the actor current", async () => {
    fetchHandler = () => Response.json(CHECK,);
    actorSourceUpdate.setActorId("actor-1",);
    await actorSourceUpdate.check();
    actorSourceUpdate.toggleField("first_mes", false,);

    fetchHandler = () => Response.json({ applied: ["description",], characterVersion: "2.0", },);
    fetchCalls = [];
    await actorSourceUpdate.apply();

    expect(fetchCalls[0]?.url,).toBe("/api/v1/actors/actor-1/source-update/apply",);
    expect(fetchCalls[0]?.opts?.method,).toBe("POST",);
    const body = JSON.parse(String(fetchCalls[0]?.opts?.body,),) as Record<string, unknown>;
    expect(body,).toEqual({ fields: ["description",], },);
    expect(actorSourceUpdate.status,).toBe("current",);
    expect(actorSourceUpdate.diff,).toEqual([],);
    expect(actorSourceUpdate.localVersion,).toBe("2.0",);
  });
},);

describeOrSkip("actorSourceUpdateFactory", () => {
  afterEach(resetState,);

  test("factory binds the actor id with empty check state", () => {
    const state = actorSourceUpdateFactory("actor-1",);

    expect(state._sourceActorId,).toBe("actor-1",);
    expect(state.status,).toBe("",);
    expect(state.diff,).toEqual([],);
    expect(state.checking,).toBe(false,);
  });
},);
