// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Harness settings pane: load/refusal plus local draft toggles for enabled,
 * per-profile ToS acknowledgement and repo access, the profile CRUD the
 * backend serves (enable toggle, confirmed delete) and the metrics scrape.
 * No BYOK fields. Resource contract: the fetch seam (and any global fetch
 * stub) is restored after every test; no ports, no subprocess and no DB.
 */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import { setFetch, type SettingsProfile, type SettingsView, } from "./api";
import { formatSettingRow, } from "./display";
import { HarnessSettings, } from "./harness-settings";

const LIVE: SettingsProfile = {
  name: "omp-main",
  flavor: "omp",
  transport: "acp",
  usageClasses: [],
  subscriptionBacked: true,
  noteKey: "harness.tos.note.omp",
  tosGrayzoneAcknowledged: true,
  availability: { available: true, version: "omp 1.2", },
};

const BROKEN: SettingsProfile = {
  name: "codex",
  flavor: "codex",
  transport: "acp",
  usageClasses: [],
  subscriptionBacked: false,
  noteKey: "harness.tos.note.codex",
  tosGrayzoneAcknowledged: false,
  restriction: "coding-plan-restricted",
  nonprogrammingTosAcknowledged: false,
  tosUses: [
    { use: "chat", verdict: "unknown", acknowledged: false, ackKey: "1:codex:chat", },
    { use: "agentic-tool-use", verdict: "allowed", acknowledged: true, ackKey: "1:codex:agentic-tool-use", },
  ],
  availability: { available: false, reason: "binary not found", },
};

const VIEW: SettingsView = {
  enabled: true,
  repoAccessEnabled: true,
  profiles: [LIVE, BROKEN,],
};

interface Call {
  path: string;
  method: string;
}

/** Answer settings GETs from the fixture, recording path and method. */
function route(body: unknown,): Call[] {
  const calls: Call[] = [];
  const fetchStub = async (url: string, opts?: SafeFetchOptions,) => {
    calls.push({ path: new URL(url,).pathname, method: opts?.method ?? "GET", },);

    return { ok: true, data: body, status: 200, headers: new Headers(), } as FetchResult<unknown>;
  };

  setFetch(fetchStub as Parameters<typeof setFetch>[0],);
  return calls;
}

/** A fetch stub that refuses every settings read. */
function refuse(): void {
  const fetchStub = async () =>
    ({
      ok: false,
      error: new Error("forbidden",),
      status: 403,
      headers: new Headers(),
    }) as FetchResult<unknown>;

  setFetch(fetchStub as Parameters<typeof setFetch>[0],);
}

afterEach(() => {
  setFetch(safeFetch,);
},);

