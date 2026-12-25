// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Discovery precedence, quarantine and validation tests — no real FS. */
import { describe, expect, test, } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, } from "node:fs";
import path from "node:path";
import {
  diffSkillVersions,
  loadSkillCatalog,
  loadSkillDocument,
  readSkillFile,
  rollbackSkillVersion,
  snapshotSkillVersion,
} from "./loader";
import type { SkillFs, SkillFsEntry, } from "./types";

const ROOT = "/root";

/**
 * An in-memory filesystem keyed by workspace-relative paths.
 * @param files - relative path → text
 * @returns an injectable SkillFs
 */
function fakeFs(files: Record<string, string>,): SkillFs {
  return {
    listEntries: async (path: string,) => {
      const prefix = path === ROOT ? "" : `${path.slice(ROOT.length + 1,)}/`;
      const found = new Map<string, SkillFsEntry>();
      for (const key of Object.keys(files,)) {
        if (prefix !== "" && !key.startsWith(prefix,)) { continue; }
        const rest = prefix === "" ? key : key.slice(prefix.length,);
        const [head,] = rest.split("/",);
        if (!head) { continue; }
        const isFile = !rest.includes("/",);
        const prior = found.get(head,);
        if (!prior || !prior.isFile) { found.set(head, { name: head, isDirectory: !isFile, isFile, },); }
      }

      return [...found.values(),];
    },
    readText: async (path: string,) => {
      const key = path.slice(ROOT.length + 1,);
      const text = files[key];
      if (text === undefined) { throw new Error(`missing ${key}`,); }
      return text;
    },
    writeText: async (path: string, text: string,) => {
      files[path.slice(ROOT.length + 1,)] = text;
    },
  };
}

/**
 * Minimal valid SKILL.md text.
 * @param name - frontmatter name
 * @param description - frontmatter description
 * @returns markdown text
 */
