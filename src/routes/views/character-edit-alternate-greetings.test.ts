// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { alternateGreetingsSection, } from "./character-edit-alternate-greetings";

describe("alternateGreetingsSection", () => {
  test("renders zero rows and an enabled add button for no greetings", () => {
    const html = alternateGreetingsSection([], "",);

    expect(html,).toContain(`id="edit-alt-greetings"`,);
    expect(html,).toContain(`id="edit-alt-greeting-rows"`,);
    expect(html,).toContain(`data-testid="alternate-greetings-list"></div>`,);
    expect(html,).not.toContain(`data-testid="alternate-greeting-row"`,);
    expect(html,).toContain(`id="edit-add-alt-greeting"`,);
    expect(html,).not.toContain(`id="edit-add-alt-greeting" disabled`,);
    expect(html,).toContain("Up to 10 alternate greetings, 5000 characters each.",);
  });

  test("renders one row with 1-based aria numbering and the saved value", () => {
    const html = alternateGreetingsSection(["hello there",], "",);

    expect(html.match(/data-testid="alternate-greeting-row"/g,),).toHaveLength(1,);
    expect(html,).toContain(`aria-label="Alternate greeting 1"`,);
    expect(html,).toContain(`>hello there</textarea>`,);
    expect(html,).toContain(`maxlength="5000"`,);
    expect(html,).toContain(`class="form-input form-textarea alt-greeting-input"`,);
    expect(html,).toContain(`class="btn btn-ghost btn-sm alt-greeting-move-up"`,);
    expect(html,).toContain(`class="btn btn-ghost btn-sm alt-greeting-move-down"`,);
    expect(html,).toContain(`class="btn btn-danger btn-sm alt-greeting-remove"`,);
    expect(html,).not.toContain(`id="edit-add-alt-greeting" disabled`,);
  });

  test("renders many rows in order with stable 1-based numbering", () => {
    const html = alternateGreetingsSection(["first", "second", "third",], "",);

    expect(html.match(/data-testid="alternate-greeting-row"/g,),).toHaveLength(3,);
    expect(html.indexOf("first",),).toBeLessThan(html.indexOf("second",),);
    expect(html.indexOf("second",),).toBeLessThan(html.indexOf("third",),);
    for (let i = 1; i <= 3; i++) {
      expect(html,).toContain(`aria-label="Alternate greeting ${i}"`,);
    }
  });

  test("escapes HTML-special characters in the greeting value", () => {
    const evil = `<img src=x onerror="alert(1)"> & 'quoted'`;
    const html = alternateGreetingsSection([evil,], "",);

    expect(html,).toContain(
      `>&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &#x27;quoted&#x27;</textarea>`,
    );

    expect(html,).not.toContain(`<img src=x`,);
    expect(html,).not.toContain(`onerror="alert(1)"`,);
  });

  test("renders an empty-string greeting as an empty textarea", () => {
    const html = alternateGreetingsSection(["",], "",);

    expect(html,).toContain(`></textarea>`,);
    expect(html.match(/data-testid="alternate-greeting-row"/g,),).toHaveLength(1,);
  });

  test("disables the add button at the 10-greeting cap", () => {
    const ten = Array.from({ length: 10, }, (_, i,) => `g${i}`,);
    const html = alternateGreetingsSection(ten, "",);

    expect(html.match(/data-testid="alternate-greeting-row"/g,),).toHaveLength(10,);
    expect(html,).toContain(`id="edit-add-alt-greeting" data-testid="add-alternate-greeting" disabled`,);
  });

  test("carries the CSP nonce attribute onto the init script", () => {
    const html = alternateGreetingsSection([], ` nonce="abc123"`,);

    expect(html,).toContain(`<script nonce="abc123">`,);
    expect(html,).toContain("initAlternateGreetings",);
  });

  test("emits no nonce attribute when passed an empty string", () => {
    const html = alternateGreetingsSection([], "",);

    expect(html,).toContain("<script>",);
    expect(html,).not.toContain(`<script >`,);
  });
});
