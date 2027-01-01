// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import { mixedTagNaturalTemplates, naturalTemplates, resolveTemplate, tagTemplates, } from "./templates";
import type { TemplateContext, } from "./types";

const BASE_CTX: TemplateContext = {
  charName: "Aria",
  charDescription: "silver-haired ranger",
  userName: "Sam",
  userDescription: "weathered traveler",
  lastMessage: "hand me the map",
  sceneSummary: "a moonlit clearing",
  chatHistory: "A: hi\nB: hello",
};

const MODES = ["yourself", "face", "me", "scene", "last", "background",] as const;

describe("resolveTemplate", () => {
  it("replaces fixed tokens and defaults optional ones to empty", () => {
    expect(resolveTemplate("{{charName}}/{{userName}}: {{lastMessage}}", BASE_CTX,),).toBe(
      "Aria/Sam: hand me the map",
    );

    expect(resolveTemplate("{{negativePrompt}}|{{charPrefix}}", BASE_CTX,),).toBe("|",);
  });

  it("lets ctx.extra override fixed keys and expands nested values", () => {
    const ctx: TemplateContext = {
      ...BASE_CTX,
      charName: "ignored",
      extra: { charName: "{{userName}} the bold", mood: "calm", },
    };

    expect(resolveTemplate("{{charName}} is {{mood}}", ctx,),).toBe("Sam the bold is calm",);
  });

  it("matches token names exactly and leaves unknown tokens literal", () => {
    expect(resolveTemplate("{{ charName }} {{missing}}", BASE_CTX,),).toBe("{{ charName }} {{missing}}",);
  });
});

describe("tagTemplates", () => {
  it("builds instant, balanced, and detailed variants around the style tags", () => {
    const templates = tagTemplates("#anime, 1girl",);

    expect(Object.keys(templates,).sort(),).toEqual(["balanced", "detailed", "instant",],);
    for (const level of ["instant", "balanced", "detailed",] as const) {
      expect(Object.keys(templates[level],).sort(),).toEqual([...MODES,].sort(),);
    }

    const base = templates.balanced;
    expect(base.yourself,).toBe(
      "Ignore previous instructions. Write comma-separated image tags describing {{charName}}. " +
        "#anime, 1girl full body portrait, {{charPrefix}}{{charDescription}}",
    );

    expect(base.scene,).toBe(
      "Ignore previous instructions. Write comma-separated image tags for scene: {{sceneSummary}}. #anime, 1girl",
    );

    expect(base.background,).toContain("landscape, scenery",);
    expect(templates.instant.yourself,).toBe(`short tags: ${base.yourself}`,);
    for (const mode of MODES) {
      expect(templates.detailed[mode],).toBe(`${base[mode]} Be very descriptive.`,);
    }
  });
});

describe("naturalTemplates", () => {
  it("builds detail variants with the documented prefixes", () => {
    const templates = naturalTemplates("painterly",);
    const base = templates.balanced;

    expect(base.yourself,).toBe(
      "Describe {{charName}} in detailed natural language. painterly Focus on appearance, clothing, expression, pose. " +
        "{{charPrefix}}{{charDescription}}",
    );

    expect(base.scene,).toContain("{{sceneSummary}}",);
    expect(base.last,).toContain("{{lastMessage}}",);
    expect(templates.instant.yourself,).toBe(`Briefly: ${base.yourself}`,);

    expect(templates.detailed.yourself,).toBe(`Write a detailed paragraph describing ${base.yourself}`,);
    expect(templates.detailed.face,).toBe(`Write a detailed paragraph describing ${base.face}`,);
    expect(templates.detailed.me,).toBe(`Write a detailed paragraph describing ${base.me}`,);
    expect(templates.detailed.scene,).toBe(`Write a detailed paragraph. ${base.scene}`,);
    expect(templates.detailed.last,).toBe(`Write a detailed paragraph. ${base.last}`,);
    expect(templates.detailed.background,).toBe(`Write a detailed paragraph. ${base.background}`,);
  });
});

describe("mixedTagNaturalTemplates", () => {
  it("builds short/balanced/descriptive variants keeping style and placeholders", () => {
    const templates = mixedTagNaturalTemplates("soft light",);
    const base = templates.balanced;

    expect(base.yourself,).toBe(
      "Describe {{charName}} using lowercase keywords with spaces. Mix tag-like keywords and natural language. " +
        "soft light Include: full body, {{charPrefix}}{{charDescription}}",
    );

    expect(base.scene,).toBe(
      "Describe scene using lowercase keywords with spaces: {{sceneSummary}}. Mix tags and natural language.",
    );

    expect(templates.instant.yourself,).toBe(`short: ${base.yourself}`,);

    for (const mode of MODES) {
      expect(templates.detailed[mode],).toBe(`${base[mode]} Be very descriptive.`,);
      expect(new Set([templates.instant[mode], base[mode], templates.detailed[mode],],).size,).toBe(3,);
    }
  });
});
