// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Detect-only stubs for sources not fully parsed in MVP. */
import { existsSync, readdirSync, statSync, } from "node:fs";
import { join, } from "node:path";
import { hashLocator, resolveAllowedRoot, resolveAllowedTranscriptFile, } from "../confinement";
import { redactText, } from "../redaction";
import type {
  ExternalSessionRef,
  ExternalTranscriptAdapter,
  ExternalTranscriptLimits,
  NormalizedExternalTranscript,
} from "../types";

const REDACT = { redactSecrets: true, redactAbsoluteHomePaths: true, } as const;

function stub(
  kind: ExternalTranscriptAdapter["kind"],
  detectFn: (root: string,) => boolean,
  listFn?: (root: string, limit: number,) => ExternalSessionRef[],
): ExternalTranscriptAdapter {
  return {
    kind,
    async detect(root: string,) {
      try {
        return detectFn(resolveAllowedRoot(root,),);
      } catch {
        return false;
      }
    },
    async listSessions(root: string, opts,) {
      const real = resolveAllowedRoot(root,);
      const limit = Math.max(1, Math.min(200, Math.floor(opts.limit ?? 50,),),);
      return (listFn ? listFn(real, limit,) : []).slice(0, limit,);
    },
    async parseSession(ref, root,) {
      resolveAllowedTranscriptFile(root, ref.locator, 16 * 1024 * 1024,);
      return {
        source: { ...ref, locator: ref.locator, },
        turns: [],
        warnings: [`${kind}_parse_not_implemented_mvp`,],
        redaction: { mode: "strict", secretsRedacted: true, },
      } satisfies NormalizedExternalTranscript;
    },
  };
}

export const agyAdapter: ExternalTranscriptAdapter = stub(
  "agy",
  (root,) => existsSync(join(root, "conversation_summaries.db",),) || existsSync(join(root, "conversations",),),
  (root, limit,) => {
    const refs: ExternalSessionRef[] = [];
    const db = join(root, "conversation_summaries.db",);
    if (existsSync(db,)) {
      try {
        const st = statSync(db,);
        refs.push({
          kind: "agy",
          locator: db,
          locatorHash: hashLocator("agy", db,),
          format: "protobuf-sqlite",
          sizeBytes: st.size,
          mtimeMs: st.mtimeMs,
        },);
      } catch { /* ignore */ }
    }

    return refs.slice(0, limit,);
  },
);

export const aiderAdapter: ExternalTranscriptAdapter = stub(
  "aider",
  (root,) => existsSync(join(root, ".aider.chat.history.md",),),
  (root, limit,) => {
    const refs: ExternalSessionRef[] = [];
    // look for .aider.chat.history.md in root and one level of subdirs
    const candidates = [join(root, ".aider.chat.history.md",),];
    try {
      for (const name of readdirSync(root,)) {
        candidates.push(join(root, name, ".aider.chat.history.md",),);
      }
    } catch { /* ignore */ }

    for (const p of candidates) {
      try {
        const st = statSync(p,);
        if (!st.isFile()) { continue; }
        refs.push({
          kind: "aider",
          locator: p,
          locatorHash: hashLocator("aider", p,),
          format: "markdown",
          sizeBytes: st.size,
          mtimeMs: st.mtimeMs,
        },);
      } catch { /* ignore */ }

      if (refs.length >= limit) { break; }
    }

    return refs;
  },
);

function detectOnly(kind: ExternalTranscriptAdapter["kind"],): ExternalTranscriptAdapter {
  return stub(kind, () => false, () => [],);
}

export const clineAdapter = detectOnly("cline",);
export const openclawAdapter = detectOnly("openclaw",);
export const claudeCodeAdapter = detectOnly("claude_code",);
export const codexAdapter = detectOnly("codex",);
export const geminiCliAdapter = detectOnly("gemini_cli",);
export const gooseAdapter = detectOnly("goose",);
export const cursorAdapter = detectOnly("cursor",);
export const kiroAdapter = detectOnly("kiro",);
export const hermesAdapter = detectOnly("hermes",);
export const ampAdapter = detectOnly("amp",);
export const genericJsonlAdapter = detectOnly("generic_jsonl",);
export const genericTextAdapter = detectOnly("generic_text",);
