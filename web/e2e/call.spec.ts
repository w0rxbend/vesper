/*
 * End-to-end proof that a call works: two real browsers, the real Vesper server, and a real
 * LiveKit server, with Chromium's fake microphone and camera.
 *
 * Before running, start (from the repository root):
 *   1. LiveKit:        docker compose up -d livekit
 *   2. Vesper server:  the variables from .env.example, with a fresh VESPER_DB, then ./mill server.run
 *   3. The web app:    cd web && npm run dev
 * Then: cd web && VESPER_E2E_DB=<the server's VESPER_DB path> npm run e2e
 * (large-log.spec.ts seeds its messages into that file). offline.spec.ts needs a production build
 * instead of the dev server; see its header.
 *
 * The server allows 5 registrations per client address per hour. This file registers 3 accounts
 * and global-setup.ts the 2 shared ones, so a second run of this file within the hour needs a
 * fresh VESPER_DB.
 */
import { expect, test, type Browser, type Page } from "@playwright/test";
import type { Room } from "livekit-client";

type VesperWindow = Window & { __vesperRoom?: Room };

type Person = { readonly handle: string; readonly displayName: string; readonly email: string };

// One suffix per run keeps emails and handles unique against a database reused within the hour.
const run = Date.now().toString(36).slice(-5);
const alice: Person = { handle: `alice_${run}`, displayName: "Alice", email: `alice-${run}@example.test` };
const bob: Person = { handle: `bob_${run}`, displayName: "Bob", email: `bob-${run}@example.test` };
const carol: Person = { handle: `carol_${run}`, displayName: "Carol", email: `carol-${run}@example.test` };
const PASSWORD = "correct horse battery";

test.describe.configure({ mode: "serial" });

// The direct room of Alice and Bob, shared by the membership test that runs after the call test.
let directRoomPath = "";

async function openSignedIn(browser: Browser, person: Person): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto("/signin");
  await page.getByRole("tab", { name: "Create account" }).click();
  await page.getByLabel("Email").fill(person.email);
  await page.getByLabel("Handle").fill(person.handle);
  await page.getByLabel("Display name").fill(person.displayName);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  return page;
}

async function findPerson(page: Page, person: Person) {
  await page.goto("/people");
  await page.getByLabel("Find by handle or display name").fill(person.handle);
  return page.getByRole("list", { name: "Search results" });
}

/** The LiveKit room of the page, as exposed on window by the dev build. */
async function remoteState(page: Page) {
  return page.evaluate(async () => {
    const room = (window as VesperWindow).__vesperRoom;
    if (room === undefined) return null;
    let audioSubscribed = false;
    let videoSubscribed = false;
    let micMuted: boolean | null = null;
    let audioBytes = 0;
    for (const participant of room.remoteParticipants.values()) {
      for (const publication of participant.trackPublications.values()) {
        if (publication.source === "microphone") micMuted = publication.isMuted;
        const track = publication.track;
        if (!publication.isSubscribed || track === undefined) continue;
        if (track.kind === "audio") {
          audioSubscribed = true;
          const report = await track.getRTCStatsReport();
          report?.forEach((entry: { type: string; kind?: string; bytesReceived?: number }) => {
            if (entry.type === "inbound-rtp" && entry.kind === "audio") audioBytes += entry.bytesReceived ?? 0;
          });
        }
        if (track.kind === "video") videoSubscribed = true;
      }
    }
    return { state: room.state, remotes: room.remoteParticipants.size, audioSubscribed, videoSubscribed, micMuted, audioBytes };
  });
}

/** Asserts a remote audio track is subscribed and its inbound byte count grows over 3 seconds. */
async function expectAudioFlowing(page: Page) {
  await expect.poll(async () => (await remoteState(page))?.audioSubscribed, { timeout: 20_000 }).toBe(true);
  const before = (await remoteState(page))?.audioBytes ?? 0;
  await page.waitForTimeout(3_000);
  const after = (await remoteState(page))?.audioBytes ?? 0;
  expect(after, `inbound audio bytes before ${before}, after ${after}`).toBeGreaterThan(before);
}

async function callLineCount(page: Page, kind: "call_started" | "call_ended"): Promise<number> {
  const roomId = directRoomPath.split("/").pop() ?? "";
  return page.evaluate(
    async ({ roomId, kind }) => {
      const response = await fetch(`/api/rooms/${roomId}/messages`);
      const body = (await response.json()) as { messages: { kind: string }[] };
      return body.messages.filter((message) => message.kind === kind).length;
    },
    { roomId, kind },
  );
}

