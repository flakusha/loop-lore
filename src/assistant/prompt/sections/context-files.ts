// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * JIT repo context section. Emits nothing unless the operator enabled the
 * repo-access tier AND the chat supplied workspace-relative context paths;
 * ordinary chats stay byte-identical to the pre-feature prompt.
 */
import { discoverContextFiles, } from "../../../agents/skills/context-files";
import { jsonParseOr, } from "../../../utils";
import { wrapSection, } from "../../xml-utils";
import type { AssembleContext, SectionBuilder, } from "../types";

/** Internal injection seam for harness callers (no PromptParams type change). */
interface ContextParams {
  contextPaths?: readonly string[];
}

/**
 * Read workspace-relative context targets from params or the chat's gm_config.
 * @param ctx - assembly context
 * @returns valid string paths, or an empty list
 */
function targetsFor(ctx: AssembleContext,): readonly string[] {
  const params = ctx.params as typeof ctx.params & ContextParams;
  if (Array.isArray(params.contextPaths,)) {
    return params.contextPaths.filter((path,): path is string => typeof path === "string");
  }

  if (!ctx.chat.gm_config) { return []; }
  const parsed = jsonParseOr<unknown>(ctx.chat.gm_config, null,);
  if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed,) && "contextPaths" in parsed) {
    const paths = (parsed as ContextParams).contextPaths;
    if (Array.isArray(paths,)) { return paths.filter((path,): path is string => typeof path === "string"); }
  }

  return [];
}

export const contextFilesSection: SectionBuilder = {
  name: "contextFiles",
  enabled: (ctx,) => ctx.config?.harness?.repoAccess?.enabled === true && targetsFor(ctx,).length > 0,
  build: async (ctx,) => {
    // The tier gate must hold here too, not only in enabled(): callers may
    // invoke build() directly, and without this the section emits repo files
    // for chats that never opted into repo access.
    if (ctx.config?.harness?.repoAccess?.enabled !== true) { return []; }
    const targets = targetsFor(ctx,);
    if (targets.length === 0) { return []; }
    const discovery = await discoverContextFiles({ root: process.cwd(), targets, },);
    if (discovery.files.length === 0) { return []; }
    const blocks = discovery.files.map((file,) => `### ${file.path}\n${file.content.trim()}`);
    if (discovery.dropped > 0) { blocks.push(`_${discovery.dropped} context file(s) omitted by budget._`,); }
    return [{ role: "system", content: wrapSection("context_files", blocks.join("\n\n",),), },];
  },
};
