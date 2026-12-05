/*
 * Room invites (decline) and server read markers across tabs, between the shared accounts.
 * Run with the stack from the header of call.spec.ts.
 */
import { expect, test } from "@playwright/test";
import { ada, api, apiList, ben, callApi, groupRoomWith, openHome, postMessage, roomList, signedIn, unique } from "./support.ts";

type RoomSummary = { id: string; unreadCount: number };

test("an invited contact sees who invited them to which room, declines, and stays out", async ({ browser }) => {
  const { context: adaContext, page: adaPage } = await signedIn(browser, ada);
  const { context: benContext, page: benPage } = await signedIn(browser, ben);
  const roomName = unique("Book club");
  const room = await api<{ id: string }>(adaPage, "POST", "/api/rooms", { name: roomName });

  // Ada invites Ben from the room's member dialog.
  await adaPage.goto(`/rooms/${room.id}`);
  await adaPage.getByRole("button", { name: "Members and invites" }).click();
  const dialog = adaPage.getByRole("dialog", { name: "Room settings" });
  await dialog.getByRole("listitem").filter({ hasText: "Ben" }).getByRole("button", { name: "Invite" }).click();
  await expect(dialog.getByRole("heading", { name: "Waiting to accept" })).toBeVisible();

  // Ben sees the inviter and the room name on Home, live, and declines.
  const invites = benPage.getByRole("region", { name: "Room invites" });
  await expect(invites.getByText(`Ada invited you to ${roomName}`)).toBeVisible();
  await invites.getByRole("button", { name: `Decline the invite to ${roomName}` }).click();
  await expect(invites).toHaveCount(0);

  // Ada's open dialog shows the invite as declined, without a reload.
  await expect(dialog.getByRole("heading", { name: "Declined" })).toBeVisible();
  await expect(dialog.getByRole("listitem").filter({ hasText: "Ben" }).getByText("Declined", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Waiting to accept" })).toHaveCount(0);

  // Ben is not a member: the room is not listed and its log and detail are refused.
  const benRooms = await apiList<RoomSummary>(benPage, "/api/rooms", "rooms");
  expect(benRooms.some((listed) => listed.id === room.id)).toBe(false);
  expect((await callApi(benPage, "GET", `/api/rooms/${room.id}/messages`)).status).toBe(403);
  expect((await callApi(benPage, "GET", `/api/rooms/${room.id}`)).status).toBe(403);
  await expect(roomList(benPage).getByRole("link", { name: new RegExp(roomName) })).toHaveCount(0);

  await adaContext.close();
  await benContext.close();
});

test("reading a room in one tab clears its unread badge in the other tab and after a reload", async ({ browser }) => {
  const { context: adaContext, page: adaPage } = await signedIn(browser, ada);
  const { context: benContext, page: benTabB } = await signedIn(browser, ben);
  const roomName = unique("Unread check");
  const roomId = await groupRoomWith(adaPage, benTabB, roomName);
  // Ben joined through the API, behind the page's back; a reload lists the room.
  await benTabB.reload();
  const row = roomList(benTabB).getByRole("link", { name: new RegExp(roomName) });
  await expect(row).toBeVisible();
  await expect(row).not.toContainText("unread");

  // Ada writes; Ben's list shows the unread badge live.
  const body = unique("Did you read this");
  await postMessage(adaPage, roomId, body);
  await expect(row).toContainText("1 unread message");

  // Tab A, in the same browser, opens the room and reads the message.
  const benTabA = await openHome(benContext);
  await benTabA.goto(`/rooms/${roomId}`);
  await expect(benTabA.getByRole("log", { name: "Messages" }).getByText(body)).toBeVisible();

  // Tab B drops the badge without being touched, and keeps it dropped after a reload.
  await expect(row).not.toContainText("unread");
  await benTabB.reload();
  await expect(row).toBeVisible();
  await expect(row).not.toContainText("unread");
  const listed = (await apiList<RoomSummary>(benTabB, "/api/rooms", "rooms")).find((room) => room.id === roomId);
  expect(listed?.unreadCount).toBe(0);

  await adaContext.close();
  await benContext.close();
});
