// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Harness tab settings slice: load, row shaping, 403 and shape failures.
 * Same fetch seam as admin-harness.test.ts (globalThis.apiFetch + seeded
 * locale catalog), so a 403 renders the translated message.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { readFileSync, } from "node:fs";
import { join, } from "node:path";
import type { ApiFetchMock, } from "../tests/test-types";
import { SETTINGS_URL, } from "./admin-harness-detail";
import {
  HarnessProfileSettingsSchema,
  HarnessSandboxFileReadSchema,
  HarnessSettingsNullable,
  HarnessSettingsResponse,
} from "./admin-harness-schema";
import {
  applyHarnessSettings,
  applySettings,
  buildProfileRows,
  cancelHarnessProfileDelete,
  confirmHarnessAck,
  confirmHarnessProfileDelete,
  confirmHarnessRepoAccess,
  declineHarnessAck,
  declineHarnessRepoAccess,
  emptyHarnessSettingsState,
  type HarnessSettingsState as SettingsState,
  hasSubscriptionBacked,
  loadHarnessSettings,
  onHarnessRepoAccessToggle,
  onHarnessToggle,
  openHarnessProfileAdd,
  repoAccessAdminSlice,
  requestHarnessProfileDelete,
  saveHarnessProfileForm,
} from "./admin-harness-settings";
import { parseOr, } from "./validation";

const globalState = globalThis as unknown as {
  apiFetch?: ApiFetchMock;
  showToast?: (type: string, message: string,) => void;
};

const originalFetch = globalState.apiFetch;
const originalToast = globalState.showToast;
const localeHost = globalThis as unknown as { __localeStrings?: unknown };
const originalLocale = localeHost.__localeStrings;
let calls: string[] = [];
let handler: ApiFetchMock = async () => Response.json({},);

// `t()` resolves against the server-injected catalog; seed it from the real
// en.json so the usage badges render translated labels.
const EN = JSON.parse(
  readFileSync(join(import.meta.dir, "../../public/locales/en.json",), "utf8",),
) as Record<string, unknown>;

beforeEach(() => {
  calls = [];
  handler = async () => Response.json({},);
  globalState.apiFetch = (url, opts,) => {
    calls.push(url,);
    return handler(url, opts,);
  };

  globalState.showToast = () => {};
  localeHost.__localeStrings = EN;
},);

afterEach(() => {
  globalState.apiFetch = originalFetch;
  globalState.showToast = originalToast;
  localeHost.__localeStrings = originalLocale;
},);

/** Wire payload the endpoint returns for two configured profiles. */
const SETTINGS = {
  enabled: false,
  profiles: [
    {
      name: "omp-main",
      flavor: "omp",
      transport: "acp",
      usageClasses: ["api", "local",],
      subscriptionBacked: false,
      noteKey: "harness.tos.note.omp",
      tosGrayzoneAcknowledged: false,
      availability: { available: true, version: "omp 1.2.3", },
    },
    {
      name: "cc-sub",
      flavor: "claude-code",
      transport: "acp",
      usageClasses: ["subscription-backed", "api",],
      subscriptionBacked: true,
      noteKey: "harness.tos.note.claude-code",
      tosGrayzoneAcknowledged: true,
      availability: { available: false, reason: "loop-lore-no-such-binary not found on PATH", },
    },
  ],
};

