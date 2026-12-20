// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Per-actor provider/model pin presentation helpers for the character
 * edit form. Mirrors the chat-pin helpers (`buildChatPin` /
 * `applyChatPin` in chat-settings/gm-config-presentation.ts) against
 * the `actors.settings` blob the autorouting reader consumes
 * (`readActorPin`: `provider` / `model` keys, `modelId` legacy alias).
 */
import { safeJsonParse, } from "../../utils";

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
 * Whether a picked actor-pin provider is coding-plan-restricted per the
 * server restriction verdict. Server-driven only: no verdict yet (fetch
 * pending/failed) reads as unrestricted — the backend generation gate
 * stays the hard enforcement, this is a pick-time warning.
 * @param provider - the picked pin provider name
 * @param serverRestriction - server verdict for this exact name, when fetched
 * @returns true when the pick-time ToS warning + click-through apply
 */
export function isActorPinRestricted(
  provider: string,
  serverRestriction?: string | null,
): boolean {
  if (!provider.trim()) { return false; }
  return serverRestriction === "coding-plan-restricted";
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
): boolean {
  return isActorPinRestricted(provider, serverRestriction,) && !acknowledged;
}

/** Injected restriction lookup: resolves the server verdict for a name. */
export type ActorPinRestrictionFetcher = (name: string,) => Promise<string | null>;

/** Pick-time ToS warning state for one actor-pin form session. */
export interface ActorPinTosGuard {
  /** Refetch-on-input entry point (debounced, cached, stale-guarded). */
  onProviderInput(provider: string,): void;
  /** Adopt a provider value typed outside the input handler (save path). */
  syncProvider(provider: string,): void;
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
  options: { debounceMs?: number; onChange?: () => void } = {},
): ActorPinTosGuard {
  const debounceMs = options.debounceMs ?? 300;
  const cache = new Map<string, string | null>();
  let current = "";
  let restriction: string | null | undefined;
  let acked = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const notify = (): void => {
    options.onChange?.();
  };

  function adopt(name: string,): void {
    if (name !== current) {
      current = name;
      acked = false;
      restriction = undefined;
    }
  }

  function onProviderInput(provider: string,): void {
    const name = provider.trim();
    adopt(name,);
    if (cache.has(name,)) {
      restriction = cache.get(name,) ?? null;
      notify();
      return;
    }

    restriction = undefined;
    clearTimeout(timer,);
    notify();
    if (name === "") { return; }
    timer = setTimeout(async () => {
      try {
        const verdict = await fetchRestriction(name,);
        cache.set(name, verdict,);
        if (current === name) {
          restriction = verdict;
          notify();
        }
      } catch {
        /* fetch failure: no warning (backend gate unchanged) */
      }
    }, debounceMs,);
  }

  return {
    onProviderInput,
    syncProvider(provider,) {
      const name = provider.trim();
      const changed = name !== current;
      adopt(name,);
      if (changed && cache.has(name,)) { restriction = cache.get(name,) ?? null; }
    },
    setAcknowledged(acknowledged,) {
      acked = acknowledged;
      notify();
    },
    needsWarning() {
      return isActorPinRestricted(current, restriction,);
    },
    isBlocked() {
      return actorPinTosBlocked(current, acked, restriction,);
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
      current = "";
      onProviderInput(provider,);
    },
  };
}
