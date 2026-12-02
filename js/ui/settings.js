// js/ui/settings.js
//
// The settings, saved in localStorage (bwprint:settings) and passed to the
// engine with every conversion. Whatever is stored is checked before use: a
// value that is missing or out of range falls back to the default in
// js/engine/config.js, so an old or damaged entry can't break a conversion.
// The filter buttons choose the engine preset, so it is not a setting here.

import { DEFAULT_SETTINGS, EMPHASIS_MODES, PRESETS } from '../engine/config.js';
import { readJson, writeJson } from './storage.js';

// The allowed range for each number setting: [lowest, highest].
const RANGES = {
  textDarkness: [0.6, 1],
  minLineWidth: [0.5, 2],
  imageContrast: [0, 1],
  scanDarkness: [0, 1],
  fallbackDpi: [150, 300],
};

function numberIn(value, [low, high], fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(high, Math.max(low, number));
}

// Returns a complete, valid settings object built from `raw`.
export function sanitiseSettings(raw = {}) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const settings = { ...DEFAULT_SETTINGS };
  if (PRESETS.includes(source.preset)) settings.preset = source.preset;
  if (EMPHASIS_MODES.includes(source.emphasis)) settings.emphasis = source.emphasis;
  for (const [name, range] of Object.entries(RANGES)) {
    if (name in source && name in DEFAULT_SETTINGS) settings[name] = numberIn(source[name], range, DEFAULT_SETTINGS[name]);
  }
  return settings;
}

export function loadSettings() {
  return sanitiseSettings(readJson('settings', {}));
}

export function saveSettings(settings) {
  writeJson('settings', sanitiseSettings(settings));
}

export function defaultSettings() {
  return { ...DEFAULT_SETTINGS };
}
