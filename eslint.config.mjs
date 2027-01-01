// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// ESLint flat config -- TypeScript + Unicorn + SonarJS + JSDoc
// https://eslint.org/docs/latest/use/configure/configuration-files
// https://typescript-eslint.io/getting-started/typed-linting
//
// NOTE: ESLint is kept minimal. oxlint handles most rules.
// ESLint kept ONLY for:
//   - import/* (cycle detection, ordering, mutable exports)
//   - Custom AST selectors: JSON.parse/stringify, Promise.all
//   - jsdoc/* (JSDoc tag validation + public-export coverage)

import importPlugin from "eslint-plugin-import";
import jsdoc from "eslint-plugin-jsdoc";
import markdown from "eslint-plugin-markdown";
import sonarjs from "eslint-plugin-sonarjs";
import unicorn from "eslint-plugin-unicorn";
import globals from "globals";
import tseslint from "typescript-eslint";
import { optionsObjectParamsRule } from "./src/eslint-rules/options-object-params.mjs";
import { noExtensionlessRequireRule } from "./src/eslint-rules/no-extensionless-require.mjs";

const projectRoot = import.meta.dirname;

// parseInt/parseFloat bans (bare + Number. member forms), shared with the
// test/e2e/scripts block below. Strict helpers reject trailing garbage by
// design — sites that intentionally parse suffixed CSS (game-canvas) or hex
// take a scoped exemption/disable instead.
const parseNumberSelectors = [
  {
    selector: "CallExpression[callee.name='parseInt']",
    message: "Use safeParseInt()/parseIntOr() from utils/parse-number instead of bare parseInt",
  },
  {
    selector: "CallExpression[callee.name='parseFloat']",
    message: "Use safeParseFloat()/parseFloatOr() from utils/parse-number instead of bare parseFloat",
  },
  {
    selector: "CallExpression[callee.type='MemberExpression'][callee.object.name='Number'][callee.property.name='parseInt']",
    message: "Use safeParseInt()/parseIntOr() from utils/parse-number instead of Number.parseInt",
  },
  {
    selector: "CallExpression[callee.type='MemberExpression'][callee.object.name='Number'][callee.property.name='parseFloat']",
    message: "Use safeParseFloat()/parseFloatOr() from utils/parse-number instead of Number.parseFloat",
  },
  {
    selector: "CallExpression[callee.type='MemberExpression'][callee.object.name='Number'][callee.property.value='parseInt']",
    message: "Use safeParseInt()/parseIntOr() from utils/parse-number instead of Number.parseInt",
  },
  {
    selector: "CallExpression[callee.type='MemberExpression'][callee.object.name='Number'][callee.property.value='parseFloat']",
    message: "Use safeParseFloat()/parseFloatOr() from utils/parse-number instead of Number.parseFloat",
  },
];
// Custom AST selectors that ONLY ESLint supports (oxlint can't replicate these)
const customRestrictedSyntax = [
  {
    selector: "CallExpression[callee.object.name='JSON'][callee.property.name='parse']",
    message: "Use safeJsonParse<T>() or jsonParseOr() from utils instead of bare JSON.parse",
  },
  {
    selector: "CallExpression[callee.object.name='JSON'][callee.property.name='stringify']",
    message: "Use safeJsonStringify() from utils instead of bare JSON.stringify",
  },
  {
    selector: "CallExpression[callee.object.name='Promise'][callee.property.name='all']",
    message: "Promise.all() can cause unhandled rejections. Use Promise.allSettled() or sequential await.",
  },
  {
    selector: "CallExpression[callee.name='fetch']",
    message: "Use safeFetch()/safeFetchWithRetry() from utils/safe-fetch instead of bare fetch",
  },
  {
    selector: "CallExpression[callee.name='btoa']",
    message: "Use toBase64() from utils/base64 (or safeToBase64 from utils/safe-buffer) instead of btoa",
  },
  {
    selector: "CallExpression[callee.name='atob']",
    message: "Use fromBase64() from utils/base64 (or safeFromBase64 from utils/safe-buffer) instead of atob",
  },
  ...parseNumberSelectors,
  {
    selector: "CallExpression[callee.object.name='Date'][callee.property.name='parse']",
    message: "Use parseExpiryMs() or toDate() from utils/date instead of bare Date.parse",
  },
  {
    selector: "NewExpression[callee.name='Date'][arguments.length>0]",
    message: "Use toDate() from utils/date instead of bare new Date(var). new Date() (now) and new Date(epochMs) arithmetic are allowed.",
  },
  {
    // safeFromUint8Array performs NO decoding, so wrapping a
    // `Buffer.from(<string>)` launders an unvalidated string-to-bytes coercion
    // through a size guard that cannot catch it. Encode with
    // safeFromString / mustFromString instead.
    selector:
      "CallExpression:matches([callee.name='safeFromUint8Array'], [callee.name='mustFromUint8Array'])[arguments.0.type='CallExpression'][arguments.0.callee.object.name='Buffer'][arguments.0.callee.property.name='from'][arguments.0.arguments.0.type='Literal']",
    message:
      "safeFromUint8Array() does not decode. Buffer.from(<string literal>) must be encoded with safeFromString()/mustFromString() so the coercion is validated.",
  },
  {
    // Only live XSS sink class in the tree: every current site is either
    // escaped (escapeHtml), sanitized (DOMPurify + SANITIZE_CONFIG), a static
    // literal, or a same-origin static partial behind a type gate — each
    // takes an inline disable with reason. Tests/e2e stay exempt via their
    // blanket `no-restricted-syntax: off` blocks below.
    selector:
      "AssignmentExpression[left.type='MemberExpression'][left.property.name=/^(innerHTML|outerHTML)$/]",
    message:
      "Use DOMPurify.sanitize() + SANITIZE_CONFIG (alpine/chat-utils/sanitize.ts) or sanitizeHtml(); sanitized sites take an inline disable with reason",
  },
  {
    // Same sink class as the innerHTML/outerHTML assignment above, different
    // spelling: Element.insertAdjacentHTML(position, html) parses `html` the
    // same way. Only automated coverage for this call shape (the sibling
    // check-frontend-innerhtml-xss script gate does not scan it). One known
    // site (characters-journal-keyphrases renderRows, escaped) takes an
    // inline disable with reason. Tests/e2e/scripts exempt as above.
    selector:
      "CallExpression[callee.property.name='insertAdjacentHTML']",
    message:
      "Use DOMPurify.sanitize() + SANITIZE_CONFIG (alpine/chat-utils/sanitize.ts) or sanitizeHtml(); sanitized sites take an inline disable with reason",
  },
  {
    // Same sink class, third spelling: Alpine's `x-html` attribute IS
    // innerHTML, and markup built inside a .ts template string / view builder
    // never passes through the property selectors above. `.html` templates are
    // gated by the blocking scripts/check-frontend-xhtml-allowlist.ts
    // allowlist, which scans .html only - this covers the .ts side that gate
    // leaves out. No .ts source emits the attribute today (zero hits); an
    // audited site takes an inline disable with reason. Tests/e2e/scripts
    // exempt as above.
    selector:
      "Literal[value=/\\bx-html\\s*=/], TemplateElement[value.raw=/\\bx-html\\s*=/]",
    message:
      "x-html is Alpine innerHTML: bind only audited renderers (renderMarkdown/DOMPurify - see the ALLOWLIST in scripts/check-frontend-xhtml-allowlist.ts); audited sites take an inline disable with reason",
  },
];
const localPlugin = {
  rules: {
    "options-object-params": optionsObjectParamsRule,
    // require() in a test must name an explicit extension: a bare relative
    // specifier that resolves to a directory can fall through to Bun's JSON
    // loader, which parses the resolved path and throws
    // `JSON Parse error: Unrecognized token '/'`.
    // Implementation + unit tests: src/eslint-rules/no-extensionless-require.mjs.
    "no-extensionless-require": noExtensionlessRequireRule,
  },
};

