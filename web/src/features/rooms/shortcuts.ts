import { useEffect, useRef } from "react";
import { useNavigate } from "react-router";
import { useViewTransition } from "../../app/motion.ts";
import { adjacentRoom, nextUnreadRoom } from "./roomListModel.ts";
import { useOpenRoomId, useRoomOrder } from "./rooms.ts";

export type KeyChord = {
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly key: string;
};

/** Ctrl/Cmd+Shift+F. Plain Ctrl/Cmd+F stays room search. */
export function isMessageSearchChord(event: KeyChord): boolean {
  return (event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === "f";
}

/**
 * App-wide keys: Ctrl/Cmd+K opens the quick switcher; Ctrl/Cmd+Shift+F searches messages;
 * Alt+Up/Down moves to the previous or next room in the list order; Alt+Shift+Up/Down to the
 * previous or next room with unread messages. Room moves and message search are ignored while a
 * modal dialog is open. Room moves are also ignored while focus is in a control that uses
 * Alt+arrows itself (see ownsAltArrows).
 */
export function useRoomShortcuts(openSwitcher: () => void, openMessageSearch: () => void): void {
  const navigate = useNavigate();
  const order = useRoomOrder();
  const openRoomId = useOpenRoomId();
  const transition = useViewTransition();
  // The listener is registered once; it reads the latest values from here.
  const latest = useRef({ order, openRoomId, transition, openSwitcher, openMessageSearch, navigate });
  useEffect(() => {
    latest.current = { order, openRoomId, transition, openSwitcher, openMessageSearch, navigate };
  });

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const current = latest.current;
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        current.openSwitcher();
        return;
      }
      if (isMessageSearchChord(event)) {
        if (document.querySelector("dialog[open]") !== null) return;
        event.preventDefault();
        current.openMessageSearch();
        return;
      }
      if (!event.altKey || event.ctrlKey || event.metaKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
      if (document.querySelector("dialog[open]") !== null || ownsAltArrows(event.target)) return;
      const step = event.key === "ArrowUp" ? -1 : 1;
      const target = event.shiftKey ? nextUnreadRoom(current.order, current.openRoomId, step) : adjacentRoom(current.order, current.openRoomId, step);
      if (target === null) return;
      event.preventDefault();
      void current.navigate(`/rooms/${target.id}`, { viewTransition: current.transition });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

const ALT_ARROW_CONTROLS = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="combobox"], [role="listbox"]';

/**
 * True when `target` gives Alt+Up/Down a meaning of its own: a select opens its list (Windows,
 * Linux), and a text field moves the caret by paragraph (macOS). Taking the keys there would
 * switch rooms instead.
 */
export function ownsAltArrows(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(ALT_ARROW_CONTROLS) !== null;
}
