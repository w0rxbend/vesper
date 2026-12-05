import { describe, expect, it } from "vitest";
import type { ClientCommand, ServerFrame } from "../socket/frames.ts";
import type { SocketListener, SocketStatus } from "../socket/RoomSocket.ts";
import { HEARTBEAT_MS, SocketHub, TAB_TIMEOUT_MS, type HubClock, type Transport } from "./socketHub.ts";
import { FakeBus, FakeLocks, settle } from "./testing.ts";

const ROOM = "6f1c1f9e-5b7a-4c3e-9a51-0d3c2b1a0f03";
const OTHER = "6f1c1f9e-5b7a-4c3e-9a51-0d3c2b1a0f05";
const PONG: ServerFrame = { type: "pong" };

class FakeTransport implements Transport {
  status: SocketStatus = "stopped";
  readonly views = new Map<string, number>();
  readonly sent: ClientCommand[] = [];
  readonly listeners = new Set<SocketListener>();
  stopped = false;

  start(): void {
    this.setStatus("connecting");
  }
  stop(): void {
    this.stopped = true;
    this.setStatus("stopped");
  }
  retryNow(): void {}
  subscribe(listener: SocketListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  view(roomId: string): () => void {
    this.views.set(roomId, (this.views.get(roomId) ?? 0) + 1);
    return () => {
      const count = (this.views.get(roomId) ?? 0) - 1;
      if (count <= 0) this.views.delete(roomId);
      else this.views.set(roomId, count);
    };
  }
  send(command: ClientCommand): boolean {
    this.sent.push(command);
    return this.status === "open";
  }
  open(): void {
    this.setStatus("open");
  }
  emit(frame: ServerFrame): void {
    for (const listener of this.listeners) listener.frame?.(frame);
  }
  private setStatus(status: SocketStatus): void {
    this.status = status;
    for (const listener of this.listeners) listener.status?.(status);
  }
}

class ManualClock implements HubClock {
  time = 0;
  private timers = new Map<number, { callback: () => void; every: number; next: number }>();
  private nextHandle = 1;
  now(): number {
    return this.time;
  }
  setInterval(callback: () => void, delay: number): number {
    const handle = this.nextHandle++;
    this.timers.set(handle, { callback, every: delay, next: this.time + delay });
    return handle;
  }
  clearInterval(handle: number): void {
    this.timers.delete(handle);
  }
  advance(ms: number): void {
    const end = this.time + ms;
    for (;;) {
      const due = [...this.timers.values()].filter((timer) => timer.next <= end).sort((a, b) => a.next - b.next)[0];
      if (due === undefined) break;
      this.time = due.next;
      due.next += due.every;
      due.callback();
    }
    this.time = end;
  }
}

type Tab = { hub: SocketHub; transports: FakeTransport[]; frames: ServerFrame[]; reconnects: string[][]; visible: boolean };

function world() {
  const bus = new FakeBus();
  const locks = new FakeLocks();
  const clock = new ManualClock();
  let count = 0;
  const openTab = (options: { beforeFanOut?: (frame: ServerFrame) => Promise<void> } = {}): Tab => {
    count += 1;
    const tab: Tab = { hub: null as unknown as SocketHub, transports: [], frames: [], reconnects: [], visible: true };
    tab.hub = new SocketHub({
      tabId: `tab-${count}`,
      lockName: "vesper-socket-test",
      locks: locks.request,
      channel: bus.open("vesper-test"),
      clock,
      isVisible: () => tab.visible,
      createTransport: () => {
        const transport = new FakeTransport();
        tab.transports.push(transport);
        return transport;
      },
      ...(options.beforeFanOut === undefined ? {} : { beforeFanOut: options.beforeFanOut }),
    });
    tab.hub.subscribe({ frame: (frame) => tab.frames.push(frame), reconnected: (rooms) => tab.reconnects.push([...rooms]) });
    tab.hub.start();
    return tab;
  };
  return { openTab, clock };
}

const leaderTransport = (tab: Tab): FakeTransport => {
  const transport = tab.transports.at(-1);
  if (transport === undefined) throw new Error("tab is not the leader");
  return transport;
};

describe("leader election", () => {
  it("gives the socket to the first tab only", async () => {
    const { openTab } = world();
    const first = openTab();
    const second = openTab();
    await settle();

    expect(first.hub.isLeader).toBe(true);
    expect(second.hub.isLeader).toBe(false);
    expect(first.transports).toHaveLength(1);
    expect(second.transports).toHaveLength(0);
  });

  it("joins rooms viewed in a follower tab and leaves them when released", async () => {
    const { openTab } = world();
    const leader = openTab();
    const follower = openTab();
    await settle();

    const release = follower.hub.view(ROOM);
    await settle();
    const joined = new Map(leaderTransport(leader).views);
    release();
    await settle();

    expect(joined.get(ROOM)).toBe(1);
    expect(leaderTransport(leader).views.has(ROOM)).toBe(false);
  });

  it("fans frames out to followers only after the leader stored them", async () => {
    const { openTab } = world();
    const order: string[] = [];
    const leader = openTab({
      beforeFanOut: async () => {
        await settle(2);
        order.push("stored");
      },
    });
    const follower = openTab();
    follower.hub.subscribe({ frame: () => order.push("follower saw it") });
    await settle();

    leaderTransport(leader).emit(PONG);
    await settle(20);

    expect(order).toEqual(["stored", "follower saw it"]);
    expect(leader.frames).toEqual([PONG]);
    expect(follower.frames).toEqual([PONG]);
  });

  it("forwards a follower's command through the leader's socket", async () => {
    const { openTab } = world();
    const leader = openTab();
    const follower = openTab();
    await settle();
    leaderTransport(leader).open();
    await settle();

    const accepted = follower.hub.send({ type: "declineRing", roomId: ROOM });
    await settle();

    expect(accepted).toBe(true);
    expect(leaderTransport(leader).sent).toEqual([{ type: "declineRing", roomId: ROOM }]);
  });

  it("mirrors the leader's socket status in followers", async () => {
    const { openTab } = world();
    const leader = openTab();
    const follower = openTab();
    await settle();

    leaderTransport(leader).open();
    await settle();

    expect(follower.hub.status).toBe("open");
  });

  it("tells a tab opened later that the socket is already open", async () => {
    const { openTab } = world();
    const leader = openTab();
    await settle();
    leaderTransport(leader).open();
    await settle();

    const late = openTab();
    await settle(20);

    expect(late.hub.status).toBe("open");
  });
});

describe("failover", () => {
  it("a follower takes the socket when the leader closes, holds every tab's rooms, and repairs", async () => {
    const { openTab } = world();
    const leader = openTab();
    const next = openTab();
    const third = openTab();
    await settle();
    next.hub.view(ROOM);
    third.hub.view(OTHER);
    leaderTransport(leader).open();
    await settle();

    leader.hub.stop();
    await settle(20);
    const transport = leaderTransport(next);
    transport.open();
    await settle(20);

    expect(leaderTransport(leader).stopped).toBe(true);
    expect(next.hub.isLeader).toBe(true);
    expect(third.hub.isLeader).toBe(false);
    expect([...transport.views.keys()].sort()).toEqual([ROOM, OTHER].sort());
    expect(next.reconnects.at(-1)?.sort()).toEqual([ROOM, OTHER].sort());
    expect(third.reconnects).toHaveLength(1);
  });

  it("drops the rooms of a tab that vanished without saying goodbye", async () => {
    const { openTab, clock } = world();
    const leader = openTab();
    const ghost = openTab();
    await settle();
    ghost.hub.view(ROOM);
    await settle();
    // The ghost tab freezes: it stops sending heartbeats but never says goodbye.
    (ghost.hub as unknown as { running: boolean }).running = false;

    clock.advance(TAB_TIMEOUT_MS + HEARTBEAT_MS);
    await settle();

    expect(leaderTransport(leader).views.has(ROOM)).toBe(false);
  });
});

describe("visibility", () => {
  it("knows when some other tab is visible", async () => {
    const { openTab } = world();
    const leader = openTab();
    const follower = openTab();
    leader.visible = false;
    follower.visible = false;
    follower.hub.visibilityChanged();
    await settle();
    const noneVisible = leader.hub.anyTabVisible();

    follower.visible = true;
    follower.hub.visibilityChanged();
    await settle();

    expect(noneVisible).toBe(false);
    expect(leader.hub.anyTabVisible()).toBe(true);
  });
});
