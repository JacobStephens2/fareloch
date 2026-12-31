/** Expands an 8-digit UPC-E to its 12-digit UPC-A, or returns null when it is not one. */
export function expandUpcE(digits: string): string | null {
  if (!/^[01]\d{7}$/.test(digits)) return null;
  const [system, a, b, c, d, e, last, check] = digits;
  const middle = last <= '2' ? `${a}${b}${last}0000${c}${d}${e}`
    : last === '3' ? `${a}${b}${c}00000${d}${e}`
    : last === '4' ? `${a}${b}${c}${d}00000${e}`
    : `${a}${b}${c}${d}${e}0000${last}`;
  const upcA = system + middle + check;
  return checkDigit(upcA.slice(0, 11)) === check ? upcA : null;
}

export function checkDigit(body: string): string {
  let sum = 0;
  for (let i = 0; i < body.length; i++) sum += Number(body[body.length - 1 - i]) * (i % 2 ? 1 : 3);
  return String((10 - (sum % 10)) % 10);
}

/** The 8-digit UPC-E of a UPC-A that has one. */
export function compressUpcA(digits: string): string | null {
  if (!/^[01]\d{11}$/.test(digits)) return null;
  const [system, a, b, c, d, e, f, g, h, i, j, check] = digits;
  const maker = a + b + c + d + e;
  const item = f + g + h + i + j;
  let short: string | null = null;
  if (/^..[012]00$/.test(maker) && item.startsWith('00')) short = a + b + item.slice(2) + c;
  else if (maker.endsWith('00') && item.startsWith('000')) short = a + b + c + item.slice(3) + '3';
  else if (maker.endsWith('0') && item.startsWith('0000')) short = a + b + c + d + item[4] + '4';
  else if (item.startsWith('0000') && item[4] >= '5') short = maker + item[4];
  return short ? system + short + check : null;
}

/** Every number a scanned or typed code may be filed under, best first. Leading zeros never matter. */
export function barcodeNumbers(input: string): number[] {
  const digits = input.replace(/[\s-]/g, '');
  if (!/^\d{4,15}$/.test(digits)) return [];
  const numbers = [Number(digits)];
  const significant = digits.replace(/^0+/, '');
  if (digits.length === 8) {
    const long = expandUpcE(digits);
    if (long) numbers.push(Number(long));
  } else if (significant.length <= 12) {
    const short = compressUpcA(significant.padStart(12, '0'));
    if (short) numbers.push(Number(short));
  }
  // Cases and store systems put a packaging digit in front of the 13-digit code.
  if (significant.length === 14) numbers.push(Number(withCheck(significant.slice(1, 13))));
  return numbers.filter(number => number > 0);
}

function withCheck(body: string): string {
  return body + checkDigit(body);
}
