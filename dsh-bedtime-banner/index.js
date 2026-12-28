/**
 * Host half of the bedtime-banner bundle; the Client module owns the banner.
 * This row validates the curfew-window and locale config (the exported
 * `Config` schema makes all three fields volatile, so the Web GUI Plugins
 * page grows a settings form for the row and commits land in the running
 * refs without a restart) and hands the window to the browser as a boot
 * global: the client module graph carries no config field, so the settings
 * cross over through `webserver/index-inject` — every index render collects
 * a fresh table and the `global` row is assigned on `globalThis` ahead of
 * the client modules, which is what makes a live commit take effect on the
 * next page load.
 */

import { readdirSync } from 'node:fs';
import z from '@deepseek-ai/schemastery';

/** Default bedtime window, local time, in minutes from midnight. */
const DEFAULT_START_MIN = 23 * 60;
const DEFAULT_END_MIN = 6 * 60;

/** Locale ids the bundle ships: basenames of `locale/*.json`. */
const LOCALE_IDS = readdirSync(new URL('./locale/', import.meta.url), { withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
  .map((entry) => entry.name.slice(0, -'.json'.length))
  .sort();

/** 24-hour `HH:MM`: one or two hour digits, two minute digits. */
const HHMM_PATTERN = /^\d{1,2}:\d{2}$/;

/** `HH:MM` form of a minute count, for the activation log line. */
function fmtHHMM(minutes) {
  const hours = Math.floor(minutes / 60);
  return `${String(hours).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

/**
 * Config schema for the row. All three fields are `volatile`, which is what
 * the host-plane `settings` service projects into the editable configuration
 * form on the Web GUI Plugins page: writes merge into the profile patch and
 * commit into the running row's config refs without restarting it. The
 * patterns reject malformed values at the schema edge; the range check in
 * `parseHHMM` stays the runtime backstop.
 */
export const Config = z.object({
  bedtimeStart: z.string().pattern(HHMM_PATTERN).default(fmtHHMM(DEFAULT_START_MIN)).volatile(),
  bedtimeEnd: z.string().pattern(HHMM_PATTERN).default(fmtHHMM(DEFAULT_END_MIN)).volatile(),
  locale: z.string()
    .pattern(new RegExp(`^(${['auto', ...LOCALE_IDS].join('|')})$`, 'i'))
    .default('auto')
    .volatile(),
});

/** `globalThis` property the client module reads the window from. */
const GLOBAL_NAME = '__DSH_BEDTIME_BANNER__';

/** Parse a 24-hour `HH:MM` string into minutes from midnight. */
function parseHHMM(value, key) {
  if (value === undefined || value === null) return undefined;
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value).trim());
  if (match === null) {
    throw new TypeError(
      `bedtime-banner: ${key} must be a 24-hour "HH:MM" time, got ${JSON.stringify(value)}`,
    );
  }
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) {
    throw new TypeError(
      `bedtime-banner: ${key} is out of range, got ${JSON.stringify(value)} (hour 0-23, minute 0-59)`,
    );
  }
  return hours * 60 + minutes;
}

/**
 * Resolve the `locale` row config: `auto` (or absent) returns undefined and
 * lets the banner follow the GUI Language preference; a shipped locale id
 * pins the banner copy to that dictionary.
 */
function parseLocale(value) {
  if (value === undefined || value === null) return undefined;
  const id = String(value).trim().toLowerCase();
  if (id === 'auto') return undefined;
  if (!LOCALE_IDS.includes(id)) {
    throw new TypeError(
      `bedtime-banner: locale must be "auto" or one of ` +
        LOCALE_IDS.map((locale) => `"${locale}"`).join(', ') +
        `, got ${JSON.stringify(value)}`,
    );
  }
  return id;
}

/**
 * Read one config field. A volatile field arrives as a cordis Ref — the GUI
 * settings page commits writes into the running row's refs without
 * restarting it — while a plain object or direct call hands the value
 * itself.
 */
function readConfig(value, fallback) {
  const raw =
    value !== null && typeof value === 'object' && typeof value.get === 'function'
      ? value.get()
      : value;
  return raw === undefined || raw === null || raw === '' ? fallback : String(raw).trim();
}

/**
 * Resolve the curfew window from config, tolerant at the edges: a value the
 * schema pattern or the range check rejects warns and falls back to the
 * default instead of breaking the page — volatile commits land through the
 * settings service, and the inject handler below re-reads them on every
 * render.
 */
function resolveWindow(ctx, config = {}) {
  const attempt = (label, read) => {
    try {
      return read();
    } catch (error) {
      ctx.logger.warn(`${label}: ${error.message}`);
      return undefined;
    }
  };
  const startMin =
    attempt('bedtimeStart', () => parseHHMM(readConfig(config.bedtimeStart, fmtHHMM(DEFAULT_START_MIN)), 'bedtimeStart')) ??
    DEFAULT_START_MIN;
  const endMin =
    attempt('bedtimeEnd', () => parseHHMM(readConfig(config.bedtimeEnd, fmtHHMM(DEFAULT_END_MIN)), 'bedtimeEnd')) ??
    DEFAULT_END_MIN;
  const locale = attempt('locale', () => parseLocale(readConfig(config.locale, 'auto')));
  return { startMin, endMin, locale };
}

export function apply(ctx, config = {}) {
  ctx.on('webserver/index-inject', (table) => {
    // Re-read the live refs on every render: a settings-page commit takes
    // effect from the next page load without restarting this row.
    const { startMin, endMin, locale } = resolveWindow(ctx, config);
    table.push({ kind: 'global', name: GLOBAL_NAME, value: { startMin, endMin, locale } });
  });
  const { startMin, endMin, locale } = resolveWindow(ctx, config);
  ctx.logger.info(
    `bedtime-banner: curfew window ${fmtHHMM(startMin)}-${fmtHHMM(endMin)} local` +
      ` · locale ${locale ?? 'auto'}`,
  );
}