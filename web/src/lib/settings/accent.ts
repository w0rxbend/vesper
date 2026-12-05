import { contrast, mix, over, parseColor, toHex, type Rgba } from "./color.ts";
import type { Theme } from "./schema.ts";
import { COLOR_SCHEME } from "./theme.ts";

/*
  The account accent (one of the eight palette colors, see ACCENTS in lib/api/schemas.ts) becomes
  the UI accent. A raw palette color cannot be used everywhere: lime text on daylight white or white
  text on a pale fill would fail WCAG AA. So the accent is turned into the four accent tokens per
  theme, each adjusted until it reaches 4.5:1 where it is used:

    --color-accent         the color itself, for borders, rings, and tints
    --color-accent-strong  filled controls, paired with --color-on-accent
    --color-on-accent      text on filled controls: white or near black, whichever reaches AA
    --color-accent-soft    accent-colored text on every surface of the theme
*/

/** The design accent; with it the hand-tuned tokens in styles.css stay in place. */
export const DEFAULT_ACCENT = "#7c5cff";

const WHITE: Rgba = [255, 255, 255, 1];
const BLACK: Rgba = [0, 0, 0, 1];
const NEAR_BLACK: Rgba = [11, 11, 18, 1];
const AA = 4.5;
const STEP = 0.04;

export type AccentTokens = {
  readonly accent: string;
  readonly accentStrong: string;
  readonly onAccent: string;
  readonly accentSoft: string;
};

/** Moves `color` toward `target` in small steps until `passes` holds (or it reaches `target`). */
function shiftUntil(color: Rgba, target: Rgba, passes: (candidate: Rgba) => boolean): Rgba {
  for (let amount = 0; amount <= 1; amount += STEP) {
    const candidate = mix(color, target, amount);
    if (passes(candidate)) return candidate;
  }
  return target;
}

/**
 * The accent tokens for one theme. `surfaces` are the theme's background colors (ink first; the
 * translucent ones are composited over it); `light` says whether the theme is light.
 */
export function accentTokens(accentHex: string, surfaces: readonly string[], light: boolean): AccentTokens {
  const accent = parseColor(accentHex);
  const [inkText, ...rest] = surfaces;
  if (inkText === undefined) throw new Error("accentTokens needs at least the ink surface");
  const ink = parseColor(inkText);
  const backgrounds = [ink, ...rest.map((text) => over(parseColor(text), ink))];

  let strong = accent;
  let onAccent = WHITE;
  if (contrast(accent, WHITE) < AA) {
    if (contrast(accent, NEAR_BLACK) >= AA) onAccent = NEAR_BLACK;
    else strong = shiftUntil(accent, BLACK, (candidate) => contrast(candidate, WHITE) >= AA);
  }

  const readable = (candidate: Rgba) => backgrounds.every((background) => contrast(candidate, background) >= AA);
  const soft = shiftUntil(accent, light ? BLACK : WHITE, readable);

  return { accent: toHex(accent), accentStrong: toHex(strong), onAccent: toHex(onAccent), accentSoft: toHex(soft) };
}

const ACCENT_PROPERTIES = ["--color-accent", "--color-accent-strong", "--color-on-accent", "--color-accent-soft", "--shadow-accent", "--color-selection"];
const SURFACES = ["--color-ink", "--color-panel", "--color-glass", "--color-dock"];

/**
 * Applies the account accent on top of the current theme (call after applyAppearance, and again
 * whenever the theme changes). The default accent, or none, keeps the theme's own accent tokens.
 */
export function applyAccent(accent: string | null, theme: Theme, doc: Document = document): void {
  const root = doc.documentElement;
  for (const property of ACCENT_PROPERTIES) root.style.removeProperty(property);
  if (accent === null || accent.toLowerCase() === DEFAULT_ACCENT) return;
  const style = getComputedStyle(root);
  const surfaces = SURFACES.map((name) => style.getPropertyValue(name).trim());
  // Without the stylesheet (tests, a failed CSS load) there is nothing to adjust against.
  if (surfaces.some((value) => value.length === 0)) return;
  const tokens = accentTokens(accent, surfaces, COLOR_SCHEME[theme] === "light");
  root.style.setProperty("--color-accent", tokens.accent);
  root.style.setProperty("--color-accent-strong", tokens.accentStrong);
  root.style.setProperty("--color-on-accent", tokens.onAccent);
  root.style.setProperty("--color-accent-soft", tokens.accentSoft);
  root.style.setProperty("--shadow-accent", `0 12px 30px color-mix(in srgb, ${tokens.accent} 35%, transparent)`);
  root.style.setProperty("--color-selection", `color-mix(in srgb, ${tokens.accent} 40%, transparent)`);
}
