// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { readdirSync, readFileSync, } from "node:fs";
import { dirname, join, relative, resolve, sep, } from "node:path";

/**
 * Boundary guard for packages/core's RELATIVE imports.
 *
 * `core-boundary.test.ts` bans the app alias (`@/`); this guard covers the
 * other way out of the package: a relative specifier that climbs past
 * `packages/core`. Every escape present today is pinned in KNOWN_ESCAPES, so a
 * NEW one cannot be added without editing this file - a visible review
 * decision rather than a silent dependency on app internals.
 */

/**
 * Snapshot of today's reviewed escapes, each `path relative to packages/core ->
 * relative specifier`. Shrinking this list is welcome; growing it needs a
 * reason in review.
 */
const KNOWN_ESCAPES: ReadonlySet<string> = new Set(
  `
src/config/character-loader.ts -> ../../../../src/characters/spec
src/config/generate-character-schema/data-core.ts -> ../../../../../src/characters/spec
src/config/hot-apply-consumers.ts -> ../../../../src/age-gate/controller
src/config/hot-apply-consumers.ts -> ../../../../src/assistant/quota/engine
src/config/hot-apply-consumers.ts -> ../../../../src/nsfw/runtime-config
src/config/hot-apply.test.ts -> ../../../../src/age-gate/controller
src/config/hot-apply.test.ts -> ../../../../src/assistant/quota/engine
src/config/hot-apply.test.ts -> ../../../../src/assistant/quota/storage
src/config/hot-apply.test.ts -> ../../../../src/nsfw/runtime-config
src/config/hot-apply.ts -> ../../../../src/admin/config-keys
src/config/hot-reload.test.ts -> ../../../../src/test-utils/isolate-only
src/config/load.test.ts -> ../../../../src/test-utils/env-snapshot
src/config/load/db-warnings.test.ts -> ../../../../../src/db/enums
src/config/load/fs.test.ts -> ../../../../../src/test-utils/env-snapshot
src/config/load/safety.test.ts -> ../../../../../src/test-utils/env-snapshot
src/config/sections/integrations.test.ts -> ../../../../../src/test-utils/env-snapshot
src/config/load/db-warnings.ts -> ../../../../../src/db/enums
src/config/load/env.ts -> ../../../../i18n/src/bcp47
src/config/load/safety.ts -> ../../../../../src/db/enums
src/config/schema/auto-start.ts -> ../../../../../src/db/enums
src/config/schema/federation.ts -> ../../../../../src/db/enums-federation
src/config/schema/generation.ts -> ../../../../../src/chat/output-style
src/config/schema/generation.ts -> ../../../../../src/generation/routing/routing-config
src/config/schema/idempotency.ts -> ../../../../../src/middleware/idempotency
src/config/schema/providers.ts -> ../../../../../src/db/enums
src/config/schema/seeding.ts -> ../../../../../src/db/enums-core/users
src/config/schema/seeding.ts -> ../../../../../src/db/enums-story/items
src/config/schema/seeding.ts -> ../../../../../src/db/enums-story/quests
src/config/sections/age-gate.ts -> ../../../../../src/db/enums
src/config/sections/characters/types.ts -> ../../../../../../src/characters/spec/growth
src/config/sections/characters/types.ts -> ../../../../../../src/db/enums
src/config/sections/database.ts -> ../../../../../src/db/enums
src/config/sections/dynamic-response.ts -> ../../../../../src/db/enums
src/config/sections/encryption.ts -> ../../../../../src/db/enums
src/config/sections/generation/defaults.ts -> ../../../../../../src/generation/routing/routing-config
src/config/sections/items/types.ts -> ../../../../../../src/db/enums
src/config/sections/logging.ts -> ../../../../../src/db/enums
src/config/sections/menu.ts -> ../../../../../src/admin/config-keys
src/config/sections/menu.ts -> ../../../../../src/validation/schemas
src/config/sections/templates-classifiers.ts -> ../../../../../src/aux-pipeline/types
src/config/sections/templates-classifiers.ts -> ../../../../../src/db/enums-core/users
src/config/sections/templates-workflow.ts -> ../../../../../src/regex/intent
src/config/sections/templates.ts -> ../../../../../src/generation/prompt-templates
src/config/templates-loader/classifiers-validation.ts -> ../../../../../src/aux-pipeline/template-registry
src/config/templates-loader/classifiers-validation.ts -> ../../../../../src/aux-pipeline/types
src/config/templates-loader/classifiers-validation.ts -> ../../../../../src/db/enums-core/users
src/config/templates-loader/validation-domains.test.ts -> ../../../../../src/characters/validator/constants
src/config/templates-loader/validation-domains.ts -> ../../../../../src/characters/validator/constants
src/config/templates-loader/validation.ts -> ../../../../../src/prompts/purposes
src/crypto/activitypub-keys.ts -> ../../../../src/characters/services/federation-consent
src/crypto/activitypub-keys.ts -> ../../../../src/db/schema
src/crypto/actor-keys.test.ts -> ../../../../src/db/schema
src/crypto/actor-keys.test.ts -> ../../../../src/test-utils/create-test-db
src/crypto/actor-keys.ts -> ../../../../src/db/schema
src/crypto/actor-keys.ts -> ../../../../src/utils
src/crypto/at-rest.integration.test.ts -> ../../../../src/db
src/crypto/at-rest.integration.test.ts -> ../../../../src/db/schema
src/crypto/at-rest.test.ts -> ../../../../src/db/schema
src/crypto/at-rest.ts -> ../../../../src/db/enums
src/crypto/at-rest.ts -> ../../../../src/db/schema
src/crypto/chat-history-membership.integration.test.ts -> ../../../../src/db/enums
src/crypto/chat-history-membership.integration.test.ts -> ../../../../src/db/index
src/crypto/chat-history-membership.integration.test.ts -> ../../../../src/db/schema
src/crypto/chat-keys.test.ts -> ../../../../src/db/index
src/crypto/chat-keys.test.ts -> ../../../../src/db/schema
src/crypto/chat-keys.test.ts -> ../../../../src/test-utils/insert-helpers
src/crypto/chat-keys.ts -> ../../../../src/db/schema
src/crypto/chat-lifecycle-concurrent-rotation.test.ts -> ../../../../src/db/enums
src/crypto/chat-lifecycle-concurrent-rotation.test.ts -> ../../../../src/db/index
src/crypto/chat-lifecycle-concurrent-rotation.test.ts -> ../../../../src/db/schema
src/crypto/chat-lifecycle.integration.test.ts -> ../../../../src/db/enums
src/crypto/chat-lifecycle.integration.test.ts -> ../../../../src/db/index
src/crypto/chat-lifecycle.integration.test.ts -> ../../../../src/db/schema
src/crypto/corruption.test.ts -> ../../../../src/db
src/crypto/corruption.test.ts -> ../../../../src/db/schema
src/crypto/e2e/e2e-session-ensure.test.ts -> ../../../../../src/db/schema
src/crypto/e2e/e2e-session.coverage.test.ts -> ../../../../../src/db
src/crypto/e2e/e2e-session.coverage.test.ts -> ../../../../../src/db/schema
src/crypto/e2e/e2e-session.integration.test.ts -> ../../../../../src/db
src/crypto/e2e/e2e-session.integration.test.ts -> ../../../../../src/db/schema
src/crypto/e2e/e2e-session.integration.test.ts -> ../../../../../src/frontend/e2e/decrypt-message
src/crypto/e2e/e2e-session.integration.test.ts -> ../../../../../src/frontend/e2e/encrypt-message
src/crypto/e2e/e2e-session.ts -> ../../../../../src/db/schema
src/crypto/e2e/e2e-session.ts -> ../../../../../src/utils
src/crypto/e2e/latest-group-wrap.test.ts -> ../../../../../src/db/schema
src/crypto/e2e/latest-group-wrap.test.ts -> ../../../../../src/test-utils/create-test-db
src/crypto/e2e/latest-group-wrap.test.ts -> ../../../../../src/utils
src/crypto/e2e/latest-group-wrap.ts -> ../../../../../src/db/schema
src/crypto/e2e/server-registry.integration.test.ts -> ../../../../../src/db
src/crypto/e2e/server-registry.integration.test.ts -> ../../../../../src/db/schema
src/crypto/e2e/server-registry.ts -> ../../../../../src/db/schema
src/crypto/e2e/server-registry.ts -> ../../../../../src/utils
src/crypto/e2e/wrap-sender-key.ts -> ../../../../../src/db/schema
src/crypto/e2e/wrap-sender-key.ts -> ../../../../../src/utils
src/crypto/edge_cases.test.ts -> ../../../../src/db
src/crypto/edge_cases.test.ts -> ../../../../src/db/schema
src/crypto/key-distribution.ts -> ../../../../src/db/schema
src/crypto/key-rotation-history.integration.test.ts -> ../../../../src/db/schema
src/crypto/key-rotation-history.integration.test.ts -> ../../../../src/test-utils/create-test-db
src/crypto/key-rotation-timer.integration.test.ts -> ../../../../src/db/schema
src/crypto/key-rotation-timer.integration.test.ts -> ../../../../src/test-utils/create-test-db
src/crypto/key-rotation.test.ts -> ../../../../src/db/schema
src/crypto/key-rotation/auto-run.ts -> ../../../../../src/db/schema
src/crypto/key-rotation/find-expired.ts -> ../../../../../src/db/schema
src/crypto/key-rotation/re-encrypt.test.ts -> ../../../../../src/db/schema
src/crypto/key-rotation/re-encrypt.test.ts -> ../../../../../src/test-utils/create-test-db
src/crypto/key-rotation/re-encrypt.test.ts -> ../../../../../src/test-utils/insert-helpers
src/crypto/key-rotation/re-encrypt.ts -> ../../../../../src/assets/service/file-system
src/crypto/key-rotation/re-encrypt.ts -> ../../../../../src/db/schema
src/crypto/key-rotation/rotate.test.ts -> ../../../../../src/db/schema
src/crypto/key-rotation/rotate.test.ts -> ../../../../../src/test-utils/create-test-db
src/crypto/key-rotation/rotate.ts -> ../../../../../src/db/schema
src/crypto/key-rotation/rotation-cascade.test.ts -> ../../../../../src/db/schema
src/crypto/key-rotation/rotation-cascade.test.ts -> ../../../../../src/test-utils/create-test-db
src/crypto/key-rotation/rotation-history.test.ts -> ../../../../../src/db/schema
src/crypto/key-rotation/rotation-history.test.ts -> ../../../../../src/test-utils/create-test-db
src/crypto/key-rotation/rotation-history.ts -> ../../../../../src/db/schema
src/crypto/key-rotation/rotation-proofs.integration.test.ts -> ../../../../../src/db/enums
src/crypto/key-rotation/rotation-proofs.integration.test.ts -> ../../../../../src/db/schema
src/crypto/key-rotation/rotation-proofs.integration.test.ts -> ../../../../../src/test-utils/create-test-db
src/crypto/key-rotation/rotation-proofs.integration.test.ts -> ../../../../../src/test-utils/insert-helpers
src/crypto/key-rotation/rotation-restart.test.ts -> ../../../../../src/db/index
src/crypto/key-rotation/rotation-restart.test.ts -> ../../../../../src/db/migrate
src/crypto/key-rotation/rotation-restart.test.ts -> ../../../../../src/db/schema
src/crypto/key-rotation/timer.test.ts -> ../../../../../src/db/schema
src/crypto/key-rotation/timer.test.ts -> ../../../../../src/test-utils/create-test-db
src/crypto/key-rotation/timer.ts -> ../../../../../src/db/schema
src/crypto/message-content.test.ts -> ../../../../src/db/index
src/crypto/message-content.test.ts -> ../../../../src/db/schema
src/crypto/message-content.ts -> ../../../../src/db/schema
src/crypto/pipeline.ts -> ../../../../src/content
src/crypto/pipeline.ts -> ../../../../src/content/types
src/crypto/robustness.test.ts -> ../../../../src/db
src/crypto/robustness.test.ts -> ../../../../src/db/schema
src/crypto/user-secret.test.ts -> ../../../../src/search/encrypted-tokens
src/logger/transports/db.test.ts -> ../../../../../src/db/schema
src/logger/transports/db.test.ts -> ../../../../../src/test-utils/create-test-db
src/logger/transports/db.ts -> ../../../../../src/db/schema
src/logger/types.ts -> ../../../../src/db/enums-config
src/native/blake3-gaps.test.ts -> ../../../../src/test-utils/isolate-only
src/native/loader-dlopen.test.ts -> ../../../../src/test-utils/isolate-only
src/native/zstd-gaps.test.ts -> ../../../../src/test-utils/isolate-only
src/schemas/nsfw-rating.test.ts -> ../../../../src/db/enums-character/nsfw
src/schemas/nsfw-rating.ts -> ../../../../src/db/enums-character/nsfw
src/utils/ci-workflow-scripts.test.ts -> ../../../../package.json
src/utils/git-worktree.test.ts -> ../../../../src/test-utils/isolate-only
`.trim().split("\n",),
);

