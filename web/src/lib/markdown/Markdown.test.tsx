// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Markdown } from "./Markdown.tsx";
import { parseInline, parseMarkdown, safeHref } from "./parse.ts";

function html(source: string): HTMLElement {
  return render(<Markdown source={source} />).container;
}

describe("Markdown rendering", () => {
  it("renders HTML in a message as literal text", () => {
    const container = html('<img src=x onerror="alert(1)"><script>alert(2)</script>');
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
    expect(container.textContent).toContain("<script>alert(2)</script>");
  });

  it("formats bold, italic, strike, and code", () => {
    const container = html("**bold** _italic_ ~~gone~~ `x < y`");
    expect(container.querySelector("strong")?.textContent).toBe("bold");
    expect(container.querySelector("em")?.textContent).toBe("italic");
    expect(container.querySelector("s")?.textContent).toBe("gone");
    expect(container.querySelector("code")?.textContent).toBe("x < y");
  });

  it("does not format inside inline code", () => {
    const container = html("`**not bold**`");
    expect(container.querySelector("strong")).toBeNull();
    expect(container.querySelector("code")?.textContent).toBe("**not bold**");
  });

  it("links http, https, and mailto with a safe rel and a new tab", () => {
    const container = html("[site](https://example.com/a) and mailto:me@example.com");
    const links = container.querySelectorAll("a");
    expect(links).toHaveLength(2);
    expect(links[0]?.getAttribute("href")).toBe("https://example.com/a");
    expect(links[0]?.getAttribute("rel")).toContain("noopener");
    expect(links[0]?.getAttribute("rel")).toContain("noreferrer");
    expect(links[0]?.getAttribute("target")).toBe("_blank");
    expect(links[1]?.getAttribute("href")).toBe("mailto:me@example.com");
  });

  it("refuses javascript, data, and relative links", () => {
    const container = html("[a](javascript:alert(1)) [b](data:text/html,hi) [c](/api/files/x) [d]( JAVASCRIPT:alert(1))");
    expect(container.querySelector("a")).toBeNull();
    expect(container.textContent).toContain("[a](javascript:alert(1))");
  });

  it("autolinks bare URLs without trailing punctuation", () => {
    const container = html("see https://example.com/path.");
    expect(container.querySelector("a")?.getAttribute("href")).toBe("https://example.com/path");
    expect(container.textContent).toBe("see https://example.com/path.");
  });

  it("renders bullet and numbered lists", () => {
    const container = html("- one\n- two\n\n1. first\n2. second");
    expect(container.querySelectorAll("ul > li")).toHaveLength(2);
    expect(container.querySelectorAll("ol > li")).toHaveLength(2);
  });

  it("keeps line breaks inside a paragraph", () => {
    const container = html("line one\nline two");
    expect(container.querySelectorAll("p")).toHaveLength(1);
    expect(container.querySelectorAll("br")).toHaveLength(1);
  });
});

describe("markdown parser", () => {
  it("leaves snake_case words alone", () => {
    expect(parseInline("call snake_case_name now", 0)).toEqual([{ kind: "text", text: "call snake_case_name now" }]);
  });

  it("honours backslash escapes", () => {
    expect(parseInline("\\*not\\*", 0)).toEqual([{ kind: "text", text: "*not*" }]);
  });

  it("reads a fenced code block verbatim", () => {
    expect(parseMarkdown("```\n<b>**x**</b>\n```")).toEqual([{ kind: "codeBlock", text: "<b>**x**</b>" }]);
  });

  it("stays fast on a long run of unmatched delimiters", () => {
    const hostile = "*_~`[".repeat(20_000);
    const started = performance.now();
    parseMarkdown(hostile);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it("caps nesting depth", () => {
    const nested = "**".repeat(40) + "x" + "**".repeat(40);
    expect(() => parseMarkdown(nested)).not.toThrow();
  });
});

describe("safeHref", () => {
  it.each([
    ["https://example.com", "https://example.com/"],
    ["http://example.com/a?b=1", "http://example.com/a?b=1"],
    ["mailto:a@b.c", "mailto:a@b.c"],
  ])("accepts %s", (raw, expected) => {
    expect(safeHref(raw)).toBe(expected);
  });

  it.each(["javascript:alert(1)", "vbscript:x", "data:text/html,x", "file:///etc/passwd", "/relative", ""])(
    "refuses %s",
    (raw) => {
      expect(safeHref(raw)).toBeNull();
    },
  );
});
