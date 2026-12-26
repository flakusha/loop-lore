// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * HTTP gate for an explicitly requested honkbox edit: the shipped `imageOps`
 * capability decides, not the chat command's template-compatibility rule.
 * The probe and the adapter are stubbed at the provider-selection seam, so no
 * socket is opened and no live honkbox is needed. `bun test --isolate` gives
 * this file its own module registry; the mocks are restored in afterAll.
 */
import { afterAll, beforeAll, describe, expect, mock, test, } from "bun:test";
import type { Kysely, } from "kysely";
import * as realConfigLoad from "../../../../src/config/load";
import type { DB, } from "../../../../src/db/schema";
import type { HonkboxProbeResult, } from "../../../../src/integrations/honkbox";
import { createTestDb, } from "../../../../src/test-utils/create-test-db";
import {
  HONKBOX_EDIT_CAPABILITY_UNAVAILABLE,
  HONKBOX_EDIT_CAPABILITY_UNSUPPORTED,
  honkboxEditCapabilityGate,
  isHonkboxEditCompatible,
} from "./provider-selection";
import { handleRun, } from "./routes";
import { templateRegistry, } from "./template-registry";
import type { ImageEditProvider, ImageEditResult, WorkflowTemplate, } from "./types";

// Value-snapshot the namespace before mock.module rewrites its bindings.
const REAL_CONFIG_LOAD: Record<string, unknown> = { ...realConfigLoad, };

const capableCapabilities = {
  apiVersion: "v1",
  server: { name: "honkbox", version: "0.9.0", },
  features: {
    vision: { built: false, models: 0, },
    controlnet: { available: false, models: 0, },
    lora: true,
    video: false,
    jobs: false,
    events: false,
    vad: false,
    experimentalAshSd: false,
    blender: false,
    artifactDelivery: false,
  },
  formats: {
    read: ["png",],
    write: [],
    limits: { outputCompression: { min: 0, max: 100, appliesTo: "jpeg", }, bodyBytes: 1, },
  },
  auth: { mode: "bearer", },
  queue: { gpuSlots: 1, queueWaitSecs: 1, retryAfterSecs: 1, kinds: [], },
  imageOps: { ops: ["edits",], mattingAvailable: false, },
  storage: { dataDirPresent: true, },
  openapi: "/v1/openapi.json",
  models: "/v1/models",
} as const;

const capableProbe: HonkboxProbeResult = {
  ok: true,
  capabilities: capableCapabilities,
  supported: true,
  latencyMs: 0,
};

const unreachableProbe: HonkboxProbeResult = {
  ok: false,
  reason: "unreachable",
  detail: "stubbed connection refusal",
};

const unsupportedVersionProbe: HonkboxProbeResult = { ...capableProbe, supported: false, };
const noImageOpsProbe: HonkboxProbeResult = {
  ok: true,
  capabilities: { ...capableCapabilities, imageOps: undefined, },
  supported: true,
  latencyMs: 0,
};

interface ErrorEnvelope {
  readonly error: string;
  readonly code: string;
}

const template: WorkflowTemplate = {
  id: `honkbox-gate-${crypto.randomUUID()}`,
  name: "Honkbox Gate Fixture",
  description: "honkbox-only template for the HTTP capability gate",
  category: "img2img",
  backends: ["honkbox",],
  required_nodes: [],
  parameters: [],
  build: () => ({}),
};

let db: Kysely<DB>;
let probe: HonkboxProbeResult | undefined;
let dispatched = 0;
const stubProvider: ImageEditProvider = {
  name: "honkbox",
  healthCheck: async () => true,
  listCapabilities: async () => ["img2img",],
  execute: async (): Promise<ImageEditResult[]> => {
    dispatched += 1;
    return [];
  },
};

/**
 * Hermetic honkbox resolvers handed to `handleRun` via the `honkboxDeps` seam:
 * the probe outcome comes from the mutable `probe` variable and the provider is
 * always the stub, so no test here touches a live honkbox endpoint and none
 * depends on cross-file `mock.module` state (bun has no mock unregister and
 * module mocks leak across files in one process).
 */
