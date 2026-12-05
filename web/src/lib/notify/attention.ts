/*
  The unread count outside the page: the document title "(3) Room · Vesper" and the app badge
  (navigator.setAppBadge, shown on the installed app icon where the platform supports it).
*/

const APP = "Vesper";
let baseTitle = "";
let unread = 0;

/** The total shown in titles and badges: 99+ beyond 99. */
export function unreadLabel(count: number): string {
  return count > 99 ? "99+" : String(count);
}

export function composeTitle(title: string, count: number): string {
  const page = title.length > 0 ? `${title} · ${APP}` : APP;
  return count > 0 ? `(${unreadLabel(count)}) ${page}` : page;
}

export function setPageTitle(title: string): void {
  baseTitle = title;
  document.title = composeTitle(baseTitle, unread);
}

/** Updates the title and the app badge. `badge` false (the setting) clears the badge but keeps the title count. */
export function setUnreadTotal(count: number, badge: boolean): void {
  unread = Math.max(0, count);
  document.title = composeTitle(baseTitle, unread);
  if (!("setAppBadge" in navigator)) return;
  const update = badge && unread > 0 ? navigator.setAppBadge(unread) : navigator.clearAppBadge();
  // The badge is decoration: a refusal (no installed app, platform policy) changes nothing for the person.
  update.catch(() => {});
}
