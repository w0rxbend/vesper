/*
 * Screen share, switching the microphone mid-call, and reconnecting after a network drop, in one
 * real LiveKit call between the shared accounts. The tests run in order on the same call.
 * Run with the stack from the header of call.spec.ts.
 */
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { Room } from "livekit-client";
import { ada, api, ben, expectAudioFlowing, groupRoomWith, remoteState, signedIn, unique } from "./support.ts";

type VesperWindow = Window & { __vesperRoom?: Room };

test.describe.configure({ mode: "serial" });

let adaContext: BrowserContext;
let benContext: BrowserContext;
let adaPage: Page;
let benPage: Page;
let roomId = "";

async function callLines(page: Page, kind: "call_started" | "call_ended"): Promise<number> {
  const window = await api<{ messages: { kind: string }[] }>(page, "GET", `/api/rooms/${roomId}/messages`);
  return window.messages.filter((message) => message.kind === kind).length;
}

/** The device id of the local microphone track that LiveKit is publishing. */
async function publishedMicDevice(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const room = (window as VesperWindow).__vesperRoom;
    const publication = room?.localParticipant.getTrackPublication("microphone" as never);
    return publication?.track?.mediaStreamTrack.getSettings().deviceId ?? null;
  });
}

test.beforeAll(async ({ browser }) => {
  ({ context: adaContext, page: adaPage } = await signedIn(browser, ada));
  ({ context: benContext, page: benPage } = await signedIn(browser, ben));
  roomId = await groupRoomWith(adaPage, benPage, unique("Media check"));

  await adaPage.goto(`/rooms/${roomId}`);
  await adaPage.getByRole("button", { name: "Start a voice call" }).click();
  await adaPage.getByRole("button", { name: "Turn microphone on" }).click();
  await adaPage.getByRole("button", { name: "Start call" }).click();
  await expect(adaPage.getByRole("toolbar", { name: "Call controls" })).toBeVisible();

  await benPage.goto(`/rooms/${roomId}`);
  await benPage.getByRole("button", { name: "Join call" }).first().click();
  await benPage.getByRole("button", { name: "Turn microphone on" }).click();
  await benPage.getByRole("dialog").getByRole("button", { name: "Join call" }).click();
  await expect(benPage.getByRole("toolbar", { name: "Call controls" })).toBeVisible();

  await expectAudioFlowing(benPage);
  await expectAudioFlowing(adaPage);
});

test.afterAll(async () => {
  await adaContext?.close();
  await benContext?.close();
});

test("a shared screen reaches the other member as its own tile, and stopping removes it", async () => {
  const share = adaPage.getByRole("button", { name: "Share screen" });
  await share.click();
  await expect(share).toHaveAttribute("aria-pressed", "true");

  await expect.poll(async () => (await remoteState(benPage))?.screenSubscribed, { timeout: 20_000 }).toBe(true);
  const tile = benPage.getByLabel("Ada's shared screen");
  await expect(tile).toBeVisible();
  // The tile shows a playing video, not an empty frame.
  await expect.poll(() => tile.locator("video").evaluate((video: HTMLVideoElement) => video.videoWidth), { timeout: 15_000 }).toBeGreaterThan(0);

  await share.click();
  await expect(share).toHaveAttribute("aria-pressed", "false");
  await expect(tile).toHaveCount(0);
  await expect.poll(async () => (await remoteState(benPage))?.screenSubscribed).toBe(false);
});

test("switching the microphone mid-call keeps audio flowing to the other member", async () => {
  const before = await publishedMicDevice(adaPage);
  expect(before).not.toBeNull();

  await adaPage.getByRole("button", { name: "Audio and video devices" }).click();
  const dialog = adaPage.getByRole("dialog", { name: "Audio and video" });
  const microphone = dialog.getByRole("combobox", { name: "Microphone" });
  // The list fills once the browser answers enumerateDevices.
  await expect.poll(() => microphone.locator("option").count(), { timeout: 10_000 }).toBeGreaterThan(1);
  const options = await microphone.locator("option").evaluateAll((nodes) =>
    nodes.map((node) => ({ value: (node as HTMLOptionElement).value, label: node.textContent ?? "" })),
  );
  // Chromium's fake device list has a default input and at least one more.
  const other = options.find((option) => option.value !== "" && option.value !== "default" && option.value !== before);
  expect(other, `another microphone among ${JSON.stringify(options)}`).toBeDefined();
  await microphone.selectOption(other?.value ?? "");
  await expect(microphone).toHaveValue(other?.value ?? "");
  await expect.poll(() => publishedMicDevice(adaPage), { timeout: 10_000 }).toBe(other?.value);
  await dialog.getByRole("button", { name: "Close" }).click();

  await expectAudioFlowing(benPage);
});

test("a five-second network drop reconnects the call without ending it", async () => {
  const status = benPage.getByRole("status").filter({ hasText: /Reconnecting/ });
  await benContext.setOffline(true);
  await expect(status).toBeVisible({ timeout: 15_000 });
  await benPage.waitForTimeout(5_000);
  await benContext.setOffline(false);

  await expect(status).toHaveCount(0, { timeout: 30_000 });
  await expect.poll(async () => (await remoteState(benPage))?.state, { timeout: 30_000 }).toBe("connected");
  await expect(benPage.getByRole("toolbar", { name: "Call controls" })).toBeVisible();
  await expectAudioFlowing(benPage, 30_000);
  await expectAudioFlowing(adaPage, 30_000);

  // The server kept the call: one start line, no end line, and the room still shows it live.
  expect(await callLines(adaPage, "call_started")).toBe(1);
  expect(await callLines(adaPage, "call_ended")).toBe(0);
  const room = await api<{ callMode: string }>(adaPage, "GET", `/api/rooms/${roomId}`);
  expect(room.callMode).toBe("voice");
});
