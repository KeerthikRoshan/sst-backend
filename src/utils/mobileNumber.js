/**
 * Normalize Indian 10-digit (with optional +91 / 91 / 0 prefix) or E.164 mobile numbers
 * cleanly for deterministic lookup and uniqueness enforcement.
 *
 * @param {string} raw
 * @returns {string|null} normalized mobile string or null when invalid
 */
const normalizeMobileNumber = (raw) => {
  if (typeof raw !== 'string') {
    return null;
  }
  const stripped = raw.trim().replace(/[\s\-()]/g, '');
  if (!stripped) {
    return null;
  }

  const tenDigitMatch = stripped.match(/^(?:\+91|91|0)?(\d{10})$/);
  if (tenDigitMatch) {
    return tenDigitMatch[1];
  }

  if (/^\+[1-9]\d{9,14}$/.test(stripped)) {
    return stripped;
  }

  return null;
};

module.exports = {
  normalizeMobileNumber
};
