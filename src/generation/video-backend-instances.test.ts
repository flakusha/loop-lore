// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * The release hook must never dispatch a composed coordinator before boot
 * registers the live instance source; afterwards it rebuilds one per render.
 */
import { afterEach, describe, expect, test, } from "bun:test";
import { createLogger, } from "../logger";
import type { ServerInstance, ServerLaunch, } from "../services/server-external-manager/types";
import {
  __resetVideoBackendInstancesForTests,
  composeVideoBackends,
  setVideoBackendInstances,
} from "./video-backend-instances";
import { runVideoPreDispatchHook, } from "./video-dispatch-gate";
import "./video-gen-route";

createLogger({ level: "error", },);

/** Minimal live record: the builder reads only type, port and launch. */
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
 * @returns port - a loopback llama-swap instance
 */
function llamaSwap(port: number,): ServerInstance {
  return instance("llama-swap", port, {
    kind: "llama-swap",
    opts: { configPath: "/etc/llama-swap.yml", },
  },);
}

afterEach(() => {
  __resetVideoBackendInstancesForTests()();
},);

describe("video backend composition seam", () => {
  test("unset registry composes no coordinator", () => {
    expect(composeVideoBackends(),).toBeUndefined();
  });

  test("hook dispatches composed instances only after registration", async () => {
    const realFetch = globalThis.fetch;
    const realBaseUrl = process.env.HONKBOX_BASE_URL;
    const seen: string[] = [];
    delete process.env.HONKBOX_BASE_URL;
    globalThis.fetch = (async (url: string | URL | Request,) => {
      seen.push(String(url,),);
      return Response.json({ running: [], },);
    }) as unknown as typeof fetch;

    try {
      await runVideoPreDispatchHook("box-a",);
      expect(seen.some((url,) => url.includes(":18080/running",)),).toBe(false,);

      setVideoBackendInstances(() => [llamaSwap(18_080,),]);
      seen.length = 0;
      await runVideoPreDispatchHook("box-a",);
      expect(seen.some((url,) => url.includes(":18080/running",)),).toBe(true,);

      // A second render gets a fresh coordinator, not the consumed one.
      seen.length = 0;
      await runVideoPreDispatchHook("box-a",);
      expect(seen.some((url,) => url.includes(":18080/running",)),).toBe(true,);
    } finally {
      globalThis.fetch = realFetch;
      if (realBaseUrl === undefined) { delete process.env.HONKBOX_BASE_URL; }
      else { process.env.HONKBOX_BASE_URL = realBaseUrl; }
    }
  });
});
