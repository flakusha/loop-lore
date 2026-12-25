// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Body schema for the three admin ACP profile CRUD endpoints. Kept apart
 * from the settings response schema so both files stay inside their code
 * budget; the route imports this module directly.
 */
import { type Static, Type, } from "@sinclair/typebox";

/** Body for the three admin profile CRUD endpoints. No credential fields. */
export const HarnessProfileCrudBody = Type.Object({
  action: Type.Union([Type.Literal("add",), Type.Literal("edit",), Type.Literal("delete",),],),
  name: Type.String({ minLength: 1, },),
  changes: Type.Optional(Type.Object({
    flavor: Type.Optional(Type.String({ minLength: 1, },),),
    transport: Type.Optional(Type.Literal("acp",),),
    authMode: Type.Optional(Type.Union([
      Type.Literal("api-key",),
      Type.Literal("byok",),
      Type.Literal("local",),
      Type.Literal("subscription",),
      Type.Literal("subscription-signin",),
    ],),),
    tiers: Type.Optional(Type.Record(
      Type.String(),
      Type.Object({
        model: Type.String({ minLength: 1, },),
        capabilities: Type.Array(Type.Union([Type.Literal("tools",), Type.Literal("thinking",),],),),
      },),
    ),),
    enabled: Type.Optional(Type.Boolean(),),
    tosGrayzoneAcknowledged: Type.Optional(Type.Boolean(),),
  },),),
},);

/** Static view of {@link HarnessProfileCrudBody}. */
export type HarnessProfileCrudBodyView = Static<typeof HarnessProfileCrudBody>;
