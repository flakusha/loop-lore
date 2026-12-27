// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * RegistryStore contract tests.
 *
 * Consumer-visible behaviour only: default enablement at the trust boundary,
 * first-ENABLED-wins route arbitration, append-not-replace registration,
 * disabled-plugin exclusion across every definition kind, and unload/reset.
 * All definitions are plain objects; nothing here touches disk or the network.
 */
import { describe, expect, test, } from "bun:test";
import type {
  AgentRoleDefinition,
  EventHandlerDefinition,
  MigrationDefinition,
  PromptInterceptorDefinition,
  RouteDefinition,
  ToolDefinition,
  UIComponentDefinition,
} from "./types";
import { RegistryStore, } from "./registry-store";

const route = (method: RouteDefinition["method"], path: string,): RouteDefinition => ({
  method,
  path,
  handler: async () => null,
});

const tool = (name: string,): ToolDefinition => ({
  name,
  description: name,
  parameters: {},
  handler: () => ({ content: "ok", }),
});

const agentRole = (id: string,): AgentRoleDefinition => ({
  id,
  name: id,
  description: id,
  systemPrompt: id,
  tools: [],
});

const uiComponent = (name: string, location: string,): UIComponentDefinition => ({
  type: "web",
  name,
  location,
});

const eventHandler = (event: string,): EventHandlerDefinition => ({
  event,
  handler: async () => {},
});

const migration = (version: number,): MigrationDefinition => ({
  version,
  name: `m${version}`,
  up: async () => {},
});

const interceptor = (name: string,): PromptInterceptorDefinition => ({
  name,
  handler: async () => null,
});

describe("RegistryStore", () => {
  test("an unapproved plugin is disabled by default; core is enabled", () => {
    const store = new RegistryStore();
    expect(store.isEnabled("core",),).toBe(true,);
    expect(store.isEnabled("community-thing",),).toBe(false,);
  });

  test("enable() seeds a default and never overrides an explicit disable", () => {
    const store = new RegistryStore();
    store.setEnabled("approved-off", false,);
    store.enable("approved-off",);
    expect(store.isEnabled("approved-off",),).toBe(false,);
    store.enable("fresh",);
    expect(store.isEnabled("fresh",),).toBe(true,);
  });

  test("appendRoutes concatenates manifest and onLoad registrations", () => {
    const store = new RegistryStore();
    store.appendRoutes("p", [route("GET", "/api/widget",),],);
    store.appendRoutes("p", [route("POST", "/api/widget",),],);
    const defs = store.getPluginRoutes("p",);
    expect(defs.map((def,) => `${def.method} ${def.path}`,),).toEqual([
      "GET /api/widget",
      "POST /api/widget",
    ],);
  });

  test("same-path routes arbitrate first-ENABLED-wins at dispatch", () => {
    const store = new RegistryStore();
    // The loader enables approved plugins before their registrations count.
    store.enable("first",);
    store.enable("second",);
    store.appendRoutes("first", [route("GET", "/api/thing",),],);
    store.appendRoutes("second", [route("GET", "/api/thing",),],);

    const candidates = store.getRouteCandidates("GET", "/api/thing",);
    expect(candidates.map((c,) => c.plugin,),).toEqual(["first", "second",],);

    // Disabling the earlier registration must promote the later one at
    // dispatch time — the index keeps candidates, callers filter by enablement.
    store.setEnabled("first", false,);
    expect(store.isEnabled("first",),).toBe(false,);
    expect(store.getAllRoutes().map((def,) => def.path,),).toEqual(["/api/thing",],);
    expect(store.getRouteCandidates("GET", "/api/thing",).map((c,) => c.plugin,),).toEqual([
      "first",
      "second",
    ],);
  });

  test("findRoute matches across plugins regardless of enablement", () => {
    const store = new RegistryStore();
    store.appendRoutes("disabled", [route("GET", "/api/x",),],);
    store.setEnabled("disabled", false,);
    expect(store.findRoute("GET", "/api/x",),).toBeDefined();
    expect(store.findRoute("GET", "/api/absent",),).toBeUndefined();
  });

  test("enabled getters exclude disabled plugins across all definition kinds", () => {
    const store = new RegistryStore();
    store.enable("on",);
    store.appendTools("on", [tool("on-tool",),],);
    store.appendTools("off", [tool("off-tool",),],);
    store.setEnabled("off", false,);
    store.appendAgentRoles("on", [agentRole("role",),],);
    store.appendAgentRoles("off", [agentRole("role-off",),],);
    store.appendUIComponents("on", [uiComponent("comp", "chat.header",),],);
    store.appendEventHandlers("on", [eventHandler("chat.sent",),],);
    store.appendMigrations("on", [migration(1,),],);
    store.appendPromptInterceptors("on", [interceptor("spy",),],);
    store.appendPromptInterceptors("off", [interceptor("hidden",),],);

    expect(store.getAllTools().map((def,) => def.name,),).toEqual(["on-tool",],);
    expect(store.getAllAgentRoles().map((def,) => def.id,),).toEqual(["role",],);
    expect(store.getAllUIComponents().map((def,) => def.name,),).toEqual(["comp",],);
    expect(store.getAllEventHandlers().map((def,) => def.event,),).toEqual(["chat.sent",],);
    expect(store.getAllMigrations().map((def,) => def.version,),).toEqual([1,],);
    expect(store.getAllPromptInterceptors().map((c,) => c.plugin,),).toEqual(["on",],);
    expect(store.getAllPromptInterceptors()[0]?.interceptor.name,).toBe("spy",);
  });

  test("removePlugin forgets every registration and its enablement", () => {
    const store = new RegistryStore();
    store.appendRoutes("gone", [route("GET", "/api/gone",),],);
    store.appendTools("gone", [tool("gone-tool",),],);
    store.setEnabled("gone", true,);
    store.removePlugin("gone",);
    expect(store.getPluginRoutes("gone",),).toEqual([],);
    expect(store.getRouteCandidates("GET", "/api/gone",),).toEqual([],);
    expect(store.getAllTools(),).toEqual([],);
    expect(store.isEnabled("gone",),).toBe(false,);
  });

  test("clear resets every registry including the route index", () => {
    const store = new RegistryStore();
    store.appendRoutes("p", [route("GET", "/api/p",),],);
    store.appendTools("p", [tool("t",),],);
    store.clear();
    expect(store.getRouteCandidates("GET", "/api/p",),).toEqual([],);
    expect(store.getAllTools(),).toEqual([],);
    expect(store.isEnabled("core",),).toBe(true,);
  });
});
