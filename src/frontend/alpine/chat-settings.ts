// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 468
import type { OutputStylePov, OutputStylePreset, OutputStyleVerbosity, } from "../../chat/output-style";
import { safeResponseJson, } from "../../utils";
import { classifierTagsActions, } from "./chat-settings/classifier-tags";
import { convertActions, } from "./chat-settings/convert";
import { buildGmConfig, readGmSettings, setStoryPaused, } from "./chat-settings/gm-config";
import {
  buildChatPin,
  chatPinBlockingUses,
  chatPinTosBlocked,
  isChatPinTosNoticeVisible,
  presentationGmConfig,
  relevantChatPinUses,
} from "./chat-settings/gm-config-presentation";
import { ownersActions, } from "./chat-settings/owners";
import { ownershipActions, } from "./chat-settings/ownership";
import { personaActions, } from "./chat-settings/persona";
import { vnQaActions, } from "./chat-settings/vn";
import type { ChatPinUseVerdict, } from "./chat-types/gm-settings";
import { apiFetch, } from "./htmx";
import { t, } from "./i18n";
import { jsonBody, jsonParseOr, } from "./json";
import { log as rootLog, } from "./logger";
import type { ChatState, GmConfig, } from "./types";

const log = rootLog.child({ module: "chat-settings", },);

// In-session cache of server ToS verdicts by pin name: the legacy
// restriction plus, when the endpoint returns them, per-use rows.
interface ChatPinServerVerdict {
  restriction: string | null;
  uses?: ChatPinUseVerdict[];
}
const chatPinRestrictionCache = new Map<string, ChatPinServerVerdict>();
let chatPinRestrictionTimer: ReturnType<typeof setTimeout> | undefined;
let chatPinRestrictionTimerName = "";
const chatPinRestrictionInflight = new Map<string, Promise<void>>();
// Honest bound for flushChatPinRestriction: one restriction HTTP call
// against the local server; 1500ms covers a flushed debounce + RTT.
// On expiry/failure the prior state stands (null verdict -> client
// flavor-matrix fallback in isChatPinRestricted), never a hard block.
const CHAT_PIN_RESTRICTION_SETTLE_TIMEOUT_MS = 1500;

interface ChatPinHost {
  _chatPinProvider: string;
  _chatPinServerRestriction: string | null;
  _chatPinServerUses: ChatPinUseVerdict[] | null;
}

/** Narrow one wire use row; unknown shapes are dropped (client fallback stays). */
function parseChatPinUse(value: unknown,): ChatPinUseVerdict | null {
  if (typeof value !== "object" || value === null) { return null; }
  const row = value as Record<string, unknown>;
  if (typeof row.use !== "string" || typeof row.verdict !== "string") { return null; }
  return {
    use: row.use,
    verdict: row.verdict,
    acknowledged: row.acknowledged === true,
    ackRequired: row.ackRequired === true,
    noticeKey: typeof row.noticeKey === "string" ? row.noticeKey : null,
  };
}

/** Start (or join) the restriction fetch for one name; never rejects. */
function startChatPinRestrictionFetch(name: string, host: ChatPinHost,): Promise<void> {
  const existing = chatPinRestrictionInflight.get(name,);
  if (existing) { return existing; }
  const task = (async (): Promise<void> => {
    try {
      const res = await apiFetch(`/api/v1/providers/${encodeURIComponent(name,)}/restriction`,);
      if (!res.ok) { return; }
      const body = await safeResponseJson(res,) as { restriction?: unknown; uses?: unknown } | null;
      const restriction = typeof body?.restriction === "string" ? body.restriction : null;
      const uses = Array.isArray(body?.uses,)
        ? body.uses.map(parseChatPinUse,).filter((row,): row is ChatPinUseVerdict => row !== null)
        : undefined;

      chatPinRestrictionCache.set(name, { restriction, ...(uses ? { uses, } : {}), },);
      if (host._chatPinProvider.trim() === name) {
        host._chatPinServerRestriction = restriction;
        host._chatPinServerUses = uses ?? null;
      }
    } catch {
      /* server verdict unavailable: client flavor matrix remains the fallback */
    }
  })();

  chatPinRestrictionInflight.set(name, task,);
  void task.then(() => {
    if (chatPinRestrictionInflight.get(name,) === task) { chatPinRestrictionInflight.delete(name,); }
  },);

  return task;
}

