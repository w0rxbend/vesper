/*
 * Makes sure the two shared accounts of web/e2e/support.ts exist and are contacts, and signs each
 * in once. Safe to run again against the same database: an account that exists is signed in, not
 * registered again, so the 5-per-hour registration budget is spent once per database.
 *
 * The server also allows only 10 password checks per address per 15 minutes, successful ones
 * included, so the specs never sign in themselves: they reuse the session cookies saved here,
 * which reach the test workers through process.env. A session from an earlier run is reused while
 * the server still accepts it, so reruns against one database spend no password checks.
 */
import { existsSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { request, type APIRequestContext, type FullConfig } from "@playwright/test";
import { ada, ben, PASSWORD, sessionVariable, type Person } from "./support.ts";

type Session = { readonly client: APIRequestContext; readonly id: string };

// Sessions saved by an earlier run; reused while the server still accepts them. Gitignored.
const SAVED_SESSIONS = fileURLToPath(new URL("./.auth/", import.meta.url));

function savedSessionPath(person: Person): string {
  return `${SAVED_SESSIONS}${person.handle}.json`;
}

async function session(baseURL: string, person: Person): Promise<Session> {
  const reused = await reusedSession(baseURL, person);
  if (reused !== null) return reused;
  const client = await newClient(baseURL);
  const credentials = { email: person.email, password: PASSWORD };
  let signIn = await client.post("/api/session", { data: credentials });
  if (signIn.status() === 401) {
    const registered = await client.post("/api/accounts", {
      data: { ...credentials, handle: person.handle, displayName: person.displayName },
    });
    if (!registered.ok()) throw new Error(`register ${person.handle}: ${registered.status()} ${await registered.text()}`);
    signIn = await client.post("/api/session", { data: credentials });
  }
  if (!signIn.ok()) throw new Error(`sign in ${person.handle}: ${signIn.status()} ${await signIn.text()}`);
  const account = (await (await client.get("/api/account")).json()) as { id: string };
  mkdirSync(SAVED_SESSIONS, { recursive: true });
  await client.storageState({ path: savedSessionPath(person) });
  return { client, id: account.id };
}

/** The session saved by an earlier run, when the server still accepts it for the same account. */
async function reusedSession(baseURL: string, person: Person): Promise<Session | null> {
  if (!existsSync(savedSessionPath(person))) return null;
  const client = await newClient(baseURL, savedSessionPath(person));
  const response = await client.get("/api/account");
  const account = response.ok() ? ((await response.json()) as { id: string; handle: string }) : null;
  if (account?.handle === person.handle) return { client, id: account.id };
  await client.dispose();
  return null;
}

/** The server checks Origin on every state-changing request; a browser sends it, this client must too. */
function newClient(baseURL: string, storageState?: string): Promise<APIRequestContext> {
  return request.newContext({ baseURL, extraHTTPHeaders: { Origin: new URL(baseURL).origin }, ...(storageState === undefined ? {} : { storageState }) });
}

/** A list response: a bare array, or an object holding it under `key` (the web client accepts both). */
async function listOf<T>(client: APIRequestContext, path: string, key: string): Promise<T[]> {
  const response = await client.get(path);
  if (!response.ok()) throw new Error(`GET ${path}: ${response.status()} ${await response.text()}`);
  const body = (await response.json()) as T[] | Record<string, T[]>;
  return Array.isArray(body) ? body : (body[key] ?? []);
}

async function ensureContacts(first: Session, second: Session): Promise<void> {
  const contacts = await listOf<{ id: string }>(first.client, "/api/contacts", "contacts");
  if (contacts.some((row) => row.id === second.id)) return;
  const asked = await first.client.post("/api/contact-requests", { data: { accountId: second.id } });
  if (!asked.ok()) throw new Error(`contact request: ${asked.status()} ${await asked.text()}`);
  const requests = await listOf<{ id: string; fromId: string; status: string }>(second.client, "/api/contact-requests", "contactRequests");
  const incoming = requests.find((row) => row.fromId === first.id && row.status === "pending");
  if (incoming === undefined) throw new Error(`no pending contact request from ${first.id}`);
  const accepted = await second.client.post(`/api/contact-requests/${incoming.id}/accept`);
  if (!accepted.ok()) throw new Error(`accept contact: ${accepted.status()} ${await accepted.text()}`);
}

export default async function globalSetup(config: FullConfig): Promise<void> {
  const baseURL = config.projects[0]?.use.baseURL;
  if (baseURL === undefined) throw new Error("The Playwright config has no baseURL.");
  const first = await session(baseURL, ada);
  const second = await session(baseURL, ben);
  await ensureContacts(first, second);
  process.env[sessionVariable(ada)] = JSON.stringify(await first.client.storageState());
  process.env[sessionVariable(ben)] = JSON.stringify(await second.client.storageState());
  await first.client.dispose();
  await second.client.dispose();
}