// Shared plugins
const tsPlugins = {
  "@typescript-eslint": tseslint.plugin,
  // v77 dropped the `flat/` prefix; `configs.recommended` IS the flat config.
  unicorn: unicorn.configs.recommended.plugins.unicorn,
  sonarjs: sonarjs.configs.recommended.plugins.sonarjs,
  import: importPlugin,
  // Local (inline) plugin -- no new dependency; defined above.
  local: localPlugin,
};

// Minimal rules -- oxlint handles most; ESLint only for what oxlint can't do
const tsRules = {
  "no-restricted-syntax": ["error", ...customRestrictedSyntax],
  // parseInt/parseFloat must name a radix; numeric literals must survive a
  // round-trip through a double.
  "radix": "error",
  "no-loss-of-precision": "error",
  // No code execution from strings: eval, new Function, string setTimeout.
  // Zero current hits in src/ — this keeps it at zero.
  "no-eval": "error",
  "no-implied-eval": "error",
  "import/no-cycle": ["error", { maxDepth: 1 }],
  // Safe JSON helpers are public API via the src/utils.ts barrel (AGENTS.md:
  // barrels are the public surface); ban direct utils/safe-json imports.
  "no-restricted-imports": ["error", {
    patterns: [{
      regex: "^(?:\\./|\\.\\./)+utils/safe-json$|^@/utils/safe-json$",
      message: "Import safe JSON helpers from the utils barrel (src/utils.ts).",
    }],
  }],
  "import/first": "error",
  "import/no-mutable-exports": "error",
  "import/no-duplicates": "error",
  "import/no-self-import": "error",
  "no-empty": "error",
  "@typescript-eslint/no-empty-function": "error",
  "no-unused-vars": "off",
  "no-undef": "off",
  "no-redeclare": "off",
  "sort-keys": "off",
  // Allow `== null` (nullish check) but forbid all other loose equality.
  "eqeqeq": ["error", "smart"],
  // Paragraph navigation: blank line after every multiline statement, so dense
  // declaration blocks (objects, calls, literals) read as separated paragraphs.
  // Autofixable; oxlint has no equivalent (ESLint-only). Blank lines are exempt
  // from the size gate, so padding never tips the 250L budget.
  "padding-line-between-statements": ["error",
    { "blankLine": "always", "prev": "multiline-block-like", "next": "*" },
    { "blankLine": "always", "prev": "multiline-expression", "next": "*" },
    { "blankLine": "always", "prev": "multiline-const", "next": "*" },
    { "blankLine": "always", "prev": "multiline-let", "next": "*" },
  ],
};

