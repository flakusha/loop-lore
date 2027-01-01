// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

//! The egui application: one focused chat screen.
//!
//! The whole client is a chat list, a transcript and a composer, bound to
//! the loop-lore v1 JSON API (see [`crate::api`]). The `htmx` frontend hands
//! control over with a browser-side transfer context (see
//! [`crate::context`]) and takes it back through the same context.

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use eframe::{App, CreationContext};
use egui::text::{CCursor, CCursorRange};
use egui::{Align, CentralPanel, Key, Layout, Modifiers, Panel, ScrollArea, TextEdit};

use crate::api::{self, ChatBackground, ChatMessage, ChatSetupTemplate, ChatSummary, CommandEntry, SentMessage};
use crate::battle::{self, BattleCardState, BattleLogCache, BattleLogState, BattlePayload};
use crate::client;
use crate::command;
use crate::context::FrontendContext;
use crate::emoji;
use crate::gallery::{self, GalleryState};
use crate::storage;
use crate::stream::{self, StreamEvent, StreamState};

// ponytail: one server grid page (200) of decoded thumbnails; add LRU with
// visible-cell pinning if long-scroll galleries re-fetch noticeably.
const GALLERY_TEXTURE_CAP: usize = api::GALLERY_PAGE_SIZE as usize;

/// Bridge key prefix for the chat-backdrop texture request.
///
/// The gallery bridge decodes any URL and echoes the caller's key back, so a
/// prefixed key keeps the backdrop out of the gallery's asset-id map.
const BACKGROUND_THUMB_PREFIX: &str = "chat-background:";

/// Convert a byte offset into a char offset (egui's caret unit).
fn char_index(text: &str, byte: usize) -> usize {
  text[..byte.min(text.len())].chars().count()
}

/// Convert a char offset into a byte offset.
fn byte_index(text: &str, chars: usize) -> usize {
  text.char_indices().nth(chars).map_or(text.len(), |(b, _)| b)
}

/// A result handed back from a spawned fetch.
///
/// Every chat-scoped variant carries the chat it was requested for: a response
/// that lands after the user switched chats is stale and must not overwrite
/// the new transcript, palette or role gate.
enum FetchEvent {
  /// Chat list page resolved.
  Chats(Result<Vec<ChatSummary>, String>),
  /// Message page resolved for `chat_id`.
  Messages {
    chat_id: String,
    result: Result<Vec<ChatMessage>, String>,
  },
  /// Send resolved for `chat_id`.
  Sent {
    chat_id: String,
    result: Result<SentMessage, String>,
  },
  /// Battle payload resolved for `battle_id` in `chat_id`.
  BattlePayload {
    chat_id: String,
    battle_id: String,
    result: Result<BattlePayload, String>,
  },
  /// Emoji registry resolved.
  EmojiRegistry(Result<Vec<(String, String)>, String>),
  /// Template list resolved.
  Templates(Result<Vec<ChatSetupTemplate>, String>),
  /// Chat creation resolved with the new chat's id.
  Created(Result<String, String>),
  /// Command list resolved for `chat_id` (`None` = no chat, so not scoped).
  CommandList {
    chat_id: Option<String>,
    result: Result<(Vec<CommandEntry>, Option<String>), String>,
  },
  /// Gallery page resolved. Carries the request's own `replace`/`filters` so a
  /// response superseded by a newer search is dropped instead of being applied
  /// under the current filters' paging; the response carries the page and the
  /// row window the server served.
  GalleryPage {
    result: Result<crate::api::GalleryPage, String>,
    replace: bool,
    filters: crate::api::GalleryFilters,
  },
  /// Asset attach resolved.
  Attach(Result<String, String>),
  /// Background resolved for `chat_id` (`Ok(None)` = unassigned).
  Background {
    chat_id: String,
    result: Result<Option<ChatBackground>, String>,
  },
}

/// One live generation stream: the chat it belongs to plus its state.
///
/// The chat id rides along so a late event from a stream the user already
/// left is discarded — the htmx consumer's `isStale()` guard.
struct StreamSession {
  chat_id: String,
  state: StreamState,
}

/// The decoded backdrop texture and the asset it belongs to.
struct BackgroundTexture {
  asset_id: String,
  handle: egui::TextureHandle,
}

/// The experimental egui frontend.
pub struct EguiApp {
  /// Where htmx lands on return plus which chat is active.
  context: FrontendContext,
  /// Chat rows from the API.
  chats: Vec<ChatSummary>,
  /// Message rows of the active chat.
  messages: Vec<ChatMessage>,
  /// Per-message collapse state for battle summary cards.
  battle_cards: BattleCardState,
  /// Per-battle lazy payload states for the active chat.
  battle_logs: BattleLogCache,
  /// Composer text.
  composer: String,
  /// One-line status line (errors surface here).
  status: String,
  /// Fetch results, appended from spawned futures.
  events: Rc<RefCell<Vec<FetchEvent>>>,
  /// Whether the first `logic` pass already kicked off the initial loads.
  started: bool,
  /// The live generation stream, if one is open for the active chat.
  stream: Option<StreamSession>,
  /// Server-owned `:shortcode:` registry, fetched once as JSON.
  emoji_registry: Vec<(String, String)>,
  /// Composer emoji autocomplete: the open query, or `None` when closed.
  emoji_query: Option<String>,
  /// Filtered `(name, emoji)` candidates for the open query.
  emoji_candidates: Vec<(String, String)>,
  /// Highlighted candidate index.
  emoji_active: usize,
  /// Composer caret in chars, as of the last frame (egui's caret unit).
  composer_caret: usize,
  /// A caret char index to apply after the next `TextEdit` show (accept).
  pending_caret: Option<usize>,
  /// Assistant command palette: registry entries + viewer role.
  commands: Vec<CommandEntry>,
  role_in_chat: Option<String>,
  /// Palette open flag — toggled by `/` in the composer.
  palette_open: bool,
  /// Current slash query (without leading `/`).
  palette_query: String,
  /// Highlighted palette index.
  palette_active: usize,
  /// Gallery grid state (rows, paging, thumbnail requests).
  gallery: GalleryState,
  /// Loaded gallery thumbnails, keyed by asset id.
  gallery_textures: HashMap<String, egui::TextureHandle>,
  /// Resolved background for the active chat.
  chat_background: Option<ChatBackground>,
  /// Decoded backdrop texture for the active background asset.
  chat_background_texture: Option<BackgroundTexture>,
  /// Next gallery search query (set when the user presses Enter).
  gallery_search: String,
  /// Gallery asset-type filter (mirrors the htmx type dropdown).
  gallery_type: String,
  /// Gallery sort order (mirrors the htmx sort dropdown).
  gallery_sort: String,
  /// Gallery tab open flag (toggled from the top bar).
  gallery_open: bool,
  /// Chat-setup templates for the create-chat picker.
  templates: Vec<ChatSetupTemplate>,
  /// New-chat form visibility.
  create_open: bool,
  /// New-chat name draft.
  new_chat_name: String,
  /// Selected template id; `None` creates a plain chat (web default).
  new_chat_template: Option<String>,
}

