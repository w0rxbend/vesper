import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef } from "react";
import { useNavigate } from "react-router";
import { queryKeys } from "../lib/api/client.ts";
import type { Contact } from "../lib/api/schemas.ts";
import type { ServerFrame } from "../lib/socket/frames.ts";
import { usePwaUpdate } from "./device.ts";
import { useSocketFrames } from "./socket.tsx";
import { dismissToast, showToast } from "./toasts.ts";

/** Toasts for live events the person should notice wherever they are: a new invite, a new version. */
export function useLiveNotices(): void {
  const client = useQueryClient();
  const navigate = useNavigate();
  const onFrame = useCallback(
    (frame: ServerFrame) => {
      if (frame.type !== "invite") return;
      const inviter = client.getQueryData<Contact[]>(queryKeys.contacts)?.find((contact) => contact.id === frame.inviterId)?.displayName;
      showToast({
        id: `invite-${frame.inviteId}`,
        title: "New room invite",
        body: `${inviter ?? "A contact"} invited you to ${frame.roomName}.`,
        action: { label: "See invites", run: () => void navigate("/#room-invites") },
      });
    },
    [client, navigate],
  );
  useSocketFrames(onFrame);

  const { updateReady, update } = usePwaUpdate();
  const updateRef = useRef(update);
  useEffect(() => {
    updateRef.current = update;
  });
  useEffect(() => {
    if (!updateReady) {
      dismissToast("pwa-update");
      return;
    }
    showToast({
      id: "pwa-update",
      title: "A new version of Vesper is ready",
      body: "Reload to use it. A running call ends when the page reloads.",
      action: { label: "Reload now", run: () => updateRef.current() },
    });
  }, [updateReady]);
}
