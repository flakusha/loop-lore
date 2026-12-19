/**
 * Tests for views/plugin-mounts.ts (FEAT-050): registered plugin components
 * must appear as inert host containers in rendered views.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { registry, } from "../../plugins/registry";
import { serveView, } from "./index";
import { resolvePluginMounts, } from "./plugin-mounts";

/**
 * @param view
 */
async function render(view: string,): Promise<string> {
  const res = serveView(view, true,);
  if (!res) { throw new Error(`view not served: ${view}`,); }
  return res.text();
}

describe("views — plugin mount points", () => {
  beforeAll(() => {
    registry.register({
      manifest: { name: "mount-test", version: "1.0", description: "", author: "test", },
      origin: "core",
      directory: "/tmp",
    },);

    registry.addUIComponents("mount-test", [
      { type: "web", name: "sidebar-widget", location: "chat.sidebar", props: { label: "Hi", }, },
      { type: "tui", name: "tui-widget", location: "chat.sidebar", },
      { type: "both", name: "dash-widget", location: "admin.dashboard", },
    ],);
  },);

  afterAll(() => {
    registry.unregisterAll();
  },);

  test("chat view mounts web components with data attributes", async () => {
    const html = await render("chat",);
    expect(html,).toContain('data-plugin-component="sidebar-widget"',);
    expect(html,).toContain('data-plugin-location="chat.sidebar"',);
    expect(html,).toContain('data-plugin-props="{&quot;label&quot;:&quot;Hi&quot;}"',);
  });

  test("tui-only components are never mounted into web views", async () => {
    const html = await render("chat",);
    expect(html,).not.toContain("tui-widget",);
  });

  test("plugin props are HTML-escaped, not raw-interpolated", async () => {
    registry.register({
      manifest: { name: "evil-plugin", version: "1.0", description: "", author: "test", },
      origin: "core",
      directory: "/tmp",
    },);

    registry.addUIComponents("evil-plugin", [
      { type: "web", name: "evil", location: "chat.composer", props: { x: "</script><script>alert(1)</script>", }, },
    ],);

    const html = await render("chat",);
    expect(html,).not.toContain("<script>alert(1)</script>",);
    expect(html,).toContain("&lt;script&gt;alert(1)&lt;/script&gt;",);
  });

  test("admin view mounts dashboard components", async () => {
    const html = await render("admin",);
    expect(html,).toContain('data-plugin-component="dash-widget"',);
    expect(html,).toContain('data-plugin-location="admin.dashboard"',);
  });

  test("zero components renders no container and leaves no directive", async () => {
    registry.unregisterAll();
    const html = await render("chat",);
    expect(html,).not.toContain("data-plugin-component=",);
    expect(html,).not.toContain("{{plugin:",);
  });
});

describe("resolvePluginMounts", () => {
  beforeAll(() => {
    registry.register({
      manifest: { name: "unit-plugin", version: "1.0", description: "", author: "test", },
      origin: "core",
      directory: "/tmp",
    },);

    registry.addUIComponents("unit-plugin", [
      { type: "web", name: "h1", location: "chat.header", },
      { type: "web", name: "s1", location: "chat.sidebar", props: { a: 1, }, },
      { type: "web", name: "s2", location: "chat.sidebar", },
      { type: "tui", name: "only-tui", location: "chat.composer", },
    ],);
  },);

  afterAll(() => {
    registry.unregisterAll();
  },);

  test("expands every directive and preserves registration order", () => {
    const out = resolvePluginMounts("<i>{{plugin:chat.sidebar}}|{{plugin:chat.header}}</i>",);
    const s1 = out.indexOf('data-plugin-component="s1"',);
    const s2 = out.indexOf('data-plugin-component="s2"',);
    const h1 = out.indexOf('data-plugin-component="h1"',);
    expect(s1,).toBeGreaterThan(-1,);
    expect(s2,).toBeGreaterThan(s1,);
    expect(h1,).toBeGreaterThan(s2,);
  });

  test("a location with only tui components renders nothing", () => {
    expect(resolvePluginMounts("A{{plugin:chat.composer}}B",),).toBe("AB",);
  });

  test("component without props omits data-plugin-props", () => {
    const out = resolvePluginMounts("{{plugin:chat.header}}",);
    expect(out,).toContain('data-plugin-component="h1"',);
    expect(out,).not.toContain("data-plugin-props",);
  });

  test("unknown location renders nothing", () => {
    expect(resolvePluginMounts("x{{plugin:nope.here}}y",),).toBe("xy",);
  });
});

describe("resolvePluginMounts — degrade-to-stock (wave2 #3)", () => {
  beforeAll(() => {
    registry.register({
      manifest: { name: "degrade-plugin", version: "1.0", description: "", author: "test", },
      origin: "core",
      directory: "/tmp",
    },);

    const bad = (name: string,) => {
      const def = { type: "web" as const, name, location: "degrade.zone", };
      Object.defineProperty(def, "props", {
        get() {
          throw new Error("mount exploded",);
        },
      },);

      return def;
    };

    registry.addUIComponents("degrade-plugin", [
      bad("bad-1",),
      { type: "web", name: "good-1", location: "degrade.zone", },
      bad("bad-2",),
    ],);
  },);

  afterAll(() => {
    registry.unregisterAll();
  },);

  test("throwing mount loses only its surface; siblings render; exactly one notice", () => {
    const out = resolvePluginMounts("A{{plugin:degrade.zone}}B{{plugin:degrade.zone}}C",);

    expect(out,).toContain('data-plugin-component="good-1"',);
    expect(out,).not.toContain("bad-1",);
    expect(out,).not.toContain("bad-2",);
    expect(out.startsWith("A",),).toBe(true,);
    expect(out.endsWith("C",),).toBe(true,);
    expect(out.split("plugin-mount-notice",).length - 1,).toBe(1,);
    expect(out,).toContain("failed to load and was skipped",);
  });
});
