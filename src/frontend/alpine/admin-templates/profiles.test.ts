import "../i18n.test-helper";
import { afterEach, beforeEach, expect, mock, test, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../../test-utils/isolate-only";
import { profiles, } from "./profiles";
import type { ProfileDetail, } from "./types";

import type { ApiFetchMock, } from "../../tests/test-types";

const globalState = globalThis as unknown as {
  showToast?: (type: string, message: string,) => void;
};

const originalToast = globalState.showToast;
let calls: { url: string; opts: RequestInit }[] = [];
let handler: ApiFetchMock = async () => Response.json({},);
let toasts: { type: string; message: string }[] = [];

// ISOLATED-only: mock.module is process-global and poisons later files'
// `../htmx` imports without --isolate (cross-file contamination).
if (ISOLATED) {
  mock.module("../htmx", () => ({
    apiFetch: async (url: string, opts?: RequestInit,) => {
      calls.push({ url, opts: opts ?? {}, },);
      const res = await handler(url, opts,);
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

beforeEach(() => {
  calls = [];
  toasts = [];
  handler = async () => Response.json({},);
  globalState.showToast = (type, message,) => {
    toasts.push({ type, message, },);
  };
},);

afterEach(() => {
  globalState.showToast = originalToast;
  calls = [];
},);

const listPayload = {
  profiles: [],
  defaultProfileId: "flux",
  builtinCount: 3,
  customCount: 4,
};

function resetProfileState(): void {
  profiles.templateProfiles = [];
  profiles.defaultProfileId = "sdxl";
  profiles.builtinCount = 0;
  profiles.customCount = 0;
  profiles.loadingTemplates = false;
  profiles.templatesError = "";
  profiles.selectedProfile = null;
  profiles.selectedProfileId = "";
  profiles.selectedProfileError = "";
  profiles.showCreateModal = false;
  profiles.newProfile = { id: "", name: "", families: "", promptFormat: "tags", maxTokenHint: 150, };
}

afterEach(() => {
  resetProfileState();
},);

describeOrSkip("adminTemplates.profiles.loadTemplates", () => {
  test("loads and stores the parsed list", async () => {
    handler = async () => Response.json(listPayload,);
    await profiles.loadTemplates();
    expect(calls[0]!.url,).toBe("/api/v1/admin/templates",);
    expect(profiles.templateProfiles,).toEqual([],);
    expect(profiles.defaultProfileId,).toBe("flux",);
    expect(profiles.builtinCount,).toBe(3,);
    expect(profiles.customCount,).toBe(4,);
    expect(profiles.loadingTemplates,).toBe(false,);
  });

  test("falls back to defaults when the payload violates the schema", async () => {
    handler = async () => Response.json({ profiles: "nope", },);
    await profiles.loadTemplates();
    expect(profiles.defaultProfileId,).toBe("sdxl",);
    expect(profiles.builtinCount,).toBe(0,);
    expect(profiles.customCount,).toBe(0,);
    expect(profiles.loadingTemplates,).toBe(false,);
  });

  test("sets a visible error on non-ok responses and network errors, cleared on retry", async () => {
    handler = async () => Response.json({ error: "templates unavailable", }, { status: 503, },);
    await profiles.loadTemplates();
    expect(profiles.defaultProfileId,).toBe("sdxl",);
    expect(profiles.templatesError,).toBe("templates unavailable",);
    handler = async () => {
      throw new Error("offline",);
    };

    await profiles.loadTemplates();
    expect(profiles.loadingTemplates,).toBe(false,);
    expect(profiles.templatesError,).toBe("Failed to load",);

    handler = async () => Response.json(listPayload,);
    await profiles.loadTemplates();
    expect(profiles.templatesError,).toBe("",);
    expect(profiles.defaultProfileId,).toBe("flux",);
  });

  test("discards a stale response that resolves after a newer load", async () => {
    const firstResponse = Promise.withResolvers<Response>();
    let n = 0;
    handler = () => {
      n++;
      if (n === 1) { return firstResponse.promise; }
      return Promise.resolve(Response.json(listPayload,),);
    };

    const first = profiles.loadTemplates();
    await profiles.loadTemplates();
    firstResponse.resolve(
      Response.json({ profiles: [], defaultProfileId: "stale", builtinCount: 9, customCount: 9, },),
    );

    await first;
    expect(profiles.defaultProfileId,).toBe("flux",);
    expect(profiles.builtinCount,).toBe(3,);
    expect(profiles.loadingTemplates,).toBe(false,);
  });
},);

describeOrSkip("adminTemplates.profiles.selectProfile / clearSelection", () => {
  test("stores the fetched profile detail", async () => {
    handler = async () => Response.json({ id: "p1", name: "Profile One", templates: {}, },);
    await profiles.selectProfile("p1",);
    expect(calls[0]!.url,).toBe("/api/v1/admin/templates/p1",);
    expect(profiles.selectedProfile,).toEqual({ id: "p1", name: "Profile One", templates: {}, } as never,);
  });

  test("surfaces the server reason on failure and keeps the prior selection", async () => {
    profiles.selectedProfile = { id: "keep", name: "Keep", templates: {}, } as unknown as ProfileDetail;
    handler = async () => Response.json({ error: "profile locked", }, { status: 404, },);
    await profiles.selectProfile("p2",);
    expect(profiles.selectedProfile!.id,).toBe("keep",);
    expect(profiles.selectedProfileError,).toBe("profile locked",);
    handler = async () => {
      throw new Error("offline",);
    };

    await profiles.selectProfile("p2",);
    expect(profiles.selectedProfile!.id,).toBe("keep",);
    expect(profiles.selectedProfileError,).toBe("Failed to load",);
  });

  test("ignores a stale profile response that resolves after a newer selection", async () => {
    const firstResponse = Promise.withResolvers<Response>();
    let n = 0;
    handler = () => {
      n++;
      if (n === 1) { return firstResponse.promise; }
      return Promise.resolve(Response.json({ id: "p2", name: "Profile Two", templates: {}, },),);
    };

    profiles.selectedProfileError = "old error";
    const first = profiles.selectProfile("p1",);
    await profiles.selectProfile("p2",);
    firstResponse.resolve(Response.json({ id: "p1", name: "Profile One", templates: {}, },),);
    await first;
    expect(profiles.selectedProfile!.id,).toBe("p2",);
    expect(profiles.selectedProfileError,).toBe("",);
  });

  test("clearSelection resets the detail, error and inline edit state", () => {
    profiles.selectedProfile = { id: "p1", name: "P", templates: {}, } as unknown as ProfileDetail;
    profiles.selectedProfileError = "load failed";
    profiles.clearSelection.call(profiles as never,);
    expect(profiles.selectedProfile,).toBeNull();
    expect(profiles.selectedProfileError,).toBe("",);
    expect(profiles.selectedProfileId,).toBe("",);
  });
},);

describeOrSkip("adminTemplates.profiles.deleteProfile", () => {
  test("DELETEs and reloads the list on success", async () => {
    handler = async (_url, opts,) => opts?.method === "DELETE" ? Response.json({},) : Response.json(listPayload,);
    await profiles.deleteProfile("p9",);
    const del = calls.find((c,) => c.opts.method === "DELETE")!;
    expect(del.url,).toBe("/api/v1/admin/templates/p9",);
    expect(toasts[0]!.type,).toBe("success",);
    expect(calls.some((c,) => c.url === "/api/v1/admin/templates"),).toBe(true,);
  });

  test("surfaces the server error on failure", async () => {
    handler = async () => Response.json({ error: "in use", }, { status: 409, },);
    await profiles.deleteProfile("p9",);
    expect(toasts,).toEqual([{ type: "error", message: "in use", },],);
  });

  test("falls back to a generic message and tolerates network errors", async () => {
    handler = async () => Response.json({}, { status: 500, },);
    await profiles.deleteProfile("p9",);
    expect(toasts[0]!.type,).toBe("error",);
    handler = async () => {
      throw new Error("offline",);
    };

    await profiles.deleteProfile("p9",);
    expect(toasts[1]!.type,).toBe("error",);
  });
},);

describeOrSkip("adminTemplates.profiles.createProfile", () => {
  test("refuses to submit without id or name", async () => {
    await profiles.createProfile();
    profiles.newProfile.id = "only-id";
    await profiles.createProfile();
    expect(calls,).toEqual([],);
  });

  test("POSTs trimmed families, resets the form and reloads the list", async () => {
    handler = async (_url, opts,) => opts?.method === "POST" ? Response.json({},) : Response.json(listPayload,);
    profiles.newProfile = {
      id: "mine",
      name: "Mine",
      families: " a , b ,, c ",
      promptFormat: "tags",
      maxTokenHint: 200,
    };

    profiles.showCreateModal = true;
    await profiles.createProfile();
    const post = calls.find((c,) => c.opts.method === "POST")!;
    expect(post.url,).toBe("/api/v1/admin/templates",);
    expect(JSON.parse(String(post.opts.body,),),).toEqual({
      id: "mine",
      name: "Mine",
      families: ["a", "b", "c",],
      promptFormat: "tags",
      maxTokenHint: 200,
    },);

    expect(toasts[0]!.type,).toBe("success",);
    expect(profiles.showCreateModal,).toBe(false,);
    expect(profiles.newProfile,).toEqual({ id: "", name: "", families: "", promptFormat: "tags", maxTokenHint: 150, },);
    expect(calls.some((c,) => c.url === "/api/v1/admin/templates" && !c.opts.method),).toBe(true,);
  });

  test("surfaces the server error on rejection", async () => {
    handler = async (_url, opts,) =>
      opts?.method === "POST" ? Response.json({ error: "duplicate", }, { status: 400, },) : Response.json({},);

    profiles.newProfile = { id: "x", name: "X", families: "", promptFormat: "tags", maxTokenHint: 150, };
    await profiles.createProfile();
    expect(toasts,).toEqual([{ type: "error", message: "duplicate", },],);
    expect(profiles.showCreateModal,).toBe(false,);
  });

  test("falls back to a generic message and tolerates network errors", async () => {
    handler = async (_url, opts,) =>
      opts?.method === "POST" ? Response.json({}, { status: 500, },) : Response.json({},);

    profiles.newProfile = { id: "x", name: "X", families: "", promptFormat: "tags", maxTokenHint: 150, };
    await profiles.createProfile();
    expect(toasts[0]!.type,).toBe("error",);
    handler = async () => {
      throw new Error("offline",);
    };

    await profiles.createProfile();
    expect(toasts[1]!.type,).toBe("error",);
  });
},);
