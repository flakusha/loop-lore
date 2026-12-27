#!/usr/bin/env bun
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the i18n static-key gate: extraction rules, missing-key
 * detection, and the gate's exit-code contract.
 */
import { expect, test, } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";

const GATE = join(import.meta.dir, "i18n-keys.mjs",);
const LEXER = join(import.meta.dir, "i18n-keys-lexer.mjs",);
import { DYNAMIC_PREFIXES, } from "./i18n-dead-keys.mjs";
import { allFamilyKeys, DYNAMIC_FAMILIES, } from "./i18n-dynamic-families.mjs";

/**
 * Create a throwaway project fixture with src/ and en.json, copy the gate
 * in, run it, and return { code, stdout }.
 */
function runFixture(files,) {
  const root = mkdtempSync(join(tmpdir(), "i18n-keys-",),);
  try {
    const srcDir = join(root, "src",);
    mkdirSync(join(srcDir, "public", "locales",), { recursive: true, },);
    mkdirSync(join(srcDir, "components",), { recursive: true, },);
    for (const [name, content,] of Object.entries(files,)) {
      const full = join(root, name,);
      mkdirSync(join(full, "..",), { recursive: true, },);
      writeFileSync(full, content,);
    }
    const script = join(root, "scripts", "check", "i18n-keys.mjs",);
    mkdirSync(join(root, "scripts", "check",), { recursive: true, },);
    copyFileSync(GATE, script,);
    // The gate imports its siblings (shared flatten, dynamic-family table,
    // marker policy, template-arg parsing); the fixture needs them copied
    // too or every run crashes on import.
    for (
      const sibling of [
        "i18n-dead-keys.mjs",
        "i18n-dynamic-families.mjs",
        "i18n-dynamic-markers.mjs",
        "i18n-template-args.mjs",
      ]
    ) {
      copyFileSync(join(import.meta.dir, sibling,), join(root, "scripts", "check", sibling,),);
    }
    copyFileSync(LEXER, join(root, "scripts", "check", "i18n-keys-lexer.mjs",),);
    // Stub source modules for the import-backed families so the enumerator
    // resolves inside the fixture (the real gate run imports the real src/).
    const stubs = {
      "src/integrations/harness/provider-tos.ts":
        'export const HARNESS_USAGE_CLASSES = ["subscription-backed", "local", "api"];',
      "src/frontend/alpine/world-create-wizard.ts":
        'export const WIZARD_STEPS = ["basics", "conditions", "locations", "review"];',
      "src/frontend/alpine/shortcuts.ts":
        'export const DEFAULT_KEYMAP = [{ combo: "?", action: "toggle-help" }, { combo: "j", action: "scroll-down" }];',
      "src/frontend/effects/overlays.ts":
        'export const CONDITION_ICONS = [{ icon: "a", key: "combat" }, { icon: "b", key: "danger" }];',
    };
    for (const [name, content,] of Object.entries(stubs,)) {
      const full = join(root, name,);
      mkdirSync(join(full, "..",), { recursive: true, },);
      writeFileSync(full, content,);
    }
    const proc = Bun.spawnSync(["bun", script,], { cwd: root, stdout: "pipe", stderr: "pipe", },);
    return {
      code: proc.exitCode,
      out: new TextDecoder().decode(proc.stdout,),
      err: new TextDecoder().decode(proc.stderr,),
    };
  } finally {
    rmSync(root, { recursive: true, force: true, },);
  }
}

const EN_JSON = JSON.stringify(
  {
    greetings: { hello: "Hello", },
    errors: { notFound: "Not found", },
  },
  null,
  2,
);

test("success count is static keys only — bare-marker sites are not counted", () => {
  // Regression guard: reasonless-marker records share the dedupe set with
  // static keys; the reported count must come from the static-key set alone.
  const { code, out, } = runFixture({
    "src/public/locales/en.json": EN_JSON,
    "src/frontend/alpine/widget.ts": 't("greetings.hello")\nt(someVar) // i18n-dynamic-key\n',
  },);
  expect(code,).toBe(0,);
  expect(out,).toContain("all 1 static t() keys",);
  expect(out,).not.toContain("all 2 static t() keys",);
});

test("all keys resolve — exit 0", () => {
  const { code, out, err, } = runFixture({
    "src/public/locales/en.json": EN_JSON,
    "src/app.ts": 't("greetings.hello")\nt("errors.notFound")\n',
  },);
  if (code !== 0) { console.error("FAIL all-resolve:", { code, out, err, },); }
  expect(code,).toBe(0,);
  expect(out,).toContain("all",);
});

