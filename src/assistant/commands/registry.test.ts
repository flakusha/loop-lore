/**
 * Command Registry Tests — tiered access + role hierarchy.
 */
import { afterEach, describe, expect, it, } from "bun:test";
import { ChatParticipantRole, } from "../../db/enums";
import {
  __unregisterCommandForTests,
  getCommand,
  getCommandRequirement,
  listCommandCapabilityManifest,
  listCommands,
  registerCommand,
  satisfiesRole,
} from "./registry";

/**
 * Resource contract: this file owns the two probe commands it registers and
 * removes them in `afterEach`. The registry is a process-global map shared with
 * every other test file in the same bun process, so a probe left behind would
 * change `listCommands()` for whichever file runs next.
 */
afterEach(() => {
  __unregisterCommandForTests("tiered-test",);
  __unregisterCommandForTests("open-test",);
},);

describe("satisfiesRole", () => {
  it("orders observer < member < owner", () => {
    expect(satisfiesRole(ChatParticipantRole.Owner, ChatParticipantRole.Member,),).toBe(true,);
    expect(satisfiesRole(ChatParticipantRole.Member, ChatParticipantRole.Member,),).toBe(true,);
    expect(satisfiesRole(ChatParticipantRole.Observer, ChatParticipantRole.Member,),).toBe(false,);
    expect(satisfiesRole(ChatParticipantRole.Observer, ChatParticipantRole.Observer,),).toBe(true,);
    expect(satisfiesRole(ChatParticipantRole.Member, ChatParticipantRole.Owner,),).toBe(false,);
  });

  // Regression: migration 007 added `gm` to ChatParticipantRole. The ROLE_PRIORITY
  // literal must cover it without silently widening owner-gated commands
  // (attack/battle/create/debug/heal register `requiredRole: "owner"`).
  it("gm is a moderation role, not a command-gating tier", () => {
    expect(satisfiesRole(ChatParticipantRole.Gm, ChatParticipantRole.Gm,),).toBe(true,);
    expect(satisfiesRole(ChatParticipantRole.Gm, ChatParticipantRole.Member,),).toBe(true,);
    expect(satisfiesRole(ChatParticipantRole.Gm, ChatParticipantRole.Owner,),).toBe(false,);
    expect(satisfiesRole(ChatParticipantRole.Member, ChatParticipantRole.Gm,),).toBe(true,);
    expect(satisfiesRole(ChatParticipantRole.Owner, ChatParticipantRole.Gm,),).toBe(true,);
  });
});

describe("registerCommand (tiered access)", () => {
  it("records requiredRole metadata without affecting the handler", () => {
    registerCommand("tiered-test", () => ({ handled: true, }), {
      requiredRole: ChatParticipantRole.Owner,
      capabilities: ["read-chat",],
    },);

    expect(getCommandRequirement("tiered-test",),).toBe(ChatParticipantRole.Owner,);
    expect(getCommand("tiered-test",),).toBeDefined();
  });

  it("returns undefined requirement for unrestricted commands", () => {
    registerCommand("open-test", () => ({ handled: true, }), { capabilities: ["read-chat",], },);

    expect(getCommandRequirement("open-test",),).toBeUndefined();
    expect(listCommands(),).toContain("open-test",);
  });

  describe("listCommandCapabilityManifest", () => {
    it("covers every advertised command exactly once with non-empty fields", () => {
      registerCommand("tiered-test", () => ({ handled: true, }), {
        requiredRole: ChatParticipantRole.Owner,
        capabilities: ["read-chat",],
      },);

      const manifest = listCommandCapabilityManifest();
      const names = manifest.map((e,) => e.name);
      expect(names,).toEqual(listCommands(),);
      expect(new Set(names,).size,).toBe(names.length,);
      for (const entry of manifest) {
        expect(entry.name.length,).toBeGreaterThan(0,);
        expect(entry.summary,).toBe("commands." + entry.name,);
        expect(entry.category.length,).toBeGreaterThan(0,);
        expect("mutatesState" in entry,).toBe(false,);
      }

      const tiered = manifest.find((e,) => e.name === "tiered-test");
      expect(tiered?.capabilities,).toEqual(["read-chat",],);
      expect(tiered?.category,).toBe("read-chat",);
      expect(tiered?.requiredRole,).toBe(ChatParticipantRole.Owner,);
    });

    it("leaves unknown commands unknown", () => {
      expect(getCommand("no-such-command-xyz",),).toBeUndefined();
      expect(listCommandCapabilityManifest().some((e,) => e.name === "no-such-command-xyz"),).toBe(false,);
    });
  });
});
