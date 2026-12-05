import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ACCENTS } from "../api/schemas.ts";
import { accentTokens } from "./accent.ts";
import { contrast, over, parseColor } from "./color.ts";
import { THEMES, type Theme } from "./schema.ts";

// Every palette accent, in every theme, must keep accent text and filled controls at WCAG AA.

const css = readFileSync(new URL("../../styles.css", import.meta.url), "utf8");

function block(opening: string): string {
  const start = css.indexOf(opening);
  const open = css.indexOf("{", start);
  return css.slice(open + 1, css.indexOf("}", open));
}

function token(theme: Theme, name: string): string {
  const pattern = new RegExp(`--color-${name}:\\s*([^;]+);`);
  const override = theme === "night-glass" ? null : pattern.exec(block(`html[data-theme="${theme}"]`));
  const value = override?.[1] ?? pattern.exec(block("@theme static"))?.[1];
  if (value === undefined) throw new Error(`missing --color-${name}`);
  return value.trim();
}

const SURFACES = ["ink", "panel", "glass", "dock"];

describe.each(THEMES)("accent tokens in %s", (theme) => {
  const surfaces = SURFACES.map((name) => token(theme, name));
  const ink = parseColor(surfaces[0] ?? "");
  const backgrounds = surfaces.map((value) => over(parseColor(value), ink));

  it.each(ACCENTS)("%s keeps accent text and filled controls readable", (accent) => {
    const tokens = accentTokens(accent, surfaces, theme === "daylight");
    for (const background of backgrounds) {
      expect(contrast(parseColor(tokens.accentSoft), background)).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast(parseColor(tokens.onAccent), parseColor(tokens.accentStrong))).toBeGreaterThanOrEqual(4.5);
    expect(tokens.accent).toBe(accent);
  });
});
