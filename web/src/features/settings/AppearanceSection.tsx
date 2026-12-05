import { useId } from "react";
import { useSettings, useUpdateSettings } from "../../app/settings.ts";
import { FONT_SCALE_MAX, FONT_SCALE_MIN, type Settings, type Theme } from "../../lib/settings/schema.ts";
import { ChoiceGroup, SettingsSection, SwitchRow, type Choice } from "./controls.tsx";

type Appearance = Settings["appearance"];

const THEMES: readonly Choice<Theme>[] = [
  { value: "night-glass", label: "Night Glass", description: "Dark, translucent panels over a soft glow." },
  { value: "midnight", label: "Midnight", description: "Solid black, higher contrast, lightest on battery." },
  { value: "daylight", label: "Daylight", description: "Light theme for bright rooms." },
];

/**
 * The colors of each theme's surfaces for the small previews. They mirror the token sets in
 * styles.css; the previews are decoration (aria-hidden), the choice is read from the labels.
 */
const SWATCH: Record<Theme, { readonly ink: string; readonly panel: string; readonly line: string; readonly text: string; readonly soft: string; readonly bubble: string }> = {
  "night-glass": { ink: "linear-gradient(135deg,#3b1d8f,#07080d 55%,#c2264f)", panel: "rgb(12 13 20 / 0.82)", line: "rgb(255 255 255 / 0.1)", text: "#eef0f6", soft: "#a3a9bc", bubble: "rgb(255 255 255 / 0.08)" },
  midnight: { ink: "#000000", panel: "#08090d", line: "rgb(255 255 255 / 0.16)", text: "#ffffff", soft: "#bcc2d3", bubble: "rgb(255 255 255 / 0.1)" },
  daylight: { ink: "linear-gradient(135deg,#dcd3ff,#f4f5f9 55%,#ffd6df)", panel: "rgb(255 255 255 / 0.9)", line: "rgb(15 18 30 / 0.12)", text: "#14161f", soft: "#4b5165", bubble: "rgb(15 18 30 / 0.07)" },
};

function ThemePreview({ theme, appearance }: { readonly theme: Theme; readonly appearance: Appearance }) {
  const swatch = SWATCH[theme];
  const compact = appearance.messageLayout === "compact";
  return (
    <span aria-hidden="true" className="block h-[88px] overflow-hidden rounded-[12px] p-2" style={{ background: swatch.ink }}>
      <span className="flex h-full overflow-hidden rounded-[9px] border" style={{ background: swatch.panel, borderColor: swatch.line }}>
        <span className="flex w-7 flex-col items-center gap-1 border-e py-1.5" style={{ borderColor: swatch.line }}>
          <span className="size-3.5 rounded-[4px] bg-accent-strong" />
          <span className="size-3.5 rounded-[4px]" style={{ background: swatch.bubble }} />
          <span className="size-3.5 rounded-[4px]" style={{ background: swatch.bubble }} />
        </span>
        <span className="flex flex-1 flex-col justify-end gap-1 p-1.5">
          <span className="flex items-center gap-1">
            {appearance.showAvatars ? <span className="size-3 rounded-full" style={{ background: "linear-gradient(135deg,#2dd4bf,#3b82f6)" }} /> : null}
            <span className={compact ? "h-2 w-3/5 rounded-[3px]" : "h-3 w-3/5 rounded-[6px]"} style={{ background: swatch.bubble }} />
          </span>
          <span className={compact ? "h-2 w-2/5 rounded-[3px]" : "h-3 w-2/5 self-end rounded-[6px] bg-accent-strong"} style={compact ? { background: swatch.soft, opacity: 0.4 } : undefined} />
          <span className="h-1.5 w-1/3 rounded-full" style={{ background: swatch.soft, opacity: 0.6 }} />
        </span>
      </span>
    </span>
  );
}

const fontPercent = (scale: number) => `${Math.round(scale * 100)}%`;

/** Theme, density, text size, motion, message layout, and avatars. Every change shows at once. */
export function AppearanceSection() {
  const appearance = useSettings().appearance;
  const update = useUpdateSettings();
  const set = (change: Partial<Appearance>) => update({ appearance: change });
  const sliderId = useId();
  const hintId = useId();
  return (
    <div className="flex flex-col gap-5">
      <SettingsSection title="Theme" description="Applies at once on every device you use.">
        <ChoiceGroup legend="Theme" value={appearance.theme} choices={THEMES} onChange={(theme) => set({ theme })} preview={(theme) => <ThemePreview theme={theme} appearance={appearance} />} />
      </SettingsSection>
      <SettingsSection title="Layout and text">
        <ChoiceGroup
          legend="Density"
          columns={2}
          value={appearance.density}
          choices={[
            { value: "cozy", label: "Cozy", description: "More room around rows and panels." },
            { value: "compact", label: "Compact", description: "Fits more rooms and messages on screen." },
          ]}
          onChange={(density) => set({ density })}
        />
        <ChoiceGroup
          legend="Message layout"
          columns={2}
          value={appearance.messageLayout}
          choices={[
            { value: "bubbles", label: "Bubbles", description: "Your messages on the right, others on the left." },
            { value: "compact", label: "Compact", description: "Every message in one column." },
          ]}
          onChange={(messageLayout) => set({ messageLayout })}
        />
        <div className="flex flex-col gap-2">
          <div className="flex items-baseline justify-between gap-3">
            <label htmlFor={sliderId} className="text-sm font-medium text-fg">
              Text size
            </label>
            <output htmlFor={sliderId} className="text-sm font-semibold text-fg-soft">
              {fontPercent(appearance.fontScale)}
            </output>
          </div>
          <input
            id={sliderId}
            type="range"
            min={FONT_SCALE_MIN}
            max={FONT_SCALE_MAX}
            step={0.0625}
            value={appearance.fontScale}
            aria-valuetext={fontPercent(appearance.fontScale)}
            aria-describedby={hintId}
            onChange={(event) => set({ fontScale: Number(event.target.value) })}
            className="h-6 w-full cursor-pointer accent-[var(--color-accent-strong)]"
          />
          <p id={hintId} className="m-0 flex justify-between text-xs text-muted">
            <span>{fontPercent(FONT_SCALE_MIN)}</span>
            <span>Scales all text and spacing.</span>
            <span>{fontPercent(FONT_SCALE_MAX)}</span>
          </p>
        </div>
        <SwitchRow label="Show avatars" description="Pictures next to messages in the room log." checked={appearance.showAvatars} onChange={(showAvatars) => set({ showAvatars })} />
      </SettingsSection>
      <SettingsSection title="Motion">
        <ChoiceGroup
          legend="Reduce motion"
          value={appearance.reduceMotion}
          choices={[
            { value: "system", label: "Follow the system", description: "Uses your device's motion setting." },
            { value: "on", label: "Reduce", description: "No animations or page transitions." },
            { value: "off", label: "Full motion", description: "Animations even when the device asks for less." },
          ]}
          onChange={(reduceMotion) => set({ reduceMotion })}
        />
      </SettingsSection>
    </div>
  );
}
