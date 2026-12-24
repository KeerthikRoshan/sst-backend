/**
 * Deterministic Indian Standard Time (Asia/Kolkata, fixed UTC+05:30, no DST) utilities.
 * Never reads machine-local OS timezone offsets.
 */

const IST_OFFSET_MINUTES = 330; // +05:30
const IST_OFFSET_MS = IST_OFFSET_MINUTES * 60 * 1000;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

const DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const SQL_DATETIME_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(?:Z|[+-]\d{2}:?\d{2})?$/;

const pad2 = (n) => String(n).padStart(2, '0');
const pad3 = (n) => String(n).padStart(3, '0');

/**
 * Validate strict YYYY-MM-DD calendar date without silent rollover (e.g. rejects 2026-02-30).
 *
 * @param {string} dateStr
 * @returns {{ year: number, month: number, day: number, normalized: string }}
 */
const parseStrictIstDate = (dateStr) => {
  if (typeof dateStr !== 'string') {
    throw new TypeError('IST date must be a string in YYYY-MM-DD format.');
  }

  const trimmed = dateStr.trim();
  const match = DATE_ONLY_REGEX.exec(trimmed);
  if (!match) {
    throw new RangeError(`Invalid IST date format "${dateStr}". Expected YYYY-MM-DD.`);
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  if (month < 1 || month > 12 || day < 1 || day > 31) {
    throw new RangeError(`Invalid IST calendar date "${dateStr}".`);
  }

  const probe = new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    throw new RangeError(`Non-existent IST calendar date "${dateStr}".`);
  }

  return {
    year,
    month,
    day,
    normalized: `${match[1]}-${match[2]}-${match[3]}`
  };
};

/**
 * Format a UTC epoch timestamp (ms) into MariaDB UTC DATETIME strings.
 *
 * @param {number} utcMs
 * @returns {{ iso: string, sql: string, sqlMillis: string }}
 */
const formatUtcTimestamp = (utcMs) => {
  const d = new Date(utcMs);
  const y = d.getUTCFullYear();
  const m = pad2(d.getUTCMonth() + 1);
  const day = pad2(d.getUTCDate());
  const hh = pad2(d.getUTCHours());
  const mm = pad2(d.getUTCMinutes());
  const ss = pad2(d.getUTCSeconds());
  const ms = pad3(d.getUTCMilliseconds());

  return {
    iso: d.toISOString(),
    sql: `${y}-${m}-${day} ${hh}:${mm}:${ss}`,
    sqlMillis: `${y}-${m}-${day} ${hh}:${mm}:${ss}.${ms}`
  };
};

/**
 * Convert an IST calendar date string (or inclusive IST range [fromDate, toDate])
 * into a half-open UTC interval [startUtc, endUtcExclusive).
 *
 * Example for '2026-12-24' (single IST day):
 *   startUtcIso        = '2026-12-23T18:30:00.000Z'
 *   endUtcExclusiveIso = '2026-12-24T18:30:00.000Z'
 *
 * @param {string} fromIstDate
 * @param {string} [toIstDate=fromIstDate]
 */
const istDateToUtcRange = (fromIstDate, toIstDate = fromIstDate) => {
  const startParts = parseStrictIstDate(fromIstDate);
  const endParts = parseStrictIstDate(toIstDate);

  const startIstMidnightAsUtcMs = Date.UTC(
    startParts.year,
    startParts.month - 1,
    startParts.day,
    0,
    0,
    0,
    0
  );
  const endExclusiveIstMidnightAsUtcMs = Date.UTC(
    endParts.year,
    endParts.month - 1,
    endParts.day + 1,
    0,
    0,
    0,
    0
  );

  if (endExclusiveIstMidnightAsUtcMs <= startIstMidnightAsUtcMs) {
    throw new RangeError(
      `Invalid IST date range: fromDate (${startParts.normalized}) cannot exceed toDate (${endParts.normalized}).`
    );
  }

  const startUtcMs = startIstMidnightAsUtcMs - IST_OFFSET_MS;
  const endUtcExclusiveMs = endExclusiveIstMidnightAsUtcMs - IST_OFFSET_MS;

  const startFmt = formatUtcTimestamp(startUtcMs);
  const endFmt = formatUtcTimestamp(endUtcExclusiveMs);

  return {
    fromIstDate: startParts.normalized,
    toIstDate: endParts.normalized,
    startUtcMs,
    endUtcExclusiveMs,
    startUtcIso: startFmt.iso,
    endUtcExclusiveIso: endFmt.iso,
    startUtcSql: startFmt.sql,
    endUtcExclusiveSql: endFmt.sql,
    startUtcSqlMillis: startFmt.sqlMillis,
    endUtcExclusiveSqlMillis: endFmt.sqlMillis
  };
};

