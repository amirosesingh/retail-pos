// The renderer still owns readiness, session checks and routing. Keep the
// first painted recovery page behind the splash during ordinary preparation.
function coordinateStartup({ splash, win, held, onFinish = () => {} }) {
  let visible = !held || splash.isDestroyed();
  const contents = win.webContents;
  const launchContents = splash.isDestroyed() ? null : splash.webContents;
  let painted = false, finished = false, timer;
  let lastProgress;
  function watchProgress() {
    clearTimeout(timer);
    timer = setTimeout(reveal, 15_000);
  }
  function finish(show) {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    contents.removeListener("did-navigate-in-page", navigated);
    contents.removeListener("did-navigate", navigated);
    win.removeListener("closed", closed);
    splash.removeListener("closed", reveal);
    launchContents?.removeListener("did-navigate-in-page", requested);
    launchContents?.removeListener("did-fail-load", reveal);
    onFinish();
    if (show && !win.isDestroyed()) win.show();
    if (!splash.isDestroyed()) splash.destroy();
  }
  function closed() { finish(false); }
  function reveal() {
    visible = true;
    if (painted) finish(true);
  }
  function requested(_event, url) {
    if (url.endsWith("#recovery")) reveal();
  }
  function navigated(_event, url, mainFrame = true) {
    if (mainFrame === false) return;
    try {
      if (new URL(url).pathname !== "/database-startup") reveal();
    } catch { reveal(); }
  }
  win.once("closed", closed);
  contents.on("did-navigate-in-page", navigated);
  // Electron's did-navigate passes the HTTP response code as its third argument.
  contents.on("did-navigate", navigated);
  if (launchContents) {
    splash.once("closed", reveal);
    launchContents.on("did-navigate-in-page", requested);
    launchContents.on("did-fail-load", reveal);
    requested(null, launchContents.getURL());
  }
  return {
    painted() {
      if (finished || painted) return;
      painted = true;
      if (visible) reveal();
      // Never leave a stuck renderer or a slow connection without controls.
      else watchProgress();
    },
    update(state) {
      const activity = state.startupActivity;
      if (state.state === "enabled_error" || state.state === "enabled_degraded" ||
          state.detail?.error || state.detail?.code || state.localRecoveryPending ||
          state.startupPaused || activity?.failure || activity?.paused) return reveal();
      // Long first downloads can be healthy. A repeated heartbeat alone
      // cannot postpone showing the recovery controls.
      if (painted && !finished && activity?.active) {
        const progress = JSON.stringify([activity.phase, activity.table, activity.processedRows]);
        if (progress !== lastProgress) watchProgress();
        lastProgress = progress;
      }
    },
    reveal, dispose: closed,
  };
}
module.exports = { coordinateStartup };
