// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 260

import { existsSync, readFileSync, statSync, } from "node:fs";
import { join, resolve, } from "node:path";
import { loadConfig, } from "../../config/load";
import { getRawTranslations, } from "../../i18n/locale-loader";
import { isLocale, LOCALE_REGISTRY, } from "../../i18n/locale-registry";
import type { Locale, } from "../../i18n/types";
import { getNonce, } from "../../middleware/csp-nonce";
import { detectLocale, } from "../../middleware/i18n";
import { isFrontendTelemetryEnabled, } from "../../telemetry/service";
import { jsonStringifyOr, } from "../../utils";
import { COMPONENTS_DIR, I18N_TEMPLATE_RE, ICONS_DIR, VIEWS_DIR, } from "./constants";
import { escapeHtml, escapeJsonForScript, } from "./escape-html";
import { resolveHashedAssets, } from "./hashed-assets";
import { resolvePluginMounts, } from "./plugin-mounts";
import { schemaOrgJsonLd, } from "./schema-org";

const viewCache = new Map<string, string>();

/**
 * Template files keyed by path and mtime: a render reuses the cached markup
 * until the file changes on disk, so dev edits hot-reload while production
 * renders pay one statSync instead of a full read. Same exact-invalidation
 * shape as the hashed-asset lookup (views/hashed-assets.ts).
 */
const templateCache = new Map<string, { mtimeMs: number; content: string }>();

/**
 * @param filePath - template file to read
 * @returns its contents, or null when it does not exist
 */
export function readCachedTemplate(filePath: string,): string | null {
  const stat = statSync(filePath, { throwIfNoEntry: false, },);
  if (!stat) { return null; }
  const cached = templateCache.get(filePath,);
  if (cached?.mtimeMs === stat.mtimeMs) { return cached.content; }

  const content = readFileSync(filePath, "utf8",);
  templateCache.set(filePath, { mtimeMs: stat.mtimeMs, content, },);
  return content;
}

/**
 * Layout config resolved lazily on the first wrap and cached — loadConfig()
 * needs the initialized logger, so a module-scope read crashes tooling that
 * imports this module without a booted server, and a per-request read would
 * re-run template expansion on every page render.
 */
let layoutConfigCache: {
  scheme: string;
  fileRoot: string;
  terminalEnabled: boolean;
  docsEnabled: boolean;
  authRequired: boolean;
} | null = null;

/** Server startup passes the same resolved `config.docs` used for /docs/ serving. */
let docsNavOverride: boolean | null = null;

/** Align the sidebar docs link with the server's docs gate. */
export function configureDocsNav(enabled: boolean,): void {
  docsNavOverride = enabled;
}

/** Test seam: drop cached layout config so a mutated config is re-read. */
export function resetLayoutConfigCache(): void {
  layoutConfigCache = null;
}

function layoutConfig(): {
  scheme: string;
  fileRoot: string;
  terminalEnabled: boolean;
  docsEnabled: boolean;
  authRequired: boolean;
} {
  layoutConfigCache ??= {
    scheme: loadConfig().web.editor,
    fileRoot: resolve(VIEWS_DIR, "..", "..",),
    terminalEnabled: loadConfig().web.terminal.enabled,
    docsEnabled: loadConfig().docs?.enabled !== false,
    authRequired: loadConfig().auth.required,
  };

  return layoutConfigCache;
}

/**
 * The nav follows the resolved docs config, not a second env-name guess.
 * configureDocsNav lets startup pin the exact value passed to /docs/ serving.
 */
function isDocsServed(): boolean {
  return docsNavOverride ?? layoutConfig().docsEnabled;
}

/**
 * Sidebar nav item linking to the in-app vitepress docs endpoint. Injected by
 * wrapWithLayout in place of `{{docsNav}}`; rendered only when docs are served.
 */
const DOCS_NAV_HTML = `
        <a
          class="nav-item"
          href="/docs/"
          data-testid="nav-docs"
        >
          <span>📚</span> <span>{{{t("navigation.docs")}}}</span>
        </a>
`.trim();

/**
 * Demo-login entry point. Replaces `{{demoLoginLink}}` in views/login.html;
 * omitted in required mode because the endpoint refuses anonymous minting.
 */
