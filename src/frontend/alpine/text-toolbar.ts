// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared text-surface toolbar (epic-chat-composer-flows).
 *
 * Alpine component attaching composer affordances — LLM enhance with undo,
 * markdown preview — to ANY host textarea, selected by CSS selector. No
 * ChatState, no `$refs.messageInput`: the host writes
 * `<div x-data="textToolbar({ target: '#some-textarea' })">` around the
 * `{{> text-toolbar.html}}` include. A missing target disables the toolbar
 * silently so hosts can render it unconditionally.
 */
import { $, } from "../dom";
import { autoResize, } from "./auto-resize";
import { requestPrompt, } from "./chat-actions/prompt-request";
import type { PromptAnalysisProfile, } from "./chat-types/prompt-analyze-state";
import { renderPreviewHtml, } from "./composer-pre-send/preview";
import { t, } from "./i18n";
import { enhanceText, UndoEnhance, } from "./text-enhance";

/** Options for the host's `x-data="textToolbar(...)"` binding. */
export interface TextToolbarOptions {
  /** CSS selector of the host textarea this toolbar operates on. */
  target: string;
  /** Chat context for the style-* levels; omitted for chat-less surfaces. */
  chatId?: string;
}

interface TextToolbarComponent {
  open: boolean;
  enhancing: boolean;
  showPreview: boolean;
  previewHtml: string;
  undoDepth: number;
  /** True when the target selector resolved to nothing — UI hides itself. */
  disabled: boolean;
  chatId: string | undefined;
  /** Preview-confirm modal state (enhance candidate or review profile). */
  confirmOpen: boolean;
  confirmKind: "enhance" | "review";
  confirmError: string;
  pendingBefore: string;
  pendingAfter: string;
  reviewProfile: PromptAnalysisProfile | null;
  $dispatch?: (event: string, detail?: unknown,) => void;
  init(): void;
  enhance(level: string,): Promise<void>;
  review(): Promise<void>;
  acceptConfirm(): void;
  rejectConfirm(): void;
  closeConfirm(): void;
  undo(): void;
  togglePreview(): void;
}

// Internal, non-reactive state kept off the Alpine data object.
interface ToolbarInternals {
  el: HTMLTextAreaElement | null;
  undo: UndoEnhance;
  /** Non-blank selection captured at invoke; accept splices into it. */
  selection: { start: number; end: number } | null;
}

/** Capture a non-blank textarea selection, when the target exposes one. */
function captureSelection(target: HTMLTextAreaElement,): { start: number; end: number; text: string } | null {
  const { selectionStart: start, selectionEnd: end, } = target;
  if (typeof start !== "number" || typeof end !== "number" || end <= start) { return null; }
  const text = target.value.slice(start, end,);
  return text.trim() ? { start, end, text, } : null;
}

/** Narrow an analyze payload to a renderable profile, else null. */
function asAnalysisProfile(value: unknown,): PromptAnalysisProfile | null {
  const v = value as Partial<PromptAnalysisProfile> | null;
  if (!v || typeof v.intent !== "string" || typeof v.clarity !== "number") { return null; }
  const strings = (list: unknown,): string[] =>
    Array.isArray(list,) ? list.filter((i,): i is string => typeof i === "string") : [];

  return {
    intent: v.intent,
    clarity: v.clarity,
    issues: strings(v.issues,),
    suggestions: strings(v.suggestions,),
    confidence: typeof v.confidence === "number" ? v.confidence : 0,
  };
}

/**
 * @param opts
 * @returns The Alpine component object for `x-data`.
 */
