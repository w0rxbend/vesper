import { z } from "zod";
import { serverFrameSchema, type ClientCommand, type ServerFrame } from "../socket/frames.ts";
import type { SocketListener, SocketStatus } from "../socket/RoomSocket.ts";
import type { Channel, LockRunner } from "./platform.ts";

/** What the app needs from the live connection, whether this tab owns the socket or not. */
export type LiveSocket = {
  readonly status: SocketStatus;
  subscribe(listener: SocketListener): () => void;
  /** Marks a room as viewed in this tab; returns the release function. */
  view(roomId: string): () => void;
  /** Returns false when the command could not be sent right now. */
  send(command: ClientCommand): boolean;
  /** Skips the remaining reconnect backoff. */
  retryNow(): void;
};

/** The real socket (RoomSocket) as the leader drives it. */
export type Transport = LiveSocket & { start(): void; stop(): void };

export type HubClock = {
  now(): number;
  setInterval(callback: () => void, delay: number): number;
  clearInterval(handle: number): void;
};

export type SocketHubOptions = {
  readonly tabId: string;
  /** One lock per account and browser: its holder is the leader. */
  readonly lockName: string;
  readonly locks: LockRunner;
  readonly channel: Channel;
  readonly createTransport: () => Transport;
  readonly isVisible: () => boolean;
  readonly clock?: HubClock;
  /**
   * Leader only: runs for each frame, in order, before any tab sees it. The app stores the frame
   * in IndexedDB here, so a tab that re-reads the cache after a frame always finds it.
   */
  readonly beforeFanOut?: (frame: ServerFrame) => Promise<void>;
  /** Reports a failure inside beforeFanOut; the frame is still delivered. */
  readonly onError?: (error: unknown) => void;
};

/** Followers repeat their state this often so the leader can drop tabs that vanished without a goodbye. */
export const HEARTBEAT_MS = 10_000;
export const TAB_TIMEOUT_MS = 35_000;

const roomId = z.guid();
const commandSchema = z.discriminatedUnion("type", [
  z.object({ type: z.enum(["join", "leave", "declineRing", "acceptRing"]), roomId }),
  z.object({ type: z.literal("startCall"), roomId, mode: z.enum(["voice", "video"]) }),
  z.object({ type: z.literal("ping") }),
]);
const statusSchema = z.enum(["connecting", "open", "waiting", "signed-out", "stopped"]);

/** Messages on the account channel under topic "hub". Re-validated: tabs may run different builds after a deploy. */
const hubMessageSchema = z.discriminatedUnion("kind", [
  z.object({ topic: z.literal("hub"), kind: z.literal("frame"), frame: serverFrameSchema }),
  z.object({ topic: z.literal("hub"), kind: z.literal("status"), status: statusSchema }),
  z.object({ topic: z.literal("hub"), kind: z.literal("reconnected"), roomIds: z.array(roomId).max(500) }),
  z.object({ topic: z.literal("hub"), kind: z.literal("hello") }),
  z.object({
    topic: z.literal("hub"),
    kind: z.literal("tab"),
    tabId: z.string().max(64),
    views: z.array(roomId).max(500),
    visible: z.boolean(),
  }),
  z.object({ topic: z.literal("hub"), kind: z.literal("bye"), tabId: z.string().max(64) }),
  z.object({ topic: z.literal("hub"), kind: z.literal("command"), command: commandSchema }),
  z.object({ topic: z.literal("hub"), kind: z.literal("retry") }),
]);
type HubMessage = z.infer<typeof hubMessageSchema>;
type Outgoing = HubMessage extends infer M ? (M extends { topic: "hub" } ? Omit<M, "topic"> : never) : never;

type RemoteTab = { readonly views: ReadonlySet<string>; readonly visible: boolean; readonly seenAt: number };

const browserClock: HubClock = {
  now: () => Date.now(),
  setInterval: (callback, delay) => window.setInterval(callback, delay),
  clearInterval: (handle) => window.clearInterval(handle),
};

/**
 * One socket per browser for a signed-in account. Every tab asks for the same Web Lock; the holder
 * is the leader and owns the RoomSocket. It fans every frame out to the other tabs over the
 * account's BroadcastChannel and joins the union of the rooms viewed in every tab. Followers send
 * their commands through it. When the leader tab closes, the browser releases the lock, the next
 * tab in line becomes leader, asks every tab for its rooms, and reports a reconnect so views
 * repair what they missed during the handover.
 */