const DEMO_LOGIN_LINK_HTML = `<a
      href="/"
      class="login-demo-link"
      hx-post="/api/v1/demo-login"
      hx-target="body"
      hx-swap="outerHTML"
      data-testid="demo-login"
    >
      {{{t("auth.demoMode")}}}
    </a>`;

/**
 * @param content
 * @param title
 * @param userId
 * @param sessionId
 * @param cspNonce
 * @param t
 * @param locale
 */
function wrapWithLayout(
  content: string,
  title?: string,
  userId?: string | null,
  sessionId?: string | null,
  cspNonce?: string | null,
  t?: (key: string,) => string,
  locale?: string,
): string {
  let layout = readCachedTemplate(join(VIEWS_DIR, "layout.html",),);
  if (layout === null) { return content; }
  layout = layout.replace("{{{content}}}", () => content,);
  layout = layout.replace("{{telemetryEnabled}}", () => (isFrontendTelemetryEnabled() ? "true" : "false"),);
  // Approach-A open-in-editor globals land in the same inline <script> block,
  // so they take the same </script> breakout escape as the ids below.
  layout = layout.replace(
    "{{editorScheme}}",
    () => escapeJsonForScript(jsonStringifyOr(layoutConfig().scheme, '"vscode"',),),
  );

  layout = layout.replace(
    "{{editorFileRoot}}",
    () => escapeJsonForScript(jsonStringifyOr(layoutConfig().fileRoot, '""',),),
  );

  // Approach-B terminal flag: plain boolean, no </script> breakout surface.
  layout = layout.replace("{{webTerminalEnabled}}", () => (layoutConfig().terminalEnabled ? "true" : "false"),);

  layout = layout.replace("{{docsNav}}", () => (isDocsServed() ? DOCS_NAV_HTML : ""),);
  layout = layout.replace("{{schemaOrgJsonLd}}", () => schemaOrgJsonLd(),);
  // Both land in an inline <script> block (views/layout.html), so they get the
  // same `</script>` breakout escape as the locale data below. Not reachable
  // with a payload today (they come from the DB row and the session), but the
  // hole is the same one and lives 15 lines from the locale-data fix.
  layout = layout.replace("{{userId}}", () => escapeJsonForScript(jsonStringifyOr(userId ?? null, "null",),),);
  layout = layout.replace("{{sessionId}}", () => escapeJsonForScript(jsonStringifyOr(sessionId ?? null, "null",),),);
  layout = layout.replaceAll("{{cspNonce}}", () => cspNonce ?? "",);
  // i18n: html lang/dir follow the detected request locale (RTL-aware).
  const safeLocale = locale && isLocale(locale,) ? locale : "en";
  layout = layout.replace("{{locale}}", () => safeLocale,);
  layout = layout.replace("{{localeDir}}", () => LOCALE_REGISTRY[safeLocale].direction,);
  if (title) {
    layout = layout.replace(
      /<title>.*?<\/title>/,
      () => `<title>${escapeHtml(title,)} — Loop Lore</title>`,
    );
  }

  layout = layout.replace(
    "{{demoLoginLink}}",
    () => (layoutConfig().authRequired ? "" : DEMO_LOGIN_LINK_HTML),
  );

  // i18n: replace {{{t("key")}}} with translated string
  layout = applyI18n(layout, t,);
  // Inject locale strings synchronously so Alpine t() calls resolve before fetch completes
  if (locale) {
    const rawTranslations = getRawTranslations(locale as Locale,);
    if (rawTranslations) {
      const nonceAttr = cspNonce ? ` nonce="${cspNonce}"` : "";
      const jsonData = escapeJsonForScript(jsonStringifyOr(rawTranslations, "{}",),);
      const injectScript =
        `<script type="application/json" id="locale-data"${nonceAttr}>${jsonData}</script><script${nonceAttr}>try{globalThis.__localeStrings = JSON.parse(document.getElementById("locale-data").textContent);}catch{}</script>`;

      layout = layout.replace(
        "<!-- Initialize locale from cookie/localStorage before page renders -->",
        () => `${injectScript}\n    <!-- Initialize locale from cookie/localStorage before page renders -->`,
      );
    }
  }

  layout = resolveHashedAssets(layout,);

  return layout;
}

/**
 * @param content
 * @param chain
 */
