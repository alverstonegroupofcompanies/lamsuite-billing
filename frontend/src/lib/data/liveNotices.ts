import { connectionRetryDelay } from "./connectionBackoff";
import { memoryCache, type MemoryCache, type NoticeShape } from "./memoryCache";
import { apiRequest } from "./transport";

/**
 * T2.3 / ONL-012 — the till listens for what changed instead of going looking.
 *
 * The counter's own context (`GET /api/counter/context`) names the host, the app
 * key, the private channel and the signing door, so nothing about the realtime
 * server is compiled into the till and a counter only ever joins its own store's
 * channel. The wire is the Pusher protocol Reverb speaks: connect, take the socket
 * id, get it signed for that channel, subscribe, and read notices off it.
 *
 * A notice is allowed to do exactly one thing — say which cached rows are now wrong.
 * It carries no business fields by design, so a client that wants the new value
 * reloads it from the server. And when the link itself drops, the till cannot know
 * what it missed while it was out, so the cache is emptied rather than trusted.
 */

export interface RealtimeDescriptor {
  host: string;
  port: number;
  scheme: string;
  key: string;
  channel: string;
  event: string;
  auth_endpoint: string;
}

export type NoticesStatus =
  | "idle"
  | "connecting"
  | "listening"
  | "retrying"
  | "unavailable"
  | "stopped";

/** The part of a WebSocket this client uses, so a test can hand in a fake one. */
export interface SocketLike {
  send(data: string): void;
  close(): void;
  onopen?: (() => void) | null;
  onmessage?: ((event: { data: string }) => void) | null;
  onclose?: (() => void) | null;
  onerror?: (() => void) | null;
}

export interface LiveNoticesDeps {
  descriptor: RealtimeDescriptor | null;
  /** Signs the channel for this socket; answers `key:HMAC(socket_id:channel)`. */
  authorize?: (socketId: string, channel: string) => Promise<string>;
  openSocket?: (url: string) => SocketLike;
  cache?: MemoryCache;
  onNotice?: (notice: NoticeShape) => void;
  onStatus?: (status: NoticesStatus, error: string | null) => void;
  schedule?: (fn: () => void, ms: number) => unknown;
  cancel?: (handle: unknown) => void;
  random?: () => number;
}

function socketUrl(descriptor: RealtimeDescriptor): string {
  const scheme = descriptor.scheme === "http" || descriptor.scheme === "ws" ? "ws" : "wss";
  return `${scheme}://${descriptor.host}:${descriptor.port}/app/${encodeURIComponent(descriptor.key)}?protocol=7&client=lamsuite`;
}

function defaultOpenSocket(url: string): SocketLike {
  if (typeof WebSocket !== "function") {
    throw new Error("This host has no WebSocket, so live notices are not available here.");
  }
  return new WebSocket(url) as unknown as SocketLike;
}

function noticeFrom(data: unknown): NoticeShape | null {
  let payload: unknown = data;
  if (typeof payload === "string") {
    try {
      payload = JSON.parse(payload);
    } catch {
      return null;
    }
  }
  if (!payload || typeof payload !== "object") return null;

  const record = payload as Record<string, unknown>;
  if (typeof record.kind !== "string" || typeof record.entity !== "string") return null;

  return {
    kind: record.kind,
    entity: record.entity,
    id: Number(record.id) || 0,
    number: typeof record.number === "string" ? record.number : null,
    at: typeof record.at === "string" ? record.at : "",
  };
}

export class LiveNotices {
  private readonly authorize: (socketId: string, channel: string) => Promise<string>;
  private readonly openSocket: (url: string) => SocketLike;
  private readonly cache: MemoryCache;
  private readonly onNotice?: (notice: NoticeShape) => void;
  private readonly onStatus?: (status: NoticesStatus, error: string | null) => void;
  private readonly schedule: (fn: () => void, ms: number) => unknown;
  private readonly cancel: (handle: unknown) => void;
  private readonly random: () => number;

  private socket: SocketLike | null = null;
  private handle: unknown = null;
  private attempt = 0;
  private joined = false;
  private fatal = false;
  private stopped = false;
  private current: NoticesStatus = "idle";
  private error: string | null = null;

  constructor(private readonly deps: LiveNoticesDeps) {
    const authorize = deps.authorize ?? ((socketId, channel) => this.signChannel(socketId, channel));
    this.authorize = authorize;
    this.openSocket = deps.openSocket ?? defaultOpenSocket;
    this.cache = deps.cache ?? memoryCache;
    this.onNotice = deps.onNotice;
    this.onStatus = deps.onStatus;
    this.schedule = deps.schedule ?? ((fn, ms) => setTimeout(fn, ms));
    this.cancel = deps.cancel ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
    this.random = deps.random ?? Math.random;
  }

  start(): void {
    const descriptor = this.deps.descriptor;
    if (!descriptor?.host || !descriptor.channel) {
      this.setStatus("unavailable", "This counter's context names no realtime channel; screens refresh on their own.");
      return;
    }
    if (this.current === "connecting" || this.current === "listening") return;

    this.stopped = false;
    this.fatal = false;
    this.clearTimer();
    this.open();
  }

