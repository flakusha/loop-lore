// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

//
// src/characters/sources/registry.ts
//
// Process-global registry for remote character sources, mirroring
// src/generation/providers/registry.ts. Sources register by `id`
// (first registration wins); routes fall back to
// `defaultCharacterSources()` when no sources are injected.

import { CharaVaultSource, } from "./charavault";
import { ChubSource, } from "./chub";
import type { CharacterSource, } from "./types";

const registry = new Map<string, CharacterSource>();

/**
 * Register a character source by its `id`. Idempotent — first
 * registration wins; registering a duplicate id is a silent no-op.
 * @param source - the source to register
 * @returns {void}
 */
export function registerCharacterSource(source: CharacterSource,): void {
  if (registry.has(source.id,)) {
    return;
  }

  registry.set(source.id, source,);
}

/**
 * @param id - the source id to look up
 * @returns {CharacterSource | undefined}
 */
export function getCharacterSource(id: string,): CharacterSource | undefined {
  return registry.get(id,);
}

/**
 * Remove a character source from the registry.
 *
 * WARNING: the registry is process-global. Test suites must unregister
 * every source they register — a leftover fake silently pollutes the
 * defaults of every later suite sharing the process.
 * @param id - the source id to remove
 * @returns {void}
 */
export function unregisterCharacterSource(id: string,): void {
  registry.delete(id,);
}

/**
 * @returns {CharacterSource[]} registered sources in insertion order
 */
export function listCharacterSources(): CharacterSource[] {
  return Array.from(registry.values(),);
}

/**
 * Find the first registered source claiming `host` (case-insensitive).
 * @param host - the host to match against each source's hosts
 * @returns {CharacterSource | undefined}
 */
export function findCharacterSourceByHost(host: string,): CharacterSource | undefined {
  const needle = host.toLowerCase();
  return listCharacterSources().find((source,) =>
    source.hosts.some((candidate,) => candidate.toLowerCase() === needle)
  );
}

let chubSingleton: ChubSource | undefined;
let charavaultSingleton: CharaVaultSource | undefined;

/**
 * Registered sources with the built-in sources (Chub, CharaVault)
 * ensured: on first call process-wide singletons are registered, and
 * the same instances are reused (re-registered if unregistered).
 * @returns {CharacterSource[]}
 */
export function defaultCharacterSources(): CharacterSource[] {
  chubSingleton ??= new ChubSource();
  registerCharacterSource(chubSingleton,);
  charavaultSingleton ??= new CharaVaultSource();
  registerCharacterSource(charavaultSingleton,);
  return listCharacterSources();
}
