// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

//! Battle end-summary parsing for the egui transcript.
//!
//! # Parity boundary
//!
//! The egui client receives only chat message rows (`ChatMessage`:
//! `id/role/content/created_at`) from `/api/v1`. The server's battle panel
//! payload (`BattleSummary` in `src/rpg/service/battles/summary.ts`) is an
//! action response: it carries the structured winner, survivor/fallen name
//! lists, the battle log and optional LLM prose, and it never reaches this
//! client as a message row. What egui does receive is the terminal summary
//! text the server appends to an attack narration
//! (`src/rpg/service/battles/actions.ts`):
//!
//! ```text
//! **Combat over - the party win!**
//! Rounds: 3 - Combatants: 4 - Survivors: 1
//! Fallen: Ogre
//! ```
//!
//! So this module parses exactly that deterministic block out of message
//! content. It never invents survivor names, log entries or prose: survivor
//! *names* and the full battle log are not available to egui, and the
//! optional prose only appears here if the server ever appends it to the
//! message (today it is served in the panel payload only). Anything that
//! does not match stays plain text.
//!
//! A battle-shaped command message can also carry a versioned pointer in
//! `messages.metadata` (`{ "battle": { "id": "...", "v": 1 } }`). The pointer
//! is only an opaque id: `battle_pointer_from_metadata` extracts it and
//! `parse_battle_payload` parses the payload lazily fetched from the
//! authorized read route `GET /api/v1/battle/:id`.

use std::borrow::Cow;
use std::collections::HashSet;

/// Which side the deterministic headline reports.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum BattleOutcome {
  /// `the party win!`
  Victory,
  /// `the enemies win!`
  Defeat,
  /// `Battle ended.` (abandoned or otherwise unfinished).
  Ended,
  /// A `Combat over` headline naming no known side.
  #[default]
  Unknown,
}

impl BattleOutcome {
  /// Short human label for the outcome.
  #[must_use]
  pub fn label(self) -> &'static str {
    match self {
      Self::Victory => "Victory",
      Self::Defeat => "Defeat",
      Self::Ended => "Battle ended",
      Self::Unknown => "Battle over",
    }
  }
}

/// The deterministic end-of-battle summary parsed from a message.
///
/// Every field except the headline is optional: a partial or malformed
/// summary still produces a card, with what was readable filled in and the
/// rest preserved verbatim in [`Self::unparsed`].
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct BattleSummary {
  /// Headline text without the `**` emphasis markers.
  pub headline: String,
  /// Inferred outcome.
  pub outcome: BattleOutcome,
  /// `Rounds:` count.
  pub rounds: Option<u32>,
  /// `Combatants:` count.
  pub combatants: Option<u32>,
  /// `Survivors:` count (the server sends the count, never the names).
  pub survivors: Option<u32>,
  /// `Fallen:` names, in the order the server listed them.
  pub fallen: Vec<String>,
  /// Detail lines that looked like summary fields but could not be parsed.
  pub unparsed: Vec<String>,
}

impl BattleSummary {
  /// Every detail line available from the message, deterministically ordered.
  ///
  /// The headline is excluded: it is the card header. Unknown-but-summary-like
  /// lines come last, verbatim, so nothing readable is dropped.
  #[must_use]
  pub fn detail_lines(&self) -> Vec<String> {
    let mut lines = Vec::new();
    if let Some(rounds) = self.rounds {
      lines.push(format!("Rounds: {rounds}"));
    }
    if let Some(combatants) = self.combatants {
      lines.push(format!("Combatants: {combatants}"));
    }
    if let Some(survivors) = self.survivors {
      lines.push(format!("Survivors: {survivors}"));
    }
    if !self.fallen.is_empty() {
      lines.push(format!("Fallen: {}", self.fallen.join(", ")));
    }
    lines.extend(self.unparsed.iter().cloned());
    lines
  }
}

/// A parsed terminal battle message: the summary plus surrounding text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BattleCard {
  /// The deterministic summary block.
  pub summary: BattleSummary,
  /// Text before the headline (the attack narration), when present.
  pub prefix: Option<String>,
  /// Text after the summary block, when present.
  ///
  /// The current message path never appends prose, so this is normally
  /// `None`; it is kept so trailing text is never silently discarded.
  pub prose: Option<String>,
}