/// What the transcript asked for while rendering.
///
/// Applied after the scroll area: the transcript borrows `self` immutably
/// while it renders, so card and log state changes are collected here.
#[derive(Default)]
struct BattleRenderActions {
  /// Card ids whose disclosure was clicked.
  toggles: Vec<String>,
  /// Battle ids whose full log was requested.
  log_requests: Vec<String>,
}

/// Paint the chat background texture behind the transcript.
///
/// Painted first in the central panel so every widget lands on top; the
/// painter (not a widget) keeps it non-interactive. Full-panel cover matches
/// the web backdrop's `background-size: cover`.
fn paint_backdrop(ui: &egui::Ui, texture_id: egui::TextureId) {
  let rect = ui.max_rect();
  let uv = egui::Rect::from_min_max(egui::pos2(0.0, 0.0), egui::pos2(1.0, 1.0));
  // Dimmed so transcript text stays legible over bright images.
  ui.painter()
    .image(texture_id, rect, uv, egui::Color32::from_white_alpha(160));
}

/// Header tint by outcome; neutral for an ended or unknown battle.
fn outcome_color(outcome: battle::BattleOutcome) -> Option<egui::Color32> {
  match outcome {
    battle::BattleOutcome::Victory => Some(egui::Color32::from_rgb(80, 170, 80)),
    battle::BattleOutcome::Defeat => Some(egui::Color32::from_rgb(200, 80, 80)),
    battle::BattleOutcome::Ended | battle::BattleOutcome::Unknown => None,
  }
}

/// Text-parsed fallback: the deterministic lines and any trailing prose.
fn render_text_details(ui: &mut egui::Ui, card: &battle::BattleCard, emoji_registry: &[(String, String)]) {
  for line in card.summary.detail_lines() {
    ui.label(line);
  }
  if let Some(prose) = &card.prose {
    ui.label(egui::RichText::new(emoji::render_shortcodes(prose, emoji_registry)).italics());
  }
}

/// Header facts from the fetched payload: survivor/fallen names, rounds,
/// prose and the combatant roster with health.
fn render_payload(ui: &mut egui::Ui, payload: &BattlePayload, emoji_registry: &[(String, String)]) {
  if let Some(summary) = &payload.summary {
    if !summary.survivors.is_empty() {
      ui.label(format!("Survivors: {}", summary.survivors.join(", ")));
    }
    if !summary.fallen.is_empty() {
      ui.label(format!("Fallen: {}", summary.fallen.join(", ")));
    }
    if let Some(rounds) = summary.rounds.or(payload.round) {
      ui.label(format!("Rounds: {rounds}"));
    }
    if let Some(prose) = &summary.prose {
      ui.label(egui::RichText::new(emoji::render_shortcodes(prose, emoji_registry)).italics());
    }
  } else if let Some(round) = payload.round {
    ui.label(format!("Round: {round}"));
  }
  if !payload.combatants.is_empty() {
    let roster: Vec<String> = payload
      .combatants
      .iter()
      .map(|combatant| match (combatant.hp, combatant.max_hp) {
        (Some(hp), Some(max_hp)) => format!("{} {hp}/{max_hp}", combatant.name),
        (Some(hp), None) => format!("{} {hp}", combatant.name),
        _ => combatant.name.clone(),
      })
      .collect();
    ui.label(format!("Combatants: {}", roster.join(", ")));
  }
}

/// Structured log inside a bounded nested scroll, one wrapped row per entry.
fn render_log(ui: &mut egui::Ui, battle_id: &str, payload: &BattlePayload) {
  if payload.log.is_empty() {
    ui.label(egui::RichText::new("No battle log entries.").weak());
    return;
  }
  egui::ScrollArea::vertical()
    .id_salt(("battle-log", battle_id))
    .max_height(240.0)
    .show(ui, |ui| {
      for entry in &payload.log {
        ui.horizontal_wrapped(|ui| {
          if !entry.kind.is_empty() {
            ui.label(egui::RichText::new(&entry.kind).weak());
          }
          ui.label(&entry.description);
          if let Some(damage) = entry.damage {
            let (text, color) = if damage >= 0 {
              (format!("-{damage}"), egui::Color32::from_rgb(200, 80, 80))
            } else {
              // i64::MIN has no positive counterpart: unsigned_abs cannot overflow.
              (
                format!("+{}", damage.unsigned_abs()),
                egui::Color32::from_rgb(80, 170, 80),
              )
            };
            ui.label(egui::RichText::new(text).color(color).strong());
          }
          if entry.critical {
            ui.label(
              egui::RichText::new("crit")
                .color(egui::Color32::from_rgb(230, 160, 40))
                .strong(),
            );
          }
          if let Some(roll) = &entry.roll {
            ui.label(egui::RichText::new(roll.chip()).monospace().weak());
          }
        });
      }
    });
}

