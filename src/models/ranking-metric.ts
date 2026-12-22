// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Capability taxonomy for ranking metrics. `model_rankings.metric` is a
 * free-form string; this module maps the legacy names onto one capability each
 * so read models can group opinions about the same model without a schema
 * change. Pure data + parsers: no DB, no clock.
 */

/** Closed set of capabilities a ranking metric can measure. */
export type Capability =
  | "general"
  | "assistant"
  | "chat"
  | "coding"
  | "roleplay"
  | "long-context"
  | "tool-use"
  | "vision"
  | "nsfw"
  | "safety-refusal"
  | "hardware-fit";

/** One canonical `<capability>/<metric>` entry. */
export interface MetricDefinition {
  capability: Capability;
  metric: string;
  canonical: string;
  unit?: string;
  higherIsBetter: boolean;
  /** How a raw value becomes comparable: percent scales to 0..1, Elo to a rank-preserving percentile. */
  normalization: "percent" | "elo-percentile" | "none";
  description: string;
}

/** A parsed metric string. Unknown input stays under `general`, never dropped. */
export interface ParsedMetric {
  capability: Capability;
  metric: string;
  canonical: string;
}

const CAPABILITY_NAMES: readonly Capability[] = [
  "general",
  "assistant",
  "chat",
  "coding",
  "roleplay",
  "long-context",
  "tool-use",
  "vision",
  "nsfw",
  "safety-refusal",
  "hardware-fit",
];

const CAPABILITIES = new Set<string>(CAPABILITY_NAMES,);

/** Legacy `model_rankings` metric names → canonical capability/metric. */
const LEGACY_ALIASES: Readonly<Record<string, string>> = {
  quality_score: "general/quality_score",
  arena_score: "chat/arena_score",
  pass_at_1: "coding/pass_at_1",
  accuracy: "general/accuracy",
  reaction_rate: "chat/reaction_rate",
  completion_rate: "assistant/completion_rate",
  tool_success_rate: "tool-use/tool_success_rate",
  fit_score: "hardware-fit/fit_score",
  tps: "hardware-fit/tps",
};

/** Registry of canonical metric names, keyed by `<capability>/<metric>`. */
export const METRICS: Readonly<Record<string, MetricDefinition>> = {
  "general/quality_score": {
    capability: "general",
    metric: "quality_score",
    canonical: "general/quality_score",
    higherIsBetter: true,
    normalization: "percent",
    description: "Aggregate answer quality from a benchmark board.",
  },
  "general/accuracy": {
    capability: "general",
    metric: "accuracy",
    canonical: "general/accuracy",
    higherIsBetter: true,
    normalization: "percent",
    description: "Correct-answer rate on a general benchmark.",
  },
  "assistant/completion_rate": {
    capability: "assistant",
    metric: "completion_rate",
    canonical: "assistant/completion_rate",
    higherIsBetter: true,
    normalization: "percent",
    description: "Share of assistant turns that completed without error or cancel.",
  },
  "chat/arena_score": {
    capability: "chat",
    metric: "arena_score",
    canonical: "chat/arena_score",
    unit: "bradley-terry",
    higherIsBetter: true,
    normalization: "elo-percentile",
    description: "Pairwise human-preference strength for chat.",
  },
  "chat/reaction_rate": {
    capability: "chat",
    metric: "reaction_rate",
    canonical: "chat/reaction_rate",
    higherIsBetter: true,
    normalization: "percent",
    description: "Share of turns the user reacted positively to.",
  },
  "coding/pass_at_1": {
    capability: "coding",
    metric: "pass_at_1",
    canonical: "coding/pass_at_1",
    unit: "percent",
    higherIsBetter: true,
    normalization: "percent",
    description: "Chance a single generated solution passes the tests.",
  },
  "tool-use/tool_success_rate": {
    capability: "tool-use",
    metric: "tool_success_rate",
    canonical: "tool-use/tool_success_rate",
    higherIsBetter: true,
    normalization: "percent",
    description: "Share of tool calls that completed successfully.",
  },
  "hardware-fit/fit_score": {
    capability: "hardware-fit",
    metric: "fit_score",
    canonical: "hardware-fit/fit_score",
    higherIsBetter: true,
    normalization: "none",
    description: "How well the model fits this instance's hardware.",
  },
  "hardware-fit/tps": {
    capability: "hardware-fit",
    metric: "tps",
    canonical: "hardware-fit/tps",
    unit: "tokens/s",
    higherIsBetter: true,
    normalization: "none",
    description: "Measured generation throughput on this instance.",
  },
};

/**
 * True when a string names a known capability.
 * @param value - candidate prefix
 */
export function isCapability(value: string,): value is Capability {
  return CAPABILITIES.has(value,);
}

/**
 * Join a capability and metric into the canonical name.
 * @param capability - capability the metric measures
 * @param metric - metric name
 */
export function composeMetric(capability: Capability, metric: string,): string {
  return `${capability}/${metric}`;
}

/**
 * Parse a stored metric string into its capability. Canonical names win over
 * legacy aliases; anything unknown stays under `general` with its value intact.
 * @param value - `model_rankings.metric` value
 */
export function parseMetric(value: string,): ParsedMetric {
  const raw = value.trim();
  const slash = raw.indexOf("/",);
  if (slash > 0) {
    const prefix = raw.slice(0, slash,);
    if (isCapability(prefix,)) {
      const metric = raw.slice(slash + 1,);
      return { capability: prefix, metric, canonical: composeMetric(prefix, metric,), };
    }
  }

  const alias = LEGACY_ALIASES[raw];
  if (alias !== undefined) {
    const [capability, metric,] = alias.split("/",) as [Capability, string,];
    return { capability, metric, canonical: alias, };
  }

  return { capability: "general", metric: raw, canonical: composeMetric("general", raw,), };
}

/**
 * Every stored name that means the same metric: the given value, its canonical
 * name, and any legacy aliases. Rows written before the taxonomy use the alias.
 * @param value - metric name, canonical or legacy
 */
export function storedMetricNames(value: string,): string[] {
  const raw = value.trim();
  if (raw === "") { return []; }
  const { canonical, } = parseMetric(raw,);
  const aliases = Object.entries(LEGACY_ALIASES,)
    .filter(([, target,],) => target === canonical)
    .map(([legacy,],) => legacy);

  return [...new Set([raw, canonical, ...aliases,],),];
}
