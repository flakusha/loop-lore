// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Bounds regression tests for every user-supplied `t.String` request field
 * that gained a `maxLength` (E-12 follow-up wave next-wave-1222f, lane C).
 * Table-driven: for each bounded field the cap is accepted and cap+1 rejected.
 */
import { describe, expect, test, } from "bun:test";
import { Value, } from "@sinclair/typebox/value";
import type { TSchema, } from "@sinclair/typebox";
import { InviteCreateBody, InviteJoinParams, } from "./invites";
import {
  IssueChallengeBody,
  TotpConfirmBody,
  TotpVerifyBody,
  VerifyFactorBody,
} from "./auth";
import {
  BranchMergeContinueBody,
  BranchMergeInitiateBody,
  BranchMergePreviewBody,
  MergeContentEntrySchema,
  MergeSourceTipSchema,
} from "./branch-merges";
import { MessageForwardBody, } from "./messages";
import { AdminTemplateCreateBody, AdminTemplateUpdateBody, } from "./admin-templates";
import { ApiKeyCreateBody, } from "./api-keys";
import {
  EmotionAvatarActorParams,
  RegenerateEmotionAvatarsBody,
} from "./emotion-avatars";
import { EntityCreateBody, } from "./entities";
import { AdminModelDownloadPlanBody, } from "./model-download";
import { RagQueryBody, } from "./rag";
import { StoryTurnCreateBody, } from "./story";
import {
  WorldSetupInventoryItemSchema,
  WorldSetupLoreEntrySchema,
  WorldSetupUpsertBody,
} from "./world-setup";
import {
  GameStateAnalysisSchema,
  GameStateEntitySchema,
  GameStateItemSchema,
  GameStateSchema,
} from "./world-state";

/** One bounded field: `make(len)` builds a valid body with the field at `len`. */
interface BoundCase {
  readonly name: string;
  readonly schema: TSchema;
  readonly cap: number;
  readonly make: (len: number,) => unknown;
}