/// Render one transcript row.
///
/// A terminal battle message becomes a collapsible card: the headline is
/// always visible, the deterministic detail lines (or the fetched payload)
/// only when expanded. A card whose row carries a v1 battle pointer offers
/// the full log from the authorized read route. Every other message stays a
/// plain role/text row.
fn render_message(
  ui: &mut egui::Ui,
  message: &ChatMessage,
  cards: &BattleCardState,
  logs: &BattleLogCache,
  emoji_registry: &[(String, String)],
  actions: &mut BattleRenderActions,
) {
  let Some(card) = battle::parse_message(&message.content) else {
    ui.horizontal_wrapped(|ui| {
      ui.label(egui::RichText::new(&message.role).strong());
      // Bubble text renders `:shortcode:` tokens against the server
      // registry, mirroring `renderShortcodes` in the htmx client.
      ui.label(emoji::render_shortcodes(&message.content, emoji_registry));
    });
    return;
  };

  let id = battle::card_id(&message.id, &message.content);
  let expanded = cards.is_expanded(id.as_ref());
  if let Some(prefix) = &card.prefix {
    ui.horizontal_wrapped(|ui| {
      ui.label(egui::RichText::new(&message.role).strong());
      ui.label(emoji::render_shortcodes(prefix, emoji_registry));
    });
  }
  let pointer = battle::battle_pointer_from_metadata(message.metadata.as_deref());

  let mut toggled = false;
  egui::Frame::group(ui.style()).show(ui, |ui| {
    ui.horizontal_wrapped(|ui| {
      let disclosure = if expanded {
        "▾ Battle summary"
      } else {
        "▸ Battle summary"
      };
      if ui
        .button(disclosure)
        .on_hover_text("Show or hide the battle summary details")
        .clicked()
      {
        toggled = true;
      }
      let headline = egui::RichText::new(&card.summary.headline).strong();
      let headline = match outcome_color(card.summary.outcome) {
        Some(color) => headline.color(color),
        None => headline,
      };
      ui.label(headline).on_hover_text(card.summary.outcome.label());
    });
    if expanded {
      match pointer.as_deref().map(|pointer| (pointer, logs.get(pointer))) {
        Some((_, Some(BattleLogState::Loading))) => {
          ui.label(egui::RichText::new("Loading battle log…").weak());
        }
        Some((pointer, Some(BattleLogState::Loaded(payload)))) => {
          render_payload(ui, payload, emoji_registry);
          render_log(ui, pointer, payload);
        }
        Some((pointer, Some(BattleLogState::Failed(error)))) => {
          ui.horizontal_wrapped(|ui| {
            ui.label(egui::RichText::new(format!("Battle log unavailable: {error}")).weak());
            if ui
              .button("Retry")
              .on_hover_text("Fetch this battle's log again")
              .clicked()
            {
              actions.log_requests.push(pointer.to_owned());
            }
          });
          render_text_details(ui, &card, emoji_registry);
        }
        Some((pointer, _)) => {
          if ui
            .button("▸ Full battle log")
            .on_hover_text("Fetch this battle's full log and roster")
            .clicked()
          {
            actions.log_requests.push(pointer.to_owned());
          }
          render_text_details(ui, &card, emoji_registry);
        }
        None => render_text_details(ui, &card, emoji_registry),
      }
    }
  });

  if toggled {
    actions.toggles.push(id.into_owned());
  }
}

impl EguiApp {
  /// Build the app, adopting any context the htmx frontend stored.
  pub fn new(_cc: &CreationContext<'_>) -> Self {
    Self {
      context: storage::load_context(),
      chats: Vec::new(),
      messages: Vec::new(),
      battle_cards: BattleCardState::default(),
      battle_logs: BattleLogCache::default(),
      composer: String::new(),
      status: String::from("loading"),
      events: Rc::new(RefCell::new(Vec::new())),
      started: false,
      stream: None,
      emoji_registry: Vec::new(),
      emoji_query: None,
      emoji_candidates: Vec::new(),
      emoji_active: 0,
      composer_caret: 0,
      pending_caret: None,
      commands: Vec::new(),
      role_in_chat: None,
      palette_open: false,
      palette_query: String::new(),
      palette_active: 0,
      gallery: GalleryState::new(),
      gallery_textures: HashMap::new(),
      chat_background: None,
      chat_background_texture: None,
      gallery_search: String::new(),
      gallery_type: String::from("all"),
      gallery_sort: String::from("name"),
      gallery_open: false,
      templates: Vec::new(),
      create_open: false,
      new_chat_name: String::new(),
      new_chat_template: None,
    }
  }

  /// Spawn a one-shot fetch of one battle's full payload.
  fn fetch_battle_log(&mut self, battle_id: &str, ctx: &egui::Context) {
    let Some(chat_id) = self.context.active_chat_id.clone() else {
      self.battle_logs.finish(battle_id, Err(String::from("no active chat")));
      return;
    };
    let url = api::battle_read_url(battle_id);
    let events = Rc::clone(&self.events);
    let ctx = ctx.clone();
    let battle_id = battle_id.to_owned();
    client::spawn(async move {
      let result = client::get_json(&url)
        .await
        .and_then(|raw| battle::parse_battle_payload(&raw));
      events.borrow_mut().push(FetchEvent::BattlePayload {
        chat_id,
        battle_id,
        result,
      });
      ctx.request_repaint();
    });
  }

  /// Spawn a one-shot fetch of the server-owned emoji registry.
  fn reload_emoji_registry(&self, ctx: &egui::Context) {
    let events = Rc::clone(&self.events);
    let ctx = ctx.clone();
    client::spawn(async move {
      let result = client::get_json(api::emoji_registry_url())
        .await
        .and_then(|raw| api::parse_emoji_registry(&raw));
      events.borrow_mut().push(FetchEvent::EmojiRegistry(result));
      ctx.request_repaint();
    });
  }

  /// Spawn a one-shot fetch of the command registry.
  fn reload_commands(&self, ctx: &egui::Context) {
    let events = Rc::clone(&self.events);
    let ctx = ctx.clone();
    let chat_id = self.context.active_chat_id.clone();
    client::spawn(async move {
      let result = client::get_json(&api::command_list_url(chat_id.as_deref()))
        .await
        .and_then(|raw| api::parse_command_list(&raw));
      events.borrow_mut().push(FetchEvent::CommandList { chat_id, result });
      ctx.request_repaint();
    });
  }

  /// Spawn a one-shot fetch of a chat's resolved background.
  fn reload_chat_background(&self, chat_id: &str, ctx: &egui::Context) {
    let url = api::chat_background_url(chat_id);
    let events = Rc::clone(&self.events);
    let ctx = ctx.clone();
    let chat_id = chat_id.to_owned();
    client::spawn(async move {
      let result = client::get_json(&url)
        .await
        .and_then(|raw| api::parse_chat_background(&raw));
      events.borrow_mut().push(FetchEvent::Background { chat_id, result });
      ctx.request_repaint();
    });
  }

  /// Store a fetched background and request its texture when the asset changed.
  ///
  /// Reuses the gallery bridge: it fetches and decodes the image bytes in the
  /// browser, then delivers raw RGBA through the same ready queue.
  fn apply_chat_background(&mut self, background: Option<ChatBackground>) {
    // Static images only: animated/video backgrounds are out of scope.
    let asset_id = background
      .as_ref()
      .filter(|bg| bg.bg_type == "static")
      .and_then(|bg| bg.asset_id.as_deref())
      .filter(|id| !id.is_empty())
      .map(String::from);
    if self.chat_background_texture.as_ref().map(|t| t.asset_id.as_str()) != asset_id.as_deref() {
      self.chat_background_texture = None;
    }
    self.chat_background = background;
    if let Some(asset_id) = asset_id {
      if self
        .chat_background_texture
        .as_ref()
        .is_none_or(|texture| texture.asset_id != asset_id)
      {
        gallery::request_thumbnail(
          &format!("{BACKGROUND_THUMB_PREFIX}{asset_id}"),
          &api::asset_raw_url(&asset_id),
        );
      }
    }
  }

  /// Spawn a chat-list fetch.
  fn reload_chats(&mut self, ctx: &egui::Context) {
    self.status = String::from("loading chats");
    let events = Rc::clone(&self.events);
    let ctx = ctx.clone();
    client::spawn(async move {
      let result = client::get_json(&api::chats_list_url(1))
        .await
        .and_then(|raw| api::parse_chats_page(&raw));
      events.borrow_mut().push(FetchEvent::Chats(result));
      ctx.request_repaint();
    });
  }

