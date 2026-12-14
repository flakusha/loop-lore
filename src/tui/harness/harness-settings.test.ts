// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Harness settings pane: load/refusal plus SAFE local draft toggles for
 * enabled and per-profile ToS acknowledgement. No repoAccess/profile CRUD/BYOK.
 * Resource contract: the fetch seam is restored after every test; no ports,
 * no subprocess, no DB and no settings writes from this pane.
 */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import { setFetch, type SettingsProfile, type SettingsView, } from "./api";
import { formatSettingRow, HarnessSettings, } from "./harness-settings";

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

  it("renders draft enabled/ack state, repo access read-only, and hints", async () => {
    route(VIEW,);
    const settings = new HarnessSettings();
    await settings.load("tok",);
    const calls = route(VIEW,);
    const before = settings.getView();

    for (const key of ["a", "d", "x", "j", "k", "\r", "\n",]) {
      settings.handleInput(key,);
    }

    const rows = settings.render(80, true,).join("\n",);
    expect(rows,).toContain("Harness settings ←",);
    expect(rows,).toContain("[x] enabled: on  repo access: on (read-only)",);
    expect(rows,).toContain("[x] ack",);
    expect(rows,).toContain("[ ] ack",);
    expect(rows,).toContain("available omp 1.2",);
    expect(rows,).toContain("unavailable binary not found",);
    expect(rows,).toContain("[e] toggle enabled  [space] toggle ack  [s] save",);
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

  it("never includes repoAccessEnabled in patch", async () => {
    route(VIEW,);
    const settings = new HarnessSettings();
    await settings.load("tok",);
    settings.toggleEnabled();
    settings.toggleSelectedAck();

    const patch = settings.buildPatch();
    expect(Object.keys(patch,).sort(),).toEqual(["acknowledgements", "enabled",],);
    expect("repoAccessEnabled" in patch,).toBe(false,);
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
