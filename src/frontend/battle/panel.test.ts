// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Battle Panel tests: command mapping + mounted rendering behavior.
 *
 * `battleCommandFor` is the panel's observable command contract (a click or
 * keyboard trigger resolves to exactly one slash command). The mounted tests
 * run the panel on the battle fake DOM: empty-state hint, roster state
 * classes/aria, selection toggling, and destroy semantics. Keyboard cycling
 * and command dispatch live in panel-actions.test.ts.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, } from "bun:test";
import {
  clearFocusLog,
  type FakeEl,
  installBattleDom,
  lastFocus,
  pressKey,
} from "../tests/battle-fake-dom";
import {
  actionButton,
  deadCombatant,
  mountBattle,
  tile,
  view,
} from "../tests/battle-fake-mount";
import { actionAvailable, battleItemCommandFor, } from "./commands";
import {
  type BattleCombatantView,
  battleCommandFor,
  destroyBattlePanel,
  refreshBattle,
  renderBattle,
} from "./panel";

let restoreDom: () => void;

// Pre-file catalog state: whatever earlier files in this worker left in place.
const localeStringsHost = globalThis as { __localeStrings?: unknown };
const initialLocaleStrings = localeStringsHost.__localeStrings;
let savedLocaleStrings: unknown;
let hasSavedLocaleStrings = false;

beforeEach(() => {
  restoreDom = installBattleDom();
  clearFocusLog();
  savedLocaleStrings = localeStringsHost.__localeStrings;
  hasSavedLocaleStrings = true;
  // Seed the alpine i18n catalog the panel labels resolve from.
  localeStringsHost.__localeStrings = {
    battle: {
      battleActions: "Battle actions",
      battleControls: "Battle controls",
      battleItems: "Battle items",
      environmentalEffects: "Environmental effects",
      health: "Health",
      log: "Battle log",
      statusEffects: "Status effects",
      targetSelection: "Target selection",
      turnOrder: "Turn order",
    },
  };
},);

afterEach(() => {
  destroyBattlePanel();
  restoreDom();
  if (hasSavedLocaleStrings) {
    localeStringsHost.__localeStrings = savedLocaleStrings;
    hasSavedLocaleStrings = false;
  }
},);

const roster: BattleCombatantView[] = [
  { id: "alice", name: "Alice", hp: 25, maxHp: 30, initiative: 18, conditions: [], },
  { id: "orc", name: "Orc Grunt", hp: 8, maxHp: 20, initiative: 5, conditions: [], },
];

describe("battleCommandFor", () => {
  it("attack quotes a target name that contains spaces", () => {
    expect(battleCommandFor("attack", "orc", roster,),).toBe(`/attack "Orc Grunt"`,);
  });

  it("attack does not quote a single-word target name", () => {
    const singleWord = [{ id: "alice", name: "Alice", hp: 25, maxHp: 30, initiative: 18, conditions: [], },];
    expect(battleCommandFor("attack", "alice", singleWord,),).toBe("/attack Alice",);
  });

  it("attack returns null without a selected target", () => {
    expect(battleCommandFor("attack", null, roster,),).toBeNull();
  });

  it("heal maps to /heal with the target name", () => {
    expect(battleCommandFor("heal", "alice", roster,),).toBe("/heal Alice",);
  });

  it("heal returns null without a selected target", () => {
    expect(battleCommandFor("heal", null, roster,),).toBeNull();
  });

  it("end always maps to /battle end regardless of target", () => {
    expect(battleCommandFor("end", "alice", roster,),).toBe("/battle end",);
    expect(battleCommandFor("end", null, roster,),).toBe("/battle end",);
  });

  it("ignores a target id that is not in the roster", () => {
    expect(battleCommandFor("attack", "ghost", roster,),).toBeNull();
  });

  it("maps each social verb to /battle social <verb> <target>", () => {
    expect(battleCommandFor("social-intimidate", "orc", roster,),).toBe(`/battle social intimidate "Orc Grunt"`,);
    expect(battleCommandFor("social-taunt", "alice", roster,),).toBe("/battle social taunt Alice",);
    expect(battleCommandFor("social-negotiate", "alice", roster,),).toBe("/battle social negotiate Alice",);
    expect(battleCommandFor("social-surrender", "orc", roster,),).toBe(`/battle social surrender "Orc Grunt"`,);
  });

  it("social verbs need a selected target", () => {
    expect(battleCommandFor("social-intimidate", null, roster,),).toBeNull();
  });

  it("the item action maps to null (it toggles the item menu)", () => {
    expect(battleCommandFor("item", "alice", roster,),).toBeNull();
  });
});

