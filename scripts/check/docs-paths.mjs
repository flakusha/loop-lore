#!/usr/bin/env bun
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Docs path-drift gate — every `src/...` path token named in the
 * current-state spec surface (docs/spec, docs/architecture,
 * docs/frontend, docs/README.md) must exist on disk. Catches
 * route/component reorganizations that leave spec pointers dangling
 * (see BUG-docs-readme-and-spec-path-drift-1216).
 *
 * Dated historical material (docs/meta, docs/research, docs/review,
 * docs/audit, docs/plan-gen mirrors, generated docs/reference/api.md,
 * build output docs/.vitepress) is out of scope: those are snapshots,
 * not current-state specs.
 *
 * Usage: bun run scripts/check/docs-paths.mjs
 * Exit codes: 0 all paths exist (or allowlisted), 1 missing path found.
 *
 * Extensionless import-style tokens (`src/cli/parser`) resolve via
 * `.ts` / `/index.ts` fallbacks. Placeholder tokens (`0XX_`, `NNN_`)
 * are skipped.
 */

// oxlint-disable-next-line import/no-nodejs-modules
import { existsSync, readdirSync, readFileSync, } from "node:fs";
// oxlint-disable-next-line import/no-nodejs-modules
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "../..",);

// Current-state spec surface only (see header).
const SCAN_DIRS = ["docs/spec", "docs/architecture", "docs/frontend",];
const SCAN_FILES = ["docs/README.md",];

// Intentional/aspirational references to paths that must NOT exist yet.
// Grouped by reason; keep entries grouped and commented. A token belongs
// here only when the citing doc itself states the path is absent/planned,
// or the token is inside a design spec for a module not yet built —
// never for a renamed/relocated module (fix the pointer instead).
const ALLOWLIST_PREFIXES = [
  // Documented as absent in the citing doc (negated citations)
  ["src/admin/audit.ts", "observability.md notes this old citation does NOT exist",],
  ["src/assistant/controller.ts", "implementation.md notes no such controller exists",],
  ["src/characters/migration.ts", "character-spec.md not-implemented list: no such file",],
  ["src/chat/privacy.ts", "chat-privacy.md not-implemented list: module absent",],
  ["src/middleware/elysia-auth.ts", "auth-middleware.md notes the shim was deleted",],
  ["src/story/npc-states.ts", "enemies-monsters.md notes an earlier revision wrongly cited it",],
  ["src/frontend/vn/styles.css", "visual-novel-mode.md explicitly states there is NO such file",],
  ["src/client.ts", "client-contract.md example output path; no generated client is committed",],
  ["src/routes/router.ts", "testing.md directional no-test gaps list; composition now in src/app/register-plugins.ts",],
  ["src/feature/feature.test.ts", "testing.md illustrative colocated-test example path",],
  ["src/routes/v2/", "api-routes.md/api-versioning.md: planned successor, does not exist yet",],
  // Documented GAP / planned-file lists in shipped-feature docs
  [
    "src/frontend/alpine/chat-search.ts",
    "search-and-filter.md Planned/GAP list; shipped code is src/frontend/alpine/chat/search.ts",
  ],
  ["src/db/fts.ts", "search-and-filter.md Planned/GAP list; FTS lives in migrations",],
  [
    "src/routes/views.ts",
    "search-and-filter.md Planned list; shipped code is src/routes/views/ + src/routes/omni-search/",
  ],
  [
    "src/frontend/vn/dialogue-box.ts",
    "visual-novel-mode.md Create list; planned file not built (choice-cards shipped instead)",
  ],
  ["src/frontend/effects/", "text-effects-overlays.md: NEVER CREATED aspirational feature",],
  // Federation design specs describe planned modules not yet built
  ["src/federation/audit/", "federation audit specs describe planned modules",],
  ["src/federation/defederation/", "federation defederation spec describes planned modules",],
  ["src/federation/switcher/", "federation instance-switcher spec describes planned modules",],
  ["src/federation/trust-map.ts", "federation trust spec: aspirational module",],
  ["src/federation/handles.ts", "federation handles spec describes planned module",],
  ["src/federation/instances.ts", "federation instances spec describes planned module",],
  ["src/config/sections/federation.ts", "federation trust spec §2 proposes this section file (aspirational)",],
  ["src/config/sections/federation-audit.ts", "federation audit-probe spec describes planned config section",],
  ["src/config/index.ts", "federation trust spec proposes registering a section in this orchestrator",],
  ["src/cron/federation-audit.ts", "federation audit-probe spec describes planned scheduler",],
  ["src/routes/admin/federation-audit.ts", "federation audit-probe spec describes planned route",],
  ["src/routes/peer-trust-list.ts", "federation audit-probe spec describes planned route",],
  ["src/routes/admin/build-id.ts", "federation build-identity spec describes planned route",],
  ["src/routes/build-id.test.ts", "federation build-identity spec describes planned test",],
  ["src/db/schema-defederation.ts", "federation defederation spec describes planned schema",],
  ["src/validation/schemas/defederation.ts", "federation defederation spec describes planned schema module",],
  [
    "src/validation/schemas/federation-switcher.ts",
    "federation instance-switcher spec describes planned schema module",
  ],
  ["src/frontend/alpine/command-palette.ts", "federation instance-switcher spec describes planned integration",],
  ["src/frontend/alpine/stores/", "federation instance-switcher spec describes planned stores",],
  ["src/views/partials/federation/", "federation instance-switcher spec describes planned partials",],
  ["src/views/partials/", "federation instance-switcher spec describes planned partials dir",],
  ["src/views/partials/top-bar.html", "federation instance-switcher spec describes planned partial",],
  // Messenger-channel specs describe planned integration adapters not yet built
  ["src/integrations/activitypub/", "messenger-channel spec describes planned adapters",],
  ["src/integrations/discord/adapter.ts", "messenger-channel spec describes planned adapters",],
  ["src/integrations/irc/adapter.ts", "messenger-channel spec describes planned adapters",],
  ["src/integrations/matrix/", "messenger-channel spec describes planned adapters",],
  ["src/integrations/nostr/adapter.ts", "messenger-channel spec describes planned adapters",],
  ["src/integrations/xmpp/", "messenger-channel spec describes planned adapters",],
  ["src/integrations/im/", "messenger-channel spec describes planned adapters",],
  ["src/integrations/email/", "federation email-channel spec describes planned module",],
  ["src/routes/matrix.ts", "messenger-channel spec describes planned route",],
  // Planned feature modules specced ahead of implementation
  ["src/social/", "social-interaction spec describes planned module",],
  ["src/studio/", "creative-studio spec describes planned module",],
  ["src/world/", "worlds spec §7 Files-to-Create table describes planned module tree",],
  ["src/db/schema-world.ts", "worlds spec §7 Files-to-Create table describes planned schema file",],
  ["src/generation/actor-resolver.ts", "worlds spec §7 Files-to-Modify table describes planned module",],
  ["src/inventory/", "inventory spec describes planned module",],
  ["src/battle/environment.ts", "battle-integration spec Files list describes planned modules",],
  ["src/battle/equipment.ts", "battle-integration spec Files list describes planned modules",],
  ["src/battle/loot.ts", "battle-integration spec Files list describes planned modules",],
  ["src/battle/npc-ai.ts", "battle-integration spec Files list describes planned modules",],
  ["src/battle/resolution.ts", "battle-integration spec Files list describes planned modules",],
  ["src/battle/social.ts", "battle-integration spec Files list describes planned modules",],
  ["src/nsfw/disease-integration.ts", "nsfw-integration spec describes planned modules",],
  ["src/nsfw/housing-integration.ts", "nsfw-integration spec describes planned modules",],
  ["src/nsfw/weather-integration.ts", "nsfw-integration spec describes planned modules",],
  ["src/db/schema-nsfw.ts", "nsfw-integration spec describes planned schema file",],
  // Unified-transport / context-compression layers specced but absent from src/
  [
    "src/transport/protocol.unified.ts",
    "transport-unified design spec; unified layer absent (only negotiation-parsers shipped)",
  ],
  ["src/transport/negotiation.ts", "transport-unified design spec; absent from src/transport/",],
  ["src/transport/test/harness.ts", "transport-unified design spec; absent from src/transport/",],
  ["src/transport/unified.ts", "headless-frontends spec pointer to the absent unified transport",],
  [
    "src/config/sections/transport.ts",
    "integrations-architecture pointer to the absent unified-transport config section",
  ],
  [
    "src/generation/context-compressor",
    "llm-serving/memory-system specs describe a compressor module absent from src/generation/",
  ],
];