/**
 * Settle the CURRENT pin provider verdict before a save decision:
 * flushes a pending debounce, joins an in-flight fetch, or fetches
 * fresh. Bounded per attempt by
 * CHAT_PIN_RESTRICTION_SETTLE_TIMEOUT_MS; if the provider changes
 * mid-flight the stale verdict is dropped and the new current name
 * is settled instead (capped attempts so save cannot spin forever).
 */
async function flushChatPinRestriction(host: ChatPinHost,): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const name = host._chatPinProvider.trim();
    if (name === "") { return; }
    const cached = chatPinRestrictionCache.get(name,);
    if (cached !== undefined) {
      host._chatPinServerRestriction = cached.restriction;
      host._chatPinServerUses = cached.uses ?? null;
      return;
    }

    if (chatPinRestrictionTimer !== undefined && chatPinRestrictionTimerName === name) {
      clearTimeout(chatPinRestrictionTimer,);
      chatPinRestrictionTimer = undefined;
      chatPinRestrictionTimerName = "";
    }

    const task = startChatPinRestrictionFetch(name, host,);
    let bound: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        task,
        new Promise<void>((resolve,) => {
          bound = setTimeout(resolve, CHAT_PIN_RESTRICTION_SETTLE_TIMEOUT_MS,);
        },),
      ],);
    } finally {
      clearTimeout(bound,);
    }

    if (host._chatPinProvider.trim() === name) { return; }
  }
}

