// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 253

/**
 * Per-actor provider/model pin presentation helpers for the character
 * edit form. Mirrors the chat-pin helpers (`buildChatPin` /
 * `applyChatPin` in chat-settings/gm-config-presentation.ts) against
 * the `actors.settings` blob the autorouting reader consumes
 * (`readActorPin`: `provider` / `model` keys, `modelId` legacy alias).
 */
import { providerTosInfo, providerTosRestriction, } from "../../integrations/harness/provider-tos";
import { safeJsonParse, } from "../../utils";
import { relevantChatPinUses, } from "../alpine/chat-settings/gm-config-presentation";
import type { ChatPinUseVerdict, } from "../alpine/chat-types/gm-settings";

/** Form field values for the actor-pin inputs ("" = no actor pin). */
export interface ActorPinFields {
  actorPinProvider: string;
  actorPinModel: string;
}

/**
 * Load the actor-pin form fields from a raw `actors.settings` value
 * (JSON string or parsed record). Non-string pin values read as blank.
 * @param settings - actors.settings JSON string, parsed record, or nullish
 * @returns the form fields, blank when no pin is stored
 */
export function actorPinFieldsFromSettings(
  settings: string | Record<string, unknown> | null | undefined,
): ActorPinFields {
  let record: Record<string, unknown> = {};
  if (typeof settings === "string") {
    const parsed = safeJsonParse<Record<string, unknown>>(settings,);
    if (parsed.ok && parsed.value && typeof parsed.value === "object" && !Array.isArray(parsed.value,)) {
      record = parsed.value;
    }
  } else if (settings && typeof settings === "object") {
    record = settings;
  }

  const provider = record.provider;
  const model = record.model ?? record.modelId;
  return {
    actorPinProvider: typeof provider === "string" ? provider : "",
    actorPinModel: typeof model === "string" ? model : "",
  };
}

/**
 * Actor-pin payload for the PUT /api/actors/:id update. Nulls clear the
 * pin back to the chat pin / Auto routing (the backend deletes the
 * actors.settings keys).
 * @param fields - pin fields off the edit form
 * @returns {provider: string | null, model: string | null}
 */
export function buildActorPin(
  fields: ActorPinFields,
): { provider: string | null; model: string | null } {
  return {
    provider: fields.actorPinProvider.trim() || null,
    model: fields.actorPinModel.trim() || null,
  };
}

/**
 * Write the actor pin into an actors.settings record in place: trimmed
 * provider/model when set, keys pruned when cleared. The legacy
 * `modelId` alias is pruned too, so the record alone yields the final
 * state regardless of backend merge order.
 * @param settings - settings record being built (mutated)
 * @param fields - pin fields off the edit form
 */
export function applyActorPin(
  settings: Record<string, unknown>,
  fields: ActorPinFields,
): void {
  const pinProvider = fields.actorPinProvider.trim();
  const pinModel = fields.actorPinModel.trim();
  if (pinProvider) { settings.provider = pinProvider; }
  else { delete settings.provider; }

  if (pinModel) { settings.model = pinModel; }
  else { delete settings.model; }

  delete settings.modelId;
}

/**
 * Whether a picked actor-pin provider is coding-plan-restricted. Server
 * truth wins when present; without a verdict (fetch pending/failed) the
 * client flavor matrix is the fallback, mirroring the chat picker — the
 * backend generation gate stays the hard enforcement.
 * @param provider - the picked pin provider name
 * @param serverRestriction - server verdict for this exact name, when fetched
 * @returns true when the pick-time ToS warning + click-through apply
 */
export function isActorPinRestricted(
  provider: string,
  serverRestriction?: string | null,
  serverUses?: readonly ChatPinUseVerdict[] | null,
): boolean {
  const rows = relevantChatPinUses(serverUses,);
  if (rows.length > 0) {
    return rows.some((row,) => row.verdict === "denied" || (row.verdict === "unknown" && !row.acknowledged));
  }

  const name = provider.trim();
  if (!name) { return false; }
  if (serverRestriction !== undefined && serverRestriction !== null) {
    return serverRestriction === "coding-plan-restricted";
  }

  try {
    providerTosInfo(name,);
  } catch {
    return false;
  }

  return providerTosRestriction(name,) === "coding-plan-restricted";
}

