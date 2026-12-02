// js/ui/settings.js
//
// The Settings panel. Settings are saved in localStorage (bwprint:settings)
// and passed to the engine with every conversion. Whatever is stored is
// checked before use: a value that is missing or out of range falls back to
// the default in js/engine/config.js, so an old or damaged entry can't break
// a conversion.

import { DEFAULT_SETTINGS, EMPHASIS_MODES, PRESETS } from '../engine/config.js';
import { readJson, writeJson } from './storage.js';

// The allowed range for each number setting: [lowest, highest].
const RANGES = {
  textDarkness: [0.6, 1],
  minLineWidth: [0.5, 2],
  imageContrast: [0, 1],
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
    if (name in source) settings[name] = numberIn(source[name], range, DEFAULT_SETTINGS[name]);
  }
  return settings;
}

export function loadSettings() {
  return sanitiseSettings(readJson('settings', {}));
}

export function saveSettings(settings) {
  writeJson('settings', sanitiseSettings(settings));
}

// Connects the form in index.html to the stored settings. `onChange` gets the
// new settings every time the user changes something.
export function bindSettingsForm(form, resetButton, onChange) {
  let settings = loadSettings();
  showSettings(form, settings);

  form.addEventListener('input', () => {
    settings = sanitiseSettings(readForm(form));
    showValues(form, settings);
  });
  form.addEventListener('change', () => {
    settings = sanitiseSettings(readForm(form));
    saveSettings(settings);
    showSettings(form, settings);
    onChange(settings);
  });
  resetButton.addEventListener('click', () => {
    settings = { ...DEFAULT_SETTINGS };
    saveSettings(settings);
    showSettings(form, settings);
    onChange(settings);
  });
  return settings;
}

function readForm(form) {
  const data = new FormData(form);
  return {
    preset: data.get('preset'),
    textDarkness: data.get('textDarkness'),
    minLineWidth: data.get('minLineWidth'),
    emphasis: data.get('emphasis'),
    imageContrast: data.get('imageContrast'),
    fallbackDpi: data.get('fallbackDpi'),
  };
}

function showSettings(form, settings) {
  form.elements.preset.value = settings.preset;
  form.elements.textDarkness.value = String(settings.textDarkness);
  form.elements.minLineWidth.value = String(settings.minLineWidth);
  form.elements.emphasis.value = settings.emphasis;
  form.elements.imageContrast.value = String(settings.imageContrast);
  form.elements.fallbackDpi.value = String(settings.fallbackDpi);
  showValues(form, settings);
}

// The little read-outs next to the sliders.
function showValues(form, settings) {
  form.elements.textDarknessValue.value = `${Math.round(settings.textDarkness * 100)}% black`;
  form.elements.imageContrastValue.value = settings.imageContrast === 0 ? 'none' : `${Math.round(settings.imageContrast * 100)}%`;
}