test("missing key — exit 1 with key listed", () => {
  const { code, out, } = runFixture({
    "src/public/locales/en.json": EN_JSON,
    "src/app.ts": 't("greetings.hello")\nt("errors.serverError")\n',
  },);
  expect(code,).toBe(1,);
  expect(out,).toContain("errors.serverError",);
});

test("unquoted member-expression key in UI surface — exit 1 with identifier listed", () => {
  const { code, out, } = runFixture({
    "src/public/locales/en.json": EN_JSON,
    "src/components/widget.html": `<span x-text="t(chats.foo)"></span>\n`,
  },);
  expect(code,).toBe(1,);
  expect(out,).toContain("chats.foo",);
});

test("unquoted identifier key in TS UI surface — exit 1", () => {
  const { code, out, } = runFixture({
    "src/public/locales/en.json": EN_JSON,
    "src/frontend/alpine/widget.ts": "t(someVar)\n",
  },);
  expect(code,).toBe(1,);
  expect(out,).toContain("someVar",);
});

test("unquoted key outside UI surfaces is not flagged", () => {
  const { code, } = runFixture({
    "src/public/locales/en.json": EN_JSON,
    "src/backend/render.ts": "t(someVar)\n",
  },);
  expect(code,).toBe(0,);
});

test("i18n-dynamic-key marker on the call line allows a dynamic key", () => {
  const { code, } = runFixture({
    "src/public/locales/en.json": EN_JSON,
    "src/frontend/alpine/widget.ts": "t(someVar) // i18n-dynamic-key\n",
  },);
  expect(code,).toBe(0,);
});

test("i18n-dynamic-key marker on the line above allows a dynamic HTML key", () => {
  const { code, } = runFixture({
    "src/public/locales/en.json": EN_JSON,
    "src/components/widget.html": `<!-- i18n-dynamic-key -->\n<span x-text="t(opt.labelKey)"></span>\n`,
  },);
  expect(code,).toBe(0,);
});

test("marker lines above inside the same multi-line start tag is allowed", () => {
  const { code, } = runFixture({
    "src/public/locales/en.json": EN_JSON,
    "src/components/widget.html": [
      "<div",
      "  <!-- i18n-dynamic-key -->",
      '  x-show="open"',
      '  x-text="t(opt.labelKey)"',
      "></div>",
      "",
    ].join("\n",),
  },);
  expect(code,).toBe(0,);
});

test("marker inside a preceding comment block is allowed", () => {
  const { code, } = runFixture({
    "src/public/locales/en.json": EN_JSON,
    "src/components/widget.html": [
      "<!--",
      "i18n-dynamic-key",
      "-->",
      "<div",
      '  x-text="t(opt.labelKey)"',
      "></div>",
      "",
    ].join("\n",),
  },);
  expect(code,).toBe(0,);
});

test("marker belonging to the previous element does not exempt the next element", () => {
  const { code, out, } = runFixture({
    "src/public/locales/en.json": EN_JSON,
    "src/components/widget.html": [
      "<!-- i18n-dynamic-key -->",
      '<span x-text="t(a.first)"></span>',
      '<span x-text="t(other.key)"></span>',
      "",
    ].join("\n",),
  },);
  expect(code,).toBe(1,);
  expect(out,).toContain("other.key",);
});

test("marker two elements back does not exempt the current element", () => {
  const { code, } = runFixture({
    "src/public/locales/en.json": EN_JSON,
    "src/components/widget.html": [
      "<!-- i18n-dynamic-key -->",
      '<span x-text="t(a.first)"></span>',
      "<div></div>",
      '<span x-text="t(other.key)"></span>',
      "",
    ].join("\n",),
  },);
  expect(code,).toBe(1,);
});

test("concatenated keys are skipped (not static)", () => {
  const { code, } = runFixture({
    "src/public/locales/en.json": EN_JSON,
    "src/app.ts": 't("errors." + kind)\n',
  },);
  expect(code,).toBe(0,);
});

// en.json containing every family key, so family-matched template sites
// pass and only the behaviour under test can fail the fixture. Enumerated
// from the real source constants (allFamilyKeys resolves against this
// repo's src/), so a stub/source drift in the key SETS cannot make a
// fixture test pass vacuously.
const FAMILY_EN_JSON = JSON.stringify(
  Object.fromEntries((await allFamilyKeys()).keys.map((k,) => [k, "x",]),),
  null,
  2,
);

test("family-matched template literal with all keys present — exit 0", () => {
  const { code, out, err, } = runFixture({
    "src/public/locales/en.json": FAMILY_EN_JSON,
    "src/frontend/alpine/widget.ts": "t(`harness.usage.${value}`)\n",
  },);
  if (code !== 0) { console.error("FAIL family-present:", { code, out, err, },); }
  expect(code,).toBe(0,);
});

