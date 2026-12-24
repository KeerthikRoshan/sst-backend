/**
 * Exact scaled BigInt decimal arithmetic for financial amounts & inventory/feed/medicine/weight quantities.
 * Zero IEEE-754 floating-point math is performed anywhere in this module.
 *
 * Supports DECIMAL(18,4) (scale = 4) and DECIMAL(18,3) (scale = 3), plus general scale 0..8.
 */

const MONEY_SCALE = 4; // DECIMAL(18,4)
const QTY_SCALE = 3; // DECIMAL(18,3)
const MAX_TOTAL_DIGITS = 18;

const DECIMAL_STRING_REGEX = /^([+-])?(\d+)(?:\.(\d+))?$/;

const ROUNDING_MODES = Object.freeze({
  HALF_UP: 'HALF_UP',
  HALF_EVEN: 'HALF_EVEN',
  FLOOR: 'FLOOR',
  CEIL: 'CEIL',
  TRUNC: 'TRUNC'
});

const assertValidScale = (scale) => {
  if (!Number.isInteger(scale) || scale < 0 || scale > 8) {
    throw new RangeError(`Invalid decimal scale "${scale}". Expected integer 0..8.`);
  }
};

const pow10 = (exp) => 10n ** BigInt(exp);

const assertWithinDecimal18Bounds = (scaledInt, scale) => {
  const maxAbs = pow10(MAX_TOTAL_DIGITS) - 1n;
  const absVal = scaledInt < 0n ? -scaledInt : scaledInt;
  if (absVal > maxAbs) {
    throw new RangeError(
      `Decimal value overflows DECIMAL(${MAX_TOTAL_DIGITS},${scale}) precision.`
    );
  }
};

/**
 * Strictly parse a canonical decimal string into a scaled BigInt.
 * Rejects JS Number floats, scientific notation, NaN, commas, and excess decimal places.
 *
 * @param {string} value
 * @param {number} [scale=MONEY_SCALE]
 * @returns {bigint}
 */
const parseDecimalToScaled = (value, scale = MONEY_SCALE) => {
  assertValidScale(scale);

  if (typeof value !== 'string') {
    throw new TypeError(
      `Expected exact decimal string, received ${typeof value}. Floating-point Numbers are prohibited.`
    );
  }

  const trimmed = value.trim();
  const match = DECIMAL_STRING_REGEX.exec(trimmed);
  if (!match) {
    throw new RangeError(`Invalid decimal string "${value}".`);
  }

  const sign = match[1] === '-' ? -1n : 1n;
  const intPart = match[2];
  const fracPart = match[3] || '';

  if (fracPart.length > scale) {
    throw new RangeError(
      `Decimal string "${value}" has ${fracPart.length} fractional digits, exceeding scale ${scale}.`
    );
  }

  const paddedFrac = fracPart.padEnd(scale, '0');
  const combined = `${intPart}${paddedFrac}`.replace(/^0+/, '') || '0';
  const magnitude = BigInt(combined);
  const scaled = magnitude === 0n ? 0n : sign * magnitude;

  assertWithinDecimal18Bounds(scaled, scale);
  return scaled;
};

/**
 * Format a scaled BigInt back into a fixed-scale canonical decimal string.
 *
 * @param {bigint} scaledInt
 * @param {number} [scale=MONEY_SCALE]
 * @returns {string}
 */
const formatScaledToDecimal = (scaledInt, scale = MONEY_SCALE) => {
  assertValidScale(scale);
  if (typeof scaledInt !== 'bigint') {
    throw new TypeError('Scaled value must be a BigInt.');
  }

  if (scale === 0) {
    return scaledInt.toString();
  }

  const negative = scaledInt < 0n;
  const absStr = (negative ? -scaledInt : scaledInt).toString().padStart(scale + 1, '0');
  const splitIdx = absStr.length - scale;
  const intPart = absStr.slice(0, splitIdx);
  const fracPart = absStr.slice(splitIdx);

  return `${negative ? '-' : ''}${intPart}.${fracPart}`;
};

/**
 * Exact BigInt division of (numerator / denominator) with explicit rounding mode.
 *
 * @param {bigint} numerator
 * @param {bigint} denominator
 * @param {string} [roundingMode=ROUNDING_MODES.HALF_UP]
 * @returns {bigint}
 */
