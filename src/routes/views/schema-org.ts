// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { jsonStringifyOr, } from "../../utils";
import { escapeJsonForScript, } from "./escape-html";

const SCHEMA_ORG_JSON_LD = jsonStringifyOr({
  "@context": "https://schema.org",
  "@type": "WebSite",
  description: "LLM RPG chat platform.",
  name: "Loop Lore",
}, "{}",);

/**
 * WebSite JSON-LD metadata, escaped for inline `<script>` embedding.
 *
 * @returns the JSON-LD payload safe to interpolate into layout.html
 */
export function schemaOrgJsonLd(): string {
  return escapeJsonForScript(SCHEMA_ORG_JSON_LD,);
}
