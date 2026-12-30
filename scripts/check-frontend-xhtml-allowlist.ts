#!/usr/bin/env bun
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Frontend x-html allowlist check.
 *
 * Scans x-html bindings (Alpine innerHTML) in HTML files, flagging any
 * binding whose root identifier is NOT in the audited-safe allowlist.
 * Every allowlisted value routes through DOMPurify.sanitize / escapeHtml.
 * Blocking gate. Run: bun run scripts/check-frontend-xhtml-allowlist.ts
 */

import { readdirSync, readFileSync, statSync, } from "node:fs";
import path from "node:path";
import { argument, object, runScript, string, withDefault, } from "../src/cli/parser";

const ROOT = path.resolve(import.meta.dir, "..",);

const parser = object({
  target: withDefault(argument(string(),), path.join(ROOT, "src",),),
},);

const { target, } = runScript(parser, {
  programName: "check-frontend-xhtml-allowlist",
  brief: "Blocking allowlist check for x-html bindings in frontend HTML.",
  help: "option",
},);
const TARGET = path.resolve(target,);

const ALLOWLIST: Record<string, true> = {
  renderMarkdown: true,
  renderMusicEmbed: true,
  previewHtml: true,
  composerPreviewHtml: true,
  fractalTreeMarkup: true,
  renderTreeMarkup: true,
  svgInner: true,
  kgGraphSvg: true,
  gradingAnalyticsMarkup: true,
  // Audited: renderComparisonsAnalyticsPanel in src/frontend/alpine/admin-analytics-comparisons.ts:40-84 (escapeHtml on every cell).
  comparisonsAnalyticsMarkup: true,
  harnessGradingMarkup: true,
  renderBody: true,
};

const SCOPES = ["src/components", "src/views", "src/frontend",];

function walk(dir: string,): string[] {
  const out: string[] = [];
  if (!statSync(dir,).isDirectory()) { return out; }
  for (const e of readdirSync(dir,)) {
    const p = path.join(dir, e,);
    const s = statSync(p,);
    if (s.isDirectory()) { out.push(...walk(p,),); }
    // .html only: x-html emitted from .ts template strings is out of scope (none exists today).
    else if (e.endsWith(".html",)) { out.push(p,); }
  }
  return out;
}

interface Finding {
  file: string;
  line: number;
  expr: string;
  root: string;
}

function rootOf(expr: string,): string | null {
  const m = /^[A-Za-z_$][\w$]*/.exec(expr.trim(),);
  return m ? m[0] : null;
}

function scan(): Finding[] {
  const findings: Finding[] = [];
  if (!statSync(TARGET,).isDirectory()) { return findings; }
  for (const file of walk(TARGET,)) {
    const rel = path.relative(ROOT, file,);
    if (rel.startsWith("src/",)) {
      if (!SCOPES.some((s,) => rel === s || rel.startsWith(s + "/",))) { continue; }
    }
    const src = readFileSync(file, "utf8",);
    const re = /x-html\s*=\s*(["'])([\s\S]*?)\1/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src,)) !== null) {
      const expr = m[2];
      const root = rootOf(expr,);
      if (root !== null && ALLOWLIST[root]) { continue; }
      const line = src.slice(0, m.index,).split("\n",).length;
      findings.push({ file: rel, line, expr, root: root ?? "(empty)", },);
    }
  }
  return findings;
}

const findings = scan();
console.log("=== Frontend x-html allowlist check (blocking) ===",);
if (findings.length === 0) {
  console.log("OK: All x-html bindings use allowlisted renderers.",);
  process.exit(0,);
}
for (const f of findings) {
  console.log(`  ${f.file}:${f.line}: x-html="${f.expr}" root "${f.root}" not in allowlist.`,);
}
console.log("",);
console.log(
  "error: " + findings.length +
    " out-of-allowlist x-html binding(s). Use an allowlisted renderer or re-audit and extend ALLOWLIST.",
);
process.exit(1,);
