// The domain model stores local ISO dates without timezone suffixes.
const formatter = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Astrakhan', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export function businessNow(instant = new Date()) {
  const parts = Object.fromEntries(formatter.formatToParts(instant).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}
export const businessToday = (instant = new Date()) => businessNow(instant).slice(0, 10);
