// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct unit tests for `renderPreviewHtml` (composer-pre-send/preview.ts).
 *
 * XSS-adjacent: pins the three code paths — no-sanitizer fallback (source is
 * HTML-escaped), sanitizer-only fallback (raw string handed to the injected
 * purifier), and the shared markdown-renderer path (marked output handed to
 * the injected purifier). The sanitizer global is a stub reflecting the
 * DOMPurify contract (strip script tags and on* handlers); the real strength
 * comes from the app-installed DOMPurify (src/frontend/chat-vendor.ts).
 */
import { afterAll, describe, expect, test, } from "bun:test";
import { marked, } from "marked";
import { chatUtilsRender, } from "../chat-utils/render";
import { SANITIZE_CONFIG, } from "../chat-utils/sanitize";
import {
  isPreviewToggleEvent,
  readStreamPreference,
  renderPreviewHtml,
  streamPrefKey,
  writeStreamPreference,
} from "./preview";

type PreviewGlobals = { __DOMPurify?: { sanitize(html: string, config?: unknown,): string }; __marked?: unknown };

const globals = globalThis as unknown as PreviewGlobals;
const realDOMPurify = globals.__DOMPurify;
const realMarked = globals.__marked;

// DOMPurify-contract stub: strips script blocks and on* handler attributes.
function sanitizeLikeDomPurify(html: string,): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, "",)
    .replace(/\son\w+="[^"]*"/gi, "",)
    .replace(/\son\w+='[^']*'/gi, "",);
}

let sanitizeConfigs: unknown[] = [];

function setSanitizer(sanitize: (html: string,) => string = sanitizeLikeDomPurify,): void {
  sanitizeConfigs = [];
  globals.__DOMPurify = {
    sanitize: (html: string, config?: unknown,) => {
      sanitizeConfigs.push(config,);
      return sanitize(html,);
    },
  };
}

function setMarkedRenderer(): void {
  globals.__marked = marked;
}

function clearPreviewGlobals(): void {
  delete globals.__DOMPurify;
  delete globals.__marked;
}

afterAll(() => {
  globals.__DOMPurify = realDOMPurify;
  globals.__marked = realMarked;
},);

describe("renderPreviewHtml — no sanitizer global (escaped fallback)", () => {
  test("plain text passes through unchanged", () => {
    clearPreviewGlobals();
    expect(renderPreviewHtml("hello world",),).toBe("hello world",);
  });

  test("<script> is fully escaped, never executable markup", () => {
    clearPreviewGlobals();
    const html = renderPreviewHtml("<script>alert(1)</script>",);
    expect(html,).toBe("&lt;script&gt;alert(1)&lt;/script&gt;",);
    expect(html,).not.toContain("<script",);
  });

  test("<img onerror> is fully escaped", () => {
    clearPreviewGlobals();
    const html = renderPreviewHtml("<img src=x onerror=alert(1)>",);
    // Every markup byte is entity-encoded: no tag opens, no live attribute.
    expect(html,).toBe("&lt;img src=x onerror=alert(1)&gt;",);
  });

  test("ampersands and quotes are entity-encoded", () => {
    clearPreviewGlobals();
    expect(renderPreviewHtml("a & b \"c\" 'd' <e>",),).toBe(
      "a &amp; b &quot;c&quot; &#x27;d&#x27; &lt;e&gt;",
    );
  });

  test("URLs stay visible text and are not turned into anchors", () => {
    clearPreviewGlobals();
    const html = renderPreviewHtml("see https://example.com/a?b=1&c=2",);
    expect(html,).toContain("https://example.com/a?b=1&amp;c=2",);
    expect(html,).not.toContain("<a",);
  });

  test("empty input renders empty output", () => {
    clearPreviewGlobals();
    expect(renderPreviewHtml("",),).toBe("",);
  });

  test("unicode (emoji, CJK) is preserved verbatim", () => {
    clearPreviewGlobals();
    const raw = "h\u00e9llo \u{1F525} \u4e16\u754c";
    expect(renderPreviewHtml(raw,),).toBe(raw,);
  });

  test("matches the shared renderer's degraded fallback byte-for-byte", () => {
    clearPreviewGlobals();
    const raw = `<script>alert(1)</script> & "quotes" 'single'`;
    expect(renderPreviewHtml(raw,),).toBe(chatUtilsRender.renderMarkdown!(raw,),);
  });
});

