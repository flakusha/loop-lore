// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { asError, safeResponseJson, } from "../../utils";
import {
  type BlogComment,
  type BlogCommentModerationStatus,
  type BlogPost,
  type BlogPostModerationStatus,
  type BlogSource,
  type BlogState,
} from "./blog-types";
import { apiFetch, } from "./htmx";
import { t, } from "./i18n";
import { jsonBody, } from "./json";

import { log as rootLog, } from "./logger";

const log = rootLog.child({ module: "blog", },);

export type {
  BlogComment,
  BlogCommentModerationStatus,
  BlogPost,
  BlogPostModerationStatus,
  BlogSource,
  BlogState,
} from "./blog-types";

/**
 * Monotonic detail guard: the newest post-detail read wins, so a slow earlier
 * response can never overwrite the comments/sources of the post now on screen.
 */
let detailSeq = 0;

const dispatch: BlogState["$dispatch"] = (event, detail,) => {
  document.dispatchEvent(new CustomEvent(event, { detail, },),);
};

export const blogStore: BlogState = {
  _blogPosts: [],
  _blogPost: null,
  _blogComments: [],
  _blogSources: [],
  _blogFilter: "",
  _blogTag: null,
  _blogAuthor: null,
  _blogFollowStatus: {},
  _blogLoading: false,
  _blogError: "",

  $dispatch: dispatch,

  /**
   * @param {string | null} authorId - when provided (null clears), filters
   *   the server list via its existing ?author_id= branch.
   * @throws {Error}
   * @returns {Promise<void>}
   */
  async loadPosts(authorId?: string | null,) {
    if (authorId !== undefined) { this._blogAuthor = authorId; }
    this._blogLoading = true;
    this._blogError = "";
    try {
      const qs = this._blogAuthor !== null ? `?author_id=${encodeURIComponent(this._blogAuthor,)}` : "";
      const res = await apiFetch(`/api/v1/blog/posts${qs}`,);
      if (!res.ok) { throw new Error(t("errors.loadFailed",),); }
      const data: unknown = await safeResponseJson(res,) as any;
      if (data === null) { throw new Error("Malformed JSON response",); }
      this._blogPosts = Array.isArray(data,) ? (data as BlogPost[]) : ((data as { posts?: BlogPost[] }).posts ?? []);
      this.$dispatch("blog-posts-loaded", { posts: this._blogPosts, },);
    } catch (e) {
      this._blogError = asError(e,).message;
      log.error("loadPosts failed: " + this._blogError,);
    } finally {
      this._blogLoading = false;
    }
  },

  /**
   * @param {string} query
   * @returns {Promise<void>}
   */
  async searchPosts(query: string,) {
    this._blogFilter = query;
    if (this._blogPosts.length === 0) {
      await this.loadPosts();
    }

    this.$dispatch("blog-posts-loaded", { posts: this.visiblePosts(), },);
  },

  /**
   * @returns {BlogPost[]}
   */
  visiblePosts() {
    const q = this._blogFilter.trim().toLowerCase();
    return this._blogPosts.filter((p,) => {
      if (this._blogAuthor !== null && p.author_id !== this._blogAuthor) { return false; }
      if (this._blogTag !== null && !(p.tags ?? []).includes(this._blogTag,)) { return false; }
      if (q === "") { return true; }
      return p.title.toLowerCase().includes(q,) || p.body.toLowerCase().includes(q,);
    },);
  },

  /**
   * @param {string} id
   * @throws {Error}
   * @returns {Promise<void>}
   */
  async loadPost(id: string,) {
    const seq = ++detailSeq;
    this._blogLoading = true;
    this._blogError = "";
    try {
      const res = await apiFetch(`/api/v1/blog/posts/${encodeURIComponent(id,)}`,);
      if (!res.ok) { throw new Error(t("errors.notFound",),); }
      const data: unknown = await safeResponseJson(res,) as any;
      if (data === null) { throw new Error("Malformed JSON response",); }
      if (seq !== detailSeq) { return; }
      this._blogPost = Array.isArray(data,) ? null : ((data as { post?: BlogPost }).post ?? (data as BlogPost));
    } catch (e) {
      if (seq === detailSeq) { this._blogError = asError(e,).message; }
    } finally {
      if (seq === detailSeq) { this._blogLoading = false; }
    }
  },

  /**
   * @param {unknown} input
   * @throws {Error}
   * @returns {Promise<void>}
   */
  async createPost(input,) {
    this._blogLoading = true;
    this._blogError = "";
    try {
      const res = await apiFetch("/api/v1/blog/posts", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody(input,),
      },);

      if (!res.ok) { throw new Error(t("errors.createFailed",),); }
      const data: unknown = await safeResponseJson(res,) as any;
      const post = data === null || data === undefined
        ? null
        : ((data as { post?: BlogPost }).post ?? (data as BlogPost));

      if (post) { this._blogPosts.unshift(post,); }
      this.$dispatch("blog-post-created", { post, },);
    } catch (e) {
      this._blogError = asError(e,).message;
    } finally {
      this._blogLoading = false;
    }
  },

  /**
   * @param {string} postId
   * @param {string} body
   * @param {string} parent_comment_id
   * @throws {Error}
   * @returns {Promise<void>}
   */
  async createComment(postId: string, body: string, parent_comment_id?: string,) {
    this._blogError = "";
    try {
      const res = await apiFetch(`/api/v1/blog/posts/${encodeURIComponent(postId,)}/comments`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ body, parent_comment_id, },),
      },);

      if (!res.ok) { throw new Error(t("errors.createFailed",),); }
      const comment = await safeResponseJson(res,) as any;
      if (comment === null) { throw new Error("Malformed JSON response",); }
      await this.listComments(postId,);
      this.$dispatch("blog-comment-created", { comment, },);
    } catch (e) {
      this._blogError = asError(e,).message;
    }
  },

  /**
   * @param {string} postId
   * @throws {Error}
   * @returns {Promise<void>}
   */
  async listComments(postId: string,) {
    const seq = ++detailSeq;
    try {
      const res = await apiFetch(`/api/v1/blog/posts/${encodeURIComponent(postId,)}/comments`,);
      if (!res.ok) { throw new Error(t("errors.loadFailed",),); }
      const data: unknown = await safeResponseJson(res,) as any;
      if (data === null) { throw new Error("Malformed JSON response",); }
      if (seq !== detailSeq) { return; }
      this._blogComments = Array.isArray(data,)
        ? (data as BlogComment[])
        : ((data as { comments?: BlogComment[] }).comments ?? []);
    } catch (e) {
      if (seq === detailSeq) { this._blogError = asError(e,).message; }
    }
  },

  /**
   * @param {string} authorId
   * @throws {Error}
   * @returns {Promise<void>}
   */
  async followAuthor(authorId: string,) {
    this._blogError = "";
    try {
      const res = await apiFetch(`/api/v1/blog/follow/${encodeURIComponent(authorId,)}`, { method: "POST", },);
      if (!res.ok) { throw new Error(t("errors.createFailed",),); }
      this._blogFollowStatus[authorId] = true;
      this.$dispatch("blog-follow-changed", { authorId, following: true, },);
    } catch (e) {
      this._blogError = asError(e,).message;
    }
  },

  /**
   * @param {string} authorId
   * @throws {Error}
   * @returns {Promise<void>}
   */
  async unfollowAuthor(authorId: string,) {
    this._blogError = "";
    try {
      const res = await apiFetch(`/api/v1/blog/follow/${encodeURIComponent(authorId,)}`, { method: "DELETE", },);
      if (!res.ok) { throw new Error(t("errors.createFailed",),); }
      this._blogFollowStatus[authorId] = false;
      this.$dispatch("blog-follow-changed", { authorId, following: false, },);
    } catch (e) {
      this._blogError = asError(e,).message;
    }
  },

  /**
   * @param {string} authorId
   * @returns {Promise<boolean>}
   */
  async getFollowStatus(authorId: string,) {
    try {
      const res = await apiFetch(`/api/v1/blog/follow/${encodeURIComponent(authorId,)}/status`,);
      if (!res.ok) { return this._blogFollowStatus[authorId] ?? false; }
      const data = await safeResponseJson(res,) as { following?: boolean };
      if (data === null) { throw new Error("Malformed JSON response",); }
      const following = data.following ?? false;
      this._blogFollowStatus[authorId] = following;
      return following;
    } catch {
      return this._blogFollowStatus[authorId] ?? false;
    }
  },

  /**
   * Admin moderation: PATCH the comment status and mirror it locally.
   * @param {string} id
   * @param {BlogCommentModerationStatus} status
   * @throws {Error}
   * @returns {Promise<void>}
   */
  async moderateComment(id: string, status: BlogCommentModerationStatus,) {
    this._blogError = "";
    try {
      const res = await apiFetch(`/api/v1/blog/comments/${encodeURIComponent(id,)}/moderate`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ status, },),
      },);

      if (!res.ok) { throw new Error(t(res.status === 403 ? "errors.forbidden" : "errors.createFailed",),); }
      const walk = (list: BlogComment[],): void => {
        for (const c of list) {
          if (c.id === id) { c.status = status; }
          if (c.children !== undefined) { walk(c.children,); }
        }
      };

      walk(this._blogComments,);
      this.$dispatch("blog-comment-moderated", { id, status, },);
    } catch (e) {
      this._blogError = asError(e,).message;
    }
  },

  /**
   * Admin moderation: PATCH the post status and mirror it locally.
   * @param {string} id
   * @param {BlogPostModerationStatus} status
   * @throws {Error}
   * @returns {Promise<void>}
   */
  async moderatePost(id: string, status: BlogPostModerationStatus,) {
    this._blogError = "";
    try {
      const res = await apiFetch(`/api/v1/blog/posts/${encodeURIComponent(id,)}/moderate`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ status, },),
      },);

      if (!res.ok) { throw new Error(t(res.status === 403 ? "errors.forbidden" : "errors.createFailed",),); }
      const post = this._blogPosts.find((p,) => p.id === id) ?? (this._blogPost?.id === id ? this._blogPost : null);
      if (post !== null) { post.status = status; }
      this.$dispatch("blog-post-moderated", { id, status, },);
    } catch (e) {
      this._blogError = asError(e,).message;
    }
  },

  /**
   * @param {string} postId
   * @throws {Error}
   * @returns {Promise<void>}
   */
  async loadSources(postId: string,) {
    const seq = ++detailSeq;
    try {
      const res = await apiFetch(`/api/v1/blog/posts/${encodeURIComponent(postId,)}/sources`,);
      if (!res.ok) { throw new Error(t("errors.loadFailed",),); }
      const data = await safeResponseJson(res,) as { sources?: BlogSource[] };
      if (data === null) { throw new Error("Malformed JSON response",); }
      if (seq !== detailSeq) { return; }
      this._blogSources = data.sources ?? [];
    } catch (e) {
      if (seq === detailSeq) { this._blogError = asError(e,).message; }
    }
  },
};