test("family key missing from en.json — exit 1 with key listed", () => {
  const en = JSON.parse(FAMILY_EN_JSON,);
  delete en["harness.usage.api"];
  const { code, out, } = runFixture({
    "src/public/locales/en.json": JSON.stringify(en, null, 2,),
    "src/frontend/alpine/widget.ts": "t(`harness.usage.${value}`)\n",
  },);
  expect(code,).toBe(1,);
  expect(out,).toContain("dynamic family key(s) missing from en.json",);
  expect(out,).toContain("harness.usage.api",);
});

test("template literal with no matching family and no marker — exit 1", () => {
  const { code, out, } = runFixture({
    "src/public/locales/en.json": FAMILY_EN_JSON,
    "src/frontend/alpine/widget.ts": "t(`some.other.${value}`)\n",
  },);
  expect(code,).toBe(1,);
  expect(out,).toContain("unresolvable dynamic",);
  expect(out,).toContain("some.other.",);
});

test("template literal with two interpolations and no family — exit 1", () => {
  const { code, out, } = runFixture({
    "src/public/locales/en.json": FAMILY_EN_JSON,
    "src/frontend/alpine/widget.ts": "t(`some.other.${cap(id)}${extra(id)}`)\n",
  },);
  expect(code,).toBe(1,);
  expect(out,).toContain("unresolvable dynamic",);
});

test("template literal with zero interpolations — exit 1 (dynamic, not skipped)", () => {
  const { code, out, } = runFixture({
    "src/public/locales/en.json": EN_JSON,
    "src/app.ts": "t(`errors.notFound`)\n",
  },);
  expect(code,).toBe(1,);
  expect(out,).toContain("unresolvable dynamic",);
});

test("i18n-dynamic-key marker with a reason exempts an unmatched template literal", () => {
  const { code, out, } = runFixture({
    "src/public/locales/en.json": FAMILY_EN_JSON,
    "src/frontend/alpine/widget.ts": "t(`some.other.${value}`) // i18n-dynamic-key: literals chosen above\n",
  },);
  expect(code,).toBe(0,);
  expect(out,).not.toContain("will become an error",);
});

test("bare i18n-dynamic-key marker — exit 0 with will-become-an-error warning", () => {
  const { code, out, } = runFixture({
    "src/public/locales/en.json": FAMILY_EN_JSON,
    "src/frontend/alpine/widget.ts": "t(someVar) // i18n-dynamic-key\n",
  },);
  expect(code,).toBe(0,);
  expect(out,).toContain("will become an error",);
  expect(out,).toContain("frontend/alpine/widget.ts:1",);
});

test("adjacent interpolations building one family value match the family", () => {
  const { code, out, err, } = runFixture({
    "src/public/locales/en.json": FAMILY_EN_JSON,
    "src/frontend/alpine/widget.ts": "t(`worlds.wizardStep${cap(id)}${rest(id)}`)\n",
  },);
  if (code !== 0) { console.error("FAIL adjacent-interp:", { code, out, err, },); }
  expect(code,).toBe(0,);
});

test("locale missing a family key — warning lists locale and key, exit 0", () => {
  const de = JSON.parse(FAMILY_EN_JSON,);
  delete de["harness.usage.api"];
  const { code, out, } = runFixture({
    "src/public/locales/en.json": FAMILY_EN_JSON,
    "src/public/locales/de.json": JSON.stringify(de, null, 2,),
    "src/frontend/alpine/widget.ts": "t(`harness.usage.${value}`)\n",
  },);
  expect(code,).toBe(0,);
  expect(out,).toContain("de.json",);
  expect(out,).toContain("falls back to English",);
  expect(out,).toContain("harness.usage.api",);
});

test("every family prefix is allowlisted in DYNAMIC_PREFIXES", () => {
  for (const family of DYNAMIC_FAMILIES) {
    expect(
      DYNAMIC_PREFIXES.some((p,) => p === family.prefix),
      `${family.prefix} missing from DYNAMIC_PREFIXES`,
    ).toBe(true,);
  }
});

