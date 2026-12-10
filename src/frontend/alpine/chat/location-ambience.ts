// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pure ambience derivation from location state.
 *
 * Maps the current location's known fields to a small, deterministic visual
 * descriptor (a safe mood token + CSS custom properties). No user content is
 * emitted — only fixed palette values — so the result is safe to bind to DOM
 * attributes/styles. Unknown/missing input degrades to a neutral descriptor.
 */

/** Location fields that may exist on the client. All optional. */
export interface LocationAmbienceInput {
  name?: string | null;
  kind?: string | null;
  atmosphere?: string | null;
  weather?: string | null;
  timeOfDay?: string | null;
  description?: string | null;
}

/** Safe, deterministic ambience descriptor. */
export interface LocationAmbience {
  /** Safe token for `data-location-mood` (/[a-z]+/). */
  mood: "neutral" | "warm" | "verdant" | "aquatic" | "nocturnal" | "tense" | "ethereal" | "urban";
  /** CSS `--ambience-accent` value. */
  accent: string;
  /** CSS `--ambience-glow` value. */
  glow: string;
}

type Mood = LocationAmbience["mood"];

const PALETTES: Record<Mood, LocationAmbience> = {
  neutral: { mood: "neutral", accent: "#8fa3b8", glow: "rgba(143, 163, 184, 0.08)", },
  warm: { mood: "warm", accent: "#d4a05a", glow: "rgba(212, 160, 90, 0.10)", },
  verdant: { mood: "verdant", accent: "#7faa72", glow: "rgba(127, 170, 114, 0.10)", },
  aquatic: { mood: "aquatic", accent: "#6ba7b8", glow: "rgba(107, 167, 184, 0.10)", },
  nocturnal: { mood: "nocturnal", accent: "#8a8fc4", glow: "rgba(138, 143, 196, 0.12)", },
  tense: { mood: "tense", accent: "#c47a6a", glow: "rgba(196, 122, 106, 0.10)", },
  ethereal: { mood: "ethereal", accent: "#b08fc9", glow: "rgba(176, 143, 201, 0.12)", },
  urban: { mood: "urban", accent: "#9a9ea8", glow: "rgba(154, 158, 168, 0.09)", },
};

/** Neutral fallback (no location / unknown state). */
export const NEUTRAL_AMBIENCE: LocationAmbience = PALETTES.neutral;

const FALLBACK_MOODS: Mood[] = ["neutral", "warm", "verdant", "aquatic", "urban",];

function hasAny(hay: string, words: readonly string[],): boolean {
  return words.some((w,) => hay.includes(w,));
}

function norm(value: string | null | undefined,): string {
  return (value ?? "").toLowerCase().trim();
}

function pickMood(input: {
  name: string;
  kind: string;
  atmosphere: string;
  weather: string;
  timeOfDay: string;
  description: string;
},): Mood {
  const a = input.atmosphere;
  if (a) {
    if (hasAny(a, ["tense", "danger", "hostile", "ominous", "threatening", "dread", "battle", "war",],)) {
      return "tense";
    }

    if (hasAny(a, ["ethereal", "mystic", "magical", "arcane", "holy", "haunted", "surreal",],)) { return "ethereal"; }
    if (hasAny(a, ["dark", "gloomy", "night", "shadow", "eerie", "somber",],)) { return "nocturnal"; }
    if (hasAny(a, ["cozy", "warm", "calm", "peaceful", "relaxed", "cheerful", "festive",],)) { return "warm"; }
    if (hasAny(a, ["fresh", "lush", "natural", "verdant", "serene",],)) { return "verdant"; }
    if (hasAny(a, ["wet", "misty", "foggy", "rainy", "cold", "damp",],)) { return "aquatic"; }
    if (hasAny(a, ["busy", "bustling", "crowded", "urban",],)) { return "urban"; }
  }

  const w = input.weather;
  if (hasAny(w, ["storm", "thunder", "blizzard", "sandstorm",],)) { return "tense"; }
  if (hasAny(w, ["rain", "fog", "mist", "snow", "drizzle", "overcast",],)) { return "aquatic"; }

  const tod = input.timeOfDay;
  if (hasAny(tod, ["night", "midnight",],)) { return "nocturnal"; }
  if (hasAny(tod, ["dusk", "twilight", "evening",],)) { return "nocturnal"; }
  if (hasAny(tod, ["dawn", "sunrise", "morning",],)) { return "warm"; }

  const hay = `${input.name} ${input.kind} ${input.description}`;
  if (hasAny(hay, ["dungeon", "crypt", "tomb", "cave", "prison", "ruin",],)) { return "nocturnal"; }
  if (hasAny(hay, ["tavern", "inn", "home", "house", "kitchen", "hearth", "shop",],)) { return "warm"; }
  if (hasAny(hay, ["forest", "garden", "grove", "jungle", "wood", "swamp", "field", "meadow",],)) { return "verdant"; }
  if (hasAny(hay, ["sea", "ocean", "port", "dock", "harbor", "river", "lake", "beach", "ship",],)) { return "aquatic"; }
  if (hasAny(hay, ["market", "city", "town", "street", "guild", "castle", "tower",],)) { return "urban"; }
  if (hasAny(hay, ["magic", "arcane", "temple", "shrine", "portal", "void", "astral",],)) { return "ethereal"; }
  if (hasAny(hay, ["arena", "battle", "war", "fort", "volcano", "lava",],)) { return "tense"; }

  if (input.kind === "pocket") { return "ethereal"; }
  if (input.kind === "transport") { return "aquatic"; }
  if (input.kind === "transit") { return "urban"; }
  if (input.kind === "settlement") { return "urban"; }
  if (input.kind === "building") { return "warm"; }
  if (input.kind === "region") { return "verdant"; }
  if (input.kind === "room") { return "neutral"; }

  const key = `${input.name} ${input.kind}`.trim();
  if (!key) { return "neutral"; }
  let h = 0;
  for (let i = 0; i < key.length; i++) {
    h = ((h * 31) + key.charCodeAt(i,)) | 0;
  }

  return FALLBACK_MOODS[Math.abs(h,) % FALLBACK_MOODS.length] ?? "neutral";
}

/**
 * Derive a small ambience descriptor from location state. Never throws and
 * never emits user content — only fixed palette values and a safe mood token.
 * @param input
 * @returns {LocationAmbience}
 */
export function deriveLocationAmbience(input: LocationAmbienceInput | null | undefined,): LocationAmbience {
  if (!input) { return NEUTRAL_AMBIENCE; }
  const name = norm(input.name,);
  const kind = norm(input.kind,);
  const atmosphere = norm(input.atmosphere,);
  const weather = norm(input.weather,);
  const timeOfDay = norm(input.timeOfDay,);
  const description = norm(input.description,);

  const mood = pickMood({ name, kind, atmosphere, weather, timeOfDay, description, },);
  return PALETTES[mood] ?? NEUTRAL_AMBIENCE;
}
