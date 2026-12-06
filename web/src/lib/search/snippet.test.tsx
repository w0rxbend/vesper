// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { snippetParts, SnippetText } from "./snippet.tsx";

const START = "\u0002";
const END = "\u0003";

afterEach(cleanup);

describe("snippet markers", () => {
  it("renders a marked word as a mark element", () => {
    const container = render(<SnippetText snippet={`alpha ${START}ledger${END} omega`} />).container;
    expect(container.querySelector("mark")?.textContent).toBe("ledger");
    expect(container.textContent).toBe("alpha ledger omega");
  });

  it("renders HTML in a snippet as text", () => {
    const container = render(
      <SnippetText snippet={`<img src=x onerror="alert(1)"> ${START}<script>alert(2)</script>${END}`} />,
    ).container;
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("mark")?.textContent).toBe("<script>alert(2)</script>");
    expect(container.textContent).toContain('<img src=x onerror="alert(1)">');
  });

  it("drops a marker that has no partner", () => {
    expect(snippetParts(`${START}only`)).toEqual([{ kind: "mark", text: "only" }]);
    expect(snippetParts(`pre${END}post`).map((part) => part.text).join("")).toBe("prepost");
    expect(snippetParts(`pre${END}post`).some((part) => part.kind === "mark")).toBe(false);
  });
});