export function textToolbar(opts: TextToolbarOptions,): TextToolbarComponent {
  const internals: ToolbarInternals = { el: null, undo: new UndoEnhance(5,), selection: null, };

  const toolbar: TextToolbarComponent = {
    open: false,
    enhancing: false,
    showPreview: false,
    previewHtml: "",
    undoDepth: 0,
    disabled: false,
    chatId: opts.chatId,
    confirmOpen: false,
    confirmKind: "enhance",
    confirmError: "",
    pendingBefore: "",
    pendingAfter: "",
    reviewProfile: null,

    init() {
      const found = globalThis.document?.querySelector?.(opts.target,) ?? null;
      internals.el = found !== null ? found as HTMLTextAreaElement : null;
      this.disabled = internals.el === null;
    },

    /**
     * Enhance the target's text through the standalone local-first chain.
     * @param level - Gradation level.
     * @returns {void}
     */
    async enhance(level: string,) {
      const target = internals.el;
      if (this.enhancing || this.disabled || !target || this.confirmOpen) { return; }
      const selection = captureSelection(target,);
      const text = selection?.text.trim() ?? target.value.trim();
      if (!text) { return; }

      internals.selection = selection ? { start: selection.start, end: selection.end, } : null;
      this.confirmKind = "enhance";
      this.confirmError = "";
      this.reviewProfile = null;
      this.pendingBefore = target.value;
      this.pendingAfter = "";
      this.enhancing = true;
      this.confirmOpen = true;
      try {
        let serverFailed = false;
        const improved = await enhanceText(
          { text, level, chatId: this.chatId, },
          {
            onServerFailure: (failure,) => {
              serverFailed = true;
              this.confirmError = failure.injectionBlocked
                ? t("toasts.promptInjectionBlocked",)
                : failure.message ?? t("toasts.promptImproveFailed",);
            },
          },
        );

        if (!improved) {
          if (!serverFailed) { this.confirmError = t("toasts.promptImproveFailed",); }
          return;
        }

        this.pendingAfter = improved;
      } catch {
        this.confirmError = t("toasts.promptImproveFailed",);
      } finally {
        this.enhancing = false;
        // Refocus Accept once it is actually rendered & visible (not while enhancing).
        setTimeout(() => {
          const doc = target.ownerDocument;
          if (doc) { $<HTMLElement>("[data-testid='text-toolbar-confirm-accept']", doc,)?.focus(); }
        }, 0,);
      }
    },

    /**
     * Review the target's text via the shared analyze mode — display-only:
     * the profile renders in the confirm modal, the field is never written.
     */
    async review() {
      const target = internals.el;
      if (this.enhancing || this.disabled || !target || this.confirmOpen) { return; }
      const selection = captureSelection(target,);
      const text = selection?.text.trim() ?? target.value.trim();
      if (!text) { return; }

      this.confirmKind = "review";
      this.confirmError = "";
      this.reviewProfile = null;
      this.pendingBefore = target.value;
      this.pendingAfter = "";
      this.enhancing = true;
      this.confirmOpen = true;
      try {
        const result = await requestPrompt({ mode: "analyze", text, chatId: this.chatId, },);
        if (!result.ok) {
          this.confirmError = result.injectionBlocked
            ? t("toasts.promptInjectionBlocked",)
            : result.message ?? t("analyze.failed",);

          return;
        }

        const profile = asAnalysisProfile((result.data as { analysis?: unknown })?.analysis,);
        if (!profile) {
          this.confirmError = t("analyze.failed",);
          return;
        }

        this.reviewProfile = profile;
      } catch {
        this.confirmError = t("analyze.failed",);
      } finally {
        this.enhancing = false;
        setTimeout(() => {
          const doc = target.ownerDocument;
          if (doc) { $<HTMLElement>("[data-testid='text-toolbar-confirm-close']", doc,)?.focus(); }
        }, 0,);
      }
    },

    /** Apply the previewed candidate: push undo, splice, sync bindings. */
    acceptConfirm() {
      const target = internals.el;
      if (this.confirmKind !== "enhance" || this.enhancing || !this.pendingAfter) { return; }
      if (target && !this.disabled) {
        const sel = internals.selection;
        // Stale selection (field shrank while modal was open): no-op rather
        // than replacing the whole field with a selection-only candidate.
        if (sel && sel.end > target.value.length) {
          this.closeConfirm();
          return;
        }

        internals.undo.push(target.value,);
        this.undoDepth = internals.undo.depth;
        target.value = sel
          ? target.value.slice(0, sel.start,) + this.pendingAfter + target.value.slice(sel.end,)
          : this.pendingAfter;

        // Sync x-model bindings (Alpine only updates on real input events).
        target.dispatchEvent(new Event("input", { bubbles: true, },),);
        autoResize(target,);
        this.$dispatch?.("show-toast", { type: "success", message: t("toasts.promptImproved",), },);
      }

      this.closeConfirm();
    },

    /** Discard the previewed candidate; the field stays byte-identical. */
    rejectConfirm() {
      this.closeConfirm();
    },

    /** Close the confirm modal and drop all pending preview state. */
    closeConfirm() {
      this.confirmOpen = false;
      this.confirmError = "";
      this.pendingBefore = "";
      this.pendingAfter = "";
      this.reviewProfile = null;
      internals.selection = null;
    },

    /** Pop one pre-enhancement value back into the target. */
    undo() {
      const target = internals.el;
      if (this.disabled || !target) { return; }
      const previous = internals.undo.pop();
      if (previous === undefined) { return; }

      target.value = previous;
      this.undoDepth = internals.undo.depth;
      // Sync x-model bindings (Alpine only updates on real input events).
      target.dispatchEvent(new Event("input", { bubbles: true, },),);
      autoResize(target,);
      this.$dispatch?.("show-toast", { type: "success", message: t("toasts.promptRestored",), },);
    },

    /** Flip markdown preview and snapshot the current text as HTML. */
    togglePreview() {
      const target = internals.el;
      if (this.disabled || !target) { return; }

      this.showPreview = !this.showPreview;
      if (this.showPreview) {
        this.previewHtml = renderPreviewHtml(target.value,);
      }
    },
  };

  return toolbar;
}

(globalThis as unknown as Record<string, unknown>).textToolbar = textToolbar;
