// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { defineConfig, } from "oxlint";

// Type-aware rules: the full set tsgolint implements for oxlint (62 rules).
// `naming-convention` and `prefer-destructuring` are not implemented upstream.
// The allowlist is explicit so a tsgolint release cannot silently add a rule.
//
// Severity policy: `error` for the 13 rules with ZERO production findings (a
// regression fails the run); `warn` for rules that agree with the codebase but
// carry debt today. The loud ones, measured on the canonical scope
// (`bunx oxlint --ignore-pattern '**/*.test.ts' --ignore-pattern tests .`,
// 2026-12-18):
//   prefer-readonly-parameter-types 15,188 - fires on every mutable parameter;
//     this codebase passes mutable DB/config objects by design. Needs a
//     project-level policy before it can block.
//   no-unsafe-type-assertion 3,906, no-unsafe-member-access 3,054,
//     no-unsafe-assignment 1,382, no-unsafe-argument 1,192, no-unsafe-call 554 -
//     pervasive `any` boundaries (Kysely rows, Elysia context, JSON); real debt,
//     not a one-line fix.
//   strict-boolean-expressions 3,826, no-unnecessary-condition 2,218 - style
//     policy disagreements; enable tree-wide only after a project decision.
// Every other warn rule has fewer than 800 production findings.
const typedRules = {
  "typescript/await-thenable": "warn",
  "typescript/consistent-return": "warn",
  "typescript/consistent-type-exports": "warn",
  "typescript/dot-notation": "warn",
  "typescript/no-array-delete": "error",
  "typescript/no-base-to-string": "warn",
  "typescript/no-confusing-void-expression": "warn",
  "typescript/no-deprecated": "warn",
  "typescript/no-duplicate-type-constituents": "warn",
  "typescript/no-floating-promises": "warn",
  "typescript/no-for-in-array": "error",
  "typescript/no-generated-empty-object-type": "warn",
  "typescript/no-implied-eval": "warn",
  "typescript/no-meaningless-void-operator": "warn",
  "typescript/no-misused-promises": "warn",
  "typescript/no-misused-spread": "warn",
  "typescript/no-mixed-enums": "error",
  "typescript/no-redundant-type-constituents": "warn",
  "typescript/no-unnecessary-boolean-literal-compare": "warn",
  "typescript/no-unnecessary-condition": "warn",
  "typescript/no-unnecessary-qualifier": "error",
  "typescript/no-unnecessary-template-expression": "warn",
  "typescript/no-unnecessary-type-arguments": "warn",
  "typescript/no-unnecessary-type-assertion": "warn",
  "typescript/no-unnecessary-type-conversion": "warn",
  "typescript/no-unnecessary-type-parameters": "warn",
  "typescript/no-unsafe-argument": "warn",
  "typescript/no-unsafe-assignment": "warn",
  "typescript/no-unsafe-call": "warn",
  "typescript/no-unsafe-class-instance-assignment": "warn",
  "typescript/no-unsafe-enum-assignment": "error",
  "typescript/no-unsafe-enum-comparison": "error",
  "typescript/no-unsafe-member-access": "warn",
  "typescript/no-unsafe-return": "warn",
  "typescript/no-unsafe-type-assertion": "warn",
  "typescript/no-unsafe-unary-minus": "error",
  "typescript/no-useless-default-assignment": "error",
  "typescript/non-nullable-type-assertion-style": "warn",
  "typescript/only-throw-error": "warn",
  "typescript/prefer-find": "error",
  "typescript/prefer-includes": "warn",
  "typescript/prefer-nullish-coalescing": "warn",
  "typescript/prefer-optional-chain": "warn",
  "typescript/prefer-promise-reject-errors": "warn",
  "typescript/prefer-readonly-parameter-types": "warn",
  "typescript/prefer-readonly": "warn",
  "typescript/prefer-reduce-type-parameter": "error",
  "typescript/prefer-regexp-exec": "warn",
  "typescript/prefer-return-this-type": "error",
  "typescript/prefer-string-starts-ends-with": "warn",
  "typescript/promise-function-async": "warn",
  "typescript/related-getter-setter-pairs": "error",
  "typescript/require-array-sort-compare": "warn",
  "typescript/require-await": "warn",
  "typescript/restrict-plus-operands": "error",
  "typescript/restrict-template-expressions": "warn",
  "typescript/return-await": "warn",
  "typescript/strict-boolean-expressions": "warn",
  "typescript/strict-void-return": "warn",
  "typescript/switch-exhaustiveness-check": "warn",
  "typescript/unbound-method": "warn",
  "typescript/use-unknown-in-catch-callback-variable": "warn",
};

// Typed rules are scoped like `lint:oxlint` (tests excluded) plus the generated
// artifacts ESLint also exempts (eslint.config.mjs generated block): both are
// emitted verbatim by generators, so their findings are not actionable here.
const typedRuleExclusions = [
  "**/*.test.ts",
  "tests/**",
  "src/db/schema*.ts",
  "src/validation/db-schemas.ts",
  "src/test-utils/insert-helpers.ts",
];

const typedRulesOff = Object.fromEntries(
  Object.keys(typedRules,).map((rule,) => [rule, "off",]),
);

export default defineConfig({
  "plugins": ["typescript", "unicorn", "import", "oxc",],
  "categories": {
    "correctness": "error",
    "suspicious": "warn",
    "perf": "warn",
    // NOTE: `style` is intentionally NOT enabled. It pulls in ~86k findings of
    // pure house-style disagreement (one-var, sort-keys, no-magic-numbers,
    // func-style, capitalized-comments, ...) that this codebase deliberately does
    // not follow. ESLint (eslint.config.mjs) owns house style; oxlint owns bug
    // catching. correctness/suspicious/perf are unchanged.
  },
  // Type-aware mode: semantic rules run via tsgolint (oxlint-tsgolint).
  "options": {
    "typeAware": true,
  },
  // Rules pinned to `off` so re-enabling a category can never resurrect them.
  // None of these are `correctness` rules; all report at `warn` today. Each is
  // a house-style disagreement with the codebase as written.
  "rules": {
    "eslint/no-underscore-dangle": "off", // deliberate `__GLOBAL` frontend convention
    "unicorn/no-null": "off", // codebase returns `T | null` everywhere
    "import/no-named-export": "off", // named exports are the house style
    "import/group-exports": "off",
    "import/exports-last": "off",
    "import/prefer-default-export": "off",
    ...typedRules,
  },
  "overrides": [
    {
      "files": typedRuleExclusions,
      "rules": typedRulesOff,
    },
  ],
  "ignorePatterns": [
    "dist/**",
    "node_modules/**",
    "data/**",
    ".tmp/**",
    ".hermes/**",
    "docs/.vitepress/**",
    "docs/research/**",
    "migrations/**",
    "plugins/**",
    "tree/**",
    "bun.lock",
    "*.har",
    "*.example.*",
    ".github/templates/**",
    ".agents/**",
    "coverage/**",
    "src/frontend/vendor/**",
  ],
  "env": {
    "builtin": true,
  },
},);