/**
 * Whether the ⓘ ToS notice bubble shows for an actor pin pick: same
 * restriction verdict as the warning, independent of the ack state.
 * @param provider - the picked pin provider name
 * @param serverRestriction - server verdict for this exact name, when fetched
 * @returns true when the notice bubble is visible
 */
export function isActorPinTosNoticeVisible(
  provider: string,
  serverRestriction?: string | null,
  serverUses?: readonly ChatPinUseVerdict[] | null,
): boolean {
  const rows = relevantChatPinUses(serverUses,);
  if (rows.length > 0) { return rows.some((row,) => row.verdict !== "allowed"); }
  return isActorPinRestricted(provider, serverRestriction,);
}

/**
 * Whether saving a restricted actor pin is blocked pending the ack.
 * @param provider - the picked pin provider name
 * @param acknowledged - the in-session click-through state (never persisted)
 * @param serverRestriction - server verdict for this exact name, when fetched
 * @returns true when the save must stop until the user acknowledges
 */
export function actorPinTosBlocked(
  provider: string,
  acknowledged: boolean,
  serverRestriction?: string | null,
  serverUses?: readonly ChatPinUseVerdict[] | null,
): boolean {
  const rows = relevantChatPinUses(serverUses,);
  if (rows.length > 0) {
    return rows.some((row,) => row.verdict === "denied") ||
      rows.some((row,) => row.verdict === "unknown" && !row.acknowledged && !acknowledged);
  }

  return isActorPinRestricted(provider, serverRestriction,) && !acknowledged;
}

/** Server verdict payload the guard consumes (legacy string still accepted). */
export interface ActorPinServerVerdict {
  restriction: string | null;
  uses?: ChatPinUseVerdict[];
}

/** Injected restriction lookup: resolves the server verdict for a name. */
export type ActorPinRestrictionFetcher = (name: string,) => Promise<string | null | ActorPinServerVerdict>;

/** Pick-time ToS warning state for one actor-pin form session. */
export interface ActorPinTosGuard {
  /** Refetch-on-input entry point (debounced, cached, stale-guarded). */
  onProviderInput(provider: string,): void;
  /** Adopt a provider value typed outside the input handler (save path). */
  syncProvider(provider: string,): void;
  /**
   * Await the pending verdict for the CURRENT provider before a save
   * decision: fires the debounced fetch immediately, joins an in-flight
   * fetch, or fetches fresh when nothing was ever requested. Bounded by
   * the settle timeout (default 1500ms): on timeout/failure the guard
   * keeps its prior (no-warning) state instead of blocking the save.
   */
  whenSettled(provider?: string,): Promise<void>;
  /** Record the click-through checkbox state. */
  setAcknowledged(acknowledged: boolean,): void;
  /** True when the current provider resolved coding-plan-restricted. */
  needsWarning(): boolean;
  /** True when saving must stop until the restriction is acknowledged. */
  isBlocked(): boolean;
  /** Current click-through state. */
  acknowledged(): boolean;
  /** Current trimmed provider name. */
  provider(): string;
  /** Form-open reset: ack cleared, verdict re-derived from the cache/fetch. */
  reset(provider: string,): void;
}

/**
 * Create the pick-time restriction guard mirroring the chat picker
 * (`onChatPinProviderInput`): 300ms debounce, in-session per-name cache,
 * stale responses dropped. The ack is in-memory only and resets when the
 * provider changes to a different name.
 * @param fetchRestriction - resolves the server verdict (throws on failure)
 * @param options - debounceMs (default 300) and onChange notification
 * @returns the guard for one form session
 */
