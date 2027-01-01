import { beforeAll, describe, expect, test, } from "bun:test";
import { createLogger, } from "../../logger";
import { createI18nContext, } from "../../middleware/i18n";
import { formatDiceResult, handleRollCommand, parseDiceNotation, rollDice, rollDie, } from "./dice";
import { renderMessage, } from "./i18n/system-message";

const en = createI18nContext("en",).t;

beforeAll(() => {
  createLogger({ level: "error", },);
},);

describe("dice", () => {
  describe("parseDiceNotation", () => {
    test("parses 2d6+3", () => {
      const result = parseDiceNotation("2d6+3",);
      expect(result,).toEqual({ count: 2, sides: 6, modifier: 3, notation: "2d6+3", },);
    });

    test("parses d20", () => {
      const result = parseDiceNotation("d20",);
      expect(result,).toEqual({ count: 1, sides: 20, modifier: 0, notation: "d20", },);
    });

    test("parses 4d6-2", () => {
      const result = parseDiceNotation("4d6-2",);
      expect(result,).toEqual({ count: 4, sides: 6, modifier: -2, notation: "4d6-2", },);
    });

    test("parses 1d100", () => {
      const result = parseDiceNotation("1d100",);
      expect(result,).toEqual({ count: 1, sides: 100, modifier: 0, notation: "1d100", },);
    });

    test("returns null for invalid notation", () => {
      expect(parseDiceNotation("hello",),).toBeNull();
      expect(parseDiceNotation("2d",),).toBeNull();
      expect(parseDiceNotation("d",),).toBeNull();
      expect(parseDiceNotation("2d6+",),).toBeNull();
    });

    test("rejects excessive counts", () => {
      expect(parseDiceNotation("101d6",),).toBeNull();
    });

    test("rejects excessive sides", () => {
      expect(parseDiceNotation("d1001",),).toBeNull();
    });

    test("handles leading zeros", () => {
      const result = parseDiceNotation("02d06",);
      expect(result,).toEqual({ count: 2, sides: 6, modifier: 0, notation: "02d06", },);
    });
  });

  describe("rollDie", () => {
    test("returns value between 1 and sides", () => {
      for (let i = 0; i < 100; i++) {
        const value = rollDie(6,);
        expect(value,).toBeGreaterThanOrEqual(1,);
        expect(value,).toBeLessThanOrEqual(6,);
      }
    });
  });

  describe("rollDice", () => {
    test("rolls 1d20", () => {
      const result = rollDice("d20",);
      expect(result,).not.toBeNull();
      expect(result!.count,).toBe(1,);
      expect(result!.sides,).toBe(20,);
      expect(result!.modifier,).toBe(0,);
      expect(result!.rolls,).toHaveLength(1,);
      expect(result!.rolls[0]!.value,).toBeGreaterThanOrEqual(1,);
      expect(result!.rolls[0]!.value,).toBeLessThanOrEqual(20,);
      expect(result!.total,).toBe(result!.rolls[0]!.value,);
    });

    test("rolls 2d6+3", () => {
      const result = rollDice("2d6+3",);
      expect(result,).not.toBeNull();
      expect(result!.count,).toBe(2,);
      expect(result!.sides,).toBe(6,);
      expect(result!.modifier,).toBe(3,);
      expect(result!.rolls,).toHaveLength(2,);
      const rollSum = result!.rolls[0]!.value + result!.rolls[1]!.value;
      expect(result!.total,).toBe(rollSum + 3,);
    });

    test("returns null for invalid notation", () => {
      expect(rollDice("invalid",),).toBeNull();
    });
  });

  describe("formatDiceResult", () => {
    test("formats result with modifier", () => {
      const result = rollDice("2d6+3",)!;
      const formatted = renderMessage(formatDiceResult(result,), en,);
      expect(formatted,).toContain("🎲",);
      expect(formatted,).toContain("2d6",);
      expect(formatted,).toContain("3",);
      expect(formatted,).toContain("**",);
    });

    test("formats result without modifier", () => {
      const result = rollDice("d20",)!;
      const formatted = renderMessage(formatDiceResult(result,), en,);
      expect(formatted,).toContain("🎲",);
      expect(formatted,).toContain("1d20",);
    });

    test("formats result with negative modifier", () => {
      const result = rollDice("4d6-2",)!;
      const formatted = renderMessage(formatDiceResult(result,), en,);
      expect(formatted,).toContain("4d6",);
      expect(formatted,).toContain("- 2",);
    });
  });

  describe("handleRollCommand", () => {
    test("returns usage when no args", () => {
      const result = renderMessage(handleRollCommand([],), en,);
      expect(result,).toContain("Usage",);
      expect(result,).toContain("/roll",);
    });

    test("returns error for invalid notation", () => {
      const result = renderMessage(handleRollCommand(["invalid",],), en,);
      expect(result,).toContain("Invalid dice notation",);
    });

    test("returns formatted result for valid notation", () => {
      const result = renderMessage(handleRollCommand(["2d6+3",],), en,);
      expect(result,).toContain("🎲",);
      expect(result,).toContain("**",);
    });
  });

  describe("deterministic rng seam", () => {
    test("rollDie honors the injected rng", () => {
      expect(rollDie(6, { rng: () => 0, },),).toBe(1,);
      expect(rollDie(6, { rng: () => 0.999, },),).toBe(6,);
    });

    test("rollDice with a fixed rng is fully deterministic", () => {
      const seq = [0.0, 0.49, 0.99,]; // 1, 3, 6 on d6
      let i = 0;
      const result = rollDice("3d6+2", { rng: () => seq[i++] ?? 0, },)!;
      expect(result.rolls.map((r,) => r.value),).toEqual([1, 3, 6,],);
      expect(result.total,).toBe(12,);
      expect(result.flag,).toBeNull();
    });

    test("handleRollCommand threads the rng seam through", () => {
      const result = renderMessage(handleRollCommand(["d20",], { rng: () => 0.5, },), en,);
      expect(result,).toContain("11",); // floor(0.5*20)+1
    });
  });

  describe("adv / dis flags", () => {
    const lowRng = () => 0.0; // every die shows 1
    const highRng = () => 0.999; // every die shows max
    let call = 0;
    const alternating = () => ((call++ % 2 === 0) ? 0.0 : 0.999);

    test("adv keeps the higher of two sets", () => {
      const result = rollDice("2d6 adv", { rng: alternating, },)!;
      expect(result.flag,).toBe("adv",);
      expect(result.discardedTotal,).not.toBeNull();
      const keptSum = result.rolls.reduce((a, r,) => a + r.value, 0,);
      expect(keptSum,).toBeGreaterThanOrEqual(result.discardedTotal! - result.modifier,);
    });

    test("dis keeps the lower of two sets", () => {
      const result = rollDice("2d6 dis", { rng: alternating, },)!;
      expect(result.flag,).toBe("dis",);
      const keptSum = result.rolls.reduce((a, r,) => a + r.value, 0,);
      expect(keptSum,).toBeLessThanOrEqual(result.discardedTotal! - result.modifier,);
    });

    test("all-equal sets keep one and report the other", () => {
      const result = rollDice("1d6 adv", { rng: lowRng, },)!;
      expect(result.total,).toBe(1,);
      expect(result.discardedTotal,).toBe(1,);
      expect(renderMessage(formatDiceResult(result,), en,),).toContain("advantage",);
    });

    test("handleRollCommand accepts a separate flag arg", () => {
      const result = renderMessage(handleRollCommand(["1d20", "dis",], { rng: highRng, },), en,);
      expect(result,).toContain("disadvantage",);
    });
  });

  describe("explode flag", () => {
    test("max faces reroll and add, capped at 2x count", () => {
      // d4 with rng 0.75 → face 3? floor(0.75*4)+1 = 4 (max). Explode rerolls
      // also 4, but the cap (2 extra for 1 die) stops the chain: 4+4+4 = 12.
      const result = rollDice("1d4 x", { rng: () => 0.75, },)!;
      expect(result.flag,).toBe("x",);
      expect(result.rolls.length,).toBe(3,);
      expect(result.total,).toBe(12,);
    });

    test("non-max faces do not explode", () => {
      const result = rollDice("1d6 x", { rng: () => 0.4, },)!; // face 3 < 6
      expect(result.rolls.length,).toBe(1,);
      expect(result.total,).toBe(3,);
    });
  });
});
