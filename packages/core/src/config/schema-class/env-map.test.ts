// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { applyEnvironmentOverrides, } from "../load/env";
import { envMap, } from "./env-map";
import { createConfigSchema, } from "./index";

function withEnv(vars: Record<string, string | undefined>,): () => void {
  const saved = new Map<string, string | undefined>();
  for (const [key, value,] of Object.entries(vars,)) {
    saved.set(key, process.env[key],);
    if (value === undefined) { delete process.env[key]; }
    else { process.env[key] = value; }
  }

  return () => {
    for (const [key, value,] of saved) {
      if (value === undefined) { delete process.env[key]; }
      else { process.env[key] = value; }
    }
  };
}

describe("envMap", () => {
  test("primary NSFW reporter secret wins when both env vars are set", () => {
    const restore = withEnv({
      NSFW_FLAG_REPORTER_HASH_SECRET: "primary-secret",
      NSFW_MODERATION_HMAC_SECRET: "legacy-secret",
    },);

    try {
      const config = structuredClone(createConfigSchema().defaults,);
      const result = applyEnvironmentOverrides(config as never, envMap(),);
      expect(result.nsfw.reporterHashSecret,).toBe("primary-secret",);
    } finally {
      restore();
    }
  });

  test("rag env vars override rag defaults", () => {
    const restore = withEnv({
      RAG_UPLOADMAXBYTES: "2048",
      RAG_ENABLED: "false",
      RAG_TOPK: "3",
    },);

    try {
      const config = structuredClone(createConfigSchema().defaults,);
      const result = applyEnvironmentOverrides(config as never, envMap(),);
      expect(result.rag.uploadMaxBytes,).toBe(2048,);
      expect(result.rag.enabled,).toBe(false,);
      expect(result.rag.topK,).toBe(3,);
    } finally {
      restore();
    }
  });
});
