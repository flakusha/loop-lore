// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 275
// Cohesive multi-step world-creation wizard UI flow (steps share queued-location state).

/**
 * World creation wizard (TASK-world-dashboard) — the multi-step create flow
 * on the worlds page: name/style → conditions → first locations → review.
 *
 * It posts to the EXISTING world endpoints; no new server route:
 *   - `POST /api/v1/worlds`                  (WorldCreateBody: name,
 *                                             description, lore, kind,
 *                                             visibility)
 *   - `POST /api/v1/worlds/:worldId/locations` for each queued location
 *
 * Location conditions (time of day / weather) are collected as author-set
 * labels. There is no weather or clock engine in this build, so nothing
 * simulates them — the review step labels them as author-set.
 */
import { safeResponseJson, } from "../../utils";
import { apiFetch, } from "./htmx";
import { t, } from "./i18n";
import { jsonBody, } from "./json";
import { log as rootLog, } from "./logger";

const log = rootLog.child({ module: "world-create-wizard", },);

/** The four wizard steps, in order. */
export const WIZARD_STEPS = ["basics", "conditions", "locations", "review",] as const;

/** One wizard step id. */
export type WizardStep = (typeof WIZARD_STEPS)[number];

/** A location the user queued in step 3, before the world exists. */
export interface WizardLocation {
  name: string;
}

/** Prefill payload for edit mode (subset of the world JSON row). */
export interface WizardPrefill {
  name?: unknown;
  description?: unknown;
  systemPrompt?: unknown;
  system_prompt?: unknown;
  kind?: unknown;
  style?: unknown;
  visibility?: unknown;
  rpgEnabled?: unknown;
  rpgDice?: unknown;
  rpgChecks?: unknown;
  rpgCombat?: unknown;
  rpgXp?: unknown;
  rpgLoot?: unknown;
  rpgEconomy?: unknown;
  rpgTrading?: unknown;
  rpgTheft?: unknown;
  rpgQuests?: unknown;
  rpgSkills?: unknown;
}

/** World creation wizard state. */
export interface WorldCreateWizardState {
  step: number;
  name: string;
  description: string;
  systemPrompt: string;
  kind: string;
  style: string;
  visibility: string;
  rpgEnabled: boolean;
  rpgDice: boolean;
  rpgChecks: boolean;
  rpgCombat: boolean;
  rpgXp: boolean;
  rpgLoot: boolean;
  rpgEconomy: boolean;
  rpgTrading: boolean;
  rpgTheft: boolean;
  rpgQuests: boolean;
  rpgSkills: boolean;
  timeOfDay: string;
  weather: string;
  locations: WizardLocation[];
  locationName: string;
  busy: boolean;
  error: string;
  /** World id when the wizard edits an existing world (null = create). */
  editWorldId: string | null;
  next(): void;
  back(): void;
  addLocation(): void;
  removeLocation(index: number,): void;
  create(): Promise<void>;
  /**
   * Fill basics from an existing world row for edit mode.
   * @param worldId id saved for the later save()
   * @param world raw world JSON (fields read defensively)
   * @returns {void}
   */
  prefill(worldId: string, world: WizardPrefill,): void;
  /**
   * Persist basics back to an existing world (prefill must have run).
   * @returns {Promise<void>}
   */
  save(): Promise<void>;
}

/**
 * Narrow an unknown JSON body to a single string field. Network responses are
 * outside-controlled, so every field read here is checked at runtime.
 * @param body parsed JSON of unknown shape
 * @param field key to read
 * @returns the string value, or null when absent / not a string
 */
function readString(body: unknown, field: string,): string | null {
  if (body === null || typeof body !== "object") { return null; }
  if (!(field in body)) { return null; }
  const value: unknown = (body as Record<string, unknown>)[field];
  return typeof value === "string" ? value : null;
}

/**
 * @param step current zero-based step index
 * @returns the i18n step label for that step, empty past the last one
 */
export function stepLabel(step: number,): string {
  const id: WizardStep | undefined = WIZARD_STEPS[step];
  if (id === undefined) { return ""; }
  return t(`worlds.wizardStep${id.charAt(0,).toUpperCase()}${id.slice(1,)}`,);
}

/**
 * Build the wizard state object. Exported so tests can drive it without a
 * browser; the module also publishes it on globalThis for the template.
 * @returns {WorldCreateWizardState}
 */
