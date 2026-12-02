// js/ui/schedule.js
//
// Decides which conversion the worker does next. Every file has two
// "variants", B&W and Greyscale, each made with the current settings. The
// order, first match wins:
//   1. the file on screen, in the filter on screen;
//   2. the file on screen, in the other filter;
//   3. other files that have never been converted: all their B&W versions
//      first, then all their Greyscale versions.
// A variant made with older settings (it is "stale", for example after the
// Lighter/Darker slider moved) is only redone for the file on screen, or for
// every file once "Save all" is waiting for it. A variant that failed or was
// cancelled with the current settings waits for "Convert again".
// Everything here is a pure function, so the Node tests can check it.

export const VARIANTS = Object.freeze(['bw', 'greyscale']);

// The engine preset behind each variant.
export const PRESET_FOR = Object.freeze({ bw: 'photocopy', greyscale: 'greyscale' });

// The variant a filter shows; "Original" shows none.
export function variantFor(filter) {
  if (filter === 'bw' || filter === 'greyscale') return filter;
  return null;
}

function otherVariant(variant) {
  return variant === 'bw' ? 'greyscale' : 'bw';
}

// The state of one variant, as stored on each file entry. `bytes` and
// `report` always hold the last good result, made with settings `key`.
export function newVariant() {
  return { status: 'waiting', key: null, blockedKey: null, bytes: null, report: null, error: null, progress: null };
}

// The settings that change a result, as text. Two conversions with the same
// key give the same output. The preset is left out: each variant sets its own.
export function settingsKey(settings) {
  const { preset, ...rest } = settings ?? {};
  return JSON.stringify(Object.keys(rest).sort().map((name) => [name, rest[name]]));
}

export function isRunning(variant) {
  return variant.status === 'reading' || variant.status === 'converting' || variant.status === 'checking';
}

export function isFresh(variant, key) {
  return variant.status === 'done' && variant.key === key;
}

// True when the variant should be converted now.
function needsWork(variant, key, allowStale) {
  if (isRunning(variant)) return false;
  if (variant.blockedKey === key) return false; // failed or cancelled with these settings
  if (variant.status === 'done') return variant.key !== key && allowStale;
  return true; // never made, or failed with older settings
}

// The next conversion to run, { entry, variant }, or null when there is none.
// context: { currentId, filter, key, saveAllWanted }
export function nextJob(entries, { currentId, filter, key, saveAllWanted = false }) {
  const current = entries.find((entry) => entry.id === currentId) ?? null;
  const shown = variantFor(filter) ?? 'bw';
  const candidates = [];
  if (current) {
    candidates.push([current, shown, true], [current, otherVariant(shown), true]);
  }
  for (const variant of VARIANTS) {
    const neededForSaveAll = saveAllWanted && variant === variantFor(filter);
    for (const entry of entries) {
      if (entry !== current) candidates.push([entry, variant, neededForSaveAll]);
    }
  }
  for (const [entry, variant, allowStale] of candidates) {
    if (needsWork(entry.variants[variant], key, allowStale)) return { entry, variant };
  }
  return null;
}

// Whether "Save all" can zip now: every file that hasn't failed has an
// up-to-date version in the chosen filter. `waiting` counts those still to do.
export function saveAllState(entries, filter, key) {
  const variant = variantFor(filter);
  if (!variant) return { ready: false, waiting: 0, entries: [] };
  const usable = entries.filter((entry) => entry.variants[variant].blockedKey !== key);
  const waiting = usable.filter((entry) => !isFresh(entry.variants[variant], key)).length;
  return { ready: usable.length > 0 && waiting === 0, waiting, entries: usable };
}
