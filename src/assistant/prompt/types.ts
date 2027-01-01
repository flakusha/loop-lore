// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 265
// Section contracts stay in this one types module; the items section
// context fields raised the measured count to 255 code lines.
/**
 * Prompt assembly section contracts.
 *
 * A prompt is built by running an ordered list of {@link SectionBuilder}s.
 * Each builder decides whether it is {@link SectionBuilder.enabled | enabled}
 * for the current context and returns its messages. Adding a prompt section
 * is one file + one line in the registry — no edits to the orchestrator.
 */
import type { Kysely, } from "kysely";
import type { OutputStyleConfig, } from "../../chat/output-style";
import type { ResponseLengthConfig, } from "../../chat/response-length";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import type { GenerationMessage, } from "../../generation/gen-types-options";
import type { EmbedFn, } from "../../rag/ingest/types";

/** */
import type { AssembleRole, AssemblyInjectables, InjectableReport, } from "./carriage-isolation";

export type { AssembleRole, } from "./carriage-isolation";

/** */
export interface PromptParams {
  /** Actor generating the response (character/narrator) */
  actorId: string;
  /** Chat to pull message history from */
  chatId: string;
  /** Model ID for token budget lookup */
  modelId: string;
  /** Provider ID for model capability registry lookup */
  providerId?: string;
  /** Override token budget (default: model's contextLimit or 32000) */
  tokenBudget?: number;
  /** Override system prompt (uses actor.system_prompt if absent) */
  systemPromptOverride?: string;
  /** Config-driven default system prompt (used when override and actor prompt are both absent) */
  systemPromptFallback?: string;
  /** Include story context (auto-detected from chat.mode) */
  includeStoryContext?: boolean;
  /** Include lore entries (default: true) */
  includeLore?: boolean;
  /** Include example messages (default: false) */
  includeExamples?: boolean;
  /**
   * Opt-in reasoning return (wave2 #4): include truncated `thinking` for the
   * last few assistant history rows. Default OFF — raw thinking is typically
   * 2–5× answer length, so enabling it can multiply history cost with no
   * proven continuity benefit. No caller sets this yet (section-level seam
   * only); wiring a persisted chat preference is the follow-up.
   */
  includeThinking?: boolean;
  /** Current user's actor ID (for persona/impersonation) */
  userId?: string;
  /** Other participant actor IDs in a group chat (excludes self) */
  groupParticipantIds?: string[];
  /** Explicit selective keys for lore/memory relevance filtering (overrides auto-derived from last user message) */
  selectiveKeys?: string[];
  /** Current emotion context for avatar selection and prompt context */
  emotion?: string;
  /** Emotion avatar asset ID to use for this generation (if pre-selected) */
  emotionAvatar?: string;
  /**
   * Current wardrobe outfit name for narration context (resolved by the
   * assembler from chat override > location rule > equipped loadout >
   * default outfit).
   */
  outfit?: string;
  /** Where `outfit` came from (`chat_override` | `location_rule` | `equipped_loadout` | `default`). */
  outfitSource?: string;
  /** Application config — enables config-driven prompt sections (e.g. NSFW policy). */
  config?: Config;
  /**
   * Generation task type for task-clarification injection (e.g. "chat-reply", "vn-choice").
   * Pass `null` to explicitly disable the task-clarification section for this prompt;
   * `undefined` (omitted) defaults to "chat-reply".
   */
  task?: string | null;
  /** Optional action context for task-clarification injection. */
  action?: string;
  /** Optional assistant persona name for task-clarification injection. */
  assistantName?: string;
  /** Optional game-master name for task-clarification injection. */
  gmName?: string;
  /**
   * Pre-composed assistant-personality prompt block (preset voice or
   * character-as-assistant persona). Resolved by the assembler from the chat's
   * `gm_config.assistantPersonality` binding; `undefined` keeps the section off.
   */
  assistantPersonality?: string;
  /**
   * Explicit assembly-role override (epic-hidden-carriage-context): "debug"
   * admits debug-visibility entries and "assistant"/"gm" admit gm-class
   * entries (marked read-only). Omitted, the role derives from the chat's
   * `gm_config.assistantRole` ("gm" → "gm", else "player").
   */
  assembleRole?: AssembleRole;
  /**
   * Injectable RNG for probabilistic prompt gates (lore activation_chance /
   * rarity). Threaded into `AssembleContext.randomFn`; omitted in production,
   * where gates fall back to `Math.random`. Tests / goldens set it for
   * deterministic assembly.
   */
  randomFn?: () => number;
  /**
   * Read-only assembly (budget advisor / debug stats): sections must not
   * write access stats, cooldowns, audit rows or lore activation stamps.
   * Default false - generation paths keep their side effects.
   */
  readOnly?: boolean;
  /**
   * Parent message of the turn being generated (the user message that
   * triggered the reply). Null/absent for an initial greeting or a template
   * preview. Threaded to plugin prompt interceptors.
   */
  parentMessageId?: string | null;
  /**
   * Spoiler-free branch reads (XG-36): when explicitly true, prompt sections
   * scope message history, memories and game state to the chat active-branch
   * chain. Default false - existing assembly is byte-identical.
   */
  spoilerFree?: boolean;
}

