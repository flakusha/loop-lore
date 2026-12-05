// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the external-tools prompt section — the opt-in rtk/lean-ctx
 * catalog that only renders when LOOP_LORE_EXTERNAL_TOOLS=1.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { TOOL_CATALOG_HASH, } from "../../../harness/tool-catalog";
import { PROMPT_SECTIONS, } from "../registry";
import type { AssembleContext, } from "../types";
import { externalToolsSection, } from "./external-tools";

const ENV_FLAG = "LOOP_LORE_EXTERNAL_TOOLS";

function ctx(): AssembleContext {
  return { params: {}, } as unknown as AssembleContext;
}

describe("externalToolsSection", () => {
  let saved: string | undefined;

  beforeEach(() => {
    saved = process.env[ENV_FLAG];
  },);

  afterEach(() => {
    if (saved === undefined) {
      delete process.env[ENV_FLAG];
    } else {
      process.env[ENV_FLAG] = saved;
    }
  },);

  test("disabled when the flag is absent", () => {
    delete process.env[ENV_FLAG];
    expect(externalToolsSection.enabled(ctx(),),).toBe(false,);
  });

  test("disabled when the flag is not exactly 1", () => {
    process.env[ENV_FLAG] = "true";
    expect(externalToolsSection.enabled(ctx(),),).toBe(false,);
  });

  test("enabled and builds one system message naming both tools", async () => {
    process.env[ENV_FLAG] = "1";
    expect(externalToolsSection.enabled(ctx(),),).toBe(true,);

    const out = await externalToolsSection.build(ctx(),);
    expect(out.length,).toBe(1,);
    expect(out[0]?.role,).toBe("system",);
    const content = out[0]?.content as string;
    expect(content,).toContain("rtk_run",);
    expect(content,).toContain("ctx_call",);
    expect(content,).toContain("two-track",);
    expect(content,).toContain(TOOL_CATALOG_HASH,);
    expect(content,).toContain("ast_grep_search",);
    expect(content,).toContain("ast_grep_rewrite",);
  });

  test("registered in the prompt section pipeline", () => {
    expect(PROMPT_SECTIONS.map((s,) => s.name),).toContain("externalTools",);
  });
});