describe("actionAvailable", () => {
  const active = { battleActive: true, hasTarget: true, itemCount: 1, };

  it("end is always available", () => {
    expect(actionAvailable("end", { battleActive: false, hasTarget: false, itemCount: 0, },),).toBe(true,);
    expect(actionAvailable("end", active,),).toBe(true,);
  });

  it("every non-end action needs an active battle", () => {
    const inactive = { battleActive: false, hasTarget: true, itemCount: 1, };
    expect(actionAvailable("attack", inactive,),).toBe(false,);
    expect(actionAvailable("item", inactive,),).toBe(false,);
    expect(actionAvailable("social-taunt", inactive,),).toBe(false,);
  });

  it("targeted actions need a selected target", () => {
    const noTarget = { battleActive: true, hasTarget: false, itemCount: 1, };
    expect(actionAvailable("attack", noTarget,),).toBe(false,);
    expect(actionAvailable("heal", noTarget,),).toBe(false,);
    expect(actionAvailable("social-surrender", noTarget,),).toBe(false,);
    expect(actionAvailable("attack", active,),).toBe(true,);
  });

  it("the item action needs at least one usable item", () => {
    expect(actionAvailable("item", { battleActive: true, hasTarget: true, itemCount: 0, },),).toBe(false,);
    expect(actionAvailable("item", active,),).toBe(true,);
  });
});

describe("battleItemCommandFor", () => {
  const potion = { id: "i1", name: "Healing Potion", quantity: 2, };

  it("uses the item on the selected target, quoting names with spaces", () => {
    expect(battleItemCommandFor(potion, "orc", roster,),).toBe(`/battle use "Healing Potion" "Orc Grunt"`,);
  });

  it("omits the target without a selection (self-use)", () => {
    expect(battleItemCommandFor(potion, null, roster,),).toBe(`/battle use "Healing Potion"`,);
  });

  it("falls back to self-use when the target id is not in the roster", () => {
    expect(battleItemCommandFor(potion, "ghost", roster,),).toBe(`/battle use "Healing Potion"`,);
  });
});