/// Per-message collapse state, keyed by the stable card id.
#[derive(Debug, Clone, Default)]
pub struct BattleCardState {
  expanded: HashSet<String>,
}

impl BattleCardState {
  /// Whether the card `id` is expanded (cards start collapsed).
  #[must_use]
  pub fn is_expanded(&self, id: &str) -> bool {
    self.expanded.contains(id)
  }

  /// Flip the card `id` between collapsed and expanded.
  pub fn toggle(&mut self, id: &str) {
    if !self.expanded.remove(id) {
      self.expanded.insert(id.to_owned());
    }
  }

  /// Set the card `id` to an explicit state.
  ///
  /// Host-test-only helper: the app flips cards via [`Self::toggle`], so the
  /// wasm build carries neither this method nor [`Self::is_empty`].
  #[cfg(test)]
  pub fn set_expanded(&mut self, id: &str, expanded: bool) {
    if expanded {
      self.expanded.insert(id.to_owned());
    } else {
      self.expanded.remove(id);
    }
  }

  /// Drop every remembered state (chat switch).
  pub fn clear(&mut self) {
    self.expanded.clear();
  }

  /// Whether no card is expanded.
  #[cfg(test)]
  #[must_use]
  pub fn is_empty(&self) -> bool {
    self.expanded.is_empty()
  }
}

/// Stable card id: the server message id, or a content hash when it is empty.
///
/// Message ids are stable across reloads, so collapse state survives a
/// transcript refetch. The hash fallback only runs for id-less rows.
#[must_use]
pub fn card_id<'a>(message_id: &'a str, content: &str) -> Cow<'a, str> {
  if message_id.trim().is_empty() {
    Cow::Owned(format!("battle-{:016x}", fnv1a(content.as_bytes())))
  } else {
    Cow::Borrowed(message_id)
  }
}

/// FNV-1a 64-bit: tiny, deterministic, no dependency.
fn fnv1a(bytes: &[u8]) -> u64 {
  let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
  for byte in bytes {
    hash ^= u64::from(*byte);
    hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
  }
  hash
}

/// Strip surrounding whitespace and `*` emphasis markers.
fn strip_emphasis(line: &str) -> &str {
  line.trim().trim_matches('*').trim()
}

/// Recognize a battle headline, returning its cleaned text and outcome.
fn parse_headline(line: &str) -> Option<(String, BattleOutcome)> {
  let text = strip_emphasis(line);
  if text == "Battle ended." {
    return Some((text.to_owned(), BattleOutcome::Ended));
  }
  let side = text.strip_prefix("Combat over - ")?.strip_suffix(" win!")?;
  let outcome = match side {
    "the party" => BattleOutcome::Victory,
    "the enemies" => BattleOutcome::Defeat,
    _ => BattleOutcome::Unknown,
  };
  Some((text.to_owned(), outcome))
}

/// Whether a line starts with a known summary field key.
fn is_detail_candidate(line: &str) -> bool {
  let lower = line.trim().to_ascii_lowercase();
  ["rounds:", "combatants:", "survivors:", "fallen:"]
    .iter()
    .any(|key| lower.starts_with(key))
}

/// Parse one count, pushing the verbatim line to `unparsed` on failure.
fn parse_count(value: &str, line: &str, unparsed: &mut Vec<String>) -> Option<u32> {
  if let Ok(count) = value.trim().parse() {
    Some(count)
  } else {
    unparsed.push(line.to_owned());
    None
  }
}

