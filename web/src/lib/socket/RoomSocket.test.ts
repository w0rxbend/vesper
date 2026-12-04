import { describe, expect, it } from "vitest";
import { BACKOFF_CAP_MS, reconnectDelay } from "./backoff.ts";
import {
  PING_INTERVAL_MS,
  RoomSocket,
  SESSION_CHECK_AFTER_FAILURES,
  SILENCE_LIMIT_MS,
  STABLE_OPEN_MS,
  UNAUTHENTICATED_CLOSE,
  type Clock,
  type SocketLike,
  type SocketStatus,
} from "./RoomSocket.ts";

const ROOM = "6f1c1f9e-5b7a-4c3e-9a51-0d3c2b1a0f03";
const OTHER = "6f1c1f9e-5b7a-4c3e-9a51-0d3c2b1a0f05";

class FakeSocket implements SocketLike {
  readyState = 0;
  sent: string[] = [];
  closedWith: number | null = null;
  onopen: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;

  send(text: string): void {
    this.sent.push(text);
  }
  close(code = 1000): void {
    this.closedWith = code;
    this.readyState = 3;
  }
  acceptOpen(): void {
    this.readyState = 1;
    this.onopen?.(new Event("open"));
  }
  serverClose(code: number): void {
    this.readyState = 3;
    this.onclose?.({ code } as CloseEvent);
  }
  serverSend(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) } as MessageEvent);
  }
  commands(): unknown[] {
    return this.sent.map((text) => JSON.parse(text) as unknown);
  }
}

/** A manual clock: timers fire only when the test advances time. */
class FakeClock implements Clock {
  time = 0;
  private nextHandle = 1;
  private readonly timers = new Map<number, { at: number; every: number | null; callback: () => void }>();

  now(): number {
    return this.time;
  }
  setTimeout(callback: () => void, delay: number): number {
    return this.add(callback, delay, null);
  }
  setInterval(callback: () => void, delay: number): number {
    return this.add(callback, delay, delay);
  }
  clearTimeout(handle: number): void {
    this.timers.delete(handle);
  }
  clearInterval(handle: number): void {
    this.timers.delete(handle);
  }
  pending(): number {
    return this.timers.size;
  }
  advance(millis: number): void {
    const end = this.time + millis;
    for (;;) {
      const due = [...this.timers.entries()].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (due === undefined) break;
      const [handle, timer] = due;
      this.time = timer.at;
      if (timer.every === null) this.timers.delete(handle);
      else timer.at += timer.every;
      timer.callback();
    }
    this.time = end;
  }
  private add(callback: () => void, delay: number, every: number | null): number {
    const handle = this.nextHandle++;
    this.timers.set(handle, { at: this.time + delay, every, callback });
    return handle;
  }
}

function setup(sessionAlive?: () => Promise<boolean>) {
  const clock = new FakeClock();
  const sockets: FakeSocket[] = [];
  const statuses: SocketStatus[] = [];
  const reconnects: (readonly string[])[] = [];
  const client = new RoomSocket({
    url: "ws://test/ws",
    clock,
    random: () => 0,
    ...(sessionAlive === undefined ? {} : { sessionAlive }),
    open: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
  });
  client.subscribe({ status: (status) => statuses.push(status), reconnected: (rooms) => reconnects.push(rooms) });
  const latest = () => {
    const socket = sockets[sockets.length - 1];
    if (socket === undefined) throw new Error("no socket opened");
    return socket;
  };
  return { clock, sockets, statuses, reconnects, client, latest };
}

/** Lets pending promise callbacks (the session check) run; the fake clock does not cover them. */
const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("reconnectDelay", () => {
  it("grows exponentially and stays inside the cap", () => {
    expect(reconnectDelay(0, () => 0)).toBe(500);
    expect(reconnectDelay(1, () => 0)).toBe(1_000);
    expect(reconnectDelay(3, () => 1)).toBe(8_000);
    expect(reconnectDelay(50, () => 1)).toBe(BACKOFF_CAP_MS);
    expect(reconnectDelay(50, () => 0)).toBe(BACKOFF_CAP_MS / 2);
  });

  it("clamps a bad random source", () => {
    expect(reconnectDelay(0, () => 7)).toBe(1_000);
    expect(reconnectDelay(0, () => -3)).toBe(500);
  });
});

