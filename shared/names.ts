/** Case- and form-insensitive identity of a member name: "Émile", "émile" and "E\u0301mile" collide. */
export function memberNameKey(name: string): string {
  return name.normalize("NFKC").toLocaleLowerCase();
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** True for exactly one emoji (a single grapheme such as "🐶", "👨‍👩‍👧" or "🇹🇼"), used as a member's profile picture. */
export function isSingleEmoji(value: string): boolean {
  if (value.length === 0 || value.length > 32) return false;
  const parts = [...graphemes.segment(value)];
  return parts.length === 1 && /\p{Extended_Pictographic}|\p{Regional_Indicator}|[#*0-9]\uFE0F?\u20E3/u.test(value);
}

/** Split a typed line like "🐶 Bob" into its leading emoji (if any) and the name. */
export function splitLeadingEmoji(line: string): { emoji: string | null; name: string } {
  const trimmed = line.trim();
  const first = [...graphemes.segment(trimmed)][0]?.segment ?? "";
  if (first && isSingleEmoji(first) && !/^[#*0-9]/.test(first)) return { emoji: first, name: trimmed.slice(first.length).trim() };
  return { emoji: null, name: trimmed };
}
