import { useEffect, useState } from "react";
import { useAuth as useClerkAuth } from "@clerk/clerk-expo";
import { useListOpenTables, getListOpenTablesQueryKey } from "@workspace/api-client-react";
import type { OpenTable } from "@workspace/api-client-react";

/**
 * Open tables, live. The `/ws?lobby=open` socket pushes the list whenever it
 * changes; a slow poll covers a dropped socket.
 */
export function useOpenTables(enabled: boolean): { tables: OpenTable[]; loading: boolean; receivedAt: number } {
  const { getToken } = useClerkAuth();
  const [pushed, setPushed] = useState<{ tables: OpenTable[]; at: number } | null>(null);
  const [wsLive, setWsLive] = useState(false);

  const { data, isLoading, dataUpdatedAt } = useListOpenTables({
    query: {
      queryKey: getListOpenTablesQueryKey(),
      enabled,
      refetchInterval: wsLive ? 15_000 : 4_000,
    },
  });

  useEffect(() => {
    if (!enabled) return;
    let mounted = true;
    let ws: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;

    async function connect() {
      const domain = process.env.EXPO_PUBLIC_DOMAIN ?? "";
      if (!domain) return;
      let token: string | null = null;
      try {
        token = await getToken();
      } catch {
        // the poll covers it
      }
      if (!mounted) return;
      ws = new WebSocket(`wss://${domain}/ws?lobby=open`, token ? [`bearer-${token}`] : undefined);
      ws.onopen = () => mounted && setWsLive(true);
      ws.onmessage = (event) => {
        if (!mounted) return;
        try {
          const msg = JSON.parse(event.data as string) as { type: string; tables?: OpenTable[] };
          if (msg.type === "open_tables" && msg.tables) setPushed({ tables: msg.tables, at: Date.now() });
        } catch {
          // ignore malformed frames
        }
      };
      ws.onclose = () => {
        if (!mounted) return;
        setWsLive(false);
        retry = setTimeout(connect, 3000);
      };
      ws.onerror = () => {
        try {
          ws?.close();
        } catch {
          // onclose retries
        }
      };
    }
    connect();
    return () => {
      mounted = false;
      setWsLive(false);
      if (retry) clearTimeout(retry);
      if (ws) {
        ws.onclose = null;
        ws.onmessage = null;
        try {
          ws.close();
        } catch {
          // already closed
        }
      }
    };
  }, [enabled]);

  // Whichever arrived last wins.
  const usePushed = pushed && pushed.at >= dataUpdatedAt;
  return {
    tables: usePushed ? pushed.tables : (data?.tables ?? pushed?.tables ?? []),
    loading: isLoading && !pushed,
    receivedAt: usePushed ? pushed.at : dataUpdatedAt,
  };
}
