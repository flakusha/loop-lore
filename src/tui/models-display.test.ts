// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pure display-formatter tests for the models overlay and the status-bar
 * health segment. Everything here is string work — no terminal needed.
 */
import { describe, expect, it, } from "bun:test";
import type { ProviderSummary, PublicProvider, ResolvedRole, } from "./models-api";
import {
  formatConnectionTest,
  formatProviderHealth,
  HEALTH_UNAVAILABLE,
  providerLine,
  roleLine,
  statusMarkup,
} from "./models-display";

describe("formatProviderHealth", () => {
  it("shows the unavailable marker when the list is empty", () => {
    expect(formatProviderHealth([],),).toBe(HEALTH_UNAVAILABLE,);
    expect(HEALTH_UNAVAILABLE,).toBe("Providers: ?",);
  });

  it("counts healthy providers and omits names when all are healthy", () => {
    const providers: PublicProvider[] = [
      { name: "openai", label: "OpenAI", status: "healthy", },
      { name: "ollama", label: "Ollama", status: "healthy", },
    ];

    expect(formatProviderHealth(providers,),).toBe("Providers: {green-fg}2{/green-fg}/2 ok",);
  });

  it("names the unhealthy providers, capped and with a remainder count", () => {
    const providers: PublicProvider[] = [
      { name: "a", label: "A", status: "down", },
      { name: "b", label: "B", status: "down", },
      { name: "c", label: "C", status: "down", },
      { name: "ok-one", label: "OK", status: "healthy", },
    ];

    const segment = formatProviderHealth(providers,);
    expect(segment,).toContain("{green-fg}1{/green-fg}/4",);
    expect(segment,).toContain("(a, b",);
    expect(segment,).toContain("{yellow-fg}",);
  });
});

describe("formatConnectionTest", () => {
  it("colors a passing verdict green with its latency", () => {
    expect(formatConnectionTest({ ok: true, status: "reachable", latencyMs: 12, },),)
      .toBe("{green-fg}reachable{/green-fg} 12ms",);
  });

  it("prefers the provider's own error text on a failed check", () => {
    expect(formatConnectionTest({ ok: false, status: "down", error: "conn refused", latencyMs: 3, },),)
      .toBe("{red-fg}conn refused{/red-fg} 3ms",);
  });

  it("falls back to the status word when no error text exists", () => {
    expect(formatConnectionTest({ ok: false, status: "timeout", },),).toBe("{red-fg}timeout{/red-fg}",);
  });
});

describe("statusMarkup", () => {
  const provider = (status: string,): ProviderSummary => ({
    name: "openai",
    label: "OpenAI",
    status,
    modelCount: 2,
  });

  it("colors healthy green", () => {
    expect(statusMarkup(provider("healthy",),),).toBe("{green-fg}healthy{/green-fg}",);
  });

  it("colors unreachable yellow", () => {
    expect(statusMarkup(provider("unreachable",),),).toBe("{yellow-fg}unreachable{/yellow-fg}",);
  });

  it("fails closed to red for unknown and any other status", () => {
    expect(statusMarkup(provider("unknown",),),).toBe("{red-fg}unknown{/red-fg}",);
    expect(statusMarkup(provider("down",),),).toBe("{red-fg}down{/red-fg}",);
  });
});

describe("roleLine", () => {
  const role = (overrides: Partial<ResolvedRole> = {},): ResolvedRole => ({
    role: "chat",
    provider: "openai",
    model: "gpt-4o",
    source: "db",
    ...overrides,
  });

  it("pads role and target columns and tags a db override green", () => {
    expect(roleLine(role(),),).toBe(
      `{bold}chat${" ".repeat(7,)}{/bold} openai / gpt-4o${" ".repeat(23,)} {green-fg}[db]{/green-fg}`,
    );
  });

  it("renders an unset pair and gray config/default source tags", () => {
    const expectedPrefix = `{bold}general${" ".repeat(4,)}{/bold} (unset)${" ".repeat(31,)}`;
    expect(roleLine(role({ role: "general", provider: "", model: "", source: "config", },),),).toBe(
      `${expectedPrefix} {gray-fg}[config]{/gray-fg}`,
    );

    expect(roleLine(role({ role: "general", provider: "", model: "x", source: "default", },),),).toBe(
      `${expectedPrefix} {gray-fg}[default]{/gray-fg}`,
    );
  });
});

describe("providerLine", () => {
  it("renders label, status, model count, latency and red error", () => {
    const provider: ProviderSummary = {
      name: "openai",
      label: "OpenAI",
      status: "healthy",
      modelCount: 2,
      latencyMs: 12,
      error: "conn refused",
    };

    expect(providerLine(provider,),).toBe(
      `OpenAI${" ".repeat(10,)} {green-fg}healthy{/green-fg} 2 model(s)  12ms  {red-fg}conn refused{/red-fg}`,
    );
  });

  it("falls back to name when label is empty and omits optional latency/error", () => {
    const provider: ProviderSummary = {
      name: "ollama",
      label: "",
      status: "unreachable",
      modelCount: 0,
    };

    expect(providerLine(provider,),).toBe(
      `ollama${" ".repeat(10,)} {yellow-fg}unreachable{/yellow-fg} 0 model(s)`,
    );
  });
});