describe("loadHarnessSettings", () => {
  test("fills enabled state and profile rows from the settings endpoint", async () => {
    handler = async (url,) => {
      if (url === "/api/v1/harness/settings") { return Response.json(SETTINGS,); }
      return new Response("", { status: 404, },);
    };

    const state = emptyHarnessSettingsState();
    await loadHarnessSettings(state,);

    expect(state.loadingHarnessSettings,).toBe(false,);
    expect(state.harnessSettingsError,).toBe("",);
    expect(state.harnessSettingsEnabled,).toBe(false,);
    expect(state.harnessRepoAccessEnabled,).toBe(false,);
    expect(state.harnessProfileRows,).toHaveLength(2,);

    const omp = state.harnessProfileRows[0];
    expect(omp?.name,).toBe("omp-main",);
    expect(omp?.usageBadges,).toEqual([
      { value: "api", label: "API", ungated: true, },
      { value: "local", label: "Local", ungated: true, },
    ],);

    expect(omp?.subscriptionBacked,).toBe(false,);
    expect(omp?.acknowledged,).toBe(false,);

    const cc = state.harnessProfileRows[1];
    expect(cc?.usageBadges,).toEqual([
      { value: "subscription-backed", label: "Subscription-backed", ungated: false, },
      { value: "api", label: "API", ungated: true, },
    ],);

    expect(cc?.acknowledged,).toBe(true,);
    expect(calls,).toEqual(["/api/v1/harness/settings",],);
  });

  test("a 403 is a rendered state, not a blank panel", async () => {
    handler = async () => Promise.reject(Object.assign(new Error("HTTP 403",), { status: 403, },),);
    const state = emptyHarnessSettingsState();
    await loadHarnessSettings(state,);

    expect(state.harnessSettingsError,).not.toBe("",);
    expect(state.harnessSettingsError,).not.toContain("harness.errorForbidden",);
    expect(state.harnessSettingsError.toLowerCase(),).toContain("permission",);
    expect(state.harnessProfileRows,).toEqual([],);
    expect(state.harnessSettingsEnabled,).toBe(false,);
  });

  test("a bad payload degrades to the settings error without throwing", async () => {
    handler = async () => Response.json({ enabled: "yes", profiles: "all", },);
    const state = emptyHarnessSettingsState();
    await loadHarnessSettings(state,);

    expect(state.harnessSettingsError,).not.toBe("",);
    expect(state.harnessProfileRows,).toEqual([],);
    expect(state.loadingHarnessSettings,).toBe(false,);
  });

  test("surfaces the canonical repo-access verdict as read-only state", async () => {
    handler = async () => Response.json({ ...SETTINGS, repoAccessEnabled: true, },);
    const state = emptyHarnessSettingsState();
    await loadHarnessSettings(state,);

    expect(state.harnessRepoAccessEnabled,).toBe(true,);
    expect(state.harnessSettingsEnabled,).toBe(false,);
    expect(state.harnessProfileRows,).toHaveLength(2,);
  });

  test("a failed reload clears a stale repo-access verdict", async () => {
    handler = async () => Response.json({ ...SETTINGS, repoAccessEnabled: true, },);
    const state = emptyHarnessSettingsState();
    await loadHarnessSettings(state,);
    expect(state.harnessRepoAccessEnabled,).toBe(true,);

    handler = async () => Promise.reject(Object.assign(new Error("HTTP 403",), { status: 403, },),);
    await loadHarnessSettings(state,);

    expect(state.harnessRepoAccessEnabled,).toBe(false,);
  });

  test("surfaces boot/runtime state and the restart requirement", async () => {
    handler = async () =>
      Response.json({
        ...SETTINGS,
        enabled: true,
        bootEnabled: false,
        runtimeComposed: false,
        restartRequired: true,
      },);

    const state = emptyHarnessSettingsState();
    await loadHarnessSettings(state,);

    expect(state.harnessSettingsEnabled,).toBe(true,);
    expect(state.harnessBootEnabled,).toBe(false,);
    expect(state.harnessRuntimeComposed,).toBe(false,);
    expect(state.harnessRestartRequired,).toBe(true,);
  });
});

