import { useCallback, useSyncExternalStore } from "react";
import type { Settings, SettingsPatch } from "../lib/settings/schema.ts";
import type { SaveStatus } from "../lib/settings/settingsStore.ts";
import { useAccountData } from "./accountData.tsx";

/** The account settings, live: a change anywhere (this tab, another tab, another device) re-renders. */
export function useSettings(): Settings {
  const { settings } = useAccountData();
  return useSyncExternalStore(
    (notify) => settings.subscribe(notify),
    () => settings.value,
  );
}

/**
 * Changes settings. The change applies at once (theme included) and is saved to the server after
 * a short quiet time, version-checked; see SettingsStore.
 */
export function useUpdateSettings(): (patch: SettingsPatch) => void {
  const { settings } = useAccountData();
  return useCallback((patch: SettingsPatch) => settings.update(patch), [settings]);
}

/** Where the last settings change stands (pending, saving, saved, offline, ...), for the saved indicator. */
export function useSettingsStatus(): SaveStatus {
  const { settings } = useAccountData();
  return useSyncExternalStore(
    (notify) => settings.subscribe(notify),
    () => settings.status,
  );
}
