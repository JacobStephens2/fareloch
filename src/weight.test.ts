import { beforeEach, expect, it } from 'vitest';
import { auth, weight } from './api';
import { setGuestMode } from './local-db';

beforeEach(() => {
  localStorage.clear();
  setGuestMode(true);
});

it('stores and updates optional waist measurements in guest mode', async () => {
  const { log } = await weight.log({ date: '2026-11-04', weightLbs: 165, time: '07:30', waistInches: 30.8 });
  expect(log).toMatchObject({ weight_lbs: 165, waist_inches: 30.8 });
  await weight.log({ date: '2026-11-04', weightLbs: 166, time: '07:30', waistInches: 31.2 });
  expect((await weight.list()).logs).toEqual([
    expect.objectContaining({ id: log.id, weight_lbs: 166, waist_inches: 31.2 }),
  ]);
  await weight.log({ date: '2026-11-04', weightLbs: 166, time: '07:30' });
  expect((await weight.list()).logs[0].waist_inches).toBeNull();
});

it('reads guest weight records saved before waist measurements existed', async () => {
  localStorage.setItem('guest_weight', JSON.stringify([
    { id: 1, date: '2026-11-03', time: '', weight_lbs: 164, notes: null },
  ]));
  expect((await weight.list()).logs).toEqual([
    { id: 1, date: '2026-11-03', time: '', weight_lbs: 164, notes: null, waist_inches: null },
  ]);
});

it('adds a waist to a matching guest weigh-in and can record a separate waist-only reading', async () => {
  const date = '2026-11-04';
  const { log } = await weight.log({ date, time: '07:30:00', weightLbs: 165, notes: 'Morning' });
  await auth.updateProfile({ currentWeightLbs: 170 });
  await expect(weight.log({ date, time: '07:30', waistInches: 31 })).resolves.toEqual({
    log: { ...log, waist_inches: 31 },
  });
  const { log: waistOnly } = await weight.log({ date, time: '08:30', waistInches: 32 });
  expect(waistOnly).toMatchObject({ weight_lbs: null, waist_inches: 32 });
  expect((await auth.me()).user.currentWeightLbs).toBe(170);
  await expect(weight.log({ date })).rejects.toThrow('Enter a weight or waist measurement.');
});

it('rejects a guest edit onto an equivalent clock time and a waist-only reading without a calendar date', async () => {
  const { log: first } = await weight.log({ date: '2026-11-04', time: '07:30:00', weightLbs: 165 });
  const { log: second } = await weight.log({ date: '2026-11-05', weightLbs: 166 });
  await expect(weight.edit(second.id, { date: first.date, time: '07:30' })).rejects.toThrow('already exists');
  await expect(weight.log({ date: 'not-a-date', waistInches: 33 })).rejects.toThrow('valid date');
  expect((await weight.list()).logs).toEqual([second, first]);
});

it.each([NaN, Infinity, 19.9, 60.1])('rejects invalid guest waist measurements: %s', async (waistInches) => {
  await expect(weight.log({ date: '2026-11-04', weightLbs: 165, waistInches })).rejects.toThrow('Waist');
  expect((await weight.list()).logs).toEqual([]);
});

it('saves and clears an optional guest waist ceiling without changing macro targets', async () => {
  const { user: before } = await auth.me();
  expect(before.targetWaistInches).toBeNull();
  await auth.updateProfile({ targetWaistInches: 31.25 });
  expect((await auth.me()).user).toEqual({ ...before, targetWaistInches: 31.25 });
  await expect(auth.updateProfile({ targetWaistInches: NaN })).rejects.toThrow('Waist ceiling');
  await auth.updateProfile({ targetWaistInches: null });
  expect((await auth.me()).user).toEqual(before);
});
