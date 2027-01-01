// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Deferred catalog, quarantine refusal and scoped auxiliary reads. */
import { describe, expect, test, } from "bun:test";
import type { ToolResult, } from "../../plugins/types";
import { createDiscoverSkillsTool, createSkillsTool, DISCOVER_SKILLS, SKILLS, } from "./tool";
import type { SkillFs, } from "./types";

const ROOT = "/root";
const FILES: Record<string, string> = {
  ".agents/skills/alpha/SKILL.md":
    "---\nname: alpha\ndescription: trusted skill\nmetadata:\n  agents:\n    tools: [read_file]\n---\n\n# Alpha\n\nBody.\n",
  ".agents/skills/alpha/references/extra.md": "extra text",
  ".claude/skills/beta/SKILL.md": "---\nname: beta\ndescription: vendored skill\n---\n\n# Beta\n\nBody.\n",
};

/** @returns an in-memory filesystem over FILES */
function fakeFs(): SkillFs {
  return {
    listEntries: async (path: string,) => {
      const prefix = path === ROOT ? "" : `${path.slice(ROOT.length + 1,)}/`;
      const names = new Map<string, boolean>();
      for (const key of Object.keys(FILES,)) {
        if (prefix !== "" && !key.startsWith(prefix,)) { continue; }
        const rest = prefix === "" ? key : key.slice(prefix.length,);
        const [head,] = rest.split("/",);
        if (head) { names.set(head, !rest.includes("/",),); }
      }

      return [...names.entries(),].map(([name, isFile,],) => ({ name, isFile, isDirectory: !isFile, }));
    },
    readText: async (path: string,) => {
      const text = FILES[path.slice(ROOT.length + 1,)];
      if (text === undefined) { throw new Error("missing file",); }
      return text;
    },
  };
}

/**
 * @param result - tool result to decode
 * @returns the structured JSON payload
 */
function payload(result: ToolResult,): Record<string, unknown> {
  return JSON.parse(result.content,) as Record<string, unknown>;
}

describe("native skills tool", () => {
  test("list exposes names only and marks vendored skills quarantined", async () => {
    const tool = createSkillsTool({ root: ROOT, fs: fakeFs(), },);
    expect(tool.name,).toBe(SKILLS,);
    const result = await tool.handler({ operation: "list", },);
    expect(result.isError,).toBe(false,);
    const skills = payload(result,).skills as Record<string, unknown>[];
    expect(skills.map((skill,) => skill.name),).toEqual(["alpha", "beta",],);
    expect(skills[0]!.quarantined,).toBe(false,);
    expect(skills[1]!.quarantined,).toBe(true,);
    for (const skill of skills) { expect("body" in skill,).toBe(false,); }
  });

  test("a quarantined skill refuses load until acknowledged by source:name", async () => {
    const refused = await createSkillsTool({ root: ROOT, fs: fakeFs(), },).handler({
      operation: "load",
      name: "beta",
    },);

    expect(refused.isError,).toBe(true,);
    expect(payload(refused,).error,).toBe("skills_quarantined",);

    const allowed = await createSkillsTool({
      root: ROOT,
      fs: fakeFs(),
      acknowledged: new Set([".claude/skills:beta",],),
    },).handler({ operation: "load", name: "beta", },);

    expect(allowed.isError,).toBe(false,);
    expect(String(payload(allowed,).body,),).toContain("# Beta",);
  });

  test("load materializes one body and read stays inside the skill directory", async () => {
    const tool = createSkillsTool({ root: ROOT, fs: fakeFs(), },);
    const loaded = await tool.handler({ operation: "load", name: "alpha", },);
    expect(payload(loaded,).tools,).toEqual(["read_file",],);
    const extra = await tool.handler({ operation: "read", name: "alpha", path: "references/extra.md", },);
    expect(payload(extra,).content,).toBe("extra text",);
    const escape = await tool.handler({ operation: "read", name: "alpha", path: "../beta/SKILL.md", },);
    expect(escape.isError,).toBe(true,);
    expect(payload(escape,).error,).toBe("skills_failed",);
  });

  test("invalid operations and unknown names fail closed", async () => {
    const tool = createSkillsTool({ root: ROOT, fs: fakeFs(), },);
    expect(payload(await tool.handler({ operation: "nope", },),).error,).toBe("skills_operation_invalid",);
    expect(payload(await tool.handler({ operation: "load", name: "missing", },),).error,).toBe("skills_unknown",);
  });

  test("discover_skills returns names only, never descriptions or bodies", async () => {
    const tool = createDiscoverSkillsTool({ root: ROOT, fs: fakeFs(), },);
    expect(tool.name,).toBe(DISCOVER_SKILLS,);
    const result = await tool.handler({},);
    expect(result.isError,).toBe(false,);
    expect(payload(result,).skills,).toEqual(["alpha", "beta",],);
    // Names-only: neither a description nor a body leaks into the payload.
    expect(result.content,).not.toContain("trusted skill",);
    expect(result.content,).not.toContain("Body.",);
  });
});
