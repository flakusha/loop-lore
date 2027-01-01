// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, expect, mock, test as bunTest, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../test-utils/isolate-only";
import {
  actorAvailability,
  actorAvailabilityFactory,
  AVAILABILITY_STATUS_OPTIONS,
  parseRestrictions,
} from "./actor-availability";
import type { CharacterAvailability, } from "./actor-availability";

// Serial: tests share the module-level fetch log and form state — --concurrent interleaving breaks them.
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
      const res = await fetchHandler(url, opts,);
      if (res.ok) { return res; }
      const text = await res.text();
      let body: unknown = text;
      try {
        body = JSON.parse(text,);
      } catch {
        // plain-text error body
      }

      throw Object.assign(new Error(`HTTP ${res.status}`,), { status: res.status, body, },);
    },
  }),);
}

const ROW: CharacterAvailability = {
  id: "avail-1",
  actor_id: "actor-1",
  status: "limited",
  usage_policy: "personal",
  activity_restrictions: '["trading","combat"]',
  content_policy: "strict",
  nsfw_policy: null,
  created_at: "2026-01-01",
  updated_at: "2026-01-02",
};

function resetState(): void {
  actorAvailability._availActorId = null;
  actorAvailability.availability = null;
  actorAvailability.availabilityForm = {
    status: "available",
    usage_policy: "",
    activity_restrictions: "",
    content_policy: "",
    nsfw_policy: "",
  };

  actorAvailability.availabilityLoading = false;
  actorAvailability.availabilitySaving = false;
  actorAvailability.availabilityError = "";
  actorAvailability.availabilityDirty = false;
  fetchCalls = [];
  fetchHandler = null;
}

describeOrSkip("parseRestrictions", () => {
  test("splits, trims and drops empties", () => {
    expect(parseRestrictions(" trading , combat ,,  ",),).toEqual(["trading", "combat",],);
  });

  test("returns an empty array for blank input", () => {
    expect(parseRestrictions("",),).toEqual([],);
  });
},);

describeOrSkip("actorAvailability.loadAvailability", () => {
  afterEach(resetState,);

  test("GETs the record and hydrates the form", async () => {
    fetchHandler = () => Response.json(ROW,);
    actorAvailability.setActorId("actor-1",);
    await new Promise((r,) => setTimeout(r, 0,));

    expect(fetchCalls[0]?.url,).toBe("/api/v1/actors/actor-1/availability",);
    expect(actorAvailability.availability,).toEqual(ROW,);
    expect(actorAvailability.availabilityForm.status,).toBe("limited",);
    expect(actorAvailability.availabilityForm.activity_restrictions,).toBe("trading, combat",);
    expect(actorAvailability.availabilityForm.usage_policy,).toBe("personal",);
    expect(actorAvailability.availabilityLoading,).toBe(false,);
  });

  test("treats 404 as the empty state", async () => {
    fetchHandler = () => new Response("{}", { status: 404, },);
    actorAvailability.setActorId("actor-1",);
    await new Promise((r,) => setTimeout(r, 0,));

    expect(actorAvailability.availability,).toBeNull();
    expect(actorAvailability.availabilityError,).toBe("",);
  });

  test("surfaces an error on failure", async () => {
    fetchHandler = () => new Response("{}", { status: 500, },);
    actorAvailability.setActorId("actor-1",);
    await new Promise((r,) => setTimeout(r, 0,));

    expect(actorAvailability.availabilityError,).toBe("status.availabilityLoadFailed",);
    expect(actorAvailability.availability,).toBeNull();
  });

  test("stale A response does not clobber B after mid-flight switch", async () => {
    let resolveA!: (res: Response,) => void;
    let resolveB!: (res: Response,) => void;
    fetchHandler = ((url: string,) =>
      new Promise<Response>((resolve,) => {
        if (url.includes("actor-1",)) { resolveA = resolve; }
        else { resolveB = resolve; }
      },)) as unknown as typeof fetchHandler;

    actorAvailability.setActorId("actor-1",);
    actorAvailability.setActorId("actor-2",);
    resolveA(new Response("{}", { status: 404, },),);
    await new Promise((r,) => setTimeout(r, 0,));
    expect(actorAvailability.availabilityLoading,).toBe(true,);
    expect(actorAvailability.availability,).toBeNull();
    resolveB(Response.json({ ...ROW, actor_id: "actor-2", status: "unavailable", },),);
    await new Promise((r,) => setTimeout(r, 0,));
    expect(actorAvailability.availability?.actor_id,).toBe("actor-2",);
    expect(actorAvailability.availabilityForm.status,).toBe("unavailable",);
    expect(actorAvailability.availabilityLoading,).toBe(false,);
    expect(actorAvailability.availabilityError,).toBe("",);
  });
},);

