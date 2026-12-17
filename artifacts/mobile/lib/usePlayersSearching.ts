import { useGetQuickPlayStatus, getGetQuickPlayStatusQueryKey } from "@workspace/api-client-react";

/**
 * How many other players are searching Quick Play right now, polled while
 * `enabled`. In-app only (no push): the Arena and AI games use it to offer
 * "a player is looking for a match - Join". Returns 0 when off or unknown.
 */
export function usePlayersSearching(enabled: boolean, intervalMs = 5000): number {
  const { data } = useGetQuickPlayStatus({
    query: {
      queryKey: getGetQuickPlayStatusQueryKey(),
      enabled,
      refetchInterval: enabled ? intervalMs : false,
      refetchIntervalInBackground: false,
      staleTime: 0,
    },
  });
  return enabled ? (data?.playersSearching ?? 0) : 0;
}
