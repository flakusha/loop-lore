// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * HarnessSettingsActions: confirmed delete, enable toggle and the metrics
 * scrape, plus the profile CRUD route functions they call. Writes are stubbed
 * at global fetch (the POST/PUT/DELETE seam), reads at the harness fetch seam.
 */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import {
  deleteSettingsProfile,
  editSettingsProfile,
  setFetch,
  type SettingsProfile,
  type SettingsView,
} from "./api";
import { addSettingsProfile, } from "./api-actions";
import { HarnessSettingsActions, } from "./settings-actions";

const PROFILE: SettingsProfile = {
  name: "omp-main",
  flavor: "omp",
  transport: "acp",
  usageClasses: [],
  subscriptionBacked: true,
  noteKey: "harness.tos.note.omp",
  tosGrayzoneAcknowledged: true,
  availability: { available: true, version: "omp 1.2", },
  enabled: true,
};

const VIEW: SettingsView = { enabled: true, repoAccessEnabled: false, profiles: [PROFILE,], };

interface WriteCall {
  url: string;
  method: string;
  body: unknown;
}

const originalFetch = globalThis.fetch;

/** Stub the raw fetch the write actions use, recording method and parsed body. */
function stubWrites(body: unknown, status = 200,): WriteCall[] {
  const calls: WriteCall[] = [];
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit,) => {
    calls.push({
      url: String(url,),
      method: (init?.method ?? "GET").toUpperCase(),
      body: typeof init?.body === "string" ? JSON.parse(init.body,) : undefined,
    },);

    return new Response(JSON.stringify(body,), {
      status,
      headers: { "Content-Type": "application/json", },
    },);
  }) as unknown as typeof fetch;

  return calls;
}

/** One macrotask lets the fired-and-forgotten action finish its stub fetch. */
function settle(): Promise<void> {
  const { promise, resolve, } = Promise.withResolvers<void>();
  setTimeout(resolve, 0,);
  return promise;
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  setFetch(safeFetch,);
},);

interface Hooks {
  views: SettingsView[];
  errors: string[];
  renders: number;
}

function makeActions(): { actions: HarnessSettingsActions; hooks: Hooks } {
  const hooks: Hooks = { views: [], errors: [], renders: 0, };
  const actions = new HarnessSettingsActions({
    requestRender() {
      hooks.renders += 1;
    },
    onView(view,) {
      hooks.views.push(view,);
    },
    onError(message,) {
      hooks.errors.push(message,);
    },
  },);

  return { actions, hooks, };
}

describe("profile CRUD routes", () => {
  it("edits redacted fields with a PUT to the profile route", async () => {
    const calls = stubWrites(VIEW,);
    const result = await editSettingsProfile("omp-main", { enabled: false, }, "tok",);

    expect(calls[0]!.method,).toBe("PUT",);
    expect(calls[0]!.url,).toContain("/api/v1/harness/settings/profiles/omp-main",);
    expect(calls[0]!.body,).toEqual({ action: "edit", name: "omp-main", changes: { enabled: false, }, },);
    expect(result,).toEqual({ ok: true, data: VIEW, },);
  });

  it("adds a profile with a POST to the profiles route", async () => {
    const calls = stubWrites(VIEW,);
    const result = await addSettingsProfile("new-prof", { flavor: "omp", }, "tok",);

    expect(calls[0]!.method,).toBe("POST",);
    expect(calls[0]!.url,).toContain("/api/v1/harness/settings/profiles",);
    expect(calls[0]!.body,).toEqual({ action: "add", name: "new-prof", changes: { flavor: "omp", }, },);
    expect(result,).toEqual({ ok: true, data: VIEW, },);
  });

  it("deletes a profile with a DELETE and no body", async () => {
    const calls = stubWrites(VIEW,);
    const result = await deleteSettingsProfile("omp-main", "tok",);

    expect(calls[0]!.method,).toBe("DELETE",);
    expect(calls[0]!.url,).toContain("/api/v1/harness/settings/profiles/omp-main",);
    expect(calls[0]!.body,).toBeUndefined();
    expect(result.ok,).toBe(true,);
  });
});