  /// Spawn a one-shot fetch of the chat-setup template list.
  fn reload_templates(&self, ctx: &egui::Context) {
    let events = Rc::clone(&self.events);
    let ctx = ctx.clone();
    client::spawn(async move {
      let result = client::get_json(api::templates_list_url())
        .await
        .and_then(|raw| api::parse_templates_page(&raw));
      events.borrow_mut().push(FetchEvent::Templates(result));
      ctx.request_repaint();
    });
  }

  /// Create a chat with the selected template (if any), then open it.
  fn create_chat(&mut self, ctx: &egui::Context) {
    let name = self.new_chat_name.trim().to_string();
    if name.is_empty() {
      self.status = String::from("name the chat first");
      return;
    }
    self.status = String::from("creating chat");
    let body = api::create_chat_body(&name, self.new_chat_template.as_deref());
    let events = Rc::clone(&self.events);
    let ctx = ctx.clone();
    client::spawn(async move {
      let result = client::post_json(api::create_chat_url(), &body)
        .await
        .and_then(|raw| api::parse_created_chat(&raw));
      events.borrow_mut().push(FetchEvent::Created(result));
      ctx.request_repaint();
    });
  }

  /// Switch the active chat, persisting it for the htmx hand-back.
  fn open_chat(&mut self, chat_id: &str, ctx: &egui::Context) {
    self.close_stream();
    self.context.active_chat_id = Some(chat_id.to_string());
    storage::save_context(&self.context);
    self.status = String::from("loading messages");
    self.messages.clear();
    // Collapse state is per message id: a new chat starts collapsed.
    self.battle_cards.clear();
    // Fetched battle payloads are chat-scoped too.
    self.battle_logs.clear();
    // `roleInChat` is per chat: without this the palette keeps gating on the
    // previous chat's role.
    self.reload_commands(ctx);
    // The backdrop is chat-scoped too: drop the previous chat's image while
    // the new chat's background resolves.
    self.chat_background = None;
    self.chat_background_texture = None;
    self.reload_chat_background(chat_id, ctx);
    self.fetch_messages(chat_id, ctx);
  }

  /// Spawn a message-page fetch for `chat_id`.
  ///
  /// The endpoint pages oldest-first, so page 1 is the START of the chat: a
  /// transcript longer than one page would open on its first rows forever.
  /// The first read learns `pagination.totalPages` and a longer chat is
  /// re-read at its LAST page — the same two-step the TUI does
  /// (`src/tui/chat/api.ts`).
  fn fetch_messages(&self, chat_id: &str, ctx: &egui::Context) {
    /// Read the NEWEST page of `chat_id`'s transcript.
    async fn newest_page(chat_id: &str) -> Result<Vec<ChatMessage>, String> {
      let first_url = api::messages_url(chat_id, 1);
      let first = api::parse_messages_page(&client::get_json(&first_url).await?)?;
      if first.total_pages <= 1 {
        return Ok(first.messages);
      }
      let last_url = api::messages_url(chat_id, first.total_pages);
      Ok(api::parse_messages_page(&client::get_json(&last_url).await?)?.messages)
    }

    let events = Rc::clone(&self.events);
    let ctx = ctx.clone();
    let chat_id = chat_id.to_string();
    client::spawn(async move {
      let result = newest_page(&chat_id).await;
      events.borrow_mut().push(FetchEvent::Messages { chat_id, result });
      ctx.request_repaint();
    });
  }

  /// Send the composer text to the active chat.
  fn send(&mut self, ctx: &egui::Context) {
    let content = self.composer.trim().to_string();
    let Some(chat_id) = self.context.active_chat_id.clone() else {
      self.status = String::from("pick a chat first");
      return;
    };
    if content.is_empty() {
      return;
    }
    let url = api::send_message_url(&chat_id);
    let body = api::send_message_body(&content);
    self.composer.clear();
    self.status = String::from("sending");
    let events = Rc::clone(&self.events);
    let ctx = ctx.clone();
    let sent_chat_id = chat_id.clone();
    client::spawn(async move {
      let result = client::post_json(&url, &body)
        .await
        .and_then(|raw| api::parse_sent_message(&raw));
      events.borrow_mut().push(FetchEvent::Sent {
        chat_id: sent_chat_id,
        result,
      });
      ctx.request_repaint();
    });
    // htmx parity: the stream is connected when a generation is STARTED
    // (`sendWithPreferredMode` -> `connectGenerationSSE`), not on chat entry
    // — a chat with no running generation would only ever see the server's
    // "No active generation" terminal error.
    stream::open_stream(&chat_id);
    self.stream = Some(StreamSession {
      chat_id,
      state: StreamState::default(),
    });
  }

  /// Close the live stream (bridge teardown) and forget its state.
  fn close_stream(&mut self) {
    if let Some(session) = self.stream.take() {
      stream::close_stream(&session.chat_id);
    }
  }

  /// Recompute the composer emoji popover from the caret position.
  ///
  /// Mirrors `handleEmojiInput`: a `:query` token ending at the caret opens
  /// the popover with the filtered registry; anything else closes it.
  fn sync_emoji_popover(&mut self) {
    let caret_byte = byte_index(&self.composer, self.composer_caret);
    match emoji::extract_query(&self.composer[..caret_byte]) {
      Some(query) => {
        let names = emoji::filter_candidates(&query, &self.emoji_registry);
        self.emoji_candidates = names
          .into_iter()
          .map(|name| {
            let glyph = self
              .emoji_registry
              .iter()
              .find(|(n, _)| *n == name)
              .map_or_else(String::new, |(_, e)| e.clone());
            (name, glyph)
          })
          .collect();
        // Only a CHANGED query resets the highlight: this runs every frame,
        // and resetting unconditionally would undo the arrow keys.
        if self.emoji_query.as_deref() != Some(query.as_str()) {
          self.emoji_active = 0;
        }
        self.emoji_query = Some(query);
      }
      None => self.close_emoji_popover(),
    }
  }

  /// Close the popover and forget its state.
  fn close_emoji_popover(&mut self) {
    self.emoji_query = None;
    self.emoji_candidates.clear();
    self.emoji_active = 0;
  }

  /// Insert the highlighted candidate, mirroring `selectEmojiCandidate`.
  fn accept_emoji(&mut self) {
    let Some((name, _)) = self.emoji_candidates.get(self.emoji_active).cloned() else {
      return;
    };
    let caret_byte = byte_index(&self.composer, self.composer_caret);
    let Some((new_text, new_caret_byte)) = emoji::insert_candidate(&self.composer, caret_byte, &name) else {
      return;
    };
    // The popover is recomputed from the caret at the end of the frame, so
    // the caret must move with the text — otherwise the just-closed popover
    // re-opens once against the old position.
    self.composer_caret = char_index(&new_text, new_caret_byte);
    self.pending_caret = Some(self.composer_caret);
    self.composer = new_text;
    self.close_emoji_popover();
  }