describe("buildProfileRows", () => {
  test("marks local and api badges ungated, subscription-backed not", () => {
    const rows = buildProfileRows(SETTINGS.profiles as never,);
    expect(rows[0]?.usageBadges.every((b,) => b.ungated),).toBe(true,);
    expect(rows[1]?.usageBadges.filter((b,) => b.value === "subscription-backed")[0]?.ungated,)
      .toBe(false,);
  });

  test("carries the canonical availability verdict onto each row", () => {
    const rows = buildProfileRows(SETTINGS.profiles as never,);
    expect(rows[0]?.availability,).toEqual({ available: true, version: "omp 1.2.3", },);
    expect(rows[1]?.availability,).toEqual({
      available: false,
      reason: "loop-lore-no-such-binary not found on PATH",
    },);
  });

  test("settings contract: schema constants and the settings URL stay aligned", () => {
    expect(SETTINGS_URL,).toBe("/api/v1/harness/settings",);
    expect(HarnessProfileSettingsSchema.properties.name.type,).toBe("string",);
    expect(HarnessSettingsResponse.properties.enabled.type,).toBe("boolean",);
    // Nullable schema accepts the plain payload and null.
    expect(parseOr(HarnessSettingsNullable, SETTINGS, null, () => {},),).not.toBeNull();
    expect(parseOr(HarnessSettingsNullable, null, null, () => {},),).toBeNull();
  });

  test("sandbox file read schema accepts the wire body and rejects a wrong field type", () => {
    const fallback = { path: "", text: "", truncated: false, };
    expect(parseOr(HarnessSandboxFileReadSchema, { path: "a.txt", text: "hi", truncated: true, }, fallback,),)
      .toEqual({ path: "a.txt", text: "hi", truncated: true, },);

    expect(parseOr(HarnessSandboxFileReadSchema, { path: "a.txt", text: 1, truncated: true, }, fallback,),)
      .toEqual(fallback,);
  });

  test("applySettings rebuilds rows and hasSubscriptionBacked reflects the rows", () => {
    const state = emptyHarnessSettingsState();
    applySettings(state, SETTINGS as never,);
    expect(state.harnessProfileRows,).toHaveLength(2,);
    expect(hasSubscriptionBacked(state,),).toBe(true,);

    applySettings(state, { enabled: false, profiles: [SETTINGS.profiles[0]!,], } as never,);
    expect(hasSubscriptionBacked(state,),).toBe(false,);
  });

  test("applyHarnessSettings PUTs a direct patch and re-applies the view", async () => {
    const state = await loadedState();
    let seenBody: unknown = null;
    handler = async (_url, opts,) => {
      seenBody = JSON.parse(String(opts?.body ?? "{}",),);
      return Response.json(SETTINGS,);
    };

    await applyHarnessSettings(state, { acknowledgements: { "cc-sub": true, }, },);

    expect(seenBody,).toEqual({ acknowledgements: { "cc-sub": true, }, },);
    expect(state.harnessSettingsError,).toBe("",);
    expect(state.harnessProfileRows,).toHaveLength(2,);
  });
});

/** State pre-loaded with the two-profile SETTINGS fixture. */
async function loadedState(): Promise<SettingsState> {
  handler = async (url,) => {
    if (url === "/api/v1/harness/settings") { return Response.json(SETTINGS,); }
    return new Response("", { status: 404, },);
  };

  const state = emptyHarnessSettingsState();
  await loadHarnessSettings(state,);
  return state;
}

