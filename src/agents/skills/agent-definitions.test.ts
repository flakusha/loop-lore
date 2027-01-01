// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Agent-definition schema tests: skills only, no tool or route grants. */
import { describe, expect, test, } from "bun:test";
import { parseFrontmatter, } from "./frontmatter";
import { loadAgentDefinitions, } from "./loader";
import { executableSkillsFor, parseAgentDefinition, } from "./schema";
import type { SkillFs, SkillFsEntry, SkillSummary, } from "./types";

const ROOT = "/root";

/**
 * In-memory filesystem for `.agents/agents/*.md`.
 * @param files - relative path → text
 * @returns an injectable SkillFs
 */
function fakeFs(files: Record<string, string>,): SkillFs {
  return {
    listEntries: async (path: string,) => {
      if (path !== `${ROOT}/.agents/agents`) { return []; }
      return Object.keys(files,).filter((key,) => key.startsWith(".agents/agents/",))
        .map((key,) => key.slice(".agents/agents/".length,))
        .map((name,) => ({ name, isDirectory: false, isFile: true, } satisfies SkillFsEntry));
    },
    readText: async (path: string,) => {
      const text = files[path.slice(ROOT.length + 1,)];
      if (text === undefined) { throw new Error("missing file",); }
      return text;
    },
  };
}

/**
 * @param name - definition name
 * @param extra - extra frontmatter lines
 * @returns markdown text
 */
function agent(name: string, extra = "",): string {
  return `---\nname: ${name}\ndescription: review work\n${extra}---\n\nInstructions.\n`;
}

/** One trusted and one quarantined catalog row. */
const catalog: readonly SkillSummary[] = [
  {
    name: "alpha",
    description: "trusted",
    path: "/root/.agents/skills/alpha/SKILL.md",
    tags: [],
    trust: { tier: "repo-local", source: ".agents/skills", acknowledged: false, quarantined: false, },
  },
  {
    name: "beta",
    description: "quarantined",
    path: "/root/.claude/skills/beta/SKILL.md",
    tags: [],
    trust: { tier: "vendored", source: ".claude/skills", acknowledged: false, quarantined: true, },
  },
];

describe("agent definitions", () => {
  test("skills references validate against the discovered catalog", async () => {
    const fs = fakeFs({
      ".agents/agents/reviewer.md": agent("reviewer", "skills: [alpha, beta]\n",),
      ".agents/agents/unknown.md": agent("unknown", "skills: [gamma]\n",),
    },);

    const result = await loadAgentDefinitions({
      root: ROOT,
      fs,
      knownSkills: new Set(catalog.map((skill,) => skill.name),),
    },);

    expect(result.items.map((item,) => item.name),).toEqual(["reviewer",],);
    const unknown = result.issues.find((issue,) => issue.code === "agent_skill_unknown");
    expect(unknown?.message,).toContain("gamma",);
  });

  test("tools and routes are rejected at any nesting depth", () => {
    const parsed = parseAgentDefinition({
      frontmatter: parseFrontmatter(agent("bad", "tools: [shell]\nmetadata:\n  agents:\n    routes: [/api/x]\n",),),
      path: "bad.md",
    },);

    expect(parsed.definition,).toBeUndefined();
    expect(parsed.issues.map((issue,) => issue.code),).toEqual(["agent_tools_forbidden", "agent_routes_forbidden",],);
  });

  test("quarantined skill references never become executable", () => {
    const parsed = parseAgentDefinition({
      frontmatter: parseFrontmatter(agent("reviewer", "skills: [alpha, beta]\n",),),
      path: "reviewer.md",
    },);

    expect(parsed.definition && executableSkillsFor(parsed.definition, catalog,).map((skill,) => skill.name),)
      .toEqual(["alpha",],);
  });
});
