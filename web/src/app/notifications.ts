import type { QueryClient } from "@tanstack/react-query";
import { queryKeys } from "../lib/api/client.ts";
import type { Account, Room, RoomSummary } from "../lib/api/schemas.ts";
import { mentions, notificationPermission, shouldNotifyMessage, shouldNotifyRing, showNotification } from "../lib/notify/notify.ts";
import type { ServerFrame } from "../lib/socket/frames.ts";
import type { AccountData } from "./accountData.tsx";

/** Desktop notifications, from the leader tab only and only while no tab is visible. */
export function notifyFrame(client: QueryClient, data: AccountData, self: Account, frame: ServerFrame, open: (path: string) => void): void {
  if (frame.type !== "message" && frame.type !== "ring") return;
  const context = { settings: data.settings.value.notifications, permission: notificationPermission(), anyTabVisible: false };
  const summary = client.getQueryData<RoomSummary[]>(queryKeys.rooms)?.find((room) => room.id === frame.roomId);
  const room = client.getQueryData<Room>(queryKeys.room(frame.roomId));
  const authorId = frame.authorId;
  if (authorId === self.id) return;
  const author = room?.members.find((member) => member.id === authorId)?.displayName ?? summary?.peer?.displayName ?? "Someone";
  const roomName = summary?.kind === "direct" ? author : (summary?.name ?? room?.name ?? "a room");
  const onClick = () => open(`/rooms/${frame.roomId}`);
  if (frame.type === "ring") {
    if (!shouldNotifyRing(context)) return;
    const kind = frame.mode === "video" ? "video" : "voice";
    showNotification({ title: `Incoming ${kind} call`, body: `${author} is calling in ${roomName}.`, tag: `ring-${frame.roomId}`, onClick });
    return;
  }
  if (frame.kind !== "text") return;
  const facts = { authorIsSelf: false, direct: summary?.kind === "direct", mentionsSelf: mentions(frame.body, self.handle) };
  if (!shouldNotifyMessage(context, facts)) return;
  const title = summary?.kind === "direct" ? author : `${author} in ${roomName}`;
  showNotification({ title, body: frame.body, tag: `room-${frame.roomId}`, onClick });
}
