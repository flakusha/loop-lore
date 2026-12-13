// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 255
import type { OutputStylePreset, } from "../../chat/output-style";
import { safeResponseJson, } from "../../utils";
import { classifierTagsActions, } from "./chat-settings/classifier-tags";
import { buildGmConfig, readGmSettings, setStoryPaused, } from "./chat-settings/gm-config";
import { presentationGmConfig, } from "./chat-settings/gm-config-presentation";
import { ownersActions, } from "./chat-settings/owners";
import { ownershipActions, } from "./chat-settings/ownership";
import { personaActions, } from "./chat-settings/persona";
import { syncVnRenderer, vnQaActions, } from "./chat-settings/vn";
import { apiFetch, } from "./htmx";
import { t, } from "./i18n";
import { jsonBody, jsonParseOr, } from "./json";
import { log as rootLog, } from "./logger";
import type { ChatState, GmConfig, } from "./types";

const log = rootLog.child({ module: "chat-settings", },);
export const chatSettings: Partial<ChatState> & ThisType<ChatState> = {
  ...ownershipActions,
  ...ownersActions,
  ...personaActions,
  ...vnQaActions,
  ...classifierTagsActions,
  _chatSettingsName: "",
  _chatSettingsMode: "story",
  _chatSettingsTurnStrategy: "round_robin",
  _chatSettingsThinkingVisibility: "hidden" as "hidden" | "collapsed" | "visible",
  _chatOnline: false,
  _selectedPersonaId: null as string | null,
  _impersonatingActorId: null as string | null,
  _assistantRole: "off",
  _gmType: "llm" as "llm" | "human" | "hybrid",
  _gmHumanActorId: "",
  _gmEscalationThreshold: 0.5,
  _gmModel: "",
  _gmProvider: "",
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
  // Response length settings
  _responseLengthPreset: "medium" as "short" | "medium" | "long" | "custom",
  _responseLengthCustom: 1000,
  // Output styling (genre/register/tone)
  _outputStylePreset: "" as "" | OutputStylePreset,
  _outputStyleIntensity: 0.5,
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
    this._gmType = fields.gmType;
    this._gmHumanActorId = fields.gmHumanActorId;
    this._gmEscalationThreshold = fields.gmEscalationThreshold;
    this._gmModel = fields.gmModel;
    this._gmProvider = fields.gmProvider;
    this._gmTemperature = fields.gmTemperature;
    this._gmMaxTokens = fields.gmMaxTokens;
    this._assistantTemperature = fields.assistantTemperature ?? null;
    this._assistantMaxTokens = fields.assistantMaxTokens ?? null;
    this._responseLengthPreset = fields.responseLengthPreset;
    this._responseLengthCustom = fields.responseLengthCustom;
    this._outputStylePreset = fields.outputStylePreset;
    this._outputStyleIntensity = fields.outputStyleIntensity;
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

  /**
   * (Re)render the active chat as a VN scene when VN mode is enabled, or tear
   * the renderer down when it is disabled. Reads the chat's persisted
   * gm_config so the renderer and the settings modal stay in sync.
   */
  updateVnMode() {
    const chat = this.chats.find((c: { id: string; world_id?: string },) => c.id === this.activeChat);
    syncVnRenderer(
      this.messages,
      chat?.gm_config,
      this._vnEnabled,
      this.activeChat ?? undefined,
      { worldId: chat?.world_id, },
    );
  },

  async saveChatSettings() {
    log.info("saveChatSettings", { chatId: this.activeChat, },);
    if (!this.activeChat || !this._chatSettingsName.trim()) { return; }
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
        gmType: this._gmType,
        gmHumanActorId: this._gmHumanActorId,
        gmEscalationThreshold: this._gmEscalationThreshold,
        gmModel: this._gmModel,
        gmProvider: this._gmProvider,
        gmTemperature: this._gmTemperature,
        gmMaxTokens: this._gmMaxTokens,
        assistantTemperature: this._assistantTemperature,
        assistantMaxTokens: this._assistantMaxTokens,
        responseLengthPreset: this._responseLengthPreset,
        responseLengthCustom: this._responseLengthCustom,
        outputStylePreset: this._outputStylePreset,
        outputStyleIntensity: this._outputStyleIntensity,
        carriageEnabled: this._carriageEnabled,
      }, this._actorModels,);

      const body: Record<string, unknown> = {
        name: this._chatSettingsName.trim(),
        isPaused: this._groupPaused,
        thinkingVisibility: this._chatSettingsThinkingVisibility,
        outputStylePreset: this._outputStylePreset,
        customInstructions: this._customInstructions.trim() || null,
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

      // DEPRECATED alias contract: the endpoint writes the unified
      // gm_config.contentLanguage key (and clears the legacy story_state
      // fallback) server-side.
      const targetLang = this._chatContentLanguage.trim();
      const translateRes = targetLang
        ? await apiFetch(`/api/v1/chats/${this.activeChat}/auto-translate`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ targetLang, },),
        },)
        : await apiFetch(`/api/v1/chats/${this.activeChat}/auto-translate`, { method: "DELETE", },);

      if (!translateRes.ok) {
        this.$dispatch?.("show-toast", { type: "error", message: t("toasts.failedSaveAutoTranslate",), },);
        return;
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
      this.$dispatch?.("show-toast", { type: "success", message: t("toasts.chatSettingsSaved",), },);
    } catch {
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.networkErrorSavingSettings",), },);
    }
  },
};
