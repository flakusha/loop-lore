// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeResponseJson, } from "../../utils";
import { autoResize as autoResizeImpl, } from "../alpine/auto-resize";
import {
  type BlogComment,
  type BlogCommentModerationStatus,
  type BlogPost,
  type BlogPostModerationStatus,
  type BlogState,
  blogStore,
} from "../alpine/blog";
import { chatUtilsRender, } from "../alpine/chat-utils/render";
import { apiFetch, } from "../alpine/htmx";
import { log, } from "../alpine/logger";
import { escapeHtml, } from "../html-escape";

const blogLog = log.child({ module: "blog-page", },);

document.addEventListener("htmx:after:init", () => {
  blogLog.info("Blog page loaded",);
},);

declare global {
  var blogPage: () => BlogPageState;
}

/**
 * @returns {void}
 */
export function initBlogPage() {
  blogLog.info("initBlogPage",);
  void blogStore.loadPosts();
}

/** Flattened comment with reply depth for template rendering. */
interface FlatComment {
  comment: BlogComment;
  depth: number;
}

/** Alpine component state for the blog view (blog.html). */
interface BlogPageState {
  store: BlogState;
  /** Monotonic selection guard: a stale selectPost chain must not set `following`. */
  selectSeq: number;
  selectedPostId: string | null;
  replyTo: string | null;
  commentBody: string;
  showCreate: boolean;
  formTitle: string;
  formBody: string;
  formVisibility: string;
  formTags: string;
  formWorldId: string;
  formCharacterId: string;
  formError: string;
  following: boolean;
  /** True when /auth/me reports an admin-capable role (admin/solo/tester). */
  isAdmin: boolean;
  readonly posts: BlogPost[];
  readonly selected: BlogPost | null;
  init(): void;
  loadRole(): Promise<void>;
  selectPost(id: string,): Promise<void>;
  backToList(): void;
  setTag(tag: string | null,): void;
  setAuthor(authorId: string | null,): Promise<void>;
  moderateComment(id: string, status: BlogCommentModerationStatus,): Promise<void>;
  moderatePost(id: string, status: BlogPostModerationStatus,): Promise<void>;
  excerpt(body: string,): string;
  renderBody(body: string,): string;
  flatComments(): FlatComment[];
  commentCount(): number;
  startReply(commentId: string | null,): void;
  submitComment(): Promise<void>;
  toggleFollow(): Promise<void>;
  toggleCreate(): void;
  submitPost(): Promise<void>;
  /** Resize a textarea to fit its content. */
  autoResize(el: HTMLTextAreaElement,): void;
}