function skill(name: string, description: string,): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\nBody ${name}.\n`;
}

describe("cross-vendor skill discovery", () => {
  test("repo-local wins and lower-precedence duplicates are reported", async () => {
    const fs = fakeFs({
      ".agents/skills/demo/SKILL.md": skill("demo", "repo demo",),
      ".claude/skills/demo/SKILL.md": skill("demo", "claude demo",),
      ".opencode/skills/demo/SKILL.md": skill("demo", "opencode demo",),
      ".gemini/skills/other/SKILL.md": skill("other", "community demo",),
    },);

    const result = await loadSkillCatalog({ root: ROOT, fs, },);
    expect(result.items.map((item,) => item.name),).toEqual(["demo", "other",],);
    expect(result.items[0]!.trust,).toEqual({
      tier: "repo-local",
      source: ".agents/skills",
      acknowledged: false,
      quarantined: false,
    },);

    expect(result.items[1]!.trust.quarantined,).toBe(true,);
    expect(result.issues.filter((issue,) => issue.code === "skill_shadowed"),).toHaveLength(2,);
  });

  test("acknowledgement is per source:name, never global", async () => {
    const files = {
      ".claude/skills/demo/SKILL.md": skill("demo", "claude",),
      ".gemini/skills/demo/SKILL.md": skill("demo", "gemini",),
    };

    const before = await loadSkillCatalog({ root: ROOT, fs: fakeFs(files,), },);
    expect(before.items[0]!.trust.quarantined,).toBe(true,);

    const after = await loadSkillCatalog({
      root: ROOT,
      fs: fakeFs(files,),
      acknowledged: new Set([".claude/skills:demo",],),
    },);

    expect(after.items[0]!.trust,).toEqual({
      tier: "vendored",
      source: ".claude/skills",
      acknowledged: true,
      quarantined: false,
    },);

    expect(after.issues.some((issue,) => issue.code === "skill_shadowed"),).toBe(true,);
  });

  test("invalid frontmatter is reported and never enters the catalog", async () => {
    const fs = fakeFs({ ".agents/skills/broken/SKILL.md": "---\ndescription: no name\n---\n", },);
    const result = await loadSkillCatalog({ root: ROOT, fs, },);
    expect(result.items,).toEqual([],);
    expect(result.issues.map((issue,) => issue.code),).toContain("skill_name_invalid",);
  });

  test("bodies stay deferred until one skill is loaded", async () => {
    const fs = fakeFs({ ".agents/skills/demo/SKILL.md": skill("demo", "repo demo",), },);
    const { items, } = await loadSkillCatalog({ root: ROOT, fs, },);
    expect("body" in items[0]!,).toBe(false,);
    const document = await loadSkillDocument({ root: ROOT, fs, name: "demo", },);
    expect(document?.body,).toContain("Body demo.",);
    expect(document?.tools,).toEqual([],);
  });

  test("loader itself refuses quarantined bodies, not only the tool wrapper", async () => {
    const fs = fakeFs({
      ".claude/skills/demo/SKILL.md": skill("demo", "vendored",),
      ".claude/skills/demo/notes.txt": "aux",
    },);

    expect(await loadSkillDocument({ root: ROOT, fs, name: "demo", },),).toBeUndefined();
    await expect(readSkillFile({ root: ROOT, fs, name: "demo", file: "notes.txt", },),).rejects.toThrow("quarantined",);
    const acked = await loadSkillDocument({
      root: ROOT,
      fs,
      name: "demo",
      acknowledged: new Set([".claude/skills:demo",],),
    },);

    expect(acked?.body,).toContain("Body demo.",);
  });
});

describe("readSkillFile containment", () => {
  test("refuses a symlink that escapes the skill directory", async () => {
    const root = mkdtempSync(path.join(process.cwd(), ".tmp", "skill-root-",),);
    const skillDir = path.join(root, ".agents", "skills", "demo",);
    try {
      mkdirSync(skillDir, { recursive: true, },);
      writeFileSync(path.join(skillDir, "SKILL.md",), skill("demo", "demo skill",),);
      writeFileSync(path.join(root, "secret.txt",), "outside",);
      symlinkSync(path.join(root, "secret.txt",), path.join(skillDir, "notes",),);

      let error: unknown;
      try {
        await readSkillFile({ root, name: "demo", file: "notes", },);
      } catch (caught) {
        error = caught;
      }

      expect(String(error,),).toContain("escapes the skill directory",);
    } finally {
      rmSync(root, { recursive: true, force: true, },);
    }
  });
});

describe("instruction-only skill versions", () => {
  test("snapshots capture instructions only, never frontmatter config", async () => {
    const fs = fakeFs({ ".agents/skills/demo/SKILL.md": skill("demo", "repo demo",), },);
    const snapshot = await snapshotSkillVersion({
      root: ROOT,
      fs,
      name: "demo",
      createdAt: "2026-01-01T00:00:00.000Z",
    },);

    expect(snapshot.instruction,).toBe("\n# demo\n\nBody demo.\n",);
    expect(Object.keys(snapshot,).sort(),).toEqual(["createdAt", "id", "instruction", "name",],);
    expect(JSON.stringify(snapshot,),).not.toContain("repo demo",);
    expect(snapshot.id,).toMatch(/^[0-9a-f]{64}$/,);
  });

  test("diff detects instruction changes and ignores config-only edits", async () => {
    const before = await snapshotSkillVersion({
      root: ROOT,
      fs: fakeFs({ ".agents/skills/demo/SKILL.md": skill("demo", "repo demo",), },),
      name: "demo",
    },);

    const configOnly = await snapshotSkillVersion({
      root: ROOT,
      fs: fakeFs({ ".agents/skills/demo/SKILL.md": skill("demo", "operator description",), },),
      name: "demo",
    },);

    expect(diffSkillVersions(before, configOnly,).changed,).toBe(false,);

    const bodyChanged = await snapshotSkillVersion({
      root: ROOT,
      fs: fakeFs({
        ".agents/skills/demo/SKILL.md": skill("demo", "repo demo",).replace("Body demo.", "Body demo v2.",),
      },),
      name: "demo",
    },);

    const diff = diffSkillVersions(before, bodyChanged,);
    expect(diff.changed,).toBe(true,);
    expect(diff.added,).toContain("Body demo v2.",);
    expect(diff.removed,).toContain("Body demo.",);
  });

  test("rollback restores instructions but preserves current config", async () => {
    const fs = fakeFs({ ".agents/skills/demo/SKILL.md": skill("demo", "repo demo",), },);
    const snapshot = await snapshotSkillVersion({ root: ROOT, fs, name: "demo", },);
    const skillPath = "/root/.agents/skills/demo/SKILL.md";
    await fs.writeText!(skillPath, skill("demo", "operator description",).replace("Body demo.", "Body edited.",),);

    await rollbackSkillVersion({ root: ROOT, fs, name: "demo", snapshot, },);
    const text = await fs.readText(skillPath,);
    expect(text,).toContain("description: operator description",);
    expect(text,).not.toContain("Body edited.",);
    expect(text,).toContain("Body demo.",);
    expect((await snapshotSkillVersion({ root: ROOT, fs, name: "demo", },)).instruction,).toBe(snapshot.instruction,);

    await expect(rollbackSkillVersion({ root: ROOT, fs, name: "demo", snapshot: { ...snapshot, name: "other", }, },),)
      .rejects.toThrow("different skill",);
  });

  test("SKILL.md and auxiliary files are inert instruction text, never executed", async () => {
    const body = "\n# demo\n\n```python\nprint('never run')\n```\n";
    const text = `---\nname: demo\ndescription: demo skill\nmetadata:\n  agents:\n    script: run.py\n---\n${body}`;
    const fs = fakeFs({
      ".agents/skills/demo/SKILL.md": text,
      ".agents/skills/demo/tool.py": "print('aux text')\n",
    },);

    expect((await loadSkillDocument({ root: ROOT, fs, name: "demo", },))?.body,).toBe(body,);
    expect(await readSkillFile({ root: ROOT, fs, name: "demo", file: "tool.py", },),).toBe("print('aux text')\n",);
  });
});
