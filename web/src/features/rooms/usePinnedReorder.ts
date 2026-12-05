import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

export type ReorderHandlers = {
  /** The room being moved, by pointer or keyboard. */
  readonly moving: string | null;
  /** Where a pointer drag would drop it (index among the pinned rooms), while dragging. */
  readonly dropIndex: number | null;
  /** Text for a polite live region: what was picked up, moved, or dropped. */
  readonly announcement: string;
  readonly handleProps: (roomId: string, title: string) => {
    readonly onPointerDown: (event: PointerEvent<HTMLElement>) => void;
    readonly onPointerMove: (event: PointerEvent<HTMLElement>) => void;
    readonly onPointerUp: (event: PointerEvent<HTMLElement>) => void;
    readonly onPointerCancel: () => void;
    readonly onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
    readonly onBlur: () => void;
    readonly "aria-pressed": boolean;
  };
};

type Options = {
  readonly order: readonly string[];
  /** The list element; its direct `[data-pin-row]` children are measured for pointer drops. */
  readonly listRef: React.RefObject<HTMLElement | null>;
  readonly move: (roomId: string, toIndex: number) => void;
  readonly restore: (order: readonly string[]) => void;
};

/**
 * Reordering of pinned rooms from a drag handle.
 *
 * Pointer (mouse, pen, touch): press the handle and drag; a line shows the drop place; release to
 * drop. Keyboard: Space or Enter picks the room up, the arrow keys move it one place at a time,
 * Space or Enter drops it, and Escape puts it back where it was. Each step is announced.
 */
export function usePinnedReorder({ order, listRef, move, restore }: Options): ReorderHandlers {
  const [moving, setMoving] = useState<string | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const keyboardStart = useRef<readonly string[] | null>(null);
  const pointer = useRef<{ id: number; roomId: string; startY: number; dragging: boolean } | null>(null);

  const indexAt = (clientY: number): number => {
    const rows = Array.from(listRef.current?.querySelectorAll<HTMLElement>(":scope > [data-pin-row]") ?? []);
    const index = rows.findIndex((row) => {
      const box = row.getBoundingClientRect();
      return clientY < box.top + box.height / 2;
    });
    return index === -1 ? rows.length : index;
  };

  const endPointer = () => {
    pointer.current = null;
    setMoving(null);
    setDropIndex(null);
  };

  return {
    moving,
    dropIndex,
    announcement,
    handleProps: (roomId, title) => ({
      "aria-pressed": moving === roomId && keyboardStart.current !== null,
      onPointerDown: (event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        pointer.current = { id: event.pointerId, roomId, startY: event.clientY, dragging: false };
      },
      onPointerMove: (event) => {
        const drag = pointer.current;
        if (drag === null || drag.id !== event.pointerId) return;
        // A few pixels of slack, so a tap on the handle is not a drag.
        if (!drag.dragging && Math.abs(event.clientY - drag.startY) < 4) return;
        drag.dragging = true;
        setMoving(roomId);
        setDropIndex(indexAt(event.clientY));
      },
      onPointerUp: (event) => {
        const drag = pointer.current;
        if (drag === null || drag.id !== event.pointerId) return;
        if (drag.dragging) {
          const from = order.indexOf(roomId);
          const target = indexAt(event.clientY);
          // Dropping below its own place: the room leaves a gap above the target.
          const to = target > from ? target - 1 : target;
          if (to !== from) {
            move(roomId, to);
            setAnnouncement(`${title} moved to position ${to + 1} of ${order.length}.`);
          }
        }
        endPointer();
      },
      onPointerCancel: endPointer,
      onBlur: () => {
        if (keyboardStart.current === null) return;
        keyboardStart.current = null;
        setMoving(null);
        setAnnouncement(`${title} dropped.`);
      },
      onKeyDown: (event) => {
        const lifted = moving === roomId && keyboardStart.current !== null;
        if (event.key === " " || event.key === "Enter") {
          event.preventDefault();
          if (lifted) {
            keyboardStart.current = null;
            setMoving(null);
            setAnnouncement(`${title} dropped at position ${order.indexOf(roomId) + 1} of ${order.length}.`);
          } else {
            keyboardStart.current = order;
            setMoving(roomId);
            setAnnouncement(`${title} picked up, position ${order.indexOf(roomId) + 1} of ${order.length}. Use the arrow keys to move it, Space to drop, Escape to cancel.`);
          }
          return;
        }
        if (!lifted) return;
        if (event.key === "Escape") {
          event.preventDefault();
          const start = keyboardStart.current;
          keyboardStart.current = null;
          setMoving(null);
          if (start !== null) restore(start);
          setAnnouncement(`Move cancelled. ${title} is back in its place.`);
          return;
        }
        if (event.key === "ArrowUp" || event.key === "ArrowDown") {
          event.preventDefault();
          const from = order.indexOf(roomId);
          const to = Math.max(0, Math.min(order.length - 1, from + (event.key === "ArrowUp" ? -1 : 1)));
          if (to === from) return;
          move(roomId, to);
          setAnnouncement(`${title} moved to position ${to + 1} of ${order.length}.`);
        }
      },
    }),
  };
}
