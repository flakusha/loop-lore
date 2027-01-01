// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 314
// Cohesive characters config-section schema/validation module; its defaults and validation rules stay in one schema section.

import { CHARACTERS_DEFAULTS, } from "./defaults.js";
import type { CharacterTemplate, } from "./types.js";

/** */
export class CharactersSection {
  enabled = CHARACTERS_DEFAULTS.enabled;
  templates: CharacterTemplate[] = CHARACTERS_DEFAULTS.templates;

  /**
   * @param overrides
   */
  constructor(overrides?: Partial<CharactersSection>,) {
    Object.assign(this, overrides,);
  }
}

export type CharactersConfig = CharactersSection;

export const charactersMeta = {
  type: "object" as const,
  description: "Character template configuration — default characters seeded on app start",
  properties: {
    enabled: {
      type: "boolean",
      default: CHARACTERS_DEFAULTS.enabled,
      description: "Enable character template seeding",
    },
    templates: {
      type: "array",
      description: "Default character templates to seed on first start",
      items: {
        type: "object",
        properties: {
          id: { type: "string", description: "Hard ID for deterministic test reseeding", },
          name: { type: "string", description: "Character display name", },
          description: { type: "string", description: "Character description", },
          personality: { type: "string", description: "Personality traits", },
          scenario: { type: "string", description: "RP scenario/setting", },
          welcome_message: { type: "string", description: "Welcome message", },
          system_prompt: { type: "string", description: "System prompt override", },
          mes_example: { type: "string", description: "Example dialogue", },
          tags: { type: "array", items: { type: "string", }, description: "Classification tags", },
          creator: { type: "string", description: "Creator attribution", },
          species: { type: "string", description: "Identity — race/species trait (persisted as permanent trait)", },
          subrace: { type: "string", description: "Identity — subrace trait (persisted as permanent trait)", },
          gender: { type: "string", description: "Identity — gender trait (persisted as permanent trait)", },
          age: { type: ["string", "number",], description: "Identity — age trait (persisted as permanent trait)", },
          homeland: {
            type: "string",
            description: "Identity — origin/homeland background trait (persisted as permanent trait)",
          },
          culture: {
            type: "string",
            description: "Identity — culture background trait (persisted as permanent trait)",
          },
          avatar: {
            oneOf: [
              {
                type: "object",
                properties: { type: { const: "file", }, path: { type: "string", }, },
                required: ["type", "path",],
              },
              { type: "object", properties: { type: { const: "default", }, }, required: ["type",], },
            ],
            description: "Optional avatar for the seeded character",
          },
          visibility: {
            type: "string",
            enum: ["private", "public",],
            default: "public",
            description: "Visibility level",
          },
          content_rating: {
            type: "string",
            enum: ["sfw", "nsfw_mild", "nsfw_moderate", "nsfw_intense", "nsfw_extreme",],
            default: "sfw",
            description: "Content rating",
          },
          target_roles: {
            type: "array",
            items: { type: "string", enum: ["admin", "user", "viewer", "solo",], },
            default: ["user", "admin",],
            description: "User roles that can see/use this character",
          },
          is_template: {
            type: "boolean",
            default: false,
            description: "Can be used as template for user-created chars",
          },
          is_default: { type: "boolean", default: false, description: "Auto-add to new users' character list", },
          // ── Wardrobe / outfits (epic-wardrobe-avatar-variants.md) ──
          // NOTE: under merge strategy "extend" (default for the character
          // domain), name collisions keep the BASE template; user overrides
          // for an existing character's wardrobe are silently dropped. To
          // add a wardrobe to a built-in character (Elara, ARIA-7, Morgan),
          // use strategy "override" in configs/templates/character.yaml.
          default_outfit: {
            type: "string",
            description: "Default outfit id used when no context binding fires",
          },
          outfits: {
            type: "array",
            description: "Wardrobe catalog — distinct (outfit_id) entries this character can wear",
            items: {
              type: "object",
              properties: {
                id: { type: "string", description: "Stable outfit id referenced by loadouts and selection ladder", },
                name: { type: "string", description: "Human-readable label shown in UI", },
                descriptor: {
                  type: "string",
                  description:
                    "Prompt-fragment fed to the avatar generator (identity-anchor + outfit-descriptor + emotion-descriptor)",
                },
                tags: {
                  type: "array",
                  items: { type: "string", },
                  description: "Free-form tags (formal|armor|sleepwear|swim|...) used by binding rules",
                },
              },
              required: ["id", "name", "descriptor",],
            },
          },
          loadouts: {
            type: "array",
            description: "Equipped-items → outfit mapping (deferred loadout-bridge phase)",
            items: {
              type: "object",
              properties: {
                name: { type: "string", description: "Symbolic name for the loadout rule", },
                slot: { type: "string", description: 'Inventory slot key (e.g. "chest", "legs", "head")', },
                item_match: { type: "string", description: "Substring match against equipped item id/name", },
                outfit: { type: "string", description: "Outfit id (from outfits[]) to switch into", },
              },
              required: ["name", "slot", "item_match", "outfit",],
            },
          },
          // ── RPG sheets (TASK-character-config-skills-professions) ──
          skills: {
            type: "array",
            description: "Config-seeded baseline skills created at seed time",
            items: {
              type: "object",
              properties: {
                name: { type: "string", description: "Skill display name", },
                category: {
                  type: "string",
                  description: "SkillCategory value",
                  enum: ["combat", "magic", "crafting", "social", "exploration", "survival", "knowledge", "stealth",],
                },
                level: { type: "number", description: "Starting level (default 1)", },
                proficiency: {
                  type: "string",
                  description: "ProficiencyLevel value (default novice)",
                  enum: ["novice", "apprentice", "journeyman", "expert", "master", "grandmaster",],
                },
                description: { type: "string", description: "Skill description", },
              },
              required: ["name", "category",],
            },
          },
          professions: {
            type: "array",
            description: "Config-seeded starting crafting disciplines",
            items: {
              type: "object",
              properties: {
                discipline: {
                  type: "string",
                  description: "CraftingDiscipline value",
                  enum: [
                    "alchemy",
                    "smithing",
                    "enchanting",
                    "cooking",
                    "tailoring",
                    "woodworking",
                    "jewelry",
                    "engineering",
                  ],
                },
                level: { type: "number", description: "Starting level (default 1, clamped 1..100)", },
                specializations: {
                  type: "array",
                  description: "Specializations pre-unlocked with the profession",
                  items: {
                    type: "object",
                    properties: {
                      name: { type: "string", description: "Specialization name", },
                      description: { type: "string", description: "Specialization description", },
                      bonusType: {
                        type: "string",
                        description: "ProfessionBonusType value",
                        enum: ["speed", "quality", "success", "material_saving", "experience_gain",],
                      },
                      bonusValue: { type: "number", description: "Bonus magnitude", },
                      requirementLevel: {
                        type: "number",
                        description: "Minimum profession level (must be ≤ starting level)",
                      },
                    },
                    required: ["name", "bonusType", "bonusValue",],
                  },
                },
              },
              required: ["discipline",],
            },
          },
          // ── Full canonical model (TASK-char-template-full-model-coverage) ──
          stats: {
            type: "object",
            description: "Starting stat block (character_stats columns); absent fields keep ensured-row defaults",
            properties: {
              str: { type: "number", description: "Strength", },
              dex: { type: "number", description: "Dexterity", },
              con: { type: "number", description: "Constitution", },
              int: { type: "number", description: "Intelligence", },
              wis: { type: "number", description: "Wisdom", },
              cha: { type: "number", description: "Charisma", },
              hp: { type: "number", description: "Current hit points", },
              max_hp: { type: "number", description: "Maximum hit points", },
              mp: { type: "number", description: "Current mana points", },
              max_mp: { type: "number", description: "Maximum mana points", },
              ac: { type: "number", description: "Armor class", },
              speed: { type: "number", description: "Speed", },
            },
          },
          internal_traits: {
            type: "object",
            description: "Behavioral dimensions + voice patterns, persisted via the internal-traits service",
            properties: {
              aspirations: {
                type: "array",
                description: "Goals the character is pursuing",
                items: {
                  type: "object",
                  properties: {
                    goal: { type: "string", description: "What the character wants to achieve", },
                    plans: {
                      type: "array",
                      items: { type: "string", },
                      description: "Steps or plans to reach the goal",
                    },
                    visibility: {
                      type: "string",
                      enum: ["hidden", "hinted", "open",],
                      description: "How visible the aspiration is to others (default hinted)",
                    },
                    priority: {
                      type: "string",
                      enum: ["high", "medium", "low",],
                      description: "Priority (default medium)",
                    },
                    progress: { type: "number", description: "Progress towards the goal (0-100, default 0)", },
                  },
                  required: ["goal",],
                },
              },
              moral_disposition: {
                type: "object",
                description: "Two moral axes",
                properties: {
                  lawful_chaotic: { type: "number", description: "Lawful (-100) to chaotic (100)", },
                  good_evil: { type: "number", description: "Good (-100) to evil (100)", },
                },
              },
              autonomy: {
                type: "object",
                description: "Group vs solo comfort and triggers",
                properties: {
                  group_comfort: { type: "number", description: "Comfort in group settings (0-100)", },
                  solo_comfort: { type: "number", description: "Comfort when alone (0-100)", },
                  separation_triggers: {
                    type: "array",
                    items: { type: "string", },
                    description: "What triggers anxiety about separation",
                  },
                  reunion_triggers: {
                    type: "array",
                    items: { type: "string", },
                    description: "What brings comfort when reuniting",
                  },
                },
              },
              coping: {
                type: "object",
                description: "How the character handles stress, failure, and conflict",
                properties: {
                  stress_response: { type: "string", description: "Response to stress", },
                  failure_response: { type: "string", description: "Response to failure", },
                  conflict_style: { type: "string", description: "How conflict is handled", },
                },
              },
              approach: {
                type: "object",
                description: "Decision style, risk tolerance, initiative",
                properties: {
                  decision_style: { type: "string", description: "Analytical, intuitive, impulsive, cautious", },
                  risk_tolerance: { type: "number", description: "Willingness to take risks (0-100)", },
                  initiative_level: { type: "number", description: "How proactive the character is (0-100)", },
                },
              },
              voice: {
                type: "object",
                description: "Voice & speech patterns (internal-traits voicePatterns surface)",
                properties: {
                  verbal_tics: {
                    type: "array",
                    items: { type: "string", },
                    description: "Recurring verbal tics or catchphrases",
                  },
                  vocabulary_level: { type: "string", description: "simple, average, sophisticated, archaic", },
                  sentence_structure: { type: "string", description: "short, medium, long, variable", },
                  humor_style: { type: "string", description: "none, dry, sarcastic, playful, dark", },
                  emotional_range: { type: "number", description: "Emotional expressiveness range (0-100)", },
                },
              },
              visibility: {
                type: "array",
                items: { type: "string", },
                description: "Internal-trait fields the character is open about",
              },
            },
          },
        },
        required: ["name", "description",],
      },
    },
  },
  required: ["enabled", "templates",] as const,
};
