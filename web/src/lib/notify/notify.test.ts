import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, type NotificationSettings } from "../settings/schema.ts";
import { composeTitle } from "./attention.ts";
import { mentions, shouldNotifyMessage, shouldNotifyRing, type NotifyContext } from "./notify.ts";

function context(change: Partial<NotifyContext> = {}, settings: Partial<NotificationSettings> = {}): NotifyContext {
  return {
    settings: { ...DEFAULT_SETTINGS.notifications, ...settings },
    permission: "granted",
    anyTabVisible: false,
    ...change,
  };
}

const plain = { authorIsSelf: false, direct: false, mentionsSelf: false };

describe("notification gating", () => {
  it("rings notify while every tab is hidden", () => {
    expect(shouldNotifyRing(context())).toBe(true);
  });

  it("nothing notifies while some tab is visible", () => {
    expect(shouldNotifyRing(context({ anyTabVisible: true }))).toBe(false);
    expect(shouldNotifyMessage(context({ anyTabVisible: true }, { messages: "all" }), plain)).toBe(false);
  });

  it("nothing notifies without permission or with desktop notifications off", () => {
    expect(shouldNotifyRing(context({ permission: "default" }))).toBe(false);
    expect(shouldNotifyRing(context({ permission: "unsupported" }))).toBe(false);
    expect(shouldNotifyRing(context({}, { desktop: false }))).toBe(false);
  });

  it("rings respect their own switch", () => {
    expect(shouldNotifyRing(context({}, { rings: false }))).toBe(false);
  });

  it("mentions-direct notifies for direct rooms and mentions only", () => {
    const settings = { messages: "mentions-direct" as const };
    expect(shouldNotifyMessage(context({}, settings), plain)).toBe(false);
    expect(shouldNotifyMessage(context({}, settings), { ...plain, direct: true })).toBe(true);
    expect(shouldNotifyMessage(context({}, settings), { ...plain, mentionsSelf: true })).toBe(true);
  });

  it("all and none do what they say, and own messages never notify", () => {
    expect(shouldNotifyMessage(context({}, { messages: "all" }), plain)).toBe(true);
    expect(shouldNotifyMessage(context({}, { messages: "none" }), { ...plain, direct: true })).toBe(false);
    expect(shouldNotifyMessage(context({}, { messages: "all" }), { ...plain, authorIsSelf: true })).toBe(false);
  });
});

describe("mentions", () => {
  it("finds @handle as a whole word only", () => {
    expect(mentions("hey @mira_k, look", "mira_k")).toBe(true);
    expect(mentions("@mira_k", "mira_k")).toBe(true);
    expect(mentions("hey @mira_kat", "mira_k")).toBe(false);
    expect(mentions("mail mira@mira_k.example", "mira_k")).toBe(false);
  });
});

describe("title", () => {
  it("prefixes the unread count, capped at 99+", () => {
    expect(composeTitle("Studio", 0)).toBe("Studio · Vesper");
    expect(composeTitle("Studio", 3)).toBe("(3) Studio · Vesper");
    expect(composeTitle("", 250)).toBe("(99+) Vesper");
  });
});