/** Why one scanned lore entry did or did not fire in one assembly. */
export type LoreScanReason =
  | "admitted"
  | "matched"
  | "no-keys"
  | "audience"
  | "confidence-floor"
  | "cooldown"
  | "reveal-malformed"
  | "reveal-unmet"
  | "no-match"
  | "activation-chance"
  | "rarity"
  | "group-excluded"
  | "budget-dropped";

/** One lorebook scan-trace entry: the final gate outcome for one lore row. */
export interface LoreScanTraceEntry {
  /** Lore row id (`actor_lore_entries` / `world_lore_entries`). */
  entryId: string;
  /** Why the entry fired, or the gate that stopped it. */
  reason: LoreScanReason;
  /** Keys matched by selective activation (0 for constant/non-selective). */
  matched: number;
}

/** */
export interface PromptSectionReport {
  name: string;
  chars: number;
  tokens: number;
  dropped: boolean;
}

const VOLATILE_SECTIONS = new Set([
  "internalTraits",
  "actorGrowth",
  "emotionAvatar",
  "outfitContext",
  "lore",
  "memories",
  "npcMemories",
  "ragContext",
  "events",
  "storyContext",
  "travelPrompts",
  "gmNotes",
  "carriage",
  "gameState",
  "turnSkipAbsence",
  "dynamicContext",
  "recentEvents",
  "interactionContext",
  "postHistory",
],);

/** Classify assembled sections by how often their bytes change. */
export function cacheBandForSection(name: string,): GenerationMessage["cacheBand"] {
  if (name === "chatHistory") { return "conversation"; }
  return VOLATILE_SECTIONS.has(name,) ? "volatile" : "stable";
}

/**
 * Compression metadata for one assembly (TASK-ctx-metrics): what the budget
 * enforcement and history compaction removed, surfaced to telemetry and the
 * generate response.
 */
export interface CompressionMetadata {
  /** Tokens removed by whole-section drops before compaction. */
  droppedTokens: number;
  /** Section names dropped for budget (lossy tiers first). */
  droppedSections: string[];
  /** Whether ContextCompactor replaced older history with a summary. */
  compacted: boolean;
  /** Tokens carried by the messages the compactor summarized away. */
  compactedTokens: number;
  /** Compaction summary text when `compacted` is true. */
  summary?: string;
  /**
   * Tokens still above `tokenBudget` after drops and trimming (rank-0 sections
   * that cannot be dropped); present only when positive.
   */
  overBudgetTokens?: number;
}

/** */
export interface AssembledPrompt {
  /** Messages array for LLM request */
  messages: GenerationMessage[];
  /** Separate system prompt (Anthropic-style providers) */
  systemPrompt?: string;
  /** Total token count estimate */
  tokenCount: number;
  /** Token budget that was enforced */
  tokenBudget: number;
  /** Per-section breakdown for debug UI */
  sections: PromptSectionReport[];
  /** Resolved response-length config (wires buildLengthConfig into assembly). */
  responseLength?: ResponseLengthConfig | null;
  /** What budget enforcement and compaction removed (TASK-ctx-metrics). */
  compression?: CompressionMetadata;
  /**
   * Injection gate provenance (epic-hidden-carriage-context): the assembly
   * role plus dropped duplicates and suppressed entries for the debug `?`
   * view. Absent when the gate was inactive — the pre-feature baseline.
   */
  injectables?: InjectableReport;
  /**
   * Lore scan trace (Pyre §2.2): one final gate outcome per lore row the
   * lore section scanned, in load order. Absent when no lore section ran
   * or no lore rows were scanned.
   */
  loreTrace?: LoreScanTraceEntry[];
}

/** Minimal actor projection the section builders need. */
export interface AssembleActor {
  id: string;
  type?: string | null;
  display_name: string | null;
  system_prompt: string | null;
  /** Import provenance; `assistant-wizard` text is model-authored, not trusted. */
  import_spec?: string | null;
  description: string | null;
  personality: string | null;
  appearance?: string | null;
  default_outfit?: string | null;
  scenario: string | null;
  post_history_instructions: string | null;
  mes_example: string | null;
  agent_role: string | null;
  /** Raw settings JSON; may carry `prompt_template_id` (FEAT-065-LLM). */
  settings?: string | null;
}

