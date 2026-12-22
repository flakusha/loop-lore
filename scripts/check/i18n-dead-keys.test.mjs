#!/usr/bin/env bun
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the i18n dead-key gate: detection, dynamic-prefix allowlist,
 * baseline behavior, --write-baseline, and pure detector functions.
 */
import { expect, test, } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import {
  classifyKeys,
  extractStringLiterals,
  flatten,
  isDynamicKey,
} from "./i18n-dead-keys.mjs";

const GATE = join(import.meta.dir, "i18n-dead-keys.mjs",);

/**
 * Create a throwaway project fixture with src/ and en.json, copy the gate
 * in, run it, and return { code, out, err }.
 */
function runFixture(files, args = [],) {
  const root = mkdtempSync(join(tmpdir(), "i18n-dead-keys-",),);
  try {
    mkdirSync(join(root, "src", "public", "locales",), { recursive: true, },);
    mkdirSync(join(root, "src", "components",), { recursive: true, },);
    for (const [name, content,] of Object.entries(files,)) {
      const full = join(root, name,);
      mkdirSync(join(full, "..",), { recursive: true, },);
      writeFileSync(full, typeof content === "string" ? content : JSON.stringify(content, null, 2,),);
    }
    const script = join(root, "scripts", "check", "i18n-dead-keys.mjs",);
    mkdirSync(join(root, "scripts", "check",), { recursive: true, },);
    copyFileSync(GATE, script,);
    const proc = Bun.spawnSync(["bun", script, ...args,], { cwd: root, stdout: "pipe", stderr: "pipe", },);
    return {
      code: proc.exitCode,
      out: new TextDecoder().decode(proc.stdout,),
      err: new TextDecoder().decode(proc.stderr,),
      root,
    };
  } finally {
    rmSync(root, { recursive: true, force: true, },);
  }
}

const EN_JSON = JSON.stringify(
  {
    greetings: { hello: "Hello", bye: "Bye", },
    errors: { notFound: "Not found", },
  },
  null,
  2,
);

test("flatten: nested object to dot keys", () => {
  expect(flatten({ a: { b: "x", c: "y", }, d: "z", },).sort(),).toEqual(["a.b", "a.c", "d",],);
});

test("isDynamicKey: matches known dynamic prefixes", () => {
  expect(isDynamicKey("commands.help",),).toBe(true,);
  expect(isDynamicKey("frontend.keynav.actions.goto-home",),).toBe(true,);
  expect(isDynamicKey("frontend.keynav.editor.reserved",),).toBe(true,);
  expect(isDynamicKey("harness.usage.local",),).toBe(true,);
  expect(isDynamicKey("characterSources.health.ok",),).toBe(true,);
  expect(isDynamicKey("worlds.license.useFlags.commercial",),).toBe(true,);
  expect(isDynamicKey("worlds.wizardStepBasics",),).toBe(true,);
  expect(isDynamicKey("admin.title",),).toBe(false,);
  expect(isDynamicKey("common.save",),).toBe(false,);
});

test("extractStringLiterals: captures quoted literals", () => {
  const lits = extractStringLiterals(
    "const a = \"foo.bar\"; const b = 'baz.qux'; const c = `plain`; const d = `has ${x}`;",
  );
  expect(lits.has("foo.bar",),).toBe(true,);
  expect(lits.has("baz.qux",),).toBe(true,);
  expect(lits.has("plain",),).toBe(true,);
  expect(lits.has("has ${x}",),).toBe(false,);
});

test("classifyKeys: referenced / dynamic / dead", () => {
  const literals = new Set(["common.save", "common.cancel",],);
  const keys = ["common.save", "common.cancel", "commands.help", "admin.title",];
  const r = classifyKeys(keys, literals,);
  expect(r.referenced,).toEqual(["common.save", "common.cancel",],);
  expect(r.dynamic,).toEqual(["commands.help",],);
  expect(r.dead,).toEqual(["admin.title",],);
});

test("all keys referenced — exit 0", () => {
  const { code, out, err, } = runFixture({
    "src/public/locales/en.json": EN_JSON,
    "src/app.ts": 't("greetings.hello"); t("greetings.bye"); t("errors.notFound");\n',
  },);
  if (code !== 0) { console.error("FAIL all-referenced:", { code, out, err, },); }
  expect(code,).toBe(0,);
  expect(out,).toContain("OK",);
});

test("unreferenced key not in baseline — exit 1", () => {
  const { code, out, } = runFixture({
    "src/public/locales/en.json": EN_JSON,
    "src/app.ts": 't("greetings.hello"); t("greetings.bye");\n',
  },);
  expect(code,).toBe(1,);
  expect(out,).toContain("errors.notFound",);
  expect(out,).toContain("NEW unreferenced",);
});

