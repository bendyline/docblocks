/** How long ago `at` was, in words. */
export function madeAgo(at: string, now: number): string {
  const minutes = Math.max(0, Math.round((now - Date.parse(at)) / 60_000));
  if (minutes < 2) return 'just now';
  if (minutes < 60) return `${minutes} minutes ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours === 1 ? 'an hour ago' : `${hours} hours ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}

/** When a document was edited: how long ago, or the day once that is weeks back. */
export function editedWhen(lastModified: string, now: number): string {
  const at = Date.parse(lastModified);
  if (now - at < 14 * 24 * 60 * 60_000) return madeAgo(lastModified, now);
  return new Intl.DateTimeFormat(undefined, {
    day: 'numeric',
    month: 'short',
    ...(new Date(at).getFullYear() !== new Date(now).getFullYear() ? { year: 'numeric' } : {}),
  }).format(at);
}
