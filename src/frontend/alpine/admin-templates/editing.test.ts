// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "../i18n.test-helper";
import { afterEach, beforeEach, expect, mock, test, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../../test-utils/isolate-only";
import { adminTemplates, } from "./index";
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

const listPayload = {
  profiles: [],
  defaultProfileId: "sdxl",
  builtinCount: 0,
  customCount: 0,
};

function profile(id: string,): ProfileDetail {
  return {
    id,
    name: id,
    templates: {},
    defaults: { cfgScale: 7, steps: 20, sampler: "euler", scheduler: "normal", },
    maxTokenHint: 150,
  } as unknown as ProfileDetail;
}

beforeEach(() => {
  calls = [];
  toasts = [];
  handler = async (url,) => url === "/api/v1/admin/templates" ? Response.json(listPayload,) : Response.json({},);
  globalState.showToast = (type, message,) => {
    toasts.push({ type, message, },);
  };

  adminTemplates.selectedProfile = null;
  adminTemplates.selectedProfileId = "";
  adminTemplates.selectedProfileError = "";
  adminTemplates.editingTemplate = null;
  adminTemplates.savingTemplate = false;
  adminTemplates.templatesError = "";
},);

afterEach(() => {
  globalState.showToast = originalToast;
  calls = [];
},);

describeOrSkip("adminTemplates.editing.saveTemplate", () => {
  test("PUTs the edit, updates local state and reloads the list", async () => {
    adminTemplates.selectedProfile = profile("p1",);
    adminTemplates.startEditTemplate("instant", "face", "new text",);

    await adminTemplates.saveTemplate();

    const put = calls.find((c,) => c.opts.method === "PUT")!;
    expect(put.url,).toBe("/api/v1/admin/templates/p1",);
    expect(JSON.parse(String(put.opts.body,),),).toEqual({
      detail: "instant",
      mode: "face",
      template: "new text",
    },);

    expect(toasts,).toEqual([{ type: "success", message: "Template saved", },],);
    expect(adminTemplates.selectedProfile!.templates.instant!.face,).toBe("new text",);
    expect(adminTemplates.editingTemplate,).toBeNull();
    expect(calls.some((c,) => c.url === "/api/v1/admin/templates" && c.opts.method === undefined),).toBe(true,);
  });

  test("surfaces the server reason on failure without mutating local state", async () => {
    adminTemplates.selectedProfile = profile("p1",);
    adminTemplates.startEditTemplate("instant", "face", "new text",);
    handler = async (_url, opts,) =>
      opts?.method === "PUT"
        ? Response.json({ error: "template locked", }, { status: 409, },)
        : Response.json(listPayload,);

    await adminTemplates.saveTemplate();

    expect(toasts,).toEqual([{ type: "error", message: "template locked", },],);
    expect(adminTemplates.selectedProfile!.templates,).toEqual({},);
    expect(adminTemplates.editingTemplate,).toEqual({ detail: "instant", mode: "face", value: "new text", },);
  });

  test("does not clobber a newer profile selection or edit that starts during the save", async () => {
    const putResponse = Promise.withResolvers<Response>();
    handler = (_url, opts,) => {
      if (opts?.method === "PUT") { return putResponse.promise; }
      return Promise.resolve(Response.json(listPayload,),);
    };

    adminTemplates.selectedProfile = profile("p1",);
    adminTemplates.startEditTemplate("instant", "face", "for p1",);
    const saving = adminTemplates.saveTemplate();

    adminTemplates.selectedProfile = profile("p2",);
    adminTemplates.startEditTemplate("balanced", "me", "for p2",);
    putResponse.resolve(Response.json({},),);
    await saving;

    expect(adminTemplates.selectedProfile.id,).toBe("p2",);
    expect(adminTemplates.selectedProfile.templates,).toEqual({},);
    expect(adminTemplates.editingTemplate,).toEqual({ detail: "balanced", mode: "me", value: "for p2", },);
  });
},);

describeOrSkip("adminTemplates.editing.saveDefaults", () => {
  test("PUTs defaults and reloads the list", async () => {
    adminTemplates.selectedProfile = profile("p1",);

    await adminTemplates.saveDefaults();

    const put = calls.find((c,) => c.opts.method === "PUT")!;
    expect(put.url,).toBe("/api/v1/admin/templates/p1/defaults",);
    expect(JSON.parse(String(put.opts.body,),),).toEqual({
      cfgScale: 7,
      steps: 20,
      sampler: "euler",
      scheduler: "normal",
      maxTokenHint: 150,
    },);

    expect(toasts,).toEqual([{ type: "success", message: "Defaults saved", },],);
    expect(calls.some((c,) => c.url === "/api/v1/admin/templates" && c.opts.method === undefined),).toBe(true,);
  });

  test("surfaces the server reason on failure", async () => {
    adminTemplates.selectedProfile = profile("p1",);
    handler = async (_url, opts,) =>
      opts?.method === "PUT"
        ? Response.json({ error: "invalid defaults", }, { status: 400, },)
        : Response.json(listPayload,);

    await adminTemplates.saveDefaults();

    expect(toasts,).toEqual([{ type: "error", message: "invalid defaults", },],);
  });
},);
