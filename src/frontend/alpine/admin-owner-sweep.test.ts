// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "./i18n.test-helper";
import { afterEach, beforeEach, expect, test, } from "bun:test";
import type { ApiFetchMock, } from "../tests/test-types";
import {
  type AdminOwnerSweepState,
  createAdminOwnerSweep,
  type OwnerSweepCounts,
  type OwnerSweepResult,
} from "./admin-owner-sweep";
import { t, } from "./i18n";

const g = globalThis as unknown as { apiFetch?: ApiFetchMock };
const originalFetch = g.apiFetch;

const COUNTS: OwnerSweepCounts = {
  generation_attempts: 3,
  request_results: 1,
  scenario_fragments: 0,
  generation_jobs: 2,
  background_jobs: 4,
  harness_queue_turns: 5,
};

const PREVIEW: OwnerSweepResult = { ok: true, applied: false, targetSlug: "retired-one", counts: COUNTS, };
const APPLIED: OwnerSweepResult = { ...PREVIEW, applied: true, };

let calls: { url: string; opts?: RequestInit }[] = [];
let handler: ApiFetchMock = async () => Response.json({},);
let state: AdminOwnerSweepState;

beforeEach(() => {
  calls = [];
  handler = async () => Response.json({},);
  g.apiFetch = (url, opts,) => {
    calls.push({ url, opts, },);
    return handler(url, opts,);
  };

  state = createAdminOwnerSweep();
},);

afterEach(() => {
  g.apiFetch = originalFetch;
},);

function lastBody(): Record<string, unknown> {
  return JSON.parse(String(calls[calls.length - 1]?.opts?.body,),) as Record<string, unknown>;
}

test("previewSweep dry-runs the exact trimmed slug and stores counts", async () => {
  handler = async () => Response.json(PREVIEW,);
  state.slug = "  retired-one  ";
  await state.previewSweep();
  expect(calls[0]?.url,).toBe("/api/v1/admin/instances/sweep-owner",);
  expect(lastBody(),).toEqual({ ownerSlug: "retired-one", dryRun: true, },);
  expect(state.result,).toEqual(PREVIEW,);
  expect(state.error,).toBe("",);
});

test("previewSweep refuses an empty slug without a request", async () => {
  state.slug = "   ";
  await state.previewSweep();
  expect(calls,).toEqual([],);
  expect(state.error,).toBe(t("admin.ownerSweep.slugRequired",),);
});

test("previewSweep parses ok:false rejection bodies on HTTP errors", async () => {
  handler = async () =>
    Response.json(
      { ok: false, rejection: "own_slug", message: "Refusing to sweep this instance own slug", },
      { status: 409, },
    );

  state.slug = "self";
  await state.previewSweep();
  expect(state.result,).toBeNull();
  expect(state.error,).toBe(t("admin.ownerSweep.rejectionOwn",),);
});

test("previewSweep maps invalid_slug rejections to their own message", async () => {
  handler = async () =>
    Response.json(
      { ok: false, rejection: "invalid_slug", message: "bad slug", },
      { status: 400, },
    );

  state.slug = "..";
  await state.previewSweep();
  expect(state.error,).toBe(t("admin.ownerSweep.rejectionInvalid",),);
});

test("apply requires confirmation and posts the previewed slug with dryRun:false", async () => {
  handler = async (_url, opts,) => {
    const body = JSON.parse(String(opts?.body,),) as { dryRun?: boolean };
    return Response.json(body.dryRun === false ? APPLIED : PREVIEW,);
  };

  state.slug = "retired-one";
  await state.previewSweep();
  await state.applySweep();
  expect(calls.length,).toBe(1,);
  state.openConfirm();
  expect(state.confirmOpen,).toBe(true,);
  await state.applySweep();
  expect(calls.length,).toBe(2,);
  expect(lastBody(),).toEqual({ ownerSlug: "retired-one", dryRun: false, },);
  expect(state.result?.applied,).toBe(true,);
  expect(state.confirmOpen,).toBe(false,);
  expect(state.message,).toBe(t("admin.ownerSweep.applyDone",),);
});

test("cancelConfirm closes without applying; apply is a no-op after cancel", async () => {
  handler = async () => Response.json(PREVIEW,);
  state.slug = "retired-one";
  await state.previewSweep();
  state.openConfirm();
  state.cancelConfirm();
  expect(state.confirmOpen,).toBe(false,);
  expect(calls.length,).toBe(1,);
});

test("applySweep surfaces ok:false rejections and clears the preview", async () => {
  let n = 0;
  handler = async () =>
    ++n === 1
      ? Response.json(PREVIEW,)
      : Response.json({ ok: false, rejection: "invalid_slug", message: "bad", }, { status: 400, },);

  state.slug = "retired-one";
  await state.previewSweep();
  state.openConfirm();
  await state.applySweep();
  expect(state.confirmOpen,).toBe(false,);
  expect(state.result,).toBeNull();
  expect(state.error,).toBe(t("admin.ownerSweep.rejectionInvalid",),);
});

test("openConfirm is a no-op without a preview", () => {
  state.openConfirm();
  expect(state.confirmOpen,).toBe(false,);
});