export function buildWorldCreateWizard(): WorldCreateWizardState {
  return {
    step: 0,
    name: "",
    description: "",
    systemPrompt: "",
    kind: "rpg",
    style: "fantasy",
    visibility: "private",
    rpgEnabled: true,
    rpgDice: true,
    rpgChecks: true,
    rpgCombat: true,
    rpgXp: true,
    rpgLoot: true,
    rpgEconomy: true,
    rpgTrading: true,
    rpgTheft: false,
    rpgQuests: true,
    rpgSkills: true,
    timeOfDay: "",
    weather: "",
    locations: [],
    locationName: "",
    busy: false,
    error: "",
    editWorldId: null,

    /**
     * Fill basics from an existing world row for edit mode.
     * @param worldId id saved for the later save()
     * @param {WizardPrefill} world raw world JSON (fields read defensively)
     * @returns {void}
     */
    prefill(worldId: string, world: WizardPrefill,) {
      const str = (value: unknown, fallback: string,): string =>
        typeof value === "string" && value !== "" ? value : fallback;

      const bool = (value: unknown, fallback: boolean,): boolean =>
        typeof value === "boolean" ? value : typeof value === "number" ? value !== 0 : fallback;

      this.editWorldId = worldId;
      this.name = str(world.name, "",);
      this.description = str(world.description, "",);
      this.systemPrompt = str(world.systemPrompt ?? world.system_prompt, "",);
      const kind = str(world.kind, "rpg",);
      this.kind = kind === "chat" ? "chat" : "rpg";
      this.style = str(world.style, "fantasy",);
      const visibility = str(world.visibility, "private",);
      this.visibility = visibility === "public" || visibility === "unlisted" ? visibility : "private";
      this.rpgEnabled = bool(world.rpgEnabled, true,);
      this.rpgDice = bool(world.rpgDice, true,);
      this.rpgChecks = bool(world.rpgChecks, true,);
      this.rpgCombat = bool(world.rpgCombat, true,);
      this.rpgXp = bool(world.rpgXp, true,);
      this.rpgLoot = bool(world.rpgLoot, true,);
      this.rpgEconomy = bool(world.rpgEconomy, true,);
      this.rpgTrading = bool(world.rpgTrading, true,);
      this.rpgTheft = bool(world.rpgTheft, false,);
      this.rpgQuests = bool(world.rpgQuests, true,);
      this.rpgSkills = bool(world.rpgSkills, true,);
      this.step = 0;
      this.error = "";
    },

    /** @returns {void} */
    next() {
      if (this.step === 0 && !this.name.trim()) {
        this.error = t("worlds.wizardNameRequired",);
        return;
      }

      this.error = "";
      if (this.step < WIZARD_STEPS.length - 1) { this.step += 1; }
    },

    /** @returns {void} */
    back() {
      this.error = "";
      if (this.step > 0) { this.step -= 1; }
    },

    /** @returns {void} */
    addLocation() {
      const name = this.locationName.trim();
      if (name === "") { return; }
      this.locations.push({ name, },);
      this.locationName = "";
    },

    /**
     * @param index row to drop
     * @returns {void}
     */
    removeLocation(index: number,) {
      this.locations.splice(index, 1,);
    },

    /**
     * Create the world, then its queued locations, then land on the edit page
     * — the same destination the quick-create modal uses.
     * @returns {Promise<void>}
     */
    async create() {
      if (!this.name.trim()) {
        this.error = t("worlds.wizardNameRequired",);
        this.step = 0;
        return;
      }

      this.busy = true;
      this.error = "";
      try {
        const res = await apiFetch("/api/v1/worlds", {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({
            name: this.name.trim(),
            description: this.description,
            ...(this.systemPrompt.trim() ? { systemPrompt: this.systemPrompt.trim(), } : {}),
            kind: this.kind,
            visibility: this.visibility,
            rpgEnabled: this.kind === "rpg" && this.rpgEnabled,
            rpgDice: this.kind === "rpg" && this.rpgEnabled && this.rpgDice,
            rpgChecks: this.kind === "rpg" && this.rpgEnabled && this.rpgChecks,
            rpgCombat: this.kind === "rpg" && this.rpgEnabled && this.rpgCombat,
            rpgXp: this.kind === "rpg" && this.rpgEnabled && this.rpgXp,
            rpgLoot: this.kind === "rpg" && this.rpgEnabled && this.rpgLoot,
            rpgEconomy: this.kind === "rpg" && this.rpgEnabled && this.rpgEconomy,
            rpgTrading: this.kind === "rpg" && this.rpgEnabled && this.rpgTrading,
            rpgTheft: this.kind === "rpg" && this.rpgEnabled && this.rpgTheft,
            rpgQuests: this.kind === "rpg" && this.rpgEnabled && this.rpgQuests,
            rpgSkills: this.kind === "rpg" && this.rpgEnabled && this.rpgSkills,
          },),
        },);

        const body = res.ok ? await safeResponseJson(res,) : null;
        if (res.ok && body === null) {
          throw new Error("Malformed JSON response",);
        }

        const worldId = readString(body, "id",);
        if (worldId === null) {
          this.error = readString(await safeResponseJson(res,), "error",) ?? t("worlds.wizardFailed",);
          return;
        }

        for (const loc of this.locations) {
          const locRes = await apiFetch(`/api/v1/worlds/${worldId}/locations`, {
            method: "POST",
            headers: { "Content-Type": "application/json", },
            body: jsonBody({ name: loc.name, },),
          },);

          // A rejected location must not discard the world the user just made:
          // log it and still land on the edit page, where they can retry.
          if (!locRes.ok) { log.warn("wizard location create failed", { worldId, },); }
        }

        document.querySelector("#create-world-wizard-modal",)?.classList.remove("open",);
        globalThis.location.assign(`/worlds/${worldId}/edit`,);
      } catch (error) {
        log.warn("wizard world create failed", { error: String(error,), },);
        this.error = t("worlds.wizardFailed",);
      } finally {
        this.busy = false;
      }
    },
    /**
     * Persist basics back to an existing world (prefill must have run).
     * @returns {Promise<void>}
     */
    async save() {
      if (!this.editWorldId) {
        this.error = t("worlds.wizardFailed",);
        return;
      }

      if (!this.name.trim()) {
        this.error = t("worlds.wizardNameRequired",);
        this.step = 0;
        return;
      }

      this.busy = true;
      this.error = "";
      try {
        const res = await apiFetch(`/api/v1/worlds/${this.editWorldId}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({
            name: this.name.trim(),
            description: this.description,
            ...(this.systemPrompt.trim() ? { systemPrompt: this.systemPrompt.trim(), } : {}),
            kind: this.kind,
            visibility: this.visibility,
            rpgEnabled: this.kind === "rpg" && this.rpgEnabled,
            rpgDice: this.kind === "rpg" && this.rpgEnabled && this.rpgDice,
            rpgChecks: this.kind === "rpg" && this.rpgEnabled && this.rpgChecks,
            rpgCombat: this.kind === "rpg" && this.rpgEnabled && this.rpgCombat,
            rpgXp: this.kind === "rpg" && this.rpgEnabled && this.rpgXp,
            rpgLoot: this.kind === "rpg" && this.rpgEnabled && this.rpgLoot,
            rpgEconomy: this.kind === "rpg" && this.rpgEnabled && this.rpgEconomy,
            rpgTrading: this.kind === "rpg" && this.rpgEnabled && this.rpgTrading,
            rpgTheft: this.kind === "rpg" && this.rpgEnabled && this.rpgTheft,
            rpgQuests: this.kind === "rpg" && this.rpgEnabled && this.rpgQuests,
            rpgSkills: this.kind === "rpg" && this.rpgEnabled && this.rpgSkills,
          },),
        },);

        if (!res.ok) {
          this.error = readString(await safeResponseJson(res,), "error",) ?? t("worlds.wizardFailed",);
        }
      } catch (error) {
        log.warn("wizard world save failed", { error: String(error,), },);
        this.error = t("worlds.wizardFailed",);
      } finally {
        this.busy = false;
      }
    },
  };
}

const globals = globalThis as unknown as {
  worldCreateWizard?: () => WorldCreateWizardState;
  worldWizardStepLabel?: (step: number,) => string;
};

globals.worldCreateWizard = buildWorldCreateWizard;
globals.worldWizardStepLabel = stepLabel;
