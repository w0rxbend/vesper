/*
 * Account settings saved on the server, favorites, and presence, between the shared accounts.
 * Each test puts back what it changed, because later specs reuse the same accounts.
 * Run with the stack from the header of call.spec.ts.
 */
import { expect, test, type Page } from "@playwright/test";
import { ada, api, ben, openHome, signedIn, signedInContext } from "./support.ts";

type SavedSettings = { version: number; settings: { appearance: { theme: string; density: string } } };

async function chooseAppearance(page: Page, theme: string, density: string): Promise<void> {
  await page.getByRole("group", { name: "Theme" }).getByText(theme, { exact: true }).click();
  await page.getByRole("group", { name: "Density" }).getByText(density, { exact: true }).click();
}

async function savedAppearance(page: Page): Promise<string> {
  const saved = await api<SavedSettings>(page, "GET", "/api/account/settings");
  return `${saved.settings.appearance.theme}/${saved.settings.appearance.density}`;
}

test("appearance chosen in one browser is applied in another browser of the same account", async ({ browser }) => {
  const { context: first, page } = await signedIn(browser, ada);
  await page.goto("/settings/appearance");
  await chooseAppearance(page, "Daylight", "Compact");
  const root = page.locator("html");
  await expect(root).toHaveAttribute("data-theme", "daylight");
  await expect(root).toHaveAttribute("data-density", "compact");
  await expect.poll(() => savedAppearance(page)).toBe("daylight/compact");

  // A second browser profile has no local copy: the settings come from the server.
  const second = await signedInContext(browser, ada);
  const otherPage = await openHome(second);
  const otherRoot = otherPage.locator("html");
  await expect(otherRoot).toHaveAttribute("data-theme", "daylight");
  await expect(otherRoot).toHaveAttribute("data-density", "compact");

  // Changing back in the first browser reaches the open second one live, and restores the defaults.
  await chooseAppearance(page, "Night Glass", "Cozy");
  await expect(otherRoot).toHaveAttribute("data-theme", "night-glass");
  await expect(otherRoot).toHaveAttribute("data-density", "cozy");
  await expect.poll(() => savedAppearance(page)).toBe("night-glass/cozy");

  await first.close();
  await second.close();
});

test("a favorite shows live presence: online, offline after the last page closes, and offline while invisible", async ({ browser }) => {
  const { context: adaContext, page: adaPage } = await signedIn(browser, ada);
  await adaPage.goto("/people");
  const favorites = adaPage.getByRole("region", { name: "Favorites" });
  const star = adaPage.getByRole("button", { name: "Add Ben to favorites" }).first();
  await star.click();
  const card = favorites.getByRole("listitem").filter({ hasText: "Ben" });
  await expect(card).toBeVisible();

  // Ben opens Vesper: Ada sees him online, with the solid presence dot.
  let benContext = await signedInContext(browser, ben);
  let benPage = await openHome(benContext);
  await expect(card).toContainText("Online");
  await expect(card.locator("circle.fill-mint")).toHaveCount(1);

  // Ben closes every page: offline within about five seconds (the server waits 2 s for a reload).
  await benContext.close();
  await expect(card).toContainText("Offline", { timeout: 5_000 });

  // Ben comes back, then turns invisible: offline again while he still has Vesper open.
  benContext = await signedInContext(browser, ben);
  benPage = await openHome(benContext);
  await expect(card).toContainText("Online");
  await benPage.goto("/settings/profile");
  const status = benPage.getByRole("group", { name: "Status" });
  await status.getByText("Invisible", { exact: true }).click();
  await expect(card).toContainText("Offline", { timeout: 5_000 });

  // Put things back: Ben online, Ben no longer a favorite.
  await status.getByText("Online", { exact: true }).click();
  await expect(card).toContainText("Online");
  await adaPage.getByRole("button", { name: "Remove Ben from favorites" }).first().click();
  await expect(card).toHaveCount(0);

  await benContext.close();
  await adaContext.close();
});
