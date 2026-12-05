// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { AccountDataContext, type AccountData } from "../../app/accountData.tsx";
import { AccountContext } from "../../app/session.tsx";
import { queryKeys } from "../../lib/api/client.ts";
import type { Account, RoomSummary } from "../../lib/api/schemas.ts";
import { DEFAULT_SETTINGS } from "../../lib/settings/schema.ts";
import { SettingsStore } from "../../lib/settings/settingsStore.ts";
import { RoomList } from "./RoomList.tsx";

const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const self: Account = { id: uuid(900), email: "me@example.com", handle: "me_here", displayName: "Me", avatarUrl: null, status: "online", statusText: null, accent: null };

function room(n: number, name: string, change: Partial<RoomSummary> = {}): RoomSummary {
  return {
    id: uuid(n),
    name,
    kind: "group",
    creatorId: self.id,
    memberCount: 3,
    callMode: "idle",
    lastMessage: { authorId: uuid(901), body: `latest in ${name}`, kind: "text", createdAt: n * 1000 },
    peer: null,
    unreadCount: 0,
    lastReadMessageId: null,
    ...change,
  };
}

const rooms = [
  room(1, "Design sprint", { unreadCount: 4 }),
  room(2, "Standup"),
  room(3, "direct", { kind: "direct", peer: { id: uuid(901), handle: "bob_k", displayName: "Bob Kim", avatarUrl: null } }),
  room(4, "Archive"),
];

beforeAll(() => {
  // jsdom has no matchMedia; the list asks it for reduced motion and screen width.
  window.matchMedia = (query: string) =>
    ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList;
});

async function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY, retry: false } } });
  client.setQueryData(queryKeys.rooms, rooms);
  client.setQueryData(queryKeys.contacts, []);
  client.setQueryData(queryKeys.bookmarks, []);
  const store = new SettingsStore({
    remote: { load: async () => ({ version: 1, settings: DEFAULT_SETTINGS }), save: async (version) => ({ kind: "saved", version: version + 1 }) },
    cache: { read: async () => null, write: async () => {} },
    // Saving is not under test here; the store keeps changes locally.
    schedule: () => () => {},
  });
  await store.init();
  render(
    <QueryClientProvider client={client}>
      <AccountContext value={self}>
        <AccountDataContext value={{ settings: store } as unknown as AccountData}>
          <MemoryRouter>
            <RoomList variant="sidebar" />
          </MemoryRouter>
        </AccountDataContext>
      </AccountContext>
    </QueryClientProvider>,
  );
  return store;
}

/** Room titles in the order shown, per section. */
function titles(section: HTMLElement): string[] {
  return within(section)
    .getAllByRole("link")
    .map((link) => link.querySelector(".truncate")?.textContent ?? "");
}

afterEach(cleanup);