export default [
  {
    ignores: [
      "dist/",
      "node_modules/",
      "**/vendor/**",
      "data/",
      "**/.tmp/",
      ".hermes/",
      ".vitepress/",
      "docs/.vitepress/",
      ".vitepress/",
      "docs/research/",
      "migrations/",
      "/plugins/",
      "tree/",
      "bun.lock",
      "*.har",
      "*.example.*",
      ".agents/**/*.md",
      // eslint-plugin-markdown's virtual code-block files (`README.md/0_0.ts`)
      // are not tsconfig members, so the typed parser rejects them.
      "src/**/*.md/**",
    ],
  },
  ...markdown.configs.recommended,
  {
    files: ["**/*.md"],
    rules: {
      "no-undef": "off",
      "no-unused-vars": "off",
      "no-unused-expressions": "off",
      "padded-blocks": "off",
      "eol-last": "off",
      "unicorn/filename-case": "off",
    },
  },
  // Server TypeScript -- most rules disabled (oxlint handles them)
  {
    files: ["src/**/*.ts", "src/**/*.js", "bin/**/*.ts"],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        project: "tsconfig.eslint.json",
        tsconfigRootDir: projectRoot,
      },
      globals: {
        ...globals.bun,
        ...globals.node,
        Atomics: "readonly",
        SharedArrayBuffer: "readonly",
      },
    },
    plugins: tsPlugins,
    rules: {
      ...tsRules,
      // Local convention rule (see .agents/references/recommendations.md).
      "local/options-object-params": "warn",
      // Reject extensionless require() in tests (directory-require -> JSON
      // loader -> `JSON Parse error: Unrecognized token '/'`). Self-guards on
      // the .test/.spec filename, so enabling it globally is safe.
      "local/no-extensionless-require": "error",
      "unicorn/prefer-node-protocol": "off",
      "unicorn/no-process-exit": "off",
      "unicorn/no-this-outside-of-class": "off",
      "unicorn/no-global-object-property-assignment": "off",
      "@typescript-eslint/restrict-template-expressions": "off",
      "@typescript-eslint/restrict-plus-operands": "off",
      "@typescript-eslint/no-dynamic-delete": "off",
      "@typescript-eslint/no-misused-promises": "off",
      "@typescript-eslint/consistent-type-definitions": "off",
      "@typescript-eslint/no-unnecessary-type-assertion": "off",
      "@typescript-eslint/array-type": "off",
      "@typescript-eslint/prefer-regexp-exec": "off",
      "@typescript-eslint/no-unnecessary-template-expression": "off",
      "no-restricted-globals": "off",
      // Structured logging is the only log entry point (epic-logging). A server-side
      // `console.*` bypasses the async queue, the censors and the transports, so the
      // line never reaches `log_entries` or the JSONL file. The frontend carries an
      // explicit exemption below — it writes human-facing output with no request
      // context to bind a child logger to. Standalone scripts under `src/scripts/`
      // print human-facing reports directly and are exempted below.
      "no-console": "error",
    },
  },
  // packages/assets TypeScript -- mirrors the src/server block above with the
  // assets package tsconfig as typed-lint project (src scopes unchanged).
  {
    files: ["packages/assets/**/*.ts"],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        project: "packages/assets/tsconfig.json",
        tsconfigRootDir: projectRoot,
      },
      globals: {
        ...globals.bun,
        ...globals.node,
        Atomics: "readonly",
        SharedArrayBuffer: "readonly",
      },
    },
    plugins: tsPlugins,
    rules: {
      ...tsRules,
      "local/options-object-params": "warn",
      "local/no-extensionless-require": "error",
      "unicorn/prefer-node-protocol": "off",
      "unicorn/no-process-exit": "off",
      "unicorn/no-this-outside-of-class": "off",
      "unicorn/no-global-object-property-assignment": "off",
      "@typescript-eslint/restrict-template-expressions": "off",
      "@typescript-eslint/restrict-plus-operands": "off",
      "@typescript-eslint/no-dynamic-delete": "off",
      "@typescript-eslint/no-misused-promises": "off",
      "@typescript-eslint/consistent-type-definitions": "off",
      "@typescript-eslint/no-unnecessary-type-assertion": "off",
      "@typescript-eslint/array-type": "off",
      "@typescript-eslint/prefer-regexp-exec": "off",
      "@typescript-eslint/no-unnecessary-template-expression": "off",
      "no-restricted-globals": "off",
      "no-console": "error",
    },
  },
  // packages/plugins TypeScript -- shares the root ESLint tsconfig with the
  // src/server block above so typed linting needs one TS program instead of two
  // (a second full program exceeded ESLint's default worker heap).
  {
    files: ["packages/plugins/**/*.ts"],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        project: "tsconfig.eslint.json",
        tsconfigRootDir: projectRoot,
      },
      globals: {
        ...globals.bun,
        ...globals.node,
        Atomics: "readonly",
        SharedArrayBuffer: "readonly",
      },
    },
    plugins: tsPlugins,
    rules: {
      ...tsRules,
      "local/options-object-params": "warn",
      "local/no-extensionless-require": "error",
      "unicorn/prefer-node-protocol": "off",
      "unicorn/no-process-exit": "off",
      "unicorn/no-this-outside-of-class": "off",
      "unicorn/no-global-object-property-assignment": "off",
      "@typescript-eslint/restrict-template-expressions": "off",
      "@typescript-eslint/restrict-plus-operands": "off",
      "@typescript-eslint/no-dynamic-delete": "off",
      "@typescript-eslint/no-misused-promises": "off",
      "@typescript-eslint/consistent-type-definitions": "off",
      "@typescript-eslint/no-unnecessary-type-assertion": "off",
      "@typescript-eslint/array-type": "off",
      "@typescript-eslint/prefer-regexp-exec": "off",
      "@typescript-eslint/no-unnecessary-template-expression": "off",
      "no-restricted-globals": "off",
      "no-console": "error",
    },
  },
  // packages/core TypeScript -- per-package tsconfig as typed-lint project
  // (src scopes unchanged).
  {
    files: ["packages/core/**/*.ts"],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        project: "packages/core/tsconfig.json",
        tsconfigRootDir: projectRoot,
      },
      globals: {
        ...globals.bun,
        ...globals.node,
        Atomics: "readonly",
        SharedArrayBuffer: "readonly",
      },
    },
    plugins: tsPlugins,
    rules: {
      ...tsRules,
      "local/options-object-params": "warn",
      "local/no-extensionless-require": "error",
      "unicorn/prefer-node-protocol": "off",
      "unicorn/no-process-exit": "off",
      "unicorn/no-this-outside-of-class": "off",
      "unicorn/no-global-object-property-assignment": "off",
      "@typescript-eslint/restrict-template-expressions": "off",
      "@typescript-eslint/restrict-plus-operands": "off",
      "@typescript-eslint/no-dynamic-delete": "off",
      "@typescript-eslint/no-misused-promises": "off",
      "@typescript-eslint/consistent-type-definitions": "off",
      "@typescript-eslint/no-unnecessary-type-assertion": "off",
      "@typescript-eslint/array-type": "off",
      "@typescript-eslint/prefer-regexp-exec": "off",
      "@typescript-eslint/no-unnecessary-template-expression": "off",
      "no-restricted-globals": "off",
      "no-console": "error",
    },
  },
  // packages/i18n TypeScript -- per-package tsconfig as typed-lint project
  // (src scopes unchanged).
  {
    files: ["packages/i18n/**/*.ts"],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        project: "packages/i18n/tsconfig.json",
        tsconfigRootDir: projectRoot,
      },
      globals: {
        ...globals.bun,
        ...globals.node,
        Atomics: "readonly",
        SharedArrayBuffer: "readonly",
      },
    },
    plugins: tsPlugins,
    rules: {
      ...tsRules,
      "local/options-object-params": "warn",
      "local/no-extensionless-require": "error",
      "unicorn/prefer-node-protocol": "off",
      "unicorn/no-process-exit": "off",
      "unicorn/no-this-outside-of-class": "off",
      "unicorn/no-global-object-property-assignment": "off",
      "@typescript-eslint/restrict-template-expressions": "off",
      "@typescript-eslint/restrict-plus-operands": "off",
      "@typescript-eslint/no-dynamic-delete": "off",
      "@typescript-eslint/no-misused-promises": "off",
      "@typescript-eslint/consistent-type-definitions": "off",
      "@typescript-eslint/no-unnecessary-type-assertion": "off",
      "@typescript-eslint/array-type": "off",
      "@typescript-eslint/prefer-regexp-exec": "off",
      "@typescript-eslint/no-unnecessary-template-expression": "off",
      "no-restricted-globals": "off",
      "no-console": "error",
    },
  },
  // Standalone backend CLI scripts print human-facing reports to stdout/stderr;
  // they have no server logger pipeline to route through.
  {
    files: ["src/scripts/**/*.ts"],
    rules: {
      "no-console": "off",
    },
  },
  // JSDoc: require-param / require-returns are off (contradict AGENTS.md policy).
  // require-throws is error (AGENTS.md § JSDoc: REQUIRED on throw/Result.err/Promise-reject
  // paths; zero violations at warn level confirms gap is closed).
  // See TASK-jsdoc-coverage-cleanup-public-exports.
  {
    files: ["src/**/*.ts"],
    plugins: {
      jsdoc,
    },
    rules: {
      // require-param / require-returns are disabled: they contradict AGENTS.md
      // ("omit when type suffices") and cannot be narrowed to untyped-only checks.
      // require-throws is error: @throws is the only LSP-visible signal for error
      // paths in JS (no type-level throw signature), and the current src/ has zero
      // violations at warn level, confirming the gap is closed.
      // See TASK-jsdoc-coverage-cleanup-public-exports.
      "jsdoc/require-param": "off",
      "jsdoc/require-returns": "off",
      "jsdoc/require-throws": "error",
      // Descriptions and example are optional — keep JSDoc terse to avoid
      // inflating files past the 200-line ceiling.
      "jsdoc/require-param-description": "off",
      "jsdoc/require-returns-description": "off",
      "jsdoc/require-example": "off",
      "jsdoc/require-yields": "off",
      "jsdoc/require-throws-type": "off",
      "jsdoc/check-param-names": "off",
    },
  },
  // E2E tests
  {
    files: ["tests/e2e/**/*.ts"],
    languageOptions: {
      parser: tseslint.parser,
      globals: {
        ...globals.bun,
      },
    },
    plugins: tsPlugins,
    rules: {
      ...tsRules,
      "unicorn/no-this-outside-of-class": "off",
      "sonarjs/no-identical-functions": "off",
      "sonarjs/no-nested-switch": "off",
      "no-empty": "off",
      "@typescript-eslint/no-empty-function": "off",
      "no-restricted-syntax": "off",
      "local/options-object-params": "off",
    },
  },
  // Frontend TypeScript -- most rules disabled
  {
    files: ["src/frontend/**/*.ts"],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        project: "tsconfig.frontend.json",
        tsconfigRootDir: projectRoot,
      },
      globals: {
        ...globals.browser,
        apiFetch: "readonly",
        THEMES: "readonly",
        showToast: "readonly",
        closeSidebar: "readonly",
        toggleSidebar: "readonly",
        applyTheme: "readonly",
        setLocale: "readonly",
        __: "readonly",
        __THEMES: "readonly",
        __localeStrings: "readonly",
        Alpine: "readonly",
        htmx: "readonly",
        require: "readonly",
        chatState: "readonly",
        worldEditState: "readonly",
      },
    },
    plugins: tsPlugins,
    rules: {
      ...tsRules,
      "unicorn/prefer-node-protocol": "off",
      "unicorn/no-process-exit": "off",
      "unicorn/no-this-outside-of-class": "off",
      "unicorn/no-global-object-property-assignment": "off",
      "@typescript-eslint/restrict-template-expressions": "off",
      "@typescript-eslint/restrict-plus-operands": "off",
      "@typescript-eslint/no-dynamic-delete": "off",
      "@typescript-eslint/no-misused-promises": "off",
      "@typescript-eslint/consistent-type-definitions": "off",
      "@typescript-eslint/no-unnecessary-type-assertion": "off",
      "@typescript-eslint/array-type": "off",
      "@typescript-eslint/prefer-regexp-exec": "off",
      "@typescript-eslint/no-unnecessary-template-expression": "off",
      "no-restricted-globals": "off",
      // Banned-pattern enforcement on frontend is owned by ESLint (not a separate
      // script). `no-explicit-any` is currently off for the frontend.
      "@typescript-eslint/no-explicit-any": "off",
      "no-console": "off",
    },
  },
  // Test files: disable all restrictions + JSDoc
  {
    files: ["src/**/*.test.ts", "src/**/*.integration.test.ts", "packages/assets/**/*.test.ts", "packages/assets/**/*.integration.test.ts", "packages/plugins/**/*.test.ts", "packages/core/**/*.test.ts", "packages/core/**/*.integration.test.ts", "packages/i18n/**/*.test.ts", "packages/i18n/**/*.integration.test.ts"],
    rules: {
      // Tests print diagnostic output to the runner's stdout on purpose; there is
      // no server process and no structured-log contract to route it through.
      "no-console": "off",
      "no-restricted-syntax": "off",
      "no-empty": "off",
      "@typescript-eslint/no-empty-function": "off",
      "local/options-object-params": "off",
      "jsdoc/require-param": "off",
      "jsdoc/require-returns": "off",
      "jsdoc/require-throws": "off",
    },
  },
  // Generated artifacts (db:sync-* / db:sync-manifest) — never hand-edit
  {
    files: [
      "src/db/schema*.ts",
      "src/db/schema.ts",
      "src/db/schema-manifest.ts",
      "src/validation/db-schemas.ts",
      "src/test-utils/insert-helpers.ts",
    ],
    rules: {
      "jsdoc/require-param": "off",
      "jsdoc/require-returns": "off",
      "jsdoc/require-throws": "off",
      // Generated verbatim by `bun run db:sync-*`; autofix output would be
      // undone by the next generator run, so padding is exempt here.
      "padding-line-between-statements": "off",
      // insert-helpers.ts is 169 of the rule's 1247 findings (13.6%) and is
      // emitted verbatim by `bun run db:sync-types`; rewriting its signatures
      // would be undone by the next generator run.
      "local/options-object-params": "off",
    },
  },
  // src/frontend/alpine/json.ts owns the frontend safe-JSON wrapper, so its own
  // JSON.parse call is the implementation the rest of the tree is banned from.
  {
    files: [
      "src/frontend/alpine/json.ts",
    ],
    rules: {
      "no-restricted-syntax": "off",
      "no-restricted-globals": "off",
    },
  },
  // Owner modules in packages/core: each file below IS the implementation the
  // restricted-syntax bans point at (safe-json owns JSON.parse/stringify;
  // base64 owns the btoa/atob wrappers; date owns toDate/parseExpiryMs and
  // therefore bare Date.parse/new Date). Same precedent as the
  // src/frontend/alpine/json.ts and src/utils.ts blocks above.
  {
    files: [
      "packages/core/src/utils/safe-json.ts",
      "packages/core/src/utils/base64.ts",
      "packages/core/src/utils/date.ts",
    ],
    rules: {
      "no-restricted-syntax": "off",
    },
  },
  // Specific source files with JSON.parse/stringify or fetch
  {
    files: [
      "src/utils.ts",
    ],
    rules: {
      "no-restricted-syntax": "off",
      "no-restricted-globals": "off",
    },
  },
  // game-canvas border widths are unit-suffixed CSS ("2px"): Number.parseFloat
  // is the correct parser there — the strict helpers reject trailing garbage
  // by design. Only the parse-number selectors are off here; every other
  // custom ban stays on.
  {
    files: [
      "src/frontend/alpine/game-canvas/render.ts",
    ],
    rules: {
      "no-restricted-syntax": ["error", ...customRestrictedSyntax.filter((s) => !parseNumberSelectors.includes(s),)],
    },
  },
  // Legitimate new Date(epochMs) — safe epoch math, not untrusted string input.
  // These compute timestamps from Date.now() ± offsets, not from DB/user strings.
  {
    files: [
      "src/chat/moderation.ts",
      "src/chat/proactive/timing.ts",
      "src/chat/proactive/index.ts",
      "src/chat/proactive/annotations.ts",
      "src/async/offload-pass.ts",
      "src/telemetry/cleanup.ts",
      "src/memory/purge.ts",
      "src/middleware/auth/authenticate.ts",
      "src/routes/admin/aux-telemetry.ts",
      "src/routes/telemetry-purge.ts",
      "src/routes/auth/session.ts",
      "src/routes/messages/archiving.ts",
      "src/federation/sharing.ts",
      "src/crypto/key-rotation/find-expired.ts",
      "src/services/trade/counter.ts",
    ],
    rules: {
      "no-restricted-syntax": "off",
    },
  },
  // TUI app: process.exit allowed
  {
    files: ["src/tui/app.ts", "bin/lolo.ts"],
    rules: {
      "unicorn/no-process-exit": "off",
    },
  },
  // src/utils.ts barrel: the safe-json re-export itself is the convention.
  {
    files: ["src/utils.ts"],
    rules: {
      "no-restricted-imports": "off",
    },
  },
  // Build scripts (TypeScript): minimal surface - parser + bun/node globals so
  // the files parse and eslint-disable comments resolve. No rule set: these are
  // CLI glue that was never linted, and oxlint keeps handling the rest. They
  // also live in tsconfig.scripts.json, not the src project, so no typed rules.
  {
    files: ["scripts/**/*.ts"],
    languageOptions: {
      parser: tseslint.parser,
      globals: {
        ...globals.bun,
        ...globals.node,
      },
    },
    rules: {
      "unicorn/no-process-exit": "off",
      "local/options-object-params": "off",
    },
  },
  // Build scripts (JavaScript .mjs): same minimal surface as the .ts block
  // above - bun/node globals so the files parse and eslint-disable comments
  // resolve. No rule set beyond that; oxlint keeps handling the rest.
  {
    files: ["scripts/**/*.mjs"],
    languageOptions: {
      globals: {
        ...globals.bun,
        ...globals.node,
      },
    },
    rules: {
      "unicorn/no-process-exit": "off",
      "local/options-object-params": "off",
    },
  },
  // parseInt/parseFloat (bare + Number. member forms) stay banned in tests,
  // e2e and scripts; every other custom ban is off there (see the blocks
  // above).
  {
    files: ["src/**/*.test.ts", "packages/assets/**/*.test.ts", "packages/assets/**/*.integration.test.ts", "packages/plugins/**/*.test.ts", "packages/core/**/*.test.ts", "packages/core/**/*.integration.test.ts", "packages/i18n/**/*.test.ts", "packages/i18n/**/*.integration.test.ts", "tests/e2e/**/*.ts", "scripts/**/*.ts", "scripts/**/*.mjs"],
    rules: {
      "no-restricted-syntax": ["error", ...parseNumberSelectors],
    },
  },
];