describe("RoomSocket", () => {
  it("joins viewed rooms when the socket opens", () => {
    const { client, latest } = setup();
    client.view(ROOM);
    client.start();
    latest().acceptOpen();
    expect(latest().commands()).toEqual([{ type: "join", roomId: ROOM }]);
  });

  it("reference counts views and leaves on the last release", () => {
    const { client, latest } = setup();
    client.start();
    latest().acceptOpen();
    const first = client.view(ROOM);
    const second = client.view(ROOM);
    first();
    first();
    expect(latest().commands()).toEqual([{ type: "join", roomId: ROOM }]);
    second();
    expect(latest().commands()).toEqual([
      { type: "join", roomId: ROOM },
      { type: "leave", roomId: ROOM },
    ]);
  });

  it("reconnects with growing delays and re-joins rooms", () => {
    const { client, clock, sockets, latest, reconnects, statuses } = setup();
    client.view(ROOM);
    client.view(OTHER);
    client.start();
    latest().acceptOpen();
    latest().serverClose(1006);
    expect(statuses.at(-1)).toBe("waiting");

    clock.advance(499);
    expect(sockets).toHaveLength(1);
    clock.advance(1);
    expect(sockets).toHaveLength(2);
    latest().serverClose(1006);
    clock.advance(999);
    expect(sockets).toHaveLength(2);
    clock.advance(1);
    expect(sockets).toHaveLength(3);

    latest().acceptOpen();
    expect(latest().commands()).toEqual([
      { type: "join", roomId: ROOM },
      { type: "join", roomId: OTHER },
    ]);
    expect(reconnects).toEqual([[ROOM, OTHER]]);
  });

  it("resets the backoff once a connection stayed open", () => {
    const { client, clock, sockets, latest } = setup();
    client.start();
    latest().serverClose(1006);
    clock.advance(500);
    latest().serverClose(1006);
    clock.advance(1_000);
    latest().acceptOpen();
    clock.advance(STABLE_OPEN_MS);
    latest().serverClose(1006);
    clock.advance(500);
    expect(sockets).toHaveLength(4);
  });

  it("keeps growing the delay when the server closes right after each open", () => {
    const { client, clock, sockets, latest } = setup();
    client.view(ROOM);
    client.start();
    const expected = [500, 1_000, 2_000, 4_000];
    for (const [index, delay] of expected.entries()) {
      latest().acceptOpen();
      latest().serverClose(1000);
      clock.advance(delay - 1);
      expect(sockets).toHaveLength(index + 1);
      clock.advance(1);
      expect(sockets).toHaveLength(index + 2);
    }
  });

  it("stops re-joining a room the server refused", () => {
    const { client, clock, latest } = setup();
    client.view(ROOM);
    client.view(OTHER);
    client.start();
    latest().acceptOpen();
    latest().serverSend({ type: "error", error: "denied", message: "Not a member.", roomId: ROOM });
    latest().serverClose(1000);
    clock.advance(500);
    latest().acceptOpen();
    expect(latest().commands()).toEqual([{ type: "join", roomId: OTHER }]);
  });

  it("pings every 25 seconds while open", () => {
    const { client, clock, latest } = setup();
    client.start();
    latest().acceptOpen();
    clock.advance(PING_INTERVAL_MS);
    latest().serverSend({ type: "pong" });
    clock.advance(PING_INTERVAL_MS);
    expect(latest().commands()).toEqual([{ type: "ping" }, { type: "ping" }]);
  });

  it("drops a silent connection and reconnects", () => {
    const { client, clock, sockets, latest } = setup();
    client.start();
    const first = latest();
    first.acceptOpen();
    clock.advance(SILENCE_LIMIT_MS + PING_INTERVAL_MS);
    expect(first.closedWith).toBe(4000);
    clock.advance(BACKOFF_CAP_MS);
    expect(sockets.length).toBeGreaterThan(1);
  });

  it("stops for good on the server's closing frame for an ended session", () => {
    const { client, clock, sockets, latest, statuses } = setup();
    client.start();
    const socket = latest();
    socket.acceptOpen();
    // What the Pekko server really sends: the reason in the last frame, then a plain 1000 close.
    socket.serverSend({ type: "error", error: "unauthenticated", message: "Sign in again.", closeCode: UNAUTHENTICATED_CLOSE });
    socket.serverClose(1000);
    clock.advance(BACKOFF_CAP_MS * 4);
    expect(sockets).toHaveLength(1);
    expect(statuses.at(-1)).toBe("signed-out");
    expect(clock.pending()).toBe(0);
  });

  it("checks the session after failed upgrades and signs out when it is gone", async () => {
    let checks = 0;
    const { client, clock, sockets, latest, statuses } = setup(() => {
      checks += 1;
      return Promise.resolve(false);
    });
    client.start();
    for (let failure = 1; failure < SESSION_CHECK_AFTER_FAILURES; failure += 1) {
      latest().serverClose(1006);
      clock.advance(BACKOFF_CAP_MS);
    }
    expect(checks).toBe(0);
    latest().serverClose(1006);
    await settled();
    expect(checks).toBe(1);
    expect(statuses.at(-1)).toBe("signed-out");
    clock.advance(BACKOFF_CAP_MS * 4);
    expect(sockets).toHaveLength(SESSION_CHECK_AFTER_FAILURES);
    expect(clock.pending()).toBe(0);
  });

  it("keeps retrying failed upgrades while the session is alive", async () => {
    const { client, clock, sockets, latest, statuses } = setup(() => Promise.resolve(true));
    client.start();
    for (let failure = 0; failure < SESSION_CHECK_AFTER_FAILURES; failure += 1) {
      latest().serverClose(1006);
      clock.advance(BACKOFF_CAP_MS);
    }
    await settled();
    expect(statuses.at(-1)).not.toBe("signed-out");
    expect(sockets).toHaveLength(SESSION_CHECK_AFTER_FAILURES + 1);
  });

  it("also honours a 4401 close code", () => {
    const { client, clock, sockets, latest, statuses } = setup();
    client.start();
    latest().acceptOpen();
    latest().serverClose(UNAUTHENTICATED_CLOSE);
    clock.advance(BACKOFF_CAP_MS * 4);
    expect(sockets).toHaveLength(1);
    expect(statuses.at(-1)).toBe("signed-out");
    expect(clock.pending()).toBe(0);
  });

  it("does not reconnect after stop", () => {
    const { client, clock, sockets, latest } = setup();
    client.start();
    latest().acceptOpen();
    client.stop();
    clock.advance(BACKOFF_CAP_MS * 4);
    expect(sockets).toHaveLength(1);
    expect(clock.pending()).toBe(0);
  });

  it("retries at once when asked while waiting", () => {
    const { client, sockets, latest } = setup();
    client.start();
    latest().serverClose(1006);
    client.retryNow();
    expect(sockets).toHaveLength(2);
  });

  it("delivers parsed frames and drops malformed ones", () => {
    const { client, latest } = setup();
    const frames: unknown[] = [];
    client.subscribe({ frame: (frame) => frames.push(frame) });
    client.start();
    latest().acceptOpen();
    latest().serverSend({ type: "callEnded", roomId: ROOM });
    latest().serverSend({ type: "callEnded", roomId: "not-a-uuid" });
    expect(frames).toEqual([{ type: "callEnded", roomId: ROOM }]);
  });

  it("does not send while closed", () => {
    const { client } = setup();
    expect(client.send({ type: "declineRing", roomId: ROOM })).toBe(false);
  });
});
