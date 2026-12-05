import type { Channel, LockRunner } from "./platform.ts";

// In-memory stand-ins for navigator.locks and BroadcastChannel, for unit tests only.

/** Exclusive locks granted in request order, like navigator.locks. */
export class FakeLocks {
  private readonly queues = new Map<string, (() => void)[]>();
  private readonly held = new Set<string>();

  readonly request: LockRunner = (name, hold) =>
    new Promise<void>((done) => {
      const grant = () => {
        this.held.add(name);
        void hold().finally(() => {
          this.held.delete(name);
          done();
          this.queues.get(name)?.shift()?.();
        });
      };
      if (this.held.has(name)) {
        const queue = this.queues.get(name) ?? [];
        queue.push(grant);
        this.queues.set(name, queue);
      } else {
        grant();
      }
    });
}

/** Channels with the same name deliver to each other (never to themselves), asynchronously like BroadcastChannel. */
export class FakeBus {
  private readonly members = new Map<string, Set<FakeChannel>>();

  open(name: string): FakeChannel {
    const channel = new FakeChannel(this, name);
    const group = this.members.get(name) ?? new Set();
    group.add(channel);
    this.members.set(name, group);
    return channel;
  }

  deliver(from: FakeChannel, name: string, message: unknown): void {
    for (const member of this.members.get(name) ?? []) {
      if (member === from) continue;
      const copy = structuredClone(message);
      queueMicrotask(() => member.receive(copy));
    }
  }

  leave(channel: FakeChannel, name: string): void {
    this.members.get(name)?.delete(channel);
  }
}

export class FakeChannel implements Channel {
  private readonly bus: FakeBus;
  private readonly name: string;
  private readonly handlers = new Set<(message: unknown) => void>();
  private closed = false;

  constructor(bus: FakeBus, name: string) {
    this.bus = bus;
    this.name = name;
  }

  post(message: unknown): void {
    if (!this.closed) this.bus.deliver(this, this.name, message);
  }

  listen(handler: (message: unknown) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  close(): void {
    this.closed = true;
    this.bus.leave(this, this.name);
  }

  receive(message: unknown): void {
    if (this.closed) return;
    for (const handler of this.handlers) handler(message);
  }
}

/** Lets queued microtasks (channel deliveries, lock grants) run. */
export async function settle(rounds = 10): Promise<void> {
  for (let round = 0; round < rounds; round += 1) await Promise.resolve();
}