describe("enable toggle + ToS modal", () => {
  test("enabling with a subscription-backed profile opens the modal and applies nothing", async () => {
    const state = await loadedState();

    onHarnessToggle(state,);

    expect(state.harnessAckModalOpen,).toBe(true,);
    expect(state.harnessToggleIntent,).toBe(true,);
    expect(state.harnessSettingsEnabled,).toBe(false,);
    expect(calls,).toEqual(["/api/v1/harness/settings",],);
  });

  test("declining closes the modal, sends nothing, and leaves the toggle off", async () => {
    const state = await loadedState();
    onHarnessToggle(state,);

    declineHarnessAck(state,);

    expect(state.harnessAckModalOpen,).toBe(false,);
    expect(state.harnessSettingsEnabled,).toBe(false,);
    expect(state.harnessToggleIntent,).toBe(false,);
    expect(calls,).toEqual(["/api/v1/harness/settings",],);
  });

  test("declining while the modal is closed is a no-op (Escape guard)", async () => {
    const state = await loadedState();
    state.harnessSettingsEnabled = true;

    declineHarnessAck(state,);

    expect(state.harnessSettingsEnabled,).toBe(true,);
    expect(state.harnessAckModalOpen,).toBe(false,);
    expect(calls,).toEqual(["/api/v1/harness/settings",],);
  });

  test("confirming PUTs the enable flag plus acknowledgements for subscription-backed profiles only", async () => {
    const state = await loadedState();
    onHarnessToggle(state,);
    let seenBody: unknown = null;
    const acked = SETTINGS.profiles.map((p,) => ({ ...p, tosGrayzoneAcknowledged: p.subscriptionBacked, }));
    handler = async (_url, opts,) => {
      seenBody = JSON.parse(String(opts?.body ?? "{}",),);
      return Response.json({ ...SETTINGS, enabled: true, profiles: acked, },);
    };

    await confirmHarnessAck(state,);

    expect(seenBody,).toEqual({ enabled: true, acknowledgements: { "cc-sub": true, }, },);
    expect(state.harnessAckModalOpen,).toBe(false,);
    expect(state.harnessSettingsEnabled,).toBe(true,);
    expect(state.harnessProfileRows.find((r,) => r.name === "cc-sub")?.acknowledged,).toBe(true,);
    expect(state.harnessProfileRows.find((r,) => r.name === "omp-main")?.acknowledged,).toBe(false,);
  });

  test("re-confirming the same acknowledgement is idempotent (same PUT body)", async () => {
    const state = await loadedState();
    onHarnessToggle(state,);
    const bodies: unknown[] = [];
    const acked = SETTINGS.profiles.map((p,) => ({ ...p, tosGrayzoneAcknowledged: p.subscriptionBacked, }));
    handler = async (_url, opts,) => {
      bodies.push(JSON.parse(String(opts?.body ?? "{}",),),);
      return Response.json({ ...SETTINGS, enabled: true, profiles: acked, },);
    };

    await confirmHarnessAck(state,);
    state.harnessToggleIntent = true;
    state.harnessAckModalOpen = true;
    await confirmHarnessAck(state,);

    expect(bodies,).toEqual([
      { enabled: true, acknowledgements: { "cc-sub": true, }, },
      { enabled: true, acknowledgements: { "cc-sub": true, }, },
    ],);
  });

  test("disabling never opens the modal and PUTs enabled false", async () => {
    const state = await loadedState();
    state.harnessSettingsEnabled = true;
    let seenBody: unknown = null;
    handler = async (_url, opts,) => {
      seenBody = JSON.parse(String(opts?.body ?? "{}",),);
      return Response.json({ ...SETTINGS, enabled: false, },);
    };

    await onHarnessToggle(state,);

    expect(state.harnessAckModalOpen,).toBe(false,);
    expect(seenBody,).toEqual({ enabled: false, },);
    expect(state.harnessSettingsEnabled,).toBe(false,);
  });

  test("an all-local/API setup enables directly without a modal", async () => {
    handler = async () => Response.json({ ...SETTINGS, profiles: [SETTINGS.profiles[0] as never,], },);
    const state = emptyHarnessSettingsState();
    await loadHarnessSettings(state,);
    let seenBody: unknown = null;
    handler = async (_url, opts,) => {
      seenBody = JSON.parse(String(opts?.body ?? "{}",),);
      return Response.json({ ...SETTINGS, enabled: true, profiles: [SETTINGS.profiles[0] as never,], },);
    };

    await onHarnessToggle(state,);

    expect(state.harnessAckModalOpen,).toBe(false,);
    expect(seenBody,).toEqual({ enabled: true, },);
    expect(state.harnessSettingsEnabled,).toBe(true,);
  });

  test("enabling without a composed runtime keeps the restart warning state", async () => {
    handler = async () => Response.json({ ...SETTINGS, profiles: [SETTINGS.profiles[0] as never,], },);
    const state = emptyHarnessSettingsState();
    await loadHarnessSettings(state,);
    handler = async () =>
      Response.json({
        ...SETTINGS,
        enabled: true,
        bootEnabled: false,
        runtimeComposed: false,
        restartRequired: true,
        profiles: [SETTINGS.profiles[0] as never,],
      },);

    await onHarnessToggle(state,);

    expect(state.harnessSettingsEnabled,).toBe(true,);
    expect(state.harnessRestartRequired,).toBe(true,);
  });

  test("a failed save surfaces the error and leaves the toggle off", async () => {
    const state = await loadedState();
    onHarnessToggle(state,);
    handler = async () => Promise.reject(Object.assign(new Error("HTTP 500",), { status: 500, },),);

    await confirmHarnessAck(state,);

    expect(state.harnessSettingsError,).not.toBe("",);
    expect(state.harnessSettingsEnabled,).toBe(false,);
  });
});

