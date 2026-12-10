// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── Chat Sections + Backgrounds + Location ──────────────────
/** */
export interface ChatLocationState {
  // ── Chat Sections (multi-location sectioning) ──────────────
  _sections: {
    id: string;
    label: string;
    description: string | null;
    location_id: string | null;
    sort_index: number;
  }[];
  _sectionsLoading: boolean;
  _sectionsOpen: boolean;
  _activeSectionId: string | null;
  _currentSectionId: string | null;
  _storyMapOpen: boolean;
  _newSectionLabel: string;
  _newSectionDesc: string;
  toggleSectionsPanel(): void;
  toggleStoryMap(): void;
  loadSections(): Promise<void>;
  createSection(): Promise<void>;
  deleteSection(sectionId: string,): Promise<void>;
  moveSection(sectionId: string, dir: -1 | 1,): Promise<void>;
  sectionLabel(sectionId: string | null,): string;
  sectionMessageCounts(): Map<string, number>;
  readonly currentSectionName: string | null;
  sectionActors(sectionId: string,): string[];
  readonly partySplit: boolean;
  trackCurrentSection(): void;
  transferToSection(sectionId: string,): Promise<void>;
  setTransitionType(type: "walk" | "teleport" | "narrative",): void;
  bulkAssignToSection(sectionId: string, fromSectionId?: string | null,): Promise<void>;
  insertNarrative(sectionId: string, text: string,): Promise<void>;
  _transitionType: "walk" | "teleport" | "narrative";
  _narrativeText: string;
  _transferFx: boolean;
  sectionDividerFor(index: number, sectionId: string | null,): {
    id: string;
    label: string;
    description: string | null;
    location_id: string | null;
    sort_index: number;
  } | null;
  jumpToSection(sectionId: string,): void;
  sectionDividerMeta(sectionId: string,): { count: number; startTime: string | null };
  formatSectionTime(iso: string | null,): string;
  assignMessageToSection(messageId: string, sectionId: string | null,): Promise<void>;

  // ── Chat Backgrounds (location sync) ────────────────────
  _background: {
    id: string;
    name: string;
    type: string;
    location_id: string | null;
    asset_id: string | null;
    config: string | null;
    priority: number;
  } | null;
  _backgrounds: {
    id: string;
    name: string;
    type: string;
    location_id: string | null;
    asset_id: string | null;
    config: string | null;
    priority: number;
  }[];
  _backgroundsLoading: boolean;
  _backgroundsOpen: boolean;
  _backgroundPrompt: string;
  _backgroundGenerating: boolean;
  toggleBackgroundPanel(): void;
  loadBackground(): Promise<void>;
  loadBackgrounds(): Promise<void>;
  setBackground(backgroundId: string,): Promise<void>;
  removeBackground(): Promise<void>;
  generateBackgroundFromPrompt(): Promise<void>;

  /** Raw-asset URL for the current chat background, or null when unset. */
  backgroundImageUrl(): string | null;

  // ── Chat Location (change / transfer / join at location) ─────
  _locations: {
    id: string;
    name: string;
    description: string | null;
    kind?: string | null;
  }[];
  _locationStates: {
    location_id: string;
    atmosphere: string | null;
    weather: string | null;
    time_of_day: string | null;
    description_override: string | null;
  }[];
  _locationsLoading: boolean;
  _locationOpen: boolean;
  _selectedLocationId: string;
  _chatWorldId: string | null;
  _chatCurrentLocationId: string | null;
  _chatRecentLocationChanged: boolean;
  _locationBusy: boolean;
  _locationFlagTimer: ReturnType<typeof setTimeout> | null;
  _scheduleRecentLocationFlagReset(): void;
  _locationJoinableChats: {
    chatId: string;
    chatName: string;
    participantCount: number;
    lastActiveAt: string | null;
  }[];
  toggleLocationPanel(): void;
  loadLocations(): Promise<void>;
  loadLocationJoinable(): Promise<void>;
  joinLocationChat(chatId: string,): Promise<void>;
  readonly selectedLocationName: string | null;
  readonly currentLocationName: string | null;
  /** Shared <option> view-model consumed by location-options.html. */
  readonly optionItems: { id: string; name: string; description: string | null }[];
  changeChatLocation(): Promise<void>;
  transferChatLocation(): Promise<void>;
  _locationWorldId(): Promise<string | null>;
  _emitLocationChanged(): void;
  readonly locationAmbience: { mood: string; accent: string; glow: string };
}
