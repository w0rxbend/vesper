import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { THEMES, type Theme } from "./schema.ts";

// Reads the token sets from styles.css and checks WCAG AA contrast (4.5:1) for every text token on
// every surface, per theme, and non-text contrast (3:1, WCAG 1.4.11) for the border that marks a
// text field, against the surface around it and the field's own fill. Translucent colors are
// composited over the theme's ink.

const css = readFileSync(new URL("../../styles.css", import.meta.url), "utf8");

function block(opening: string): string {
  const start = css.indexOf(opening);
  if (start === -1) throw new Error(`styles.css has no ${opening}`);
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open);
  return css.slice(open + 1, close);
}

function colors(source: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const match of source.matchAll(/--color-([a-z0-9-]+):\s*([^;]+);/g)) {
    const [, name, value] = match;
    if (name !== undefined && value !== undefined) found.set(name, value.trim());
  }
  return found;
}

const base = colors(block("@theme static"));
const overrides: Record<Theme, Map<string, string>> = {
  "night-glass": new Map(),
  midnight: colors(block('html[data-theme="midnight"]')),
  daylight: colors(block('html[data-theme="daylight"]')),
};

type Rgba = readonly [number, number, number, number];

function parse(value: string): Rgba {
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex?.[1] !== undefined) {
    const n = Number.parseInt(hex[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1];
  }
  const rgb = /^rgb\((\d+) (\d+) (\d+)(?: \/ ([\d.]+))?\)$/.exec(value);
  if (rgb !== null) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), rgb[4] === undefined ? 1 : Number(rgb[4])];
  throw new Error(`unreadable color ${value}`);
}

function over(top: Rgba, bottom: Rgba): Rgba {
  const a = top[3];
  return [top[0] * a + bottom[0] * (1 - a), top[1] * a + bottom[1] * (1 - a), top[2] * a + bottom[2] * (1 - a), 1];
}

function luminance([r, g, b]: Rgba): number {
  const channel = (value: number) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: Rgba, b: Rgba): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const TEXT = ["fg", "fg-soft", "muted", "faint", "accent-soft", "coral-soft", "mint-soft", "amber-soft"];
const SURFACES = ["ink", "panel", "glass", "dock"];
/** Fills used inside bordered text fields and selects. */
const FIELD_FILLS = ["wash", "wash-strong", "panel"];
const FILLED: readonly (readonly [string, string])[] = [
  ["on-accent", "accent-strong"],
  ["on-pearl", "pearl"],
  ["on-coral", "coral"],
  ["on-mint", "mint"],
];

describe.each(THEMES)("theme %s", (theme) => {
  const token = (name: string): Rgba => {
    const value = overrides[theme].get(name) ?? base.get(name);
    if (value === undefined) throw new Error(`missing --color-${name}`);
    return parse(value);
  };
  const ink = token("ink");
  const surface = (name: string) => over(token(name), ink);

  it.each(TEXT.flatMap((text) => SURFACES.map((back) => [text, back] as const)))("%s text on %s passes AA", (text, back) => {
    expect(contrast(token(text), surface(back))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(FILLED)("%s on %s passes AA", (text, back) => {
    expect(contrast(token(text), surface(back))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(FIELD_FILLS.flatMap((fill) => SURFACES.map((back) => [fill, back] as const)))(
    "field border with a %s fill on %s reaches 3:1",
    (fill, back) => {
      const outside = surface(back);
      const inside = over(token(fill), outside);
      // The fill paints under the border too (background-clip: border-box).
      const border = over(token("field-border"), inside);
      expect(contrast(border, outside)).toBeGreaterThanOrEqual(3);
      expect(contrast(border, inside)).toBeGreaterThanOrEqual(3);
    },
  );
});
