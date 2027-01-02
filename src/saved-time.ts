// The server saves UTC as SQLite's datetime('now') does, without a timezone. Guest mode saves ISO text with one.
export function parseSavedTime(text: string | null | undefined): Date | null {
  if (!text) return null;
  const time = new Date(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text) ? `${text.replace(' ', 'T')}Z` : text);
  return Number.isNaN(time.getTime()) ? null : time;
}
