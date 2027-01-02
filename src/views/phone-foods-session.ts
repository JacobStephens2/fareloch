import { FoodPackError, type FoodPack, type PackStatus } from '../food-pack';
import { createMountedLifetime } from '../mounted-lifetime';

type PresentStatus = Exclude<PackStatus, { state: 'absent' }>;

const megabytes = (bytes: number) => {
  const amount = bytes / 1_000_000;
  return amount < 10 ? Math.round(amount * 10) / 10 : Math.round(amount);
};

// A pack is normally named by the day it was built.
function versionText(version: string): string {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(version) ? new Date(`${version}T00:00:00Z`) : undefined;
  return day && !Number.isNaN(day.getTime())
    ? `Version of ${day.toLocaleDateString('en-US', { dateStyle: 'long', timeZone: 'UTC' })}.` : `Version ${version}.`;
}

// One Settings mount's view of the Food pack. The pack owns its download, which carries on after this retires.
export function mountPhoneFoods(host: HTMLElement, { pack, isParentLive = () => true }: {
  pack: Pick<FoodPack, 'status' | 'download' | 'remove'>;
  isParentLive?: () => boolean;
}): () => void {
  const lifetime = createMountedLifetime(host);
  const isLive = () => lifetime.isLive() && isParentLive();
  // Each drawing of the section ends the actions of the one before.
  let actions = new AbortController();

  async function refresh(problem = '') {
    const status = await pack.status().catch((): PackStatus => ({ state: 'absent' }));
    if (!isLive()) return;
    host.classList.toggle('hidden', status.state === 'absent');
    if (status.state === 'absent') return;
    if (status.state === 'downloading') void download(status);
    else show(status, problem);
  }

  function draw(...content: (HTMLElement | string)[]) {
    actions.abort();
    actions = new AbortController();
    const heading = document.createElement('h3');
    heading.textContent = 'Foods on this phone';
    host.replaceChildren(heading, ...content.map(item => (typeof item === 'string' ? paragraph(item) : item)));
  }

  function button(text: string, look: 'primary' | 'outline', act: () => void) {
    const control = document.createElement('button');
    control.type = 'button';
    control.className = `btn btn-${look} btn-block`;
    control.textContent = text;
    control.addEventListener('click', () => {
      if (isLive() && host.contains(control)) act();
    }, { signal: actions.signal });
    return control;
  }

  function show(status: PresentStatus, problem: string) {
    const count = `${status.foods.toLocaleString('en-US')} foods`;
    const size = `${megabytes(status.bytes)} MB`;
    if (status.state === 'ready') {
      draw(
        `${count} are on this phone. Searching and scanning work without a signal.`,
        `${size}. ${versionText(status.version)}`,
      );
      if (status.update) {
        host.append(button(`Update (${megabytes(status.update.bytes)} MB)`, 'primary', () => void download(status)));
      }
      host.append(button('Remove from this phone', 'outline', () => void remove()));
    } else {
      const started = status.downloadedBytes > 0;
      draw(
        `Keep ${count} on this phone, so searching and scanning are quick and work without a signal. Without them, both still work online.`,
        started ? `${megabytes(status.downloadedBytes)} of ${size} so far. ${versionText(status.version)}` : `${size}. ${versionText(status.version)}`,
      );
      host.append(button(started ? 'Continue the download' : `Download (${size})`, 'primary', () => void download(status)));
      if (started) host.append(button('Remove what has arrived', 'outline', () => void remove()));
    }
    if (problem) {
      const error = paragraph(problem);
      error.className = 'form-error';
      error.setAttribute('role', 'alert');
      host.append(error);
    }
  }

  async function download(status: PresentStatus) {
    draw('Downloading. You can leave this page while Fareloch stays open.');
    const bar = document.createElement('progress');
    bar.setAttribute('aria-label', 'Download progress');
    const amount = paragraph('');
    const update = (done: number, total: number) => {
      if (!isLive() || !host.contains(bar)) return;
      bar.max = total;
      bar.value = done;
      amount.textContent = `${megabytes(done)} of ${megabytes(total)} MB`;
    };
    host.append(bar, amount, button('Stop and remove', 'outline', () => void remove()));
    update(status.state === 'ready' ? 0 : status.downloadedBytes, status.update?.bytes ?? status.bytes);
    let problem = '';
    try {
      await pack.download(update);
    } catch (error) {
      problem = downloadProblem(error);
    }
    // Removing the pack redraws the section itself.
    if (isLive() && host.contains(bar)) await refresh(problem);
  }

  async function remove() {
    if (!confirm('Remove these foods from this phone? Searching will still work online. Your own foods and meals stay.')) return;
    draw('Removing...');
    await pack.remove().catch(() => {});
    if (isLive()) await refresh();
  }

  void refresh();
  return () => {
    actions.abort();
    lifetime.dispose();
  };
}

function paragraph(text: string): HTMLParagraphElement {
  const element = document.createElement('p');
  element.className = 'text-muted';
  element.textContent = text;
  return element;
}

function downloadProblem(error: unknown): string {
  const code = error instanceof FoodPackError ? error.code : 'network';
  if (code === 'cancelled') return '';
  if (code === 'storage') return 'This phone could not store the foods. Free some space and try again.';
  return 'The download stopped. What has arrived is kept, so you can continue when you have a signal.';
}