describe("mountBattlePanel", () => {
  it("adds the panel class and shows the empty-state hint", () => {
    const { container, } = mountBattle(null,);
    expect(container.classList.contains("battle-panel",),).toBe(true,);
    // children[0] is the persistent aria-live announcer (panel-live.ts).
    expect(container.children.length,).toBe(2,);
    const hint = container.children[1]!;
    expect(hint.className,).toBe("battle-panel-empty",);
    expect(hint.textContent,).toBe("No active battle. Start one with /battle start.",);
  });

  it("renders header, turn order, roster and action bar for an active battle", () => {
    const { container, } = mountBattle(view(),);
    // children[0] is the persistent aria-live announcer (panel-live.ts).
    const overlay = container.children[1]!;
    expect(overlay.className,).toBe("battle-panel-content",);
    expect(overlay.getAttribute("role",),).toBe("group",);
    expect(overlay.getAttribute("aria-label",),).toBe("Battle controls",);
    expect(overlay.children.map((el,) => el.className),).toEqual([
      "battle-panel-header",
      "battle-turn-order",
      "battle-roster",
      "battle-target-selector",
      "battle-actions",
    ],);

    expect(overlay.children[0]!.innerHTML,).toContain("Round 2",);
  });

  const terminalLog = [
    { type: "attack", damage: 8, critical: false, description: "Alice strikes the orc.", },
    { type: "heal", damage: 3, critical: false, description: "Alice recovers.", },
  ];

  const terminalSummary = {
    battleId: "b1",
    over: true,
    winner: "player" as const,
    rounds: 2,
    survivors: ["Alice",],
    fallen: ["Orc Grunt",],
    lines: ["**Combat over - the party win!**", "Rounds: 2",],
  };

  it("keeps the always-visible log while the battle is active", () => {
    const { container, } = mountBattle(view({ log: terminalLog, },),);
    const overlay = container.children[1]!;
    expect(overlay.children.some((el,) => el.className === "battle-log"),).toBe(true,);
    expect(overlay.children.some((el,) => el.className === "battle-end-card"),).toBe(false,);
  });

  it("folds the terminal log into the end card instead of repeating it", () => {
    const { container, } = mountBattle(
      view({ status: "completed", log: terminalLog, summary: terminalSummary, },),
    );

    const overlay = container.children[1]!;
    expect(overlay.children.some((el,) => el.className === "battle-log"),).toBe(false,);
    const card = overlay.children.find((el,) => el.className === "battle-end-card")!;
    const details = card.children.find((el,) => el.className === "battle-end-card-log")!;
    expect(details.children[0]!.textContent,).toBe("Battle log (2)",);
    expect(details.children[1]!.children,).toHaveLength(2,);
  });

  it("keeps the log visible for a terminal battle without a summary", () => {
    const { container, } = mountBattle(view({ status: "completed", log: terminalLog, },),);
    const overlay = container.children[1]!;
    expect(overlay.children.some((el,) => el.className === "battle-log"),).toBe(true,);
  });

  it("omits the turn-order strip once the battle is no longer active", () => {
    const { container, } = mountBattle(view({ status: "completed", },),);
    const overlay = container.children[1]!;
    expect(overlay.children.map((el,) => el.className),).toEqual([
      "battle-panel-header",
      "battle-roster",
      "battle-target-selector",
      "battle-actions",
    ],);
  });

  it("marks the acting and dead roster states", () => {
    const { container, } = mountBattle(view({
      turnIndex: 1,
      combatants: [...roster, deadCombatant(),],
    },),);

    expect(tile(container, "alice",).classList.contains("is-acting",),).toBe(false,);
    const orc = tile(container, "orc",);
    expect(orc.classList.contains("is-acting",),).toBe(true,);
    expect(orc.getAttribute("aria-current",),).toBe("true",);
    const ghost = tile(container, "ghost",);
    expect(ghost.classList.contains("is-dead",),).toBe(true,);
    expect(ghost.disabled,).toBe(true,);
  });

  it("disables targeted actions until a combatant is selected", () => {
    const { container, } = mountBattle(view(),);
    expect(actionButton(container, "attack",).disabled,).toBe(true,);
    expect(actionButton(container, "heal",).disabled,).toBe(true,);
    expect(actionButton(container, "end",).disabled,).toBe(false,);
    tile(container, "alice",).click();
    expect(actionButton(container, "attack",).disabled,).toBe(false,);
    expect(actionButton(container, "heal",).disabled,).toBe(false,);
  });

  it("refreshBattle re-renders the last rendered state", () => {
    const { container, } = mountBattle(null,);
    refreshBattle();
    expect(container.children[1]!.className,).toBe("battle-panel-empty",);
    renderBattle(view(),);
    refreshBattle();
    expect(container.children[1]!.className,).toBe("battle-panel-content",);
  });
});

describe("target selection", () => {
  it("clicking a tile selects it and clicking again clears it", () => {
    const { container, } = mountBattle(view(),);
    tile(container, "alice",).click();
    expect(tile(container, "alice",).classList.contains("is-selected",),).toBe(true,);
    tile(container, "alice",).click();
    expect(tile(container, "alice",).classList.contains("is-selected",),).toBe(false,);
  });

  it("keeps a single selection when another tile is clicked", () => {
    const { container, } = mountBattle(view(),);
    tile(container, "alice",).click();
    tile(container, "orc",).click();
    expect(tile(container, "orc",).classList.contains("is-selected",),).toBe(true,);
    expect(tile(container, "alice",).classList.contains("is-selected",),).toBe(false,);
  });

  it("dead tiles ignore clicks", () => {
    const { container, } = mountBattle(
      view({ combatants: [...roster, deadCombatant(),], },),
    );

    tile(container, "ghost",).click();
    expect(tile(container, "ghost",).classList.contains("is-selected",),).toBe(false,);
    expect(actionButton(container, "attack",).disabled,).toBe(true,);
  });

  it("Escape clears the selection", () => {
    const { container, } = mountBattle(view(),);
    tile(container, "alice",).click();
    pressKey(container, "Escape",);
    expect(tile(container, "alice",).classList.contains("is-selected",),).toBe(false,);
    expect(actionButton(container, "attack",).disabled,).toBe(true,);
  });

  it("a fresh renderBattle resets the selection", () => {
    const { container, } = mountBattle(view(),);
    tile(container, "alice",).click();
    renderBattle(view(),);
    expect(tile(container, "alice",).classList.contains("is-selected",),).toBe(false,);
  });
});