export class SocketHub implements LiveSocket {
  private readonly options: SocketHubOptions;
  private readonly clock: HubClock;
  private readonly listeners = new Set<SocketListener>();
  private readonly localViews = new Map<string, number>();
  private readonly remoteTabs = new Map<string, RemoteTab>();
  /** Rooms the leader's transport holds, for this tab's views and for other tabs' views. */
  private readonly localHolds = new Map<string, () => void>();
  private readonly remoteHolds = new Map<string, () => void>();
  private transport: Transport | null = null;
  private unsubscribeTransport: (() => void) | null = null;
  private currentStatus: SocketStatus = "stopped";
  private running = false;
  private sawLeader = false;
  private releaseLock: (() => void) | null = null;
  private unlisten: (() => void) | null = null;
  private timer: number | null = null;
  private fanOutChain: Promise<void> = Promise.resolve();

  constructor(options: SocketHubOptions) {
    this.options = options;
    this.clock = options.clock ?? browserClock;
  }

  get status(): SocketStatus {
    return this.currentStatus;
  }

  get isLeader(): boolean {
    return this.transport !== null;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.setStatus("connecting");
    this.unlisten = this.options.channel.listen((raw) => this.received(raw));
    this.timer = this.clock.setInterval(() => this.tick(), HEARTBEAT_MS);
    this.announce();
    void this.options.locks(this.options.lockName, () => this.lead());
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    if (this.timer !== null) this.clock.clearInterval(this.timer);
    this.timer = null;
    if (this.isLeader) {
      this.post({ kind: "status", status: "connecting" });
      this.dropTransport();
    } else {
      this.post({ kind: "bye", tabId: this.options.tabId });
    }
    this.unlisten?.();
    this.unlisten = null;
    this.releaseLock?.();
    this.releaseLock = null;
    this.setStatus("stopped");
  }

