// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Column type overrides, part 1 (table.column -> enum type).
 *
 * Data only. Merged back into the single `COLUM1_TYPE_OVERRIDES` export in
 * ./column-types.ts, which is the only import surface.
 */

export const PART_1: Record<string, Record<string, string>> = {
  "ActorItems": {
    "equipped": "EquipState",
    "item_type": "ItemCategory",
  },
  "ActorKeys": {
    "key_type": "KeyType",
    "status": "KeyStatus",
  },
  "ActorLoreEntries": {
    "enabled": "LoreEntryStatus",
    "position": "LorePosition",
    // 084: unified lore rarity tier (epic-lore-knowledge) — same canonical
    // ItemRarity scale items and loot use.
    "rarity": "ItemRarity",
  },
  "ActorMemories": {
    "memory_type": "MemoryType",
    "pinned": "PinnedState",
    "review_status": "MemoryReviewStatus",
    "extraction_kind": "ExtractionKind",
  },
  "ActorNotes": {
    "category": "NoteCategory",
    "pinned": "PinnedState",
  },
  "Actors": {
    "actor_type": "ActorType",
    "agent_type": "AgentType",
  },
  "AdminCharacterOverrides": {
    "action": "AdminOverrideAction",
    "license_override": "LicenseType",
    "visibility_override": "VisibilityOverride",
  },
  "AssetLinks": {
    "entity_type": "AssetLinkEntity",
  },
  "Assets": {
    "asset_type": "AssetType",
    "alpha_status": "AssetAlphaStatus",
    "storage_backend": "StorageBackend",
    "visibility": "AssetVisibility",
  },
  "AssetTransforms": {
    "context": "TransformContext",
  },
  "CharacterFantasies": {
    "category": "FantasyCategory",
  },
  "CharacterLicensing": {
    "license_type": "LicenseType",
  },
  "CharacterPermanentTraits": {
    "trait_category": "TraitCategory",
  },
  "CharacterRelationships": {
    "relationship_type": "RelationshipType",
  },
  "CharacterSkills": {
    "lock_state": "SkillLockState",
  },
  "CharacterStats": {
    "character_state": "CharacterState",
  },
  "Characters": {
    "agent_type": "AgentType",
  },
  "CharacterSeductionSkills": {
    "skill_category": "SeductionSkillCategory",
  },
  "CharacterWorldTraits": {
    "trait_category": "WorldTraitCategory",
  },
  "ChatInvites": {
    "status": "InviteStatus",
  },
  "ChatParticipants": {
    "role_in_chat": "ChatParticipantRole",
  },
  "ChatLocationEvents": {
    "source": "EventSource",
  },
  "Chats": {
    "mode": "ChatMode",
    "turn_strategy": "TurnStrategy",
    "type": "ChatType",
  },
  "CraftingAttempts": {
    "status": "CraftingAttemptStatus",
  },
  "GatheringNodeInstances": {
    "state": "NodeInstanceState",
    "quality": "ResourceQuality",
  },
  "CraftingOrders": {
    "max_quality": "QualityLevel",
  },
  "CraftingRecipeMaterials": {
    "quality_requirement": "QualityLevel",
    "slot_type": "MaterialSlotType",
  },
  "CraftingRecipes": {
    "discipline": "CraftingDiscipline",
    "station_type_required": "CraftingStationType",
  },
  "CraftingStationDefs": {
    "station_type": "CraftingStationType",
  },
  "GatheringNodeDefs": {
    "node_type": "GatheringNodeType",
    "rarity": "QualityLevel",
  },
  "GatheringNodeMaterials": {
    "max_quality": "QualityLevel",
    "min_quality": "QualityLevel",
  },
  "PromptTemplates": {
    "modality": "TemplateModality",
    "detail_level": "TemplateDetailLevel",
    "is_default": "DefaultState",
    "enabled": "LoreEntryStatus",
    "probe_status": "WorkflowProbeStatus",
  },
  "InstanceStorageBudgets": {
    "asset_class": "StorageBudgetScope",
    "eviction_policy": "StorageEvictionPolicy",
  },
  // 097_integration_tokens (ADR-credentials-issuer-model admin-scoped slice)
  "IntegrationTokens": {
    "scopes": "IntegrationTokenScope",
  },
  // 114_rsi_agent_tokens (RSI agent API scope tiers)
  "AgentTokens": {
    "scope": "AgentTokenScope",
  },
  "GenerationAttempts": {
    "cancel_reason": "CancelReason",
    "cancel_source": "CancelSource",
    "status": "GenerationStatus",
  },
  // 107_ivss_scenario_fragments (workflow-agnostic director manifest)
  "Scenarios": {
    "status": "ScenarioStatus",
  },
  "ScenarioScenes": {
    "mode": "SceneMode",
    "status": "SceneStatus",
  },
  "ScenarioShots": {
    "cut_type": "CutType",
  },
  "ScenarioFragments": {
    "mode": "SceneMode",
    "operation": "FragmentOperation",
    "status": "FragmentStatus",
    "transition": "CutType",
  },
  // 108_ivss_scenario_references_docs_annotations
  "ScenarioReferences": {
    "lane": "ReferenceLane",
    "scope": "ReferenceScope",
  },
  "ScenarioDocs": {
    "kind": "ScenarioDocKind",
  },
  "Annotations": {
    "target_type": "AnnotationTargetType",
  },
};
