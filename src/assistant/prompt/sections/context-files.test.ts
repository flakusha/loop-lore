// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Gate and byte-identity tests for the context-files prompt section. */
import { describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { existsSync, statSync, } from "node:fs";
import { join, } from "node:path";
import type { Config, } from "../../../config/schema";
import type { DB, } from "../../../db/schema";
import { PROMPT_SECTIONS, } from "../registry";
import type { AssembleContext, } from "../types";
import { contextFilesSection, } from "./context-files";

/**
 * @param options - repo-access flag, chat config and optional internal paths
 * @returns a minimal assembly context
 */
function ctx(
  repoAccess: boolean | undefined,
  gmConfig?: string | null,
  contextPaths?: readonly string[],
): AssembleContext {
  const harness: Record<string, unknown> = { acp: { enabled: false, profiles: [], }, };
  if (repoAccess !== undefined) { harness.repoAccess = { enabled: repoAccess, }; }
  const config = { harness, };
  return {
    db: {} as Kysely<DB>,
    actor: {
      id: "actor-1",
      display_name: "A",
      system_prompt: null,
      description: null,
      personality: null,
      scenario: null,
      post_history_instructions: null,
      mes_example: null,
      agent_role: null,
    },
    chat: {
      id: "chat-1",
      mode: "chat",
      world_id: null,
      current_location_id: null,
      gm_config: gmConfig ?? null,
    },
    params: {
      actorId: "actor-1",
      chatId: "chat-1",
      modelId: "test-model",
      ...(contextPaths === undefined ? {} : { contextPaths, }),
    },
    isStory: false,
    tokenBudget: 32_000,
    config: config as unknown as Config,
  };
}

describe("contextFilesSection", () => {
  test("registered immediately after the system section", () => {
    const names = PROMPT_SECTIONS.map((section,) => section.name);
    expect(names.indexOf("contextFiles",),).toBe(names.indexOf("system",) + 1,);
  });

  test("ordinary chats stay byte-identical: disabled and empty", async () => {
    const baseline = ctx(undefined, '{"contextPaths":["src"]}',);
    expect(contextFilesSection.enabled(baseline,),).toBe(false,);
    expect(await contextFilesSection.build(baseline,),).toEqual([],);

    const off = ctx(false, '{"contextPaths":["src"]}',);
    expect(contextFilesSection.enabled(off,),).toBe(false,);
    expect(await contextFilesSection.build(off,),).toEqual([],);
  });

  test("no usable paths emits nothing even with repo access enabled", async () => {
    const enabled = ctx(true, '{"contextPaths":[1,2]}',);
    expect(contextFilesSection.enabled(enabled,),).toBe(false,);
    expect(await contextFilesSection.build(enabled,),).toEqual([],);
  });

  test("repo access enabled emits the repo context files", async () => {
    const enabled = ctx(true, null, [".",],);
    const built = await contextFilesSection.build(enabled,);
    const rootAgents = join(process.cwd(), "AGENTS.md",);
    const size = existsSync(rootAgents,) ? statSync(rootAgents,).size : 0;
    if (size >= 16 * 1024) {
      expect(built,).toEqual([],);
      return;
    }

    expect(built.length,).toBe(1,);
    expect(built[0]?.role,).toBe("system",);
    expect(built[0]?.content,).toContain("context_files",);
  });

  test("repo access plus a valid path activates the section", () => {
    expect(contextFilesSection.enabled(ctx(true, '{"contextPaths":["src"]}',),),).toBe(true,);
    expect(contextFilesSection.enabled(ctx(true, null, ["src",],),),).toBe(true,);
  });
});