const honkboxDeps = {
  probeForImgEdit: async () => probe,
  createEditProvider: () => stubProvider,
};

function run() {
  return handleRun(
    new Request("http://localhost/api/v1/image-edit/run", {
      method: "POST",
      headers: { "content-type": "application/json", },
      body: JSON.stringify({
        template_id: template.id,
        backend: "honkbox",
        params: {},
      },),
    },),
    { database: db, userId: "honkbox-gate-owner", userRole: "user", honkboxDeps, },
  );
}

beforeAll(async () => {
  mock.module("../../../../src/config/load", () => ({
    ...REAL_CONFIG_LOAD,
    loadConfig: () => ({ generation: { providers: { sd: [], }, }, }),
  }),);

  ({ db, } = await createTestDb());
  templateRegistry.register(template,);
},);

afterAll(async () => {
  mock.module("../../../../src/config/load", () => ({ ...REAL_CONFIG_LOAD, }),);
  templateRegistry.unregister(template.id,);
  await db.destroy();
},);

describe("POST /api/v1/image-edit/run honkbox capability gate", () => {
  test("a honkbox-only template is not covered by the chat-path compatibility rule", () => {
    expect(isHonkboxEditCompatible(template,),).toBe(false,);
  });

  test("the shared gate classifies stubbed probe outcomes for the route", () => {
    expect(honkboxEditCapabilityGate(undefined,),).toBe("unavailable",);
    expect(honkboxEditCapabilityGate(unreachableProbe,),).toBe("unavailable",);
    expect(honkboxEditCapabilityGate(unsupportedVersionProbe,),).toBe("unsupported",);
    expect(honkboxEditCapabilityGate(noImageOpsProbe,),).toBe("unsupported",);
    expect(honkboxEditCapabilityGate(capableProbe,),).toBe("allowed",);
  });

  test("capability-on dispatches to the honkbox adapter", async () => {
    probe = capableProbe;
    dispatched = 0;

    const res = await run();
    expect(res.status,).toBe(200,);
    expect(dispatched,).toBe(1,);
  });

  test("an absent probe refuses with the named 503 and never executes", async () => {
    probe = undefined;
    dispatched = 0;

    const res = await run();
    expect(res.status,).toBe(503,);
    expect((await res.json()) as ErrorEnvelope,).toMatchObject({
      error: HONKBOX_EDIT_CAPABILITY_UNAVAILABLE,
      code: "SERVICE_UNAVAILABLE",
    },);

    expect(dispatched,).toBe(0,);
  });

  test("an unreachable probe refuses with the named 503 and never executes", async () => {
    probe = unreachableProbe;
    dispatched = 0;

    const res = await run();
    expect(res.status,).toBe(503,);
    expect((await res.json()) as ErrorEnvelope,).toMatchObject({
      error: HONKBOX_EDIT_CAPABILITY_UNAVAILABLE,
      code: "SERVICE_UNAVAILABLE",
    },);

    expect(dispatched,).toBe(0,);
  });

  test("an unsupported version refuses with the named 400 and never executes", async () => {
    probe = unsupportedVersionProbe;
    dispatched = 0;

    const res = await run();
    expect(res.status,).toBe(400,);
    expect((await res.json()) as ErrorEnvelope,).toMatchObject({
      error: HONKBOX_EDIT_CAPABILITY_UNSUPPORTED,
      code: "BAD_REQUEST",
    },);

    expect(dispatched,).toBe(0,);
  });

  test("a honkbox without imageOps refuses with the named 400 and never executes", async () => {
    probe = noImageOpsProbe;
    dispatched = 0;

    const res = await run();
    expect(res.status,).toBe(400,);
    expect((await res.json()) as ErrorEnvelope,).toMatchObject({
      error: HONKBOX_EDIT_CAPABILITY_UNSUPPORTED,
      code: "BAD_REQUEST",
    },);

    expect(dispatched,).toBe(0,);
  });
});