/** Minimal chat projection the section builders need. */
export interface AssembleChat {
  id: string;
  mode: string;
  world_id: string | null;
  current_location_id: string | null;
  /**
   * Chat's active timeline branch (chats.timeline_id, migration 048: the
   * 'prime' slug or a world_timelines row id). Rides the AssembleChat
   * projection so timeline-aware sections can scope to the branch; optional
   * so direct section.build callers in tests stay world-scoped.
   */
  timeline_id?: string | null;
  output_style_preset?: string | null;
  gm_config?: string | null;
  response_length_preset?: string | null;
  response_length_custom?: number | null;
  /**
   * Chat-level system prompt override (untrusted; set by the chat
   * creator). Tracked separately so `system.ts` can wrap it with a
   * `<untrusted_user_content>` marker — see TASK-character-world-prompt-
   * overrides-injected-verbatim-as-system.
   */
  prompt_override?: string | null;
  /** Per-chat Author's Note override (chats.author_note); beats the actor's post-history instructions. */
  author_note?: string | null;
  /**
   * World-setup system prompt override applied to this actor in this
   * world (untrusted; set by the world creator). Tracked separately so
   * `system.ts` can wrap it.
   */
  world_system_prompt_override?: string | null;
  /**
   * World-level global directive (`worlds.system_prompt`, migration 060),
   * resolved by the assembler; sits below `prompt_override` and above the
   * per-(character,world) setup override in system precedence.
   */
  world_system_prompt?: string | null;
  /** Per-story custom instructions (story tier of the two-tier steering). */
  custom_instructions?: string | null;
  /** Chat-level LLM prompt template override (FEAT-065-LLM). */
  prompt_template_id?: string | null;
  /** Chat purpose (chats.purpose) — a "coordination" chat never feeds the LLM. */
  purpose?: string | null;
  /**
   * Per-chat context budget override (chats.context_max_tokens). Sits between
   * an explicit per-request budget and the model registry window.
   */
  context_max_tokens?: number | null;
}

/** Shared inputs handed to every section builder. */
export interface AssembleContext {
  db: Kysely<DB>;
  actor: AssembleActor;
  chat: AssembleChat;
  params: PromptParams;
  isStory: boolean;
  tokenBudget: number;
  /**
   * Pre-resolved items-section token budget (clamped by `clampPromptBudget`).
   * When set, the items section uses it instead of resolving
   * `prompt.itemsTokenBudget` via `resolveSectionBudget`; direct callers/tests.
   */
  itemsTokenBudget?: number;
  /** Application config (optional) — available to config-driven sections. */
  config?: Config;
  /**
   * Generation task type for task-clarification injection.
   * `null` = explicitly disabled (section returns empty); `undefined` = default "chat-reply".
   */
  task?: string | null;
  /** Optional action context for task-clarification injection. */
  action?: string;
  /** Optional assistant persona name for task-clarification injection. */
  assistantName?: string;
  /** Optional game-master name for task-clarification injection. */
  gmName?: string;
  /** Resolved output style (null when none configured). */
  outputStyle?: OutputStyleConfig | null;
  /** Resolved response-length config (wires buildLengthConfig into assembly). */
  responseLength?: ResponseLengthConfig | null;
  /** Account tier of the two-tier custom instructions (null when unset). */
  userCustomInstructions?: string | null;
  /**
   * Injectable RNG for probabilistic gates: the memory-injection filter
   * (threaded into `InjectionContext.randomFn`) and lore activation_chance /
   * rarity rolls. Omitted in production, where gates fall back to
   * `Math.random`. Tests set it so end-to-end runs are deterministic instead
   * of flaky coin flips (see `memories-keyphrase.test.ts`).
   */
  randomFn?: () => number;
  /**
   * Injectable embedder for the RAG context section. Omitted in production
   * (the shared provider runs); tests pass a deterministic vector source so
   * retrieval is not network- or model-dependent.
   */
  ragEmbed?: EmbedFn;
  /** Current turn number for injection cooldowns. Derived from the chat when omitted. */
  turnNumber?: number;
  /** memoryId → last injected turn. Derived from the audit log when omitted. */
  injectionHistory?: ReadonlyMap<string, number>;
  /**
   * Single-assembly injection gate (epic-hidden-carriage-context). Present
   * only when the chat opted into the hidden carriage or an explicit
   * `params.assembleRole` was given: sections submit candidate entries and
   * render only the survivors — `{ system, visibility }` filtering +
   * content-hash dedup enforced server-side in one place. Absent → sections
   * render unfiltered (byte-identical pre-feature baseline).
   */
  injectables?: AssemblyInjectables;
  /** Parent message of the generating turn; null when unknown. */
  parentMessageId?: string | null;
  /**
   * Lore scan-trace sink: the assembler creates one array per assembly and
   * the lore section pushes one entry per scanned row (final gate outcome).
   * Direct section callers may pass their own array to capture the trace.
   */
  loreTrace?: LoreScanTraceEntry[];
}

