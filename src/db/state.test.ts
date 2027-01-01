// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import { CompositeValidator, createMachine, type StateDef, StateMachine, TransitionError, } from "./state";

type Status = "idle" | "running" | "done" | "failed";

const statusDef: StateDef<Status> = {
  values: ["idle", "running", "done", "failed",],
  initial: "idle",
  transitions: {
    idle: ["running",],
    running: ["done", "failed",],
    done: [],
    failed: ["running",],
  },
  terminal: ["done",],
};

describe("StateMachine", () => {
  it("validates known values and rejects unknown states", () => {
    const machine = createMachine(statusDef,);
    expect(machine,).toBeInstanceOf(StateMachine,);
    expect(machine.def,).toBe(statusDef,);
    expect(machine.isValid("running",),).toBe(true,);
    expect(machine.isValid("done",),).toBe(true,);
    expect(machine.isValid("gone" as Status,),).toBe(false,);
  });

  it("allows only declared transitions and treats unknown sources as non-transitionable", () => {
    const machine = createMachine(statusDef,);
    expect(machine.canTransition("idle", "running",),).toBe(true,);
    expect(machine.canTransition("running", "failed",),).toBe(true,);
    expect(machine.canTransition("idle", "done",),).toBe(false,);
    expect(machine.canTransition("done", "idle",),).toBe(false,);
    expect(machine.canTransition("gone" as Status, "idle",),).toBe(false,);
  });

  it("returns the target state on allowed transitions", () => {
    const machine = createMachine(statusDef,);
    expect(machine.transition("running", "done",),).toBe("done",);
  });

  it("throws TransitionError with from/to detail on invalid transitions", () => {
    const machine = createMachine(statusDef,);
    expect(() => machine.transition("idle", "failed",)).toThrow(TransitionError,);

    let caught: Error | undefined;
    try {
      machine.transition("done", "running",);
    } catch (error) {
      caught = error as Error;
    }

    expect(caught,).toBeInstanceOf(TransitionError,);
    expect(caught?.name,).toBe("TransitionError",);
    expect(caught?.message,).toBe("Invalid state transition: done → running",);
  });

  it("detects terminal states from the terminal list only", () => {
    const machine = createMachine(statusDef,);
    expect(machine.isTerminal("done",),).toBe(true,);
    expect(machine.isTerminal("failed",),).toBe(false,);
    expect(machine.isTerminal("idle",),).toBe(false,);
  });
});

describe("CompositeValidator", () => {
  type Phase = "open" | "closed";
  type Mode = "sfw" | "nsfw";

  const phaseMachine = createMachine<Phase>({
    values: ["open", "closed",],
    initial: "open",
    transitions: { open: ["closed",], closed: [], },
    terminal: ["closed",],
  },);

  const modeMachine = createMachine<Mode>({
    values: ["sfw", "nsfw",],
    initial: "sfw",
    transitions: { sfw: ["nsfw",], nsfw: ["sfw",], },
    terminal: [],
  },);

  it("accepts only listed axis pairs", () => {
    const validator = new CompositeValidator(phaseMachine, modeMachine, ["open:sfw", "closed:nsfw",],);
    expect(validator.isValid("open", "sfw",),).toBe(true,);
    expect(validator.isValid("closed", "nsfw",),).toBe(true,);
    expect(validator.isValid("open", "nsfw",),).toBe(false,);
    expect(validator.isValid("closed", "sfw",),).toBe(false,);
    expect(validator.allowed.size,).toBe(2,);
  });

  it("assertValid throws with the offending pair when disallowed", () => {
    const validator = new CompositeValidator(phaseMachine, modeMachine, ["open:sfw",],);
    expect(() => validator.assertValid("open", "sfw",)).not.toThrow();
    expect(() => validator.assertValid("closed", "sfw",)).toThrow("Invalid composite state: closed:sfw",);
  });
});