function* walk(dir,) {
  for (const e of readdirSync(dir, { withFileTypes: true, },)) {
    const full = path.join(dir, e.name,);
    if (e.isDirectory()) { yield* walk(full,); }
    else if (e.name.endsWith(".md",)) { yield full; }
  }
}

const TOKEN = /\bsrc\/[A-Za-z0-9_./\-]+/g;

function exists(tok,) {
  const abs = path.join(ROOT, tok,);
  if (existsSync(abs,)) { return true; }
  const base = tok.split("/",).pop();
  if (!base.includes(".",)) {
    return existsSync(abs + ".ts",) || existsSync(abs + ".tsx",) || existsSync(path.join(abs, "index.ts",),);
  }
  return false;
}

function allowlisted(tok,) {
  return ALLOWLIST_PREFIXES.some(([p,],) => tok === p || tok.startsWith(p,));
}

const files = [
  ...SCAN_FILES.map((f,) => path.join(ROOT, f,)),
  ...SCAN_DIRS.flatMap((d,) => [...walk(path.join(ROOT, d,),),]),
];

const missing = new Map();
let checked = 0;
for (const file of files) {
  const relFile = path.relative(ROOT, file,).split(path.sep,).join("/",);
  const lines = readFileSync(file, "utf8",).split("\n",);
  lines.forEach((line, i,) => {
    for (const m of line.matchAll(TOKEN,)) {
      const tok = m[0].replace(/[.,;:!?]+$/, "",).replace(/-$/, "",);
      if (tok === "src/" || tok === "src") { continue; }
      if (/(^|\/)(0XX|NNN)[_\-]/.test(tok,)) { continue; // placeholder migration names
       }
      checked++;
      if (!exists(tok,) && !allowlisted(tok,)) {
        if (!missing.has(tok,)) { missing.set(tok, [],); }
        missing.get(tok,).push(`${relFile}:${i + 1}`,);
      }
    }
  },);
}

if (missing.size === 0) {
  console.log(`docs-paths: OK (${checked} src/ path tokens checked, ${ALLOWLIST_PREFIXES.length} allowlist prefixes)`,);
  process.exit(0,);
}
console.error(`docs-paths: ${missing.size} missing src/ path(s) (${checked} tokens checked):`,);
for (const [tok, locs,] of [...missing.entries(),].sort()) {
  console.error(`  MISSING ${tok}  <- ${locs.join(", ",)}`,);
}
process.exit(1,);