describe("renderPreviewHtml — sanitizer present, no marked (raw sanitize path)", () => {
  test("raw source is handed to the injected purifier unchanged", () => {
    clearPreviewGlobals();
    let received = "";
    setSanitizer((html,) => {
      received = html;
      return "SANITIZED";
    },);

    expect(renderPreviewHtml("<b>raw</b>",),).toBe("SANITIZED",);
    expect(received,).toBe("<b>raw</b>",);
  });

  test("raw source is sanitized with the shared allowlist config", () => {
    clearPreviewGlobals();
    setSanitizer();
    renderPreviewHtml("<b>raw</b>",);
    expect(sanitizeConfigs,).toEqual([SANITIZE_CONFIG,],);
  });

  test("script input does not survive the sanitizer contract", () => {
    clearPreviewGlobals();
    setSanitizer();
    const html = renderPreviewHtml("<script>alert(1)</script>",);
    expect(html,).not.toContain("<script",);
    expect(html,).not.toContain("alert(1)",);
  });

  test("img onerror does not survive the sanitizer contract", () => {
    clearPreviewGlobals();
    setSanitizer();
    const html = renderPreviewHtml('<img src=x onerror="alert(1)">',);
    expect(html,).not.toContain("onerror",);
  });
});

describe("renderPreviewHtml — sanitizer + marked (shared renderer path)", () => {
  test("markdown is rendered, then the marked output goes to the purifier", () => {
    clearPreviewGlobals();
    const seen: string[] = [];
    setSanitizer((html,) => {
      seen.push(html,);
      return sanitizeLikeDomPurify(html,);
    },);

    setMarkedRenderer();
    const html = renderPreviewHtml("hello **world**",);
    expect(html,).toContain("<strong>world</strong>",);
    expect(seen[0],).toContain("<strong>world</strong>",);
  });

  test("raw HTML in markdown does not bypass the purifier", () => {
    clearPreviewGlobals();
    setSanitizer();
    setMarkedRenderer();
    const html = renderPreviewHtml("<script>alert(1)</script>ok",);
    expect(html,).not.toContain("<script",);
    expect(html,).toContain("ok",);
  });

  test("markdown link survives as text through the purifier contract", () => {
    clearPreviewGlobals();
    setSanitizer();
    setMarkedRenderer();
    const html = renderPreviewHtml("[x](https://example.com)",);
    expect(html,).toContain("https://example.com",);
  });

  test("empty input renders empty output (marked short-circuit)", () => {
    clearPreviewGlobals();
    setSanitizer();
    setMarkedRenderer();
    expect(renderPreviewHtml("",),).toBe("",);
  });
});

// Local in-memory Storage stub — no globals, no persistence.
class MemoryStorage implements Storage {
  private data = new Map<string, string>();

  get length(): number {
    return this.data.size;
  }

  clear(): void {
    this.data.clear();
  }

  getItem(key: string,): string | null {
    return this.data.get(key,) ?? null;
  }

  key(index: number,): string | null {
    return [...this.data.keys(),][index] ?? null;
  }

  removeItem(key: string,): void {
    this.data.delete(key,);
  }

  setItem(key: string, value: string,): void {
    this.data.set(key, value,);
  }
}

describe("streamPrefKey", () => {
  test("derives the global key when no chatId is given", () => {
    expect(streamPrefKey(),).toBe("loop-lore:stream-pref",);
    expect(streamPrefKey(null,),).toBe("loop-lore:stream-pref",);
    expect(streamPrefKey("",),).toBe("loop-lore:stream-pref",);
  });

  test("derives the per-chat key when chatId is present", () => {
    expect(streamPrefKey("chat-123",),).toBe("loop-lore:stream-pref:chat-123",);
  });
});