test("enumerators resolve against the REAL source modules", async () => {
  // allFamilyKeys() imported above runs with this file's PROJECT_ROOT (the
  // repo root), so it enumerates the real src/ constants — not the fixture
  // stubs. A renamed/removed enum member or a moved module breaks this test.
  const { keys, skipped, } = await allFamilyKeys();
  expect(skipped,).toEqual([],);
  expect(keys.length,).toBe(45,);
  for (
    const key of [
      "harness.usage.subscription-backed",
      "characterSources.health.needs_key",
      "worlds.wizardStepBasics",
      "frontend.keynav.actions.battle-slot-9",
      "frontend.keynav.editor.duplicate",
      "effects.conditions.music",
    ]
  ) {
    expect(keys,).toContain(key,);
  }
});

test("pinned family values match the REAL source modules (drift guard)", () => {
  // The DOM-importing modules cannot be runtime-imported by the gate, so
  // their constants are pinned in DYNAMIC_FAMILIES; this reads the real
  // source text and fails when a member is renamed, added or removed.
  const root = join(import.meta.dir, "..", "..",);
  const src = (p,) => readFileSync(join(root, p,), "utf-8",);
  const wizard = src("src/frontend/alpine/world-create-wizard.ts",);
  const stepsStart = wizard.indexOf("WIZARD_STEPS",);
  const stepsEnd = wizard.indexOf("];", stepsStart,);
  const steps = [...wizard.slice(stepsStart, stepsEnd,).matchAll(/"([a-z]+)"/g,),]
    .map((m,) => m[1]);
  expect(steps,).toEqual(["basics", "conditions", "locations", "review",],);

  const shortcuts = src("src/frontend/alpine/shortcuts.ts",);
  const keymapStart = shortcuts.indexOf("DEFAULT_KEYMAP",);
  const keymapEnd = shortcuts.indexOf("];", keymapStart,);
  const actions = [
    ...shortcuts.slice(keymapStart, keymapEnd,).matchAll(/action: "([^"]+)"/g,),
  ].map((m,) => m[1]);
  expect(actions,).toEqual([
    "toggle-help",
    "goto-chatlist",
    "goto-personas",
    "goto-characters",
    "goto-settings",
    "goto-gallery",
    "goto-home",
    "prev-chat",
    "next-chat",
    "scroll-down",
    "scroll-up",
    "battle-slot-1",
    "battle-slot-2",
    "battle-slot-3",
    "battle-slot-4",
    "battle-slot-5",
    "battle-slot-6",
    "battle-slot-7",
    "battle-slot-8",
    "battle-slot-9",
    "focus-inventory",
    "focus-locations",
    "focus-travel",
  ],);

  const overlays = src("src/frontend/effects/overlays.ts",);
  const iconsStart = overlays.indexOf("CONDITION_ICONS",);
  const iconsEnd = overlays.indexOf("];", iconsStart,);
  const conditions = [
    ...overlays.slice(iconsStart, iconsEnd,).matchAll(/key: "([^"]+)"/g,),
  ].map((m,) => m[1]);
  expect(conditions,).toEqual(
    ["combat", "danger", "magic", "night", "fire", "romance", "warning", "music",],
  );

  // Pinned lists in the family table must equal the source sets above.
  const familyValues = (prefix,) => DYNAMIC_FAMILIES.find((f,) => f.prefix === prefix)?.values;
  expect(familyValues("worlds.wizardStep",),).toEqual(steps,);
  expect(familyValues("frontend.keynav.actions.",),).toEqual(actions,);
  expect(familyValues("effects.conditions.",),).toEqual(conditions,);
});

test("ternary branches are both checked", () => {
  const { code, out, } = runFixture({
    "src/public/locales/en.json": EN_JSON,
    "src/app.ts": 't(isEdit ? "errors.notFound" : "errors.serverError")\n',
  },);
  expect(code,).toBe(1,);
  expect(out,).toContain("errors.serverError",);
});

test("human-readable literal passed to t() — exit 1 with literal listed", () => {
  const { code, out, } = runFixture({
    "src/public/locales/en.json": EN_JSON,
    "src/app.ts": 't("Show pinned messages")\n',
  },);
  expect(code,).toBe(1,);
  expect(out,).toContain("Show pinned messages",);
});

test("sole non-dotted literal passed to t() — exit 1 with literal listed", () => {
  const { code, out, } = runFixture({
    "src/public/locales/en.json": EN_JSON,
    "src/app.ts": 't("msgs")\n',
  },);
  expect(code,).toBe(1,);
  expect(out,).toContain("msgs",);
});

test("sole dotted literal still resolves as a catalog key — exit 0", () => {
  const { code, } = runFixture({
    "src/public/locales/en.json": EN_JSON,
    "src/app.ts": 't("greetings.hello")\n',
  },);
  expect(code,).toBe(0,);
});