describe("HarnessSettingsActions", () => {
  it("deletes only after the y confirmation", async () => {
    const calls = stubWrites(VIEW,);
    const { actions, hooks, } = makeActions();

    expect(actions.handleInput("d", PROFILE,),).toBe(true,);
    expect(actions.isConfirming(),).toBe(true,);
    expect(calls.length,).toBe(0,);

    actions.handleInput("y", undefined,);
    await settle();

    expect(calls[0]!.method,).toBe("DELETE",);
    expect(hooks.views,).toEqual([VIEW,],);
    expect(hooks.renders,).toBe(1,);
  });

  it("cancels an armed delete on any other key", async () => {
    const calls = stubWrites(VIEW,);
    const { actions, } = makeActions();

    actions.handleInput("d", PROFILE,);
    actions.handleInput("n", PROFILE,);
    await settle();

    expect(actions.isConfirming(),).toBe(false,);
    expect(calls.length,).toBe(0,);
  });

  it("toggles the cursor profile's enabled flag", async () => {
    const calls = stubWrites(VIEW,);
    const { actions, } = makeActions();

    actions.handleInput("t", PROFILE,);
    await settle();

    expect(calls[0]!.method,).toBe("PUT",);
    expect(calls[0]!.body,).toEqual({ action: "edit", name: "omp-main", changes: { enabled: false, }, },);
  });

  it("keeps metrics sample lines and drops comments", async () => {
    setFetch(
      (async () => ({
        ok: true,
        data: "# HELP runs\n# TYPE runs gauge\nruns_total 3\nqueue_depth 1",
        status: 200,
        headers: new Headers(),
      })) as Parameters<typeof setFetch>[0],
    );

    const { actions, } = makeActions();

    actions.handleInput("m", undefined,);
    await settle();

    const rows = actions.render();
    expect(rows,).toContain("{bold}Metrics{/bold}",);
    expect(rows.join("\n",),).toContain("runs_total 3",);
    expect(rows.join("\n",),).not.toContain("# HELP",);
  });

  it("renders a metrics refusal", async () => {
    setFetch(
      (async () => ({ ok: false, error: new Error("admin only",), status: 403, })) as Parameters<
        typeof setFetch
      >[0],
    );

    const { actions, } = makeActions();

    actions.handleInput("m", undefined,);
    await settle();

    expect(actions.render(),).toEqual(["{red-fg}Metrics unavailable: admin only{/red-fg}",],);
  });

  it("adds a profile with the redacted field set and refreshes from the response", async () => {
    const calls = stubWrites(VIEW,);
    const { actions, hooks, } = makeActions();

    actions.handleInput("a", undefined,);
    expect(actions.isFormOpen(),).toBe(true,);
    for (const key of [..."new-prof",]) { actions.handleInput(key, undefined,); }
    actions.handleInput("\t", undefined,);
    actions.handleInput("\t", undefined,);
    for (const key of [..."claude-sonnet",]) { actions.handleInput(key, undefined,); }
    actions.handleInput("\r", undefined,);
    await settle();

    expect(calls[0]!.method,).toBe("POST",);
    expect(calls[0]!.url,).toContain("/api/v1/harness/settings/profiles",);
    expect(calls[0]!.body,).toEqual({
      action: "add",
      name: "new-prof",
      changes: {
        flavor: "omp",
        transport: "acp",
        tiers: { good: { model: "claude-sonnet", capabilities: ["tools",], }, },
      },
    },);

    expect(hooks.views,).toEqual([VIEW,],);
    expect(actions.isFormOpen(),).toBe(false,);
  });

  it("edits a profile without resending transport", async () => {
    const calls = stubWrites(VIEW,);
    const { actions, } = makeActions();

    actions.handleInput("E", PROFILE,);
    actions.handleInput("\t", undefined,);
    for (const key of [..."gpt-5",]) { actions.handleInput(key, undefined,); }
    actions.handleInput("\r", undefined,);
    await settle();

    expect(calls[0]!.method,).toBe("PUT",);
    expect(calls[0]!.url,).toContain("/api/v1/harness/settings/profiles/omp-main",);
    expect(calls[0]!.body,).toEqual({
      action: "edit",
      name: "omp-main",
      changes: { flavor: "omp", tiers: { good: { model: "gpt-5", capabilities: ["tools",], }, }, },
    },);
  });

  it("keeps the form open and shows a server validation error verbatim", async () => {
    stubWrites({ error: "profile name is invalid", }, 400,);
    const { actions, hooks, } = makeActions();

    actions.handleInput("a", undefined,);
    for (const key of [..."bad",]) { actions.handleInput(key, undefined,); }
    actions.handleInput("\r", undefined,);
    await settle();

    expect(actions.isFormOpen(),).toBe(true,);
    expect(actions.render().join("\n",),).toContain("profile name is invalid",);
    expect(hooks.views,).toEqual([],);
  });

  it("cancel on Escape discards the form without a request", () => {
    const calls = stubWrites(VIEW,);
    const { actions, } = makeActions();

    actions.handleInput("a", undefined,);
    actions.handleInput("abc", undefined,);
    actions.handleInput("\x1b", undefined,);

    expect(actions.isFormOpen(),).toBe(false,);
    expect(calls.length,).toBe(0,);
  });

  it("requires confirmation before enabling dangerous repo access", () => {
    const { actions, } = makeActions();
    const view = { ...VIEW, repoAccessEnabled: false, };

    actions.toggleRepoAccess(view,);
    expect(actions.isConfirming(),).toBe(true,);
    expect(actions.repoAccessPatch(view,),).toBeUndefined();
    expect(actions.render().join("\n",),).toContain("DANGEROUS repo access",);

    actions.handleInput("y", undefined,);
    expect(actions.isConfirming(),).toBe(false,);
    expect(actions.repoAccessPatch(view,),).toBe(true,);
  });

  it("cancels repo-access enable on non-confirm key and disables immediately", () => {
    const { actions, } = makeActions();
    const enabledView = { ...VIEW, repoAccessEnabled: true, };
    const disabledView = { ...VIEW, repoAccessEnabled: false, };

    actions.toggleRepoAccess(disabledView,);
    actions.handleInput("n", undefined,);
    expect(actions.repoAccessPatch(disabledView,),).toBeUndefined();

    actions.toggleRepoAccess(enabledView,);
    expect(actions.isConfirming(),).toBe(false,);
    expect(actions.repoAccessPatch(enabledView,),).toBe(false,);
  });
});
