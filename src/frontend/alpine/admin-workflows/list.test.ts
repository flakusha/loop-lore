// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "../i18n.test-helper";
import { afterEach, beforeEach, expect, test, } from "bun:test";
import type { ApiFetchMock, } from "../../tests/test-types";
import { t, } from "../i18n";
import { workflowListState, } from "./list";
import type { AdminWorkflows, } from "./types";

const g = globalThis as unknown as { apiFetch?: ApiFetchMock; showToast?: (...args: unknown[]) => void };
const originalFetch = g.apiFetch;
const originalToast = g.showToast;

let handler: ApiFetchMock = async () => Response.json({},);
let toasts: { type: string; message: string }[] = [];

const LIST_BODY = { workflows: [], total: 0, comfyui_reachable: true, };

function host() {
  const h = {
    ...workflowListState,
  } as AdminWorkflows;

  return h;
}

beforeEach(() => {
  toasts = [];
  handler = async () => Response.json(LIST_BODY,);
  g.apiFetch = (url, opts,) => handler(url, opts,);
  g.showToast = (type, message,) => {
    toasts.push({ type: String(type,), message: String(message,), },);
  };
},);

afterEach(() => {
  g.apiFetch = originalFetch;
  g.showToast = originalToast;
},);

test("loadWorkflows stores the parsed list and clears loading", async () => {
  const h = host();
  h.workflowFilter = "enabled";
  await h.loadWorkflows();

  expect(h.workflows,).toEqual([],);
  expect(h.workflowTotal,).toBe(0,);
  expect(h.comfyuiReachable,).toBe(true,);
  expect(h.loadingWorkflows,).toBe(false,);
});

test("row actions localize fallback errors on non-ok responses", async () => {
  handler = async () => Response.json({}, { status: 500, },);
  const h = host();

  await h.setWorkflowDefault("wf-1",);
  await h.toggleWorkflowEnabled("wf-1",);
  await h.deleteWorkflow("wf-1",);

  expect(toasts,).toEqual([
    { type: "error", message: t("toasts.failed",), },
    { type: "error", message: t("toasts.failed",), },
    { type: "error", message: t("toasts.failed",), },
  ],);
});

test("deleteWorkflow clears confirmation and reloads on success", async () => {
  handler = async (_url, opts,) =>
    opts?.method === "DELETE"
      ? Response.json({ ok: true, },)
      : Response.json(LIST_BODY,);

  const h = host();
  h.confirmDeleteWorkflow = "wf-1";

  await h.deleteWorkflow("wf-1",);

  expect(h.confirmDeleteWorkflow,).toBe("",);
  expect(toasts,).toEqual([{ type: "success", message: "Workflow wf-1 deleted", },],);
});

test("formatWorkflowJson pretty-prints serializable values", () => {
  expect(host().formatWorkflowJson({ a: 1, },),).toBe('{\n  "a": 1\n}',);
});
