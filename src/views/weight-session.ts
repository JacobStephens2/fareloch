import { auth, weight as weightApi } from '../api';
import type { WeightLog, WeightLogInput } from '../types';
import { createMountedLifetime } from '../mounted-lifetime';
import { mountWeightHistorySession } from './weight-history-session';
import { calculateWeightTrend } from '../../server/src/weight-trend';
import { missingMeasurementError } from '../../server/src/weight-measurement';
import { Chart, LineController, LineElement, PointElement, LinearScale, Tooltip, Filler, Legend } from 'chart.js';

Chart.register(LineController, LineElement, PointElement, LinearScale, Tooltip, Filler, Legend);

export function mountWeight(root: HTMLElement): () => void {
  let refreshRevision = 0;
  let chartInstance: Chart | null = null;
  let disposeHistory: (() => void) | undefined;
  const find = <T extends HTMLElement = HTMLElement>(id: string) => root.querySelector<T>(`#${id}`)!;
  const lifetime = createMountedLifetime(root, {
    ownedNodes: [...root.querySelectorAll(`
      #weight-form, #weight-form input, #weight-form button, #weight-edit-title, #weight-message,
      #waist-ceiling-form, #waist-ceiling-form input, #waist-ceiling-form button,
      #waist-ceiling-message, #waist-summary, #weight-trend-summary,
      #weight-trend-value, #weight-weekly-change, #weight-trend-as-of,
      #weight-chart, #weight-history
    `)],
    cleanup: () => {
      ++refreshRevision;
      disposeHistory?.();
      const chart = chartInstance;
      chartInstance = null;
      chart?.destroy();
    },
  });
  const { isLive } = lifetime;
  if (!isLive()) return lifetime.dispose;

  function on(element: Element, type: string, handler: (event: Event) => void) {
    element.addEventListener(type, event => {
      if (isLive() && root.contains(element)) handler(event);
    }, { signal: lifetime.signal });
  }

  const dateInput = find<HTMLInputElement>('weight-date');
  const timeInput = find<HTMLInputElement>('weight-time');
  const weightInput = find<HTMLInputElement>('weight-lbs');
  const waistInput = find<HTMLInputElement>('weight-waist');
  const submitButton = find<HTMLButtonElement>('weight-submit');
  const cancelButton = find<HTMLButtonElement>('weight-cancel');
  const editTitle = find('weight-edit-title');
  const message = find('weight-message');
  const formValues = () => ({
    date: dateInput.value, time: timeInput.value, weight: weightInput.value, waist: waistInput.value,
  });
  let draft: ReturnType<typeof formValues> | undefined;
  let editing: { reading: WeightLog; initial: ReturnType<typeof formValues>; button: HTMLButtonElement } | undefined;

  function setFormValues(values: ReturnType<typeof formValues>) {
    dateInput.value = values.date;
    timeInput.value = values.time;
    weightInput.value = values.weight;
    waistInput.value = values.waist;
  }

  function startEdit(reading: WeightLog, button: HTMLButtonElement) {
    if (submitButton.disabled) return;
    draft ??= formValues();
    setFormValues({
      date: reading.date, time: reading.time || '',
      weight: reading.weight_lbs?.toString() ?? '', waist: reading.waist_inches?.toString() ?? '',
    });
    editing = { reading, initial: formValues(), button };
    editTitle.hidden = cancelButton.hidden = false;
    submitButton.textContent = 'Save Changes';
    message.textContent = '';
    dateInput.focus();
  }

  function endEdit() {
    if (draft) setFormValues(draft);
    draft = editing = undefined;
    editTitle.hidden = cancelButton.hidden = true;
    submitButton.textContent = 'Log Measurement';
    message.textContent = '';
  }

  on(cancelButton, 'click', () => {
    if (!editing || submitButton.disabled) return;
    const { button } = editing;
    endEdit();
    if (button.isConnected) button.focus();
    else dateInput.focus();
  });

  on(find('weight-form'), 'submit', async (e) => {
    e.preventDefault();
    if (submitButton.disabled) return;
    message.textContent = '';
    const selected = editing;
    const values = formValues();
    const fields = { date: dateInput, time: timeInput, weight: weightInput, waist: waistInput };
    for (const field of Object.keys(fields) as (keyof typeof fields)[]) {
      const input = fields[field];
      if ((values[field] !== selected?.initial[field] || input.validity.badInput) && !input.reportValidity()) return;
    }
    const weightLbs = values.weight === '' ? null : weightInput.valueAsNumber;
    const waistInches = values.waist === '' ? null : waistInput.valueAsNumber;

    submitButton.disabled = cancelButton.disabled = true;
    try {
      if (selected) {
        const changes: Partial<WeightLogInput> = {};
        if (values.date !== selected.initial.date) changes.date = values.date;
        if (values.time !== selected.initial.time) changes.time = values.time;
        if (values.weight !== selected.initial.weight) changes.weightLbs = weightLbs;
        if (values.waist !== selected.initial.waist) changes.waistInches = waistInches;
        await weightApi.edit(selected.reading.id, changes);
        if (!isLive()) return;
        endEdit();
      } else {
        if (weightLbs == null && waistInches == null) {
          message.textContent = missingMeasurementError;
          weightInput.focus();
          return;
        }
        await weightApi.log({ date: values.date, time: values.time, weightLbs, waistInches });
        if (!isLive()) return;
        weightInput.value = '';
        waistInput.value = '';
      }
      await loadWeightData();
      if (selected && isLive()) {
        const button = root.querySelector<HTMLButtonElement>(`.btn-edit-weight[data-id="${selected.reading.id}"]`);
        (button ?? dateInput).focus();
      }
    } catch (error) {
      if (!isLive()) return;
      if (selected) message.textContent = error instanceof Error ? error.message : 'Failed to edit measurement';
      else alert('Failed to log weight');
    } finally {
      if (isLive()) submitButton.disabled = cancelButton.disabled = false;
    }
  });

  on(find('waist-ceiling-form'), 'submit', async (e) => {
    e.preventDefault();
    const input = find('waist-ceiling') as HTMLInputElement;
    const targetWaistInches = input.value === '' ? null : input.valueAsNumber;
    const button = (e.target as HTMLFormElement).querySelector('button')!;
    const message = find('waist-ceiling-message')!;
    button.disabled = true;
    try {
      await auth.updateProfile({ targetWaistInches });
      if (!isLive()) return;
      await loadWeightData();
      if (!isLive()) return;
      message.textContent = targetWaistInches == null ? 'Ceiling disabled.' : 'Ceiling saved.';
    } catch {
      if (isLive()) message.textContent = 'Failed to save waist ceiling.';
    } finally {
      if (isLive()) button.disabled = false;
    }
  });

  void loadWeightData();

  return lifetime.dispose;

  async function loadWeightData() {
    if (!isLive()) return;
    const revision = ++refreshRevision;
    try {
      const [{ logs, weightLogs, latestWaist }, { user }] = await Promise.all([weightApi.list(90), auth.me()]);
      if (!isLive() || revision !== refreshRevision) return;
      const ceiling = find('waist-ceiling') as HTMLInputElement | null;
      if (ceiling) ceiling.value = user.targetWaistInches?.toString() ?? '';
      const waist = latestWaist === undefined
        ? chronological(logs).filter(log => log.waist_inches != null).pop()
        : latestWaist;
      renderWaistSummary(waist, user.targetWaistInches);
      renderChart(weightLogs ?? logs);
      disposeHistory?.();
      disposeHistory = mountWeightHistorySession(find('weight-history'), {
        logs, isParentLive: isLive, onEdit: startEdit,
        onDeleteSuccess: () => { void loadWeightData(); },
      });
    } catch {
      if (!isLive() || revision !== refreshRevision) return;
      disposeHistory?.();
      const container = find('weight-history');
      if (container) container.innerHTML = '<p class="form-error">Failed to load weight data</p>';
    }
  }

  function chronological(logs: WeightLog[]) {
    return [...logs].sort((a, b) => a.date.localeCompare(b.date) || (a.time || '').localeCompare(b.time || ''));
  }

  function renderChart(logs: WeightLog[]) {
    const canvas = find('weight-chart') as HTMLCanvasElement;
    if (!canvas) return;

    const sorted = chronological(logs).filter((log): log is WeightLog & { weight_lbs: number } => log.weight_lbs != null);
    const trend = calculateWeightTrend(sorted);
    const trendValue = find('weight-trend-value');
    const weeklyChange = find('weight-weekly-change');
    const asOf = find('weight-trend-as-of');
    if (trendValue) trendValue.textContent = trend.currentMeanLbs == null ? 'No logs yet' : `${trend.currentMeanLbs.toFixed(1)} lbs`;
    if (weeklyChange) {
      const delta = trend.weeklyChangeLbs;
      weeklyChange.textContent = delta == null ? 'Need 7+ days of logs' : `${delta >= 0 ? '+' : ''}${delta.toFixed(2)} lbs/wk`;
    }
    if (asOf) asOf.textContent = sorted.length ? `As of ${sorted[sorted.length - 1].date}` : '';

    // Plot entered calendar dates/times in UTC so timezone offsets cannot shift
    // dates, and use a linear axis so missing days retain their actual spacing.
    const data = sorted.map((log) => ({
      x: Date.parse(`${log.date}T${log.time || '12:00'}Z`),
      y: log.weight_lbs,
    }));

    if (chartInstance) chartInstance.destroy();

    chartInstance = new Chart(canvas, {
      type: 'line',
      data: {
        datasets: [
          {
            label: 'Weight (lbs)',
            data,
            borderColor: '#10B981',
            backgroundColor: 'rgba(16, 185, 129, 0.1)',
            borderWidth: 2,
            pointRadius: 3,
            pointBackgroundColor: '#10B981',
            tension: 0.3,
            fill: true,
          },
          {
            label: '7-Day Trend (lbs)',
            data: trend.points.map((point) => ({ x: Date.parse(`${point.date}T12:00:00Z`), y: point.weightLbs })),
            borderColor: '#3B82F6',
            borderWidth: 3,
            pointRadius: 0,
            pointHoverRadius: 0,
            tension: 0,
            fill: false,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          tooltip: {
            callbacks: {
              title: (items) => {
                const point = items[0];
                if (point.parsed.x == null) return '';
                const date = formatChartDate(point.parsed.x);
                const time = point.datasetIndex === 0 ? sorted[point.dataIndex].time : '';
                return time ? `${date} ${time}` : date;
              },
              label: (ctx) => ctx.parsed.y == null ? '' : `${ctx.dataset.label}: ${ctx.parsed.y.toFixed(1)} lbs`,
            },
          },
        },
        scales: {
          y: {
            beginAtZero: false,
            ticks: {
              callback: (val) => `${val} lbs`,
            },
          },
          x: {
            type: 'linear',
            ticks: {
              maxTicksLimit: 8,
              callback: (value) => formatChartDate(Number(value)),
            },
          },
        },
      },
    });
  }

  function formatChartDate(timestamp: number): string {
    return new Date(timestamp).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });
  }

  function renderWaistSummary(latest: WeightLog | null | undefined, ceiling: number | null) {
    const summary = find('waist-summary');
    if (!summary) return;
    const aboveCeiling = latest?.waist_inches != null && ceiling != null && latest.waist_inches > ceiling;
    summary.classList.toggle('above-ceiling', aboveCeiling);
    if (latest?.waist_inches != null) {
      const comparison = ceiling == null ? '' : ` Waist-Thermostat: ${aboveCeiling ? 'Above ceiling' : 'At or below ceiling'} (${ceiling}").`;
      summary.textContent = `Latest waist: ${latest.waist_inches}" (${latest.date}${latest.time ? ` ${latest.time}` : ''}).${comparison}`;
    } else {
      summary.textContent = ceiling == null ? '' : `Waist-Thermostat: ceiling ${ceiling}". Log a waist measurement to compare.`;
    }
    summary.hidden = summary.textContent === '';
  }

}