/** Builds one prompt section's messages. */
export interface SectionBuilder {
  /** Must match a {@link PRIORITY} key for token-budget trimming. */
  name: string;
  enabled: (ctx: AssembleContext,) => boolean;
  build: (ctx: AssembleContext,) => GenerationMessage[] | Promise<GenerationMessage[]>;
}

// ── Priority rank for section dropping ─────────────────────
// Lower rank = kept longer when trimming
export const PRIORITY = {
  system: 0,
  /** Validation-subject instruction — empty unless a harness is configured. */
  validationHarness: 0,
  taskClarification: 0,
  actorHeader: 0,
  authorNote: 0,
  groupParticipants: 0,
  groupTalkativity: 0,
  userPersona: 0,
  emotionAvatar: 0,
  outfitContext: 0,
  gameState: 1,
  /** Items context — budgeted, droppable context. */
  items: 1,
  internalTraits: 1,
  /** Behavior-critical for both static and dynamic characters. */
  actorGrowth: 1,
  pluginAgentRole: 0,
  /** Opt-in rtk/lean-ctx catalog — behavior-critical when enabled. */
  externalTools: 0,
  /** Assistant personality voice block — behavior-critical when set. */
  assistantPersonality: 0,
  chatHistory: 0,
  storyContext: 1,
  contextFiles: 2,
  events: 2,
  travelPrompts: 0,
  gmNotes: 0,
  /** Hidden carriage TOML block — off (empty) unless the chat opted in. */
  carriage: 0,
  /** Turn-skip absence contract (TASK-turn-skip-gm-absence-contract) —
   *  behavior-critical when any skip is in play; trims only on extreme
   *  budget pressure. */
  turnSkipAbsence: 0,
  lore: 2,
  memories: 3,
// hint: Logic changed on both sides. Requires understanding intent of each change.
  npcMemories: 3,
  ragContext: 3,
  /** Plugin prompt-interceptor contributions - droppable context. */
  pluginPrompt: 3,
  dynamicContext: 0,
  recentEvents: 0,
  interactionContext: 0,
  postHistory: 4,
  examples: 5,
  nsfwPolicy: 0,
  /** NSFW context block — disabled (never built) for non-NSFW chats. */
  nsfwContext: 0,
  "output-style": 2,
  customInstructions: 0,
  outputLanguage: 0,
  "author-note": 0,
} as const;

/** Losslessness tier of a prompt section (epic-chat-context-optimization). */
export type Losslessness = "lossless" | "lossy";

/**
 * Per-section losslessness contract.
 *
 * - `lossless` — never summarized; dropped only as a last resort (after
 *   every lossy tier has exhausted its slack).
 * - `lossy` — selection is lossy by design (importance caps, budgets);
 *   these sections drop FIRST under budget pressure.
 *
 * Rank-0 sections remain immune from dropping entirely (the `> 0` gate in
 * `dropOverBudgetSections`), so the tier only re-orders rank > 0 sections
 * relative to each other.
 */
export const SECTION_LOSSLESSNESS = {
  system: "lossless",
  validationHarness: "lossless",
  taskClarification: "lossless",
  actorHeader: "lossless",
  authorNote: "lossless",
  groupParticipants: "lossless",
  groupTalkativity: "lossless",
  userPersona: "lossless",
  emotionAvatar: "lossless",
  outfitContext: "lossless",
  gameState: "lossless",
  /** Items section is budgeted (MAX_ITEM_TOKENS) — lossy by design. */
  items: "lossy",
  internalTraits: "lossless",
  actorGrowth: "lossless",
  pluginAgentRole: "lossless",
  assistantPersonality: "lossless",
  chatHistory: "lossless",
  storyContext: "lossless",
  contextFiles: "lossy",
  events: "lossy",
  travelPrompts: "lossless",
  gmNotes: "lossless",
  carriage: "lossless",
  turnSkipAbsence: "lossless",
  lore: "lossy",
  memories: "lossy",
  npcMemories: "lossy",
  ragContext: "lossy",
  pluginPrompt: "lossy",
  dynamicContext: "lossless",
  recentEvents: "lossy",
  interactionContext: "lossless",
  postHistory: "lossless",
  examples: "lossless",
  nsfwPolicy: "lossless",
  nsfwContext: "lossless",
  "output-style": "lossless",
  customInstructions: "lossless",
  externalTools: "lossless",
  outputLanguage: "lossless",
  "author-note": "lossless",
} as const satisfies Record<keyof typeof PRIORITY, Losslessness>;
