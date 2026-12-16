// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { existsSync, readFileSync, } from "node:fs";
import { join, } from "node:path";
import { ALLOWED_PARTIALS, COMPONENTS_DIR, PARTIALS_DIR, } from "./constants";
import { escapeHtmlAndJsString, } from "./escape-html";
import { resolveIncludes, } from "./layout";

/**
 * @param name
 * @param searchParams
 * @returns the partial markup, or null when the name is not allow-listed or the file is missing
 */
function serveStaticPartial(name: string, searchParams?: URLSearchParams,): string | null {
  if (!ALLOWED_PARTIALS.has(name,)) { return null; }

  const partialPath = join(PARTIALS_DIR, `${name}.html`,);
  const componentPath = join(COMPONENTS_DIR, `${name}.html`,);
  const filePath = existsSync(partialPath,) ? partialPath : existsSync(componentPath,) ? componentPath : null;
  if (!filePath) { return null; }

  // Partials go through the same include expansion as views (loadView):
  // htmx-served hosts (e.g. worlds/characters create modals) otherwise
  // render the literal {{> ... }} directive in the dialog.
  let content = resolveIncludes(readFileSync(filePath, "utf8",),);
  if (searchParams?.has("worldId",)) {
    // Same contract as the page renderers: every occurrence, escaped for both
    // an HTML attribute and a JS string literal.
    const rawWorldId = searchParams.get("worldId",)!;
    content = content.replaceAll("{{worldId}}", () => escapeHtmlAndJsString(rawWorldId,),);
  }

  return content;
}

export { serveStaticPartial, };
