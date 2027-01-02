// Barcode numbers. The same product is printed as UPC-A (12), EAN-13 (13), UPC-E (8, short form),
// ITF-14 (14) or stored with extra or missing leading zeros. All become one key here.

export function checkDigit(body) {
  let sum = 0;
  for (let i = body.length - 1, weight = 3; i >= 0; i--, weight = 4 - weight) {
    sum += (body.charCodeAt(i) - 48) * weight;
  }
  return String((10 - (sum % 10)) % 10);
}

export function hasValidCheckDigit(code) {
  return code.length > 1 && checkDigit(code.slice(0, -1)) === code.slice(-1);
}

/** UPC-E (8 digits with number system and check digit) to UPC-A (12), or null. */
export function expandUpcE(code) {
  if (!/^[01]\d{7}$/.test(code)) return null;
  const [s, a, b, c, d, e, last, check] = code;
  let body;
  if (last <= '2') body = `${s}${a}${b}${last}0000${c}${d}${e}`;
  else if (last === '3') body = `${s}${a}${b}${c}00000${d}${e}`;
  else if (last === '4') body = `${s}${a}${b}${c}${d}00000${e}`;
  else body = `${s}${a}${b}${c}${d}${e}0000${last}`;
  return checkDigit(body) === check ? body + check : null;
}

/**
 * Canonical form of a barcode: 13 digits, or longer when it does not fit. EAN-8 codes keep their
 * number, padded with zeros. Null when it is not a number. Codes over 14 digits (restaurant dishes
 * and scale labels in Open Food Facts) are kept as they are.
 */
export function normaliseGtin(raw) {
  let code = String(raw ?? '').replace(/[\s-]/g, '');
  if (!/^\d+$/.test(code)) return null;
  const digits = code.replace(/^0+/, '');
  if (!digits) return null;
  if (code.length === 8 && !hasValidCheckDigit(code.padStart(13, '0'))) {
    const upc = expandUpcE(code);
    if (upc) return upc.padStart(13, '0');
  }
  return digits.length > 13 ? digits : digits.padStart(13, '0');
}

/**
 * True when a scanner can read this code off a package. Longer numbers are restaurant dishes and
 * scale labels; a wrong check digit is a typing error, unless people do scan it (short shop codes).
 */
export function isScannable(key, scans = 0) {
  return /^\d{13,14}$/.test(key) && (scans > 0 || hasValidCheckDigit(key));
}
