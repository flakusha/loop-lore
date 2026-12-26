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
import * as m24 from "./025_account_token_channel";
import * as m25 from "./026_harness_queue_turn_deadline";
import * as m26 from "./027_harness_queue_turns_worktree_ref";
import * as m27 from "./028_user_worktree_grants";
import * as m28 from "./029_grading_characteristics";
import * as m29 from "./030_harness_queue_live_turn_key";
import * as m30 from "./031_game_states_location_id";
import * as m31 from "./032_mesh_peer_node_role";
import * as m32 from "./033_character_stats_actor_unique";
import * as m33 from "./034_character_intimacy_global_unique";
import * as m34 from "./035_inbound_acp_sessions";
import * as m35 from "./036_chat_branch_capability_grants";
import * as m36 from "./037_mfa_totp_factor";
import * as m37 from "./038_harness_queue_turn_effort";
import * as m38 from "./039_acp_session_effort";
import * as m39 from "./040_harness_run_join_keys";
import * as m40 from "./041_data_migrations_pk_from_version";
import * as m41 from "./042_branch_scoped_snapshots";
import * as m42 from "./043_pending_messages";
import * as m43 from "./044_migration_content_hashes";
import * as m44 from "./045_asset_review_state";
import * as m45 from "./046_chat_author_note";
import * as m46 from "./047_actor_source_columns";
import * as m47 from "./048_harness_external_transcripts";
import * as m48 from "./049_asset_phash";
import * as m49 from "./050_lore_fts";
import * as m50 from "./051_harness_queue_persona";
import * as m51 from "./052_hot_path_indexes";
import * as m52 from "./053_rag_chunks";
import * as m53 from "./054_saved_searches";
import * as m54 from "./055_scenario_assemblies_unique_version";
import * as m55 from "./056_asset_lifecycle_and_cron_catchup";
import * as m56 from "./057_assets_archive_flag";
import * as m57 from "./058_maintenance_state";
import * as m58 from "./059_harness_usage_flavor";
import * as m59 from "./060_battle_prose";
import * as m60 from "./061_world_system_prompt";
import * as m61 from "./062_quest_offered_giver_assignee";
import * as m62 from "./063_selected_swipe_index";
import * as m63 from "./064_npc_action_events";
import * as m64 from "./065_hot_path_queue_and_message_indexes";
import * as m65 from "./066_plan_item_due_priority_recurrence";
import * as m66 from "./067_user_email_unique";
import * as m67 from "./068_npc_action_events_world_created_index";
import * as m68 from "./069_chat_backgrounds_world_id";
import * as m69 from "./070_project_registry";
import * as m70 from "./071_instance_projects";
import * as m71 from "./072_instance_projects_credential_id";
import * as m72 from "./073_actor_items_item_link";
import * as m73 from "./074_items_approved_at";
import * as m74 from "./075_item_placement_requests";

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
  "025_account_token_channel": m24,
  "026_harness_queue_turn_deadline": m25,
  "027_harness_queue_turns_worktree_ref": m26,
  "028_user_worktree_grants": m27,
  "029_grading_characteristics": m28,
  "030_harness_queue_live_turn_key": m29,
  "031_game_states_location_id": m30,
  "032_mesh_peer_node_role": m31,
  "033_character_stats_actor_unique": m32,
  "034_character_intimacy_global_unique": m33,
  "035_inbound_acp_sessions": m34,
  "036_chat_branch_capability_grants": m35,
  "037_mfa_totp_factor": m36,
  "038_harness_queue_turn_effort": m37,
  "039_acp_session_effort": m38,
  "040_harness_run_join_keys": m39,
  "041_data_migrations_pk_from_version": m40,
  "042_branch_scoped_snapshots": m41,
  "043_pending_messages": m42,
  "044_migration_content_hashes": m43,
  "045_asset_review_state": m44,
  "046_chat_author_note": m45,
  "047_actor_source_columns": m46,
  "048_harness_external_transcripts": m47,
  "049_asset_phash": m48,
  "050_lore_fts": m49,
  "051_harness_queue_persona": m50,
  "052_hot_path_indexes": m51,
  "053_rag_chunks": m52,
  "054_saved_searches": m53,
  "055_scenario_assemblies_unique_version": m54,
  "056_asset_lifecycle_and_cron_catchup": m55,
  "057_assets_archive_flag": m56,
  "058_maintenance_state": m57,
  "059_harness_usage_flavor": m58,
  "060_battle_prose": m59,
  "061_world_system_prompt": m60,
  "062_quest_offered_giver_assignee": m61,
  "063_selected_swipe_index": m62,
  "064_npc_action_events": m63,
  "065_hot_path_queue_and_message_indexes": m64,
  "066_plan_item_due_priority_recurrence": m65,
  "067_user_email_unique": m66,
  "068_npc_action_events_world_created_index": m67,
  "069_chat_backgrounds_world_id": m68,
  "070_project_registry": m69,
  "071_instance_projects": m70,
  "072_instance_projects_credential_id": m71,
  "073_actor_items_item_link": m72,
  "074_items_approved_at": m73,
  "075_item_placement_requests": m74,
};
