import { isTransient } from "../api/http.ts";
import { applySettingsPatch, DEFAULT_SETTINGS, type Settings, type SettingsPatch, type VersionedSettings } from "./schema.ts";

export type SaveResult =
  | { readonly kind: "saved"; readonly version: number }
  | { readonly kind: "conflict"; readonly current: VersionedSettings };

/**
 * Where the last change stands, for the "saved" indicator on the settings screen:
 * idle (nothing changed yet), pending (waiting out the quiet time), saving, saved, offline (kept
 * and retried later), failed (the server refused the value), device (no settings route on the
 * server, so the change is kept in this browser only).
 */
export type SaveStatus = "idle" | "pending" | "saving" | "saved" | "offline" | "failed" | "device";

export type SettingsRemote = {
  /** The server copy, or null when the server has no settings route yet (settings then stay on this device). */
  load(): Promise<VersionedSettings | null>;
  save(version: number, settings: Settings): Promise<SaveResult>;
};

/** The last known copy in IndexedDB, so the app paints with the right theme before the server answers. */
export type SettingsCache = {
  read(): Promise<VersionedSettings | null>;
  write(value: VersionedSettings): Promise<void>;
};

export type SettingsStoreOptions = {
  readonly remote: SettingsRemote;
  readonly cache: SettingsCache;
  /** Quiet time after the last change before saving. */
  readonly delayMs?: number;
  readonly schedule?: (callback: () => void, delay: number) => () => void;
  /** A save succeeded; the app tells its other tabs. */
  readonly onSaved?: (value: VersionedSettings) => void;
  readonly onError?: (error: unknown) => void;
};

export const SAVE_DELAY_MS = 600;
const RETRY_DELAY_MS = 5_000;
const MAX_CONFLICT_ROUNDS = 3;

const timers = {
  schedule(callback: () => void, delay: number): () => void {
    const handle = setTimeout(callback, delay);
    return () => clearTimeout(handle);
  },
};

/**
 * The account settings: applied the moment they change, saved after a short quiet time, and
 * version-checked on the server. Local changes are kept as a list of patches until the server
 * accepts them. When the server answers 409 (another device saved first), the store takes the
 * server copy and re-applies those patches on top, so neither side's change is lost unless both
 * changed the same field, where this device's change wins.
 */
export class SettingsStore {
  private readonly options: SettingsStoreOptions;
  private readonly listeners = new Set<() => void>();
  private current: Settings = DEFAULT_SETTINGS;
  private currentVersion = 0;
  private pending: SettingsPatch[] = [];
  private remoteMissing = false;
  private cancelTimer: (() => void) | null = null;
  private saving: Promise<void> | null = null;
  private saveStatus: SaveStatus = "idle";

  constructor(options: SettingsStoreOptions) {
    this.options = options;
  }

  get value(): Settings {
    return this.current;
  }

  get version(): number {
    return this.currentVersion;
  }

  get status(): SaveStatus {
    return this.saveStatus;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Paints from the stored copy, then reads the server copy. */
  async init(): Promise<void> {
    const cached = await this.options.cache.read();
    if (cached !== null) this.rebase(cached);
    await this.refresh();
  }

  /** Re-reads the server copy (a `settings` frame said it changed) and keeps unsaved local changes on top. */
  async refresh(): Promise<void> {
    const remote = await this.options.remote.load();
    if (remote === null) {
      this.remoteMissing = true;
      return;
    }
    this.remoteMissing = false;
    if (remote.version >= this.currentVersion) this.rebase(remote);
  }

  /** Adopts a copy another tab saved, when it is newer than this one. */
  adopt(value: VersionedSettings): void {
    if (value.version > this.currentVersion) this.rebase(value);
  }

  /** Applies a change now and saves it after the quiet time. */
  update(patch: SettingsPatch): void {
    this.pending.push(patch);
    this.current = applySettingsPatch(this.current, patch);
    this.saveStatus = "pending";
    this.notify();
    this.scheduleSave(this.options.delayMs ?? SAVE_DELAY_MS);
  }

  /** Saves pending changes now (for example before the page hides). */
  flush(): Promise<void> {
    this.cancelTimer?.();
    this.cancelTimer = null;
    return this.save();
  }

  stop(): void {
    this.cancelTimer?.();
    this.cancelTimer = null;
  }

  private scheduleSave(delay: number): void {
    this.cancelTimer?.();
    const schedule = this.options.schedule ?? timers.schedule;
    this.cancelTimer = schedule(() => {
      this.cancelTimer = null;
      void this.save();
    }, delay);
  }

  private save(): Promise<void> {
    if (this.saving !== null) return this.saving.then(() => this.save());
    if (this.pending.length === 0) return Promise.resolve();
    this.saving = this.saveRounds().finally(() => {
      this.saving = null;
    });
    return this.saving;
  }

  private async saveRounds(): Promise<void> {
    if (this.remoteMissing) {
      this.pending = [];
      await this.options.cache.write({ version: this.currentVersion, settings: this.current });
      this.setStatus("device");
      return;
    }
    this.setStatus("saving");
    for (let round = 0; round < MAX_CONFLICT_ROUNDS; round += 1) {
      const sent = this.pending.length;
      const sentSettings = this.current;
      let result: SaveResult;
      try {
        result = await this.options.remote.save(this.currentVersion, sentSettings);
      } catch (error) {
        this.failed(error);
        return;
      }
      if (result.kind === "saved") {
        this.pending = this.pending.slice(sent);
        this.currentVersion = result.version;
        // The server holds what was sent; changes made during the request are not part of this version.
        const saved = { version: this.currentVersion, settings: sentSettings };
        await this.options.cache.write(saved);
        this.options.onSaved?.(saved);
        if (this.pending.length > 0) this.scheduleSave(0);
        else this.setStatus("saved");
        return;
      }
      this.rebase(result.current);
    }
    // Another device keeps saving at the same moment; try again after a pause.
    this.scheduleSave(RETRY_DELAY_MS);
  }

  /** Offline or a busy server: keep the changes and try later. A refused value: drop local changes and re-read. */
  private failed(error: unknown): void {
    if (isTransient(error)) {
      this.setStatus("offline");
      this.scheduleSave(RETRY_DELAY_MS);
      return;
    }
    this.setStatus("failed");
    this.pending = [];
    this.options.onError?.(error);
    void this.refresh().catch((refreshError: unknown) => this.options.onError?.(refreshError));
  }

  /** Takes `base` as the server copy and re-applies every unsaved local change on top of it. */
  private rebase(base: VersionedSettings): void {
    this.currentVersion = base.version;
    this.current = this.pending.reduce(applySettingsPatch, base.settings);
    this.notify();
  }

  private setStatus(status: SaveStatus): void {
    if (status === this.saveStatus) return;
    this.saveStatus = status;
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}