/// Fold one detail line into `summary`.
fn parse_detail_line(line: &str, summary: &mut BattleSummary) {
  let trimmed = line.trim();
  if trimmed.is_empty() {
    return;
  }
  // Fallen is free text (names may contain " - "), so it is handled whole.
  if let Some((key, value)) = trimmed.split_once(':') {
    if key.trim().eq_ignore_ascii_case("fallen") {
      let names: Vec<String> = value
        .split(',')
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(str::to_owned)
        .collect();
      if names.is_empty() {
        summary.unparsed.push(trimmed.to_owned());
      } else {
        summary.fallen.extend(names);
      }
      return;
    }
  }
  for segment in trimmed.split(" - ") {
    let segment = segment.trim();
    if segment.is_empty() {
      continue;
    }
    let Some((key, value)) = segment.split_once(':') else {
      summary.unparsed.push(segment.to_owned());
      continue;
    };
    match key.trim().to_ascii_lowercase().as_str() {
      "rounds" => {
        if let Some(count) = parse_count(value, segment, &mut summary.unparsed) {
          summary.rounds = Some(count);
        }
      }
      "combatants" => {
        if let Some(count) = parse_count(value, segment, &mut summary.unparsed) {
          summary.combatants = Some(count);
        }
      }
      "survivors" => {
        if let Some(count) = parse_count(value, segment, &mut summary.unparsed) {
          summary.survivors = Some(count);
        }
      }
      _ => summary.unparsed.push(segment.to_owned()),
    }
  }
}

/// Join lines, trimming the result; `None` when nothing remains.
fn join_nonempty(lines: &[&str]) -> Option<String> {
  let joined = lines.iter().map(|line| line.trim_end()).collect::<Vec<_>>().join("\n");
  let trimmed = joined.trim();
  (!trimmed.is_empty()).then(|| trimmed.to_owned())
}

/// Parse a chat message into a battle card, or `None` for ordinary text.
///
/// The first recognizable headline wins; detail lines directly after it are
/// parsed, and any trailing text is kept as prose.
#[must_use]
pub fn parse_message(content: &str) -> Option<BattleCard> {
  let lines: Vec<&str> = content.lines().collect();
  let (index, (headline, outcome)) = lines
    .iter()
    .enumerate()
    .find_map(|(index, line)| parse_headline(line).map(|parsed| (index, parsed)))?;
  let mut summary = BattleSummary {
    headline,
    outcome,
    ..BattleSummary::default()
  };
  let mut next = index + 1;
  while next < lines.len() && is_detail_candidate(lines[next]) {
    parse_detail_line(lines[next], &mut summary);
    next += 1;
  }
  Some(BattleCard {
    summary,
    prefix: join_nonempty(&lines[..index]),
    prose: join_nonempty(&lines[next..]),
  })
}

// ---------------------------------------------------------------------------
// Battle payload: message pointer + lazy read
// ---------------------------------------------------------------------------

/// Extract the v1 battle pointer from a message row's raw `metadata` JSON.
///
/// Tolerant by contract: malformed JSON, another version, a non-string or
/// empty id, or any other key all mean "no pointer" and the text card stays.
#[must_use]
pub fn battle_pointer_from_metadata(raw: Option<&str>) -> Option<String> {
  let value: serde_json::Value = serde_json::from_str(raw?).ok()?;
  let battle = value.get("battle")?.as_object()?;
  if battle.get("v").and_then(serde_json::Value::as_u64) != Some(1) {
    return None;
  }
  let id = battle.get("id")?.as_str()?.trim();
  (!id.is_empty()).then(|| id.to_owned())
}

/// One combatant row from the read payload.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BattleCombatant {
  /// Display name.
  pub name: String,
  /// Current hit points.
  pub hp: Option<i64>,
  /// Maximum hit points.
  pub max_hp: Option<i64>,
}

/// Roll summary of a log entry: the d20 the backend resolved the action with.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RollSummary {
  /// Natural d20 face value.
  pub natural: Option<i64>,
  /// Flat modifier applied to the roll.
  pub modifier: Option<i64>,
  /// Roll total after the modifier.
  pub total: Option<i64>,
  /// Armor class (or check DC) the roll was compared against.
  pub dc: Option<i64>,
  /// The backend's own hit verdict.
  pub hit: Option<bool>,
  /// The backend's natural-1 verdict.
  pub critical_miss: bool,
}