describe("readStreamPreference", () => {
  test("defaults on when storage is absent or empty", () => {
    expect(readStreamPreference(null,),).toBe(true,);
    expect(readStreamPreference(null, "chat-123",),).toBe(true,);
    expect(readStreamPreference(new MemoryStorage(),),).toBe(true,);
  });

  test("reads explicit global true and false values", () => {
    const storage = new MemoryStorage();
    storage.setItem("loop-lore:stream-pref", "false",);
    expect(readStreamPreference(storage,),).toBe(false,);

    storage.setItem("loop-lore:stream-pref", "true",);
    expect(readStreamPreference(storage,),).toBe(true,);
  });

  test("per-chat false overrides a global true", () => {
    const storage = new MemoryStorage();
    storage.setItem("loop-lore:stream-pref", "true",);
    storage.setItem("loop-lore:stream-pref:chat-123", "false",);
    expect(readStreamPreference(storage, "chat-123",),).toBe(false,);
    expect(readStreamPreference(storage, "chat-other",),).toBe(true,);
  });

  test("per-chat true overrides a global false", () => {
    const storage = new MemoryStorage();
    storage.setItem("loop-lore:stream-pref", "false",);
    storage.setItem("loop-lore:stream-pref:chat-123", "true",);
    expect(readStreamPreference(storage, "chat-123",),).toBe(true,);
  });

  test("falls back to the global value when the per-chat key is missing", () => {
    const storage = new MemoryStorage();
    storage.setItem("loop-lore:stream-pref", "false",);
    expect(readStreamPreference(storage, "chat-123",),).toBe(false,);
  });

  test("only the literal string false opts out", () => {
    const storage = new MemoryStorage();
    storage.setItem("loop-lore:stream-pref", "FALSE",);
    expect(readStreamPreference(storage,),).toBe(true,);
    storage.setItem("loop-lore:stream-pref", "",);
    expect(readStreamPreference(storage,),).toBe(true,);
  });
});

describe("writeStreamPreference", () => {
  test("writes the global true and false values", () => {
    const storage = new MemoryStorage();
    writeStreamPreference(storage, null, true,);
    expect(storage.getItem("loop-lore:stream-pref",),).toBe("true",);
    writeStreamPreference(storage, undefined, false,);
    expect(storage.getItem("loop-lore:stream-pref",),).toBe("false",);
  });

  test("writes to the per-chat key without touching the global key", () => {
    const storage = new MemoryStorage();
    writeStreamPreference(storage, "chat-123", false,);
    expect(storage.getItem("loop-lore:stream-pref:chat-123",),).toBe("false",);
    expect(storage.getItem("loop-lore:stream-pref",),).toBeNull();
  });

  test("no-ops when storage is null", () => {
    expect(() => writeStreamPreference(null, "chat-123", true,)).not.toThrow();
  });

  test("swallows a throwing storage.setItem", () => {
    const throwingStorage = {
      setItem() {
        throw new Error("QuotaExceededError",);
      },
    } as unknown as Storage;

    expect(() => writeStreamPreference(throwingStorage, "chat-123", true,)).not.toThrow();
    expect(() => writeStreamPreference(throwingStorage, null, false,)).not.toThrow();
  });
});

describe("isPreviewToggleEvent", () => {
  test("matches Ctrl+Shift+P in both key cases", () => {
    expect(isPreviewToggleEvent({ ctrlKey: true, shiftKey: true, key: "P", },),).toBe(true,);
    expect(isPreviewToggleEvent({ ctrlKey: true, shiftKey: true, key: "p", },),).toBe(true,);
  });

  test("requires both ctrlKey and shiftKey", () => {
    expect(isPreviewToggleEvent({ ctrlKey: false, shiftKey: true, key: "P", },),).toBe(false,);
    expect(isPreviewToggleEvent({ ctrlKey: true, shiftKey: false, key: "P", },),).toBe(false,);
    expect(isPreviewToggleEvent({ ctrlKey: false, shiftKey: false, key: "p", },),).toBe(false,);
  });

  test("rejects near-miss keys", () => {
    expect(isPreviewToggleEvent({ ctrlKey: true, shiftKey: true, key: "Q", },),).toBe(false,);
    expect(isPreviewToggleEvent({ ctrlKey: true, shiftKey: true, key: "q", },),).toBe(false,);
    expect(isPreviewToggleEvent({ ctrlKey: true, shiftKey: true, key: "Enter", },),).toBe(false,);
    expect(isPreviewToggleEvent({ ctrlKey: true, shiftKey: true, key: "", },),).toBe(false,);
  });
});
