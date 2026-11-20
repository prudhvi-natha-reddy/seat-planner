/**
 * Generated "poster art" for events (we have no images). Deterministic: the same title always gets the
 * same poster, so cards do not reshuffle between visits. Kept pure for unit tests.
 */
const SCHEMES = [
  { bg: "#e5432b", shape: "#edb230", text: "#16130f", sub: "#16130f" },
  { bg: "#16130f", shape: "#e5432b", text: "#f3ecdf", sub: "#edb230" },
  { bg: "#edb230", shape: "#e5432b", text: "#16130f", sub: "#16130f" },
  { bg: "#2f6b4f", shape: "#edb230", text: "#f3ecdf", sub: "#f7dc93" },
  { bg: "#e6dac5", shape: "#e5432b", text: "#16130f", sub: "#4a443c" },
];
export const SHAPES = ["sun", "rays", "rings", "corner"];

/** FNV-1a: tiny, fast, well-spread 32-bit string hash. */
export function hashString(s) {
  let h = 2166136261;
  for (const ch of s) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function posterFor(seed) {
  const h = hashString(seed);
  return { scheme: SCHEMES[h % SCHEMES.length], shape: SHAPES[(h >>> 8) % SHAPES.length] };
}

/** Greedy word wrap into at most `maxLines` uppercase lines of roughly `maxChars`. */
export function wrapTitle(title, maxChars = 11, maxLines = 4) {
  const words = title.toUpperCase().split(/\s+/).filter(Boolean);
  const lines = [];
  let line = "";
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (next.length <= maxChars || !line) line = next;
    else {
      lines.push(line);
      line = w;
    }
  }
  if (line) lines.push(line);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  kept[maxLines - 1] = `${kept[maxLines - 1]}…`;
  return kept;
}
