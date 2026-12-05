import { z } from "zod";

// The account settings document (tasks/round2-spec.md, "Profile, settings, presence"). The server
// validates and stores it; the client reads it leniently: every field falls back to its default
// when missing or unreadable, so a document written by a newer client never breaks an older one.

export const THEMES = ["night-glass", "midnight", "daylight"] as const;
export type Theme = (typeof THEMES)[number];

export const FONT_SCALE_MIN = 0.875;
export const FONT_SCALE_MAX = 1.25;
export const PINNED_ROOMS_MAX = 50;

const id = z.guid();

// Each field and section uses .catch: a missing or unreadable value becomes its default.

const appearanceSchema = z.object({
  theme: z.enum(THEMES).catch("night-glass"),
  density: z.enum(["cozy", "compact"]).catch("cozy"),
  fontScale: z.number().min(FONT_SCALE_MIN).max(FONT_SCALE_MAX).catch(1),
  reduceMotion: z.enum(["system", "on", "off"]).catch("system"),
  messageLayout: z.enum(["bubbles", "compact"]).catch("bubbles"),
  showAvatars: z.boolean().catch(true),
});

const notificationsSchema = z.object({
  rings: z.boolean().catch(true),
  messages: z.enum(["all", "mentions-direct", "none"]).catch("mentions-direct"),
  sounds: z.boolean().catch(true),
  desktop: z.boolean().catch(true),
  badge: z.boolean().catch(true),
});

const callsSchema = z.object({
  joinMuted: z.boolean().catch(false),
  joinCameraOff: z.boolean().catch(true),
  noiseSuppression: z.boolean().catch(true),
  echoCancellation: z.boolean().catch(true),
  autoGainControl: z.boolean().catch(true),
});

const privacySchema = z.object({ showStatus: z.boolean().catch(true) });

const roomsSchema = z.object({
  sort: z.enum(["activity", "name"]).catch("activity"),
  pinned: z.array(id).max(PINNED_ROOMS_MAX).catch([]),
});

export const settingsSchema = z.object({
  appearance: appearanceSchema.catch(appearanceSchema.parse({})),
  notifications: notificationsSchema.catch(notificationsSchema.parse({})),
  calls: callsSchema.catch(callsSchema.parse({})),
  privacy: privacySchema.catch(privacySchema.parse({})),
  rooms: roomsSchema.catch(roomsSchema.parse({})),
});
export type Settings = z.infer<typeof settingsSchema>;
export type Appearance = Settings["appearance"];
export type NotificationSettings = Settings["notifications"];

export const DEFAULT_SETTINGS: Settings = settingsSchema.parse({});

/** GET /api/account/settings, and the body of a 409 answer to a stale PUT. */
export const versionedSettingsSchema = z.object({
  version: z.number().int().nonnegative(),
  settings: z.unknown().transform((raw) => settingsSchema.parse(raw ?? {})),
});
export type VersionedSettings = z.infer<typeof versionedSettingsSchema>;

/** A successful PUT answers with at least the new version. */
export const savedSettingsSchema = z.object({ version: z.number().int().nonnegative() }).loose();

/** A change to some fields of the settings; nested sections merge, arrays and values replace. */
export type SettingsPatch = {
  readonly [Section in keyof Settings]?: Partial<Settings[Section]>;
};

/** Applies `patch` on top of `settings` without changing either. */
export function applySettingsPatch(settings: Settings, patch: SettingsPatch): Settings {
  return settingsSchema.parse({
    appearance: { ...settings.appearance, ...patch.appearance },
    notifications: { ...settings.notifications, ...patch.notifications },
    calls: { ...settings.calls, ...patch.calls },
    privacy: { ...settings.privacy, ...patch.privacy },
    rooms: { ...settings.rooms, ...patch.rooms },
  });
}