export const chatSettings: Partial<ChatState> & ThisType<ChatState> = {
  ...ownershipActions,
  ...ownersActions,
  ...personaActions,
  ...vnQaActions,
  ...classifierTagsActions,
  ...convertActions,
  _chatSettingsName: "",
  _chatSettingsMode: "story",
  _chatSettingsTurnStrategy: "round_robin",
  _chatSettingsThinkingVisibility: "hidden" as "hidden" | "collapsed" | "visible",
  // chats.streaming writer: null in the DB means the server default (on).
  _chatStreaming: true,
  _chatOnline: false,
  _selectedPersonaId: null as string | null,
  _impersonatingActorId: null as string | null,
  _assistantRole: "off",
  _gmType: "llm" as "llm" | "human" | "hybrid",
  _gmHumanActorId: "",
  _gmEscalationThreshold: 0.5,
  _gmModel: "",
  _gmProvider: "",
  _chatPinProvider: "",
  _chatPinModel: "",
  _chatPinTosAck: false,
  _chatPinServerRestriction: null as string | null,
  _chatPinServerUses: null as ChatPinUseVerdict[] | null,
  _gmTemperature: 0.7,
  _gmMaxTokens: 2000,
  _assistantTemperature: null as number | null,
  _assistantMaxTokens: null as number | null,
  _actorModels: {} as Record<string, { model: string; provider: string }>,
  _chatParticipants: [] as { actor_id: string; name: string; display_name?: string }[],
  _personas: [] as { id: string; name?: string }[],
  _debugView: false,
  // VN mode settings
  _vnEnabled: false,
  _vnLayout: "overlay" as "overlay" | "below" | "split",
  _vnTypewriter: true,
  _vnTypewriterSpeed: 30,
  _vnTransition: "fade" as "fade" | "cut" | "dissolve" | "slide" | "wipe",
  _vnAutoAdvance: false,
  /** Per-chat opt-in for VN branching choices and Q&A cards. */
  _vnChoicesEnabled: false,
  _imageScaling: "auto" as "contain" | "cover" | "fill" | "auto",
  _autoAdvanceDelay: 5,
  _dialogueBoxOpacity: 0.75,
  _portraitSize: 35,
  _splitRatio: 40,
  _avatarBubbleGap: 12,
  // Response length settings
  _responseLengthPreset: "medium" as "short" | "medium" | "long" | "custom",
  _responseLengthCustom: 1000,
  // Output styling (genre/register/tone)
  _outputStylePreset: "" as "" | OutputStylePreset,
  _outputStyleIntensity: 0.5,
  _outputStylePov: "" as "" | OutputStylePov,
  _outputStyleVerbosity: "" as "" | OutputStyleVerbosity,
  // Hidden carriage opt-in (epic-hidden-carriage-context)
  _carriageEnabled: false,
  // Two-tier custom instructions — story tier (TASK-two-tier-custom-instructions)
  _customInstructions: "",
  // Chat content language (FEAT-language-selection-three-level) — the single
  // per-chat key (gm_config.contentLanguage, read-through autoTranslateLang).
  _chatContentLanguage: "",
  toggleDebugView() {
    this._debugView = !this._debugView;
  },
  chatPinNeedsTosAck() {
    return chatPinTosBlocked(
      this._chatPinProvider,
      this._chatPinTosAck,
      this._chatPinServerRestriction ?? undefined,
      this._chatPinServerUses,
    );
  },
  chatPinTosNoticeVisible() {
    return isChatPinTosNoticeVisible(
      this._chatPinProvider,
      this._chatPinServerRestriction ?? undefined,
      this._chatPinServerUses,
    );
  },
  /** Per-use rows shown in the notice block (required uses only). */
  chatPinTosUses() {
    return relevantChatPinUses(this._chatPinServerUses,);
  },
  /** Why the pin is blocked: `chat: denied`, `roleplay: unknown (unacknowledged)`. */
  chatPinTosReason() {
    return chatPinBlockingUses(this._chatPinServerUses,)
      .map((row,) => `${row.use}: ${row.verdict}${row.verdict === "unknown" ? " (unacknowledged)" : ""}`)
      .join(", ",);
  },
  /** Whether the click-through can help (an unacknowledged unknown use exists). */
  chatPinAckable() {
    return relevantChatPinUses(this._chatPinServerUses,).some((row,) => row.verdict === "unknown" && !row.acknowledged);
  },
  onChatPinProviderInput() {
    const name = this._chatPinProvider.trim();
    const cached = chatPinRestrictionCache.get(name,);
    if (cached !== undefined) {
      if (chatPinRestrictionTimer !== undefined) { clearTimeout(chatPinRestrictionTimer,); }
      chatPinRestrictionTimer = undefined;
      chatPinRestrictionTimerName = "";
      this._chatPinServerRestriction = cached.restriction;
      this._chatPinServerUses = cached.uses ?? null;
      return;
    }

    this._chatPinServerRestriction = null;
    this._chatPinServerUses = null;
    if (chatPinRestrictionTimer !== undefined) { clearTimeout(chatPinRestrictionTimer,); }
    chatPinRestrictionTimer = undefined;
    chatPinRestrictionTimerName = "";
    if (name === "") { return; }
    chatPinRestrictionTimerName = name;
    chatPinRestrictionTimer = setTimeout(() => {
      chatPinRestrictionTimer = undefined;
      chatPinRestrictionTimerName = "";
      void startChatPinRestrictionFetch(name, this,);
    }, 300,);
  },
  async flushChatPinRestriction() {
    await flushChatPinRestriction(this,);
  },

  async openChatSettings() {
    const chats = this.chats;
    const chat = chats.find((c,) => c.id === this.activeChat);
    this._chatSettingsName = chat?.name ?? "";
    this._chatSettingsMode = chat?.mode ?? "story";
    this._chatSettingsTurnStrategy = chat?.turn_strategy ?? "round_robin";
    this._chatSettingsThinkingVisibility = (chat?.thinking_visibility ?? "hidden") as
      | "hidden"
      | "collapsed"
      | "visible";

    this._chatStreaming = chat?.streaming !== 0;

    this._chatOnline = Array.isArray(this.messages,) && this.messages.some((m,) => m.status === "confirmed");
    this._groupPaused = this.isChatPaused(chat,);
    await this.loadChatParticipants();
    await this.loadChatOwners();
    const config = chat?.gm_config ? jsonParseOr<GmConfig>(chat.gm_config, {},) : {};
    const fields = readGmSettings(config,);
    this._assistantRole = fields.assistantRole;
    this._vnEnabled = fields.vnEnabled;
    this._vnLayout = fields.vnLayout;
    this._vnTypewriter = fields.vnTypewriter;
    this._vnTypewriterSpeed = fields.vnTypewriterSpeed;
    this._vnTransition = fields.vnTransition;
    this._vnAutoAdvance = fields.vnAutoAdvance;
    this._vnChoicesEnabled = fields.vnChoicesEnabled;
    this._imageScaling = fields.imageScaling;
    this._autoAdvanceDelay = fields.autoAdvanceDelay;
    this._dialogueBoxOpacity = fields.dialogueBoxOpacity;
    this._portraitSize = fields.portraitSize;
    this._splitRatio = fields.splitRatio;
    this._avatarBubbleGap = fields.avatarBubbleGap;
    this._gmType = fields.gmType;
    this._gmHumanActorId = fields.gmHumanActorId;
    this._gmEscalationThreshold = fields.gmEscalationThreshold;
    this._gmModel = fields.gmModel;
    this._gmProvider = fields.gmProvider;
    this._chatPinProvider = fields.chatPinProvider;
    this._chatPinModel = fields.chatPinModel;
    this._chatPinTosAck = false;
    this._chatPinServerRestriction = null;
    this._chatPinServerUses = null;
    this.onChatPinProviderInput();
    this._gmTemperature = fields.gmTemperature;
    this._gmMaxTokens = fields.gmMaxTokens;
    this._assistantTemperature = fields.assistantTemperature ?? null;
    this._assistantMaxTokens = fields.assistantMaxTokens ?? null;
    this._responseLengthPreset = fields.responseLengthPreset;
    this._responseLengthCustom = fields.responseLengthCustom;
    this._outputStylePreset = fields.outputStylePreset;
    this._outputStyleIntensity = fields.outputStyleIntensity;
    this._outputStylePov = fields.outputStylePov;
    this._outputStyleVerbosity = fields.outputStyleVerbosity;
    this._carriageEnabled = fields.carriageEnabled;
    this._customInstructions = chat?.custom_instructions ?? "";
    const storyState = chat?.story_state ? jsonParseOr<Record<string, unknown>>(chat.story_state, {},) : {};
    // Single chat content-language field; legacy story_state key is the
    // read-through fallback for chats written before the unified key.
    const contentLang = typeof config.contentLanguage === "string" ? config.contentLanguage : "";
    const autoLang = typeof storyState.autoTranslateLang === "string" ? storyState.autoTranslateLang : "";
    this._chatContentLanguage = contentLang || autoLang;
    this.loadActorModels(config,);
    await this.loadPromptTemplate();
    this.loadQuickReplies();
    await this.loadClassifierTags();
    Alpine.store("ui",).showChatSettings = true;
  },

  /** Load chat participants for the human-GM actor selector. */
  async loadChatParticipants() {
    const chatId = this.activeChat;
    if (!chatId) { return; }
    try {
      const res = await apiFetch(`/api/v1/chats/${chatId}/participants`,);
      if (res.ok) {
        const parsed = (await safeResponseJson(res,)) as
          | ({ actor_id: string; name: string; display_name?: string }[])
          | null;

        if (parsed === null) { throw new Error("Malformed JSON response",); }
        // Stale-response guard: the user switched chats while this fetch was in flight.
        if (this.activeChat !== chatId) { return; }
        this._chatParticipants = parsed;
      }
    } catch {
      /* ignore */
    }
  },

  async saveChatSettings() {
    log.info("saveChatSettings", { chatId: this.activeChat, },);
    if (!this.activeChat || !this._chatSettingsName.trim()) { return; }
    // A save racing the debounced fetch must not read pending as
    // no-verdict: settle the CURRENT pin verdict first (bounded;
    // failure/timeout keeps the flavor-matrix fallback).
    await flushChatPinRestriction(this,);
    if (
      chatPinTosBlocked(
        this._chatPinProvider,
        this._chatPinTosAck,
        this._chatPinServerRestriction ?? undefined,
        this._chatPinServerUses,
      )
    ) {
      this.$dispatch?.("show-toast", { type: "error", message: t("chat.pin.tosBlocked",), },);
      return;
    }

    if (this._chatPinTosAck) {
      log.info("chat pin ToS acknowledged", {
        provider: this._chatPinProvider.trim(),
        uses: this.chatPinTosUses().filter((row,) => row.verdict === "unknown").map((row,) => row.use),
      },);
    }

    try {
      const activeChatObj = this.chats.find((c,) => c.id === this.activeChat);
      const existing = activeChatObj?.gm_config
        ? jsonParseOr<GmConfig>(activeChatObj.gm_config, {},)
        : {};

      const gmConfig = buildGmConfig(existing, {
        assistantRole: this._assistantRole,
        vnEnabled: this._vnEnabled,
        vnLayout: this._vnLayout,
        vnTypewriter: this._vnTypewriter,
        vnTypewriterSpeed: this._vnTypewriterSpeed,
        vnTransition: this._vnTransition,
        vnAutoAdvance: this._vnAutoAdvance,
        vnChoicesEnabled: this._vnChoicesEnabled,
        imageScaling: this._imageScaling,
        autoAdvanceDelay: this._autoAdvanceDelay,
        dialogueBoxOpacity: this._dialogueBoxOpacity,
        portraitSize: this._portraitSize,
        splitRatio: this._splitRatio,
        avatarBubbleGap: this._avatarBubbleGap,
        gmType: this._gmType,
        gmHumanActorId: this._gmHumanActorId,
        gmEscalationThreshold: this._gmEscalationThreshold,
        gmModel: this._gmModel,
        gmProvider: this._gmProvider,
        chatPinProvider: this._chatPinProvider,
        chatPinModel: this._chatPinModel,
        gmTemperature: this._gmTemperature,
        gmMaxTokens: this._gmMaxTokens,
        assistantTemperature: this._assistantTemperature,
        assistantMaxTokens: this._assistantMaxTokens,
        responseLengthPreset: this._responseLengthPreset,
        responseLengthCustom: this._responseLengthCustom,
        outputStylePreset: this._outputStylePreset,
        outputStyleIntensity: this._outputStyleIntensity,
        outputStylePov: this._outputStylePov,
        outputStyleVerbosity: this._outputStyleVerbosity,
        carriageEnabled: this._carriageEnabled,
        contentLanguage: this._chatContentLanguage,
      }, this._actorModels,);

      const body: Record<string, unknown> = {
        name: this._chatSettingsName.trim(),
        isPaused: this._groupPaused,
        streaming: this._chatStreaming,
        thinkingVisibility: this._chatSettingsThinkingVisibility,
        outputStylePreset: this._outputStylePreset,
        customInstructions: this._customInstructions.trim() || null,
        chatPin: buildChatPin({ chatPinProvider: this._chatPinProvider, chatPinModel: this._chatPinModel, },),
      };

      // Key mechanics (mode, turnStrategy, full gmConfig) are immutable once the
      // chat is online — the backend rejects them with 409. Offline (draft) chats
      // send the full gmConfig blob. Online chats send only the presentation
      // (VN/display) subset, which the backend permits.
      if (!this._chatOnline) {
        body.mode = this._chatSettingsMode;
        body.turnStrategy = this._chatSettingsTurnStrategy;
        body.gmConfig = gmConfig;
      } else {
        body.gmConfig = presentationGmConfig(gmConfig,);
      }

      const res = await apiFetch(`/api/v1/chats/${this.activeChat}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: jsonBody(body,),
      },);

      if (!res.ok) {
        const err = await safeResponseJson(res,) as any;
        if (err === null) { throw new Error("Malformed JSON response",); }
        this.$dispatch?.("show-toast", { type: "error", message: err.error || t("toasts.failedSaveSettings",), },);
        return;
      }

      // Content language rides in gmConfig.contentLanguage (the unified key);
      // the PUT handler retires the legacy story_state.autoTranslateLang alias.

      // Output-style valves persist through the runtime gm-guidance patch so
      // clearing them works even when no genre preset is set.
      const hadStyleValves = existing.outputStyle?.pov !== undefined ||
        existing.outputStyle?.verbosity !== undefined;

      if (this._outputStylePov || this._outputStyleVerbosity || hadStyleValves) {
        const styleRes = await apiFetch(`/api/v1/chats/${this.activeChat}/gm-guidance`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({
            pov: this._outputStylePov || null,
            verbosity: this._outputStyleVerbosity || null,
          },),
        },);

        if (!styleRes.ok) {
          const err = await safeResponseJson(styleRes,) as any;
          if (err === null) { throw new Error("Malformed JSON response",); }
          this.$dispatch?.("show-toast", { type: "error", message: err.error || t("toasts.failedSaveSettings",), },);
          return;
        }
      }

      const chats = this.chats;
      const chat = chats.find((c,) => c.id === this.activeChat);
      if (chat) {
        chat.name = this._chatSettingsName.trim();
        chat.turn_strategy = this._chatSettingsTurnStrategy;
        chat.custom_instructions = this._customInstructions.trim() || null;
        setStoryPaused(chat, this._groupPaused,);
        try {
          Alpine.store("chat",).currentChat = chat;
        } catch {
          /* store not ready */
        }
      }

      this.activeChatName = this._chatSettingsName.trim();
      const titleEl = document.querySelector("#page-title",);
      if (titleEl) { titleEl.textContent = this.activeChatName; }
      Alpine.store("ui",).showChatSettings = false;
      this.setPersona();
      this.toggleImpersonation();
      this.updateVnMode();
      this.applyAvatarBubbleGap();
      this.$dispatch?.("show-toast", { type: "success", message: t("toasts.chatSettingsSaved",), },);
    } catch {
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.networkErrorSavingSettings",), },);
    }
  },
};
