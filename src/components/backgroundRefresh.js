// Periodic background refreshes that pause while this browser tab is hidden
// (AUDIT.md E3). Every open tab, forgotten background ones included, used to
// keep polling - the people counts (the backend's most expensive query) and
// server stats every 10 minutes, notifications every 2.
//
// Runs `run` every `intervalMs` while the page is visible. A refresh that
// comes due while the tab is hidden waits, and runs the moment the tab is
// shown again - so coming back to a tab after a while brings it up to date
// straight away instead of on the next tick. The first run is the caller's
// (each refresh already has its own initial fetch); this only schedules the
// repeats. Returns a function that stops it.
//
// Not for the session heartbeat (mainApp.jsx) - that keeps running hidden,
// since it's what keeps the login alive.
export function startVisibleRefresh(run, intervalMs, doc = document) {
  let timer = null;
  let due = false;

  const schedule = () => { timer = setTimeout(fire, intervalMs); };
  function fire() {
    timer = null;
    if (doc.hidden) { due = true; return; }
    run();
    schedule();
  }
  const onVisibilityChange = () => {
    if (doc.hidden || !due) return;
    due = false;
    run();
    schedule();
  };

  doc.addEventListener('visibilitychange', onVisibilityChange);
  schedule();
  return () => {
    clearTimeout(timer);
    doc.removeEventListener('visibilitychange', onVisibilityChange);
  };
}
