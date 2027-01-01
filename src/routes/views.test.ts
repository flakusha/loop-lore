/**
 * Tests for view serving routes - redirect and layout wrapping behavior.
 */
import { afterEach, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import { join, } from "node:path";
import { createLogger, } from "../logger";
import { createTestDb, } from "../test-utils/create-test-db";
import { insertChats, insertUsers, } from "../test-utils/insert-helpers";
import { applyI18n, viewRoutes, } from "./views";
import { resetLayoutConfigCache, resolveIncludes, } from "./views/layout";

beforeAll(() => {
  // The layout-wrapped views call wrapWithLayout → editorBootstrap →
  // loadConfig → template expansion, which calls getLogger() — it throws
  // unless a root logger exists. Other tests initialize it as a module side
  // effect; --isolate processes skip that, so init here explicitly.
  createLogger({ level: "error", },);
},);

const mockDb = {} as never;

describe("viewRoutes redirects", () => {
  test("/views/chat.html redirects to /views/chat", async () => {
    const app = viewRoutes({ database: mockDb, },);
    const res = await app.handle(new Request("http://localhost/views/chat.html",),);
    expect(res.status,).toBe(302,);
    expect(res.headers.get("Location",),).toBe("/views/chat",);
  });

  test("/views/gallery.html redirects to /views/gallery", async () => {
    const app = viewRoutes({ database: mockDb, },);
    const res = await app.handle(new Request("http://localhost/views/gallery.html",),);
    expect(res.status,).toBe(302,);
    expect(res.headers.get("Location",),).toBe("/views/gallery",);
  });

  test("/views/layout redirects to /views/", async () => {
    const app = viewRoutes({ database: mockDb, },);
    const res = await app.handle(new Request("http://localhost/views/layout",),);
    expect(res.status,).toBe(302,);
    expect(res.headers.get("Location",),).toBe("/views/",);
  });

  test("/views/layout.html redirects to /views/", async () => {
    const app = viewRoutes({ database: mockDb, },);
    const res = await app.handle(new Request("http://localhost/views/layout.html",),);
    expect(res.status,).toBe(302,);
    expect(res.headers.get("Location",),).toBe("/views/",);
  });

  test("/views/nonexistent redirects to /views/", async () => {
    const app = viewRoutes({ database: mockDb, },);
    const res = await app.handle(new Request("http://localhost/views/nonexistent",),);
    expect(res.status,).toBe(302,);
    expect(res.headers.get("Location",),).toBe("/views/",);
  });
});

describe("partials redirect without HX-Request", () => {
  test("/partials/modals/settings without HX-Request redirects to /views/", async () => {
    const app = viewRoutes({ database: mockDb, },);
    const res = await app.handle(new Request("http://localhost/partials/modals/settings",),);
    expect(res.status,).toBe(302,);
    expect(res.headers.get("Location",),).toBe("/views/",);
  });

  test("/partials/modals/settings with HX-Request returns bare fragment", async () => {
    const app = viewRoutes({ database: mockDb, },);
    const res = await app.handle(
      new Request("http://localhost/partials/modals/settings", { headers: { "HX-Request": "true", }, },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.text();
    expect(body,).not.toContain("<!doctype",);
    expect(body,).toContain("settingsModal",);
  });

  test("/partials/characters/create-modal without HX-Request redirects to /views/", async () => {
    const app = viewRoutes({ database: mockDb, },);
    const res = await app.handle(new Request("http://localhost/partials/characters/create-modal",),);
    expect(res.status,).toBe(302,);
    expect(res.headers.get("Location",),).toBe("/views/",);
  });

  test("/partials/characters/create-modal carries an inline voice upload", async () => {
    const app = viewRoutes({ database: mockDb, },);
    const res = await app.handle(
      new Request("http://localhost/partials/characters/create-modal", { headers: { "HX-Request": "true", }, },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.text();
    expect(body,).toContain('name="voiceSampleAssetId"',);
    expect(body,).toContain('type="file"',);
    expect(body,).toContain('accept="audio/*"',);
  });

  test("/partials/characters/create-modal resolves includes and wires text toolbars", async () => {
    const app = viewRoutes({ database: mockDb, },);
    const res = await app.handle(
      new Request("http://localhost/partials/characters/create-modal", { headers: { "HX-Request": "true", }, },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.text();
    expect(body,).not.toContain("{{> text-toolbar.html }}",);
    expect(body,).toContain('data-testid="text-toolbar-menu"',);
    for (
      const target of [
        "#char-desc",
        "#char-personality",
        "#char-appearance",
        "#char-scenario",
        "#char-greeting",
        "#char-voice-desc",
      ]
    ) {
      expect(body,).toContain(`textToolbar({ target: '${target}' })`,);
    }
  });

  test("/partials/worlds/create-modal resolves includes instead of rendering the literal directive", async () => {
    const app = viewRoutes({ database: mockDb, },);
    const res = await app.handle(
      new Request("http://localhost/partials/worlds/create-modal", { headers: { "HX-Request": "true", }, },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.text();
    expect(body,).not.toContain("{{> text-toolbar.html }}",);
    expect(body,).toContain('data-testid="text-toolbar-menu"',);
  });
});

describe("serveStaticPartial worldId escaping", () => {
  test("escapes worldId containing HTML-breaking characters", async () => {
    const app = viewRoutes({ database: mockDb, },);
    const malicious = '"><script>alert(1)</script>';
    const res = await app.handle(
      new Request(`http://localhost/partials/worlds/edit-modal?worldId=${encodeURIComponent(malicious,)}`, {
        headers: { "HX-Request": "true", },
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.text();
    expect(body,).not.toContain(malicious,);
    expect(body,).toContain("&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;",);
  });

  test("escapes every occurrence of worldId, not only the first", async () => {
    const app = viewRoutes({ database: mockDb, },);
    const payload = "<x-one> and <x-two>";
    const res = await app.handle(
      new Request(`http://localhost/partials/worlds/edit-modal?worldId=${encodeURIComponent(payload,)}`, {
        headers: { "HX-Request": "true", },
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.text();
    expect(body,).not.toContain("<x-one>",);
    expect(body,).not.toContain("<x-two>",);
  });
});

describe("dynamic partials redirect without HX-Request", () => {
  test("/dynamic/characters/grid without HX-Request redirects to /views/", async () => {
    const app = viewRoutes({ database: mockDb, },);
    const res = await app.handle(new Request("http://localhost/dynamic/characters/grid",),);
    expect(res.status,).toBe(302,);
    expect(res.headers.get("Location",),).toBe("/views/",);
  });
});

describe("views serve with layout wrapping", () => {
  test("/views/chat returns wrapped content", async () => {
    const app = viewRoutes({ database: mockDb, },);
    const res = await app.handle(new Request("http://localhost/views/chat",),);
    expect(res.status,).toBe(200,);
    const body = await res.text();
    expect(body,).toContain("<!doctype html>",);
  });

  test("/views/chat with HX-Request returns bare fragment", async () => {
    const app = viewRoutes({ database: mockDb, },);
    const res = await app.handle(
      new Request("http://localhost/views/chat", { headers: { "HX-Request": "true", }, },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.text();
    expect(body,).not.toContain("<!doctype",);
    expect(body,).toContain("app-layout",);
  });

  test("/views/login returns wrapped content", async () => {
    const app = viewRoutes({ database: mockDb, },);
    const res = await app.handle(new Request("http://localhost/views/login",),);
    expect(res.status,).toBe(200,);
    const body = await res.text();
    expect(body,).toContain("<!doctype html>",);
  });

  test("/views/worlds returns wrapped content", async () => {
    const app = viewRoutes({ database: mockDb, },);
    const res = await app.handle(new Request("http://localhost/views/worlds",),);
    expect(res.status,).toBe(200,);
    const body = await res.text();
    expect(body,).toContain("<!doctype html>",);
  });
});

describe("/views/login demo-login affordance", () => {
  const env = process.env;
  const authRequiredBefore = env.AUTH_REQUIRED;
  const jwtSecretBefore = env.AUTH_JWT_SECRET;

  afterEach(() => {
    if (authRequiredBefore === undefined) { delete env.AUTH_REQUIRED; }
    else { env.AUTH_REQUIRED = authRequiredBefore; }

    if (jwtSecretBefore === undefined) { delete env.AUTH_JWT_SECRET; }
    else { env.AUTH_JWT_SECRET = jwtSecretBefore; }

    resetLayoutConfigCache();
  },);

  async function renderLogin(authRequired: boolean,): Promise<string> {
    if (authRequired) {
      env.AUTH_REQUIRED = "true";
      env.AUTH_JWT_SECRET = "p3-demo-login-test-secret-0123456789abcdef";
    } else {
      delete env.AUTH_REQUIRED;
    }

    resetLayoutConfigCache();
    const res = await viewRoutes({ database: mockDb, },).handle(
      new Request("http://localhost/views/login",),
    );

    expect(res.status,).toBe(200,);
    return await res.text();
  }

  test("omits demo-login when auth.required is true", async () => {
    const body = await renderLogin(true,);
    expect(body,).not.toContain('data-testid="demo-login"',);
    expect(body,).not.toContain('hx-post="/api/v1/demo-login"',);
    expect(body,).not.toContain("{{demoLoginLink}}",);
  });

  test("renders demo-login when auth.required is false", async () => {
    const body = await renderLogin(false,);
    expect(body,).toContain('data-testid="demo-login"',);
    expect(body,).toContain('hx-post="/api/v1/demo-login"',);
    expect(body,).not.toContain("{{demoLoginLink}}",);
  });
});

describe("chat view mounts modals", () => {
  test("/views/chat includes user-preferences and chat-settings modals", async () => {
    const app = viewRoutes({ database: mockDb, },);
    const res = await app.handle(
      new Request("http://localhost/views/chat", { headers: { "HX-Request": "true", }, },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.text();
    // User preferences modal (was never mounted — bug fix)
    expect(body,).toContain("settings-modal-title",);
    expect(body,).toContain("settingsModal",);
    // Chat settings modal
    expect(body,).toContain("chat-settings-modal",);
  });
});

describe("id verification (URL injection guard)", () => {
  // DB mock whose lookups always miss — simulates a deleted/archived id.
  const missingDb = {
    selectFrom: () => ({
      select: () => ({
        where: () => ({
          executeTakeFirst: async () => null,
        }),
      }),
    }),
  } as never;

  test("/worlds/:id with missing world returns not-found, not shell", async () => {
    const app = viewRoutes({ database: missingDb, },);
    const res = await app.handle(new Request("http://localhost/worlds/does-not-exist",),);
    expect(res.status,).toBe(200,);
    const body = await res.text();
    expect(body,).toContain("World not found",);
    // The broken shell (edit button pointing at a non-existent world) must not render.
    expect(body,).not.toContain('data-testid="edit-world"',);
  });

  test("/worlds/:id/edit with missing world returns not-found", async () => {
    const app = viewRoutes({ database: missingDb, },);
    const res = await app.handle(new Request("http://localhost/worlds/does-not-exist/edit",),);
    expect(res.status,).toBe(200,);
    const body = await res.text();
    expect(body,).toContain("World not found",);
  });

  test("/characters/:id/edit with missing character returns not-found", async () => {
    const app = viewRoutes({ database: missingDb, },);
    const res = await app.handle(new Request("http://localhost/characters/does-not-exist/edit",),);
    expect(res.status,).toBe(200,);
    const body = await res.text();
    expect(body,).toContain("Character not found",);
  });

  test("/character/:slug/edit with missing character returns not-found", async () => {
    const app = viewRoutes({ database: missingDb, },);
    const res = await app.handle(new Request("http://localhost/character/does-not-exist/edit",),);
    expect(res.status,).toBe(200,);
    const body = await res.text();
    expect(body,).toContain("Character not found",);
  });
});

describe("applyI18n", () => {
  test("replaces i18n template expression with translated value", () => {
    const t = (key: string,) => `translated:${key}`;
    expect(applyI18n('{{{ t("common.save") }}}', t,),).toBe("translated:common.save",);
  });

  test("replaces i18n template expression with spaces", () => {
    const t = (key: string,) => `translated:${key}`;
    expect(applyI18n('{{{ t("common.save") }}}', t,),).toBe("translated:common.save",);
  });

  test("replaces multiple i18n placeholders", () => {
    const t = (key: string,) => key;
    const input = '<button title="{{{ t("common.save") }}}">{{{ t("common.cancel") }}}</button>';
    expect(applyI18n(input, t,),).toBe('<button title="common.save">common.cancel</button>',);
  });

  test("substitutes both inner quote styles and leaves fallback forms intact", () => {
    const t = (key: string,) => `T:${key}`;
    const input = `<span aria-label="{{{t('accessibility.toggleSidebar')}}}">` +
      `{{{ t( 'settings.sessions' ) }}}` +
      `{{{t("settings.sessions") || "Sessions"}}}</span>`;

    expect(applyI18n(input, t,),).toBe(
      `<span aria-label="T:accessibility.toggleSidebar">T:settings.sessions` +
        `{{{t("settings.sessions") || "Sessions"}}}</span>`,
    );
  });

  test("passes through content without template expressions unchanged", () => {
    const t = (_key: string,) => "should-not-be-called";
    expect(applyI18n("<p>Hello world</p>", t,),).toBe("<p>Hello world</p>",);
  });

  test("returns content unchanged when t is undefined", () => {
    expect(applyI18n('{{{ t("common.save") }}}',),).toBe('{{{ t("common.save") }}}',);
  });

  test("returns content unchanged when content is empty", () => {
    const t = (_key: string,) => "translated";
    expect(applyI18n("", t,),).toBe("",);
  });
});

describe("chat list encryption badge", () => {
  test("renders a lock badge for non-public chats and none for public", async () => {
    const { db, } = await createTestDb();
    await insertUsers(db, "owner", "Owner", { id: "owner-1", } as any,);
    await insertChats(db, "Encrypted chat", "owner-1", { encryption_level: "standard", } as any,);
    await insertChats(db, "Public chat", "owner-1", { encryption_level: "none", } as any,);

    // `/dynamic/chats/list` is a private fragment (views/plugin-dynamic.test.ts
    // asserts 401 without an identity), so the request has to carry one. Both
    // chats belong to owner-1, so deriving that identity is the caller the
    // endpoint is being asserted about.
    const app = new Elysia({ name: "test-chats-list-badge", },)
      .derive(() => ({ userId: "owner-1", userRole: "user", }))
      .use(viewRoutes({ database: db, },),) as unknown as Elysia;

    const res = await app.handle(
      new Request("http://localhost/dynamic/chats/list", { headers: { "HX-Request": "true", }, },),
    );

    expect(res.status,).toBe(200,);
    const html = await res.text();

    // Both chats are listed; the lock appears exactly once (standard only).
    expect(html,).toContain("Encrypted chat",);
    expect(html,).toContain("Public chat",);
    const lockCount = html.split("🔒",).length - 1;
    expect(lockCount,).toBe(1,);
    // Split into cards and assert the lock lives in the encrypted chat's card
    // (identified by its data-testid) and not the public one.
    const cards = html.split('data-testid="',).filter((seg,) => seg.startsWith("chat-card-",));
    const encryptedCard = cards.find((c,) => c.includes("Encrypted chat",));
    const publicCard = cards.find((c,) => c.includes("Public chat",));
    expect(encryptedCard,).toBeDefined();
    expect(publicCard,).toBeDefined();
    expect(encryptedCard ?? "",).toContain("🔒",);
    expect(publicCard ?? "",).not.toContain("🔒",);
  });
});

describe("NSFW moderation admin view", () => {
  test("/views/nsfw-moderation is guarded for non-admin users", async () => {
    const app = viewRoutes({ database: mockDb, },);
    const res = await app.handle(new Request("http://localhost/views/nsfw-moderation",),);
    expect([302, 403,],).toContain(res.status,);
  });

  test("/views/nsfw-moderation renders consent state + audit log for admin", async () => {
    const { db, } = await createTestDb();
    await insertUsers(db, "Moderator", "Moderator", { id: "admin-1", } as any,);
    await insertUsers(db, "Target User", "Target", { id: "target-1", } as any,);

    const app = new Elysia({ name: "test-views", },)
      .derive(() => ({ userId: "admin-1", userRole: "admin", }))
      .use(viewRoutes({ database: db, },),) as unknown as Elysia;

    const res = await app.handle(new Request("http://localhost/views/nsfw-moderation?userId=target-1",),);
    expect(res.status,).toBe(200,);
    const body = await res.text();
    // Wrapped in the page layout
    expect(body,).toContain("<!doctype html>",);
    // Consent state + audit-log structural markers are rendered server-side
    expect(body,).toContain("Consent State",);
    expect(body,).toContain("Moderation Audit Log",);
    expect(body,).toContain("target-1",);
    // Lazy default consent row is present; the audit log itself is now
    // loaded client-side by the Alpine page (GET /audit/:userId).
    expect(body,).toContain("NSFW enabled",);
    expect(body,).toContain("nsfwModerationPage",);
    expect(body,).toContain("admin.nsfwAudit.noActions",);
  });
});

describe("resolveIncludes", () => {
  test("expands a component include inline", () => {
    const out = resolveIncludes("before {{> header.html}} after",);
    expect(out,).toContain('id="header-slot"',);
    expect(out,).not.toContain("{{>",);
    expect(out.startsWith("before ",),).toBe(true,);
    expect(out.endsWith(" after",),).toBe(true,);
  });

  test("leaves content without includes untouched", () => {
    expect(resolveIncludes("plain {{title}} text",),).toBe("plain {{title}} text",);
  });

  test("throws on a missing include", () => {
    expect(() => resolveIncludes("{{> does-not-exist.html}}",)).toThrow(
      "Include not found: does-not-exist.html",
    );
  });

  test("throws when the include is already in the chain", () => {
    const resolved = join(import.meta.dir, "..", "components", "header.html",);
    expect(() => resolveIncludes("{{> header.html}}", new Set([resolved,],),)).toThrow(
      "Circular include detected: header.html",
    );
  });
});