describe("target selector", () => {
  const overlayOf = (container: FakeEl,): FakeEl => container.children[1]!;
  const section = (container: FakeEl, cls: string,): FakeEl | undefined =>
    overlayOf(container,).children.find((el,) => el.className === cls);

  const options = (container: FakeEl,): FakeEl[] => section(container, "battle-target-selector",)?.children ?? [];
  const option = (container: FakeEl, id: string,): FakeEl | undefined =>
    options(container,).find((el,) => el.dataset.targetId === id);

  it("renders one option per combatant, marking the acting one", () => {
    const { container, } = mountBattle(view(),);
    const picker = section(container, "battle-target-selector",)!;
    expect(picker.getAttribute("role",),).toBe("radiogroup",);
    expect(options(container,),).toHaveLength(2,);
    // Alice acts first (turnIndex 0) — the picker names her self-target role.
    expect(option(container, "alice",)!.textContent,).toBe("Alice (acting)",);
    expect(option(container, "orc",)!.textContent,).toBe("Orc Grunt",);
  });

  it("drives the same selection state as the roster tiles", () => {
    const { container, } = mountBattle(view(),);
    option(container, "orc",)!.click();
    expect(tile(container, "orc",).classList.contains("is-selected",),).toBe(true,);
    expect(option(container, "orc",)!.classList.contains("is-selected",),).toBe(true,);
    expect(actionButton(container, "attack",).disabled,).toBe(false,);
    option(container, "orc",)!.click();
    expect(tile(container, "orc",).classList.contains("is-selected",),).toBe(false,);
  });

  it("surfaces defeated combatants as disabled options the tiles swallow", () => {
    const { container, } = mountBattle(
      view({ combatants: [...roster, deadCombatant(),], },),
    );

    const ghost = option(container, "ghost",)!;
    expect(ghost.disabled,).toBe(true,);
    ghost.click();
    expect(tile(container, "ghost",).classList.contains("is-selected",),).toBe(false,);
    expect(actionButton(container, "attack",).disabled,).toBe(true,);
  });
});

describe("action cost", () => {
  const costOf = (container: FakeEl, kind: string,): string | null => {
    const btn = actionButton(container, kind,);
    const badge = btn.children.find((el,) => el.className === "battle-action-cost");
    return badge?.textContent ?? null;
  };

  it("badges the action-economy drain on attack, heal and item", () => {
    const { container, } = mountBattle(view(),);
    expect(costOf(container, "attack",),).toBe("1 AP",);
    expect(costOf(container, "heal",),).toBe("bonus",);
    expect(costOf(container, "item",),).toBe("1 AP",);
  });

  it("leaves free actions unbadged (socials are free, end is the escape hatch)", () => {
    const { container, } = mountBattle(view(),);
    expect(costOf(container, "social-negotiate",),).toBeNull();
    expect(costOf(container, "end",),).toBeNull();
  });
});

describe("destroyBattlePanel", () => {
  it("detaches keyboard handling and stops rendering", () => {
    const { container, } = mountBattle(view(),);
    destroyBattlePanel();
    const frozenChildren = container.children.length;
    const focusBefore = lastFocus();
    pressKey(container, "ArrowRight",);
    renderBattle(view(),);
    refreshBattle();
    expect(container.children.length,).toBe(frozenChildren,);
    expect(lastFocus(),).toBe(focusBefore,);
    expect(() => destroyBattlePanel()).not.toThrow();
  });
});

afterAll(() => {
  localeStringsHost.__localeStrings = initialLocaleStrings;
},);

describe("panel i18n labels", () => {
  it("falls back to the i18n key when the catalog is empty", () => {
    localeStringsHost.__localeStrings = {};
    const { container, } = mountBattle(view(),);
    // The a11y live region is appended before the overlay; find the panel by class.
    const overlay = container.children.find((el,) => el.className === "battle-panel-content")!;
    expect(overlay.getAttribute("aria-label",),).toBe("battle.battleControls",);
  });
});
