// js/ui/update.js
//
// Registers the service worker (sw.js) and shows "Update ready, tap to
// reload" when a new version has been downloaded. The new version only takes
// over when the user taps, and never during a conversion: the tap sends
// SKIP_WAITING to the waiting worker, the browser switches to it
// ("controllerchange"), and the page reloads once.

export function startServiceWorker({ banner, button, note, isBusy }) {
  if (!('serviceWorker' in navigator)) return null;

  let waitingWorker = null;
  let reloadRequested = false;

  const showBanner = (worker) => {
    waitingWorker = worker;
    banner.hidden = false;
    refresh();
  };

  // Called whenever the busy state changes: no updates mid-conversion.
  const refresh = () => {
    const busy = isBusy();
    button.disabled = busy;
    note.hidden = !busy;
  };

  button.addEventListener('click', () => {
    if (!waitingWorker || isBusy()) return;
    reloadRequested = true;
    waitingWorker.postMessage({ type: 'SKIP_WAITING' });
  });

  // On the very first visit the worker also takes control, which fires this
  // event; only reload when the user asked for the update.
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!reloadRequested) return;
    reloadRequested = false;
    window.location.reload();
  });

  navigator.serviceWorker
    .register('./sw.js', { updateViaCache: 'none' })
    .then((registration) => {
      if (registration.waiting && navigator.serviceWorker.controller) showBanner(registration.waiting);
      registration.addEventListener('updatefound', () => watchInstall(registration.installing, showBanner));
      // Phones keep home-screen apps open for days: look for updates whenever
      // the app comes back to the front.
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') registration.update().catch(() => {});
      });
    })
    .catch((error) => console.warn('BW Print: the service worker could not be registered.', error));

  return { refresh };
}

// A new version is "installed" (waiting) once all its files are cached. If no
// worker controlled the page before, this is the first install, not an update.
function watchInstall(worker, showBanner) {
  if (!worker) return;
  worker.addEventListener('statechange', () => {
    if (worker.state === 'installed' && navigator.serviceWorker.controller) showBanner(worker);
  });
}