describe("ack modal focus trap", () => {
  interface FakeFocusable {
    focusCalls: number;
    focus: () => void;
    addEventListener: () => void;
    removeEventListener: () => void;
    contains: () => boolean;
    querySelectorAll: () => FakeFocusable[];
    querySelector: () => FakeFocusable | null;
  }

  function fakeFocusable(): FakeFocusable {
    return {
      focusCalls: 0,
      focus() {
        this.focusCalls += 1;
      },
      addEventListener() {},
      removeEventListener() {},
      contains() {
        return true;
      },
      querySelectorAll() {
        return [];
      },
      querySelector() {
        return null;
      },
    };
  }

  /** Minimal document seam for a modal: two buttons plus the opener. */
  function installFakeAckDocument(
    modalTestId = "harness-ack-modal",
    declineTestId = "harness-ack-decline",
  ) {
    const decline = fakeFocusable();
    const confirm = fakeFocusable();
    const opener = fakeFocusable();
    let keydown: unknown = null;
    const modal = {
      addEventListener(_type: string, listener: unknown,) {
        keydown = listener;
      },
      removeEventListener(_type: string, listener: unknown,) {
        if (keydown === listener) { keydown = null; }
      },
      contains() {
        return true;
      },
      querySelectorAll() {
        return [decline, confirm,];
      },
      querySelector(selector: string,) {
        return selector.includes(declineTestId,) ? decline : null;
      },
    };

    const fakeDocument = {
      activeElement: opener,
      querySelector(selector: string,) {
        return selector.includes(modalTestId,) ? modal : null;
      },
    };

    const globals = globalThis as unknown as { document?: unknown };
    const original = globals.document;
    globals.document = fakeDocument;

    return {
      decline,
      opener,
      trapped: () => keydown !== null,
      restore: () => {
        globals.document = original;
      },
    };
  }

  async function nextTick(): Promise<void> {
    await new Promise((resolve,) => setTimeout(resolve, 0,));
  }

  test("opening traps focus on the decline button and declining restores the opener", async () => {
    const dom = installFakeAckDocument();
    try {
      const state = await loadedState();
      onHarnessToggle(state,);
      await nextTick();

      expect(dom.trapped(),).toBe(true,);
      expect(dom.decline.focusCalls,).toBe(1,);

      declineHarnessAck(state,);

      expect(dom.trapped(),).toBe(false,);
      expect(dom.opener.focusCalls,).toBe(1,);
      expect(state.harnessAckModalOpen,).toBe(false,);
    } finally {
      dom.restore();
    }
  });

  test("confirming releases the trap and restores focus", async () => {
    const dom = installFakeAckDocument();
    try {
      const state = await loadedState();
      onHarnessToggle(state,);
      await nextTick();
      handler = async () => Response.json({ ...SETTINGS, enabled: true, },);

      await confirmHarnessAck(state,);

      expect(dom.trapped(),).toBe(false,);
      expect(dom.opener.focusCalls,).toBe(1,);
      expect(state.harnessAckModalOpen,).toBe(false,);
    } finally {
      dom.restore();
    }
  });

  test("closing before the deferred focus install does not re-trap", async () => {
    const dom = installFakeAckDocument();
    try {
      const state = await loadedState();
      onHarnessToggle(state,);
      declineHarnessAck(state,);
      await nextTick();

      expect(dom.trapped(),).toBe(false,);
      expect(dom.decline.focusCalls,).toBe(0,);
    } finally {
      dom.restore();
    }
  });

  test("repo-access modal traps focus and declining restores the opener", async () => {
    const dom = installFakeAckDocument("harness-repo-access-modal", "harness-repo-access-cancel",);
    try {
      const state = await loadedState();
      await onHarnessRepoAccessToggle(state,);
      await nextTick();

      expect(dom.trapped(),).toBe(true,);
      expect(dom.decline.focusCalls,).toBe(1,);

      declineHarnessRepoAccess(state,);

      expect(dom.trapped(),).toBe(false,);
      expect(dom.opener.focusCalls,).toBe(1,);
      expect(state.harnessRepoAccessModalOpen,).toBe(false,);
    } finally {
      dom.restore();
    }
  });
});