globalThis.blogPage = function(): BlogPageState {
  return {
    store: blogStore,
    selectSeq: 0,
    selectedPostId: null as string | null,
    replyTo: null as string | null,
    commentBody: "",
    showCreate: false,
    formTitle: "",
    formBody: "",
    formVisibility: "public",
    formTags: "",
    formWorldId: "",
    formCharacterId: "",
    formError: "",
    following: false,
    isAdmin: false,

    get posts() {
      return this.store.visiblePosts();
    },

    get selected() {
      if (this.selectedPostId === null) { return null; }
      return this.store._blogPosts.find((p,) => p.id === this.selectedPostId) ?? this.store._blogPost;
    },

    /**
     * @returns {void}
     */
    init() {
      initBlogPage();
      void this.loadRole();
    },

    /**
     * Resolve the admin flag from the existing /auth/me seam (same endpoint
     * user-info.ts uses); failure leaves moderation buttons hidden.
     * @returns {Promise<void>}
     */
    async loadRole() {
      try {
        const res = await apiFetch("/api/v1/auth/me",);
        if (!res.ok) { return; }
        const user = await safeResponseJson(res,) as { role?: string } | null;
        this.isAdmin = user?.role === "admin" || user?.role === "solo" || user?.role === "tester";
      } catch { /* keep buttons hidden */ }
    },

    /**
     * @param {string} id
     * @returns {Promise<void>}
     */
    async selectPost(id: string,) {
      const seq = ++this.selectSeq;
      this.selectedPostId = id;
      this.replyTo = null;
      this.showCreate = false;
      await this.store.loadPost(id,);
      if (seq !== this.selectSeq) { return; }
      const post = this.store._blogPost;
      const authorId = post !== null && post.id === id
        ? post.author_id
        : this.store._blogPosts.find((p,) => p.id === id)?.author_id;

      await this.store.listComments(id,);
      if (seq !== this.selectSeq) { return; }
      await this.store.loadSources(id,);
      if (seq !== this.selectSeq) { return; }
      const following = authorId === undefined ? false : await this.store.getFollowStatus(authorId,);
      // A newer selectPost may have run while this chain awaited — its post is
      // the one on screen, so this chain must not write the follow button.
      if (seq !== this.selectSeq) { return; }
      this.following = following;
    },

    /**
     * @returns {void}
     */
    backToList() {
      this.selectedPostId = null;
      this.replyTo = null;
    },

    /**
     * @param {string | null} tag
     * @returns {void}
     */
    setTag(tag: string | null,) {
      this.store._blogTag = tag;
    },

    /**
     * @param {string | null} authorId
     * @returns {Promise<void>}
     */
    async setAuthor(authorId: string | null,) {
      this.selectedPostId = null;
      await this.store.loadPosts(authorId,);
    },

    /**
     * @param {string} id
     * @param {BlogCommentModerationStatus} status
     * @returns {Promise<void>}
     */
    async moderateComment(id: string, status: BlogCommentModerationStatus,) {
      await this.store.moderateComment(id, status,);
      if (this.selectedPostId !== null && (this.store._blogError === "" || this.store._blogError === null)) {
        await this.store.listComments(this.selectedPostId,);
      }
    },

    /**
     * @param {string} id
     * @param {BlogPostModerationStatus} status
     * @returns {Promise<void>}
     */
    async moderatePost(id: string, status: BlogPostModerationStatus,) {
      await this.store.moderatePost(id, status,);
      if (this.store._blogError === "" || this.store._blogError === null) {
        await this.store.loadPosts();
      }
    },

    /**
     * @param {string} body
     * @returns {string}
     */
    excerpt(body: string,): string {
      return body.length > 200 ? body.slice(0, 200,) + "…" : body;
    },

    /**
     * @param {string} body
     * @returns {string}
     */
    renderBody(body: string,): string {
      return chatUtilsRender.renderMarkdown?.(body,) ?? escapeHtml(body,);
    },

    /**
     * @returns {FlatComment[]}
     */
    flatComments(): FlatComment[] {
      const out: FlatComment[] = [];
      const walk = (list: BlogComment[], depth: number,): void => {
        for (const c of list) {
          out.push({ comment: c, depth, },);
          if (c.children !== undefined && c.children.length > 0) { walk(c.children, depth + 1,); }
        }
      };

      walk(this.store._blogComments, 0,);
      return out;
    },

    /**
     * @returns {number}
     */
    commentCount(): number {
      return this.flatComments().length;
    },

    /**
     * @param {string | null} commentId
     * @returns {void}
     */
    startReply(commentId: string | null,) {
      this.replyTo = commentId;
    },

    /**
     * @returns {Promise<void>}
     */
    async submitComment() {
      if (this.selectedPostId === null || this.commentBody.trim() === "") { return; }
      await this.store.createComment(this.selectedPostId, this.commentBody.trim(), this.replyTo ?? undefined,);
      this.commentBody = "";
      this.replyTo = null;
    },

    /**
     * @returns {Promise<void>}
     */
    async toggleFollow() {
      const post = this.selected;
      if (post === null || post === undefined) { return; }
      if (this.following) {
        await this.store.unfollowAuthor(post.author_id,);
      } else {
        await this.store.followAuthor(post.author_id,);
      }

      this.following = await this.store.getFollowStatus(post.author_id,);
    },

    /**
     * @returns {void}
     */
    toggleCreate() {
      this.showCreate = !this.showCreate;
      this.formError = "";
    },

    /**
     * @returns {Promise<void>}
     */
    async submitPost() {
      this.formError = "";
      if (this.formTitle.trim() === "" || this.formBody.trim() === "") {
        this.formError = "create";
        return;
      }

      const tags = this.formTags.split(",",).map((s,) => s.trim()).filter((s,) => s !== "");
      await this.store.createPost({
        title: this.formTitle.trim(),
        body: this.formBody.trim(),
        visibility: this.formVisibility,
        world_id: this.formWorldId.trim() === "" ? undefined : this.formWorldId.trim(),
        character_id: this.formCharacterId.trim() === "" ? undefined : this.formCharacterId.trim(),
        tags,
      },);

      if (this.store._blogError !== "" && this.store._blogError !== null) { return; }
      this.formTitle = "";
      this.formBody = "";
      this.formTags = "";
      this.formWorldId = "";
      this.formCharacterId = "";
      this.formVisibility = "public";
      this.showCreate = false;
      await this.store.loadPosts();
    },

    autoResize(el: HTMLTextAreaElement,) {
      autoResizeImpl(el,);
    },
  };
};
