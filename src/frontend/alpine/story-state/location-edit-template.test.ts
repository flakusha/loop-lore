// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { readFileSync, } from "node:fs";
import { join, } from "node:path";

const LOCALES_DIR = join(import.meta.dir, "../../../public/locales",);
const PANEL_HTML = join(import.meta.dir, "../../../components/chat/gm-story-panel.html",);

describe("location-state edit UI template", () => {
  const html = readFileSync(PANEL_HTML, "utf8",);

  test("renders edit, save, and cancel controls wired to the mutation handlers", () => {
    expect(html,).toContain('data-testid="gm-location-state-edit"',);
    expect(html,).toContain('@click="startLocationEdit()"',);
    expect(html,).toContain('@submit.prevent="saveLocationState()"',);
    expect(html,).toContain('@click="cancelLocationEdit()"',);
    expect(html,).toContain('x-model="locationDraft.timeOfDay"',);
    expect(html,).toContain('x-model="locationDraft.weather"',);
    expect(html,).toContain('x-model="locationDraft.atmosphere"',);
    expect(html,).toContain('x-model="locationDraft.description"',);
  });

  test("story.description and story.editLocationState exist in every locale", () => {
    for (const locale of ["en", "ar", "de", "es", "fr", "ja", "ko", "pt", "ru", "zh",]) {
      const catalog = JSON.parse(readFileSync(join(LOCALES_DIR, `${locale}.json`,), "utf8",),) as {
        story: Record<string, string>;
      };

      expect(catalog.story.description, locale,).toBeTruthy();
      expect(catalog.story.editLocationState, locale,).toBeTruthy();
    }
  });
});
