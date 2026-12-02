import { useEffect, useState } from "react";
import type { KeyboardSetupOrigin } from "../api/v2Client";
import { v2Client } from "../api/v2Client";

const SETUP_TOPIC = "host/keyboard/sync";

interface Observation {
  connected: boolean;
  origin: KeyboardSetupOrigin | null;
  unreadable?: boolean;
}

function observation(payload: unknown): Observation | undefined {
  if (!payload || typeof payload !== "object" || !("connection" in payload)) return undefined;
  if (payload.connection === "disconnected") return { connected: false, origin: null };
  if (payload.connection === "unreadable") return { connected: true, origin: null, unreadable: true };
  if (
    payload.connection === "connected" &&
    "local_host_id" in payload &&
    typeof payload.local_host_id === "string" &&
    "conflict" in payload &&
    typeof payload.conflict === "boolean"
  ) {
    return { connected: true, origin: payload as KeyboardSetupOrigin };
  }
}

/** Observe the daemon's one retained setup status, not the editor's guess at what needs syncing. */
export function useKeyboardSetup(): Observation | null {
  const [current, setCurrent] = useState<Observation | null>(null);
  useEffect(() => {
    let active = true;
    let resume: (() => void) | undefined;
    let retry: number | undefined;
    let cursor = 0;
    let snapshotSeq = 0;

    const delay = (ms: number) =>
      new Promise<void>((resolve) => {
        resume = resolve;
        retry = window.setTimeout(resolve, ms);
      });
    const accepted = (payload: unknown, seq: number) => {
      const next = observation(payload);
      if (active && next && seq !== snapshotSeq) {
        snapshotSeq = seq;
        setCurrent(next);
      }
    };
    const loadRetained = async () => {
      const { messages } = await v2Client.getBusRetained(SETUP_TOPIC);
      const latest = messages.find((m) => m.topic === SETUP_TOPIC);
      if (latest?.seq !== undefined) accepted(latest.payload, latest.seq);
      return latest?.seq ?? 0;
    };
    const subscribe = async () => {
      let bootstrap = true;
      while (active) {
        try {
          if (bootstrap) {
            cursor = await loadRetained();
            bootstrap = false;
          }
          if (!active) return;
          const { events, latest_seq } = await v2Client.pollBusEvents(SETUP_TOPIC, cursor, 4000);
          if (!active) return;
          const latest = events.filter((event) => event.topic === SETUP_TOPIC).at(-1);
          if (latest) accepted(latest.payload, latest.seq);
          if (latest_seq < cursor) {
            // The daemon restarted and its bus sequence went back to zero.
            snapshotSeq = 0;
            setCurrent(null);
            bootstrap = true;
          } else if (!latest) {
            // Busy buses can evict events before a subscriber sees them. Recover from the
            // retained message after an idle wait; this does not run a sync check over USB.
            cursor = Math.max(latest_seq, await loadRetained());
            if (active) await delay(50);
          } else {
            cursor = latest.seq;
          }
        } catch {
          if (!active) return;
          // A connection failure isn't a keyboard observation. Drop stale truth and recover
          // from retained state after reconnecting, even if no new events are published.
          snapshotSeq = 0;
          setCurrent(null);
          bootstrap = true;
          await delay(350);
        }
      }
    };
    void subscribe();
    return () => {
      active = false;
      if (retry !== undefined) window.clearTimeout(retry);
      resume?.();
    };
  }, []);
  return current;
}
