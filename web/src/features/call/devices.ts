import { useEffect, useState } from "react";
import type { Settings } from "../../lib/settings/schema.ts";

export type DeviceKind = "audioinput" | "videoinput" | "audiooutput";

const NOUNS: Record<DeviceKind, string> = {
  audioinput: "microphone",
  videoinput: "camera",
  audiooutput: "speaker",
};

/** A plain explanation of why a device could not start, with the next step. */
export function deviceErrorMessage(error: unknown, kind: DeviceKind): string {
  const noun = NOUNS[kind];
  switch (deviceFailure(error)) {
    case "denied":
      return `Vesper is not allowed to use your ${noun}. Allow it in the browser's site settings, then try again.`;
    case "missing":
      return `No ${noun} was found. Connect one and try again.`;
    case "busy":
      return `Your ${noun} is busy in another app. Close that app and try again.`;
    case "other":
      return `Your ${noun} could not start. Try another device.`;
  }
}

/**
 * Classifies a getUserMedia error by its DOMException name. The older names are what Chrome
 * reported before the spec names existed. This mirrors LiveKit's MediaDeviceFailure without
 * importing LiveKit, so the error text is available before the call code loads.
 */
function deviceFailure(error: unknown): "denied" | "missing" | "busy" | "other" {
  const name = typeof error === "object" && error !== null && "name" in error ? error.name : undefined;
  switch (name) {
    case "NotAllowedError":
    case "PermissionDeniedError":
      return "denied";
    case "NotFoundError":
    case "DevicesNotFoundError":
      return "missing";
    case "NotReadableError":
    case "TrackStartError":
      return "busy";
    default:
      return "other";
  }
}

export function deviceLabel(device: MediaDeviceInfo, index: number, kind: DeviceKind): string {
  if (device.label.length > 0) return device.label;
  const noun = NOUNS[kind];
  return `${noun.charAt(0).toUpperCase()}${noun.slice(1)} ${index + 1}`;
}

/**
 * Lists devices of one kind and refreshes on plug and unplug. Labels stay empty until the
 * browser has granted access once; `refreshKey` lets the caller re-list after a grant.
 */
export function useDeviceList(kind: DeviceKind, refreshKey: unknown): readonly MediaDeviceInfo[] {
  const [devices, setDevices] = useState<readonly MediaDeviceInfo[]>([]);
  useEffect(() => {
    const media = navigator.mediaDevices as MediaDevices | undefined;
    if (media === undefined) return;
    let current = true;
    const list = () => {
      void media.enumerateDevices().then((all) => {
        if (current) setDevices(all.filter((device) => device.kind === kind && device.deviceId.length > 0));
      });
    };
    list();
    media.addEventListener("devicechange", list);
    return () => {
      current = false;
      media.removeEventListener("devicechange", list);
    };
  }, [kind, refreshKey]);
  return devices;
}

const STORAGE_KEY = "vesper.devices";

/** Device ids are per machine, so they stay in this browser and never go into the account settings. */
export type DevicePreference = { readonly micId: string; readonly cameraId: string; readonly speakerId: string };

/** Microphone processing from the account settings ("Voice & video"). */
export function audioCapture(calls: Settings["calls"]): { echoCancellation: boolean; noiseSuppression: boolean; autoGainControl: boolean } {
  return { echoCancellation: calls.echoCancellation, noiseSuppression: calls.noiseSuppression, autoGainControl: calls.autoGainControl };
}

export function readDevicePreference(): DevicePreference {
  const fallback = { micId: "", cameraId: "", speakerId: "" };
  const raw = safeStorage()?.getItem(STORAGE_KEY);
  if (raw === null || raw === undefined) return fallback;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return fallback;
    const record = parsed as Record<string, unknown>;
    return {
      micId: typeof record.micId === "string" ? record.micId.slice(0, 200) : "",
      cameraId: typeof record.cameraId === "string" ? record.cameraId.slice(0, 200) : "",
      speakerId: typeof record.speakerId === "string" ? record.speakerId.slice(0, 200) : "",
    };
  } catch (error) {
    if (error instanceof SyntaxError) return fallback;
    throw error;
  }
}

export function saveDevicePreference(preference: DevicePreference): void {
  safeStorage()?.setItem(STORAGE_KEY, JSON.stringify(preference));
}

/** Storage can be disabled by privacy settings; device memory is a convenience, so it is skipped then. */
function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch (error) {
    if (error instanceof DOMException) return null;
    throw error;
  }
}
