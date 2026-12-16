/**
 * Match-log helpers.
 *
 * Log lines are written as text when an event happens. The first game state
 * can arrive before the match's player list, so a line written then names a
 * player by the first 8 characters of their user id (e.g. "686c84eb — turn 1").
 * Once the names are known, `renameShortIds` rewrites those lines.
 */

/** The parts of a log entry that can contain a player's name. */
export interface NamedLogEntry {
  text: string;
  actor?: string;
  sublines?: string[];
}

/** The placeholder the match screen uses for a player whose name is not known yet. */
export function shortId(userId: string): string {
  return userId.slice(0, 8);
}

/**
 * Replaces short-id placeholders with display names in every entry.
 * Returns the same array (and the same entry objects) when nothing changes,
 * so it is safe to use inside a React state update.
 */
export function renameShortIds<T extends NamedLogEntry>(
  entries: T[],
  names: Record<string, string>,
): T[] {
  const swaps: Array<[string, string]> = [];
  for (const [userId, name] of Object.entries(names)) {
    const short = shortId(userId);
    if (name && short && short !== name) swaps.push([short, name]);
  }
  if (swaps.length === 0) return entries;

  const fix = (s: string): string => {
    let out = s;
    for (const [short, name] of swaps) {
      if (out.includes(short)) out = out.split(short).join(name);
    }
    return out;
  };

  let changed = false;
  const next = entries.map((entry) => {
    const text = fix(entry.text);
    const actor = entry.actor === undefined ? undefined : fix(entry.actor);
    const sublines = entry.sublines?.map(fix);
    const sublinesChanged = !!sublines && sublines.some((line, i) => line !== entry.sublines![i]);
    if (text === entry.text && actor === entry.actor && !sublinesChanged) return entry;
    changed = true;
    return { ...entry, text, actor, ...(entry.sublines ? { sublines } : {}) };
  });
  return changed ? next : entries;
}
