// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { buildEntityImagePrompt, type EntityImageSpec, } from "./entity-image-prompt";

describe("buildEntityImagePrompt", () => {
  test("character prompt uses every provided field deterministically", () => {
    const spec: EntityImageSpec = {
      kind: "character",
      name: "Mira",
      appearance: "silver hair, green eyes",
      outfit: "travel cloak",
      personality: "wry and loyal",
      summary: "A wandering cartographer",
      lore: "She maps the shattered coast",
      worldName: "Vespera",
      contentRating: "mature",
    };

    const first = buildEntityImagePrompt(spec,);
    expect(first,).toEqual(buildEntityImagePrompt(spec,),);
    expect(first.prompt,).toBe(
      "character portrait, detailed face, high quality, Mira, silver hair, green eyes, wearing travel cloak, " +
        "personality: wry and loyal, A wandering cartographer, She maps the shattered coast, " +
        "from the world of Vespera, mature content",
    );

    expect(first.negativePrompt,).toContain("bad anatomy",);
    expect(first.aspect,).toBe("portrait",);
  });

  test("world prompt uses the world name once and the landscape preset", () => {
    const result = buildEntityImagePrompt({
      kind: "world",
      name: "Vespera",
      summary: "A drowned empire of glass towers",
      lore: "Tides rise with the moon",
      worldName: "Vespera",
    },);

    expect(result.prompt,).toBe(
      "fantasy world landscape artwork, highly detailed, high quality, Vespera, " +
        "A drowned empire of glass towers, Tides rise with the moon",
    );

    expect(result.aspect,).toBe("landscape",);
    expect(result.negativePrompt,).toContain("people",);
  });

  test("location prompt is square and includes its world", () => {
    const result = buildEntityImagePrompt({ kind: "location", name: "Glass Harbor", worldName: "Vespera", },);
    expect(result.prompt,).toBe(
      "detailed environment concept art, highly detailed, high quality, Glass Harbor, from the world of Vespera",
    );

    expect(result.aspect,).toBe("square",);
  });

  test("minimal spec omits missing fields without leaking undefined", () => {
    const result = buildEntityImagePrompt({ kind: "character", name: "Nameless", },);
    expect(result.prompt,).toBe("character portrait, detailed face, high quality, Nameless",);
    expect(result.prompt,).not.toContain("undefined",);
    expect(result.prompt,).not.toContain("wearing",);
    expect(result.prompt,).not.toContain("personality:",);
  });

  test("blank fields are treated as absent", () => {
    const result = buildEntityImagePrompt({ kind: "character", name: "Mira", summary: "   ", outfit: "", },);
    expect(result.prompt,).toBe("character portrait, detailed face, high quality, Mira",);
  });
});