test("unreferenced key present in baseline — exit 0", () => {
  const { code, out, err, } = runFixture({
    "src/public/locales/en.json": EN_JSON,
    "src/app.ts": 't("greetings.hello"); t("greetings.bye");\n',
    "scripts/check/i18n-dead-keys-baseline.json": JSON.stringify(["errors.notFound",],),
  },);
  if (code !== 0) { console.error("FAIL baselined:", { code, out, err, },); }
  expect(code,).toBe(0,);
  expect(out,).toContain("known-dead (baselined)",);
});

test("dynamic-prefix key is not reported dead", () => {
  const en = JSON.stringify({ commands: { help: "Help", foo: "Foo", }, greetings: { hello: "Hi", }, },);
  const { code, out, err, } = runFixture({
    "src/public/locales/en.json": en,
    "src/app.ts": 't("greetings.hello");\n// commands.* are built as "commands." + name at runtime\n',
  },);
  if (code !== 0) { console.error("FAIL dynamic:", { code, out, err, },); }
  expect(code,).toBe(0,);
  expect(out,).toContain("dynamic-allowlisted",);
  expect(out,).not.toContain("commands.help",);
  expect(out,).not.toContain("commands.foo",);
});

test("reference in html view counts", () => {
  const { code, out, err, } = runFixture({
    "src/public/locales/en.json": EN_JSON,
    "src/views/page.html":
      '<h1>{{{t("greetings.hello")}}}</h1><p>{{{t("greetings.bye")}}}</p><span>{{{t("errors.notFound")}}}</span>\n',
  },);
  if (code !== 0) { console.error("FAIL html:", { code, out, err, },); }
  expect(code,).toBe(0,);
});

test("reference in packages/ counts", () => {
  const { code, out, err, } = runFixture({
    "src/public/locales/en.json": EN_JSON,
    "packages/foo/src/ui.ts": 'const k = "greetings.hello"; const j = "greetings.bye"; const m = "errors.notFound";\n',
  },);
  if (code !== 0) { console.error("FAIL packages:", { code, out, err, },); }
  expect(code,).toBe(0,);
});

test("--write-baseline writes sorted dead keys", () => {
  const root = mkdtempSync(join(tmpdir(), "i18n-dead-keys-wb-",),);
  try {
    mkdirSync(join(root, "src", "public", "locales",), { recursive: true, },);
    writeFileSync(join(root, "src", "public", "locales", "en.json",), EN_JSON,);
    writeFileSync(join(root, "src", "app.ts",), 't("greetings.hello");\n',);
    const script = join(root, "scripts", "check", "i18n-dead-keys.mjs",);
    mkdirSync(join(root, "scripts", "check",), { recursive: true, },);
    copyFileSync(GATE, script,);
    const proc = Bun.spawnSync(["bun", script, "--write-baseline",], { cwd: root, stdout: "pipe", stderr: "pipe", },);
    expect(proc.exitCode,).toBe(0,);
    const baseline = JSON.parse(
      readFileSync(join(root, "scripts", "check", "i18n-dead-keys-baseline.json",), "utf-8",),
    );
    expect(baseline,).toEqual(["errors.notFound", "greetings.bye",],);
  } finally {
    rmSync(root, { recursive: true, force: true, },);
  }
});

test("stale baseline entry is reported but does not fail", () => {
  const { code, out, err, } = runFixture({
    "src/public/locales/en.json": EN_JSON,
    "src/app.ts": 't("greetings.hello"); t("greetings.bye"); t("errors.notFound");\n',
    "scripts/check/i18n-dead-keys-baseline.json": JSON.stringify(["errors.notFound",],),
  },);
  if (code !== 0) { console.error("FAIL stale:", { code, out, err, },); }
  expect(code,).toBe(0,);
  expect(out,).toContain("stale baseline",);
});

test("real project: gate passes on current repo (baseline-aware)", () => {
  const proc = Bun.spawnSync(["bun", GATE,], {
    cwd: join(import.meta.dir, "..", "..",),
    stdout: "pipe",
    stderr: "pipe",
  },);
  const out = new TextDecoder().decode(proc.stdout,);
  const err = new TextDecoder().decode(proc.stderr,);
  if (proc.exitCode !== 0) { console.error("FAIL real-project:", { code: proc.exitCode, out, err, },); }
  expect(proc.exitCode,).toBe(0,);
  expect(out,).toContain("OK",);
});
