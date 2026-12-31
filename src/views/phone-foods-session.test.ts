import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FoodPackError } from '../food-pack';
import { fakePack } from '../test/food-pack-fixtures';
import { deferred } from '../test/food-search-fixtures';
import { mountPhoneFoods } from './phone-foods-session';

let host: HTMLElement;
let dispose: (() => void) | undefined;
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const button = (text: string) => [...host.querySelectorAll('button')].find(control => control.textContent!.startsWith(text))!;

beforeEach(() => {
  document.body.innerHTML = '<div id="phone-foods" class="hidden"></div>';
  host = document.querySelector('#phone-foods')!;
});
afterEach(() => {
  dispose?.();
  vi.restoreAllMocks();
});

async function mount(pack: ReturnType<typeof fakePack>) {
  dispose = mountPhoneFoods(host, { pack });
  await settle();
}

it('stays hidden when there is no pack', async () => {
  await mount(fakePack([], 'absent'));
  expect(host.classList.contains('hidden')).toBe(true);
  expect(host.childElementCount).toBe(0);
});

it('offers the download with its size and version, shows progress, then the installed foods', async () => {
  const pack = fakePack([], 'online');
  const arriving = deferred<void>();
  pack.download.mockReturnValue(arriving.promise);
  await mount(pack);
  expect(host.classList.contains('hidden')).toBe(false);
  expect(host.textContent).toContain('300,000 foods');
  expect(host.textContent).toContain('42 MB. Version of December 31, 2026.');
  button('Download').click();
  pack.download.mock.calls[0][0]!(21_000_000, 42_000_000);
  expect(host.querySelector('progress')!.value).toBe(21_000_000);
  expect(host.textContent).toContain('21 of 42 MB');
  pack.status.mockResolvedValue(await fakePack().status());
  arriving.resolve();
  await settle();
  expect(host.textContent).toContain('300,000 foods are on this phone');
  expect(button('Remove from this phone')).toBeTruthy();
});

it('keeps what arrived and offers to continue after a dropped connection', async () => {
  const pack = fakePack([], 'online');
  pack.download.mockRejectedValue(new FoodPackError('network', 'offline'));
  await mount(pack);
  pack.status.mockResolvedValue({ state: 'online', version: '1', foods: 10, bytes: 42_000_000, downloadedBytes: 5_000_000 });
  button('Download').click();
  await settle();
  expect(host.querySelector('[role=alert]')!.textContent).toContain('What has arrived is kept');
  expect(host.textContent).toContain('5 of 42 MB so far');
  expect(button('Continue the download')).toBeTruthy();
});

it.each([['af3445b53686', 'Version af3445b53686.'], ['2026-13-45', 'Version 2026-13-45.'], ['2027-01-05', 'Version of January 5, 2027.']])(
  'shows version %s as "%s"', async (version, text) => {
    const pack = fakePack();
    pack.status.mockResolvedValue({ state: 'ready', version, foods: 10, bytes: 42_000_000, downloadedBytes: 42_000_000 });
    await mount(pack);
    expect(host.textContent).toContain(text);
  });

it('offers an update, and removes only after confirmation', async () => {
  const pack = fakePack();
  pack.status.mockResolvedValue({
    state: 'ready', version: '1', foods: 10, bytes: 42_000_000, downloadedBytes: 42_000_000, update: { version: '2', bytes: 43_000_000 },
  });
  await mount(pack);
  expect(button('Update').textContent).toBe('Update (43 MB)');
  const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
  button('Remove').click();
  expect(pack.remove).not.toHaveBeenCalled();
  ask.mockReturnValue(true);
  pack.status.mockResolvedValue({ state: 'online', version: '2', foods: 10, bytes: 43_000_000, downloadedBytes: 0 });
  button('Remove').click();
  await settle();
  expect(pack.remove).toHaveBeenCalledTimes(1);
  expect(button('Download')).toBeTruthy();
});

it('a departed mount neither draws nor acts, while the pack keeps its download', async () => {
  const pack = fakePack([], 'online');
  const arriving = deferred<void>();
  pack.download.mockReturnValue(arriving.promise);
  await mount(pack);
  button('Download').click();
  dispose!();
  const before = host.innerHTML;
  pack.download.mock.calls[0][0]!(21_000_000, 42_000_000);
  arriving.resolve();
  await settle();
  expect(host.innerHTML).toBe(before);
  expect(pack.remove).not.toHaveBeenCalled();
});