impl RollSummary {
  /// Compact chip text, only for the fields the payload carried
  /// (`d20 20 +3 = 23 vs DC 15 (hit)`).
  #[must_use]
  pub fn chip(&self) -> String {
    use std::fmt::Write as _;
    let mut out = String::from("d20");
    if let Some(natural) = self.natural {
      let _ = write!(out, " {natural}");
    }
    if let Some(modifier) = self.modifier {
      let _ = write!(out, " {modifier:+}");
    }
    if let Some(total) = self.total {
      let _ = write!(out, " = {total}");
    }
    if let Some(dc) = self.dc {
      let _ = write!(out, " vs DC {dc}");
    }
    match (self.critical_miss, self.hit) {
      (true, _) => out.push_str(" (crit miss)"),
      (false, Some(true)) => out.push_str(" (hit)"),
      (false, Some(false)) => out.push_str(" (miss)"),
      (false, None) => {}
    }
    out
  }
}

/// One battle-log entry from the read payload.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BattleLogEntry {
  /// Action type (the log indicator class).
  pub kind: String,
  /// Narration line.
  pub description: String,
  /// HP moved by the action, when it moved any.
  pub damage: Option<i64>,
  /// Natural-20 attack.
  pub critical: bool,
  /// The roll the entry was resolved with.
  pub roll: Option<RollSummary>,
}

/// The deterministic end-of-battle summary from the read payload.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PanelSummary {
  /// Surviving combatant names.
  pub survivors: Vec<String>,
  /// Fallen combatant names.
  pub fallen: Vec<String>,
  /// Optional LLM prose over the battle log.
  pub prose: Option<String>,
  /// Deterministic summary lines.
  pub lines: Vec<String>,
  /// Winning side, as the backend reported it.
  pub winner: Option<String>,
  /// Whether the battle is over.
  pub over: Option<bool>,
  /// Rounds fought.
  pub rounds: Option<u32>,
}

/// The persisted battle read payload (`GET /api/v1/battle/:id`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BattlePayload {
  /// Battle id (top-level `battleId` or `battle.id`).
  pub battle_id: Option<String>,
  /// Battle status.
  pub status: Option<String>,
  /// Current round.
  pub round: Option<u32>,
  /// Combatants with their roster health.
  pub combatants: Vec<BattleCombatant>,
  /// The structured battle log.
  pub log: Vec<BattleLogEntry>,
  /// End-of-battle summary, when the battle has resolved.
  pub summary: Option<PanelSummary>,
}

fn opt_str(value: Option<&serde_json::Value>) -> Option<String> {
  value?.as_str().map(str::to_owned)
}

fn opt_i64(value: Option<&serde_json::Value>) -> Option<i64> {
  value?.as_i64()
}

fn opt_u32(value: Option<&serde_json::Value>) -> Option<u32> {
  value?.as_u64().and_then(|number| u32::try_from(number).ok())
}

fn string_list(value: Option<&serde_json::Value>) -> Vec<String> {
  value
    .and_then(serde_json::Value::as_array)
    .map_or_else(Vec::new, |rows| {
      rows.iter().filter_map(|row| row.as_str().map(str::to_owned)).collect()
    })
}

fn rows(value: Option<&serde_json::Value>) -> &[serde_json::Value] {
  value.and_then(serde_json::Value::as_array).map_or(&[], Vec::as_slice)
}

fn parse_combatant(row: &serde_json::Value) -> Option<BattleCombatant> {
  Some(BattleCombatant {
    name: row.get("name")?.as_str()?.to_owned(),
    hp: opt_i64(row.get("hp")),
    max_hp: opt_i64(row.get("maxHp")),
  })
}

fn parse_roll(value: &serde_json::Value) -> Option<RollSummary> {
  if !value.is_object() {
    return None;
  }
  Some(RollSummary {
    natural: opt_i64(value.get("natural")),
    modifier: opt_i64(value.get("modifier")),
    total: opt_i64(value.get("total")),
    dc: opt_i64(value.get("dc")),
    hit: value.get("hit").and_then(serde_json::Value::as_bool),
    critical_miss: value
      .get("criticalMiss")
      .and_then(serde_json::Value::as_bool)
      .unwrap_or(false),
  })
}

