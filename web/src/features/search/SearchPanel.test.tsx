// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MessageSearchHit } from "../../lib/api/schemas.ts";
import type { MessageSearch } from "../../lib/search/parseQuery.ts";
import { SearchDialog, SearchPanel, type SearchPanelProps } from "./SearchPanel.tsx";

const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const NIGHT = uuid(50);
const STUDIO = uuid(51);
const ROOM = uuid(7);
const PERSON = uuid(8);

function hit(
  n: number,
  roomId: string,
  roomName: string,
  snippet: string,
  files: MessageSearchHit["files"] = [],
): MessageSearchHit {
  return {
    id: uuid(n),
    room: { id: roomId, name: roomName },
    author: { id: uuid(200), handle: "ada", displayName: "Ada" },
    createdAt: 1_700_000_000_000,
    kind: "text",
    snippet,
    files,
  };
}

const grouped = [hit(1, NIGHT, "Night", "alpha"), hit(2, NIGHT, "Night", "beta"), hit(3, STUDIO, "Studio", "gamma")];

function renderPanel(extra: Partial<SearchPanelProps> = {}) {
  const onSearch = vi.fn<(request: MessageSearch | null) => void>();
  const onRemember = vi.fn<(query: string) => void>();
  const onOpen = vi.fn<(row: MessageSearchHit) => void>();
  const onClose = vi.fn();
  const props: SearchPanelProps = {
    hits: [],
    rooms: [{ id: ROOM, label: "Design sprint" }],
    people: [{ id: PERSON, label: "Ada Lovelace" }],
    recent: [],
    searching: false,
    serverNotice: null,
    truncated: false,
    layout: "dialog",
    onSearch,
    onRemember,
    onOpen,
    onClose,
    ...extra,
  };
  render(<SearchPanel {...props} />);
  const input = screen.getByRole("combobox", { name: "Search messages" });
  return { onSearch, onRemember, onOpen, onClose, input };
}

function typeQuery(input: HTMLElement, query: string): void {
  fireEvent.change(input, { target: { value: query } });
}

function lastRequest(onSearch: { mock: { calls: readonly (readonly (MessageSearch | null)[])[] } }): MessageSearch {
  const request = onSearch.mock.calls.at(-1)?.[0];
  if (request === null || request === undefined) throw new Error("expected a search request");
  return request;
}

function activeLabel(input: HTMLElement): string | null {
  const id = input.getAttribute("aria-activedescendant");
  return id === null ? null : (document.getElementById(id)?.textContent ?? null);
}

Element.prototype.scrollIntoView = () => {};
installDialogPolyfill();

function installDialogPolyfill(): void {
  const sample = document.createElement("dialog");
  const prototype = Object.getPrototypeOf(sample) as HTMLElement & {
    showModal?: () => void;
    close?: () => void;
    open?: boolean;
  };
  if (typeof prototype.showModal === "function") return;
  Object.defineProperty(prototype, "open", {
    configurable: true,
    get(this: HTMLElement) {
      return this.hasAttribute("open");
    },
  });
  prototype.showModal = function showModal(this: HTMLElement) {
    this.setAttribute("open", "");
  };
  prototype.close = function close(this: HTMLElement) {
    this.removeAttribute("open");
  };
}

afterEach(cleanup);

describe("search filters", () => {
  it("limits results to messages with a file when that chip is on", () => {
    const { input, onSearch } = renderPanel();
    typeQuery(input, "ledger");
    fireEvent.click(screen.getByRole("button", { name: "Has file" }));
    expect(screen.getByRole("button", { name: "Has file" }).getAttribute("aria-pressed")).toBe("true");
    expect(lastRequest(onSearch)).toMatchObject({ q: "ledger", hasFile: true });
  });

  it("limits results to the room picked on the Room chip", () => {
    const { input, onSearch } = renderPanel();
    fireEvent.change(screen.getByRole("combobox", { name: "Room" }), { target: { value: ROOM } });
    typeQuery(input, "ledger");
    expect(lastRequest(onSearch).roomId).toBe(ROOM);
  });

  it("limits results to the person picked on the Person chip", () => {
    const { input, onSearch } = renderPanel();
    fireEvent.change(screen.getByRole("combobox", { name: "Person" }), { target: { value: PERSON } });
    typeQuery(input, "ledger");
    expect(lastRequest(onSearch).authorId).toBe(PERSON);
  });

  it("limits results to the chosen date range", () => {
    const { input, onSearch } = renderPanel();
    fireEvent.change(screen.getByLabelText("After"), { target: { value: "2024-05-01" } });
    fireEvent.change(screen.getByLabelText("Before"), { target: { value: "2024-06-01" } });
    typeQuery(input, "ledger");
    expect(lastRequest(onSearch).after).toBe(Date.UTC(2024, 4, 1));
    expect(lastRequest(onSearch).before).toBe(Date.UTC(2024, 5, 1));
  });

  it("requests newest first when Date is chosen", () => {
    const { input, onSearch } = renderPanel();
    typeQuery(input, "ledger");
    fireEvent.click(screen.getByRole("button", { name: "Date" }));
    expect(screen.getByRole("button", { name: "Date" }).getAttribute("aria-pressed")).toBe("true");
    expect(lastRequest(onSearch).sort).toBe("recent");
  });

  it("requests relevance order", () => {
    const { input, onSearch } = renderPanel();
    typeQuery(input, "ledger");
    fireEvent.click(screen.getByRole("button", { name: "Date" }));
    fireEvent.click(screen.getByRole("button", { name: "Relevance" }));
    expect(lastRequest(onSearch).sort).toBe("relevance");
  });
});