function resolveIncludes(content: string, chain = new Set<string>(),): string {
  return content.replaceAll(/\{\{>\s*([\w./-]+)\s*\}\}/g, (_match, includePath: string,) => {
    const resolved = join(COMPONENTS_DIR, includePath,);
    if (chain.has(resolved,)) {
      throw new Error(`Circular include detected: ${includePath} (resolved to ${resolved})`,);
    }

    if (!existsSync(resolved,)) {
      throw new Error(`Include not found: ${includePath} (resolved to ${resolved})`,);
    }

    const included = readFileSync(resolved, "utf8",);
    chain.add(resolved,);
    try {
      return resolveIncludes(included, chain,);
    } finally {
      chain.delete(resolved,);
    }
  },);
}

/**
 * Replace `{{icon:name}}` directives with inline SVG content from
 * `dist/public/icons/tabler/{name}.svg`. The dist SVGs are copied from
 * node_modules by `src/build/copy-icons.ts` during the frontend build.
 *
 * Falls back to a comment placeholder if the icon file is missing so
 * the page still renders (visible indicator for debugging).
 * @param content
 */
function resolveIcons(content: string,): string {
  return content.replaceAll(/\{\{icon:([\w-]+)\}\}/g, (_match, name: string,) => {
    const iconPath = join(ICONS_DIR, `${name}.svg`,);
    if (!existsSync(iconPath,)) {
      return `<!-- icon not found: ${name} -->`;
    }

    return readFileSync(iconPath, "utf8",);
  },);
}

/**
 * @param viewName
 * @returns the resolved view markup, or "" when the view does not exist
 */
function loadView(viewName: string,): string {
  const cached = viewCache.get(viewName,);
  if (cached !== undefined) { return cached; }

  const viewPath = join(VIEWS_DIR, `${viewName}.html`,);
  if (!existsSync(viewPath,)) { return ""; }
  const content = readFileSync(viewPath, "utf8",);
  const resolved = resolveIcons(resolveIncludes(content,),);
  viewCache.set(viewName, resolved,);
  return resolved;
}

/**
 * @param content
 * @param t
 * @returns {string}
 */
export function applyI18n(content: string, t?: (key: string,) => string,): string {
  if (!t) { return content; }
  return content.replaceAll(I18N_TEMPLATE_RE, (_match, key,) => t(key,),);
}

/**
 * @param content
 * @param isHtmx
 * @param title
 * @param userId
 * @param sessionId
 * @param request
 * @param t
 * @returns the HTML response, layout-wrapped unless this is an htmx fragment
 */
function respond(
  content: string,
  isHtmx: boolean,
  title?: string,
  userId?: string | null,
  sessionId?: string | null,
  request?: Request | null,
  t?: (key: string,) => string,
): Response {
  const nonce = request ? getNonce(request,) : null;
  const locale = request ? detectLocale(request,) : undefined;
  const contentWithMounts = resolvePluginMounts(content,);
  // Both paths resolve asset references: the htmx fragment carries the view's
  // own <script src="/chat-list.js"> — the layout's referrers are not the
  // whole story, and an un-hashed one 404s after a hash-only build.
  const body = isHtmx
    ? resolveHashedAssets(applyI18n(contentWithMounts, t,),)
    : wrapWithLayout(contentWithMounts, title, userId, sessionId, nonce, t, locale,);

  return new Response(body, {
    headers: { "Content-Type": "text/html; charset=utf-8", },
  },);
}

/**
 * @param message
 * @param isHtmx
 * @param title
 * @param userId
 * @param sessionId
 * @param request
 * @param t
 * @returns the empty-state HTML response for the missing entity
 */
function notFoundView(
  message: string,
  isHtmx: boolean,
  title = "Not found",
  userId?: string | null,
  sessionId?: string | null,
  request?: Request | null,
  t?: (key: string,) => string,
): Response {
  const translatedTitle = t ? t("errors.notFound",) : title;
  const content = `<div class="empty-state" style="padding: var(--space-12)">
      <div class="icon">⚠️</div>
      <div class="title">${escapeHtml(message,)}</div>
    </div>`;

  return respond(content, isHtmx, translatedTitle, userId, sessionId, request, t,);
}

/**
 * @param body
 * @returns the HTML fragment response with the text/html content type
 */
function htmlResponse(body: string,): Response {
  return new Response(body, {
    headers: { "Content-Type": "text/html; charset=utf-8", },
  },);
}

export { escapeHtml, htmlResponse, loadView, notFoundView, resolveIncludes, respond, };