fn parse_log_entry(row: &serde_json::Value) -> Option<BattleLogEntry> {
  if !row.is_object() {
    return None;
  }
  Some(BattleLogEntry {
    kind: opt_str(row.get("type")).unwrap_or_default(),
    description: opt_str(row.get("description")).unwrap_or_default(),
    damage: opt_i64(row.get("damage")),
    critical: row
      .get("critical")
      .and_then(serde_json::Value::as_bool)
      .unwrap_or(false),
    roll: row.get("roll").and_then(parse_roll),
  })
}

fn parse_panel_summary(value: &serde_json::Value) -> PanelSummary {
  PanelSummary {
    survivors: string_list(value.get("survivors")),
    fallen: string_list(value.get("fallen")),
    prose: opt_str(value.get("prose")).filter(|prose| !prose.is_empty()),
    lines: string_list(value.get("lines")),
    winner: opt_str(value.get("winner")),
    over: value.get("over").and_then(serde_json::Value::as_bool),
    rounds: opt_u32(value.get("rounds")),
  }
}

/// Parse `GET /api/v1/battle/:id` (`{ battleId, battle, summary? }`).
///
/// Tolerant by contract: unknown fields are ignored and wrongly typed
/// optional fields are dropped; only non-JSON or non-object bodies fail.
/// @param raw - Response body text
/// @returns the parsed payload, or a short error message
pub fn parse_battle_payload(raw: &str) -> Result<BattlePayload, String> {
  let value: serde_json::Value = serde_json::from_str(raw).map_err(|error| error.to_string())?;
  if !value.is_object() {
    return Err(String::from("battle payload is not an object"));
  }
  let battle = value.get("battle").filter(|battle| battle.is_object());
  let summary = value.get("summary").filter(|summary| summary.is_object());
  Ok(BattlePayload {
    battle_id: opt_str(battle.and_then(|battle| battle.get("id"))).or_else(|| opt_str(value.get("battleId"))),
    status: opt_str(battle.and_then(|battle| battle.get("status"))),
    round: opt_u32(battle.and_then(|battle| battle.get("round"))),
    combatants: rows(battle.and_then(|battle| battle.get("combatants")))
      .iter()
      .filter_map(parse_combatant)
      .collect(),
    log: rows(battle.and_then(|battle| battle.get("log")))
      .iter()
      .filter_map(parse_log_entry)
      .collect(),
    summary: summary.map(parse_panel_summary),
  })
}

/// Lazy fetch state for one battle's full payload.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum BattleLogState {
  /// No fetch yet; expanding can request one.
  #[default]
  NotRequested,
  /// Fetch in flight.
  Loading,
  /// Parsed payload.
  Loaded(Box<BattlePayload>),
  /// Terminal failure until an explicit retry (never an automatic one).
  Failed(String),
}

/// Per-battle fetch states for the active chat session.
#[derive(Debug, Clone, Default)]
pub struct BattleLogCache {
  entries: std::collections::HashMap<String, BattleLogState>,
}

impl BattleLogCache {
  /// State for `battle_id`; `None` means never requested.
  #[must_use]
  pub fn get(&self, battle_id: &str) -> Option<&BattleLogState> {
    self.entries.get(battle_id)
  }

  /// Mark `battle_id` as loading when it was never requested.
  ///
  /// Returns whether a fetch should be spawned: loading, loaded and failed
  /// battles never start another one.
  pub fn begin(&mut self, battle_id: &str) -> bool {
    if self.entries.contains_key(battle_id) {
      return false;
    }
    self.entries.insert(battle_id.to_owned(), BattleLogState::Loading);
    true
  }

  /// Record a fetch result, ignoring responses for a battle not loading.
  pub fn finish(&mut self, battle_id: &str, result: Result<BattlePayload, String>) {
    if !matches!(self.entries.get(battle_id), Some(BattleLogState::Loading)) {
      return;
    }
    let state = match result {
      Ok(payload) => BattleLogState::Loaded(Box::new(payload)),
      Err(error) => BattleLogState::Failed(error),
    };
    self.entries.insert(battle_id.to_owned(), state);
  }

