import { describe, expect, it } from "vitest";
import { ApiError, NETWORK_ERROR } from "../api/http.ts";
import { applySettingsPatch, DEFAULT_SETTINGS, settingsSchema, type Settings, type VersionedSettings } from "./schema.ts";
import { SettingsStore, type SaveResult } from "./settingsStore.ts";

/** A server holding one versioned document, refusing stale versions like the real PUT. */
class FakeServer {
  copy: VersionedSettings = { version: 1, settings: DEFAULT_SETTINGS };
  saves: { version: number; settings: Settings }[] = [];
  missing = false;
  offline = false;

  readonly remote = {
    load: async (): Promise<VersionedSettings | null> => (this.missing ? null : this.copy),
    save: async (version: number, settings: Settings): Promise<SaveResult> => {
      if (this.offline) throw new ApiError(0, NETWORK_ERROR, "offline");
      this.saves.push({ version, settings });
      if (version !== this.copy.version) return { kind: "conflict", current: this.copy };
      this.copy = { version: version + 1, settings };
      return { kind: "saved", version: this.copy.version };
    },
  };

  /** Another device saves a change. */
  otherDevice(change: Parameters<typeof applySettingsPatch>[1]): void {
    this.copy = { version: this.copy.version + 1, settings: applySettingsPatch(this.copy.settings, change) };
  }
}

/** Timers that run only when the test says so. */
class ManualTimers {
  private queue: { callback: () => void; cancelled: boolean }[] = [];
  readonly schedule = (callback: () => void): (() => void) => {
    const timer = { callback, cancelled: false };
    this.queue.push(timer);
    return () => {
      timer.cancelled = true;
    };
  };
  get waiting(): number {
    return this.queue.filter((timer) => !timer.cancelled).length;
  }
  async runAll(): Promise<void> {
    const due = this.queue.filter((timer) => !timer.cancelled);
    this.queue = [];
    for (const timer of due) timer.callback();
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  }
}

function makeStore(server: FakeServer, timers = new ManualTimers()) {
  let cached: VersionedSettings | null = null;
  const saved: VersionedSettings[] = [];
  const store = new SettingsStore({
    remote: server.remote,
    cache: {
      read: async () => cached,
      write: async (value) => {
        cached = value;
      },
    },
    schedule: timers.schedule,
    onSaved: (value) => saved.push(value),
  });
  return { store, timers, saved, cachedCopy: () => cached };
}

describe("settings store", () => {
  it("applies a change at once and saves the burst of changes in one request", async () => {
    const server = new FakeServer();
    const { store, timers } = makeStore(server);
    await store.init();

    store.update({ appearance: { theme: "daylight" } });
    store.update({ appearance: { density: "compact" } });
    const shown = store.value.appearance;
    await timers.runAll();

    expect(shown.theme).toBe("daylight");
    expect(shown.density).toBe("compact");
    expect(server.saves).toHaveLength(1);
    expect(server.copy.version).toBe(2);
    expect(store.version).toBe(2);
  });

  it("caches and broadcasts the copy the server saved, not a change made during the request", async () => {
    const server = new FakeServer();
    const { store, timers, saved, cachedCopy } = makeStore(server);
    await store.init();
    let release = () => {};
    const save = server.remote.save;
    server.remote.save = async (version, settings) => {
      await new Promise<void>((resolve) => (release = resolve));
      return save(version, settings);
    };

    store.update({ appearance: { theme: "daylight" } });
    await timers.runAll();
    store.update({ appearance: { density: "compact" } });
    release();
    for (let i = 0; i < 20; i += 1) await Promise.resolve();

    expect(saved).toEqual([server.copy]);
    expect(cachedCopy()).toEqual(server.copy);
    expect(server.copy.settings.appearance.density).toBe(DEFAULT_SETTINGS.appearance.density);
    expect(store.value.appearance.density).toBe("compact");
  });

  it("on 409 takes the server copy and re-applies the local change on top", async () => {
    const server = new FakeServer();
    const { store, timers } = makeStore(server);
    await store.init();
    server.otherDevice({ notifications: { sounds: false } });

    store.update({ appearance: { theme: "midnight" } });
    await timers.runAll();

    expect(server.saves.map((save) => save.version)).toEqual([1, 2]);
    expect(server.copy.settings.notifications.sounds).toBe(false);
    expect(server.copy.settings.appearance.theme).toBe("midnight");
    expect(store.value).toEqual(server.copy.settings);
  });

  it("a settings frame refetch keeps an unsaved local change", async () => {
    const server = new FakeServer();
    const { store } = makeStore(server);
    await store.init();
    store.update({ appearance: { fontScale: 1.125 } });
    server.otherDevice({ rooms: { sort: "name" } });

    await store.refresh();

    expect(store.value.rooms.sort).toBe("name");
    expect(store.value.appearance.fontScale).toBe(1.125);
  });

  it("keeps changes while offline and saves them when the retry runs", async () => {
    const server = new FakeServer();
    const { store, timers } = makeStore(server);
    await store.init();
    server.offline = true;

    store.update({ privacy: { showStatus: false } });
    await timers.runAll();
    server.offline = false;
    await timers.runAll();

    expect(server.copy.settings.privacy.showStatus).toBe(false);
  });

  it("stays on this device when the server has no settings route", async () => {
    const server = new FakeServer();
    server.missing = true;
    const { store, timers, cachedCopy } = makeStore(server);
    await store.init();

    store.update({ appearance: { theme: "daylight" } });
    await timers.runAll();

    expect(server.saves).toEqual([]);
    expect(cachedCopy()?.settings.appearance.theme).toBe("daylight");
  });

  it("adopts a newer copy saved by another tab, and ignores an older one", async () => {
    const server = new FakeServer();
    const { store } = makeStore(server);
    await store.init();
    const newer = { version: 5, settings: applySettingsPatch(DEFAULT_SETTINGS, { appearance: { theme: "midnight" } }) };

    store.adopt(newer);
    store.adopt({ version: 3, settings: DEFAULT_SETTINGS });

    expect(store.version).toBe(5);
    expect(store.value.appearance.theme).toBe("midnight");
  });
});

describe("settings document", () => {
  it("falls back to defaults for missing and unreadable fields", () => {
    const parsed = settingsSchema.parse({ appearance: { theme: "neon", fontScale: 1.1 }, unknown: true });

    expect(parsed.appearance.theme).toBe("night-glass");
    expect(parsed.appearance.fontScale).toBe(1.1);
    expect(parsed.notifications).toEqual(DEFAULT_SETTINGS.notifications);
  });
});
