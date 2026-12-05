import { useCallback, useEffect, useRef } from "react";
import { useNavigate } from "react-router";
import { useViewTransition } from "../../app/motion.ts";
import { Avatar } from "../../ui/Avatar.tsx";
import { PersonAvatar } from "../people/PersonAvatar.tsx";
import { useBookmarks, useContacts, useOpenDirectRoom } from "../people/people.tsx";
import { roomTitle } from "../rooms/roomListModel.ts";
import { useRoomOrder } from "../rooms/rooms.ts";
import { buildSwitcher, type SwitcherItem } from "./switcherModel.ts";
import { SwitcherPanel } from "./SwitcherPanel.tsx";

type QuickSwitcherProps = { readonly open: boolean; readonly onClose: () => void };

/**
 * Ctrl/Cmd+K: jump to any room, favorite, or contact. A modal <dialog>, so focus is trapped and
 * returns to where it was on close. The panel remounts on every open, starting with an empty query.
 */
export default function QuickSwitcher({ open, onClose }: QuickSwitcherProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const navigate = useNavigate();
  const transition = useViewTransition();
  const rooms = useRoomOrder();
  const contacts = useContacts();
  const bookmarks = useBookmarks();
  const openDirect = useOpenDirectRoom();

  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  const search = useCallback(
    (query: string) => buildSwitcher({ rooms, contacts: contacts.data ?? [], bookmarks: bookmarks.data ?? [] }, query),
    [rooms, contacts.data, bookmarks.data],
  );

  const select = (item: SwitcherItem) => {
    onClose();
    if (item.kind === "room") {
      void navigate(`/rooms/${item.room.id}`, { viewTransition: transition });
    } else if (item.directRoomId !== null) {
      void navigate(`/rooms/${item.directRoomId}`, { viewTransition: transition });
    } else if (item.isContact) {
      openDirect.mutate(item.accountId);
    } else {
      void navigate("/people", { viewTransition: transition });
    }
  };

  return (
    <dialog
      ref={ref}
      aria-label="Quick switcher"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="mx-auto mt-[12dvh] w-[min(100%-1.5rem,36rem)] overflow-hidden rounded-[22px] border border-line-strong bg-panel p-0 text-fg shadow-[var(--shadow-shell)] open:animate-rise max-md:mt-3"
    >
      {open ? (
        <SwitcherPanel
          search={search}
          onSelect={select}
          onClose={onClose}
          renderIcon={(item) =>
            item.kind === "room" ? (
              item.room.kind === "direct" && item.room.peer !== null ? (
                <PersonAvatar id={item.room.peer.id} name={roomTitle(item.room)} avatarUrl={item.room.peer.avatarUrl} size={32} />
              ) : (
                <Avatar id={item.room.id} name={item.label} size={32} shape="square" />
              )
            ) : (
              <PersonAvatar id={item.accountId} name={item.label} avatarUrl={item.avatarUrl} size={32} />
            )
          }
        />
      ) : null}
    </dialog>
  );
}
