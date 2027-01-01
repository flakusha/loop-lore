// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import type { Config, } from "../../config/schema";
import { findInstance, } from "./usage-fetchers";

function cfgWith(openaiCompatible: { name: string }[], anthropic?: { name: string },): Config {
  return {
    generation: {
      providers: {
        openaiCompatible,
        anthropic,
      },
    },
  } as unknown as Config;
}

describe("findInstance", () => {
  test("finds an openai-compatible instance by name", () => {
    const cfg = cfgWith([{ name: "alpha", }, { name: "beta", },],);
    expect(findInstance("beta", cfg,)?.name,).toBe("beta",);
  });

  test("falls back to the anthropic singleton", () => {
    const cfg = cfgWith([], { name: "claude-main", },);
    expect(findInstance("claude-main", cfg,)?.name,).toBe("claude-main",);
  });

  test("openai-compatible wins over the anthropic singleton on a name clash", () => {
    const cfg = cfgWith([{ name: "shared", },], { name: "shared", },);
    const found = findInstance("shared", cfg,);
    expect(found,).toBe(cfg.generation?.providers?.openaiCompatible?.[0],);
  });

  test("misses resolve to undefined, including missing config", () => {
    const cfg = cfgWith([{ name: "alpha", },], { name: "claude-main", },);
    expect(findInstance("nope", cfg,),).toBeUndefined();
    expect(findInstance("alpha", undefined,),).toBeUndefined();
    expect(findInstance("alpha", {} as Config,),).toBeUndefined();
  });
});
