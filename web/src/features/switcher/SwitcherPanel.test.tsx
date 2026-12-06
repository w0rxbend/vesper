// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Bookmark, Contact, RoomSummary } from "../../lib/api/schemas.ts";
import { buildSwitcher, type SwitcherItem } from "./switcherModel.ts";
import { SwitcherPanel } from "./SwitcherPanel.tsx";

const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;

function room(n: number, name: string, change: Partial<RoomSummary> = {}): RoomSummary {
  return {
    id: uuid(n),
    name,
    kind: "group",
    creatorId: uuid(99),
    memberCount: 3,
    callMode: "idle",
    lastMessage: null,
    peer: null,
    unreadCount: 0,
    lastReadMessageId: null,
    ...change,
  };
}

const rooms = [room(1, "Design sprint"), room(2, "Standup"), room(3, "Launch plan")];
const contacts: Contact[] = [{ id: uuid(20), handle: "bob_k", displayName: "Bob Kim", avatarUrl: null, presence: "online", statusText: null }];
const bookmarks: Bookmark[] = [
  {
    kind: "account",
    id: uuid(30),
    accountId: uuid(21),
    handle: "carol",
    displayName: "Carol Diaz",
    avatarUrl: null,
    presence: "idle",
    statusText: "Back at 3",
    isContact: true,
    directRoomId: uuid(40),
  },
];
const search = (query: string) => buildSwitcher({ rooms, contacts, bookmarks }, query);

function setup() {
  const onSelect = vi.fn<(item: SwitcherItem) => void>();
  const onClose = vi.fn();
  render(<SwitcherPanel search={search} onSelect={onSelect} onClose={onClose} renderIcon={() => null} />);
  const input = screen.getByRole("combobox", { name: "Search rooms and people" });
  return { onSelect, onClose, input };
}

function activeLabel(input: HTMLElement): string | null {
  const id = input.getAttribute("aria-activedescendant");
  return id === null ? null : (document.getElementById(id)?.textContent ?? null);
}

// jsdom does not lay out, so it has no scrollIntoView.
Element.prototype.scrollIntoView = () => {};

afterEach(cleanup);

describe("quick switcher", () => {
  it("starts on the first room and lists rooms and favorites", () => {
    const { input } = setup();
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Design sprintGroup · 3 members",
      "StandupGroup · 3 members",
      "Launch planGroup · 3 members",
      "Carol DiazBack at 3",
      "Search messagesAcross every room",
    ]);
    expect(activeLabel(input)).toContain("Design sprint");
    expect(screen.getAllByRole("option")[0]?.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("option", { name: /Search messages/ }).textContent).toContain("Search messages");
  });

  it("moves with the arrow keys, wrapping at both ends, and opens with Enter", () => {
    const { input, onSelect } = setup();
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(activeLabel(input)).toContain("Search messages");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(activeLabel(input)).toContain("Design sprint");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0]?.[0]).toMatchObject({ kind: "room", label: "Standup" });
  });

  it("filters as you type and puts the best match first", () => {
    const { input, onSelect } = setup();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.change(input, { target: { value: "bob" } });
    expect(screen.getAllByRole("option")).toHaveLength(1);
    expect(activeLabel(input)).toContain("Bob Kim");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSelect.mock.calls[0]?.[0]).toMatchObject({ kind: "person", accountId: uuid(20), isContact: true, directRoomId: null });
  });

  it("finds a favorite's existing direct room", () => {
    const { input, onSelect } = setup();
    fireEvent.change(input, { target: { value: "@carol" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSelect.mock.calls[0]?.[0]).toMatchObject({ kind: "person", directRoomId: uuid(40) });
  });

  it("says when nothing matches and ignores Enter", () => {
    const { input, onSelect } = setup();
    fireEvent.change(input, { target: { value: "zzzz" } });
    expect(screen.getByRole("status").textContent).toContain("Nothing matches");
    expect(input.getAttribute("aria-activedescendant")).toBeNull();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("offers Search messages and selects that command", () => {
    const { input, onSelect } = setup();
    fireEvent.change(input, { target: { value: "search" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSelect.mock.calls[0]?.[0]).toMatchObject({
      kind: "command",
      label: "Search messages",
      command: "search-messages",
    });
  });

  it("closes with Escape", () => {
    const { input, onClose } = setup();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
