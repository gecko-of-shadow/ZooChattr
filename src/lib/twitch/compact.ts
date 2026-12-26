/**
 * Chat lines stay in memory for up to 48 hours, 25,000 per channel. A piece cut out of a longer string keeps all of
 * that string alive in Chrome, so an id cut out of a line from Twitch would keep the whole line, tags and all.
 */

/** Chrome copies pieces shorter than this by itself. */
const SHORTEST_SLICE = 13;
/** Distinct values remembered. Past this it starts over: only new lines then get copies of their own again. */
const MAX_SHARED = 10_000;

/** The same text, without a hold on the longer one it was cut from. */
export function ownText(text: string): string {
  return text.length < SHORTEST_SLICE ? text : (JSON.parse(JSON.stringify(text)) as string);
}

/** Remembers what `make` returned for a key, so equal values are one object in memory. */
export function sharedBy<V>(make: (key: string) => V, max = MAX_SHARED): (key: string) => V {
  const known = new Map<string, V>();
  return (key) => {
    const hit = known.get(key);
    if (hit !== undefined) return hit;
    if (known.size >= max) known.clear();
    const own = ownText(key);
    const value = make(own);
    known.set(own, value);
    return value;
  };
}

/** For text that comes back line after line (names, colours, user ids): one copy for all of them. */
export const sharedText = sharedBy((text) => text);
