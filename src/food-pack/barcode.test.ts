import { describe, expect, it } from 'vitest';
import { barcodeNumbers, checkDigit, compressUpcA, expandUpcE } from './barcode';

describe('barcode forms', () => {
  it('expands every UPC-E pattern and compresses it back', () => {
    for (const [short, long] of [['04252614', '042100005264'], ['01234531', '012300000451'], ['01234543', '012340000053'], ['01234565', '012345000065']]) {
      const checked = long.slice(0, 11) + checkDigit(long.slice(0, 11));
      const shortChecked = short.slice(0, 7) + checked[11];
      expect(expandUpcE(shortChecked)).toBe(checked);
      expect(compressUpcA(checked)).toBe(shortChecked);
    }
  });

  it('rejects an 8-digit code that is not UPC-E', () => {
    expect(expandUpcE('96385074')).toBeNull();
    expect(expandUpcE('04252610')).toBeNull();
  });

  it('treats zero-padded and spaced forms alike', () => {
    for (const form of ['28400071888', '028400071888', '0028400071888', '00028400071888', '0 28400 07188 8']) {
      expect(barcodeNumbers(form)[0]).toBe(28400071888);
    }
  });

  it('ignores what is not a barcode', () => {
    for (const text of ['', 'abc', '12', '0000000000000', '12345678901234567890']) expect(barcodeNumbers(text)).toEqual([]);
  });
});