  /// Drop every cached payload (chat switch).
  pub fn clear(&mut self) {
    self.entries.clear();
  }

  /// Forget a failed fetch so the user can retry it explicitly.
  ///
  /// Returns whether `battle_id` was failed and is now clear. Loading and
  /// loaded battles are never reset, so a retry cannot duplicate a fetch.
  pub fn retry(&mut self, battle_id: &str) -> bool {
    if !matches!(self.entries.get(battle_id), Some(BattleLogState::Failed(_))) {
      return false;
    }
    self.entries.remove(battle_id);
    true
  }
}

#[cfg(test)]
mod payload_tests {
  use super::*;

  const PAYLOAD: &str = r#"{
    "battleId": "b1",
    "battle": {
      "id": "b1",
      "status": "ended",
      "round": 3,
      "combatants": [
        { "id": "c1", "name": "Aria", "hp": 7, "maxHp": 12, "ac": 15 },
        { "name": "Ogre", "hp": "many", "maxHp": 30 }
      ],
      "log": [
        { "type": "attack", "description": "Aria hits the ogre.", "damage": 6, "critical": true,
          "roll": { "natural": 20, "modifier": 3, "total": 23, "dc": 15, "hit": true, "criticalMiss": false } },
        { "type": "social", "description": "The ogre hesitates.", "critical": false, "roll": "nope" },
        "not an entry"
      ]
    },
    "summary": {
      "battleId": "b1", "over": true, "winner": "party", "rounds": 3,
      "survivors": ["Aria"], "fallen": ["Ogre"], "lines": ["Rounds: 3"],
      "prose": "The hall falls quiet."
    },
    "unknown": 1
  }"#;

  #[test]
  fn parses_the_read_payload_tolerantly() {
    let payload = parse_battle_payload(PAYLOAD).expect("payload");
    assert_eq!(payload.battle_id.as_deref(), Some("b1"));
    assert_eq!(payload.status.as_deref(), Some("ended"));
    assert_eq!(payload.round, Some(3));
    assert_eq!(payload.combatants.len(), 2);
    assert_eq!(payload.combatants[0].name, "Aria");
    assert_eq!(payload.combatants[0].hp, Some(7));
    assert_eq!(payload.combatants[1].hp, None, "wrongly typed hp is dropped, not fatal");
    assert_eq!(payload.log.len(), 2, "non-object entries are skipped");
    assert_eq!(payload.log[0].damage, Some(6));
    assert!(payload.log[0].critical);
    let roll = payload.log[0].roll.as_ref().expect("roll");
    assert_eq!(roll.chip(), "d20 20 +3 = 23 vs DC 15 (hit)");
    assert_eq!(payload.log[1].roll, None, "malformed roll is dropped");
    let summary = payload.summary.as_ref().expect("summary");
    assert_eq!(summary.survivors, vec!["Aria"]);
    assert_eq!(summary.fallen, vec!["Ogre"]);
    assert_eq!(summary.prose.as_deref(), Some("The hall falls quiet."));
    assert_eq!(summary.rounds, Some(3));
  }

  #[test]
  fn summary_only_and_battle_only_payloads_parse() {
    let summary_only = parse_battle_payload(r#"{"summary":{"survivors":["A"]}}"#).expect("summary");
    assert_eq!(summary_only.battle_id, None);
    assert_eq!(summary_only.log, Vec::new());
    assert_eq!(summary_only.summary.expect("summary").survivors, vec!["A"]);

    let battle_only = parse_battle_payload(r#"{"battle":{"id":"b2","log":[]}}"#).expect("battle");
    assert_eq!(battle_only.battle_id.as_deref(), Some("b2"));
    assert_eq!(battle_only.log, Vec::new());
    assert_eq!(battle_only.summary, None);
  }

  #[test]
  fn malformed_bodies_are_errors_and_empty_ones_are_not() {
    assert!(parse_battle_payload("nope").is_err());
    assert!(parse_battle_payload("[]").is_err());
    let empty = parse_battle_payload("{}").expect("empty object");
    assert_eq!(empty.log, Vec::new());
    assert_eq!(empty.summary, None);
  }

  #[test]
  fn long_descriptions_never_panic() {
    let description = "x".repeat(100_000);
    let raw = format!(r#"{{"battle":{{"log":[{{"type":"attack","description":"{description}","critical":false}}]}}}}"#);
    let payload = parse_battle_payload(&raw).expect("payload");
    assert_eq!(payload.log[0].description.len(), 100_000);
  }

  #[test]
  fn pointer_accepts_only_the_v1_shape() {
    let pointer = r#"{"battle":{"id":"b1","v":1},"other":{"kept":true}}"#;
    assert_eq!(battle_pointer_from_metadata(Some(pointer)), Some("b1".to_owned()));
    assert_eq!(battle_pointer_from_metadata(None), None);
    assert_eq!(battle_pointer_from_metadata(Some("garbage")), None);
    assert_eq!(
      battle_pointer_from_metadata(Some(r#"{"battle":{"id":"b1","v":2}}"#)),
      None
    );
    assert_eq!(battle_pointer_from_metadata(Some(r#"{"battle":{"id":"b1"}}"#)), None);
    assert_eq!(battle_pointer_from_metadata(Some(r#"{"battle":{"id":7,"v":1}}"#)), None);
    assert_eq!(
      battle_pointer_from_metadata(Some(r#"{"battle":{"id":"","v":1}}"#)),
      None
    );
    assert_eq!(battle_pointer_from_metadata(Some(r#"{"battle":"b1"}"#)), None);
    assert_eq!(battle_pointer_from_metadata(Some(r#"["b1"]"#)), None);
  }

  #[test]
  fn cache_fetches_once_and_keeps_failures_terminal() {
    let mut cache = BattleLogCache::default();
    assert_eq!(cache.get("b1"), None);
    assert!(cache.begin("b1"), "first expand starts a fetch");
    assert!(!cache.begin("b1"), "loading does not start another");
    assert_eq!(cache.get("b1"), Some(&BattleLogState::Loading));
    cache.finish("b1", parse_battle_payload("{}"));
    assert!(matches!(cache.get("b1"), Some(BattleLogState::Loaded(_))));
    assert!(!cache.begin("b1"), "a loaded battle never refetches");

    assert!(cache.begin("b2"));
    cache.finish("b2", Err(String::from("HTTP 404")));
    assert_eq!(cache.get("b2"), Some(&BattleLogState::Failed(String::from("HTTP 404"))));
    assert!(!cache.begin("b2"), "a failure is terminal for the session");

    cache.clear();
    assert_eq!(cache.get("b1"), None);
    assert!(cache.begin("b1"), "a chat switch clears the cache");
  }

  #[test]
  fn retry_clears_only_failures() {
    let mut cache = BattleLogCache::default();
    assert!(!cache.retry("b1"), "nothing to retry before a fetch");
    assert!(cache.begin("b1"));
    assert!(!cache.retry("b1"), "an in-flight fetch is not reset");
    cache.finish("b1", Err(String::from("HTTP 500")));
    assert!(cache.retry("b1"));
    assert_eq!(cache.get("b1"), None);
    assert!(cache.begin("b1"), "a retry allows exactly one new fetch");
    cache.finish("b1", parse_battle_payload("{}"));
    assert!(!cache.retry("b1"), "a loaded battle is never refetched");
  }
}
#[cfg(test)]
mod tests {
  use super::*;

  const FULL: &str = "The ogre swings wildly.\n\n\
**Combat over - the party win!**\n\
Rounds: 3 - Combatants: 4 - Survivors: 1\n\
Fallen: Ogre";

  #[test]
  fn parses_a_valid_summary_with_narration() {
    let card = parse_message(FULL).expect("summary");
    assert_eq!(card.summary.headline, "Combat over - the party win!");
    assert_eq!(card.summary.outcome, BattleOutcome::Victory);
    assert_eq!(card.summary.rounds, Some(3));
    assert_eq!(card.summary.combatants, Some(4));
    assert_eq!(card.summary.survivors, Some(1));
    assert_eq!(card.summary.fallen, vec!["Ogre"]);
    assert_eq!(card.summary.unparsed, Vec::<String>::new());
    assert_eq!(card.prefix.as_deref(), Some("The ogre swings wildly."));
    assert_eq!(card.prose, None);
  }

  #[test]
  fn enemy_win_and_battle_ended_outcomes() {
    let enemy = parse_message("**Combat over - the enemies win!**").expect("summary");
    assert_eq!(enemy.summary.outcome, BattleOutcome::Defeat);
    let ended = parse_message("**Battle ended.**").expect("summary");
    assert_eq!(ended.summary.outcome, BattleOutcome::Ended);
    let unknown = parse_message("**Combat over - the goblins win!**").expect("summary");
    assert_eq!(unknown.summary.outcome, BattleOutcome::Unknown);
  }

  #[test]
  fn captures_trailing_prose_after_the_block() {
    let card = parse_message("**Combat over - the party win!**\nRounds: 2\n\nThe dust settles over the arena.")
      .expect("summary");
    assert_eq!(card.summary.rounds, Some(2));
    assert_eq!(card.prose.as_deref(), Some("The dust settles over the arena."));
  }

  #[test]
  fn partial_summary_keeps_only_what_is_present() {
    let card = parse_message("**Combat over - the party win!**\nRounds: 3").expect("summary");
    assert_eq!(card.summary.rounds, Some(3));
    assert_eq!(card.summary.combatants, None);
    assert_eq!(card.summary.survivors, None);
    assert_eq!(card.summary.fallen, Vec::<String>::new());
    assert_eq!(
      card.summary.detail_lines(),
      vec!["Rounds: 3"],
      "no invented counts or names"
    );
  }

  #[test]
  fn malformed_details_are_preserved_verbatim() {
    let card =
      parse_message("**Combat over - the party win!**\nRounds: many - Combatants: 4\nFallen:").expect("summary");
    assert_eq!(card.summary.rounds, None);
    assert_eq!(card.summary.combatants, Some(4));
    assert_eq!(
      card.summary.unparsed,
      vec!["Rounds: many", "Fallen:"],
      "unreadable summary lines are kept, not dropped"
    );
    assert_eq!(
      card.summary.detail_lines(),
      vec!["Combatants: 4", "Rounds: many", "Fallen:"]
    );
  }

  #[test]
  fn non_battle_text_is_plain() {
    assert_eq!(parse_message("just a normal chat message"), None);
    assert_eq!(parse_message("The party win! but no headline"), None);
    assert_eq!(parse_message(""), None);
  }

  #[test]
  fn arbitrary_unicode_never_panics() {
    let card =
      parse_message("**Combat over - the party win!**\nRounds: 🎲 - Combatants: ２\nFallen: オーガ, Éowyn, 🐉")
        .expect("summary");
    assert_eq!(card.summary.fallen, vec!["オーガ", "Éowyn", "🐉"]);
    assert_eq!(card.summary.combatants, None);
    assert!(card.summary.unparsed[0].contains('🎲'));
  }

  #[test]
  fn collapse_state_round_trips_per_message() {
    let mut state = BattleCardState::default();
    assert!(state.is_empty());
    assert!(!state.is_expanded("m1"));
    state.toggle("m1");
    assert!(state.is_expanded("m1"));
    assert!(!state.is_expanded("m2"), "state is per message");
    state.toggle("m1");
    assert!(!state.is_expanded("m1"));
    state.set_expanded("m2", true);
    assert!(state.is_expanded("m2"));
    state.set_expanded("m2", false);
    assert!(!state.is_expanded("m2"));
    state.toggle("m1");
    state.clear();
    assert!(state.is_empty());
  }

  #[test]
  fn card_ids_are_stable() {
    assert_eq!(card_id("m1", "x"), Cow::Borrowed("m1"));
    let first = card_id("", "same content").into_owned();
    let second = card_id("", "same content").into_owned();
    assert_eq!(first, second);
    assert_ne!(first, card_id("", "other content").into_owned());
    assert_eq!(card_id("  ", "x"), card_id("", "x"));
  }
}
