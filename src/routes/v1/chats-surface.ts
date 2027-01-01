// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * v1 chatsSurface barrel (split out: one Elysia chain per file keeps TS2589 away).
 */
import { Elysia, } from "elysia";
import type { RegisterPluginsOpts, } from "../../app/register-plugins";
import { featuresForOpts, } from "../../features/surface";
import { chatBackgroundsRoutes, } from "../chat-backgrounds";
import { chatContextRoutes, } from "../chat-context";
import { chatExportRoutes, } from "../chat-export";
import { chatMembershipRoutes, } from "../chat-membership";
import { chatPinRoutes, } from "../chat-pins";
import { chatSectionsRoutes, } from "../chat-sections";
import { chatsRoutes, } from "../chats";
import { pendingMessageRoutes, } from "../chats/pending-message";
import { datasetExportRoutes, } from "../datasets/export";
import { invitesRoutes, } from "../invites";
import { linkPreviewRoutes, } from "../link-previews";
import { messagePollRoutes, } from "../message-polls";
import { messageReactionsRoutes, } from "../message-reactions";
import { messageSeenRoutes, } from "../message-seen";
import { messagesRoutes, } from "../messages";
import { musicLinksRoutes, } from "../music-links";
import { scheduledRoutes, } from "../scheduled";
import { vnGenerateRoutes, } from "../vn-generate";
import { voiceNoteRoutes, } from "../voice-notes";
import { voiceTranscribeRoutes, } from "../voice-transcribe";
import { worldInvitesRoutes, } from "../world-invites";

/**
 * @param {RegisterPluginsOpts} opts
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { chats: { get: { body: unknown; params: {}; query: { ...; }; headers: unknown; response: { ...; }; }; }; }; } & ... ...}
 */
export function chatsSurface(opts: RegisterPluginsOpts,) {
  const { database, config, } = opts;
  const handleOpts = { database, config, };
  const prefix = "/api/v1";
  const app = new Elysia({ name: "v1-chats", },);
  if (!featuresForOpts(opts,).chat) { return app; }
  app.use(
    new Elysia({ name: "v1-chats-routes", },)
      // ── Chats & messages ─────────────────────────────────────
      .use(chatsRoutes(handleOpts, prefix,),)
      .use(pendingMessageRoutes(handleOpts, prefix,),)
      .use(messagesRoutes(handleOpts, prefix,),)
      .use(scheduledRoutes(handleOpts, prefix,),)
      .use(messageReactionsRoutes(handleOpts, prefix,),)
      .use(messagePollRoutes({ database, }, prefix,),)
      .use(linkPreviewRoutes({ database, }, prefix,),)
      .use(messageSeenRoutes({ database, }, prefix,),)
      .use(musicLinksRoutes(handleOpts, prefix,),)
      .use(chatMembershipRoutes(handleOpts, prefix,),)
      .use(chatSectionsRoutes(handleOpts, prefix,),)
      .use(chatBackgroundsRoutes(handleOpts, prefix,),)
      .use(chatPinRoutes(handleOpts, prefix,),)
      .use(chatExportRoutes(handleOpts, prefix,),)
      .use(datasetExportRoutes(handleOpts, prefix,),)
      .use(chatContextRoutes(handleOpts, prefix,),)
      .use(invitesRoutes(handleOpts, prefix,),)
      .use(worldInvitesRoutes(handleOpts, prefix,),)
      .use(vnGenerateRoutes({ database, config, }, prefix,),)
      .use(voiceNoteRoutes(handleOpts, prefix,),)
      .use(voiceTranscribeRoutes({ opts: handleOpts, prefix, },),),
  );

  return app;
}
