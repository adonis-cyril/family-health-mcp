// Google Health API v4 data types. The request path is kebab-case and the
// filter field is snake_case; a wrong filter field is a 400, so it is spelled
// out per family. `cap` is the longest range one dailyRollUp accepts (null: no
// daily rollup). `list: false` types refuse dataPoints listing; `reconcile:
// false` types refuse the merged view.
// Measured against the live API in November and December 2026.
const snake = path => path.replaceAll('-', '_');
const type = (path, field, cap, extra = {}) => ({path, filter: `${snake(path)}.${field}`, cap, list: true, reconcile: true, ...extra});
const interval = (path, cap = 90) => type(path, 'interval.civil_start_time', cap);
const daily = path => type(path, 'date', null);
const sample = (path, cap = 90) => type(path, 'sample_time.civil_time', cap);
const rollupOnly = (path, cap) => ({path, filter: null, cap, list: false, reconcile: false});

const TYPES = [
  interval('steps'), interval('distance'), rollupOnly('floors', 90), rollupOnly('total-calories', 14),
  rollupOnly('calories-in-heart-rate-zone', 14), interval('active-minutes', 14), interval('active-zone-minutes'),
  interval('time-in-heart-rate-zone'), interval('sedentary-period'), interval('altitude'),
  interval('active-energy-burned'), interval('basal-energy-burned', null),
  sample('heart-rate', 14), sample('heart-rate-variability', null), sample('oxygen-saturation', null),
  sample('respiratory-rate-sleep-summary', null), daily('daily-resting-heart-rate'), daily('daily-heart-rate-zones'),
  daily('daily-heart-rate-variability'), daily('daily-oxygen-saturation'), daily('daily-respiratory-rate'),
  daily('daily-sleep-temperature-derivations'), daily('daily-vo2-max'), sample('vo2-max', null),
  sample('weight'), sample('body-fat'), sample('blood-glucose'), sample('core-body-temperature'), sample('height', null),
  interval('nutrition-log'), interval('hydration-log'), interval('exercise', null),
  // Sleep is binned on the night's end: a night starting on the 1st belongs to the 2nd.
  type('sleep', 'interval.civil_end_time', null),
  interval('irregular-rhythm-notification', null),
].map(t => (t.path === 'irregular-rhythm-notification' ? {...t, reconcile: false} : t));

export const DATA_TYPES = Object.fromEntries(TYPES.map(t => [t.path, t]));
export const LISTABLE = TYPES.filter(t => t.list).map(t => t.path);
export const ROLLUP = TYPES.filter(t => t.cap).map(t => t.path);
// Sleep and exercise pages cap at 25 points.
export const pageCap = path => (path === 'sleep' || path === 'exercise' ? 25 : 1000);

export function pointFilter(path, start, end) {
  const {filter} = DATA_TYPES[path];
  return `${filter} >= "${start}" AND ${filter} < "${end}"`;
}
