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
      "  x-show=\"open\"",
      "  x-text=\"t(opt.labelKey)\"",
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
      "  x-text=\"t(opt.labelKey)\"",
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
      "<span x-text=\"t(a.first)\"></span>",
      "<span x-text=\"t(other.key)\"></span>",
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
      "<span x-text=\"t(a.first)\"></span>",
      "<div></div>",
      "<span x-text=\"t(other.key)\"></span>",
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

test("template literal keys are skipped", () => {
  const { code, } = runFixture({
    "src/public/locales/en.json": EN_JSON,
    "src/app.ts": "t(`errors.${kind}`)\n",
  },);
  expect(code,).toBe(0,);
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