describe("repo-access toggle confirmation modal", () => {
  test("toggling opens the modal and applies nothing", async () => {
    const state = await loadedState();

    await onHarnessRepoAccessToggle(state,);

    expect(state.harnessRepoAccessModalOpen,).toBe(true,);
    expect(state.harnessRepoAccessIntent,).toBe(true,);
    expect(state.harnessRepoAccessEnabled,).toBe(false,);
    expect(calls,).toEqual(["/api/v1/harness/settings",],);
  });

  test("cancelling closes the modal, sends nothing, and leaves the state unchanged", async () => {
    const state = await loadedState();
    await onHarnessRepoAccessToggle(state,);

    declineHarnessRepoAccess(state,);

    expect(state.harnessRepoAccessModalOpen,).toBe(false,);
    expect(state.harnessRepoAccessIntent,).toBe(false,);
    expect(state.harnessRepoAccessEnabled,).toBe(false,);
    expect(calls,).toEqual(["/api/v1/harness/settings",],);
  });

  test("confirming PUTs repoAccessEnabled and read-back updates the display", async () => {
    const state = await loadedState();
    await onHarnessRepoAccessToggle(state,);
    let seenBody: unknown = null;
    let seenMethod = "";
    handler = async (_url, opts,) => {
      seenMethod = opts?.method ?? "";
      seenBody = JSON.parse(String(opts?.body ?? "{}",),);
      return Response.json({ ...SETTINGS, repoAccessEnabled: true, },);
    };

    await confirmHarnessRepoAccess(state,);

    expect(seenMethod,).toBe("PUT",);
    expect(seenBody,).toEqual({ repoAccessEnabled: true, },);
    expect(state.harnessRepoAccessModalOpen,).toBe(false,);
    expect(state.harnessRepoAccessEnabled,).toBe(true,);
    expect(state.harnessSettingsError,).toBe("",);
  });

  test("disabling also requires confirmation and PUTs false", async () => {
    handler = async () => Response.json({ ...SETTINGS, repoAccessEnabled: true, },);
    const state = emptyHarnessSettingsState();
    await loadHarnessSettings(state,);
    let seenBody: unknown = null;
    handler = async (_url, opts,) => {
      seenBody = JSON.parse(String(opts?.body ?? "{}",),);
      return Response.json({ ...SETTINGS, repoAccessEnabled: false, },);
    };

    await onHarnessRepoAccessToggle(state,);
    expect(state.harnessRepoAccessModalOpen,).toBe(true,);
    expect(state.harnessRepoAccessIntent,).toBe(false,);

    await confirmHarnessRepoAccess(state,);

    expect(seenBody,).toEqual({ repoAccessEnabled: false, },);
    expect(state.harnessRepoAccessEnabled,).toBe(false,);
  });

  test("a failed save surfaces the error and leaves repo access unchanged", async () => {
    handler = async () => Response.json({ ...SETTINGS, repoAccessEnabled: true, },);
    const state = emptyHarnessSettingsState();
    await loadHarnessSettings(state,);
    await onHarnessRepoAccessToggle(state,);
    handler = async () => Promise.reject(Object.assign(new Error("HTTP 500",), { status: 500, },),);

    await confirmHarnessRepoAccess(state,);

    expect(state.harnessSettingsError,).not.toBe("",);
    expect(state.harnessRepoAccessEnabled,).toBe(true,);
    expect(state.harnessRepoAccessModalOpen,).toBe(false,);
  });

  test("admin slice wrappers drive the confirmation flow", async () => {
    const base = await loadedState();
    const state = { ...base, ...repoAccessAdminSlice, };
    handler = async () => Response.json({ ...SETTINGS, repoAccessEnabled: true, },);

    await state.toggleHarnessRepoAccess();
    expect(state.harnessRepoAccessModalOpen,).toBe(true,);
    await state.confirmHarnessRepoAccess();
    expect(state.harnessRepoAccessEnabled,).toBe(true,);

    await state.toggleHarnessRepoAccess();
    state.declineHarnessRepoAccess();
    expect(state.harnessRepoAccessModalOpen,).toBe(false,);
    expect(state.harnessRepoAccessEnabled,).toBe(true,);
  });
});