describe("HarnessSettings", () => {
  it("loads the canonical endpoint and keeps the settings view", async () => {
    const calls = route(VIEW,);
    const settings = new HarnessSettings();

    await settings.load("tok",);

    expect(calls[0],).toEqual({ path: "/api/v1/harness/settings", method: "GET", },);
    expect(settings.getView(),).toEqual(VIEW,);
  });

  it("reports a refusal as no view with an error message", async () => {
    refuse();
    const settings = new HarnessSettings();

    await settings.load("tok",);

    expect(settings.getView(),).toBeNull();
    expect(settings.loadError(),).toBe("admin only",);
    expect(settings.render(60, true,),).toEqual([],);
  });

  it("renders draft enabled/ack state, repo access, and hints", async () => {
    route(VIEW,);
    const settings = new HarnessSettings();
    await settings.load("tok",);
    const calls = route(VIEW,);
    const before = settings.getView();

    for (const key of ["z", "d", "x", "j", "k", "\r", "\n",]) {
      settings.handleInput(key,);
    }

    const rows = settings.render(80, true,).join("\n",);
    expect(rows,).toContain("Harness settings ←",);
    expect(rows,).toContain("[x] enabled: on  repo access: on",);
    expect(rows,).toContain("[x] ack",);
    expect(rows,).toContain("[ ] ack",);
    expect(rows,).toContain("available omp 1.2",);
    expect(rows,).toContain("unavailable binary not found",);
    expect(rows,).toContain(
      "[e] enable [r] repo access [space] ack [n] ack use [[]/[]] use [a] add [E] edit [d] delete [t] profile on/off [m] metrics [s] save [Tab] switch",
    );

    expect(calls,).toEqual([],);
    expect(settings.getView(),).toBe(before,);
  });

  it("toggles enabled in local draft and builds safe patch only", async () => {
    route(VIEW,);
    const settings = new HarnessSettings();
    await settings.load("tok",);

    settings.toggleEnabled();

    expect(settings.hasPendingChanges(),).toBe(true,);
    expect(settings.buildPatch(),).toEqual({ enabled: false, },);
    const rows = settings.render(80, true,).join("\n",);
    expect(rows,).toContain("[ ] enabled",);
    expect(rows,).toContain("[unsaved]",);
  });

  it("toggles selected profile ack in local draft and builds ack patch", async () => {
    route(VIEW,);
    const settings = new HarnessSettings();
    await settings.load("tok",);

    settings.handleInput("\x1b[B",); // select codex (second row)
    settings.toggleSelectedAck();

    expect(settings.hasPendingChanges(),).toBe(true,);
    expect(settings.buildPatch(),).toEqual({ acknowledgements: { codex: true, }, },);
    const rows = settings.render(80, true,).join("\n",);
    expect(rows,).toContain("[x] ack (acknowledged)  unavailable binary not found",);
    expect(rows,).not.toContain("repoAccessEnabled",);
  });

  it("n toggles the non-programming ack only for a restricted profile", async () => {
    route(VIEW,);
    const settings = new HarnessSettings();
    await settings.load("tok",);

    settings.handleInput("n",); // omp-main carries no restriction: no-op
    expect(settings.buildPatch(),).toEqual({},);

    settings.handleInput("\x1b[B",); // select codex (restricted)
    settings.handleInput("n",);

    expect(settings.hasPendingChanges(),).toBe(true,);
    expect(settings.buildPatch(),).toEqual({ nonprogrammingAcknowledgements: { "1:codex:chat": true, }, },);
    expect(settings.render(80, true,).join("\n",),).toContain("chat[x]",);

    settings.handleInput("]",); // move to the allowed use
    settings.handleInput("n",); // allowed uses are never ackable: no-op
    expect(settings.buildPatch(),).toEqual({ nonprogrammingAcknowledgements: { "1:codex:chat": true, }, },);
  });

  it("includes repoAccessEnabled only after the repo-access draft changes", async () => {
    route(VIEW,);
    const settings = new HarnessSettings();
    await settings.load("tok",);
    settings.toggleEnabled();
    settings.toggleSelectedAck();

    expect(Object.keys(settings.buildPatch(),).sort(),).toEqual(["acknowledgements", "enabled",],);

    settings.handleInput("r",);

    expect(settings.buildPatch().repoAccessEnabled,).toBe(false,);
    expect(settings.render(80, true,).join("\n",),).toContain("repo access: off",);
  });

  it("y after d deletes the selected profile through the CRUD route", async () => {
    route(VIEW,);
    const settings = new HarnessSettings();
    await settings.load("tok",);

    const realFetch = globalThis.fetch;
    const calls: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit,) => {
      calls.push(`${init?.method ?? "GET"} ${new URL(String(input,),).pathname}`,);
      return new Response(JSON.stringify(VIEW,), { status: 200, },);
    }) as unknown as typeof fetch;

    try {
      settings.handleInput("d",);
      expect(calls,).toEqual([],);
      expect(settings.render(80, true,).join("\n",),).toContain("Delete profile omp-main? y: confirm | n: cancel",);
      settings.handleInput("y",);
      await new Promise((resolve,) => setTimeout(resolve, 0,));
    } finally {
      globalThis.fetch = realFetch;
    }

    expect(calls,).toEqual(["DELETE /api/v1/harness/settings/profiles/omp-main",],);
  });

  it("m scrapes the metrics text and renders its first sample lines", async () => {
    route(VIEW,);
    const settings = new HarnessSettings();
    await settings.load("tok",);

    const urls: string[] = [];
    setFetch(<T,>(url: string,): Promise<FetchResult<T>> => {
      urls.push(url,);
      return Promise.resolve({
        ok: true,
        data: "# HELP x\n# TYPE x gauge\nloop_lore_harness_runs_total 3\nloop_lore_harness_errors_total 0\n" as T,
        status: 200,
        headers: new Headers(),
      },);
    },);

    settings.handleInput("m",);
    await new Promise((resolve,) => setTimeout(resolve, 0,));

    expect(urls[0],).toContain("/api/v1/harness/metrics",);
    const rows = settings.render(80, true,).join("\n",);
    expect(rows,).toContain("loop_lore_harness_runs_total 3",);
    expect(rows,).not.toContain("# HELP",);
  });

  it("requires a y-confirm before save and cancel keeps the draft", async () => {
    route(VIEW,);
    const settings = new HarnessSettings();
    await settings.load("tok",);

    expect(settings.beginSaveConfirm(),).toBe(false,);

    settings.toggleEnabled();
    expect(settings.beginSaveConfirm(),).toBe(true,);
    expect(settings.awaitingSaveConfirm(),).toBe(true,);
    expect(settings.render(80, true,).join("\n",),).toContain("Save settings? y: confirm | n: cancel",);

    settings.cancelSaveConfirm();
    expect(settings.awaitingSaveConfirm(),).toBe(false,);
    expect(settings.hasPendingChanges(),).toBe(true,);
  });

  it("names subscription-backed profiles in the ToS save confirmation", async () => {
    route({ ...VIEW, profiles: [{ ...LIVE, tosGrayzoneAcknowledged: false, }, BROKEN,], },);
    const settings = new HarnessSettings();
    await settings.load("tok",);

    settings.toggleSelectedAck();
    expect(settings.beginSaveConfirm(),).toBe(true,);
    expect(settings.render(80, true,).join("\n",),).toContain("Acknowledge ToS for omp-main? y: confirm | n: cancel",);

    settings.cancelSaveConfirm();
    expect(settings.buildPatch(),).toEqual({ acknowledgements: { "omp-main": true, }, },);
  });

  it("markSaved applies server view and clears dirty/save state", async () => {
    route(VIEW,);
    const settings = new HarnessSettings();
    await settings.load("tok",);
    settings.toggleEnabled();
    settings.setSaving(true,);
    settings.setSaveError("boom",);

    const saved: SettingsView = {
      ...VIEW,
      enabled: false,
      profiles: [LIVE, { ...BROKEN, tosGrayzoneAcknowledged: true, },],
    };

    settings.markSaved(saved,);

    expect(settings.saving(),).toBe(false,);
    expect(settings.hasPendingChanges(),).toBe(false,);
    expect(settings.getView(),).toEqual(saved,);
    const rows = settings.render(80, true,).join("\n",);
    expect(rows,).toContain("[ ] enabled",);
    expect(rows,).not.toContain("[unsaved]",);
    expect(rows,).not.toContain("Save failed",);
  });

  it("shows saving and save error state", async () => {
    route(VIEW,);
    const settings = new HarnessSettings();
    await settings.load("tok",);

    settings.setSaving(true,);
    expect(settings.render(80, true,).join("\n",),).toContain("Saving...",);

    settings.setSaving(false,);
    settings.setSaveError("nope",);
    expect(settings.render(80, true,).join("\n",),).toContain("Save failed: nope",);
  });

  it("shows repo access as unknown when the wire omits it", async () => {
    route({ ...VIEW, repoAccessEnabled: undefined, },);
    const settings = new HarnessSettings();

    await settings.load("tok",);

    expect(settings.render(60, false,).join("\n",),).toContain("repo access: unknown",);
  });

  it("escapes braces from the wire body in a row", () => {
    const line = formatSettingRow({
      ...BROKEN,
      name: "{evil}",
      flavor: "{flav}",
      availability: { available: false, reason: "{reason}", },
    },);

    expect(line,).toContain("{open}evil{close}",);
    expect(line,).toContain("{open}flav{close}",);
    expect(line,).toContain("{open}reason{close}",);
    expect(line,).not.toContain("{evil}",);
  });
});