  /// Commands visible to the current viewer (role-gated, display-only).
  fn visible_commands(&self) -> Vec<String> {
    let role = self.role_in_chat.as_deref();
    self
      .commands
      .iter()
      .filter(|c| command::satisfies_role(role, c.required_role.as_deref()))
      .map(|c| c.name.clone())
      .collect()
  }

  /// Filter visible commands by the current palette query.
  fn filtered_commands(&self) -> Vec<String> {
    let visible = self.visible_commands();
    let refs: Vec<&str> = visible.iter().map(String::as_str).collect();
    command::filter_commands(&refs, &self.palette_query)
      .into_iter()
      .map(String::from)
      .collect()
  }

  /// Accept a palette command: insert `/${name} ` into the composer.
  fn accept_command(&mut self, name: &str) {
    self.composer = command::insert_command(&self.composer, name);
    self.composer_caret = self.composer.chars().count();
    self.pending_caret = Some(self.composer_caret);
    self.close_palette();
  }

  /// Close the palette and forget its state.
  fn close_palette(&mut self) {
    self.palette_open = false;
    self.palette_query.clear();
    self.palette_active = 0;
  }

  /// Open the palette when the composer starts with `/`.
  fn sync_palette(&mut self) {
    if self.composer.starts_with('/') && !self.composer.contains(' ') {
      let query = self.composer[1..].to_lowercase();
      if !self.palette_open || self.palette_query != query {
        self.palette_query = query;
        self.palette_active = 0;
      }
      self.palette_open = true;
    } else {
      self.palette_open = false;
    }
  }

  /// Apply every fetch result queued since the last frame.
  fn drain_events(&mut self, ctx: &egui::Context) {
    let drained: Vec<FetchEvent> = self.events.borrow_mut().drain(..).collect();
    let active = self.context.active_chat_id.clone();
    for event in drained {
      match event {
        FetchEvent::Chats(Ok(chats)) => {
          self.chats = chats;
          self.status = String::from("chats loaded");
        }
        FetchEvent::Chats(Err(e)) => self.status = format!("chat list failed: {e}"),
        FetchEvent::Messages { chat_id, result } => {
          if Some(&chat_id) != active.as_ref() {
            continue;
          }
          match result {
            Ok(messages) => {
              self.messages = messages;
              self.status = String::from("ready");
            }
            Err(e) => self.status = format!("messages failed: {e}"),
          }
        }
        FetchEvent::Sent { chat_id, result } => {
          if Some(&chat_id) != active.as_ref() {
            continue;
          }
          match result {
            Ok(sent) => {
              if let Some(message) = sent.message {
                self.messages.push(message);
              }
              if let Some(assistant) = sent.assistant {
                self.messages.push(assistant);
              }
              self.status = String::from("ready");
            }
            Err(e) => self.status = format!("send failed: {e}"),
          }
        }
        FetchEvent::BattlePayload {
          chat_id,
          battle_id,
          result,
        } => {
          if Some(&chat_id) != active.as_ref() {
            continue;
          }
          self.battle_logs.finish(&battle_id, result);
        }
        // The registry is a best-effort asset: without it bubbles show raw
        // `:shortcode:` text and the popup stays empty — never a hard error.
        FetchEvent::EmojiRegistry(Ok(registry)) => self.emoji_registry = registry,
        FetchEvent::EmojiRegistry(Err(_)) => {}
        FetchEvent::Templates(Ok(templates)) => {
          // Prune a selection whose template vanished between loads: posting
          // a stale id would 404, and the picker already shows "None".
          if let Some(selected) = self.new_chat_template.as_deref() {
            if !templates.iter().any(|template| template.id == selected) {
              self.new_chat_template = None;
            }
          }
          self.templates = templates;
        }
        FetchEvent::Templates(Err(e)) => self.status = format!("templates failed: {e}"),
        FetchEvent::Created(Err(e)) => self.status = format!("create failed: {e}"),
        FetchEvent::Created(Ok(id)) => {
          self.create_open = false;
          self.new_chat_name.clear();
          self.new_chat_template = None;
          self.status = String::from("chat created");
          self.reload_chats(ctx);
          self.open_chat(&id, ctx);
        }
        FetchEvent::CommandList { chat_id, result } => {
          if chat_id != active {
            continue;
          }
          if let Ok((commands, role)) = result {
            self.commands = commands;
            self.role_in_chat = role;
          }
        }
        FetchEvent::GalleryPage {
          result,
          replace,
          filters,
        } => {
          // A newer search already reset the grid: this response is stale.
          if filters != self.gallery.filters {
            continue;
          }
          match result {
            Ok(page) => {
              self.gallery.apply_gallery_page(page, replace);
              self.status = String::from("gallery loaded");
            }
            Err(e) => {
              self.gallery.apply_error(format!("gallery failed: {e}"));
              self.status = format!("gallery failed: {e}");
            }
          }
        }
        FetchEvent::Attach(Ok(_)) => self.status = String::from("attached"),
        FetchEvent::Attach(Err(e)) => self.status = format!("attach failed: {e}"),
        FetchEvent::Background { chat_id, result } => {
          if Some(&chat_id) != active.as_ref() {
            continue;
          }
          // Best-effort like the emoji registry: a failed fetch keeps the
          // current backdrop instead of surfacing a hard error.
          if let Ok(background) = result {
            self.apply_chat_background(background);
          }
        }
      }
    }
  }

  /// Spawn a gallery grid page fetch. `page` is 1-based.
  fn reload_gallery(&mut self, page: u32, replace: bool, ctx: &egui::Context) {
    if replace {
      self.gallery.set_filters(api::GalleryFilters {
        query: self.gallery_search.clone(),
        asset_type: self.gallery_type.clone(),
        tag: String::new(),
        sort: self.gallery_sort.clone(),
      });
    }
    let filters = self.gallery.filters.clone();
    self.gallery.loading = true;
    self.status = String::from("loading gallery");
    let events = Rc::clone(&self.events);
    let ctx = ctx.clone();
    client::spawn(async move {
      let url = api::gallery_grid_url(page, &filters);
      let result = client::get_json(&url)
        .await
        .and_then(|raw| api::parse_gallery_page(&raw, page));
      events.borrow_mut().push(FetchEvent::GalleryPage {
        result,
        replace,
        filters,
      });
      ctx.request_repaint();
    });
  }

