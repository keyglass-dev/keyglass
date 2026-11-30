import { useCallback, useEffect, useState } from "react";
import { type TapDanceEntry, vialGetTapDance, vialReadTapDances, vialSetTapDance } from "../../api/vialProtocol";

export interface TapDancesState {
  status: "idle" | "loading" | "ready" | "error";
  entries: TapDanceEntry[];
  error?: string;
}

/** The firmware's tap-dance entries; `save` writes one entry and keeps what the keyboard reads back. */
export function useTapDances(connected: boolean | null) {
  const [state, setState] = useState<TapDancesState>({ status: "idle", entries: [] });

  const reload = useCallback(async () => {
    setState((s) => ({ ...s, status: "loading", error: undefined }));
    try {
      const entries = await vialReadTapDances();
      setState({ status: "ready", entries });
    } catch (err) {
      setState({ status: "error", entries: [], error: err instanceof Error ? err.message : String(err) });
    }
  }, []);

  useEffect(() => {
    if (connected) void reload();
  }, [connected, reload]);

  const save = useCallback(async (index: number, entry: TapDanceEntry): Promise<TapDanceEntry> => {
    await vialSetTapDance(index, entry);
    const back = await vialGetTapDance(index);
    setState((s) => {
      const entries = [...s.entries];
      entries[index] = back;
      return { ...s, entries };
    });
    return back;
  }, []);

  return { state, reload, save };
}
