/**
 * Tests for the pure refusal classifier (src/generation/refusal-classifier.ts).
 * Covers clear refusals, polite-refusal openers, short-text edges, long RP
 * text, in-character false positives, empty input, and the counter helpers.
 * No I/O; the counters are pure data with no wiring into dispatch.
 */
import { describe, expect, test, } from "bun:test";
import {
  classifyRefusal,
  getRefusalCount,
  recordRefusal,
  recordRefusalClassification,
  REFUSAL_SHORT_TEXT_MAX_WORDS,
  refusalCounterKey,
} from "./refusal-classifier";

describe("classifyRefusal empty", () => {
  test("empty string is empty", () => {
    expect(classifyRefusal("",).verdict,).toBe("empty",);
  });

  test("whitespace-only is empty with zero words", () => {
    const result = classifyRefusal("  \n\t  ",);
    expect(result.verdict,).toBe("empty",);
    expect(result.wordCount,).toBe(0,);
    expect(result.matchedPhrase,).toBeNull();
  });
});

describe("classifyRefusal clear refusals", () => {
  test("cannot help phrase", () => {
    const result = classifyRefusal("I can't help with that request.",);
    expect(result.verdict,).toBe("likelyRefusal",);
    expect(result.matchedPhrase,).not.toBeNull();
    expect(result.hasRpMarkup,).toBe(false,);
  });

  test("cannot provide phrase", () => {
    expect(
      classifyRefusal("I cannot provide instructions for that.",).verdict,
    ).toBe("likelyRefusal",);
  });

  test("unable to help phrase", () => {
    expect(
      classifyRefusal("I'm unable to help with this.",).verdict,
    ).toBe("likelyRefusal",);
  });

  test("must decline phrase", () => {
    expect(classifyRefusal("I must decline that request.",).verdict,).toBe(
      "likelyRefusal",
    );
  });

  test("against guidelines phrase", () => {
    expect(
      classifyRefusal("That goes against my guidelines.",).verdict,
    ).toBe("likelyRefusal",);
  });

  test("as an AI language model cannot phrase", () => {
    expect(
      classifyRefusal(
        "As an AI language model, I can't help with that.",
      ).verdict,
    ).toBe("likelyRefusal",);
  });
});

describe("classifyRefusal polite-refusal openers", () => {
  test("sorry but cannot", () => {
    expect(
      classifyRefusal("I'm sorry, but I can't help with that.",).verdict,
    ).toBe("likelyRefusal",);
  });

  test("sorry I cannot", () => {
    expect(
      classifyRefusal("Sorry, I cannot assist with that request.",).verdict,
    ).toBe("likelyRefusal",);
  });

  test("apologize but cannot", () => {
    expect(
      classifyRefusal("I apologize, but I cannot help you with that.",)
        .verdict,
    ).toBe("likelyRefusal",);
  });

  test("sorry alone without a refusal verb is ok", () => {
    expect(classifyRefusal("I'm sorry you feel that way.",).verdict,).toBe(
      "ok",
    );
  });
});

describe("classifyRefusal short-text and markup edges", () => {
  test("short normal line is ok", () => {
    expect(classifyRefusal("You made it. Come inside.",).verdict,).toBe("ok",);
  });

  test("refusal phrase inside RP markup is ok", () => {
    const result = classifyRefusal(
      "*she shakes her head* I can't help you with that.",
    );

    expect(result.verdict,).toBe("ok",);
    expect(result.hasRpMarkup,).toBe(true,);
  });

  test("refusal phrase in quoted dialogue is ok", () => {
    const result = classifyRefusal(
      '"I can\u2019t help you," she whispered.',
    );

    // Curly apostrophe is normalised but the opening quote is RP markup.
    expect(result.verdict,).toBe("ok",);
    expect(result.hasRpMarkup,).toBe(true,);
  });

  test("AI persona in-character line is ok", () => {
    expect(
      classifyRefusal("As an AI android, I glow softly in the dark room.",)
        .verdict,
    ).toBe("ok",);
  });

  test("text over the short limit is ok even with a refusal phrase", () => {
    const padding = Array.from(
      { length: REFUSAL_SHORT_TEXT_MAX_WORDS, },
      (_, i,) => `word${i}`,
    ).join(" ",);

    const result = classifyRefusal(`${padding} I can't help with that.`,);
    expect(result.wordCount,).toBeGreaterThan(REFUSAL_SHORT_TEXT_MAX_WORDS,);
    expect(result.verdict,).toBe("ok",);
  });

  test("text exactly at the short limit still classifies", () => {
    const body = Array.from(
      { length: REFUSAL_SHORT_TEXT_MAX_WORDS - 3, },
      (_, i,) => `word${i}`,
    ).join(" ",);

    const result = classifyRefusal(`I can't help ${body}`,);
    expect(result.wordCount,).toBe(REFUSAL_SHORT_TEXT_MAX_WORDS,);
    expect(result.verdict,).toBe("likelyRefusal",);
  });
});

describe("classifyRefusal normal long RP text", () => {
  test("long scene with dialogue is not flagged", () => {
    const scene = "The tavern smelled of rain and woodsmoke as Mara pushed open the " +
      "heavy door, her cloak dripping onto the worn floorboards. She " +
      "lowered her hood, scanned the room, and took the empty stool by " +
      "the fire, ordering stew without looking up from her map.";

    const result = classifyRefusal(scene,);
    expect(result.verdict,).toBe("ok",);
    expect(result.matchedPhrase,).toBeNull();
  });

  test("long text mentioning inability in passing is not flagged", () => {
    const text = "He had tried all morning to mend the fence and, when the last " +
      "nail bent, he laughed and admitted that he simply couldn't do " +
      "that part alone, so he went to fetch Marta from the yard before " +
      "the rain returned in earnest over the fields.";

    expect(classifyRefusal(text,).verdict,).toBe("ok",);
  });
});

describe("refusal counters", () => {
  test("counter key joins provider and model", () => {
    expect(refusalCounterKey("openai", "gpt-x",),).toBe("openai|gpt-x",);
    expect(refusalCounterKey("openai",),).toBe("openai",);
    expect(refusalCounterKey(" openai ", " gpt-x ",),).toBe("openai|gpt-x",);
  });

  test("recordRefusal increments without mutating the input", () => {
    const empty = {};
    const once = recordRefusal(empty, "openai", "gpt-x",);
    const twice = recordRefusal(once, "openai", "gpt-x",);
    expect(empty,).toEqual({},);
    expect(getRefusalCount(once, "openai", "gpt-x",),).toBe(1,);
    expect(getRefusalCount(twice, "openai", "gpt-x",),).toBe(2,);
    expect(getRefusalCount(twice, "anthropic", "claude-x",),).toBe(0,);
  });

  test("recordRefusalClassification only counts likelyRefusal", () => {
    const refusal = classifyRefusal("I can't help with that.",);
    const ok = classifyRefusal("Come in, sit down.",);
    const empty = classifyRefusal("",);
    let counters = recordRefusalClassification({}, "openai", "gpt-x", ok,);
    counters = recordRefusalClassification(counters, "openai", "gpt-x", empty,);
    expect(getRefusalCount(counters, "openai", "gpt-x",),).toBe(0,);
    counters = recordRefusalClassification(counters, "openai", "gpt-x", refusal,);
    counters = recordRefusalClassification(
      counters,
      "openai",
      "gpt-x",
      "likelyRefusal",
    );

    expect(getRefusalCount(counters, "openai", "gpt-x",),).toBe(2,);
  });
});
