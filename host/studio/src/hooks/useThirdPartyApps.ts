import { useCallback, useEffect, useState } from "react";
import type { Registrations, ThirdPartyClient } from "../api/thirdParty";

const POLL_MS = 3000;

/** Apps that ask for, have or were refused access. An app that asks waits for an answer, so the list stays fresh. */
export function useThirdPartyApps(client: ThirdPartyClient) {
  const [apps, setApps] = useState<Registrations | null>(null);
  const refresh = useCallback(async () => {
    try {
      const next = await client.getRegistrations();
      setApps((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    } catch {
      setApps(null);
    }
  }, [client]);
  useEffect(() => {
    void refresh();
    const id = window.setInterval(() => void refresh(), POLL_MS);
    return () => window.clearInterval(id);
  }, [refresh]);
  return { apps, refresh };
}
