import { settingsSchema, type Appearance, type Theme } from "./schema.ts";

/*
  The theme engine. Appearance settings become data attributes and one custom property on <html>;
  styles.css maps them to tokens, so components never read settings to style themselves:

    data-theme           night-glass | midnight | daylight   (token set)
    data-density         cozy | compact                      (custom variant `compact:`)
    data-message-layout  bubbles | compact                   (custom variant `log-compact:`)
    data-reduce-motion   system | on | off                   (on stops animation; off keeps it even when the OS asks to reduce)
    data-show-avatars    true | false                        (custom variant `no-avatars:`)
    --font-scale         0.875 to 1.25, scales the root font size and so every rem
*/

/** Matches --color-ink of each theme, for the browser UI around the page. */
const THEME_COLOR: Record<Theme, string> = {
  "night-glass": "#07080d",
  midnight: "#05060a",
  daylight: "#f4f5f9",
};

export const COLOR_SCHEME: Record<Theme, "dark" | "light"> = {
  "night-glass": "dark",
  midnight: "dark",
  daylight: "light",
};

/** Appearance only, kept in localStorage so the first paint after a reload already has the right theme. */
export const APPEARANCE_KEY = "vesper.appearance";

export function applyAppearance(appearance: Appearance, doc: Document = document): void {
  const root = doc.documentElement;
  root.dataset.theme = appearance.theme;
  root.dataset.density = appearance.density;
  root.dataset.messageLayout = appearance.messageLayout;
  root.dataset.reduceMotion = appearance.reduceMotion;
  root.dataset.showAvatars = String(appearance.showAvatars);
  root.style.setProperty("--font-scale", String(appearance.fontScale));
  root.style.colorScheme = COLOR_SCHEME[appearance.theme];
  doc.querySelector('meta[name="theme-color"]')?.setAttribute("content", THEME_COLOR[appearance.theme]);
  doc.querySelector('meta[name="color-scheme"]')?.setAttribute("content", COLOR_SCHEME[appearance.theme]);
}

/** The appearance stored by the last session in this browser, or the defaults. */
export function storedAppearance(storage: Storage = localStorage): Appearance {
  const fallback = settingsSchema.parse({}).appearance;
  const raw = storage.getItem(APPEARANCE_KEY);
  if (raw === null) return fallback;
  try {
    return settingsSchema.parse({ appearance: JSON.parse(raw) as unknown }).appearance;
  } catch (error) {
    if (error instanceof SyntaxError) return fallback;
    throw error;
  }
}

export function rememberAppearance(appearance: Appearance, storage: Storage = localStorage): void {
  storage.setItem(APPEARANCE_KEY, JSON.stringify(appearance));
}

export function forgetAppearance(storage: Storage = localStorage): void {
  storage.removeItem(APPEARANCE_KEY);
}
