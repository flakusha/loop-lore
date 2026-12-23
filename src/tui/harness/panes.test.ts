// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * PANE_HINTS regression: the settings header hint must advertise every key
 * the settings handlers actually consume, each exactly once, so the header
 * (panes.ts) cannot drift from the pane's own inline hint or from the
 * action controller. Implemented settings keys, by handler site:
 * `e` index.ts settings dispatch (toggleEnabled draft), `space` index.ts
 * (toggleSelectedAck), `s` index.ts (beginSaveConfirm), `r`
 * harness-settings.ts handleInput (toggleRepoAccess), `d`/`t`/`m`
 * settings-actions.ts handleInput (delete / profile toggle / metrics),
 * `Tab` index.ts pane cycling. Transient `y`/`n` confirm keys are
 * prompted inline by the confirm states themselves and are not header
 * keys. Resource contract: the fetch seam is restored after every test;
 * no ports, no subprocess and no DB.
 */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, } from "../../utils/safe-fetch/types";
import { setFetch, type SettingsProfile, type SettingsView, } from "./api";
import { HarnessSettings, } from "./harness-settings";
import { PANE_HINTS, } from "./panes";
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

/** Bracketed key tokens of a hint string, in order. */
function hintKeys(hint: string,): string[] {
  const keys: string[] = [];
  for (const match of hint.matchAll(/\[(.+?)\]/g,)) {
    keys.push(match[1]!,);
  }

  return keys;
}

/** Stub the fetch seam: metrics text for the scrape, the view otherwise. */
function stubOk(): void {
  const fetchStub = async (url: string,) =>
    ({
      ok: true,
      data: url.includes("/metrics",) ? "runs_total 3" : VIEW,
      status: 200,
      headers: new Headers(),
    }) as FetchResult<unknown>;

  setFetch(fetchStub as Parameters<typeof setFetch>[0],);
}

/** One macrotask lets fired-and-forgotten action fetches settle. */
function settle(): Promise<void> {
  const { promise, resolve, } = Promise.withResolvers<void>();
  setTimeout(resolve, 0,);
  return promise;
}

afterEach(() => {
  setFetch(safeFetch,);
},);

describe("settings pane hint", () => {
  it("lists every implemented settings key exactly once", () => {
    expect(hintKeys(PANE_HINTS.settings,),).toEqual([
      "e",
      "r",
      "space",
      "n",
      "[",
      "]",
      "a",
      "E",
      "d",
      "t",
      "m",
      "s",
      "Tab",
    ],);
  });

  it("advertises every key HarnessSettingsActions consumes", async () => {
    stubOk();
    const hinted = hintKeys(PANE_HINTS.settings,);
    const consumed: string[] = [];
    // Probe behaviorally (fresh controller per key so the delete-confirm
    // state cannot leak between keys): a handler added to
    // settings-actions.ts is discovered here and fails the hint check
    // below until the header hint is updated to advertise it.
    for (const key of "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ") {
      const actions = new HarnessSettingsActions({
        requestRender: () => {
          /* probe only */
        },
        onView: () => {
          /* probe only */
        },
        onError: () => {
          /* probe only */
        },
      },);

      if (actions.handleInput(key, PROFILE,)) {
        consumed.push(key,);
      }
    }

    await settle();

    expect(consumed,).toContain("d",);
    expect(consumed,).toContain("t",);
    expect(consumed,).toContain("m",);
    for (const key of consumed) {
      expect(hinted,).toContain(key,);
    }
  });

  it("matches the settings pane's own inline focused hint", async () => {
    stubOk();
    const settings = new HarnessSettings();
    await settings.load("tok",);

    const rows = settings.render(80, true,);
    const inline = rows.find((row,) => row.includes("[e] enable",));
    expect(inline,).toBeDefined();
    expect(hintKeys(PANE_HINTS.settings,).sort(),).toEqual(hintKeys(inline!,).sort(),);
  });
});
