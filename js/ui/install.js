// js/ui/install.js
//
// Installing BW Print as an app, so it opens in its own window and keeps its
// offline files.
// - Laptop (Chrome, Edge): the browser fires "beforeinstallprompt" when the
//   app can be installed. We keep that event and show an "Install app"
//   button; tapping it opens the browser's own install question.
// - iPhone: Safari has no such event, and only keeps a web app's offline
//   files reliably once it is on the Home Screen. A one-time tip explains
//   how, and remembers when it has been dismissed (bwprint:tip-dismissed).

import { readJson, writeJson } from './storage.js';

export function isAppleTouchDevice() {
  const ua = navigator.userAgent;
  const iPadAsMac = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
  return /iPhone|iPad|iPod/.test(ua) || iPadAsMac;
}

export function isInstalled() {
  return window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
}

// The "Install app" button on a laptop.
export function setUpInstallButton(button) {
  let installEvent = null;
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault(); // we show our own button instead of the browser's banner
    installEvent = event;
    button.hidden = false;
  });
  button.addEventListener('click', async () => {
    if (!installEvent) return;
    button.hidden = true;
    installEvent.prompt();
    await installEvent.userChoice.catch(() => null);
    installEvent = null;
  });
  window.addEventListener('appinstalled', () => {
    button.hidden = true;
    installEvent = null;
  });
}

// The Add to Home Screen tip on an iPhone or iPad.
export function setUpInstallTip(tip, dismissButton) {
  if (!isAppleTouchDevice() || isInstalled() || readJson('tip-dismissed', false)) return;
  tip.hidden = false;
  dismissButton.addEventListener('click', () => {
    tip.hidden = true;
    writeJson('tip-dismissed', true);
  });
}