export function createActorPinTosGuard(
  fetchRestriction: ActorPinRestrictionFetcher,
  options: { debounceMs?: number; settleTimeoutMs?: number; onChange?: () => void } = {},
): ActorPinTosGuard {
  const debounceMs = options.debounceMs ?? 300;
  // Honest bound for whenSettled: one restriction HTTP call against the
  // local server; 1500ms comfortably covers debounce flush + RTT, and on
  // expiry/failure the guard falls back to its prior no-warning state
  // (the backend generation gate remains the hard enforcement).
  const settleTimeoutMs = options.settleTimeoutMs ?? 1500;
  const cache = new Map<string, ActorPinServerVerdict>();
  let current = "";
  let restriction: string | null | undefined;
  let uses: ChatPinUseVerdict[] | undefined;
  let acked = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timerName = "";
  const inflight = new Map<string, Promise<void>>();

  const notify = (): void => {
    options.onChange?.();
  };

  function adopt(name: string,): void {
    if (name !== current) {
      current = name;
      acked = false;
      restriction = undefined;
      uses = undefined;
    }
  }

  /** Accept both the legacy string verdict and the per-use payload. */
  function normalize(value: string | null | ActorPinServerVerdict,): ActorPinServerVerdict {
    return typeof value === "string" || value === null ? { restriction: value, } : value;
  }

  function clearTimer(): void {
    clearTimeout(timer,);
    timer = undefined;
    timerName = "";
  }

  /** Start (or join) the fetch for one name; never rejects. */
  function startFetch(name: string,): Promise<void> {
    const existing = inflight.get(name,);
    if (existing) { return existing; }
    const task = (async (): Promise<void> => {
      try {
        const verdict = normalize(await fetchRestriction(name,),);
        cache.set(name, verdict,);
        if (current === name) {
          restriction = verdict.restriction;
          uses = verdict.uses;
          notify();
        }
      } catch {
        /* fetch failure: no warning (backend gate unchanged) */
      }
    })();

    inflight.set(name, task,);
    void task.then(() => {
      if (inflight.get(name,) === task) { inflight.delete(name,); }
    },);

    return task;
  }

  async function whenSettled(provider?: string,): Promise<void> {
    const name = (provider ?? current).trim();
    if (name !== current) {
      adopt(name,);
      const cached = cache.get(name,);
      if (cached !== undefined) {
        restriction = cached.restriction;
        uses = cached.uses;
      }
    }

    if (name === "") { return; }
    const cached = cache.get(name,);
    if (cached !== undefined) {
      if (current === name) {
        restriction = cached.restriction;
        uses = cached.uses;
      }

      return;
    }

    if (timerName === name) { clearTimer(); }
    const task = startFetch(name,);
    let bound: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        task,
        new Promise<void>((resolve,) => {
          bound = setTimeout(resolve, settleTimeoutMs,);
        },),
      ],);
    } finally {
      clearTimeout(bound,);
    }
  }

  function onProviderInput(provider: string,): void {
    const name = provider.trim();
    adopt(name,);
    const cached = cache.get(name,);
    if (cached !== undefined) {
      clearTimer();
      restriction = cached.restriction;
      uses = cached.uses;
      notify();
      return;
    }

    restriction = undefined;
    uses = undefined;
    clearTimer();
    notify();
    if (name === "") { return; }
    timerName = name;
    timer = setTimeout(() => {
      clearTimer();
      void startFetch(name,);
    }, debounceMs,);
  }

  return {
    onProviderInput,
    syncProvider(provider,) {
      const name = provider.trim();
      const changed = name !== current;
      adopt(name,);
      const cached = cache.get(name,);
      if (changed && cached !== undefined) {
        restriction = cached.restriction;
        uses = cached.uses;
      }
    },
    whenSettled,
    setAcknowledged(acknowledged,) {
      acked = acknowledged;
      notify();
    },
    needsWarning() {
      return isActorPinTosNoticeVisible(current, restriction, uses,);
    },
    isBlocked() {
      return actorPinTosBlocked(current, acked, restriction, uses,);
    },
    acknowledged() {
      return acked;
    },
    provider() {
      return current;
    },
    reset(provider,) {
      acked = false;
      restriction = undefined;
      uses = undefined;
      current = "";
      onProviderInput(provider,);
    },
  };
}
