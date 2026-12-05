import { api } from "../api/client.ts";
import { ApiError, isUnsupported } from "../api/http.ts";
import { versionedSettingsSchema } from "./schema.ts";
import type { SettingsRemote } from "./settingsStore.ts";

/** The settings routes: a missing route means an older server, and a 409 carries the current copy. */
export const settingsRemote: SettingsRemote = {
  async load() {
    try {
      return await api.settings();
    } catch (error) {
      if (isUnsupported(error)) return null;
      throw error;
    }
  },
  async save(version, settings) {
    try {
      return { kind: "saved", version: (await api.saveSettings(version, settings)).version };
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 409) throw error;
      const current = versionedSettingsSchema.safeParse(error.details);
      return { kind: "conflict", current: current.success ? current.data : await api.settings() };
    }
  },
};
