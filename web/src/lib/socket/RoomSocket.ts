import { reconnectDelay } from "./backoff.ts";
import { parseFrame, type ClientCommand, type ServerFrame } from "./frames.ts";

export const PING_INTERVAL_MS = 25_000;
/** No frame at all (pongs included) for this long means the link is dead even if the browser has not noticed. */
export const SILENCE_LIMIT_MS = 60_000;
/** The session behind the socket is gone. Sent as `closeCode` in the server's last frame (and honoured as a close code). */
export const UNAUTHENTICATED_CLOSE = 4401;
/** A connection must stay open this long before the backoff starts again from the shortest delay. */
export const STABLE_OPEN_MS = 10_000;
/**
 * After this many connections in a row closed before opening, ask the server whether the session
 * still exists. A failed upgrade (HTTP 401) reaches the browser only as close code 1006.
 */
export const SESSION_CHECK_AFTER_FAILURES = 3;

export type SocketStatus = "connecting" | "open" | "waiting" | "signed-out" | "stopped";

/** The subset of WebSocket the client uses, so tests can drive it without a network. */
export type SocketLike = {
  readonly readyState: number;
  onopen: ((event: Event) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  send(text: string): void;
  close(code?: number, reason?: string): void;
};

export type Clock = {
  now(): number;
  setTimeout(callback: () => void, delay: number): number;
  clearTimeout(handle: number): void;
  setInterval(callback: () => void, delay: number): number;
  clearInterval(handle: number): void;
};

export type RoomSocketOptions = {
  readonly url: string;
  readonly open: (url: string) => SocketLike;
  readonly clock?: Clock;
  readonly random?: () => number;
  /** Resolves false only when the server says the session is gone; any other answer keeps retrying. */
  readonly sessionAlive?: () => Promise<boolean>;
};

export type SocketListener = {
  frame?(frame: ServerFrame): void;
  status?(status: SocketStatus): void;
  /** Called after a reconnect (not the first open), once rooms are re-joined, so views can repair missed messages. */
  reconnected?(roomIds: readonly string[]): void;
};

const OPEN = 1;

const browserClock: Clock = {
  now: () => Date.now(),
  setTimeout: (callback, delay) => window.setTimeout(callback, delay),
  clearTimeout: (handle) => window.clearTimeout(handle),
  setInterval: (callback, delay) => window.setInterval(callback, delay),
  clearInterval: (handle) => window.clearInterval(handle),
};

/**
 * One room socket per tab. It reconnects with exponential backoff, pings every 25 s,
 * re-joins every viewed room after a reconnect, and stops for good when the session is gone.
 */
export class RoomSocket {
  private readonly options: RoomSocketOptions;
  private readonly clock: Clock;
  private readonly listeners = new Set<SocketListener>();
  /** Room id to number of views holding it; a room is joined while its count is above zero. */
  private readonly viewed = new Map<string, number>();
  private socket: SocketLike | null = null;
  private currentStatus: SocketStatus = "stopped";
  private attempt = 0;
  private everOpened = false;
  private socketOpened = false;
  private closedBeforeOpen = 0;
  private retryHandle: number | null = null;
  private pingHandle: number | null = null;
  private stableHandle: number | null = null;
  private lastHeard = 0;

  constructor(options: RoomSocketOptions) {
    this.options = options;
    this.clock = options.clock ?? browserClock;
  }

  get status(): SocketStatus {
    return this.currentStatus;
  }

  start(): void {
    if (this.currentStatus !== "stopped" && this.currentStatus !== "signed-out") return;
    this.attempt = 0;
    this.connect();
  }

  stop(): void {
    this.clearTimers();
    this.setStatus("stopped");
    this.dropSocket(1000);
  }

  /** Skip the remaining backoff, for example when the browser comes back online. */
  retryNow(): void {
    if (this.currentStatus !== "waiting") return;
    this.clearRetry();
    this.connect();
  }

  subscribe(listener: SocketListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Marks a room as viewed; returns the release function. Joins are reference counted. */
  view(roomId: string): () => void {
    const count = this.viewed.get(roomId) ?? 0;
    this.viewed.set(roomId, count + 1);
    if (count === 0) this.send({ type: "join", roomId });
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.release(roomId);
    };
  }

  /** Sends when open. Returns false when the command could not be sent; callers decide whether that matters. */
  send(command: ClientCommand): boolean {
    if (this.socket === null || this.socket.readyState !== OPEN) return false;
    this.socket.send(JSON.stringify(command));
    return true;
  }

  private release(roomId: string): void {
    const count = this.viewed.get(roomId) ?? 0;
    if (count <= 1) {
      this.viewed.delete(roomId);
      this.send({ type: "leave", roomId });
    } else {
      this.viewed.set(roomId, count - 1);
    }
  }

  private connect(): void {
    this.setStatus("connecting");
    const socket = this.options.open(this.options.url);
    this.socket = socket;
    this.socketOpened = false;
    socket.onopen = () => this.opened(socket);
    socket.onmessage = (event) => this.heard(socket, event);
    socket.onclose = (event) => this.closed(socket, event.code);
    // An error is always followed by close; the close handler owns the retry.
    socket.onerror = null;
  }

  private opened(socket: SocketLike): void {
    if (socket !== this.socket) return;
    const reconnect = this.everOpened;
    this.everOpened = true;
    this.socketOpened = true;
    this.closedBeforeOpen = 0;
    // A server that accepts and then closes at once (a refused command, a restart loop) must still
    // meet a growing delay, so the backoff resets only after the connection proved stable.
    this.stableHandle = this.clock.setTimeout(() => {
      this.stableHandle = null;
      this.attempt = 0;
    }, STABLE_OPEN_MS);
    this.lastHeard = this.clock.now();
    this.setStatus("open");
    const rooms = [...this.viewed.keys()];
    for (const roomId of rooms) this.send({ type: "join", roomId });
    this.pingHandle = this.clock.setInterval(() => this.pingOrDrop(), PING_INTERVAL_MS);
    if (reconnect) this.emitReconnected(rooms);
  }

  private heard(socket: SocketLike, event: MessageEvent): void {
    if (socket !== this.socket) return;
    this.lastHeard = this.clock.now();
    if (typeof event.data !== "string") return;
    const frame = parseFrame(event.data);
    if (frame === null) return;
    if (frame.type === "error" && frame.error === "denied" && frame.roomId !== undefined) {
      // Not a member (any more): re-joining it after every reconnect would only be refused again.
      this.viewed.delete(frame.roomId);
    }
    for (const listener of this.listeners) listener.frame?.(frame);
    if (frame.type === "error" && frame.closeCode === UNAUTHENTICATED_CLOSE) this.signOut();
  }

  /** The session is gone: stop for good without waiting for the close event. */
  private signOut(): void {
    this.clearTimers();
    this.setStatus("signed-out");
    this.dropSocket(1000);
  }

  private closed(socket: SocketLike, code: number): void {
    if (socket !== this.socket) return;
    this.socket = null;
    this.clearPing();
    this.clearStable();
    if (this.currentStatus === "stopped" || this.currentStatus === "signed-out") return;
    if (code === UNAUTHENTICATED_CLOSE) {
      this.setStatus("signed-out");
      return;
    }
    this.scheduleRetry();
    if (!this.socketOpened) this.countFailedUpgrade();
  }

  private countFailedUpgrade(): void {
    this.closedBeforeOpen += 1;
    if (this.closedBeforeOpen % SESSION_CHECK_AFTER_FAILURES === 0) void this.checkSession();
  }

  private async checkSession(): Promise<void> {
    const sessionAlive = this.options.sessionAlive;
    if (sessionAlive === undefined || (await sessionAlive())) return;
    // A later open or stop() settled things while the check ran.
    if (this.currentStatus !== "waiting" && this.currentStatus !== "connecting") return;
    this.signOut();
  }

  private pingOrDrop(): void {
    if (this.clock.now() - this.lastHeard > SILENCE_LIMIT_MS) {
      const stale = this.socket;
      this.socket = null;
      this.clearPing();
      this.clearStable();
      stale?.close(4000, "silent");
      this.scheduleRetry();
      return;
    }
    this.send({ type: "ping" });
  }

  private scheduleRetry(): void {
    const delay = reconnectDelay(this.attempt, this.options.random);
    this.attempt += 1;
    this.setStatus("waiting");
    this.retryHandle = this.clock.setTimeout(() => {
      this.retryHandle = null;
      this.connect();
    }, delay);
  }

  private dropSocket(code: number): void {
    const socket = this.socket;
    this.socket = null;
    if (socket === null) return;
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    socket.close(code);
  }

  private clearTimers(): void {
    this.clearRetry();
    this.clearPing();
    this.clearStable();
  }

  private clearStable(): void {
    if (this.stableHandle === null) return;
    this.clock.clearTimeout(this.stableHandle);
    this.stableHandle = null;
  }

  private clearRetry(): void {
    if (this.retryHandle === null) return;
    this.clock.clearTimeout(this.retryHandle);
    this.retryHandle = null;
  }

  private clearPing(): void {
    if (this.pingHandle === null) return;
    this.clock.clearInterval(this.pingHandle);
    this.pingHandle = null;
  }

  private setStatus(status: SocketStatus): void {
    if (status === this.currentStatus) return;
    this.currentStatus = status;
    for (const listener of this.listeners) listener.status?.(status);
  }

  private emitReconnected(rooms: readonly string[]): void {
    for (const listener of this.listeners) listener.reconnected?.(rooms);
  }
}

export function socketUrl(location: Location): string {
  const scheme = location.protocol === "https:" ? "wss:" : "ws:";
  return `${scheme}//${location.host}/ws`;
}
