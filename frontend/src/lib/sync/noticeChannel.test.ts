import { describe, it, expect, vi } from "vitest";
import { NoticeChannel, type Notice, type NoticeTimers } from "./noticeChannel";

function fakeTimers() {
  const scheduled: Array<{ fn: () => void; ms: number; handle: number }> = [];
  let next = 1;
  const timers: NoticeTimers = {
    setTimeout: (fn, ms) => {
      const handle = next++;
      scheduled.push({ fn, ms, handle });
      return handle;
    },
    clearTimeout: (handle) => {
      const at = scheduled.findIndex((s) => s.handle === handle);
      if (at >= 0) scheduled.splice(at, 1);
    },
  };
  return { timers, scheduled };
}

const notice = (seq: number, epoch = 1): Notice => ({ seq, epoch });

describe("Notice channel (SYNC-110 / T6.1)", () => {
  it("sets a baseline without announcing, then announces a moved sequence once", async () => {
    const onNotice = vi.fn();
    const fetchNotice = vi
      .fn()
      .mockResolvedValueOnce(notice(10))
      .mockResolvedValueOnce(notice(10))
      .mockResolvedValueOnce(notice(11))
      .mockResolvedValueOnce(notice(11));

    const channel = new NoticeChannel({ fetchNotice, onNotice });

    expect(await channel.pollOnce()).toBe(false);
    expect(await channel.pollOnce()).toBe(false);
    expect(await channel.pollOnce()).toBe(true);
    expect(await channel.pollOnce()).toBe(false);
    expect(onNotice).toHaveBeenCalledTimes(1);
  });

  it("treats an epoch change as a change even with the same sequence", async () => {
    const onNotice = vi.fn();
    const fetchNotice = vi
      .fn()
      .mockResolvedValueOnce(notice(10, 1))
      .mockResolvedValueOnce(notice(10, 2));

    const channel = new NoticeChannel({ fetchNotice, onNotice });

    await channel.pollOnce();
    expect(await channel.pollOnce()).toBe(true);
    expect(onNotice).toHaveBeenCalledTimes(1);
  });

  it("shares one request between concurrent polls", async () => {
    let release!: (value: Notice) => void;
    const fetchNotice = vi.fn().mockImplementation(
      () => new Promise<Notice>((resolve) => (release = resolve))
    );
    const channel = new NoticeChannel({ fetchNotice, onNotice: vi.fn() });

    const first = channel.pollOnce();
    const second = channel.pollOnce();
    release(notice(1));

    await Promise.all([first, second]);
    expect(fetchNotice).toHaveBeenCalledTimes(1);
  });

  it("jitters the next poll so idle counters do not wake together", () => {
    const deps = { fetchNotice: vi.fn(), onNotice: vi.fn() };

    expect(new NoticeChannel({ ...deps, random: () => 0 }, { baseMs: 15_000, jitter: 0.25 }).nextDelayMs()).toBe(11_250);
    expect(new NoticeChannel({ ...deps, random: () => 0.5 }, { baseMs: 15_000, jitter: 0.25 }).nextDelayMs()).toBe(15_000);
    expect(new NoticeChannel({ ...deps, random: () => 1 }, { baseMs: 15_000, jitter: 0.25 }).nextDelayMs()).toBe(18_750);
  });

  it("long-polls with the wait it was configured for, then checks again promptly", async () => {
    const { timers, scheduled } = fakeTimers();
    const fetchNotice = vi.fn().mockResolvedValue(notice(3));
    const channel = new NoticeChannel(
      { fetchNotice, onNotice: vi.fn(), timers },
      { longPollSeconds: 20 }
    );

    channel.start();
    await vi.waitFor(() => expect(fetchNotice).toHaveBeenCalledTimes(1));

    expect(fetchNotice.mock.calls[0][1]).toBe(20);
    await vi.waitFor(() => expect(scheduled.length).toBeGreaterThan(0));
    expect(scheduled[0].ms).toBe(250);

    channel.stop();
  });

  it("stops scheduling once stopped", async () => {
    const { timers, scheduled } = fakeTimers();
    const fetchNotice = vi.fn().mockResolvedValue(notice(1));
    const channel = new NoticeChannel({ fetchNotice, onNotice: vi.fn(), timers }, { baseMs: 5_000 });

    channel.start();
    await vi.waitFor(() => expect(scheduled).toHaveLength(1));
    channel.stop();

    expect(scheduled).toHaveLength(0);
    const before = fetchNotice.mock.calls.length;
    await Promise.resolve();
    expect(fetchNotice.mock.calls.length).toBe(before);
  });
});