const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  parseStrictIstDate,
  istDateToUtcRange,
  utcToIstDateString,
  computeDayAgeIst
} = require('../src/utils/istDate');

describe('istDate (Asia/Kolkata UTC+05:30) boundary & validation tests', () => {
  it('converts a single IST date into exact half-open UTC interval [18:30Z_prev, 18:30Z_curr)', () => {
    const range = istDateToUtcRange('2026-12-24');
    assert.equal(range.fromIstDate, '2026-12-24');
    assert.equal(range.toIstDate, '2026-12-24');
    assert.equal(range.startUtcIso, '2026-12-23T18:30:00.000Z');
    assert.equal(range.endUtcExclusiveIso, '2026-12-24T18:30:00.000Z');
    assert.equal(range.startUtcSql, '2026-12-23 18:30:00');
    assert.equal(range.endUtcExclusiveSql, '2026-12-24 18:30:00');
  });

  it('converts multi-day inclusive IST range cleanly across month/leap boundaries', () => {
    const leapRange = istDateToUtcRange('2024-02-28', '2024-03-01');
    assert.equal(leapRange.startUtcIso, '2024-02-27T18:30:00.000Z');
    assert.equal(leapRange.endUtcExclusiveIso, '2024-03-01T18:30:00.000Z');
  });

  it('handles UTC midnight (00:00Z) and IST midnight (18:30Z) accurately', () => {
    // 00:00:00Z = 05:30:00 IST on same calendar day
    assert.equal(utcToIstDateString('2026-12-24T00:00:00.000Z'), '2026-12-24');

    // 18:29:59.999Z = 23:59:59.999 IST on 2026-12-24
    assert.equal(utcToIstDateString('2026-12-24T18:29:59.999Z'), '2026-12-24');

    // 18:30:00.000Z = exact IST midnight starting 2026-12-25
    assert.equal(utcToIstDateString('2026-12-24T18:30:00.000Z'), '2026-12-25');

    // MariaDB dateStrings: true format in UTC session
    assert.equal(utcToIstDateString('2026-12-24 18:29:59'), '2026-12-24');
    assert.equal(utcToIstDateString('2026-12-24 18:30:00'), '2026-12-25');
  });

  it('computes IST flock age accurately across IST midnight without machine TZ bias', () => {
    assert.equal(computeDayAgeIst('2026-12-24', '2026-12-24T00:00:00.000Z'), 0);
    assert.equal(computeDayAgeIst('2026-12-24', '2026-12-24T18:29:59.999Z'), 0);
    assert.equal(computeDayAgeIst('2026-12-24', '2026-12-24T18:30:00.000Z'), 1);
    assert.equal(computeDayAgeIst('2026-12-24', '2026-12-31'), 7);
  });

  it('rejects invalid calendar dates, rollovers, wrong formats and inverted ranges', () => {
    assert.throws(() => parseStrictIstDate('2026-02-30'), RangeError);
    assert.throws(() => parseStrictIstDate('2025-02-29'), RangeError);
    assert.throws(() => parseStrictIstDate('2026-13-01'), RangeError);
    assert.throws(() => parseStrictIstDate('24-12-2026'), RangeError);
    assert.throws(() => parseStrictIstDate(null), TypeError);
    assert.throws(() => istDateToUtcRange('2026-12-25', '2026-12-24'), RangeError);
  });
});
