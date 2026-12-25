const crypto = require('crypto');

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const TOTP_STEP_SECONDS = 30;
const TOTP_DIGITS = 6;

const base32Encode = (buffer) => {
  let bits = 0;
  let value = 0;
  let output = '';

  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
};

const base32Decode = (base32Str) => {
  const clean = String(base32Str || '')
    .toUpperCase()
    .replace(/=+$/, '')
    .replace(/\s+/g, '');

  let bits = 0;
  let value = 0;
  const bytes = [];

  for (const char of clean) {
    const idx = BASE32_ALPHABET.indexOf(char);
    if (idx === -1) {
      throw new Error('Invalid Base32 TOTP secret.');
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
};

const generateTotpSecretBase32 = () => base32Encode(crypto.randomBytes(20));

const buildOtpAuthUri = ({ issuer = 'SST Poultry Farms', accountName, secretBase32 }) => {
  const safeIssuer = encodeURIComponent(issuer);
  const safeAccount = encodeURIComponent(accountName);
  return `otpauth://totp/${safeIssuer}:${safeAccount}?secret=${secretBase32}&issuer=${safeIssuer}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_STEP_SECONDS}`;
};

const generateTotpForStep = (secretBase32, counterStep) => {
  const key = base32Decode(secretBase32);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counterStep), 0);

  const hmac = crypto.createHmac('sha1', key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binaryCode =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  const otp = binaryCode % 10 ** TOTP_DIGITS;
  return String(otp).padStart(TOTP_DIGITS, '0');
};

const generateTotpCode = (secretBase32, nowMs = Date.now()) => {
  const step = Math.floor(nowMs / 1000 / TOTP_STEP_SECONDS);
  return generateTotpForStep(secretBase32, step);
};

/**
 * Verify 6-digit TOTP code across +/- windowSteps while blocking replay of any
 * code whose matched step is <= lastAcceptedStep.
 */
const verifyTotpCode = (
  secretBase32,
  candidateCode,
  { windowSteps = 1, lastAcceptedStep = null, nowMs = Date.now() } = {}
) => {
  const code = String(candidateCode || '').trim();
  if (!/^\d{6}$/.test(code)) {
    return { valid: false, reason: 'INVALID_FORMAT', matchedStep: null };
  }

  const currentStep = Math.floor(nowMs / 1000 / TOTP_STEP_SECONDS);
  const codeBuf = Buffer.from(code, 'utf8');

  for (let offset = -windowSteps; offset <= windowSteps; offset += 1) {
    const testStep = currentStep + offset;
    if (testStep < 0) continue;

    const expected = generateTotpForStep(secretBase32, testStep);
    const expectedBuf = Buffer.from(expected, 'utf8');
    if (crypto.timingSafeEqual(codeBuf, expectedBuf)) {
      if (lastAcceptedStep !== null && lastAcceptedStep !== undefined && testStep <= Number(lastAcceptedStep)) {
        return { valid: false, reason: 'REPLAY_DETECTED', matchedStep: testStep };
      }
      return { valid: true, reason: 'VERIFIED', matchedStep: testStep };
    }
  }

  return { valid: false, reason: 'CODE_MISMATCH', matchedStep: null };
};

module.exports = {
  TOTP_STEP_SECONDS,
  TOTP_DIGITS,
  base32Encode,
  base32Decode,
  generateTotpSecretBase32,
  buildOtpAuthUri,
  generateTotpCode,
  verifyTotpCode
};
