export function parseTripDate(dateStr?: string): number {
  if (!dateStr) return 0;
  const parsed = Date.parse(dateStr);
  if (!Number.isNaN(parsed)) return parsed;
  const parts = dateStr.trim().split(/\s+/);
  if (parts.length === 2) {
    const timestamp = Date.parse(`${parts[0]} 1, ${parts[1]}`);
    if (!Number.isNaN(timestamp)) return timestamp;
  }
  return 0;
}

export function sortTripsByDateDesc<T extends { data: { date?: string } }>(
  trips: readonly T[]
): T[] {
  return [...trips].sort(
    (a, b) => parseTripDate(b.data.date) - parseTripDate(a.data.date)
  );
}
