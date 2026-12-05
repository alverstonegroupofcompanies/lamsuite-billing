import type { Command, DocumentKind, DocumentPayload } from "./types";

/**
 * R2 — an action gets its key once. `crypto.randomUUID` exists in every
 * supported runtime; the fallback keeps an old WebView from filing two bills
 * under one key (or none).
 */
export function newCommandKey(): string {
  const cryptoApi = globalThis.crypto as Crypto | undefined;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }

  const bytes = new Uint8Array(16);
  cryptoApi?.getRandomValues?.(bytes);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] ^= Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function command<T extends DocumentPayload>(
  kind: DocumentKind,
  payload: T,
  key: string = newCommandKey(),
): Command<T> {
  return { key, kind, payload };
}
