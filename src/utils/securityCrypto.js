const crypto = require('crypto');
const bcrypt = require('bcrypt');

const BCRYPT_ROUNDS = 10;
const SENSITIVE_AUDIT_KEYS =
  /^(password|newpassword|confirmpassword|temporarypassword|token|accesstoken|refreshtoken|resettoken|secret|totp|code|setup|setupproof|approvaltoken|authorization|encrypted.*)$/i;

const getEncryptionKeyBuffer = () => {
  const hexKey = (process.env.TOTP_ENCRYPTION_KEY || '').trim();
  if (!/^[0-9a-f]{64}$/i.test(hexKey)) {
    throw new Error(
      'TOTP_ENCRYPTION_KEY must be configured as a 64-character hex string (32 bytes).'
    );
  }
  return Buffer.from(hexKey, 'hex');
};

const generateOpaqueToken = (prefix) =>
  `${prefix}_${crypto.randomBytes(32).toString('hex')}`;

const sha256Hex = (value) =>
  crypto.createHash('sha256').update(String(value), 'utf8').digest('hex');

const hashPassword = async (plainPassword) => {
  return bcrypt.hash(String(plainPassword), BCRYPT_ROUNDS);
};

const verifyPassword = async (plainPassword, hash) => {
  if (typeof plainPassword !== 'string' || typeof hash !== 'string' || !hash) {
    return false;
  }
  return bcrypt.compare(plainPassword, hash);
};

const decryptSecretWithKey = (cipherText, keyBuffer) => {
  const parts = String(cipherText || '').split(':');
  if (parts.length !== 3) {
    throw new Error('Malformed encrypted secret envelope.');
  }
  const [ivHex, tagHex, dataHex] = parts;
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    keyBuffer,
    Buffer.from(ivHex, 'hex')
  );
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataHex, 'hex')),
    decipher.final()
  ]);
  return decrypted.toString('utf8');
};

const encryptSecretWithKey = (plaintext, keyBuffer) => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuffer, iv);
  const encrypted = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
};

const deriveScopedKey = (purpose) => {
  const masterKey = getEncryptionKeyBuffer();
  return Buffer.from(
    crypto.hkdfSync('sha256', masterKey, Buffer.alloc(0), Buffer.from(String(purpose), 'utf8'), 32)
  );
};

/**
 * Encrypt sensitive short secrets (TOTP seed or one-time temp credential) using AES-256-GCM.
 */
const encryptSecret = (plaintext) => encryptSecretWithKey(plaintext, getEncryptionKeyBuffer());

const decryptSecret = (cipherText) => decryptSecretWithKey(cipherText, getEncryptionKeyBuffer());

/**
 * Encrypt short-lived replayable material under an HKDF domain-separated 256-bit key.
 */
const encryptScopedSecret = (plaintext, purpose) =>
  encryptSecretWithKey(plaintext, deriveScopedKey(purpose));

const decryptScopedSecret = (cipherText, purpose) =>
  decryptSecretWithKey(cipherText, deriveScopedKey(purpose));

/**
 * Strip secret fields from audit metadata before persisting.
 */
const sanitizeAuditMetadata = (value, depth = 0) => {
  if (depth > 4) return '[TRUNCATED]';
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeAuditMetadata(item, depth + 1));
  }
  const clean = {};
  for (const key of Object.keys(value)) {
    if (SENSITIVE_AUDIT_KEYS.test(key)) {
      clean[key] = '[REDACTED]';
    } else {
      clean[key] = sanitizeAuditMetadata(value[key], depth + 1);
    }
  }
  return clean;
};

module.exports = {
  generateOpaqueToken,
  sha256Hex,
  hashPassword,
  verifyPassword,
  encryptSecret,
  decryptSecret,
  encryptScopedSecret,
  decryptScopedSecret,
  sanitizeAuditMetadata
};