describe("room list", () => {
  it("lists rooms by latest activity, with unread counts", async () => {
    await setup();
    expect(titles(screen.getByRole("region", { name: "All rooms" }))).toEqual(["Archive", "Bob Kim", "Standup", "Design sprint"]);
    expect(screen.getByText("4").parentElement?.textContent).toContain("4 unread messages");
  });

  it("filters by search, including the peer's handle", async () => {
    await setup();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search rooms" }), { target: { value: "@bob" } });
    expect(titles(screen.getByRole("region", { name: "Results" }))).toEqual(["Bob Kim"]);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search rooms" }), { target: { value: "zzz" } });
    expect(screen.getByRole("status").textContent).toContain("No room matches");
  });

  it("filters unread and direct rooms", async () => {
    await setup();
    fireEvent.click(screen.getByRole("button", { name: /^Unread/ }));
    expect(screen.getByRole("button", { name: /^Unread/ }).getAttribute("aria-pressed")).toBe("true");
    expect(titles(screen.getByRole("region", { name: "All rooms" }))).toEqual(["Design sprint"]);
    fireEvent.click(screen.getByRole("button", { name: "Direct" }));
    expect(titles(screen.getByRole("region", { name: "All rooms" }))).toEqual(["Bob Kim"]);
  });

  it("sorts by name and saves the choice", async () => {
    const store = await setup();
    fireEvent.click(screen.getByRole("button", { name: /Sort by name/ }));
    expect(store.value.rooms.sort).toBe("name");
    expect(titles(screen.getByRole("region", { name: "All rooms" }))).toEqual(["Archive", "Bob Kim", "Design sprint", "Standup"]);
  });

  it("pins rooms into their own section and reorders them from the keyboard", async () => {
    const store = await setup();
    fireEvent.click(screen.getByRole("button", { name: "Pin Standup" }));
    fireEvent.click(screen.getByRole("button", { name: "Pin Design sprint" }));
    expect(store.value.rooms.pinned).toEqual([uuid(2), uuid(1)]);
    expect(titles(screen.getByRole("region", { name: "Pinned" }))).toEqual(["Standup", "Design sprint"]);
    expect(titles(screen.getByRole("region", { name: "Other rooms" }))).toEqual(["Archive", "Bob Kim"]);

    const handle = screen.getByRole("button", { name: "Reorder Design sprint" });
    fireEvent.keyDown(handle, { key: " " });
    expect(handle.getAttribute("aria-pressed")).toBe("true");
    fireEvent.keyDown(handle, { key: "ArrowUp" });
    fireEvent.keyDown(handle, { key: " " });
    expect(store.value.rooms.pinned).toEqual([uuid(1), uuid(2)]);
    expect(titles(screen.getByRole("region", { name: "Pinned" }))).toEqual(["Design sprint", "Standup"]);
    expect(screen.getByText(/Design sprint dropped at position 1 of 2/)).toBeTruthy();
  });

  it("keeps a pinned room lifted and its handle focused while it moves down", async () => {
    const store = await setup();
    for (const name of ["Archive", "Standup", "Design sprint"]) fireEvent.click(screen.getByRole("button", { name: `Pin ${name}` }));
    // Chromium blurs a focused element whose node is moved and jsdom does not, so the test does it.
    // React ignores that blur (its events are off while it commits) and puts focus back.
    const insertBefore = Node.prototype.insertBefore;
    Node.prototype.insertBefore = function <T extends Node>(this: Node, node: T, child: Node | null): T {
      const active = document.activeElement;
      console.log("MOVE", (node as unknown as HTMLElement).textContent, active?.getAttribute("aria-label"));
      if (active instanceof HTMLElement && node.contains(active)) active.blur();
      return insertBefore.call(this, node, child) as T;
    };
    try {
      const handle = screen.getByRole("button", { name: "Reorder Archive" });
      handle.focus();
      fireEvent.keyDown(handle, { key: " " });
      fireEvent.keyDown(handle, { key: "ArrowDown" });
      fireEvent.keyDown(screen.getByRole("button", { name: "Reorder Archive" }), { key: "ArrowDown" });
      expect(store.value.rooms.pinned).toEqual([uuid(2), uuid(1), uuid(4)]);
      expect(document.activeElement?.getAttribute("aria-label")).toBe("Reorder Archive");
      expect(document.activeElement?.getAttribute("aria-pressed")).toBe("true");
    } finally {
      Node.prototype.insertBefore = insertBefore;
    }
  });

  it("puts a pinned room back when the keyboard move is cancelled", async () => {
    const store = await setup();
    fireEvent.click(screen.getByRole("button", { name: "Pin Standup" }));
    fireEvent.click(screen.getByRole("button", { name: "Pin Archive" }));
    const handle = screen.getByRole("button", { name: "Reorder Archive" });
    fireEvent.keyDown(handle, { key: "Enter" });
    fireEvent.keyDown(handle, { key: "ArrowUp" });
    expect(store.value.rooms.pinned).toEqual([uuid(4), uuid(2)]);
    fireEvent.keyDown(handle, { key: "Escape" });
    expect(store.value.rooms.pinned).toEqual([uuid(2), uuid(4)]);
  });
});
