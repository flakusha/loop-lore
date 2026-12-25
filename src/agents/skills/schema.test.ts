// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import type { Frontmatter, } from "./frontmatter";
import { parseSkillMetadata, } from "./schema";
import type { SkillTrust, } from "./types";

const PATH = "/root/.agents/skills/git-review/SKILL.md";
const TRUST: SkillTrust = {
  tier: "repo-local",
  source: ".agents/skills",
  acknowledged: false,
  quarantined: false,
};

function frontmatter(
  fields: Record<string, string>,
  lists: Record<string, string[]> = {},
): Frontmatter {
  return { fields, lists, body: "", head: "", };
}

function issuesFor(options: Parameters<typeof parseSkillMetadata>[0],) {
  const result = parseSkillMetadata(options,);
  return { result, codes: result.issues.map((issue,) => issue.code), };
}

describe("parseSkillMetadata", () => {
  test("returns a complete summary, tools, and related skills for valid input", () => {
    const result = parseSkillMetadata({
      frontmatter: frontmatter(
        { name: "git-review", description: "Reviews diffs", version: "2.1.0", },
        {
          tools: ["read_file", "git-diff",],
          tags: ["git", "review",],
          related_skills: ["alpha-skill",],
        },
      ),
      path: PATH,
      trust: TRUST,
    },);

    expect(result.issues,).toEqual([],);
    expect(result.summary,).toEqual({
      name: "git-review",
      description: "Reviews diffs",
      version: "2.1.0",
      tags: ["git", "review",],
      path: PATH,
      trust: TRUST,
    },);

    expect(result.tools,).toEqual(["read_file", "git-diff",],);
    expect(result.relatedSkills,).toEqual(["alpha-skill",],);
  });

  test("omits version from the summary when frontmatter has none", () => {
    const result = parseSkillMetadata({
      frontmatter: frontmatter({ name: "plain-skill", description: "Does things", },),
      path: PATH,
      trust: TRUST,
    },);

    expect(result.issues,).toEqual([],);
    expect(result.summary,).toBeDefined();
    if (result.summary) {
      expect("version" in result.summary,).toBe(false,);
    }
  });

  test("prefers namespaced tools, tags, and related skills over plain keys", () => {
    const result = parseSkillMetadata({
      frontmatter: frontmatter(
        { name: "precedence", description: "Uses namespaced metadata", },
        {
          "metadata.agents.tools": ["meta_tool",],
          tools: ["plain_tool",],
          "metadata.agents.tags": ["meta-tag",],
          tags: ["plain-tag",],
          "metadata.agents.related_skills": ["meta-related",],
          related_skills: ["plain-related",],
          "metadata.agents.relatedSkills": ["camel-meta",],
          relatedSkills: ["camel",],
        },
      ),
      path: PATH,
      trust: TRUST,
    },);

    expect(result.issues,).toEqual([],);
    expect(result.tools,).toEqual(["meta_tool",],);
    expect(result.relatedSkills,).toEqual(["meta-related",],);
    expect(result.summary?.tags,).toEqual(["meta-tag",],);
  });

  test("falls back to plain and camelCase keys when namespaced ones are absent", () => {
    const result = parseSkillMetadata({
      frontmatter: frontmatter(
        { name: "fallback", description: "Uses fallback metadata", },
        {
          tools: ["plain_tool",],
          tags: ["plain-tag",],
          relatedSkills: ["camel-related",],
        },
      ),
      path: PATH,
      trust: TRUST,
    },);

    expect(result.issues,).toEqual([],);
    expect(result.tools,).toEqual(["plain_tool",],);
    expect(result.relatedSkills,).toEqual(["camel-related",],);
    expect(result.summary?.tags,).toEqual(["plain-tag",],);
  });

  test("accepts a description at exactly 1024 bytes and rejects one over", () => {
    const atLimit = parseSkillMetadata({
      frontmatter: frontmatter({ name: "byte-limit", description: "a".repeat(1024,), },),
      path: PATH,
      trust: TRUST,
    },);

    expect(atLimit.issues,).toEqual([],);
    expect(atLimit.summary?.description.length,).toBe(1024,);

    const overLimit = issuesFor({
      frontmatter: frontmatter({ name: "byte-limit", description: "a".repeat(1025,), },),
      path: PATH,
      trust: TRUST,
    },);

    expect(overLimit.codes,).toEqual(["skill_description_too_long",],);
    expect(overLimit.result.summary,).toBeUndefined();

    // Multi-byte UTF-8 counts bytes, not characters: 512 * 2 = 1024 accepted.
    const multiByteOk = parseSkillMetadata({
      frontmatter: frontmatter({ name: "byte-limit", description: "é".repeat(512,), },),
      path: PATH,
      trust: TRUST,
    },);

    expect(multiByteOk.issues,).toEqual([],);

    const multiByteOver = issuesFor({
      frontmatter: frontmatter({ name: "byte-limit", description: "é".repeat(513,), },),
      path: PATH,
      trust: TRUST,
    },);

    expect(multiByteOver.codes,).toEqual(["skill_description_too_long",],);
  });

  test("rejects invalid names and reports the input path", () => {
    for (const name of ["", "Upper", "has space", "double--dash", "-leading", "trailing-", "under_score",]) {
      const { result, codes, } = issuesFor({
        frontmatter: frontmatter({ name, description: "ok", },),
        path: PATH,
        trust: TRUST,
      },);

      expect(codes,).toEqual(["skill_name_invalid",],);
      expect(result.issues[0]?.path,).toBe(PATH,);
    }

    for (const name of ["a", "git-review", "v2-tool-1",]) {
      const result = parseSkillMetadata({
        frontmatter: frontmatter({ name, description: "ok", },),
        path: PATH,
        trust: TRUST,
      },);

      expect(result.issues,).toEqual([],);
    }
  });

  test("rejects missing descriptions and invalid semver versions", () => {
    const missing = issuesFor({
      frontmatter: frontmatter({ name: "no-desc", },),
      path: PATH,
      trust: TRUST,
    },);

    expect(missing.codes,).toEqual(["skill_description_missing",],);

    for (const version of ["1.2", "v1.2.3", "1.2.x",]) {
      const { codes, } = issuesFor({
        frontmatter: frontmatter({ name: "bad-version", description: "ok", version, },),
        path: PATH,
        trust: TRUST,
      },);

      expect(codes,).toEqual(["skill_version_invalid",],);
    }

    const prerelease = parseSkillMetadata({
      frontmatter: frontmatter({ name: "pre", description: "ok", version: "1.2.3-beta.1", },),
      path: PATH,
      trust: TRUST,
    },);

    expect(prerelease.issues,).toEqual([],);
    expect(prerelease.summary?.version,).toBe("1.2.3-beta.1",);
  });

  test("rejects invalid tool names", () => {
    for (const tool of ["Read_File", "1tool", "bad tool", "with.dot", "",]) {
      const { result, codes, } = issuesFor({
        frontmatter: frontmatter({ name: "ok-skill", description: "ok", }, { tools: [tool,], },),
        path: PATH,
        trust: TRUST,
      },);

      expect(codes,).toEqual(["skill_tool_invalid",],);
      expect(result.issues[0]?.message,).toContain(tool,);
      expect(result.tools,).toEqual([],);
    }

    const valid = parseSkillMetadata({
      frontmatter: frontmatter(
        { name: "ok-skill", description: "ok", },
        { tools: ["a", "a1_b-c",], },
      ),
      path: PATH,
      trust: TRUST,
    },);

    expect(valid.issues,).toEqual([],);
    expect(valid.tools,).toEqual(["a", "a1_b-c",],);
  });

  test("rejects invalid related skill references", () => {
    for (const skill of ["", "Bad", "double--dash", "trailing-",]) {
      const { result, codes, } = issuesFor({
        frontmatter: frontmatter(
          { name: "ok-skill", description: "ok", },
          { related_skills: [skill,], },
        ),
        path: PATH,
        trust: TRUST,
      },);

      expect(codes,).toEqual(["skill_reference_invalid",],);
      expect(result.issues[0]?.message,).toContain(`"${skill}"`,);
    }
  });

  test("collects every issue in one pass and withholds the summary", () => {
    const { result, codes, } = issuesFor({
      frontmatter: frontmatter(
        { name: "Bad Name", version: "v1.2.3", },
        { tools: ["Bad Tool",], related_skills: ["Bad Ref",], },
      ),
      path: PATH,
      trust: TRUST,
    },);

    expect(codes,).toEqual([
      "skill_name_invalid",
      "skill_description_missing",
      "skill_version_invalid",
      "skill_tool_invalid",
      "skill_reference_invalid",
    ],);

    expect(result.summary,).toBeUndefined();
    expect(result.tools,).toEqual([],);
    expect(result.relatedSkills,).toEqual([],);
  });

  test("rejects empty frontmatter with name and description findings", () => {
    const { result, codes, } = issuesFor({
      frontmatter: frontmatter({},),
      path: PATH,
      trust: TRUST,
    },);

    expect(codes,).toEqual(["skill_name_invalid", "skill_description_missing",],);
    expect(result.summary,).toBeUndefined();
  });
});
