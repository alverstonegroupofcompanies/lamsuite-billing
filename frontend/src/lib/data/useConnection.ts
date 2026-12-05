import { useEffect, useState } from "react";
import { connectionStore, type ConnectionSnapshot, type ConnectionStore } from "./connectionStore";

/**
 * ONL-002 — screens read the connection the way they read any other state:
 * subscribed, snapshot-based, and testable without a real server.
 */
export function useConnectionSnapshot(store: ConnectionStore = connectionStore): ConnectionSnapshot {
  const [snapshot, setSnapshot] = useState<ConnectionSnapshot>(() => store.get());

  useEffect(() => {
    setSnapshot(store.get());
    return store.subscribe(setSnapshot);
  }, [store]);

  return snapshot;
}

/** Only a missing server disables a server action; a slow one stays enabled. */
export function useServerActionsBlocked(store: ConnectionStore = connectionStore): boolean {
  return useConnectionSnapshot(store).state === "offline";
}
