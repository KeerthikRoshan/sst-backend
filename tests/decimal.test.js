const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  MONEY_SCALE,
  QTY_SCALE,
  ROUNDING_MODES,
  parseDecimalToScaled,
  formatScaledToDecimal,
  addDecimal,
  subtractDecimal,
  sumDecimals,
  compareDecimal,
  multiplyDecimal,
  divideDecimal
} = require('../src/utils/decimal');

describe('decimal scaled BigInt arithmetic tests', () => {
  it('avoids IEEE-754 floating point drift on DECIMAL(18,4) & DECIMAL(18,3)', () => {
    assert.equal(addDecimal('0.1', '0.2', MONEY_SCALE), '0.3000');
    assert.equal(subtractDecimal('1000.0000', '0.0001', MONEY_SCALE), '999.9999');
    assert.equal(addDecimal('12.345', '0.655', QTY_SCALE), '13.000');
    assert.equal(
      addDecimal('9999999999999.9999', '0.0001', MONEY_SCALE),
      '10000000000000.0000'
    );
  });

  it('sums collections and compares exact decimal values safely', () => {
    assert.equal(sumDecimals(['100.2500', '200.5000', '-50.7500'], MONEY_SCALE), '250.0000');
    assert.equal(compareDecimal('10.500', '10.5', QTY_SCALE), 0);
    assert.equal(compareDecimal('-0.001', '0.000', QTY_SCALE), -1);
    assert.equal(compareDecimal('25.001', '25.000', QTY_SCALE), 1);
  });

  it('executes exact multiplication & division with explicit rounding rules', () => {
    // 12.500 kg * 45.3350 / kg = 566.6875 -> scale 4 exact
    assert.equal(
      multiplyDecimal('12.500', '45.3350', {
        aScale: QTY_SCALE,
        bScale: MONEY_SCALE,
        outScale: MONEY_SCALE
      }),
      '566.6875'
    );

    // Explicit rounding modes on half-way value 1.005 * 1.0 -> 2 decimals
    assert.equal(
      multiplyDecimal('1.005', '1', {
        aScale: 3,
        bScale: 0,
        outScale: 2,
        roundingMode: ROUNDING_MODES.HALF_UP
      }),
      '1.01'
    );
    assert.equal(
      multiplyDecimal('1.005', '1', {
        aScale: 3,
        bScale: 0,
        outScale: 2,
        roundingMode: ROUNDING_MODES.HALF_EVEN
      }),
      '1.00'
    );
    assert.equal(
      divideDecimal('100.0000', '3.0000', {
        numeratorScale: MONEY_SCALE,
        denominatorScale: MONEY_SCALE,
        outScale: MONEY_SCALE,
        roundingMode: ROUNDING_MODES.HALF_UP
      }),
      '33.3333'
    );
    assert.equal(
      divideDecimal('-10.0000', '3.0000', {
        numeratorScale: MONEY_SCALE,
        denominatorScale: MONEY_SCALE,
        outScale: 2,
        roundingMode: ROUNDING_MODES.FLOOR
      }),
      '-3.34'
    );
  });

  it('rejects raw JS Number floats, excess decimals, bad formatting, overflow and divide-by-zero', () => {
    assert.throws(() => parseDecimalToScaled(0.1, MONEY_SCALE), TypeError);
    assert.throws(() => parseDecimalToScaled('1e5', MONEY_SCALE), RangeError);
    assert.throws(() => parseDecimalToScaled('1,000.00', MONEY_SCALE), RangeError);
    assert.throws(() => parseDecimalToScaled('1.23456', MONEY_SCALE), RangeError);
    assert.throws(() => parseDecimalToScaled('999999999999999.0000', MONEY_SCALE), RangeError);
    assert.throws(() => divideDecimal('10.0000', '0.0000'), RangeError);
    assert.equal(formatScaledToDecimal(-0n, MONEY_SCALE), '0.0000');
  });
});