describe("search results", () => {
  it("groups hits under their rooms", () => {
    renderPanel({ hits: grouped });
    const night = screen.getByRole("group", { name: "Night" });
    const studio = screen.getByRole("group", { name: "Studio" });
    expect(night.textContent).toContain("alpha");
    expect(night.textContent).toContain("beta");
    expect(night.textContent).not.toContain("gamma");
    expect(studio.textContent).toContain("gamma");
    expect(night.compareDocumentPosition(studio) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("moves across results with the arrow keys and opens the active one", () => {
    const { input, onOpen } = renderPanel({ hits: grouped });
    expect(activeLabel(input)).toContain("alpha");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(activeLabel(input)).toContain("beta");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(activeLabel(input)).toContain("gamma");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(activeLabel(input)).toContain("alpha");
    fireEvent.keyDown(input, { key: "ArrowUp" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen.mock.calls[0]?.[0]?.id).toBe(uuid(3));
  });

  it("renders a file hit as a card and does not parse snippet HTML", () => {
    const row = hit(4, NIGHT, "Night", '<img src=x onerror="alert(1)"> \u0002ledger\u0003', [
      { id: uuid(80), originalName: "notes.pdf", snippet: '<b>\u0002notes\u0003</b>' },
    ]);
    const { container } = render(<SearchPanel {...panelProps([row])} />);
    const card = screen.getByRole("list", { name: "Files" });
    expect(card.textContent).toContain("notes.pdf");
    expect(card.querySelector("mark")?.textContent).toBe("notes");
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror="alert(1)">');
  });

  it("opens the clicked message and remembers the words", () => {
    const { input, onOpen, onRemember } = renderPanel({ hits: grouped });
    typeQuery(input, "ledger");
    fireEvent.click(screen.getByRole("option", { name: /alpha/ }));
    expect(onOpen.mock.calls[0]?.[0]?.id).toBe(uuid(1));
    expect(onRemember).toHaveBeenCalledWith("ledger");
  });

  it("fills the box from a recent search", () => {
    const { input, onSearch } = renderPanel({ recent: ["ledger"] });
    fireEvent.click(screen.getByRole("button", { name: "ledger" }));
    expect((input as HTMLInputElement).value).toBe("ledger");
    expect(lastRequest(onSearch).q).toBe("ledger");
    expect(screen.queryByRole("list", { name: "Recent searches" })).toBeNull();
  });
});

describe("search dialog", () => {
  it("covers the screen when the layout is a sheet", () => {
    render(
      <SearchDialog open layout="sheet" onClose={() => undefined}>
        <p>Results</p>
      </SearchDialog>,
    );
    const dialog = screen.getByRole("dialog", { name: "Search messages" });
    expect(dialog.getAttribute("data-layout")).toBe("sheet");
    expect(dialog.className).toContain("h-dvh");
    expect(dialog.className).toContain("w-full");
    expect(dialog.className).toContain("max-w-none");
    expect(dialog.className).not.toContain("mt-[12dvh]");
  });
});

function panelProps(hits: readonly MessageSearchHit[]): SearchPanelProps {
  return {
    hits,
    rooms: [],
    people: [],
    recent: [],
    searching: false,
    serverNotice: null,
    truncated: false,
    layout: "dialog",
    onSearch: () => undefined,
    onRemember: () => undefined,
    onOpen: () => undefined,
    onClose: () => undefined,
  };
}
