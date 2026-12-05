import type { NotificationSettings } from "../settings/schema.ts";

/*
  Desktop notifications for rings and messages. They show only while no tab of the app is
  visible, only with permission, and only as the settings allow. Permission is asked from a
  button (requestNotificationPermission), never on load.
*/

export type Permission = NotificationPermission | "unsupported";

export type NotifyContext = {
  readonly settings: NotificationSettings;
  readonly permission: Permission;
  /** Some tab of this account in this browser is visible; the person sees the app already. */
  readonly anyTabVisible: boolean;
};

export type MessageFacts = {
  readonly authorIsSelf: boolean;
  readonly direct: boolean;
  readonly mentionsSelf: boolean;
};

function allowed(context: NotifyContext): boolean {
  return context.settings.desktop && context.permission === "granted" && !context.anyTabVisible;
}

export function shouldNotifyRing(context: NotifyContext): boolean {
  return allowed(context) && context.settings.rings;
}

export function shouldNotifyMessage(context: NotifyContext, message: MessageFacts): boolean {
  if (!allowed(context) || message.authorIsSelf) return false;
  switch (context.settings.messages) {
    case "all":
      return true;
    case "mentions-direct":
      return message.direct || message.mentionsSelf;
    case "none":
      return false;
  }
}

/** Whether `body` mentions @handle as a whole word (not @handle_two, not mail@handle). */
export function mentions(body: string, handle: string): boolean {
  const escaped = handle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^\\w@])@${escaped}(?![\\w])`, "i").test(body);
}

export function notificationPermission(): Permission {
  return typeof Notification === "undefined" ? "unsupported" : Notification.permission;
}

/** Asks for permission. Call it only from a click or key handler; browsers ignore or penalize other calls. */
export async function requestNotificationPermission(): Promise<Permission> {
  if (typeof Notification === "undefined") return "unsupported";
  return Notification.requestPermission();
}

export type NotificationRequest = {
  readonly title: string;
  readonly body: string;
  /** Notifications with one tag replace each other, so a ring or a busy room shows once. */
  readonly tag: string;
  readonly onClick?: () => void;
};

const BODY_LIMIT = 140;

/** Shows a notification as plain text; the platform never renders it as HTML. */
export function showNotification(request: NotificationRequest): void {
  if (notificationPermission() !== "granted") return;
  const body = request.body.length > BODY_LIMIT ? `${request.body.slice(0, BODY_LIMIT - 1)}…` : request.body;
  const notification = new Notification(request.title, { body, tag: request.tag, icon: "/icons/icon-192.png" });
  notification.onclick = () => {
    window.focus();
    notification.close();
    request.onClick?.();
  };
}