  subscribe(listener: SocketListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  view(roomId: string): () => void {
    const count = this.localViews.get(roomId) ?? 0;
    this.localViews.set(roomId, count + 1);
    if (count === 0) {
      if (this.transport !== null) this.localHolds.set(roomId, this.transport.view(roomId));
      else this.announce();
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.release(roomId);
    };
  }

  send(command: ClientCommand): boolean {
    if (this.transport !== null) return this.transport.send(command);
    if (this.currentStatus !== "open") return false;
    this.post({ kind: "command", command });
    return true;
  }

  retryNow(): void {
    if (this.transport !== null) this.transport.retryNow();
    else this.post({ kind: "retry" });
  }

  /** Whether any tab of this account in this browser is visible. Meaningful in the leader. */
  anyTabVisible(): boolean {
    if (this.options.isVisible()) return true;
    for (const tab of this.remoteTabs.values()) if (tab.visible) return true;
    return false;
  }

  /** Call on visibilitychange so the leader knows whether anyone is looking. */
  visibilityChanged(): void {
    if (!this.isLeader) this.announce();
  }

  /** Rooms viewed in this tab and, in the leader, in every other tab. */
  viewedRooms(): string[] {
    const rooms = new Set(this.localViews.keys());
    for (const tab of this.remoteTabs.values()) for (const room of tab.views) rooms.add(room);
    return [...rooms];
  }

  private async lead(): Promise<void> {
    if (!this.running) return;
    const takeover = this.sawLeader;
    const transport = this.options.createTransport();
    this.transport = transport;
    let firstOpen = true;
    this.unsubscribeTransport = transport.subscribe({
      frame: (frame) => this.fanOut(frame),
      status: (status) => {
        this.setStatus(status);
        this.post({ kind: "status", status });
        if (status === "open" && firstOpen) {
          firstOpen = false;
          if (takeover) this.reconnected(this.viewedRooms());
        }
      },
      reconnected: (roomIds) => this.reconnected(roomIds),
    });
    for (const room of this.localViews.keys()) this.localHolds.set(room, transport.view(room));
    this.post({ kind: "hello" });
    transport.start();
    await new Promise<void>((resolve) => {
      this.releaseLock = resolve;
    });
  }

  private reconnected(roomIds: readonly string[]): void {
    this.post({ kind: "reconnected", roomIds: [...roomIds] });
    for (const listener of this.listeners) listener.reconnected?.(roomIds);
  }

  private fanOut(frame: ServerFrame): void {
    const before = this.options.beforeFanOut;
    this.fanOutChain = this.fanOutChain
      .then(() => before?.(frame))
      .catch((error: unknown) => this.options.onError?.(error))
      .then(() => {
        this.post({ kind: "frame", frame });
        this.deliver(frame);
      });
  }

  private deliver(frame: ServerFrame): void {
    for (const listener of this.listeners) listener.frame?.(frame);
  }

  private received(raw: unknown): void {
    if (typeof raw !== "object" || raw === null || (raw as { topic?: unknown }).topic !== "hub") return;
    const parsed = hubMessageSchema.safeParse(raw);
    if (!parsed.success) return;
    const message = parsed.data;
    if (this.transport !== null) this.receivedAsLeader(message, this.transport);
    else this.receivedAsFollower(message);
  }

  private receivedAsLeader(message: HubMessage, transport: Transport): void {
    switch (message.kind) {
      case "tab": {
        const isNew = !this.remoteTabs.has(message.tabId);
        this.remoteTabs.set(message.tabId, { views: new Set(message.views), visible: message.visible, seenAt: this.clock.now() });
        this.holdRemoteViews(transport);
        // A tab opened after the socket settled has not heard its status yet.
        if (isNew) this.post({ kind: "status", status: transport.status });
        return;
      }
      case "bye":
        this.remoteTabs.delete(message.tabId);
        this.holdRemoteViews(transport);
        return;
      case "command":
        transport.send(message.command);
        return;
      case "retry":
        transport.retryNow();
        return;
      default:
        // Another leader's messages cannot happen while this tab holds the lock.
        return;
    }
  }

  private receivedAsFollower(message: HubMessage): void {
    switch (message.kind) {
      case "frame":
        this.sawLeader = true;
        this.deliver(message.frame);
        return;
      case "status":
        this.sawLeader = true;
        this.setStatus(message.status);
        return;
      case "reconnected":
        this.sawLeader = true;
        for (const listener of this.listeners) listener.reconnected?.(message.roomIds);
        return;
      case "hello":
        this.sawLeader = true;
        this.announce();
        return;
      default:
        // Messages meant for the leader.
        return;
    }
  }

  /** Makes the transport hold exactly the rooms viewed in other tabs. */
  private holdRemoteViews(transport: Transport): void {
    const wanted = new Set<string>();
    for (const tab of this.remoteTabs.values()) for (const room of tab.views) wanted.add(room);
    for (const room of wanted) if (!this.remoteHolds.has(room)) this.remoteHolds.set(room, transport.view(room));
    for (const [room, release] of this.remoteHolds) {
      if (wanted.has(room)) continue;
      release();
      this.remoteHolds.delete(room);
    }
  }

  private release(roomId: string): void {
    const count = this.localViews.get(roomId) ?? 0;
    if (count > 1) {
      this.localViews.set(roomId, count - 1);
      return;
    }
    this.localViews.delete(roomId);
    const hold = this.localHolds.get(roomId);
    this.localHolds.delete(roomId);
    hold?.();
    if (this.transport === null) this.announce();
  }

  private tick(): void {
    if (this.transport === null) {
      this.announce();
      return;
    }
    const cutoff = this.clock.now() - TAB_TIMEOUT_MS;
    let pruned = false;
    for (const [tabId, tab] of this.remoteTabs) {
      if (tab.seenAt >= cutoff) continue;
      this.remoteTabs.delete(tabId);
      pruned = true;
    }
    if (pruned) this.holdRemoteViews(this.transport);
  }

  /** Followers tell the leader which rooms they view and whether they are visible. */
  private announce(): void {
    if (!this.running || this.transport !== null) return;
    this.post({ kind: "tab", tabId: this.options.tabId, views: [...this.localViews.keys()], visible: this.options.isVisible() });
  }

  private dropTransport(): void {
    const transport = this.transport;
    this.transport = null;
    this.unsubscribeTransport?.();
    this.unsubscribeTransport = null;
    for (const release of this.localHolds.values()) release();
    for (const release of this.remoteHolds.values()) release();
    this.localHolds.clear();
    this.remoteHolds.clear();
    this.remoteTabs.clear();
    transport?.stop();
  }

  private post(message: Outgoing): void {
    this.options.channel.post({ topic: "hub", ...message });
  }

  private setStatus(status: SocketStatus): void {
    if (status === this.currentStatus) return;
    this.currentStatus = status;
    for (const listener of this.listeners) listener.status?.(status);
  }
}
