/** YYYY-MM-DD on this computer's calendar. `toISOString` alone gives the UTC day. */
export const localDate = (d: Date = new Date()): string =>
  new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
