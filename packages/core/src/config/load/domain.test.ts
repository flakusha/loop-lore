// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, test, } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import path from "node:path";
import { createConfigSchema, } from "../schema-class";
import { DOMAIN_ALIASES, DOMAINS, } from "./constants";
import { loadDomainConfigs, } from "./domain";

const cleanup: string[] = [];

function tempRoot(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "ll-domain-",),);
  cleanup.push(dir,);
  return dir;
}

afterEach(() => {
  for (const dir of cleanup.splice(0,)) {
    rmSync(dir, { recursive: true, force: true, },);
  }
},);

describe("loadDomainConfigs", () => {
  test("picks up a domain config present only in the main repo root when loading from a worktree directory", () => {
    const mainRoot = tempRoot();
    const worktree = tempRoot();
    mkdirSync(path.join(mainRoot, "configs",), { recursive: true, },);
    writeFileSync(
      path.join(mainRoot, "configs", "config.server.yaml",),
      "server:\n  port: 4321\n",
    );

    const base = structuredClone(createConfigSchema().defaults,);
    const merged = loadDomainConfigs(worktree, base, undefined, mainRoot,);

    expect(merged.server.port,).toBe(4321,);
  });

  test("worktree domain config overrides main repo root config", () => {
    const mainRoot = tempRoot();
    const worktree = tempRoot();
    mkdirSync(path.join(mainRoot, "configs",), { recursive: true, },);
    mkdirSync(path.join(worktree, "configs",), { recursive: true, },);
    writeFileSync(
      path.join(mainRoot, "configs", "config.server.yaml",),
      "server:\n  port: 4321\n",
    );

    writeFileSync(
      path.join(worktree, "configs", "config.server.yaml",),
      "server:\n  port: 9876\n",
    );

    const base = structuredClone(createConfigSchema().defaults,);
    const merged = loadDomainConfigs(worktree, base, undefined, mainRoot,);

    expect(merged.server.port,).toBe(9876,);
  });
});

describe("DOMAINS", () => {
  test("covers every shipped config section and drops stale transport", () => {
    const domains: string[] = [...DOMAINS,];
    for (const section of Object.keys(createConfigSchema().defaults,)) {
      const canonical = DOMAIN_ALIASES[section] ?? section;
      expect(domains,).toContain(canonical,);
    }

    for (
      const domain of [
        "assistant",
        "ageGate",
        "idempotency",
        "observability",
        "hooks",
        "seeding",
        "dynamicResponse",
        "templates",
        "characters",
        "items",
        "testing",
        "frontend",
        "cron",
        "features",
        "integrations",
        "harness",
        "rag",
      ]
    ) {
      expect(domains,).toContain(domain,);
    }

    expect(domains,).not.toContain("transport",);
  });

  test("loads previously unlisted domain files from an explicit configsDir", () => {
    const configsDir = tempRoot();
    writeFileSync(path.join(configsDir, "config.rag.yaml",), "rag:\n  topK: 3\n",);
    writeFileSync(path.join(configsDir, "config.assistant.yaml",), "assistant:\n  enabled: false\n",);
    writeFileSync(path.join(configsDir, "config.ageGate.yaml",), "ageGate:\n  minimumAge: 21\n",);
    writeFileSync(path.join(configsDir, "config.testing.yaml",), "testing:\n  llamaPort: 9999\n",);

    const base = structuredClone(createConfigSchema().defaults,);
    const merged = loadDomainConfigs(tempRoot(), base, configsDir,);

    expect(merged.rag.topK,).toBe(3,);
    expect(merged.assistant.enabled,).toBe(false,);
    expect(merged.ageGate.minimumAge,).toBe(21,);
    expect(merged.testing?.llamaPort,).toBe(9999,);
  });
});

describe("DOMAIN_ALIASES", () => {
  test("maps file-domain aliases to canonical loader domains", () => {
    expect(DOMAIN_ALIASES,).toEqual({
      db: "database",
      byoKey: "byokey",
    },);

    const domains: string[] = [...DOMAINS,];
    for (const [alias, canonical,] of Object.entries(DOMAIN_ALIASES,)) {
      expect(domains,).not.toContain(alias,);
      expect(domains,).toContain(canonical,);
    }
  });
});