describeOrSkip("actorAvailability.save", () => {
  afterEach(resetState,);

  test("POSTs the form fields as the upsert body", async () => {
    fetchHandler = () => Response.json({ id: "avail-1", },);
    actorAvailability.setActorId("actor-1",);
    await new Promise((r,) => setTimeout(r, 0,));
    actorAvailability.availabilityForm = {
      status: "unavailable",
      usage_policy: "",
      activity_restrictions: "dueling, mining",
      content_policy: "strict",
      nsfw_policy: "allowed",
    };

    fetchCalls = [];

    await actorAvailability.save();

    expect(fetchCalls[0]?.url,).toBe("/api/v1/actors/actor-1/availability",);
    expect(fetchCalls[0]?.opts?.method,).toBe("POST",);
    const body = JSON.parse(String(fetchCalls[0]?.opts?.body,),) as Record<string, unknown>;
    expect(body,).toEqual({
      status: "unavailable",
      usage_policy: null,
      activity_restrictions: ["dueling", "mining",],
      content_policy: "strict",
      nsfw_policy: "allowed",
    },);

    expect(actorAvailability.availabilityError,).toBe("",);
    expect(actorAvailability.availabilityDirty,).toBe(false,);
  });

  test("surfaces the endpoint message on failure", async () => {
    fetchHandler = () => Response.json({ message: "nope", }, { status: 400, },);
    actorAvailability.setActorId("actor-1",);
    await new Promise((r,) => setTimeout(r, 0,));
    fetchCalls = [];

    await actorAvailability.save();

    expect(actorAvailability.availabilityError,).toBe("nope",);
    expect(actorAvailability.availabilitySaving,).toBe(false,);
  });
},);

describeOrSkip("actorAvailability.remove and cancelEdit", () => {
  afterEach(resetState,);

  test("DELETEs and clears the record", async () => {
    fetchHandler = () => Response.json({ ok: true, },);
    actorAvailability.setActorId("actor-1",);
    await new Promise((r,) => setTimeout(r, 0,));
    fetchCalls = [];

    await actorAvailability.remove();

    expect(fetchCalls[0]?.opts?.method,).toBe("DELETE",);
    expect(actorAvailability.availability,).toBeNull();
    expect(actorAvailability.availabilityDirty,).toBe(false,);
  });

  test("cancelEdit restores the stored record into the form", async () => {
    fetchHandler = () => Response.json(ROW,);
    actorAvailability.setActorId("actor-1",);
    await new Promise((r,) => setTimeout(r, 0,));
    actorAvailability.availabilityForm.status = "retired";
    actorAvailability.availabilityDirty = true;

    actorAvailability.cancelEdit();

    expect(actorAvailability.availabilityForm.status,).toBe("limited",);
    expect(actorAvailability.availabilityForm.activity_restrictions,).toBe("trading, combat",);
    expect(actorAvailability.availabilityDirty,).toBe(false,);
  });

  test("describeStatus resolves i18n keys and passes unknown codes through", () => {
    expect(actorAvailability.describeStatus("available",),).toBe("availability.statusAvailable",);
    expect(actorAvailability.describeStatus("mystery",),).toBe("mystery",);
  });
},);

describeOrSkip("actorAvailabilityFactory + status options", () => {
  test("status options carry the four lifecycle states", () => {
    expect([...AVAILABILITY_STATUS_OPTIONS,],).toEqual([
      "available",
      "limited",
      "unavailable",
      "retired",
    ],);
  });

  test("factory binds the actor id and exposes the editor form", () => {
    const state = actorAvailabilityFactory("actor-1",);

    expect(state._availActorId,).toBe("actor-1",);
    expect(state.availability,).toBeNull();
    expect(state.statusOptions,).toBe(AVAILABILITY_STATUS_OPTIONS,);
    expect(state.availabilityForm.status,).toBe("available",);
  });
},);