  stop(): void {
    this.stopped = true;
    this.clearTimer();
    this.closeSocket();
    this.setStatus("stopped", null);
  }

  status(): NoticesStatus {
    return this.current;
  }

  lastError(): string | null {
    return this.error;
  }

  private signChannel(socketId: string, channel: string): Promise<string> {
    const path = this.deps.descriptor?.auth_endpoint ?? "/api/broadcasting/auth";
    return apiRequest<{ auth?: string }>({
      method: "POST",
      path,
      body: { socket_id: socketId, channel_name: channel },
      timeoutMs: 8000,
    }).then((response) => {
      const auth = response.body?.auth;
      if (typeof auth !== "string" || !auth) throw new Error("The notice channel was not signed.");
      return auth;
    });
  }

  private open(): void {
    const url = socketUrl(this.deps.descriptor as RealtimeDescriptor);
    this.setStatus("connecting", null);

    let socket: SocketLike;
    try {
      socket = this.openSocket(url);
    } catch (error) {
      this.fatal = true;
      this.setStatus("unavailable", (error as Error)?.message ?? "This host cannot open a WebSocket.");
      return;
    }

    this.socket = socket;
    socket.onmessage = (event) => this.read(event.data);
    socket.onclose = () => this.closed();
    socket.onerror = () => this.closed();
  }

  private read(raw: string): void {
    let frame: { event?: string; channel?: string; data?: unknown };
    try {
      frame = JSON.parse(raw);
    } catch {
      return;
    }

    const descriptor = this.deps.descriptor as RealtimeDescriptor;
    const socket = this.socket;

    if (frame.event === "pusher:connection_established") {
      const socketId = socketIdFrom(frame.data);
      if (socketId) void this.join(socketId);
      return;
    }

    // Reverb expects a pong; without it the link is cut at the activity timeout.
    if (frame.event === "pusher:ping") {
      socket?.send(JSON.stringify({ event: "pusher:pong" }));
      return;
    }

    if (frame.event === "pusher:subscription_error") {
      this.fatal = true;
      this.closeSocket();
      this.setStatus("unavailable", "The store's notice channel refused this counter.");
      return;
    }

    if (frame.channel !== descriptor.channel || frame.event !== descriptor.event) return;

    const notice = noticeFrom(frame.data);
    if (!notice) return;

    this.cache.dropNotice(notice);
    this.onNotice?.(notice);
  }

  private async join(socketId: string): Promise<void> {
    const descriptor = this.deps.descriptor as RealtimeDescriptor;
    const socket = this.socket;
    if (!socket) return;

    let auth: string;
    try {
      auth = await this.authorize(socketId, descriptor.channel);
    } catch (error) {
      const reason = (error as Error)?.message ?? "The notice channel could not be signed.";
      const status = (error as { status?: number } | null)?.status;
      // A door the server closed on purpose will not open on the second knock.
      if (status === 401 || status === 403) {
        this.fatal = true;
        this.closeSocket();
        this.setStatus("unavailable", reason);
        return;
      }
      this.fatal = false;
      this.closeSocket();
      this.setStatus("retrying", reason);
      this.planRetry();
      return;
    }

    if (this.socket !== socket || this.stopped) return;

    socket.send(JSON.stringify({ event: "pusher:subscribe", data: { auth, channel: descriptor.channel } }));
    this.attempt = 0;
    this.joined = true;
    this.setStatus("listening", null);
  }

  private closed(): void {
    if (!this.socket || this.stopped || this.fatal) return;
    this.closeSocket();

    // Whatever happened during the gap is unknown, so nothing held is safe to serve.
    if (this.joined) this.cache.clear();
    this.joined = false;

    this.setStatus("retrying", "The notice channel closed; the till will rejoin it.");
    this.planRetry();
  }

  private planRetry(): void {
    if (this.handle !== null) return;
    const delay = connectionRetryDelay(this.attempt, this.random);
    this.attempt += 1;
    this.handle = this.schedule(() => {
      this.handle = null;
      if (!this.stopped && !this.fatal) this.open();
    }, delay);
  }

  private clearTimer(): void {
    if (this.handle !== null) {
      this.cancel(this.handle);
      this.handle = null;
    }
  }

  private closeSocket(): void {
    const socket = this.socket;
    this.socket = null;
    if (!socket) return;
    socket.onmessage = null;
    socket.onclose = null;
    socket.onerror = null;
    try {
      socket.close();
    } catch {
      // A socket that will not close is not worth an error the operator cannot act on.
    }
  }

  private setStatus(status: NoticesStatus, error: string | null): void {
    if (this.current === status && (error === null || this.error === error)) return;
    this.current = status;
    if (error !== null || status === "listening") this.error = error;
    this.onStatus?.(status, this.error);
  }
}

function socketIdFrom(data: unknown): string | null {
  let payload: unknown = data;
  if (typeof payload === "string") {
    try {
      payload = JSON.parse(payload);
    } catch {
      return null;
    }
  }
  const socketId = (payload as { socket_id?: unknown } | null)?.socket_id;
  return typeof socketId === "string" ? socketId : null;
}
