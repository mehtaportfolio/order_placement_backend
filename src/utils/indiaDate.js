const INDIA_UTC_OFFSET_MINUTES = 5 * 60 + 30;

export function getIndiaDateString(date = new Date()) {
  const indiaTime = new Date(date.getTime() + INDIA_UTC_OFFSET_MINUTES * 60 * 1000);
  return indiaTime.toISOString().slice(0, 10);
}
