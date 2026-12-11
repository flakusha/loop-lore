// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Read-only harness settings pane: load, refusal, rendered state, escaping.
 * Resource contract: the fetch seam is restored after every test; no ports,
 * no subprocess, no DB and no settings writes (the pane has no write keys).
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

  it("renders effective state and profiles with no keys or posts", async () => {
    route(VIEW,);
    const settings = new HarnessSettings();
    await settings.load("tok",);
    const calls = route(VIEW,);
    const before = settings.getView();

    for (const key of ["a", "d", "x", "e", "\r", "\n", "j", "k",]) {
      settings.handleInput(key,);
    }

    const rows = settings.render(60, true,).join("\n",);
    expect(rows,).toContain("Harness settings ←",);
    expect(rows,).toContain("enabled: on  repo access: on",);
    expect(rows,).toContain("acknowledged",);
    expect(rows,).toContain("unacknowledged",);
    expect(rows,).toContain("available omp 1.2",);
    expect(rows,).toContain("unavailable binary not found",);
    expect(rows,).toContain("[Tab] switch list",);
    expect(calls,).toEqual([],);
    expect(settings.getView(),).toBe(before,);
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
