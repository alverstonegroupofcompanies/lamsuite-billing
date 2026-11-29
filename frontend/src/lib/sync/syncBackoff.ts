/**
 * SYNC-005 / T8.3: one jittered retry for a throttled sync call. Jitter keeps a
 * fleet from retrying together; a second 429 is passed back so the caller fails
 * the run and the normal trigger spacing takes over.
 */
const DEFAULT_RETRY_MS = 5000;
const JITTER = 0.2;

export function retryDelayMs(
  retryAfter: string | null | undefined,
  random: () => number = Math.random,
): number {
  const seconds = Number(retryAfter);
  const base = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : DEFAULT_RETRY_MS;
  const offset = (random() * 2 - 1) * JITTER;
  return Math.round(Math.max(250, base * (1 + offset)));
}

export interface SyncRetryOptions {
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

export async function fetchWithSyncRetry(
  url: string,
  init: RequestInit,
  options: SyncRetryOptions = {},
): Promise<Response> {
  const fetchFn = options.fetchFn ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  const first = await fetchFn(url, init);
  if (first.status !== 429) return first;

  await sleep(retryDelayMs(first.headers.get("Retry-After"), options.random));
  return fetchFn(url, init);
}