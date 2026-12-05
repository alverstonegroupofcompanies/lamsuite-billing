import { beforeEach, describe, expect, it, vi } from "vitest";
import { LiveNotices, type RealtimeDescriptor, type SocketLike } from "./liveNotices";
import { MemoryCache } from "./memoryCache";

/**
 * T2.3 / ONL-012 — the till hears about a change instead of going looking for it.
 *
 * The counter's context says where to listen (`realtime`), and the only thing this
 * client may do with what it hears is make an answer wrong-for-longer feel fresh:
 * a notice drops the cached rows it names, and a gap in the link drops everything,
 * because after a disconnect the till cannot know what it missed.
 */

const DESCRIPTOR: RealtimeDescriptor = {
  host: "ws.example.test",
  port: 443,
  scheme: "https",
  key: "public-key",
  channel: "private-store.7",
  event: "notice",
  auth_endpoint: "/api/broadcasting/auth",
};

class FakeSocket implements SocketLike {
  sent: Array<Record<string, any>> = [];
  closed = false;
  onopen?: (() => void) | null = null;
  onmessage?: ((event: { data: string }) => void) | null = null;
  onclose?: (() => void) | null = null;
  onerror?: (() => void) | null = null;

  constructor(readonly url: string) {}

  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }

  close(): void {
    this.closed = true;
  }

  /** The server side of the handshake. */
  established(socketId: string): void {
    this.onopen?.();
    this.frame("pusher:connection_established", { socket_id: socketId, activity_timeout: 120 });
  }

  frame(event: string, data: unknown, channel = DESCRIPTOR.channel): void {
    this.onmessage?.({ data: JSON.stringify({ event, channel, data: typeof data === "string" ? data : JSON.stringify(data) }) });
  }

  last(event: string): Record<string, any> | undefined {
    return [...this.sent].reverse().find((frame) => frame.event === event);
  }
}

let sockets: FakeSocket[] = [];
let openSocket: ReturnType<typeof vi.fn>;
let authorize: ReturnType<typeof vi.fn>;
let scheduled: Array<{ fn: () => void; ms: number; handle: number }>;
let handleSeq: number;
let cache: MemoryCache;
let notices: Array<{ kind: string; entity: string; id: number; number: string | null; at: string }>;
let statuses: string[];

function client() {
  return new LiveNotices({
    descriptor: DESCRIPTOR,
    authorize,
    openSocket,
    cache,
    onNotice: (notice) => notices.push(notice),
    onStatus: (status) => statuses.push(status),
    schedule: (fn, ms) => {
      handleSeq += 1;
      scheduled.push({ fn, ms, handle: handleSeq });
      return handleSeq;
    },
    cancel: (handle) => {
      scheduled = scheduled.filter((item) => item.handle !== handle);
    },
    random: () => 0.5,
  });
}

function runScheduled(index = 0): void {
  const [item] = scheduled.splice(index, 1);
  item?.fn();
}

/** The subscribe frame is only sent once the socket id and the signature are in hand. */
async function settled(live: LiveNotices, status = "listening"): Promise<void> {
  await vi.waitFor(() => expect(live.status()).toBe(status));
}

beforeEach(() => {
  sockets = [];
  handleSeq = 0;
  scheduled = [];
  notices = [];
  statuses = [];
  cache = new MemoryCache();
  authorize = vi.fn(async () => "public-key:test-signature");
  openSocket = vi.fn((url: string) => {
    const socket = new FakeSocket(url);
    sockets.push(socket);
    return socket;
  });
});

