/**
 * In-process "a match just finished" signal. Lets services that keep their own
 * per-match memory (the Quick Play queue) drop it without the repositories
 * importing those services. Listeners must not throw.
 */
type Listener = (matchId: string) => void;
const listeners = new Set<Listener>();

export function onMatchFinished(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function emitMatchFinished(matchId: string): void {
  for (const listener of listeners) {
    try {
      listener(matchId);
    } catch {
      // A listener's failure must not break the finish path.
    }
  }
}