const divideBigIntRounded = (numerator, denominator, roundingMode = ROUNDING_MODES.HALF_UP) => {
  if (denominator === 0n) {
    throw new RangeError('Division by zero in decimal arithmetic.');
  }
  if (!Object.values(ROUNDING_MODES).includes(roundingMode)) {
    throw new RangeError(`Unsupported rounding mode "${roundingMode}".`);
  }

  if (numerator === 0n) return 0n;

  const isNegative = (numerator < 0n) !== (denominator < 0n);
  const absNum = numerator < 0n ? -numerator : numerator;
  const absDen = denominator < 0n ? -denominator : denominator;

  const q = absNum / absDen;
  const r = absNum % absDen;
  if (r === 0n) {
    return isNegative ? -q : q;
  }

  let increment = false;
  if (roundingMode === ROUNDING_MODES.TRUNC) {
    increment = false;
  } else if (roundingMode === ROUNDING_MODES.FLOOR) {
    increment = isNegative;
  } else if (roundingMode === ROUNDING_MODES.CEIL) {
    increment = !isNegative;
  } else {
    const twiceRem = r * 2n;
    if (twiceRem > absDen) {
      increment = true;
    } else if (twiceRem === absDen) {
      if (roundingMode === ROUNDING_MODES.HALF_UP) {
        increment = true;
      } else if (roundingMode === ROUNDING_MODES.HALF_EVEN) {
        increment = q % 2n === 1n;
      }
    }
  }

  const roundedMag = increment ? q + 1n : q;
  return isNegative && roundedMag !== 0n ? -roundedMag : roundedMag;
};

const addDecimal = (a, b, scale = MONEY_SCALE) => {
  const sum = parseDecimalToScaled(a, scale) + parseDecimalToScaled(b, scale);
  assertWithinDecimal18Bounds(sum, scale);
  return formatScaledToDecimal(sum, scale);
};

const subtractDecimal = (a, b, scale = MONEY_SCALE) => {
  const diff = parseDecimalToScaled(a, scale) - parseDecimalToScaled(b, scale);
  assertWithinDecimal18Bounds(diff, scale);
  return formatScaledToDecimal(diff, scale);
};

const sumDecimals = (values, scale = MONEY_SCALE) => {
  if (!Array.isArray(values)) {
    throw new TypeError('sumDecimals expects an array of decimal strings.');
  }
  let total = 0n;
  for (const val of values) {
    total += parseDecimalToScaled(val, scale);
  }
  assertWithinDecimal18Bounds(total, scale);
  return formatScaledToDecimal(total, scale);
};

const compareDecimal = (a, b, scale = MONEY_SCALE) => {
  const left = parseDecimalToScaled(a, scale);
  const right = parseDecimalToScaled(b, scale);
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
};

/**
 * Exact multiplication (a * b) rounded explicitly into outScale.
 */
const multiplyDecimal = (
  a,
  b,
  {
    aScale = MONEY_SCALE,
    bScale = MONEY_SCALE,
    outScale = MONEY_SCALE,
    roundingMode = ROUNDING_MODES.HALF_UP
  } = {}
) => {
  assertValidScale(aScale);
  assertValidScale(bScale);
  assertValidScale(outScale);

  const left = parseDecimalToScaled(a, aScale);
  const right = parseDecimalToScaled(b, bScale);
  const product = left * right; // scaled by (aScale + bScale)
  const inScale = aScale + bScale;

  let resultScaled;
  if (inScale === outScale) {
    resultScaled = product;
  } else if (inScale < outScale) {
    resultScaled = product * pow10(outScale - inScale);
  } else {
    resultScaled = divideBigIntRounded(product, pow10(inScale - outScale), roundingMode);
  }

  assertWithinDecimal18Bounds(resultScaled, outScale);
  return formatScaledToDecimal(resultScaled, outScale);
};

/**
 * Exact division (numerator / denominator) rounded explicitly into outScale.
 */
const divideDecimal = (
  numerator,
  denominator,
  {
    numeratorScale = MONEY_SCALE,
    denominatorScale = MONEY_SCALE,
    outScale = MONEY_SCALE,
    roundingMode = ROUNDING_MODES.HALF_UP
  } = {}
) => {
  assertValidScale(numeratorScale);
  assertValidScale(denominatorScale);
  assertValidScale(outScale);

  const num = parseDecimalToScaled(numerator, numeratorScale);
  const den = parseDecimalToScaled(denominator, denominatorScale);
  if (den === 0n) {
    throw new RangeError('Division by zero in decimal division.');
  }

  // Value ratio = (num / 10^numScale) / (den / 10^denScale)
  // Target scaled integer = ratio * 10^outScale = (num * 10^(outScale + denScale)) / (den * 10^numScale)
  const power = outScale + denominatorScale - numeratorScale;
  let scaledNumerator = num;
  let scaledDenominator = den;

  if (power >= 0) {
    scaledNumerator = num * pow10(power);
  } else {
    scaledDenominator = den * pow10(-power);
  }

  const resultScaled = divideBigIntRounded(scaledNumerator, scaledDenominator, roundingMode);
  assertWithinDecimal18Bounds(resultScaled, outScale);
  return formatScaledToDecimal(resultScaled, outScale);
};

module.exports = {
  MONEY_SCALE,
  QTY_SCALE,
  MAX_TOTAL_DIGITS,
  ROUNDING_MODES,
  parseDecimalToScaled,
  formatScaledToDecimal,
  addDecimal,
  subtractDecimal,
  sumDecimals,
  compareDecimal,
  multiplyDecimal,
  divideDecimal
};
