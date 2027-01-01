import { expect, it } from 'vitest';
import { csv, dailyUsage, selectUsage, stats } from './metrics';
import type { PhotoReport, PhotoUsage } from '../../server/src/photo-contract';

const row: PhotoUsage = {
  userId: 2, time: '2027-01-02T00:00:00Z', input: 1000, output: 250, cached: 20,
  costMicros: 1200, reservedMicros: 15360, outcome: 'estimated', model: 'gpt-5.4-mini',
};
const report: PhotoReport = {
  now: row.time, adminId: 1, limits: { daily: 10, monthlyCents: 1000, warningPercent: 80 },
  accounts: [{ id: 1, email: 'admin@example.org', disabled: false }, { id: 2, email: 'other@example.org', disabled: false }],
  usage: [{ ...row, userId: 1 }, row,
    { ...row, time: '2027-01-01T23:59:59Z', costMicros: null, outcome: 'failed' }],
};

it('keeps unknown charges separate and filters inclusively by UTC date, account and administrator', () => {
  const { rows } = selectUsage(report, '', true, '', '');
  expect(stats(rows)).toEqual({ count: 2, users: 1, average: '$0.0012', cost: 1200, held: 15360 });
  expect(dailyUsage(rows)).toEqual([
    ['2027-01-01', { count: 1, usd: 0 }], ['2027-01-02', { count: 1, usd: 0.0012 }],
  ]);
  expect(selectUsage(report, '2', false, '2027-01-02', '2027-01-02').rows).toEqual([row]);
  expect(stats(report.usage).users).toBe(2);
  expect(selectUsage(report, '1', true, '', '').rows).toEqual([]);
});

it('exports only selected rows with exact microdollars and literal email text', () => {
  const data = csv([row], new Map([[2, '=name@example.org']]));
  expect(data).toContain("'=name@example.org");
  expect(data).toContain('"0.001200"');
  expect(data.split('\r\n')).toHaveLength(2);
});