test("non-dotted literal embedded in a ternary is not flagged", () => {
  const { code, out, } = runFixture({
    "src/public/locales/en.json": EN_JSON,
    "src/app.ts": 't(isNew ? "msgs" : "others")\n',
  },);
  expect(code,).toBe(0,);
  expect(out,).not.toContain("msgs",);
});

test("literal inside a comment is not flagged", () => {
  const { code, out, } = runFixture({
    "src/public/locales/en.json": EN_JSON,
    "src/app.ts": '// t("msgs") is a placeholder\n/* t("others") */\n',
  },);
  expect(code,).toBe(0,);
  expect(out,).not.toContain("msgs",);
});

test("params values are not mistaken for keys or literals", () => {
  const { code, } = runFixture({
    "src/public/locales/en.json": EN_JSON,
    "src/app.ts": 't("greetings.hello", { name: "Bob", },)\n',
  },);
  expect(code,).toBe(0,);
});

test("runtime registry: every registered command resolves to a commands.<name> key", () => {
  // Runs the gate in-tree (cwd = project root) so the dynamic registry
  // import resolves the real command barrel. A registered command without
  // a catalog key must fail the gate — the palette renders t(key) raw.
  const proc = Bun.spawnSync(["bun", GATE,], {
    cwd: join(import.meta.dir, "..", "..",),
    stdout: "pipe",
    stderr: "pipe",
  },);
  const out = new TextDecoder().decode(proc.stdout,);
  if (proc.exitCode !== 0) { console.error("FAIL runtime-registry:", { code: proc.exitCode, out, },); }
  expect(proc.exitCode,).toBe(0,);
  expect(out,).toContain("all runtime commands keyed",);
});

test("runtime registry: gate source performs the runtime check", () => {
  // Guards against silent deletion of the registry-check block: the
  // static extractor skips template/concatenated keys and can never
  // see runtime-minted commands.<name> keys on its own.
  const gateSrc = readFileSync(GATE, "utf-8",);
  expect(gateSrc,).toContain("listCommands",);
});

test("multi-line t() key is extracted — exit 0", () => {
  const { code, out, } = runFixture({
    "src/public/locales/en.json": EN_JSON,
    "src/frontend/app.ts": `t(
  cond ? "greetings.hello" : "errors.notFound",
)`,
  },);
  if (code !== 0) { console.error("FAIL multiline-resolve:", { code, out, },); }
  expect(code,).toBe(0,);
});

test("multi-line t() key missing from catalog — exit 1 with key listed", () => {
  const { code, out, } = runFixture({
    "src/public/locales/en.json": EN_JSON,
    "src/frontend/app.ts": `this.error = t(
  ok ? "greetings.hello" : "errors.missingKey",
);`,
  },);
  expect(code,).toBe(1,);
  expect(out,).toContain("errors.missingKey",);
});

test("multi-line t() params object is not mistaken for a key", () => {
  const { code, } = runFixture({
    "src/public/locales/en.json": EN_JSON,
    "src/frontend/app.ts": `t(
  "greetings.hello",
  { name: "Bob", other: "x" },
)`,
  },);
  expect(code,).toBe(0,);
});

test("apostrophe inside a backtick template does not poison later calls", () => {
  // Regression: the whole-text scanner must lex template literals, so a
  // quoted word or "it's" inside a backtick string cannot flip string
  // state and silently swallow every later t( in the file. The later
  // valid key must still be extracted; the template text must not.
  const { code, out, } = runFixture({
    "src/public/locales/en.json": EN_JSON,
    "src/frontend/app.ts": [
      'const banner = `it\'s a "quoted" template`;',
      't("greetings.hello");',
      't("errors.notFound");',
      "",
    ].join("\n",),
  },);
  if (code !== 0) { console.error("FAIL template-apostrophe:", { code, out, },); }
  expect(code,).toBe(0,);
  expect(out,).not.toContain(`a "quoted" template`,);
});

test("unterminated t( call — exit 1 with file:line", () => {
  // A mis-lexed or malformed call must fail loudly instead of silently
  // under-reporting every later call site in the file.
  const { code, out, } = runFixture({
    "src/public/locales/en.json": EN_JSON,
    "src/frontend/app.ts": 't("greetings.hello"\nt("errors.notFound");\n',
  },);
  expect(code,).toBe(1,);
  expect(out,).toContain("unterminated t()",);
  expect(out,).toContain("(frontend/app.ts:1)",);
});

test("t( inside a string literal is text, not a call", () => {
  const { code, } = runFixture({
    "src/public/locales/en.json": EN_JSON,
    "src/frontend/app.ts": 'expect(html).toContain("{{{t(");\nt("greetings.hello");\n',
  },);
  expect(code,).toBe(0,);
});
