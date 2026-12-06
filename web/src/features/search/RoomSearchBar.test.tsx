// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RoomSearchBar } from "./RoomSearchBar.tsx";

function renderBar(onStep: (direction: "next" | "previous") => void, onClose: () => void) {
  return render(
    <RoomSearchBar
      query="ledger"
      onQuery={() => undefined}
      announcement="2 matches"
      snippet={'<img src=x onerror="alert(1)"> \u0002ledger\u0003'}
      notice={null}
      focusToken={1}
      onStep={onStep}
      onClose={onClose}
    />,
  );
}

afterEach(cleanup);

describe("RoomSearchBar", () => {
  it("announces the match count", () => {
    const { getByRole, getByText } = renderBar(() => undefined, () => undefined);
    expect(getByRole("search")).toBeTruthy();
    expect(getByText("2 matches", { selector: "[aria-live]" })).toBeTruthy();
  });

  it("renders snippet markers as mark elements and does not parse HTML", () => {
    const { container } = renderBar(() => undefined, () => undefined);
    expect(container.querySelector("mark")?.textContent).toBe("ledger");
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror="alert(1)">');
  });

  it("steps to the next match on Enter and the previous on Shift+Enter", () => {
    const onStep = vi.fn();
    const { getByLabelText } = renderBar(onStep, () => undefined);
    const input = getByLabelText("Search this room");
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(onStep).toHaveBeenNthCalledWith(1, "next");
    expect(onStep).toHaveBeenNthCalledWith(2, "previous");
  });

  it("closes on Escape", () => {
    const onClose = vi.fn();
    const { getByLabelText } = renderBar(() => undefined, onClose);
    fireEvent.keyDown(getByLabelText("Search this room"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
  });
});
