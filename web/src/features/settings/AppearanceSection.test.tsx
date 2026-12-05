// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AccountDataContext, type AccountData } from "../../app/accountData.tsx";
import { ApiError, NETWORK_ERROR } from "../../lib/api/http.ts";
import { applySettingsPatch, DEFAULT_SETTINGS, type Settings, type VersionedSettings } from "../../lib/settings/schema.ts";
import { SettingsStore, type SaveResult } from "../../lib/settings/settingsStore.ts";
import { AppearanceSection } from "./AppearanceSection.tsx";
import { SaveIndicator } from "./controls.tsx";

/** A server with one versioned settings document that refuses stale versions like the real PUT. */
class FakeServer {
  copy: VersionedSettings = { version: 1, settings: DEFAULT_SETTINGS };
  saves: number[] = [];
  offline = false;
  readonly remote = {
    load: async () => this.copy,
    save: async (version: number, settings: Settings): Promise<SaveResult> => {
      if (this.offline) throw new ApiError(0, NETWORK_ERROR, "offline");
      this.saves.push(version);
      if (version !== this.copy.version) return { kind: "conflict", current: this.copy };
      this.copy = { version: version + 1, settings };
      return { kind: "saved", version: this.copy.version };
    },
  };
}

async function setup(server: FakeServer) {
  const store = new SettingsStore({
    remote: server.remote,
    cache: { read: async () => null, write: async () => {} },
    delayMs: 0,
  });
  await store.init();
  // The screen reads only the settings store from the account data.
  const data = { settings: store } as unknown as AccountData;
  render(
    <AccountDataContext value={data}>
      <SaveIndicator />
      <AppearanceSection />
    </AccountDataContext>,
  );
  return store;
}

/** The save indicator renders first; the text size <output> is a status too. */
const indicator = () => screen.getAllByRole("status")[0] ?? null;

afterEach(cleanup);

describe("appearance settings", () => {
  it("applies a choice at once and shows it saved", async () => {
    const server = new FakeServer();
    const store = await setup(server);
    fireEvent.click(screen.getByRole("radio", { name: /Daylight/ }));
    expect(store.value.appearance.theme).toBe("daylight");
    expect((screen.getByRole("radio", { name: /Daylight/ }) as HTMLInputElement).checked).toBe(true);
    await waitFor(() => expect(indicator()?.textContent).toBe("All changes saved"));
    expect(server.copy.settings.appearance.theme).toBe("daylight");
  });

  it("on a 409 takes the other device's copy and saves this change on top", async () => {
    const server = new FakeServer();
    const store = await setup(server);
    // Another device saves after this one loaded.
    server.copy = { version: 2, settings: applySettingsPatch(server.copy.settings, { notifications: { sounds: false }, appearance: { density: "compact" } }) };

    fireEvent.click(screen.getByRole("switch", { name: "Show avatars" }));
    await waitFor(() => expect(indicator()?.textContent).toBe("All changes saved"));

    expect(server.saves).toEqual([1, 2]);
    expect(server.copy.version).toBe(3);
    expect(server.copy.settings.appearance.showAvatars).toBe(false);
    expect(server.copy.settings.appearance.density).toBe("compact");
    expect(server.copy.settings.notifications.sounds).toBe(false);
    // The screen shows the merged copy: the other device's density, this device's avatars switch.
    expect((screen.getByRole("radio", { name: /Compact.*Fits more/ }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole("switch", { name: "Show avatars" }).getAttribute("aria-checked")).toBe("false");
    expect(store.version).toBe(3);
  });

  it("says when it is offline and keeps the change", async () => {
    const server = new FakeServer();
    server.offline = true;
    const store = await setup(server);
    fireEvent.change(screen.getByRole("slider", { name: "Text size" }), { target: { value: "1.125" } });
    await waitFor(() => expect(indicator()?.textContent).toContain("Offline"));
    expect(store.value.appearance.fontScale).toBe(1.125);
    expect(screen.getByText("113%")).toBeTruthy();
    act(() => store.stop());
  });
});