  /// Ask the bridge to open the file picker and upload the chosen file.
  fn upload_asset(&mut self) {
    self.status = String::from("uploading");
    gallery::upload_asset();
  }

  /// Attach `asset_id` to the active chat over the crate's own POST client —
  /// the same seam `send_message` uses, so cookies and CSRF are handled once.
  fn attach_asset(&mut self, asset_id: String, ctx: &egui::Context) {
    let Some(chat_id) = self.context.active_chat_id.clone() else {
      self.status = String::from("pick a chat first");
      return;
    };
    self.status = String::from("attaching");
    let url = api::gallery_attach_url(&asset_id);
    let body = api::gallery_attach_body(&chat_id);
    let events = Rc::clone(&self.events);
    let ctx = ctx.clone();
    client::spawn(async move {
      let result = client::post_json(&url, &body).await.map(|_| asset_id);
      events.borrow_mut().push(FetchEvent::Attach(result));
      ctx.request_repaint();
    });
  }

  /// Render the gallery panel: search bar, upload button, and asset grid.
  fn render_gallery(&mut self, ui: &mut egui::Ui) {
    let ctx = ui.ctx().clone();

    // Search bar + type/sort dropdowns (mirrors the htmx filter bar) + upload.
    let mut refetch = false;
    ui.horizontal(|ui| {
      let search = TextEdit::singleline(&mut self.gallery_search)
        .id_salt("gallery-search")
        .hint_text("Search assets")
        .desired_width(ui.available_width() - 320.0)
        .show(ui);
      if search.response.lost_focus() && ui.input(|i| i.key_pressed(egui::Key::Enter)) {
        refetch = true;
      }
      egui::ComboBox::from_id_salt("gallery-type")
        .selected_text(self.gallery_type.as_str())
        .show_ui(ui, |ui| {
          for option in ["all", "image", "audio", "video"] {
            if ui
              .selectable_value(&mut self.gallery_type, option.to_string(), option)
              .clicked()
            {
              refetch = true;
            }
          }
        });
      egui::ComboBox::from_id_salt("gallery-sort")
        .selected_text(self.gallery_sort.as_str())
        .show_ui(ui, |ui| {
          for option in ["name", "newest", "oldest"] {
            if ui
              .selectable_value(&mut self.gallery_sort, option.to_string(), option)
              .clicked()
            {
              refetch = true;
            }
          }
        });
      if ui.button("Upload").clicked() {
        self.upload_asset();
      }
    });
    if refetch {
      self.reload_gallery(1, true, &ctx);
    }

    if let Some(error) = self.gallery.error.clone() {
      ui.colored_label(egui::Color32::RED, &error);
    }
    if self.gallery.loading && self.gallery.cells.is_empty() {
      ui.spinner();
      ui.label("loading...");
      return;
    }
    if self.gallery.cells.is_empty() {
      ui.label("No assets yet");
      return;
    }

    // Asset grid: 4 columns, thumbnails with filename + attach button.
    let cell_size = 160.0;
    let cols = 4;
    let mut attach_clicked: Option<String> = None;
    egui::Grid::new("gallery-grid")
      .spacing([8.0, 8.0])
      .min_col_width(cell_size)
      .show(ui, |ui| {
        let mut col = 0;
        for cell in &self.gallery.cells {
          ui.vertical(|ui| {
            ui.set_min_size([cell_size, cell_size + 40.0].into());

            // Thumbnail or placeholder.
            if let Some(texture) = self.gallery_textures.get(&cell.asset.id) {
              let img = egui::Image::new(texture).fit_to_exact_size(egui::vec2(cell_size, cell_size));
              ui.add(img);
            } else {
              let (rect, _) = ui.allocate_exact_size(egui::vec2(cell_size, cell_size), egui::Sense::hover());
              ui.painter().rect_stroke(
                rect,
                4.0,
                egui::Stroke::new(1.0, egui::Color32::GRAY),
                egui::StrokeKind::Outside,
              );
              if cell.thumb_failed {
                ui.label("[failed]");
              } else {
                ui.spinner();
              }
            }

            // Filename (truncated on a char boundary, never a byte index).
            ui.label(egui::RichText::new(gallery::ellipsize(&cell.asset.filename, 20)).small());

            // Attach button.
            if ui.button("Attach").clicked() {
              attach_clicked = Some(cell.asset.id.clone());
            }
          });

          col += 1;
          if col >= cols {
            col = 0;
            ui.end_row();
          }
        }
        if col != 0 {
          ui.end_row();
        }
      });
    if let Some(asset_id) = attach_clicked {
      self.attach_asset(asset_id, &ctx);
    }

    // Load more.
    if self.gallery.has_more && !self.gallery.loading {
      ui.horizontal(|ui| {
        if ui.button("Load more").clicked() {
          self.reload_gallery(self.gallery.page + 1, false, &ctx);
        }
      });
    }
  }

  /// Keep the decoded-thumbnail cache bounded, dropping an offscreen cell first.
  fn evict_gallery_texture(&mut self) {
    if self.gallery_textures.len() < GALLERY_TEXTURE_CAP {
      return;
    }
    let victim = self
      .gallery_textures
      .keys()
      .find(|id| !self.gallery.cells.iter().any(|c| &c.asset.id == *id))
      .or_else(|| self.gallery_textures.keys().next())
      .cloned();
    if let Some(id) = victim {
      self.gallery_textures.remove(&id);
      // Let the cell request its thumbnail again if it is still visible.
      if let Some(cell) = self.gallery.cells.iter_mut().find(|c| c.asset.id == id) {
        cell.has_thumb = false;
        cell.thumb_requested = false;
      }
    }
  }

