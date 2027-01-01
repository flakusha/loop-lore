// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// Quest row types + form/display helpers for the Quests page (quests.ts).
import { jsonParseOr, } from "../alpine/json";

/** */
export interface QuestRow {
  id: string;
  name: string;
  description: string | null;
  type: string;
  category: string;
  status: string;
  priority: number;
  progress: number;
  target: number;
  world_id: string;
  created_at: string;
  giver_actor_id: string | null;
  assignee_actor_id: string | null;
  deadline: string | null;
  rewards: string;
  narrative_hooks: string;
}

/** */
export interface WorldOption {
  id: string;
  name: string;
}

/** */
export interface QuestObjective {
  progress: number;
  narrative: string;
}

/** */
export interface QuestRewardView {
  xp?: number;
  items?: { itemId: string; quantity: number }[];
}

/**
 * Parse a quest rewards JSON column into safe display/build fields.
 * @param raw stored `rewards` JSON string
 * @returns {QuestRewardView} only valid xp/items entries
 */
export function parseQuestRewards(raw: string | null | undefined,): QuestRewardView {
  const parsed = jsonParseOr<unknown>(raw ?? "{}", {},);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed,)) { return {}; }
  const obj = parsed as Record<string, unknown>;
  const out: QuestRewardView = {};
  if (typeof obj.xp === "number" && Number.isFinite(obj.xp,) && obj.xp > 0) { out.xp = obj.xp; }
  if (Array.isArray(obj.items,)) {
    const items = obj.items.filter(
      (item,): item is { itemId: string; quantity: number } =>
        !!item && typeof item === "object" &&
        typeof (item as { itemId?: unknown }).itemId === "string" &&
        typeof (item as { quantity?: unknown }).quantity === "number",
    ).map((item,) => ({ itemId: item.itemId, quantity: item.quantity, }));

    if (items.length > 0) { out.items = items; }
  }

  return out;
}

/**
 * Human-readable reward chips for a quest card.
 * @param raw stored `rewards` JSON string
 * @returns {string[]}
 */
export function formatQuestRewards(raw: string | null | undefined,): string[] {
  const rewards = parseQuestRewards(raw,);
  const chips: string[] = [];
  if (rewards.xp !== undefined) { chips.push(`+${rewards.xp} XP`,); }
  for (const item of rewards.items ?? []) { chips.push(`${item.itemId} \u00d7${item.quantity}`,); }
  return chips;
}

/**
 * Parse a quest narrative-hooks JSON column into objectives.
 * @param raw stored `narrative_hooks` JSON string
 * @returns {QuestObjective[]}
 */
export function parseQuestObjectives(raw: string | null | undefined,): QuestObjective[] {
  const parsed = jsonParseOr<unknown>(raw ?? "[]", [],);
  if (!Array.isArray(parsed,)) { return []; }
  const hooks: QuestObjective[] = [];
  for (const entry of parsed) {
    if (!entry || typeof entry !== "object") { continue; }
    const progress = (entry as { progress?: unknown }).progress;
    const narrative = (entry as { narrative?: unknown }).narrative;
    if (typeof progress === "number" && Number.isFinite(progress,) && typeof narrative === "string" && narrative) {
      hooks.push({ progress, narrative, },);
    }
  }

  return hooks;
}

/**
 * Pass through the raw rewards JSON so unknown fields (loreUnlocks etc.)
 * survive a UI edit round-trip; only xp/items are exposed as form controls.
 * @param raw stored `rewards` JSON string
 * @returns {Record<string, unknown>} parsed object or {}
 */
export function preserveQuestRewards(raw: string | null | undefined,): Record<string, unknown> {
  const parsed = jsonParseOr<unknown>(raw ?? "{}", {},);
  return parsed && typeof parsed === "object" && !Array.isArray(parsed,)
    ? parsed as Record<string, unknown>
    : {};
}

/**
 * Parse "progress: objective" lines into narrative-hook entries.
 * @param text textarea value (one objective per line)
 * @returns {{ progress: number; narrative: string }[]}
 */
export function parseObjectivesInput(text: string,): QuestObjective[] {
  const hooks: QuestObjective[] = [];
  for (const line of text.split(/\r?\n/,)) {
    const trimmed = line.trim();
    if (!trimmed) { continue; }
    const colon = trimmed.indexOf(":",);
    if (colon <= 0) { continue; }
    const progress = Number(trimmed.slice(0, colon,).trim(),);
    const narrative = trimmed.slice(colon + 1,).trim();
    if (!Number.isFinite(progress,) || progress < 0 || !narrative) { continue; }
    hooks.push({ progress, narrative, },);
  }

  return hooks;
}

/**
 * Format narrative hooks back into textarea lines for editing.
 * @param raw stored `narrative_hooks` JSON string
 * @returns {string}
 */
export function formatObjectivesInput(raw: string | null | undefined,): string {
  return parseQuestObjectives(raw,).map((hook,) => `${hook.progress}: ${hook.narrative}`).join("\n",);
}

/**
 * Parse "itemId: quantity" lines into quest reward items.
 * @param text textarea value (one item per line)
 * @returns {{ itemId: string; quantity: number }[]}
 */
export function parseRewardItemsInput(text: string,): { itemId: string; quantity: number }[] {
  const items: { itemId: string; quantity: number }[] = [];
  for (const line of text.split(/\r?\n/,)) {
    const trimmed = line.trim();
    if (!trimmed) { continue; }
    const colon = trimmed.lastIndexOf(":",);
    if (colon <= 0) { continue; }
    const itemId = trimmed.slice(0, colon,).trim();
    const quantity = Number(trimmed.slice(colon + 1,).trim(),);
    if (!itemId || !Number.isFinite(quantity,) || quantity <= 0) { continue; }
    items.push({ itemId, quantity, },);
  }

  return items;
}

/**
 * Format reward items back into textarea lines for editing.
 * @param raw stored `rewards` JSON string
 * @returns {string}
 */
export function formatRewardItemsInput(raw: string | null | undefined,): string {
  return (parseQuestRewards(raw,).items ?? []).map((item,) => `${item.itemId}: ${item.quantity}`).join("\n",);
}

/**
 * Build a reward object from UI fields, preserving non-UI reward keys.
 * @param xp form xp value
 * @param itemsText form item lines
 * @param base original rewards JSON when editing
 * @returns rewards object, or null when empty
 */
export function buildQuestRewards(
  xp: string | number,
  itemsText: string,
  base?: string | null,
): Record<string, unknown> | null {
  const rewards = { ...preserveQuestRewards(base,), };
  const xpNum = typeof xp === "string" ? (xp.trim() === "" ? 0 : Number(xp,)) : Number(xp,);
  if (Number.isFinite(xpNum,) && xpNum > 0) { rewards.xp = xpNum; }
  else { delete rewards.xp; }

  const items = parseRewardItemsInput(itemsText,);
  if (items.length > 0) { rewards.items = items; }
  else { delete rewards.items; }

  return Object.keys(rewards,).length > 0 ? rewards : null;
}
