// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Slash descriptors for the content verbs (orchestrator wires these in). */
import type { CommandDescriptor, } from "./api";

export const CONTENT_COMMANDS: CommandDescriptor[] = [
  { name: "tags", descriptionKey: "commands.tags", },
  { name: "face-anchor", descriptionKey: "commands.faceAnchor", },
  { name: "matte", descriptionKey: "commands.matte", },
  { name: "review-queue", descriptionKey: "commands.reviewQueue", },
  { name: "gif", descriptionKey: "commands.gif", },
  { name: "rag-docs", descriptionKey: "commands.ragDocs", },
  { name: "templates", descriptionKey: "commands.templates", },
  { name: "personas", descriptionKey: "commands.personas", },
  { name: "analytics", descriptionKey: "commands.analytics", },
  { name: "proactive", descriptionKey: "commands.proactive", },
  { name: "chains", descriptionKey: "commands.chains", },
  { name: "blog", descriptionKey: "commands.blog", },
];
