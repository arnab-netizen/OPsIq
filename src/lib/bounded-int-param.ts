/**
 * Parse a numeric query-string parameter into a safe, bounded integer.
 *
 * Root cause this closes: `Math.min(parseInt(raw), MAX)` yields NaN for
 * non-numeric input and passes negatives through, so `take: NaN` (500) or a
 * negative `take` (reverses pagination direction) reached the database. Any
 * missing, non-integer, or non-finite value falls back to `fallback`; the
 * result is always clamped to [min, max].
 */
export function boundedIntParam(
  raw: string | null | undefined,
  opts: { fallback: number; min: number; max: number }
): number {
  const { fallback, min, max } = opts;
  const n = raw !== null && raw !== undefined && /^-?\d+$/.test(raw.trim()) ? Number.parseInt(raw.trim(), 10) : NaN;
  if (!Number.isSafeInteger(n)) return Math.min(Math.max(fallback, min), max);
  return Math.min(Math.max(n, min), max);
}