const CASES: BoundCase[] = [
  // invites.ts — invite code generator emits 8 chars (src/chat/invites/code.ts)
  {
    name: "invites.InviteJoinParams.code",
    schema: InviteJoinParams,
    cap: 64,
    make: (len,) => ({ code: "A".repeat(len,), })
  },
  {
    name: "invites.InviteCreateBody.expiresAt",
    schema: InviteCreateBody,
    cap: 64,
    make: (len,) => ({ expiresAt: "2".repeat(len,), })
  },
  // auth.ts — MFA factor/challenge ids, sibling code cap 64 (TotpConfirmBody)
  {
    name: "auth.IssueChallengeBody.factorId",
    schema: IssueChallengeBody,
    cap: 255,
    make: (len,) => ({
      factorId: "f".repeat(len,),
      channel: "email",
      destination: "user@example.com",
      purpose: "login",
    })
  },
  {
    name: "auth.VerifyFactorBody.challengeId",
    schema: VerifyFactorBody,
    cap: 255,
    make: (len,) => ({
      challengeId: "c".repeat(len,),
      code: "123456",
      purpose: "login",
    })
  },
  {
    name: "auth.VerifyFactorBody.code",
    schema: VerifyFactorBody,
    cap: 64,
    make: (len,) => ({
      challengeId: "c",
      code: "9".repeat(len,),
      purpose: "login",
    })
  },
  {
    name: "auth.TotpConfirmBody.factorId",
    schema: TotpConfirmBody,
    cap: 255,
    make: (len,) => ({ factorId: "f".repeat(len,), code: "123456", })
  },
  {
    name: "auth.TotpVerifyBody.factorId",
    schema: TotpVerifyBody,
    cap: 255,
    make: (len,) => ({
      factorId: "f".repeat(len,),
      code: "123456",
      purpose: "login",
    })
  },
  // branch-merges.ts — message ids are uuids; branch names capped at 120
  {
    name: "branch-merges.MergeSourceTipSchema.tipMessageId",
    schema: MergeSourceTipSchema,
    cap: 36,
    make: (len,) => ({ tipMessageId: "0".repeat(len,), })
  },
  {
    name: "branch-merges.MergeSourceTipSchema.branchId",
    schema: MergeSourceTipSchema,
    cap: 36,
    make: (len,) => ({ tipMessageId: "0", branchId: "0".repeat(len,), })
  },
  {
    name: "branch-merges.BranchMergeInitiateBody.idempotencyKey",
    schema: BranchMergeInitiateBody,
    cap: 255,
    make: (len,) => ({
      mode: "combined",
      sourceTips: [{ tipMessageId: "0", }, { tipMessageId: "1", },],
      idempotencyKey: "k".repeat(len,),
    })
  },
  {
    name: "branch-merges.MergeContentEntrySchema.role",
    schema: MergeContentEntrySchema,
    cap: 32,
    make: (len,) => ({ role: "r".repeat(len,), content: "text", })
  },
  {
    name: "branch-merges.BranchMergeContinueBody.prompt",
    schema: BranchMergeContinueBody,
    cap: 20_000,
    make: (len,) => ({ prompt: "p".repeat(len,), })
  },
  {
    name: "branch-merges.BranchMergeContinueBody.actorId",
    schema: BranchMergeContinueBody,
    cap: 36,
    make: (len,) => ({ actorId: "a".repeat(len,), })
  },
  // messages.ts — chats.id is a uuid; idempotency sibling cap 255
  {
    name: "messages.MessageForwardBody.targetChatId",
    schema: MessageForwardBody,
    cap: 36,
    make: (len,) => ({ targetChatId: "c".repeat(len,), })
  },
  // admin-templates.ts — Name 255; template body text is large text
  {
    name: "admin-templates.AdminTemplateCreateBody.name",
    schema: AdminTemplateCreateBody,
    cap: 255,
    make: (len,) => ({ name: "n".repeat(len,), content: "text", })
  },
  {
    name: "admin-templates.AdminTemplateCreateBody.content",
    schema: AdminTemplateCreateBody,
    cap: 20_000,
    make: (len,) => ({ name: "n", content: "x".repeat(len,), })
  },
  {
    name: "admin-templates.AdminTemplateUpdateBody.name",
    schema: AdminTemplateUpdateBody,
    cap: 255,
    make: (len,) => ({ name: "n".repeat(len,), })
  },
  {
    name: "admin-templates.AdminTemplateUpdateBody.content",
    schema: AdminTemplateUpdateBody,
    cap: 20_000,
    make: (len,) => ({ content: "x".repeat(len,), })
  },
  // api-keys.ts — provider_name column; sibling MAX_GM_PROVIDER 128
  {
    name: "api-keys.ApiKeyCreateBody.name",
    schema: ApiKeyCreateBody,
    cap: 255,
    make: (len,) => ({ name: "n".repeat(len,), provider: "openai", api_key: "sk-x", })
  },
  {
    name: "api-keys.ApiKeyCreateBody.provider",
    schema: ApiKeyCreateBody,
    cap: 128,
    make: (len,) => ({ name: "n", provider: "p".repeat(len,), api_key: "sk-x", })
  },
  // emotion-avatars.ts — actor/avatar ids are uuids
  {
    name: "emotion-avatars.RegenerateEmotionAvatarsBody.baseAvatarId",
    schema: RegenerateEmotionAvatarsBody,
    cap: 36,
    make: (len,) => ({ replace: "slot", baseAvatarId: "a".repeat(len,), })
  },
  {
    name: "emotion-avatars.RegenerateEmotionAvatarsBody.emotions items",
    schema: RegenerateEmotionAvatarsBody,
    cap: 64,
    make: (len,) => ({ replace: "append", emotions: ["e".repeat(len,),], })
  },
  {
    name: "emotion-avatars.RegenerateEmotionAvatarsBody.seedStrategy",
    schema: RegenerateEmotionAvatarsBody,
    cap: 32,
    make: (len,) => ({ replace: "slot", seedStrategy: "s".repeat(len,), })
  },
  {
    name: "emotion-avatars.EmotionAvatarActorParams.actorId",
    schema: EmotionAvatarActorParams,
    cap: 36,
    make: (len,) => ({ actorId: "a".repeat(len,), })
  },
  // entities.ts — entity ids are uuids
  {
    name: "entities.EntityCreateBody.entityId",
    schema: EntityCreateBody,
    cap: 36,
    make: (len,) => ({ entityId: "e".repeat(len,), })
  },
  // lore.LoreEntrySchema.content case dropped: shared response schema, cap removed per review
  // model-download.ts — sha256 is exactly 64 hex chars
  {
    name: "model-download.AdminModelDownloadPlanBody.expectedSha256",
    schema: AdminModelDownloadPlanBody,
    cap: 64,
    make: (len,) => ({ repo: "owner/model", role: "diffusion_models", expectedSha256: "a".repeat(len,), })
  },
  // rag.ts — retrieval query shares the description-length cap
  {
    name: "rag.RagQueryBody.query",
    schema: RagQueryBody,
    cap: 5000,
    make: (len,) => ({ query: "q".repeat(len,), })
  },
  {
    name: "rag.RagQueryBody.scope.worldId",
    schema: RagQueryBody,
    cap: 36,
    make: (len,) => ({ query: "q", scope: { worldId: "w".repeat(len,), }, })
  },
  {
    name: "rag.RagQueryBody.scope.chatId",
    schema: RagQueryBody,
    cap: 36,
    make: (len,) => ({ query: "q", scope: { chatId: "c".repeat(len,), }, })
  },
  // story.ts — turn content is large text
  {
    name: "story.StoryTurnCreateBody.content",
    schema: StoryTurnCreateBody,
    cap: 20_000,
    make: (len,) => ({ type: "narration", content: "x".repeat(len,), })
  },
  // world-setup.ts — inventory item ids reference entities (uuid)
  {
    name: "world-setup.WorldSetupInventoryItemSchema.item_id",
    schema: WorldSetupInventoryItemSchema,
    cap: 36,
    make: (len,) => ({ item_id: "i".repeat(len,), quantity: 1, })
  },
  {
    name: "world-setup.WorldSetupInventoryItemSchema.name",
    schema: WorldSetupInventoryItemSchema,
    cap: 255,
    make: (len,) => ({ item_id: "i", name: "n".repeat(len,), quantity: 1, })
  },
  {
    name: "world-setup.WorldSetupLoreEntrySchema.name",
    schema: WorldSetupLoreEntrySchema,
    cap: 255,
    make: (len,) => ({ keys: [], content: "c", name: "n".repeat(len,), })
  },
  {
    name: "world-setup.WorldSetupLoreEntrySchema.keys items",
    schema: WorldSetupLoreEntrySchema,
    cap: 100,
    make: (len,) => ({ keys: ["k".repeat(len,),], content: "c", })
  },
  {
    name: "world-setup.WorldSetupLoreEntrySchema.content",
    schema: WorldSetupLoreEntrySchema,
    cap: 20_000,
    make: (len,) => ({ keys: [], content: "x".repeat(len,), })
  },
  {
    name: "world-setup.WorldSetupUpsertBody.backstory",
    schema: WorldSetupUpsertBody,
    cap: 20_000,
    make: (len,) => ({ backstory: "b".repeat(len,), })
  },
  {
    name: "world-setup.WorldSetupUpsertBody.scenarioOverride",
    schema: WorldSetupUpsertBody,
    cap: 20_000,
    make: (len,) => ({ scenarioOverride: "s".repeat(len,), })
  },
  {
    name: "world-setup.WorldSetupUpsertBody.systemPromptOverride",
    schema: WorldSetupUpsertBody,
    cap: 20_000,
    make: (len,) => ({ systemPromptOverride: "s".repeat(len,), })
  },
  {
    name: "entities.EntityCreateBody.type",
    schema: EntityCreateBody,
    cap: 64,
    make: (len,) => ({ type: "t".repeat(len,), })
  },
  {
    name: "entities.EntityCreateBody.title",
    schema: EntityCreateBody,
    cap: 255,
    make: (len,) => ({ title: "t".repeat(len,), })
  },
  // world-state.ts — names/labels/captions capped (display text; ids are opaque LLM tokens, uncapped)
  {
    name: "world-state.GameStateEntitySchema.name",
    schema: GameStateEntitySchema,
    cap: 255,
    make: (len,) => ({ id: "e", name: "n".repeat(len,), kind: "npc", x: 0, y: 0, })
  },
  {
    name: "world-state.GameStateEntitySchema.color",
    schema: GameStateEntitySchema,
    cap: 32,
    make: (len,) => ({
      id: "e",
      name: "n",
      kind: "npc",
      x: 0,
      y: 0,
      color: "#".repeat(len,),
    })
  },
  {
    name: "world-state.GameStateEntitySchema.label",
    schema: GameStateEntitySchema,
    cap: 255,
    make: (len,) => ({
      id: "e",
      name: "n",
      kind: "npc",
      x: 0,
      y: 0,
      label: "l".repeat(len,),
    })
  },
  {
    name: "world-state.GameStateItemSchema.name",
    schema: GameStateItemSchema,
    cap: 255,
    make: (len,) => ({ id: "i", name: "n".repeat(len,), x: 0, y: 0, })
  },
  {
    name: "world-state.GameStateSchema.caption",
    schema: GameStateSchema,
    cap: 5000,
    make: (len,) => ({
      grid: { width: 8, height: 8, },
      entities: [],
      caption: "c".repeat(len,),
    })
  },
  // world-state response-side id/mapId/entityId cases dropped per review
  {
    name: "world-state.GameStateAnalysisSchema.caption",
    schema: GameStateAnalysisSchema,
    cap: 5000,
    make: (len,) => ({ movements: [], added: [], removed: [], caption: "c".repeat(len,), })
  },
  {
    name: "world-state.GameStateAnalysisSchema.added/removed items",
    schema: GameStateAnalysisSchema,
    cap: 255,
    make: (len,) => ({
      movements: [],
      added: ["a".repeat(len,),],
      removed: ["r".repeat(len,),],
    })
  },
  // BranchMergePreviewBody.styleHint is already capped; keeps the table honest.
  {
    name: "branch-merges.BranchMergePreviewBody.styleHint (already capped)",
    schema: BranchMergePreviewBody,
    cap: 500,
    make: (len,) => ({ styleHint: "s".repeat(len,), })
  },
];

describe("request bounds regression (E-12 lane C)", () => {
  test("every bounded field accepts its cap", () => {
    for (const c of CASES) {
      expect(Value.Check(c.schema, c.make(c.cap,),), `{cap ok} ${c.name}`,)
        .toBe(true,);
    }
  },);

  test("every bounded field rejects cap+1", () => {
    for (const c of CASES) {
      expect(Value.Check(c.schema, c.make(c.cap + 1,),), `{cap+1 rejected} ${c.name}`,)
        .toBe(false,);
    }
  },);

  test("case table is non-empty and has unique names", () => {
    expect(CASES.length,).toBeGreaterThan(30,);
    expect(new Set(CASES.map((c,) => c.name,),).size,).toBe(CASES.length,);
  },);
},);
