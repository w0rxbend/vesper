/*
 * A room with 5,000 messages: the log stays virtualized (a bounded number of rows in the DOM) and
 * scrolling all the way to the start causes no long task over 200 ms.
 *
 * The messages are written straight into the server's SQLite file, because the API allows one post
 * per second per account after a burst of 60 (5,000 posts would take over an hour). The server
 * tolerates rows inserted by hand: its message sequence always moves past the highest rowid
 * (Messages.scala, AdvanceSequence). Set VESPER_E2E_DB to the VESPER_DB path the server runs with.
 * Run with the stack from the header of call.spec.ts.
 */
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "@playwright/test";
import { accountId, ada, ben, groupRoomWith, signedIn, unique } from "./support.ts";

const MESSAGE_COUNT = 5_000;
/** Rows rendered at once. The viewport holds about 20; overscan adds 16 more. */
const MAX_ROWS = 100;
const LONG_TASK_MS = 200;

type LongTaskWindow = Window & { __longTasks?: number[] };

function seedMessages(databasePath: string, roomId: string, authorIds: readonly string[]): void {
  const database = new DatabaseSync(databasePath);
  try {
    database.exec("PRAGMA busy_timeout = 10000");
    database.exec("BEGIN IMMEDIATE");
    const insert = database.prepare(
      "INSERT INTO messages(id, room_id, author_id, body, client_message_id, kind, created_at) VALUES (?, ?, ?, ?, ?, 'text', ?)",
    );
    const start = Date.now() - MESSAGE_COUNT * 1_000;
    for (let index = 1; index <= MESSAGE_COUNT; index += 1) {
      const author = authorIds[index % authorIds.length] ?? "";
      insert.run(crypto.randomUUID(), roomId, author, `Seeded message ${index}`, crypto.randomUUID(), start + index * 1_000);
    }
    database.exec("COMMIT");
  } finally {
    database.close();
  }
}

test("a 5,000-message log stays virtualized and scrolls to its start without long tasks", async ({ browser }) => {
  const databasePath = process.env.VESPER_E2E_DB;
  expect(databasePath, "set VESPER_E2E_DB to the server's VESPER_DB path").toBeTruthy();
  const { context: adaContext, page } = await signedIn(browser, ada);
  const { context: benContext, page: benPage } = await signedIn(browser, ben);
  const roomId = await groupRoomWith(page, benPage, unique("Long history"));
  seedMessages(databasePath ?? "", roomId, [await accountId(page), await accountId(benPage)]);
  await benContext.close();

  // Long tasks are recorded from the first script on.
  await page.addInitScript(() => {
    const tasks: number[] = [];
    (window as LongTaskWindow).__longTasks = tasks;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) tasks.push(entry.duration);
    }).observe({ type: "longtask", buffered: true });
  });
  await page.goto(`/rooms/${roomId}`);
  const log = page.getByRole("log", { name: "Messages" });
  await expect(log.getByText(`Seeded message ${MESSAGE_COUNT}`, { exact: true })).toBeVisible();
  const rows = log.locator(":scope > li");
  expect(await rows.count()).toBeLessThanOrEqual(MAX_ROWS);

  // Only the scrolling is measured; the first load of a dev build compiles modules.
  await page.evaluate(() => {
    (window as LongTaskWindow).__longTasks?.splice(0);
  });
  const scroller = page.getByLabel("Messages, scroll with the arrow keys");
  const start = page.getByText("This is the start of the log.");
  let mostRows = 0;
  for (let step = 0; step < 400 && !(await start.isVisible()); step += 1) {
    await scroller.evaluate((element) => {
      element.scrollTop = 0;
    });
    await page.waitForTimeout(150);
    mostRows = Math.max(mostRows, await rows.count());
  }
  await expect(start).toBeVisible();
  await expect(log.getByText("Seeded message 1", { exact: true })).toBeVisible();
  expect(mostRows, "rows in the DOM while scrolling").toBeLessThanOrEqual(MAX_ROWS);

  const longTasks = await page.evaluate(() => (window as LongTaskWindow).__longTasks ?? []);
  const tooLong = longTasks.filter((duration) => duration > LONG_TASK_MS);
  console.log(`large log: at most ${mostRows} rows in the DOM, ${longTasks.length} long tasks, longest ${Math.round(Math.max(0, ...longTasks))} ms`);
  expect(tooLong, `long tasks while scrolling: ${JSON.stringify(longTasks.map(Math.round))}`).toEqual([]);

  // The observer itself works: an 80 ms busy loop in a page task shows up as a long task. (Code run
  // by page.evaluate itself is not a page task and is never reported.)
  await page.evaluate(() => {
    setTimeout(() => {
      const until = performance.now() + 80;
      while (performance.now() < until);
    }, 0);
  });
  await expect.poll(() => page.evaluate(() => (window as LongTaskWindow).__longTasks?.length ?? 0)).toBeGreaterThan(longTasks.length);

  await adaContext.close();
});
