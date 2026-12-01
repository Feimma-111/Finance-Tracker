import { useEffect, useState } from "react";

/* A tab left open (or the phone app sitting in the background) keeps running
   the version it loaded: moving around inside the app never reloads it, so
   after an update you'd still see the old page and its old styles. This checks
   which build the server has now -- when you come back to the tab, and every
   10 minutes -- and if it's newer, offers a reload. It never reloads on its
   own, so a half-filled form isn't lost. */

const CHECK_EVERY_MS = 10 * 60 * 1000;
const MIN_GAP_MS = 60 * 1000; // coming back to the tab often doesn't check each time

/** The build this page is running, e.g. "/assets/index-BExo6dqX.js" (null on the dev server). */
function runningBuild(): string | null {
  const script = document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/index-"]');
  return script ? new URL(script.src).pathname : null;
}

export function UpdateNotice() {
  const [outdated, setOutdated] = useState(false);

  useEffect(() => {
    const running = runningBuild();
    if (!running) return;
    let last = 0;
    let stopped = false;
    async function check() {
      if (stopped || document.visibilityState !== "visible" || Date.now() - last < MIN_GAP_MS) return;
      last = Date.now();
      try {
        const page = await (await fetch("/", { cache: "no-store" })).text();
        const latest = page.match(/\/assets\/index-[\w-]+\.js/)?.[0];
        if (latest && latest !== running) setOutdated(true);
      } catch {
        // the Mac is asleep or offline: try again next time
      }
    }
    const timer = window.setInterval(check, CHECK_EVERY_MS);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
    };
  }, []);

  if (!outdated) return null;
  return (
    <div className="update-notice" role="status">
      <span>There's a new version of the app.</span>
      <button className="btn btn-small" type="button" onClick={() => window.location.reload()}>Reload</button>
    </div>
  );
}
