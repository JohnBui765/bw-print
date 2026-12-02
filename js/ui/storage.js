// js/ui/storage.js
//
// The only module that touches localStorage. All of Two's apps share one
// origin (johnbui765.github.io), and so one localStorage, so every key this
// app writes starts with "bwprint:". Storage can be missing or blocked
// (private browsing, full disk), so every access is wrapped in try/catch and
// the app works without it.

export const PREFIX = 'bwprint:';

export function readJson(name, fallback = null) {
  try {
    const raw = localStorage.getItem(PREFIX + name);
    return raw === null ? fallback : JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function writeJson(name, value) {
  try {
    localStorage.setItem(PREFIX + name, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function remove(name) {
  try {
    localStorage.removeItem(PREFIX + name);
  } catch {
    // Nothing to do: storage is unavailable.
  }
}