describe("joining the store's channel", () => {
  it("signs the private channel with the socket id the server issued", async () => {
    const live = client();
    live.start();

    expect(openSocket).toHaveBeenCalledTimes(1);
    const socket = sockets[0];
    expect(socket.sent).toEqual([]);

    socket.established("1234.5678");
    await settled(live);

    expect(authorize).toHaveBeenCalledWith("1234.5678", "private-store.7");
    expect(socket.last("pusher:subscribe")).toEqual({
      event: "pusher:subscribe",
      data: { auth: "public-key:test-signature", channel: "private-store.7" },
    });
    expect(statuses).toEqual(["connecting", "listening"]);
  });

  it("listens at the address the counter's context gave, on the pusher protocol", async () => {
    const live = client();
    live.start();

    expect(sockets[0].url).toContain("wss://ws.example.test:443/app/public-key");
    expect(sockets[0].url).toContain("protocol=7");
  });

  it("says so when there is nothing to listen to", () => {
    const live = new LiveNotices({ descriptor: null, authorize, openSocket });
    live.start();

    expect(openSocket).not.toHaveBeenCalled();
    expect(live.status()).toBe("unavailable");
    expect(live.lastError()).toMatch(/realtime/i);
  });

  it("does not knock forever on a door the server closed", async () => {
    authorize.mockRejectedValueOnce(Object.assign(new Error("A counter may only listen to its own store."), { status: 403 }));
    const live = client();
    live.start();
    sockets[0].established("1234.5678");
    await settled(live, "unavailable");

    expect(live.status()).toBe("unavailable");
    expect(scheduled).toHaveLength(0);
  });
});

describe("what a notice does", () => {
  async function listening(): Promise<FakeSocket> {
    const live = client();
    live.start();
    const socket = sockets[0];
    socket.established("1234.5678");
    await settled(live);
    return socket;
  }

  it("tells the till what changed, in the words the server used", async () => {
    const socket = await listening();
    socket.frame("notice", { kind: "document.committed", entity: "invoice", id: 41, number: "INV/2627/000041", at: "2026-12-05T10:00:00+05:30" });

    expect(notices).toEqual([
      { kind: "document.committed", entity: "invoice", id: 41, number: "INV/2627/000041", at: "2026-12-05T10:00:00+05:30" },
    ]);
  });

  it("drops the cached rows it names, and keeps the rest", async () => {
    cache.prime("stock:batch:12", "10 strips", { tags: ["stock", "batch"] });
    cache.prime("masters:party", "parties", { tags: ["masters", "party"] });
    const socket = await listening();

    socket.frame("notice", { kind: "stock.changed", entity: "batch", id: 12, number: null, at: "2026-12-05T10:00:00+05:30" });

    expect(cache.peek("stock:batch:12")).toBeUndefined();
    expect(cache.peek("masters:party")).toBe("parties");
  });

  it("ignores a frame from another channel or a protocol event", async () => {
    const socket = await listening();

    socket.frame("notice", { kind: "master.changed", entity: "product", id: 3, number: null, at: "x" }, "private-store.8");
    socket.frame("pusher:subscription_succeeded", {});

    expect(notices).toEqual([]);
  });

  it("keeps the link the server expects alive", async () => {
    const socket = await listening();
    socket.frame("pusher:ping", {});

    expect(socket.last("pusher:pong")).toEqual({ event: "pusher:pong" });
  });
});

describe("when the link drops", () => {
  it("rejoins on a new socket, and forgets everything it was holding", async () => {
    cache.prime("masters:product", "store 7 products", { tags: ["masters", "product"] });
    const live = client();
    live.start();
    sockets[0].established("1234.5678");
    await settled(live);

    sockets[0].onclose?.();
    expect(live.status()).toBe("retrying");
    expect(cache.size()).toBe(0);

    runScheduled();
    expect(openSocket).toHaveBeenCalledTimes(2);
    sockets[1].established("9999.1");
    await settled(live);
    expect(authorize).toHaveBeenLastCalledWith("9999.1", "private-store.7");
    expect(live.status()).toBe("listening");
  });

  it("waits longer each time the link fails, up to the ladder's ceiling", async () => {
    const live = client();
    live.start();

    const waits: number[] = [];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const [pending] = scheduled.splice(0, 1);
      if (pending) {
        waits.push(pending.ms);
        pending.fn();
      }
      sockets[sockets.length - 1].onclose?.();
    }

    expect(waits).toEqual([1000, 2000, 4000, 8000, 16000]);
    expect(scheduled.map((item) => item.ms)).toEqual([30000]);
    expect(openSocket).toHaveBeenCalledTimes(6);
  });

  it("stops when the till is told to stop, and does not come back", async () => {
    const live = client();
    live.start();
    sockets[0].established("1234.5678");
    await settled(live);
    live.stop();
    expect(sockets[0].closed).toBe(true);
    expect(live.status()).toBe("stopped");

    sockets[0].onclose?.();
    expect(scheduled).toHaveLength(0);
    expect(openSocket).toHaveBeenCalledTimes(1);
  });
});