/** Matches relative specifiers in import, re-export, dynamic import and require forms. */
const RELATIVE_IMPORT = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)["'](\.{1,2}\/[^"']+)["']/g;

function sourceFiles(dir: string,): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true, },)) {
    if (entry.isSymbolicLink()) { continue; }
    const path = join(dir, entry.name,);
    if (entry.isDirectory()) { found.push(...sourceFiles(path,),); }
    else if (/\.tsx?$/.test(entry.name,)) { found.push(path,); }
  }
  return found;
}

function relativeSpecs(text: string,): string[] {
  const specs: string[] = [];
  for (const match of text.matchAll(RELATIVE_IMPORT,)) {
    const spec = match[1];
    if (spec) { specs.push(spec,); }
  }
  return specs;
}

/**
 * @param coreRoot - absolute path of packages/core
 * @param file - absolute path of the importing source
 * @param spec - the relative specifier
 * @returns the `<file> -> <spec>` allow-list entry when the spec escapes the package
 */
function escapeEntry(coreRoot: string, file: string, spec: string,): string | undefined {
  const target = resolve(dirname(file,), spec,);
  if (target === coreRoot || target.startsWith(coreRoot + sep,)) { return undefined; }
  return `${relative(coreRoot, file,)} -> ${spec}`;
}

describe("core package boundary (relative imports)", () => {
  test("core sources only use the reviewed relative escapes", () => {
    const root = import.meta.dir;
    const coreRoot = resolve(root, "..",);
    const escapes = sourceFiles(root,).flatMap((file,) =>
      relativeSpecs(readFileSync(file, "utf8",),).flatMap((spec,) => {
        const entry = escapeEntry(coreRoot, file, spec,);
        return entry ? [entry,] : [];
      },)
    );

    const unreviewed = [...new Set(escapes,),].filter((entry,) => !KNOWN_ESCAPES.has(entry,)).sort();
    expect(unreviewed,).toEqual([],);
  });

  test("escape detector flags a specifier leaving the package but not a sibling", () => {
    // Built at runtime so the guard cannot match its own source.
    const coreRoot = resolve(import.meta.dir, "..",);
    const file = join(coreRoot, "src/example.ts",);
    const escaping = "../".repeat(4,) + "src/x";
    expect(escapeEntry(coreRoot, file, escaping,),).toBe(`src/example.ts -> ${escaping}`,);
    expect(escapeEntry(coreRoot, file, "./local",),).toBeUndefined();
  });
});