describe("profile CRUD form", () => {
  test("adds a draft with redacted fields only", async () => {
    const state = emptyHarnessSettingsState();
    let seenBody = "";
    handler = async (url, opts,) => {
      expect(url,).toBe(`${SETTINGS_URL}/profiles`,);
      expect(opts?.method,).toBe("POST",);
      seenBody = String(opts?.body ?? "",);
      return Response.json(SETTINGS,);
    };

    openHarnessProfileAdd(state,);
    state.harnessProfileFormName = "draft";
    state.harnessProfileFormFlavor = "omp";
    state.harnessProfileFormModel = "provider/model";
    await saveHarnessProfileForm(state,);

    expect(seenBody,).toContain("provider/model",);
    expect(seenBody,).not.toContain("command",);
    expect(seenBody,).not.toContain("env",);
    expect(state.harnessProfileFormOpen,).toBe(false,);
    expect(calls,).toEqual([`${SETTINGS_URL}/profiles`,],);
  });

  test("delete sends nothing until the explicit confirmation", async () => {
    const state = emptyHarnessSettingsState();
    applySettings(state, SETTINGS as never,);
    handler = async (url, opts,) => {
      expect(url,).toBe(`${SETTINGS_URL}/profiles/omp-main`,);
      expect(opts?.method,).toBe("DELETE",);
      return Response.json(SETTINGS,);
    };

    requestHarnessProfileDelete(state, "omp-main",);
    expect(state.harnessProfileDeleteName,).toBe("omp-main",);
    expect(calls,).toEqual([],);

    cancelHarnessProfileDelete(state,);
    expect(state.harnessProfileDeleteName,).toBe("",);
    expect(calls,).toEqual([],);

    requestHarnessProfileDelete(state, "omp-main",);
    await confirmHarnessProfileDelete(state,);
    expect(calls,).toEqual([`${SETTINGS_URL}/profiles/omp-main`,],);
    expect(state.harnessProfileDeleteName,).toBe("",);
  });
});
