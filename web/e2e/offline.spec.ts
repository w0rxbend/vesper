/*
 * Offline start and the outbox, on a production build: the service worker serves the app with no
 * network, the room list and log paint from IndexedDB, a message written offline waits in the
 * outbox (also across a reload) and is delivered exactly once when the network returns.
 *
 * Only a production build registers the service worker, so this spec runs in the "preview"
 * project against vite preview on 5173 instead of the dev server:
 *   cd web && npm run build && node_modules/.bin/vite preview --port 5173 --strictPort
 *   npm run e2e:offline
 * The Vesper server and LiveKit run as described in the header of call.spec.ts.
 */
import { expect, test, type Page } from "@playwright/test";
import { ada, api, ben, groupRoomWith, openHome, postMessage, roomList, signedIn, signedInContext, unique } from "./support.ts";

async function bodiesInRoom(page: Page, roomId: string, body: string): Promise<number> {
  const window = await api<{ messages: { body: string }[] }>(page, "GET", `/api/rooms/${roomId}/messages`);
  return window.messages.filter((message) => message.body === body).length;
}

test("the app starts offline from the cache, and a message written offline is delivered once", async ({ browser }) => {
  const { context: adaContext, page: adaPage } = await signedIn(browser, ada);
  const benContext = await signedInContext(browser, ben);
  const benPage = await openHome(benContext);
  const roomName = unique("Offline check");
  const roomId = await groupRoomWith(adaPage, benPage, roomName);
  const earlier = unique("Written before the network went away");
  await postMessage(benPage, roomId, earlier);

  // The service worker installs on the first visit and controls the page from the next load.
  await adaPage.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await adaPage.reload();
  await expect.poll(() => adaPage.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);

  // Ada reads the room once, which stores it in IndexedDB.
  await adaPage.goto(`/rooms/${roomId}`);
  const adaLog = adaPage.getByRole("log", { name: "Messages" });
  await expect(adaLog.getByText(earlier)).toBeVisible();
  await benPage.goto(`/rooms/${roomId}`);
  const benLog = benPage.getByRole("log", { name: "Messages" });
  await expect(benLog.getByText(earlier)).toBeVisible();
  // The cache writes behind the screen; give it a moment before the network goes away.
  await adaPage.waitForTimeout(1_500);

  // Offline reload: the service worker serves the app, IndexedDB the room list and the log.
  await adaContext.setOffline(true);
  const offlinePage = await adaPage.reload();
  expect(offlinePage?.fromServiceWorker(), "the offline reload is answered by the service worker").toBe(true);
  await expect(roomList(adaPage).getByRole("link", { name: new RegExp(roomName) })).toBeVisible();
  await expect(adaLog.getByText(earlier)).toBeVisible();

  // A message written offline shows as pending, and stays pending across another offline reload.
  const offlineBody = unique("Written offline");
  const composer = adaPage.getByLabel(`Message ${roomName}`);
  await composer.fill(offlineBody);
  await composer.press("Enter");
  const pending = adaLog.getByRole("listitem").filter({ hasText: offlineBody });
  await expect(pending.getByRole("status")).toHaveText(/Waiting for the connection|Sending/);
  await adaPage.reload();
  await expect(pending.getByRole("status")).toHaveText(/Waiting for the connection|Sending/);
  expect(await benLog.getByText(offlineBody).count()).toBe(0);

  // Back online: delivered, and only once, on both sides.
  await adaContext.setOffline(false);
  await expect(benLog.getByText(offlineBody)).toHaveCount(1, { timeout: 30_000 });
  await expect(pending.getByRole("status")).toHaveCount(0, { timeout: 30_000 });
  await expect(adaLog.getByText(offlineBody)).toHaveCount(1);
  // Any retry still in flight would land within a few seconds; none may add a second copy.
  await benPage.waitForTimeout(3_000);
  await expect(benLog.getByText(offlineBody)).toHaveCount(1);
  expect(await bodiesInRoom(benPage, roomId, offlineBody)).toBe(1);

  await adaContext.close();
  await benContext.close();
});
