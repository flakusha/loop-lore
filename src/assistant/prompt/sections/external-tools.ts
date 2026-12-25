// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Catalog for the opt-in rtk/lean-ctx tools. Publishes names and domains only —
 * full tool schemas stay on the provider request, where the role gate emits
 * them. Emits nothing unless LOOP_LORE_EXTERNAL_TOOLS=1.
 */
import { externalToolsEnabled, } from "../../../harness/external-tools";
import { TOOL_CATALOG, TOOL_CATALOG_HASH, TOOL_CATALOG_VERSION, } from "../../../harness/tool-catalog";
import { catalogLines, } from "../../../harness/tool-registry";
import { wrapSection, } from "../../xml-utils";
import type { SectionBuilder, } from "../types";

const catalog = catalogLines(TOOL_CATALOG,).join("\n",);

export const externalToolsSection: SectionBuilder = {
  name: "externalTools",
  enabled: () => externalToolsEnabled(),
  build: () => [{
    role: "system",
    content: wrapSection(
      "external_tools",
      [
        "Registered tools (catalog only — the full schema for a tool is provided when you select it, or via /tools):",
        catalog,
        `Tool catalog version ${TOOL_CATALOG_VERSION} hash ${TOOL_CATALOG_HASH} — quote this hash in transcripts and dataset rows.`,
        "rtk_run takes a read-only rtk argv array (read, grep, rg, find, ls, tree, diff, json, wc, status, gain).",
        "ctx_call takes {tool, args}; allowed tools are ctx_read, ctx_patch, ctx_glob, ctx_search, ctx_tree, ctx_delta, ctx_compose, ctx_callgraph and ctx_graph.",
        "Prefer structure discovery (rtk status/ls/tree, ctx_tree/ctx_glob/ctx_callgraph) before full reads (ctx_read/grep).",
        "Anchored hashes for ctx_patch come from a prior ctx_read. Never invent a shell, file-read or file-write tool.",
        "web_search queries the configured MCP search server ([mcp.servers.*]); sandbox_run runs code in the lean-ctx sandbox (ctx_execute) and is write-gated, so a scoped subagent inherits it only with an explicit write grant. Both are opt-in: they exist only when LOOP_LORE_EXTERNAL_TOOLS=1.",
        "ast_grep_search structurally searches source with the vendored ast-grep CLI; ast_grep_rewrite is write-gated and inherited only with an explicit write grant. Both take {pattern, paths?, language?}; rewrite also takes {rewrite}, and paths stay relative to the harness root.",
        "Chat users can invoke /rtk and /ctx directly; site admins see their output as a chat message on web and TUI.",
        "VCS is two-track: the harness worktree API shells raw git directly (a resolve → fetch → retry ladder runs before `git worktree add`, with no giwt call), while giwt stays the operator's managed worktree/VCS CLI outside the harness; push and other network sync are operator-owned on both tracks.",
      ].join("\n",),
    ),
  },],
};
