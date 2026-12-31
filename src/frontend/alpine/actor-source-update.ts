// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

//
// src/frontend/alpine/actor-source-update.ts
//
// Character source-update panel state plugin. Drives
// `/api/v1/actors/:actorId/source-update` (GET check / POST apply):
// re-downloads the imported card from its recorded source and applies
// selected text fields. Mirrors the actor-availability plugin shape.
import { safeResponseJson, } from "../../utils";
import { apiFetch, } from "./htmx";
import { t, } from "./i18n";
import { jsonBody, } from "./json";
import { log as rootLog, } from "./logger";

const log = rootLog.child({ module: "actor-source-update", },);

/** One changed text field from the check endpoint. */
export interface SourceUpdateDiffEntry {
  field: string;
  localValue: string;
  remoteValue: string;
}

/** Check response returned by the GET endpoint. */
export interface SourceUpdateCheck {
  status: string;
  localVersion: string | null;
  remoteVersion: string | null;
  sourceHost: string;
  diff: SourceUpdateDiffEntry[];
}

/** Status values surfaced by the check endpoint. */
const STATUS_KEYS: Record<string, string> = {
  current: "characters.sourceUpdateCurrent",
  update_available: "characters.sourceUpdateUpdateAvailable",
  unknown: "characters.sourceUpdateUnknown",
};

/** State plugin for the source-update panel. */
export interface ActorSourceUpdateState {
  _sourceActorId: string | null;
  checking: boolean;
  applying: boolean;
  status: string;
  diff: SourceUpdateDiffEntry[];
  selectedFields: string[];
  error: string;
  localVersion: string | null;
  remoteVersion: string | null;
  sourceHost: string;
  /** Bind the panel to a specific actor; clears any prior check data. */
  setActorId(actorId: string,): void;
  /** GET the source-update check for the bound actor. */
  check(): Promise<void>;
  /** POST the selected diff fields to the apply endpoint. */
  apply(): Promise<void>;
  /** Whether a diff field is currently selected for apply. */
  isSelected(field: string,): boolean;
  /** Select or deselect a diff field for apply. */
  toggleField(field: string, selected: boolean,): void;
  /** Resolve a human label for a check status code. */
  describeStatus(code: string,): string;
}

export const actorSourceUpdate: ActorSourceUpdateState = {
  _sourceActorId: null,
  checking: false,
  applying: false,
  status: "",
  diff: [],
  selectedFields: [],
  error: "",
  localVersion: null,
  remoteVersion: null,
  sourceHost: "",

  setActorId(actorId: string,) {
    if (this._sourceActorId === actorId) { return; }
    this._sourceActorId = actorId;
    this.checking = false;
    this.applying = false;
    this.status = "";
    this.diff = [];
    this.selectedFields = [];
    this.error = "";
    this.localVersion = null;
    this.remoteVersion = null;
    this.sourceHost = "";
  },

  async check() {
    const actorId = this._sourceActorId;
    if (!actorId || this.checking) { return; }
    this.checking = true;
    this.error = "";
    try {
      const res = await apiFetch(`/api/v1/actors/${actorId}/source-update`,);
      if (this._sourceActorId !== actorId) { return; }
      if (!res.ok) {
        const errBody = (await safeResponseJson(res,) ?? ({}) as Record<string, unknown>) as {
          message?: string;
        };

        this.error = errBody.message ?? t("characters.sourceUpdateFailed",);
        return;
      }

      const body = (await safeResponseJson(res,)) as SourceUpdateCheck | null;
      if (this._sourceActorId !== actorId) { return; }
      if (body === null) { throw new Error("Malformed JSON response",); }
      this.status = body.status;
      this.localVersion = body.localVersion;
      this.remoteVersion = body.remoteVersion;
      this.sourceHost = body.sourceHost;
      this.diff = Array.isArray(body.diff,) ? body.diff : [];
      this.selectedFields = this.diff.map((entry,) => entry.field);
    } catch (error) {
      if (this._sourceActorId !== actorId) { return; }
      log.error("Failed to check for source updates", error instanceof Error ? error : undefined, {},);
      this.error = t("characters.sourceUpdateFailed",);
    } finally {
      if (this._sourceActorId === actorId) { this.checking = false; }
    }
  },

  async apply() {
    const actorId = this._sourceActorId;
    if (!actorId || this.applying || this.selectedFields.length === 0) { return; }
    this.applying = true;
    this.error = "";
    try {
      const res = await apiFetch(`/api/v1/actors/${actorId}/source-update/apply`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ fields: [...this.selectedFields,], },),
      },);

      if (!res.ok) {
        const errBody = (await safeResponseJson(res,) ?? ({}) as Record<string, unknown>) as {
          message?: string;
        };

        this.error = errBody.message ?? t("characters.sourceUpdateFailed",);
        return;
      }

      const body = (await safeResponseJson(res,)) as { characterVersion?: string | null } | null;
      this.localVersion = body?.characterVersion ?? this.localVersion;
      this.status = "current";
      this.diff = [];
      this.selectedFields = [];
    } catch (error) {
      log.error("Failed to apply source updates", error instanceof Error ? error : undefined, {},);
      this.error = t("characters.sourceUpdateFailed",);
    } finally {
      this.applying = false;
    }
  },

  isSelected(field: string,) {
    return this.selectedFields.includes(field,);
  },

  toggleField(field: string, selected: boolean,) {
    if (selected) {
      if (!this.selectedFields.includes(field,)) { this.selectedFields = [...this.selectedFields, field,]; }
    } else {
      this.selectedFields = this.selectedFields.filter((f,) => f !== field);
    }
  },

  describeStatus(code: string,) {
    const key = STATUS_KEYS[code];
    return key ? t(key,) : code; // i18n-dynamic-key
  },
};

/**
 * Build the Alpine scope for the source-update panel partial.
 * @param actorId
 * @returns the source-update panel state bound to the actor.
 */
export function actorSourceUpdateFactory(actorId: string,): ActorSourceUpdateState {
  const raw = Object.create(actorSourceUpdate,) as ActorSourceUpdateState;
  // Wrap in Alpine's reactive proxy BEFORE setActorId resets state,
  // mirroring the actor-availability factory.
  const alpine = (globalThis as { Alpine?: { reactive?: <T,>(value: T,) => T } }).Alpine;
  const state = alpine?.reactive ? alpine.reactive(raw,) : raw;
  state._sourceActorId = null;
  state.checking = false;
  state.applying = false;
  state.status = "";
  state.diff = [];
  state.selectedFields = [];
  state.error = "";
  state.localVersion = null;
  state.remoteVersion = null;
  state.sourceHost = "";
  state.setActorId(actorId,);
  return state;
}

(globalThis as Record<string, unknown>).actorSourceUpdateFactory = actorSourceUpdateFactory;
