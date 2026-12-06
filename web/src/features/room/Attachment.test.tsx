// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { INLINE_IMAGE_MAX_BYTES, fileHref } from "../../lib/files.ts";
import { Attachment, type AttachmentControls, type AttachmentModel, type ReadyFile } from "./Attachment.tsx";

const FILE_ID = "20000000-0000-4000-8000-000000000001";

afterEach(cleanup);

function ready(mediaType: string, name: string, byteSize: number | null): AttachmentModel {
  const file: ReadyFile = { id: FILE_ID, name, mediaType, byteSize };
  return { phase: "ready", file };
}

function controls(extra: Partial<AttachmentControls> = {}): AttachmentControls {
  return {
    onPause: vi.fn(),
    onResume: vi.fn(),
    onRetry: vi.fn(),
    onCancel: vi.fn(),
    ...extra,
  };
}

describe("ready media", () => {
  it("plays an mp4 inline and exposes seek controls", () => {
    const { container } = render(<Attachment model={ready("video/mp4", "clip.mp4", 40)} controls={null} />);
    const video = container.querySelector("video");
    expect(video?.getAttribute("src")).toBe(fileHref(FILE_ID));
    expect(video?.hasAttribute("controls")).toBe(true);
    expect(video?.getAttribute("preload")).toBe("metadata");
    expect(container.querySelector("audio")).toBeNull();
  });

  it("plays a webm inline and exposes seek controls", () => {
    const { container } = render(<Attachment model={ready("video/webm", "clip.webm", 40)} controls={null} />);
    const video = container.querySelector("video");
    expect(video?.getAttribute("src")).toBe(fileHref(FILE_ID));
    expect(video?.hasAttribute("controls")).toBe(true);
  });

  it("plays an mp3 inline and exposes seek controls", () => {
    const { container } = render(<Attachment model={ready("audio/mpeg", "voice.mp3", 40)} controls={null} />);
    const audio = container.querySelector("audio");
    expect(audio?.getAttribute("src")).toBe(fileHref(FILE_ID));
    expect(audio?.hasAttribute("controls")).toBe(true);
    expect(audio?.getAttribute("preload")).toBe("metadata");
  });

  it("plays an ogg inline and exposes seek controls", () => {
    const { container } = render(<Attachment model={ready("audio/ogg", "voice.ogg", 40)} controls={null} />);
    expect(container.querySelector("audio")?.getAttribute("src")).toBe(fileHref(FILE_ID));
  });

  it("plays an m4a inline and exposes seek controls", () => {
    const { container } = render(<Attachment model={ready("audio/mp4", "voice.m4a", 40)} controls={null} />);
    const audio = container.querySelector("audio");
    expect(audio?.getAttribute("src")).toBe(fileHref(FILE_ID));
    expect(audio?.hasAttribute("controls")).toBe(true);
  });

  it("loads an image at the size threshold immediately", () => {
    const { container } = render(
      <Attachment model={ready("image/png", "shot.png", INLINE_IMAGE_MAX_BYTES)} controls={null} />,
    );
    expect(container.querySelector("img")?.getAttribute("src")).toBe(fileHref(FILE_ID));
  });

  it("keeps an image over the threshold as a card until it is chosen", () => {
    const { container } = render(
      <Attachment model={ready("image/jpeg", "scan.jpg", INLINE_IMAGE_MAX_BYTES + 1)} controls={null} />,
    );
    expect(container.innerHTML.includes("/api/files/")).toBe(false);
    expect(container.querySelector("img")).toBeNull();
    fireEvent.click(screenButton(container, "Show image"));
    expect(container.querySelector("img")?.getAttribute("src")).toBe(fileHref(FILE_ID));
  });

  it("keeps an image with no known size as a card", () => {
    const { container } = render(<Attachment model={ready("image/png", "shot.png", null)} controls={null} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.innerHTML.includes("/api/files/")).toBe(false);
  });

  it("offers any other ready file as a download and does not treat the name as html", () => {
    const name = "<img src=x onerror=alert(1)>";
    const { container } = render(<Attachment model={ready("application/octet-stream", name, 12)} controls={null} />);
    const link = container.querySelector("a");
    expect(link?.getAttribute("href")).toBe(fileHref(FILE_ID));
    expect(link?.getAttribute("download")).toBe(name);
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain(name);
  });
});

describe("attachment transfer states", () => {
  it("shows upload progress and a keyboard pause control", () => {
    const actions = controls();
    const { getByRole } = render(
      <Attachment
        model={{
          phase: "uploading",
          name: "clip.mp4",
          sentBytes: 1024 * 1024,
          totalBytes: 4 * 1024 * 1024,
          error: null,
        }}
        controls={actions}
      />,
    );
    const progress = getByRole("progressbar", { name: "Upload progress for clip.mp4" });
    expect(progress.getAttribute("aria-valuenow")).toBe("25");
    expect(progress.textContent).toContain("Uploading");
    const pause = getByRole("button", { name: "Pause" });
    pause.focus();
    expect(document.activeElement).toBe(pause);
    fireEvent.click(pause);
    expect(actions.onPause).toHaveBeenCalledOnce();
  });

  it("shows a paused upload and resumes from the keyboard", () => {
    const actions = controls();
    const { getByRole, queryByRole } = render(
      <Attachment
        model={{ phase: "paused", name: "clip.mp4", sentBytes: 512, totalBytes: 1024, error: null }}
        controls={actions}
      />,
    );
    expect(getByRole("progressbar").textContent).toContain("Paused");
    expect(queryByRole("button", { name: "Pause" })).toBeNull();
    const resume = getByRole("button", { name: "Resume" });
    resume.focus();
    expect(document.activeElement).toBe(resume);
    fireEvent.click(resume);
    expect(actions.onResume).toHaveBeenCalledOnce();
  });

  it("shows a failed upload error and retries from the keyboard", () => {
    const actions = controls();
    const { getByRole } = render(
      <Attachment
        model={{ phase: "failed", name: "clip.mp4", sentBytes: 0, totalBytes: 1024, error: "The network dropped." }}
        controls={actions}
      />,
    );
    expect(getByRole("alert").textContent).toContain("The network dropped.");
    const retry = getByRole("button", { name: "Retry" });
    retry.focus();
    expect(document.activeElement).toBe(retry);
    fireEvent.click(retry);
    expect(actions.onRetry).toHaveBeenCalledOnce();
    fireEvent.click(getByRole("button", { name: "Discard" }));
    expect(actions.onCancel).toHaveBeenCalledOnce();
  });
});

function screenButton(container: HTMLElement, name: string): HTMLElement {
  const button = Array.from(container.querySelectorAll("button")).find((candidate) =>
    candidate.textContent?.includes(name),
  );
  if (button === undefined) throw new Error(`missing button ${name}`);
  return button;
}
