/*
 * Shared accounts and helpers for the round 2 end-to-end specs.
 *
 * The server allows 5 registrations per client address per hour. call.spec.ts registers 3 of its
 * own, so every other spec shares the two fixed accounts below. global-setup.ts creates them once
 * per database (or signs in when they already exist), makes them contacts, and signs each in once;
 * the specs reuse those sessions, because the server allows only 10 password checks per address per
 * 15 minutes. No spec signs out, which would end the shared session. Each spec leaves the accounts
 * as it found them where a later spec could notice (status, theme, favorites).
 */
import { expect, type Browser, type BrowserContext, type BrowserContextOptions, type Page } from "@playwright/test";
import type { Room } from "livekit-client";

export type Person = { readonly handle: string; readonly displayName: string; readonly email: string };

export const PASSWORD = "correct horse battery";
export const ada: Person = { handle: "e2e_ada", displayName: "Ada", email: "e2e-ada@example.test" };
export const ben: Person = { handle: "e2e_ben", displayName: "Ben", email: "e2e-ben@example.test" };

/** The environment variable that carries the saved session of `person` from global-setup.ts. */
export function sessionVariable(person: Person): string {
  return `VESPER_E2E_SESSION_${person.handle.toUpperCase()}`;
}

/** A new browser context holding the session that global-setup.ts opened for `person`. */
export async function signedInContext(browser: Browser, person: Person): Promise<BrowserContext> {
  const saved = process.env[sessionVariable(person)];
  if (saved === undefined) throw new Error(`No saved session for ${person.handle}; global-setup.ts must run first.`);
  return browser.newContext({ storageState: JSON.parse(saved) as Exclude<BrowserContextOptions["storageState"], string | undefined> });
}

/** A context signed in as `person`, with one page open on Home. */
export async function signedIn(browser: Browser, person: Person): Promise<{ context: BrowserContext; page: Page }> {
  const context = await signedInContext(browser, person);
  return { context, page: await openHome(context) };
}

/** A new page in `context` showing Home once the signed-in app has loaded. */
export async function openHome(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  await page.goto("/");
  await expect(roomList(page)).toBeVisible();
  return page;
}

/** One JSON API call from the page, so the session cookie and the Origin header come with it. */
export async function callApi<T = unknown>(page: Page, method: string, path: string, body?: unknown): Promise<{ status: number; json: T }> {
  return page.evaluate(
    async ({ method, path, body }) => {
      const response = await fetch(path, {
        method,
        headers: body === undefined ? {} : { "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await response.text();
      return { status: response.status, json: (text.length === 0 ? null : JSON.parse(text)) as T };
    },
    { method, path, body },
  );
}

/** Like callApi, but fails the test on any status of 300 or more. */
export async function api<T = unknown>(page: Page, method: string, path: string, body?: unknown): Promise<T> {
  const result = await callApi<T>(page, method, path, body);
  expect(result.status, `${method} ${path}: ${JSON.stringify(result.json)}`).toBeLessThan(300);
  return result.json;
}

/** A list response: a bare array, or an object holding it under `key` (the web client accepts both). */
export async function apiList<T>(page: Page, path: string, key: string): Promise<T[]> {
  const body = await api<T[] | Record<string, T[]>>(page, "GET", path);
  return Array.isArray(body) ? body : (body[key] ?? []);
}

export async function accountId(page: Page): Promise<string> {
  return (await api<{ id: string }>(page, "GET", "/api/account")).id;
}

/**
 * A new group room made by the owner of `ownerPage`, with the owner of `memberPage` invited and
 * accepted through the API. Returns the room id.
 */
export async function groupRoomWith(ownerPage: Page, memberPage: Page, name: string): Promise<string> {
  const room = await api<{ id: string }>(ownerPage, "POST", "/api/rooms", { name });
  const invite = await api<{ id: string }>(ownerPage, "POST", `/api/rooms/${room.id}/invites`, { accountId: await accountId(memberPage) });
  await api(memberPage, "POST", `/api/invites/${invite.id}/accept`);
  return room.id;
}

export async function postMessage(page: Page, roomId: string, body: string): Promise<{ id: string }> {
  return api<{ id: string }>(page, "POST", `/api/rooms/${roomId}/messages`, { body, clientMessageId: crypto.randomUUID() });
}

/** A run suffix keeps room names and message bodies unique when specs rerun against one database. */
export function unique(prefix: string): string {
  return `${prefix} ${Date.now().toString(36).slice(-5)}`;
}

type VesperWindow = Window & { __vesperRoom?: Room };

export type RemoteState = {
  readonly state: string;
  readonly remotes: number;
  readonly audioSubscribed: boolean;
  readonly videoSubscribed: boolean;
  readonly screenSubscribed: boolean;
  readonly micMuted: boolean | null;
  readonly audioBytes: number;
};

/** The LiveKit room of the page, as exposed on window by the dev build. */
export async function remoteState(page: Page): Promise<RemoteState | null> {
  return page.evaluate(async () => {
    const room = (window as VesperWindow).__vesperRoom;
    if (room === undefined) return null;
    let audioSubscribed = false;
    let videoSubscribed = false;
    let screenSubscribed = false;
    let micMuted: boolean | null = null;
    let audioBytes = 0;
    for (const participant of room.remoteParticipants.values()) {
      for (const publication of participant.trackPublications.values()) {
        if (publication.source === "microphone") micMuted = publication.isMuted;
        const track = publication.track;
        if (!publication.isSubscribed || track === undefined) continue;
        if (publication.source === "screen_share") screenSubscribed = true;
        if (track.kind === "audio" && publication.source === "microphone") {
          audioSubscribed = true;
          const report = await track.getRTCStatsReport();
          report?.forEach((entry: { type: string; kind?: string; bytesReceived?: number }) => {
            if (entry.type === "inbound-rtp" && entry.kind === "audio") audioBytes += entry.bytesReceived ?? 0;
          });
        }
        if (track.kind === "video" && publication.source === "camera") videoSubscribed = true;
      }
    }
    return { state: room.state, remotes: room.remoteParticipants.size, audioSubscribed, videoSubscribed, screenSubscribed, micMuted, audioBytes };
  });
}

/** Asserts a remote microphone track is subscribed and its inbound byte count grows over 3 seconds. */
export async function expectAudioFlowing(page: Page, timeout = 20_000): Promise<void> {
  await expect.poll(async () => (await remoteState(page))?.audioSubscribed, { timeout }).toBe(true);
  const before = (await remoteState(page))?.audioBytes ?? 0;
  await page.waitForTimeout(3_000);
  const after = (await remoteState(page))?.audioBytes ?? 0;
  expect(after, `inbound audio bytes before ${before}, after ${after}`).toBeGreaterThan(before);
}

/** The room list in the desktop sidebar. */
export function roomList(page: Page) {
  return page.getByRole("complementary", { name: "Room list" });
}