/**
 * Parse a UTC Date, ISO string (Z / explicit offset), or MariaDB UTC DATETIME string
 * (from dateStrings: true on a +00:00 session) into epoch UTC milliseconds.
 *
 * @param {Date|string} utcInput
 * @returns {number}
 */
const parseUtcTimestampMs = (utcInput) => {
  if (utcInput instanceof Date) {
    const ms = utcInput.getTime();
    if (Number.isNaN(ms)) {
      throw new RangeError('Invalid Date object.');
    }
    return ms;
  }

  if (typeof utcInput !== 'string') {
    throw new TypeError('UTC timestamp must be a Date or string.');
  }

  const trimmed = utcInput.trim();

  // If explicit timezone suffix exists (Z or +HH:MM / -HH:MM), rely on strict ISO parsing
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed)) {
    const parsed = Date.parse(trimmed);
    if (Number.isNaN(parsed)) {
      throw new RangeError(`Invalid UTC ISO timestamp "${utcInput}".`);
    }
    return parsed;
  }

  // MariaDB dateStrings: true format 'YYYY-MM-DD HH:MM:SS(.ffffff)' in +00:00 UTC session
  const match = SQL_DATETIME_REGEX.exec(trimmed);
  if (!match) {
    throw new RangeError(`Invalid UTC datetime string "${utcInput}".`);
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const fracStr = (match[7] || '0').slice(0, 3).padEnd(3, '0');
  const milli = Number(fracStr);

  if (
    month < 1 || month > 12 ||
    day < 1 || day > 31 ||
    hour > 23 || minute > 59 || second > 59
  ) {
    throw new RangeError(`Out-of-range UTC datetime "${utcInput}".`);
  }

  const ms = Date.UTC(year, month - 1, day, hour, minute, second, milli);
  const check = new Date(ms);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    throw new RangeError(`Non-existent UTC calendar datetime "${utcInput}".`);
  }

  return ms;
};

/**
 * Convert a UTC timestamp to an IST (Asia/Kolkata) calendar date string YYYY-MM-DD.
 * Example: '2026-12-24T18:30:00.000Z' -> '2026-12-25'.
 *
 * @param {Date|string} utcInput
 * @returns {string}
 */
const utcToIstDateString = (utcInput) => {
  const utcMs = parseUtcTimestampMs(utcInput);
  const istWall = new Date(utcMs + IST_OFFSET_MS);
  const y = istWall.getUTCFullYear();
  const m = pad2(istWall.getUTCMonth() + 1);
  const d = pad2(istWall.getUTCDate());
  return `${y}-${m}-${d}`;
};

/**
 * Compute whole-day flock age in IST from an IST Day-0 date and a target UTC timestamp or IST date.
 *
 * @param {string} day0IstDate - YYYY-MM-DD
 * @param {string|Date} targetUtcOrIstDate
 * @returns {number}
 */
const computeDayAgeIst = (day0IstDate, targetUtcOrIstDate) => {
  const day0 = parseStrictIstDate(day0IstDate);
  const targetIstStr =
    typeof targetUtcOrIstDate === 'string' && DATE_ONLY_REGEX.test(targetUtcOrIstDate.trim())
      ? parseStrictIstDate(targetUtcOrIstDate).normalized
      : utcToIstDateString(targetUtcOrIstDate);

  const target = parseStrictIstDate(targetIstStr);

  const day0Ms = Date.UTC(day0.year, day0.month - 1, day0.day);
  const targetMs = Date.UTC(target.year, target.month - 1, target.day);

  return Math.round((targetMs - day0Ms) / MS_PER_DAY);
};

module.exports = {
  IST_OFFSET_MINUTES,
  IST_OFFSET_MS,
  parseStrictIstDate,
  istDateToUtcRange,
  parseUtcTimestampMs,
  utcToIstDateString,
  computeDayAgeIst
};
