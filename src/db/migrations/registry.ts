// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import type { Migration, } from "kysely/migration";

import * as m0 from "./001_core";
import * as m1 from "./002_worlds";
import * as m2 from "./003_actors";
import * as m3 from "./004_characters";
import * as m4 from "./005_chat";
import * as m5 from "./006_crafting_rpg";
import * as m6 from "./007_generation_assets";
import * as m7 from "./008_mesh_federation";
import * as m8 from "./009_ivss";
import * as m9 from "./010_agent";
import * as m10 from "./011_locations_factions_npc";
import * as m11 from "./012_content_blog";
import * as m12 from "./013_moderation_nsfw";
import * as m13 from "./014_support_singletons";
import * as m14 from "./015_honeypot_classification";
import * as m15 from "./016_mesh_intel_reports";
import * as m16 from "./017_plugin_state_origin_key";
import * as m17 from "./018_harness_runs_calls";
import * as m18 from "./019_restart_sweep_owner_slug";
import * as m19 from "./020_background_jobs";
import * as m20 from "./021_scenario_fragments_provider_job_id";
import * as m21 from "./022_lore_access_profile";
import * as m22 from "./023_harness_queue_turn_priority_model";
import * as m23 from "./024_account_email_verification";
import * as m24 from "./025_harness_queue_turn_deadline";
import * as m25 from "./026_harness_queue_turns_worktree_ref";
import * as m26 from "./027_user_worktree_grants";
import * as m27 from "./028_grading_characteristics";
import * as m28 from "./029_harness_queue_live_turn_key";
import * as m29 from "./030_game_states_location_id";
import * as m30 from "./031_mesh_peer_node_role";
import * as m31 from "./032_character_stats_actor_unique";
import * as m32 from "./033_character_intimacy_global_unique";
import * as m33 from "./034_inbound_acp_sessions";
import * as m34 from "./035_chat_branch_capability_grants";
import * as m35 from "./036_mfa_totp_factor";
import * as m36 from "./037_harness_queue_turn_effort";
import * as m37 from "./038_acp_session_effort";
import * as m38 from "./039_harness_run_join_keys";
import * as m39 from "./040_data_migrations_pk_from_version";
import * as m40 from "./041_branch_scoped_snapshots";
import * as m41 from "./042_pending_messages";
import * as m42 from "./043_migration_content_hashes";
import * as m43 from "./044_asset_review_state";
import * as m44 from "./045_chat_author_note";
import * as m45 from "./046_actor_source_columns";
import * as m46 from "./047_harness_external_transcripts";
import * as m47 from "./048_asset_phash";
import * as m48 from "./049_lore_fts";
import * as m49 from "./050_harness_queue_persona";
import * as m50 from "./051_hot_path_indexes";
import * as m51 from "./052_rag_chunks";
import * as m52 from "./053_saved_searches";
import * as m53 from "./054_scenario_assemblies_unique_version";
import * as m54 from "./055_asset_lifecycle_and_cron_catchup";
import * as m55 from "./056_maintenance_state";
import * as m56 from "./057_harness_usage_flavor";
import * as m57 from "./058_battle_prose";
import * as m58 from "./059_world_system_prompt";
import * as m59 from "./060_quest_offered_giver_assignee";
import * as m60 from "./061_selected_swipe_index";
import * as m61 from "./062_npc_action_events";
import * as m62 from "./063_hot_path_queue_and_message_indexes";
import * as m63 from "./064_plan_item_due_priority_recurrence";
import * as m64 from "./065_user_email_unique";
import * as m65 from "./066_npc_action_events_world_created_index";
import * as m66 from "./067_chat_backgrounds_world_id";
import * as m67 from "./068_project_registry";
import * as m68 from "./069_actor_items_item_link";
import * as m69 from "./070_items_approved_at";
import * as m70 from "./071_item_placement_requests";
import * as m71 from "./072_hot_path_read_indexes_2026_12_29";
import * as m72 from "./073_harness_queue_turn_next_attempt_at";
import * as m73 from "./074_bestiary_catalog";
import * as m74 from "./075_account_token_target";
import * as m75 from "./076_rpg_mechanics_optins";

/** Migration name (filename without .ts) -> module, in declared order. Static list so compiled bundles need no directory scan. Add entries when adding migration files. */
export const schemaMigrations: Record<string, Migration> = {
  "001_core": m0,
  "002_worlds": m1,
  "003_actors": m2,
  "004_characters": m3,
  "005_chat": m4,
  "006_crafting_rpg": m5,
  "007_generation_assets": m6,
  "008_mesh_federation": m7,
  "009_ivss": m8,
  "010_agent": m9,
  "011_locations_factions_npc": m10,
  "012_content_blog": m11,
  "013_moderation_nsfw": m12,
  "014_support_singletons": m13,
  "015_honeypot_classification": m14,
  "016_mesh_intel_reports": m15,
  "017_plugin_state_origin_key": m16,
  "018_harness_runs_calls": m17,
  "019_restart_sweep_owner_slug": m18,
  "020_background_jobs": m19,
  "021_scenario_fragments_provider_job_id": m20,
  "022_lore_access_profile": m21,
  "023_harness_queue_turn_priority_model": m22,
  "024_account_email_verification": m23,
  "025_harness_queue_turn_deadline": m24,
  "026_harness_queue_turns_worktree_ref": m25,
  "027_user_worktree_grants": m26,
  "028_grading_characteristics": m27,
  "029_harness_queue_live_turn_key": m28,
  "030_game_states_location_id": m29,
  "031_mesh_peer_node_role": m30,
  "032_character_stats_actor_unique": m31,
  "033_character_intimacy_global_unique": m32,
  "034_inbound_acp_sessions": m33,
  "035_chat_branch_capability_grants": m34,
  "036_mfa_totp_factor": m35,
  "037_harness_queue_turn_effort": m36,
  "038_acp_session_effort": m37,
  "039_harness_run_join_keys": m38,
  "040_data_migrations_pk_from_version": m39,
  "041_branch_scoped_snapshots": m40,
  "042_pending_messages": m41,
  "043_migration_content_hashes": m42,
  "044_asset_review_state": m43,
  "045_chat_author_note": m44,
  "046_actor_source_columns": m45,
  "047_harness_external_transcripts": m46,
  "048_asset_phash": m47,
  "049_lore_fts": m48,
  "050_harness_queue_persona": m49,
  "051_hot_path_indexes": m50,
  "052_rag_chunks": m51,
  "053_saved_searches": m52,
  "054_scenario_assemblies_unique_version": m53,
  "055_asset_lifecycle_and_cron_catchup": m54,
  "056_maintenance_state": m55,
  "057_harness_usage_flavor": m56,
  "058_battle_prose": m57,
  "059_world_system_prompt": m58,
  "060_quest_offered_giver_assignee": m59,
  "061_selected_swipe_index": m60,
  "062_npc_action_events": m61,
  "063_hot_path_queue_and_message_indexes": m62,
  "064_plan_item_due_priority_recurrence": m63,
  "065_user_email_unique": m64,
  "066_npc_action_events_world_created_index": m65,
  "067_chat_backgrounds_world_id": m66,
  "068_project_registry": m67,
  "069_actor_items_item_link": m68,
  "070_items_approved_at": m69,
  "071_item_placement_requests": m70,
  "072_hot_path_read_indexes_2026_12_29": m71,
  "073_harness_queue_turn_next_attempt_at": m72,
  "074_bestiary_catalog": m73,
  "075_account_token_target": m74,
  "076_rpg_mechanics_optins": m75,
};
