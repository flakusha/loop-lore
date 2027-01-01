// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * A symlink inside a skill directory must not escape it: the loader resolves
 * the target before reading, so a link pointing outside the skill directory
 * is refused instead of being followed.
 */
import { afterEach, describe, expect, test, } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile, } from "node:fs/promises";
import { join, resolve, } from "node:path";
import { loadSkillCatalog, loadSkillDocument, readSkillFile, } from "./loader";

let root = "";

afterEach(async () => {
  if (root) { await rm(root, { recursive: true, force: true, },); }
  root = "";
},);

describe("skill file symlink containment", () => {
  test("a link pointing outside the skill directory is refused", async () => {
    const scratch = resolve(import.meta.dir, "../../../.tmp",);
    await mkdir(scratch, { recursive: true, },);
    root = await mkdtemp(join(scratch, "llra-skill-symlink-",),);

    const skillDir = join(root, ".agents", "skills", "demo",);
    await mkdir(skillDir, { recursive: true, },);
    await writeFile(
      join(skillDir, "SKILL.md",),
      "---\nname: demo\ndescription: demo skill\n---\n\n# demo\n",
    );

    const secret = join(root, "secret.md",);
    await writeFile(secret, "top secret\n",);
    await symlink(secret, join(skillDir, "leak.md",),);

    await expect(readSkillFile({ root, name: "demo", file: "leak.md", },),).rejects.toThrow(
      /escapes the skill directory/,
    );
  });

  test("a SKILL.md symlink escaping the skill directory is not catalogued", async () => {
    const scratch = resolve(import.meta.dir, "../../../.tmp",);
    await mkdir(scratch, { recursive: true, },);
    root = await mkdtemp(join(scratch, "llra-skill-symlink-",),);

    const skillDir = join(root, ".agents", "skills", "demo",);
    await mkdir(skillDir, { recursive: true, },);
    const secret = join(root, "outside", "SKILL.md",);
    await mkdir(join(root, "outside",), { recursive: true, },);
    await writeFile(
      secret,
      "---\nname: demo\ndescription: escaped skill\n---\n\n# escaped\n",
    );

    await symlink(secret, join(skillDir, "SKILL.md",),);

    const catalog = await loadSkillCatalog({ root, },);
    expect(catalog.items.map((item,) => item.name),).not.toContain("demo",);
    expect(catalog.issues.some((issue,) => issue.code === "skill_symlink_escape"),).toBe(true,);
    await expect(loadSkillDocument({ root, name: "demo", },),).resolves.toBeUndefined();
  });
});