  /// Drain thumbnail requests to the bridge and ready/failed uploads back.
  fn drain_gallery_bridge(&mut self, ctx: &egui::Context) {
    // Pending thumbnails -> bridge. `drain_pending_thumbs` marks each cell
    // as requested so the next `enqueue_missing_thumbs` skips it.
    if self.gallery_open {
      self.gallery.enqueue_missing_thumbs();
    }
    for request in self.gallery.drain_pending_thumbs() {
      gallery::request_thumbnail(&request.asset_id, &request.url);
    }
    // Ready thumbnails -> texture cache.
    for pixels in gallery::drain_thumb_ready() {
      let expected = pixels.width as usize * pixels.height as usize * 4;
      // Dimensions and byte length come from the bridge; a mismatch means a
      // truncated or mis-decoded buffer, which egui would read out of bounds.
      let valid = pixels.width > 0 && pixels.height > 0 && pixels.rgba.len() == expected;
      // Own the stripped key so no borrow of `pixels` survives into the
      // background assignment below.
      let background_asset = pixels
        .asset_id
        .strip_prefix(BACKGROUND_THUMB_PREFIX)
        .map(str::to_string);
      if let Some(asset_id) = background_asset {
        // Ignore a decode that finished after the chat's background changed.
        let current_id = self
          .chat_background
          .as_ref()
          .filter(|bg| bg.bg_type == "static")
          .filter(|bg| bg.asset_id.as_deref() == Some(asset_id.as_str()))
          .map(|bg| bg.id.clone());
        if valid {
          if let Some(background_id) = current_id {
            let image =
              egui::ColorImage::from_rgba_unmultiplied([pixels.width as usize, pixels.height as usize], &pixels.rgba);
            let handle = ctx.load_texture(
              format!("{BACKGROUND_THUMB_PREFIX}{background_id}:{asset_id}"),
              image,
              egui::TextureOptions::default(),
            );
            self.chat_background_texture = Some(BackgroundTexture { asset_id, handle });
          }
        }
        continue;
      }
      if valid {
        let image =
          egui::ColorImage::from_rgba_unmultiplied([pixels.width as usize, pixels.height as usize], &pixels.rgba);
        self.evict_gallery_texture();
        let handle = ctx.load_texture(
          format!("gallery:{}", pixels.asset_id),
          image,
          egui::TextureOptions::default(),
        );
        self.gallery_textures.insert(pixels.asset_id.clone(), handle);
        self.gallery.apply_thumb(&pixels.asset_id);
      } else {
        self.gallery.apply_thumb_failed(&pixels.asset_id);
      }
    }
    for asset_id in gallery::drain_thumb_failed() {
      self.gallery.apply_thumb_failed(&asset_id);
    }
    // Upload completion.
    for asset_id in gallery::drain_uploaded() {
      if asset_id.is_empty() {
        self.status = String::from("upload failed");
      } else {
        self.status = String::from("uploaded");
        self.reload_gallery(self.gallery.page, true, ctx);
      }
    }
  }

  /// Apply every stream event queued by the bridge since the last frame.
  fn drain_stream_events(&mut self, ctx: &egui::Context) {
    for (chat_id, event) in stream::drain_stream_events() {
      // Stale guard: an event for a chat that is no longer active is dropped,
      // mirroring the htmx consumer's `isStale()`.
      let Some(session) = self.stream.as_mut() else { continue };
      if session.chat_id != chat_id {
        continue;
      }
      session.state.apply(&event);
      let error_message = session.state.error.clone();
      let terminal = session.state.is_terminal();

      match &event {
        StreamEvent::Update(_) => self.status = String::from("streaming"),
        StreamEvent::ToolCall(_) => {}
        StreamEvent::Done => {
          self.status = String::from("ready");
          // htmx reloads the message list on stream-done: the stored
          // messages are authoritative again.
          if let Some(chat_id) = self.context.active_chat_id.clone() {
            self.fetch_messages(&chat_id, ctx);
            // A turn can move the chat's location; the server auto-syncs the
            // background assignment on that change, so re-read it here.
            self.reload_chat_background(&chat_id, ctx);
          }
        }
        StreamEvent::Error(_) => {
          if let Some(message) = error_message {
            self.status = format!("stream error: {message}");
          }
        }
      }
      if terminal {
        // The server closed the stream; without this the browser would
        // reconnect and replay the whole buffer (htmx `_cleanupSSE`).
        self.close_stream();
      }
    }
  }
}

impl App for EguiApp {
  fn logic(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
    self.drain_events(ctx);
    self.drain_stream_events(ctx);
    // Always drain: the same bridge delivers the chat backdrop while the
    // gallery tab is closed.
    self.drain_gallery_bridge(ctx);
    if !self.started {
      self.started = true;
      self.reload_chats(ctx);
      self.reload_emoji_registry(ctx);
      // With an active chat `open_chat` owns the command fetch (it is
      // chat-scoped); only the no-chat case needs one here.
      match self.context.active_chat_id.clone() {
        Some(id) => self.open_chat(&id, ctx),
        None => self.reload_commands(ctx),
      }
    }
  }

