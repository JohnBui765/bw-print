// js/ui/installtip.js
//
// On an iPhone, Safari only keeps a web app's offline files reliably once the
// app has been added to the Home Screen (otherwise Safari may clear them after
// a few weeks without a visit). This shows a one-time tip explaining how, and
// remembers when it has been dismissed (bwprint:tip-dismissed).

import { readJson, writeJson } from './storage.js';

export function isAppleTouchDevice() {
  const ua = navigator.userAgent;
  const iPadAsMac = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
  return /iPhone|iPad|iPod/.test(ua) || iPadAsMac;
}

export function isInstalled() {
  return window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
}

export function setUpInstallTip(tip, dismissButton) {
  if (!isAppleTouchDevice() || isInstalled() || readJson('tip-dismissed', false)) return;
  tip.hidden = false;
  dismissButton.addEventListener('click', () => {
    tip.hidden = true;
    writeJson('tip-dismissed', true);
  });
}
