// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Behavioural tests for addTableCardLabels — DOM-free label injection for the
 * table-to-card display mode.
 */

import { describe, expect, it, } from "bun:test";
import { addTableCardLabels, } from "./table-cards";

/** Opening `<td ...>` tag immediately followed by `text`. */
function tdTagFor(html: string, text: string,): string {
  const match = html.match(new RegExp(`<td[^>]*>\\s*${text}`,),);
  if (!match) { throw new Error(`no <td> for ${text} in ${html}`,); }
  return match[0]!;
}

describe("addTableCardLabels", () => {
  it("labels body cells by column index even when row widths differ", () => {
    const input = [
      "<table><thead><tr><th>Name</th><th>Age</th><th>City</th></tr></thead>",
      "<tbody><tr><td>Ada</td><td>36</td><td>London</td></tr>",
      "<tr><td>Bob</td></tr>",
      "<tr><td>Cy</td><td>40</td><td>Paris</td><td>Extra</td></tr></tbody></table>",
    ].join("",);

    const out = addTableCardLabels(input,);

    expect(tdTagFor(out, "Ada",),).toContain('data-label="Name"',);
    expect(tdTagFor(out, "36",),).toContain('data-label="Age"',);
    expect(tdTagFor(out, "London",),).toContain('data-label="City"',);
    expect(tdTagFor(out, "Bob",),).toContain('data-label="Name"',);
    expect(tdTagFor(out, "Cy",),).toContain('data-label="Name"',);
    expect(tdTagFor(out, "40",),).toContain('data-label="Age"',);
    expect(tdTagFor(out, "Paris",),).toContain('data-label="City"',);
    expect(out,).toContain("Extra",);
  });

  it("decodes and then attribute-escapes header text so quotes cannot break out", () => {
    const input = "<table><thead><tr><th>A &amp; &quot;B&quot; &lt;x&gt;</th></tr></thead>" +
      "<tbody><tr><td>value</td></tr></tbody></table>";

    const out = addTableCardLabels(input,);

    const tag = tdTagFor(out, "value",);
    const label = tag.match(/data-label="([^"]*)"/,);
    expect(label,).not.toBeNull();
    // Decoded `A & "B" <x>` re-escaped for a double-quoted attribute.
    expect(label?.[1],).toBe("A &amp; &quot;B&quot; &lt;x&gt;",);
    // The closing quote of data-label is followed by the tag end, not injected text.
    expect(tag,).toMatch(/data-label="A &amp; &quot;B&quot; &lt;x&gt;"\s*\/?>/,);
  });

  it("uses the first row's cells as labels when the table has no <th>", () => {
    const input = "<table><tbody><tr><td>Col1</td><td>Col2</td></tr>" +
      "<tr><td>v1</td><td>v2</td></tr></tbody></table>";

    const out = addTableCardLabels(input,);

    expect(tdTagFor(out, "v1",),).toContain('data-label="Col1"',);
    expect(tdTagFor(out, "v2",),).toContain('data-label="Col2"',);
  });

  it("preserves an existing data-label", () => {
    const input = "<table><thead><tr><th>A</th><th>B</th></tr></thead>" +
      '<tbody><tr><td data-label="Keep me">x</td><td>y</td></tr></tbody></table>';

    const out = addTableCardLabels(input,);

    expect(tdTagFor(out, "x",),).toContain('data-label="Keep me"',);
    expect(tdTagFor(out, "x",),).not.toContain('data-label="A"',);
    expect(tdTagFor(out, "y",),).toContain('data-label="B"',);
    expect(out.match(/data-label="Keep me"/g,)?.length,).toBe(1,);
  });

  it("keeps outer labels intact when a cell contains a nested table", () => {
    const input = [
      "<table><thead><tr><th>O1</th><th>O2</th></tr></thead><tbody><tr>",
      "<td><table><thead><tr><th>I1</th></tr></thead>",
      "<tbody><tr><td>inner</td></tr></tbody></table></td>",
      "<td>OUT2</td></tr></tbody></table>",
    ].join("",);

    const out = addTableCardLabels(input,);

    expect(out,).toMatch(/<td[^>]*data-label="O1"[^>]*>\s*<table/,);
    expect(tdTagFor(out, "OUT2",),).toContain('data-label="O2"',);
    expect(tdTagFor(out, "inner",),).toContain('data-label="I1"',);
  });

  it("returns html without any table byte-identically", () => {
    const input = '  <div class="x">a &amp; "b"</div>\n<p>no table</p>  ';
    expect(addTableCardLabels(input,),).toBe(input,);
  });

  it("handles empty, short, and malformed input without throwing or losing content", () => {
    expect(addTableCardLabels("",),).toBe("",);
    expect(addTableCardLabels("hi",),).toBe("hi",);

    const malformed = "<table><tr><th>Head</th><td>Cell";
    const out = addTableCardLabels(malformed,);
    expect(typeof out,).toBe("string",);
    expect(out,).toContain("<table>",);
    expect(out,).toContain("Head",);
    expect(out,).toContain("Cell",);
  });
});
