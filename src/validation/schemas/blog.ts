// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Blog route validation schemas.
 */

import { t, } from "elysia";
import { Name, } from "./primitives";

// ── Blog schemas ──────────────────────────────────────────

export const BlogPostCreateBody = t.Object({
  title: Name,
  body: t.String({ minLength: 1, maxLength: 20_000, },),
  visibility: t.Optional(t.String({ maxLength: 64, },),),
  category: t.Optional(t.String({ maxLength: 64, },),),
  world_id: t.Optional(t.String({ format: "uuid", },),),
  character_id: t.Optional(t.String({ format: "uuid", },),),
},);

export const BlogPostUpdateBody = t.Object({
  title: t.Optional(Name,),
  body: t.Optional(t.String({ maxLength: 20_000, },),),
  visibility: t.Optional(t.String({ maxLength: 64, },),),
  category: t.Optional(t.String({ maxLength: 64, },),),
  status: t.Optional(t.String({ maxLength: 64, },),),
},);

export const BlogPostStatusBody = t.Object({
  status: t.String({ maxLength: 64, },),
},);

export const BlogCommentCreateBody = t.Object({
  body: t.String({ minLength: 1, maxLength: 5000, },),
  parent_comment_id: t.Optional(t.String({ format: "uuid" }),),
},);

export const BlogPostResponse = t.Object({
  id: t.String({ format: "uuid" },),
  title: t.String(),
  body: t.String(),
  author_id: t.String(),
  status: t.String(),
  visibility: t.String(),
  created_at: t.String(),
  updated_at: t.String(),
},);

export const BlogCommentResponse = t.Recursive((self) =>
  t.Object({
    id: t.String({ format: "uuid" },),
    post_id: t.String(),
    author_id: t.String(),
    body: t.String(),
    status: t.String(),
    parent_comment_id: t.Optional(t.String({ format: "uuid" }),),
    created_at: t.String(),
    children: t.Optional(t.Array(self)),
  },),
);