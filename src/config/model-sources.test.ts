// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Resolution of `generation.localModels.sources` enable/disable and default. */
import { describe, expect, test, } from "bun:test";
import {
  assertLoopbackHfEndpoint,
  assertSourceEnabled,
  defaultModelSource,
  resolveEnabledSources,
  resolveHfEndpoint,
  resolveModelSources,
} from "./model-sources";
import type { Config, } from "./schema";

/** @param sources - optional sources config @returns a minimal Config stub */
function configWith(sources?: Config["generation"]["localModels"],): Config {
  return { generation: { localModels: sources, }, } as Config;
}

describe("model source resolution", () => {
  test("absent config keeps huggingface enabled and all others disabled", () => {
    const config = configWith();
    expect(resolveEnabledSources(config,),).toEqual(["huggingface",],);
    expect(defaultModelSource(config,),).toBe("huggingface",);
    expect(resolveModelSources(config,),).toEqual({ enabled: ["huggingface",], default: "huggingface", },);
    expect(assertSourceEnabled(config, undefined,),).toBe("huggingface",);
    expect(assertSourceEnabled(config, "huggingface",),).toBe("huggingface",);
    expect(() => assertSourceEnabled(config, "modelscope",)).toThrow("disabled",);
    expect(() => assertSourceEnabled(config, "huggingbay",)).toThrow("disabled",);
    expect(() => assertSourceEnabled(config, "bogus",)).toThrow("unknown",);
  });

  test("huggingface: false disables HF and leaves no default", () => {
    const config = configWith({ sources: { huggingface: false, }, },);
    expect(resolveEnabledSources(config,),).toEqual([],);
    expect(defaultModelSource(config,),).toBeNull();
    expect(() => assertSourceEnabled(config, "huggingface",)).toThrow("disabled",);
    expect(() => assertSourceEnabled(config, undefined,)).toThrow("no model source is enabled",);
  });

  test("explicit toggles and default select non-HF sources", () => {
    const config = configWith({
      sources: {
        huggingface: { enabled: false, },
        modelscope: true,
        huggingbay: { enabled: true, },
        default: "modelscope",
      },
    },);

    expect(resolveModelSources(config,),).toEqual({
      enabled: ["modelscope", "huggingbay",],
      default: "modelscope",
    },);

    expect(assertSourceEnabled(config, undefined,),).toBe("modelscope",);
    expect(assertSourceEnabled(config, "huggingbay",),).toBe("huggingbay",);
    expect(() => assertSourceEnabled(config, "huggingface",)).toThrow("disabled",);
  });

  test("a configured default that is disabled or unknown fails closed", () => {
    const disabled = configWith({ sources: { huggingface: false, default: "huggingface", }, },);
    expect(resolveModelSources(disabled,),).toEqual({ enabled: [], default: null, },);
    const unknown = configWith({ sources: { default: "bogus" as never, }, },);
    expect(resolveModelSources(unknown,),).toEqual({ enabled: ["huggingface",], default: null, },);
    expect(() => assertSourceEnabled(unknown, undefined,)).toThrow("no model source is enabled",);
  });
});

describe("hfEndpoint validation", () => {
  test("accepts loopback http/https origins and normalizes", () => {
    expect(assertLoopbackHfEndpoint("http://127.0.0.1:8080",),).toBe("http://127.0.0.1:8080",);
    expect(assertLoopbackHfEndpoint("https://localhost:8443/",),).toBe("https://localhost:8443",);
    expect(assertLoopbackHfEndpoint("http://[::1]:11434",),).toBe("http://[::1]:11434",);
    expect(resolveHfEndpoint(configWith({ hfEndpoint: "http://localhost:8080", },) as Config,),)
      .toBe("http://localhost:8080",);

    expect(resolveHfEndpoint(configWith(),),).toBeUndefined();
  });

  test("rejects remote hosts, bad schemes, and malformed URLs", () => {
    for (
      const bad of [
        "https://huggingface.co",
        "http://example.com:8080",
        "http://127.0.0.2:8080",
        "ftp://localhost:8080",
        "http://user:pass@localhost:8080",
        "http://localhost:8080/path",
        "http://localhost:8080?q=1",
        "not-a-url",
        "",
      ]
    ) {
      expect(() => assertLoopbackHfEndpoint(bad,)).toThrow();
    }

    expect(() => resolveHfEndpoint(configWith({ hfEndpoint: "https://evil.example", },) as Config,))
      .toThrow("loopback only",);
  });
});
