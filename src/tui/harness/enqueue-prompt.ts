// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Inline multi-field prompt that collects one queue-enqueue payload.
 *
 * The shell's existing single-line input is reused - no new UI system. The
 * view forwards keys while {@link EnqueuePrompt#isOpen} is true and draws the
 * lines {@link EnqueuePrompt#render} returns beside the queue block.
 */

import { toDate, } from "../../utils/date";
import { escapeMarkup, } from "../markup";
import { matchesKey, PiInput, } from "../pi";
import type { QueueEnqueuePayload, } from "./api";
import {
  emptyEnqueueDraft,
  ENQUEUE_FIELDS,
  type EnqueueField,
  enqueuePromptLabel,
  formatProfilePickerLines,
  isAcceptedEffort,
  type ProfileOption,
  resolveProfilePick,
  sortedProfileOptions,
} from "./enqueue-form";

/** Host hooks the prompt needs from its owning view. */
export interface EnqueuePromptHost {
  /** Current profile options from the admin settings view. */
  profiles: () => readonly ProfileOption[];
  /** Bearer token for the enqueue POST and queue reload. */
  sessionToken: () => string | undefined;
  /** Repaint hook. */
  requestRender: () => void;
  /** POST one enqueue payload. */
  post: (payload: QueueEnqueuePayload,) => Promise<{ ok: true } | { ok: false; error: string }>;
  /** Reload the queue after a successful POST. */
  reloadQueue: () => Promise<void>;
}

/** One-form-at-a-time enqueue prompt over the turn-queue pane. */
export class EnqueuePrompt {
  /** Which canonical field is being collected, when open. */
  private field: number | null = null;
  /** Raw typed values; the route owns all validation and authorization. */
  private draft: Record<EnqueueField, string> = emptyEnqueueDraft();
  /** Last enqueue refusal, rendered beside the queue block. */
  private error: string | null = null;
  /** True while an enqueue POST is in flight. */
  private submitting = false;
  /** The shell's existing single-line input, reused without a new UI system. */
  private readonly input = new PiInput();
  private readonly host: EnqueuePromptHost;

  /** @param host - view hooks for profiles, token, repaint and submission */
  constructor(host: EnqueuePromptHost,) {
    this.host = host;
  }

  /** @returns whether the prompt owns the keyboard */
  isOpen(): boolean {
    return this.field !== null;
  }

  /** Open the prompt on the first canonical field; one POST per completed form. */
  start(): void {
    if (this.submitting || this.field !== null) { return; }
    this.draft = emptyEnqueueDraft();
    this.error = null;
    this.field = 0;
    this.input.setValue("",);
    this.input.prompt = enqueuePromptLabel(ENQUEUE_FIELDS[0]!,);
  }

  /**
   * Feed one key while open.
   * @param data - raw key data
   * @returns whether the prompt consumed the key
   */
  handleInput(data: string,): boolean {
    if (this.field === null) { return false; }
    if (matchesKey(data, "escape",)) { this.cancel(); }
    else if (matchesKey(data, "enter",)) { this.commitField(); }
    else { this.input.handleInput(data,); }

    return true;
  }

  /**
   * Prompt lines drawn beside the queue block.
   * @param inner - inner frame width
   */
  render(inner: number,): string[] {
    const lines: string[] = [];
    if (this.field !== null) {
      if (ENQUEUE_FIELDS[this.field] === "profile") {
        lines.push(...formatProfilePickerLines(sortedProfileOptions(this.host.profiles(),),),);
      }

      lines.push("", ...this.input.render(Math.max(1, inner - 2,),),);
    }

    if (this.error !== null) {
      lines.push(`{red-fg}Enqueue failed: ${escapeMarkup(this.error,)}{/red-fg}`,);
    }

    return lines;
  }

  /** Drop the prompt; a POST already in flight still finishes on its own. */
  private cancel(): void {
    this.field = null;
    this.input.setValue("",);
  }

  /** Commit one field, then ask for the next or POST the finished body. */
  private commitField(): void {
    if (this.field === null) { return; }
    const field = ENQUEUE_FIELDS[this.field];
    if (field === undefined) { return; }
    const value = field === "profile"
      ? resolveProfilePick(this.input.getValue(), sortedProfileOptions(this.host.profiles(),),)
      : this.input.getValue();

    if (field === "effort" && value !== "" && !isAcceptedEffort(value,)) {
      this.refuse("effort must be one of: low, medium, high (or empty)",);
      return;
    }

    if (field === "priority" && value !== "" && !/^-?\d+$/.test(value,)) {
      this.refuse("priority must be a safe integer (or empty)",);
      return;
    }

    if (field === "priority" && value !== "" && !Number.isSafeInteger(Number(value,),)) {
      this.refuse("priority must be a safe integer (or empty)",);
      return;
    }

    if (
      field === "deadline" && value !== "" &&
      (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value,) || Number.isNaN(toDate(value,).getTime(),))
    ) {
      this.refuse("deadline must be an ISO date-time (or empty)",);
      return;
    }

    this.draft[field] = value;
    this.error = null;
    const next = this.field + 1;
    if (next < ENQUEUE_FIELDS.length) {
      this.field = next;
      this.input.setValue("",);
      this.input.prompt = enqueuePromptLabel(ENQUEUE_FIELDS[next]!,);
      return;
    }

    this.field = null;
    void this.submit();
  }

  /**
   * Show a refusal and clear the field so the user can retype it.
   * @param message - refusal text
   */
  private refuse(message: string,): void {
    this.error = message;
    this.input.setValue("",);
  }

  /**
   * POST the typed fields as the canonical enqueue body and reload the queue.
   * @throws never - a refusal lands on the queue message
   */
  private async submit(): Promise<void> {
    if (this.submitting) { return; }
    this.submitting = true;
    const { profile, chatId, actorId, prompt, model, effort, priority, worktreeRef, turnKey, deadline, batchId, } =
      this.draft;

    const turn: QueueEnqueuePayload["turns"][number] = { profile, prompt, chatId, actorId, };
    if (model !== "") { turn.model = model; }
    if (effort === "low" || effort === "medium" || effort === "high") { turn.effort = effort; }
    if (priority !== "") { turn.priority = Number(priority,); }
    if (worktreeRef !== "") { turn.worktreeRef = worktreeRef; }
    if (turnKey.trim() !== "") { turn.turnKey = turnKey.trim(); }
    if (deadline.trim() !== "") { turn.deadline = toDate(deadline.trim(),).toISOString(); }
    const payload: QueueEnqueuePayload = { turns: [turn,], };
    if (batchId.trim() !== "") { payload.batchId = batchId.trim(); }

    try {
      const result = await this.host.post(payload,);
      if (!result.ok) {
        // A server refusal must not throw away the typed draft: reopen the
        // form on the first field with every committed value intact, so the
        // fix is a re-Enter walk, not a retyping of all eleven fields.
        this.error = result.error;
        this.field = 0;
        this.input.prompt = enqueuePromptLabel(ENQUEUE_FIELDS[0]!,);
        this.input.setValue(this.draft.profile,);
        return;
      }

      this.error = null;
      await this.host.reloadQueue();
    } finally {
      this.submitting = false;
      this.host.requestRender();
    }
  }
}