  fn ui(&mut self, ui: &mut egui::Ui, _frame: &mut eframe::Frame) {
    let ctx = ui.ctx().clone();

    Panel::top("bar").show(ui, |ui| {
      ui.horizontal(|ui| {
        if ui.button("Back to htmx").clicked() {
          // Teardown symmetry with htmx `_cleanupSSE`: the stream dies with
          // the client that owns it.
          self.close_stream();
          storage::save_context(&self.context);
          storage::assign_location(&self.context.return_to);
        }
        ui.separator();
        if ui.selectable_label(!self.gallery_open, "Chat").clicked() {
          self.gallery_open = false;
        }
        if ui.selectable_label(self.gallery_open, "Gallery").clicked() {
          self.gallery_open = true;
          if self.gallery.cells.is_empty() && !self.gallery.loading {
            self.reload_gallery(1, true, &ctx);
          }
        }
        ui.separator();
        ui.label(&self.status);
      });
    });

    let mut toggle_create = false;
    let mut do_create = false;
    Panel::left("chats").resizable(true).default_size(200.0).show(ui, |ui| {
      ui.horizontal(|ui| {
        ui.heading("Chats");
        if ui.button("+ New").clicked() {
          toggle_create = true;
        }
      });
      if self.create_open {
        ui.add(
          TextEdit::singleline(&mut self.new_chat_name)
            .id_salt("new-chat-name")
            .hint_text("Chat name"),
        );
        // Owned up front: the picker closure below borrows the selection
        // mutably, so it cannot also borrow `self.templates`.
        let options: Vec<(String, String)> = self
          .templates
          .iter()
          .map(|template| (template.id.clone(), template.label()))
          .collect();
        let selected_label = self
          .new_chat_template
          .as_ref()
          .and_then(|id| options.iter().find(|(option_id, _)| option_id == id))
          .map_or_else(|| String::from("None"), |(_, label)| label.clone());
        egui::ComboBox::from_id_salt("new-chat-template")
          .selected_text(selected_label)
          .show_ui(ui, |ui| {
            let _ = ui.selectable_value(&mut self.new_chat_template, None, "None");
            for (id, label) in &options {
              let _ = ui.selectable_value(&mut self.new_chat_template, Some(id.clone()), label);
            }
          });
        if ui.button("Create").clicked() {
          do_create = true;
        }
      }
      let mut clicked = None;
      ScrollArea::vertical().show(ui, |ui| {
        for chat in &self.chats {
          let selected = self.context.active_chat_id.as_deref() == Some(chat.id.as_str());
          if ui.selectable_label(selected, chat.label()).clicked() {
            clicked = Some(chat.id.clone());
          }
        }
      });
      if let Some(id) = clicked {
        self.open_chat(&id, &ctx);
      }
    });
    if toggle_create {
      self.create_open = !self.create_open;
      // Lazy load: one extra GET only when the form is ever opened.
      if self.create_open && self.templates.is_empty() {
        self.reload_templates(&ctx);
      }
    }
    if do_create {
      self.create_chat(&ctx);
    }

    // Copy the texture id so the closure paints without borrowing `self`
    // across its later mutable calls.
    let chat_backdrop = self.chat_background_texture.as_ref().map(|texture| texture.handle.id());
    CentralPanel::default().show(ui, |ui| {
      if self.gallery_open {
        self.render_gallery(ui);
        return;
      }
      if let Some(texture_id) = chat_backdrop {
        paint_backdrop(ui, texture_id);
      }
      // Card and log changes are applied after the scroll area: the
      // transcript borrows `self` immutably while it renders.
      let mut battle_actions = BattleRenderActions::default();
      ScrollArea::vertical().stick_to_bottom(true).show(ui, |ui| {
        for message in &self.messages {
          render_message(
            ui,
            message,
            &self.battle_cards,
            &self.battle_logs,
            &self.emoji_registry,
            &mut battle_actions,
          );
        }
        if let Some(session) = &self.stream {
          ui.horizontal_wrapped(|ui| {
            ui.label(egui::RichText::new("assistant").strong());
            ui.label(&session.state.text);
          });
          for call in &session.state.tool_calls {
            ui.horizontal_wrapped(|ui| {
              ui.label(egui::RichText::new("tool").italics());
              ui.label(call);
            });
          }
        }
      });
      for id in battle_actions.toggles {
        self.battle_cards.toggle(&id);
      }
      for battle_id in battle_actions.log_requests {
        // A Retry click arrives here as a request; only a failed entry is reset.
        self.battle_logs.retry(&battle_id);
        if self.battle_logs.begin(&battle_id) {
          self.fetch_battle_log(&battle_id, ui.ctx());
        }
      }
      ui.with_layout(Layout::bottom_up(Align::Center), |ui| {
        // Keyboard first: palette and popover must swallow Tab/Enter/Escape/arrows
        // before the TextEdit can act on them (Enter would send the message).
        let mut clicked: Option<usize> = None;
        if self.palette_open {
          let visible = self.filtered_commands();
          let count = visible.len();
          // The query may have changed since `palette_active` was set; keep it
          // in bounds so the accept index below never panics.
          if self.palette_active >= count {
            self.palette_active = 0;
          }
          // Mirrors the Alpine `handleComposerEnter`: Enter/Tab accept only
          // when there is a match; with an empty list Enter falls through and
          // sends the message. Escape and arrows always act while open.
          let (down, up, tab, enter, escape) = ui.input_mut(|i| {
            let down = i.consume_key(Modifiers::NONE, Key::ArrowDown);
            let up = i.consume_key(Modifiers::NONE, Key::ArrowUp);
            let tab = count > 0 && i.consume_key(Modifiers::NONE, Key::Tab);
            let enter = count > 0 && i.consume_key(Modifiers::NONE, Key::Enter);
            let escape = i.consume_key(Modifiers::NONE, Key::Escape);
            (down, up, tab, enter, escape)
          });
          if down && count > 0 {
            self.palette_active = (self.palette_active + 1) % count;
          } else if up && count > 0 {
            self.palette_active = (self.palette_active + count - 1) % count;
          } else if tab || enter {
            let name = visible[self.palette_active].clone();
            self.accept_command(&name);
          } else if escape {
            self.close_palette();
          }
        }
        if self.emoji_query.is_some() && !self.emoji_candidates.is_empty() {
          let (down, up, tab, enter, escape) = ui.input_mut(|i| {
            (
              i.consume_key(Modifiers::NONE, Key::ArrowDown),
              i.consume_key(Modifiers::NONE, Key::ArrowUp),
              i.consume_key(Modifiers::NONE, Key::Tab),
              i.consume_key(Modifiers::NONE, Key::Enter),
              i.consume_key(Modifiers::NONE, Key::Escape),
            )
          });
          let count = self.emoji_candidates.len();
          if down {
            self.emoji_active = (self.emoji_active + 1) % count;
          } else if up {
            self.emoji_active = (self.emoji_active + count - 1) % count;
          } else if tab || enter {
            self.accept_emoji();
          } else if escape {
            self.close_emoji_popover();
          }
        }

        let mut output = TextEdit::singleline(&mut self.composer)
          .id_salt("composer")
          .hint_text("Message")
          .desired_width(f32::INFINITY)
          .show(ui);

        // Track the caret every frame; an accept overrides it (egui's stored
        // caret is stale for one frame after the text is replaced, and the
        // popover must not re-open against the old position).
        if let Some(range) = output.cursor_range {
          self.composer_caret = usize::from(range.primary.index);
        }
        if let Some(caret) = self.pending_caret.take() {
          self.composer_caret = caret;
          output
            .state
            .cursor
            .set_char_range(Some(CCursorRange::one(CCursor::new(caret))));
          output.state.store(ui.ctx(), output.response.id);
          ui.ctx().memory_mut(|m| m.request_focus(output.response.id));
        }

        // Recompute the popover from the caret BEFORE drawing it: the state
        // must reflect this frame's text, and egui does not repaint without
        // input, so a one-frame lag would never be drawn.
        self.sync_emoji_popover();
        self.sync_palette();

        let mut palette_clicked: Option<usize> = None;
        if self.palette_open {
          let filtered = self.filtered_commands();
          if filtered.is_empty() {
            ui.label(egui::RichText::new("no matching commands").italics());
          } else {
            if self.palette_active >= filtered.len() {
              self.palette_active = 0;
            }
            for (index, name) in filtered.iter().enumerate() {
              if ui
                .selectable_label(index == self.palette_active, format!("/{name}"))
                .clicked()
              {
                palette_clicked = Some(index);
              }
            }
          }
        }
        if let Some(index) = palette_clicked {
          self.palette_active = index;
          if let Some(name) = self.filtered_commands().get(index).cloned() {
            self.accept_command(&name);
          }
        }

        if self.emoji_query.is_some() && !self.emoji_candidates.is_empty() {
          let candidates = self.emoji_candidates.clone();
          // ponytail: labels directly, no wrapper — bottom_up + scope/vertical
          // don't allocate space. Add when we need a real popup overlay.
          for (index, (name, glyph)) in candidates.iter().enumerate() {
            let label = format!("{glyph}  :{name}:");
            if ui.selectable_label(index == self.emoji_active, label).clicked() {
              clicked = Some(index);
            }
          }
        }
        if let Some(index) = clicked {
          self.emoji_active = index;
          self.accept_emoji();
        }

        let send =
          ui.button("Send").clicked() || (output.response.lost_focus() && ui.input(|i| i.key_pressed(Key::Enter)));
        if send {
          self.send(&ctx);
        }
      });
    });
  }
}
