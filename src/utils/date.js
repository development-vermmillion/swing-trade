const MONTHS = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
};

const istFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/**
 * Convert a Date or epoch-seconds timestamp to IST YYYY-MM-DD.
 */
export function toIstIsoDate(input = new Date()) {
  const date = typeof input === 'number' ? new Date(input * 1000) : input;
  return istFormatter.format(date);
}

/**
 * Format ISO YYYY-MM-DD to NSE archive DDMMYYYY.
 */
export function isoToDdmmyyyy(isoDate) {
  const [yyyy, mm, dd] = isoDate.split('-');
  return `${dd}${mm}${yyyy}`;
}

/**
 * Parse NSE date strings like "11-Dec-2026" or "11-12-2026" into ISO YYYY-MM-DD.
 */
export function parseNseDate(raw) {
  const s = String(raw || '').trim();
  const parts = s.split(/[-/]/);
  if (parts.length !== 3) return null;

  const [ddRaw, mmRaw, yyyyRaw] = parts;
  const dd = ddRaw.padStart(2, '0');
  const yyyy = yyyyRaw.length === 2 ? `20${yyyyRaw}` : yyyyRaw;

  const mmLower = mmRaw.toLowerCase();
  const mm = MONTHS[mmLower] ?? (/^\d{1,2}$/.test(mmRaw) ? mmRaw.padStart(2, '0') : null);
  if (!mm) return null;

  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Subtract N calendar days from an ISO YYYY-MM-DD date string.
 */
export function addDaysIso(isoDate, deltaDays) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

/**
 * Return true if ISO date falls on Saturday (6) or Sunday (0).
 */
export function isWeekendIso(isoDate) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const day = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return day === 0 || day === 6;
}

/**
 * Generate candidate weekday ISO dates walking backwards from startIso.
 */
export function getRecentWeekdays(count, startIso = toIstIsoDate()) {
  const dates = [];
  let cursor = startIso;
  while (dates.length < count) {
    if (!isWeekendIso(cursor)) {
      dates.push(cursor);
    }
    cursor = addDaysIso(cursor, -1);
  }
  return dates;
}


const istTimeFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/**
 * Return the IST wall-clock time as "HH:MM" for a Date (defaults to now).
 */
export function toIstHhmm(input = new Date()) {
  return istTimeFormatter.format(input);
}

/**
 * True when a bar dated `isoDate` may still be an unfinished, intraday session:
 * it is dated today (IST) and the market close time has not yet passed.
 */
export function isSessionIncomplete(isoDate, marketCloseIst = '15:45', now = new Date()) {
  if (isoDate !== toIstIsoDate(now)) return false;
  return toIstHhmm(now) < marketCloseIst;
}
