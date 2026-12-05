// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { ownsAltArrows } from "./shortcuts.ts";

function element(html: string): Element {
  const host = document.createElement("div");
  host.innerHTML = html;
  const found = host.querySelector("[data-target]");
  if (found === null) throw new Error("no target");
  return found;
}

describe("ownsAltArrows", () => {
  it("leaves Alt+arrows to text fields, selects, and list widgets", () => {
    for (const html of [
      '<input data-target>',
      '<textarea data-target></textarea>',
      '<select data-target></select>',
      '<div contenteditable="true"><p data-target>text</p></div>',
      '<div role="combobox" data-target></div>',
      '<ul role="listbox"><li role="option" data-target>one</li></ul>',
    ]) {
      expect(ownsAltArrows(element(html)), html).toBe(true);
    }
  });

  it("takes Alt+arrows everywhere else", () => {
    expect(ownsAltArrows(element('<button data-target>Join</button>'))).toBe(false);
    expect(ownsAltArrows(element('<div contenteditable="false"><span data-target>x</span></div>'))).toBe(false);
    expect(ownsAltArrows(document.body)).toBe(false);
    expect(ownsAltArrows(null)).toBe(false);
  });
});
