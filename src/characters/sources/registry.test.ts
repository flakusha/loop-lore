// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
//
// src/characters/sources/registry.test.ts
//
// Character-source registry: register/get/list order, duplicate
// first-wins, unregister, by-host lookup, and the Chub default.

import { afterEach, describe, expect, test, } from "bun:test";
import {
  defaultCharacterSources,
  findCharacterSourceByHost,
  getCharacterSource,
  listCharacterSources,
  registerCharacterSource,
  unregisterCharacterSource,
} from "./registry";
import type { CharacterSource, SourcePage, SourceSearchQuery, } from "./types";

class FakeSource implements CharacterSource {
  readonly hosts: readonly string[];

  constructor(
    readonly id: string,
    hosts: readonly string[] = [],
  ) {
    this.hosts = hosts;
  }

  health(): "ok" {
    return "ok";
  }

  async search(query: SourceSearchQuery,): Promise<SourcePage> {
    return { items: [], total: 0, page: query.page ?? 1, pageSize: query.pageSize ?? 20, };
  }

  async download(): Promise<Buffer> {
    return Buffer.alloc(0,);
  }
}

const registered: string[] = [];

function register(source: CharacterSource,): CharacterSource {
  registered.push(source.id,);
  registerCharacterSource(source,);
  return source;
}

afterEach(() => {
  // The registry is process-global: never leak fakes (or the default
  // singleton registration) into suites sharing this process.
  for (const id of registered.splice(0,)) {
    unregisterCharacterSource(id,);
  }

  unregisterCharacterSource("chub",);
},);

describe("character source registry", () => {
  test("register/get/list preserves insertion order", () => {
    const alpha = register(new FakeSource("alpha",),);
    const beta = register(new FakeSource("beta",),);

    expect(getCharacterSource("alpha",),).toBe(alpha,);
    expect(getCharacterSource("missing",),).toBeUndefined();
    expect(listCharacterSources(),).toEqual([alpha, beta,],);
  });

  test("duplicate register keeps the first source", () => {
    const first = register(new FakeSource("dup",),);
    registerCharacterSource(new FakeSource("dup",),);

    expect(getCharacterSource("dup",),).toBe(first,);
    expect(listCharacterSources(),).toEqual([first,],);
  });

  test("unregister removes the source", () => {
    const solo = register(new FakeSource("solo",),);
    unregisterCharacterSource("solo",);

    expect(getCharacterSource("solo",),).toBeUndefined();
    expect(listCharacterSources(),).not.toContain(solo,);
  });

  test("findCharacterSourceByHost matches case-insensitively", () => {
    const hosted = register(new FakeSource("hosted", ["Example.COM", "cdn.example.com",],),);

    expect(findCharacterSourceByHost("example.com",),).toBe(hosted,);
    expect(findCharacterSourceByHost("CDN.EXAMPLE.COM",),).toBe(hosted,);
    expect(findCharacterSourceByHost("elsewhere.example",),).toBeUndefined();
  });

  test("defaultCharacterSources contains chub and is stable across calls", () => {
    const first = defaultCharacterSources();
    const chub = first.find((source,) => source.id === "chub");

    expect(chub,).toBeDefined();
    expect(findCharacterSourceByHost("api.chub.ai",),).toBe(chub,);

    const second = defaultCharacterSources();

    expect(second,).toEqual(first,);
    expect(second.find((source,) => source.id === "chub"),).toBe(chub,);
  });
});