test("two members talk in a voice call, then video, then both leave", async ({ browser }) => {
  const alicePage = await openSignedIn(browser, alice);
  const bobPage = await openSignedIn(browser, bob);

  // Contacts come before rooms: Alice asks, Bob accepts.
  const aliceHits = await findPerson(alicePage, bob);
  await aliceHits.getByRole("button", { name: "Add contact" }).click();
  await expect(aliceHits.getByText("Requested")).toBeVisible();

  await bobPage.goto("/people");
  const requests = bobPage.getByRole("region", { name: "Contact requests" });
  await requests.getByRole("button", { name: "Accept" }).click();
  await expect(bobPage.getByRole("region", { name: "Contacts" }).getByText("Alice", { exact: true })).toBeVisible();

  // Alice opens the direct room; Bob waits on the home page for the ring.
  await alicePage.goto("/people");
  await alicePage.getByRole("button", { name: "Open direct room with Bob" }).first().click();
  await expect(alicePage).toHaveURL(/\/rooms\/[^/]+$/);
  directRoomPath = new URL(alicePage.url()).pathname;
  await bobPage.goto("/");

  // Alice starts a voice call with her microphone on.
  await alicePage.getByRole("button", { name: "Start a voice call" }).click();
  await alicePage.getByRole("button", { name: "Turn microphone on" }).click();
  await expect(alicePage.getByRole("button", { name: "Microphone on" })).toBeVisible();
  await alicePage.getByRole("button", { name: "Start call" }).click();
  await expect(alicePage.getByRole("toolbar", { name: "Call controls" })).toBeVisible();

  // Bob sees the ring and joins with his microphone on.
  const ring = bobPage.getByRole("region", { name: "Incoming calls" });
  await expect(ring.getByText("Alice is calling")).toBeVisible();
  await ring.getByRole("button", { name: "Join", exact: true }).click();
  await expect(bobPage).toHaveURL(new RegExp(`${directRoomPath}$`));
  await bobPage.getByRole("button", { name: "Turn microphone on" }).click();
  await expect(bobPage.getByRole("button", { name: "Microphone on" })).toBeVisible();
  await bobPage.getByRole("dialog").getByRole("button", { name: "Join call" }).click();
  await expect(bobPage.getByRole("toolbar", { name: "Call controls" })).toBeVisible();

  // Audio flows both ways.
  await expectAudioFlowing(alicePage);
  await expectAudioFlowing(bobPage);

  // The room log records the start, once.
  await expect(alicePage.getByRole("complementary", { name: "Room log" }).getByText(/You started a voice call/)).toBeVisible();
  await expect(bobPage.getByRole("complementary", { name: "Room log" }).getByText(/Alice started a voice call/)).toBeVisible();
  expect(await callLineCount(alicePage, "call_started")).toBe(1);

  // Alice mutes; Bob sees it in LiveKit and on her tile.
  await alicePage.getByRole("button", { name: "Mute microphone" }).click();
  await expect(alicePage.getByRole("button", { name: "Mute microphone" })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await remoteState(bobPage))?.micMuted).toBe(true);
  await expect(bobPage.getByLabel(/^Alice.*, muted$/)).toBeVisible();

  // Alice turns her camera on; Bob receives a video track.
  await alicePage.getByRole("button", { name: "Turn camera off" }).click();
  await expect(alicePage.getByRole("button", { name: "Turn camera off" })).toHaveAttribute("aria-pressed", "false");
  await expect.poll(async () => (await remoteState(bobPage))?.videoSubscribed, { timeout: 20_000 }).toBe(true);

  // Both leave. The LiveKit webhook ends the call: exactly one end line within 15 seconds.
  await alicePage.getByRole("button", { name: "Leave" }).click();
  await bobPage.getByRole("button", { name: "Leave" }).click();
  await expect(alicePage.getByRole("button", { name: "Start a voice call" })).toBeVisible();
  await expect.poll(() => callLineCount(alicePage, "call_ended"), { timeout: 15_000 }).toBe(1);
  // Outside a call the room log is the main column, not the side panel, so match the line anywhere.
  await expect(alicePage.getByText(/Voice call ended/)).toHaveCount(1);
  // LiveKit sends room_finished after departure_timeout (20 s in livekit.yaml). That late webhook
  // must not add a second end line.
  await alicePage.waitForTimeout(22_000);
  expect(await callLineCount(alicePage, "call_ended")).toBe(1);

  await alicePage.context().close();
  await bobPage.context().close();
});

test("an account outside the room cannot get a call token", async ({ browser }) => {
  expect(directRoomPath, "the call test must run first").not.toBe("");
  const carolPage = await openSignedIn(browser, carol);
  const roomId = directRoomPath.split("/").pop() ?? "";
  const statuses = await carolPage.evaluate(async (roomId) => {
    const post = (path: string, body?: unknown) =>
      fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }).then((response) => response.status);
    return {
      token: await post(`/api/rooms/${roomId}/call/token`),
      start: await post(`/api/rooms/${roomId}/call`, { mode: "voice" }),
    };
  }, roomId);
  expect(statuses).toEqual({ token: 403, start: 403 });
  await carolPage.context().close();
});
