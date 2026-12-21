// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared model identity. Four modules grew their own subject-key matching
 * (`quality`, `global-score`, `fit-lookup`, `scenario-ranking`); this is the
 * one normalizer they can migrate to. Ranking subjects arrive in three shapes:
 * `provider|model`, `hf:org/name` and `llmfit:<name>|ctx<n>`.
 */

/** Normalized identity of one model id or ranking subject. */
export interface ModelIdentity {
  /** Explicit provider when the key carried one (`provider|model`). */
  provider?: string;
  /** Normalized model path: lowercased, scheme and `|` qualifier stripped. */
  model: string;
  /** Same path under its legacy scenario-ranking name. */
  full: string;
  /** Final path segment (the bare model name). */
  leaf: string;
}

/** Structured view of a ranking subject key. */
export interface SubjectKeyIdentity {
  provider?: string;
  model: string;
  /** Context window when the subject encoded one (`ctx<n>`). */
  context?: number;
  /** Grouping namespace: explicit provider, `llmfit`, or an `hf:`/path org. */
  family: string;
}

/**
 * Normalize the model portion of a key: lowercase, drop the `|` qualifier and
 * any `scheme:` prefix, then re-join the path segments.
 */
function normalizeModel(value: string,): string {
  let bare = value.trim().toLowerCase();
  const pipe = bare.indexOf("|",);
  if (pipe >= 0) { bare = bare.slice(0, pipe,); }
  const colon = bare.indexOf(":",);
  if (colon >= 0) { bare = bare.slice(colon + 1,); }
  return bare.split("/",).filter((segment,) => segment !== "").join("/",);
}

/** Split `provider|model`, leaving `llmfit:<name>|ctx<n>` whole (its pipe is a context, not a provider). */
function splitProvider(value: string,): { provider?: string; model: string } {
  const pipe = value.indexOf("|",);
  if (pipe <= 0) { return { model: value, }; }
  const head = value.slice(0, pipe,).trim();
  if (head.includes(":",)) { return { model: value, }; }
  return { provider: head.toLowerCase(), model: value.slice(pipe + 1,), };
}

/**
 * Parse a model id or subject into its normalized identity.
 * @param value - model id or ranking subject
 */
export function parseModelIdentity(value: string,): ModelIdentity {
  const { provider, model, } = splitProvider(value,);
  const normalized = normalizeModel(model,);
  const segments = normalized === "" ? [] : normalized.split("/",);
  const leaf = segments[segments.length - 1] ?? "";
  return { provider, model: normalized, full: normalized, leaf, };
}

/**
 * True when two ids/subjects name the same model. Exact full paths match; a
 * bare id matches a namespaced subject by exact leaf. Empty strings never match.
 * @param a - model id or ranking subject
 * @param b - model id or ranking subject
 */
export function sameModel(a: ModelIdentity | string, b: ModelIdentity | string,): boolean {
  const left = typeof a === "string" ? parseModelIdentity(a,) : a;
  const right = typeof b === "string" ? parseModelIdentity(b,) : b;
  if (left.leaf === "" || right.leaf === "") { return false; }
  if (left.full === right.full) { return true; }
  return (!left.full.includes("/",) && left.leaf === right.leaf) ||
    (!right.full.includes("/",) && right.leaf === left.leaf);
}

/**
 * Understand every subject-key shape stored in `model_rankings`:
 * `provider|model`, `hf:org/name`, `llmfit:<name>|ctx<n>`, or a bare id.
 * @param key - ranking subject key
 */
export function parseSubjectKey(key: string,): SubjectKeyIdentity {
  const raw = key.trim();
  if (raw === "") { return { model: "", family: "", }; }

  const llmfit = /^llmfit:(.+?)(?:\|ctx(\d+))?$/iu.exec(raw,);
  if (llmfit !== null) {
    const context = llmfit[2];
    return {
      model: normalizeModel(llmfit[1] ?? "",),
      family: "llmfit",
      ...(context === undefined ? {} : { context: Number(context,), }),
    };
  }

  const identity = parseModelIdentity(raw,);
  const namespace = identity.full.split("/",)[0] ?? "";
  return {
    provider: identity.provider,
    model: identity.model,
    family: identity.provider ?? (identity.full.includes("/",) ? namespace : ""),
  };
}
