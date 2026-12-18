// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * The video pre-dispatch release hook must not strand shared-admission
 * leases. The honkbox residency path releases through honkbox alone, so it
 * must not compose a coordinator either: a composed coordinator holds one
 * lease per in-scope instance and this path never releases them.
 */
import { afterEach, describe, expect, test, } from "bun:test";
import {
  resetSharedAdmissionBudget,
  sharedAdmissionBudget,
} from "../integrations/harness/shared-admission-budget";
import { createLogger, } from "../logger";
import type { ServerInstance, ServerLaunch, } from "../services/server-external-manager/types";
import {
  __resetVideoBackendInstancesForTests,
  setVideoBackendInstances,
} from "./video-backend-instances";
import { runVideoPreDispatchHook, } from "./video-dispatch-gate";
import "./video-gen-settle";
import { honkboxEndpointForVideo, } from "./video-gen-settle";

createLogger({ level: "error", },);

/** Minimal live record: the composition reads only type, port and launch. */
function instance(type: ServerInstance["type"], port: number, launch?: ServerLaunch,): ServerInstance {
  return {
    type,
    port,
    pid: port,
    startedAt: 0,
    process: {} as unknown as ServerInstance["process"],
    launch,
  };
}

/**
 * @param port - a loopback llama-swap instance
 * @returns the instance record
 */
function llamaSwap(port: number,): ServerInstance {
  return instance("llama-swap", port, {
    kind: "llama-swap",
    opts: { configPath: "/etc/llama-swap.yml", },
  },);
}

/**
 * @param key - env var name
 * @param value - value to restore, or undefined to unset
 */
function restoreEnv(key: string, value: string | undefined,): void {
  if (value === undefined) { delete process.env[key]; }
  else { process.env[key] = value; }
}

const realFetch = globalThis.fetch;
const realBaseUrl = process.env.HONKBOX_BASE_URL;
const realApiKey = process.env.HONKBOX_API_KEY;
const realCeiling = process.env.LOOP_LORE_SHARED_ADMISSION_CEILING;

afterEach(() => {
  globalThis.fetch = realFetch;
  __resetVideoBackendInstancesForTests()();
  restoreEnv("HONKBOX_BASE_URL", realBaseUrl,);
  restoreEnv("HONKBOX_API_KEY", realApiKey,);
  restoreEnv("LOOP_LORE_SHARED_ADMISSION_CEILING", realCeiling,);
  resetSharedAdmissionBudget();
},);

describe("honkboxEndpointForVideo", () => {
  test("prefers the config-file honkbox entry over env", async () => {
    const saved = process.env.HONKBOX_BASE_URL;
    process.env.HONKBOX_BASE_URL = "http://127.0.0.1:1111";
    try {
      const opts = {
        config: {
          generation: {
            providers: {
              openaiCompatible: [{
                name: "honkbox",
                baseUrl: "http://127.0.0.1:2222",
                apiKey: "file-secret",
              },],
            },
          },
        },
        database: {},
      } as unknown as Parameters<typeof honkboxEndpointForVideo>[0];
      await expect(honkboxEndpointForVideo(opts,),)
        .resolves.toEqual({ baseUrl: "http://127.0.0.1:2222", apiKey: "file-secret", },);
    } finally {
      if (saved === undefined) { delete process.env.HONKBOX_BASE_URL; }
      else { process.env.HONKBOX_BASE_URL = saved; }
    }
  });

  test("falls back to env when no config entry resolves", async () => {
    const saved = process.env.HONKBOX_BASE_URL;
    process.env.HONKBOX_BASE_URL = "http://127.0.0.1:3333";
    try {
      const opts = {
        config: { generation: { providers: { openaiCompatible: [], }, }, },
        database: {},
      } as unknown as Parameters<typeof honkboxEndpointForVideo>[0];
      await expect(honkboxEndpointForVideo(opts,),)
        .resolves.toEqual({ baseUrl: "http://127.0.0.1:3333", apiKey: undefined, },);
    } finally {
      if (saved === undefined) { delete process.env.HONKBOX_BASE_URL; }
      else { process.env.HONKBOX_BASE_URL = saved; }
    }
  });
});

describe("video pre-dispatch release hook", () => {
  test("the honkbox residency path takes no shared admission lease", async () => {
    process.env.LOOP_LORE_SHARED_ADMISSION_CEILING = "1";
    resetSharedAdmissionBudget();
    process.env.HONKBOX_BASE_URL = "http://127.0.0.1:19099/v1";
    delete process.env.HONKBOX_API_KEY;

    globalThis.fetch = (async (url: string | URL | Request,) => {
      if (String(url,).includes("/capabilities",)) {
        return Response.json({
          api_version: "v1",
          server: { name: "honkbox", version: "0.9.4", },
          features: { residency_control: true, },
        },);
      }

      return Response.json({ running: [], },);
    }) as unknown as typeof fetch;

    // A live llama-swap instance: composing a coordinator would take a lease.
    setVideoBackendInstances(() => [llamaSwap(18_080,),]);

    expect(sharedAdmissionBudget().ceiling,).toBe(1,);
    await runVideoPreDispatchHook("box-a",);

    // Nothing composed, nothing leased: the process-wide budget is untouched.
    expect(sharedAdmissionBudget().inUse,).toBe(0,);
  });
});
