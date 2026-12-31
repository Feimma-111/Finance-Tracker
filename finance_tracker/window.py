"""The Mac app's own window (`main.py --window`): the web app, without a browser around it.

It's the same website from the same server, shown by WebKit (what Safari is
built on) through pywebview. The server runs inside this program, so closing the
window or pressing Cmd-Q stops both, and nothing stays behind on the port.

pywebview is optional (requirements-mac.txt). Without it, or on another system,
`--window` opens your browser instead. Nothing here is imported by the terminal
app or by `--web`.
"""

import importlib.util
import json
import os
import shutil
import socket
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, List, NoReturn, Optional, Union
from urllib.parse import urlsplit

TITLE = "Finance Tracker"
SIZE = (1240, 880)  # the page is at most 1180 wide
MIN_SIZE = (380, 560)  # the phone layout still fits
PAGE_COLOR = {"light": "#f5f6f8", "dark": "#0f1217"}  # --page in styles.css
START_SECONDS = 30
STOP_SECONDS = 2  # for a request that's still being answered, then it's cut off


class WindowError(Exception):
    """Why the app can't open, in words for the person opening it."""


def whats_missing() -> str:
    """Why there can't be a window here ("" if there can)."""
    if sys.platform != "darwin":
        return "The app's own window is only for Macs."
    if importlib.util.find_spec("webview") is None:
        return ("The app's own window needs pywebview "
                "(.venv/bin/python -m pip install -r requirements-mac.txt).")
    return ""


# ------------------------------------------------------------------ the server


def whats_on(port: int) -> Optional[str]:
    """Who answers on this computer's ``port``: "ours", "other", or None for nobody."""
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))  # never through a proxy
    try:
        with opener.open(f"http://127.0.0.1:{port}/api/auth/status", timeout=2) as response:
            answer = json.loads(response.read(1000))
        return "ours" if isinstance(answer, dict) and "passcode_set" in answer else "other"
    except urllib.error.HTTPError as exc:
        exc.close()
        return "other"
    except urllib.error.URLError as exc:
        return None if isinstance(exc.reason, ConnectionRefusedError) else "other"
    except (OSError, ValueError):
        return "other"


class Server:
    """The web app on a thread of its own, so the window can have the main one (macOS insists)."""

    def __init__(self, db_path: Union[str, Path], port: int) -> None:
        import uvicorn

        from .api import SERVER_OPTIONS, create_app

        # Taken here rather than by uvicorn, which would only end its own thread if it couldn't.
        self.socket = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            self.socket.bind((SERVER_OPTIONS["host"], port))
        except OSError as exc:
            self.socket.close()
            raise WindowError(f"Port {port} can't be used: {exc.strerror}.") from None
        self.port = self.socket.getsockname()[1]
        try:
            config = uvicorn.Config(create_app(db_path), port=self.port,
                                    timeout_graceful_shutdown=STOP_SECONDS, **SERVER_OPTIONS)
        except Exception:
            self.socket.close()
            raise
        self.uvicorn = uvicorn.Server(config)
        self.thread = threading.Thread(target=self.uvicorn.run, kwargs={"sockets": [self.socket]},
                                       name="server", daemon=True)

    def start(self) -> None:
        """Returns once it answers."""
        self.thread.start()
        deadline = time.monotonic() + START_SECONDS
        while time.monotonic() < deadline:
            if whats_on(self.port) == "ours":
                return
            if not self.thread.is_alive():
                break
            time.sleep(0.05)
        self.stop()
        raise WindowError("The server didn't start.")

    def stop(self) -> None:
        """Finish what's being answered, and let go of the port. Harmless to call again."""
        self.uvicorn.should_exit = True
        if self.thread.is_alive():
            self.thread.join(STOP_SECONDS + 3)


# ------------------------------------------------------------------ the window


def is_outside(url: str, home: str) -> bool:
    """Whether a link leads to a website other than the app at ``home``."""
    there, here = urlsplit(url), urlsplit(home)
    return there.scheme in ("http", "https") and (there.scheme, there.netloc) != (here.scheme, here.netloc)


def run(db_path: Union[str, Path], *, port: int = 8000, chose_db: bool = False) -> int:
    """Show the app until its window is closed. Returns the exit code."""
    try:
        _run(db_path, port, chose_db)
        return 0
    except WindowError as exc:
        _complain(str(exc))
    except Exception as exc:  # e.g. a database that can't be read
        import traceback

        traceback.print_exc()
        _complain(f"Finance Tracker couldn't open: {exc}")
    return 1


def leave(code: int) -> NoReturn:
    """End the program, now that the window is closed. Only for the very end of the command line."""
    sys.stdout.flush()
    sys.stderr.flush()
    if any(t is not threading.main_thread() and not t.daemon for t in threading.enumerate()):
        # Something slow (a price lookup, the AI) is still waiting for an answer nobody
        # will see. Python would wait for it, as an app without a window.
        os._exit(code)
    raise SystemExit(code)


def _run(db_path: Union[str, Path], port: int, chose_db: bool) -> None:
    from .api import FRONTEND_DIST

    if not (FRONTEND_DIST / "index.html").is_file():
        raise WindowError("The website hasn't been built yet. Run `npm run build` in the frontend folder first.")
    server = None
    there = whats_on(port)
    if there == "other":
        raise WindowError(f"Another program is using port {port}. Quit it, or choose another port with --port.")
    if there == "ours" and chose_db:
        raise WindowError(f"Finance Tracker is already running on port {port}, maybe with other data. "
                          "Quit it, or choose another port with --port.")
    if there == "ours":
        print(f"Finance Tracker is already running on port {port}: showing that one.")
    else:
        server = Server(db_path, port)
        server.start()
    try:
        _show(f"http://127.0.0.1:{server.port if server else port}", _background(db_path if server else None), server)
    finally:
        if server:
            server.stop()


def _background(db_path: Optional[Union[str, Path]]) -> str:
    """What to paint behind the page while it loads, so a dark app doesn't flash white."""
    import AppKit

    theme = "system"
    if db_path is not None:
        from .store import Store

        with Store(db_path) as store:
            theme = store.get_setting("theme", "system")
    if theme not in PAGE_COLOR:
        style = AppKit.NSUserDefaults.standardUserDefaults().stringForKey_("AppleInterfaceStyle")
        theme = "dark" if style == "Dark" else "light"
    return PAGE_COLOR[theme]


def _show(url: str, background: str, server: Optional[Server]) -> None:
    import AppKit
    import webview

    webview.settings["ALLOW_DOWNLOADS"] = True
    webview.settings["ALLOW_FILE_URLS"] = False
    _teach_webkit(url)

    screen = AppKit.NSScreen.mainScreen().visibleFrame().size
    window = webview.create_window(
        TITLE, url, width=min(SIZE[0], int(screen.width) - 40), height=min(SIZE[1], int(screen.height) - 40),
        min_size=MIN_SIZE, background_color=background, text_select=True, zoomable=True,
    )
    if server:
        # Before the window goes, not after start() returns: Cmd-Q ends the program without returning.
        window.events.closing += server.stop
        # macOS slows down apps whose window you can't see, and your phone may be using this one.
        # (This doesn't keep the Mac awake.)
        _show.awake = AppKit.NSProcessInfo.processInfo().beginActivityWithOptions_reason_(
            AppKit.NSActivityUserInitiatedAllowingIdleSystemSleep, "Answering your other devices")
    # Not private: a private window forgets your sign-in (and theme) every time it's opened.
    webview.start(private_mode=False)


def _teach_webkit(home: str) -> None:
    """Links to other websites open in your browser, and downloads are saved safely.

    pywebview only does the first for links that ask for a new window. Its downloads can't
    replace a file, and save an error message as if it were the file you asked for."""
    import AppKit
    import objc
    from webview.platforms.cocoa import BrowserView

    class FinanceBrowserDelegate(BrowserView.BrowserDelegate):
        def webView_decidePolicyForNavigationAction_decisionHandler_(self, view, action, handler):
            link = action.request().URL()
            if link is not None and is_outside(str(link.absoluteString()), home):
                handler(0)  # cancel: this window only ever shows the app
                open_outside(link)
                return
            objc.super(FinanceBrowserDelegate, self).webView_decidePolicyForNavigationAction_decisionHandler_(
                view, action, handler)

        # A link that asks for a new window (target="_blank").
        def webView_createWebViewWithConfiguration_forNavigationAction_windowFeatures_(
            self, view, config, action, features
        ):
            open_outside(action.request().URL())
            return None

    class FinanceDownloadDelegate(AppKit.NSObject):
        def download_decideDestinationUsingResponse_suggestedFilename_completionHandler_(
            self, download, response, name, handler
        ):
            self.folder = self.target = None
            if response.statusCode() != 200:
                handler(None)
                _complain("You've been signed out. Enter your passcode, then try again."
                          if response.statusCode() == 401 else "That file couldn't be made. Try again.")
                return
            self.target = choose_where_to_save(str(name))
            if self.target is None:
                handler(None)  # Cancel
                return
            # Into a folder only you can read, and to its place once it's complete.
            self.folder = tempfile.mkdtemp()
            handler(AppKit.NSURL.fileURLWithPath_(os.path.join(self.folder, "download")))

        def downloadDidFinish_(self, download):
            try:
                shutil.move(os.path.join(self.folder, "download"), self.target)
            except OSError as exc:
                _complain(f"Couldn't save {self.target}: {exc.strerror}.")
            self.tidy()

        def download_didFailWithError_resumeData_(self, download, error, data):
            if self.folder:  # not one that was cancelled above
                _complain(f"The download didn't finish: {error.localizedDescription()}")
            self.tidy()

        def tidy(self):
            if self.folder:
                shutil.rmtree(self.folder, ignore_errors=True)
            self.folder = None

    BrowserView.BrowserDelegate = FinanceBrowserDelegate
    BrowserView.DownloadDelegate = FinanceDownloadDelegate


def open_outside(link: Any) -> None:
    """Open an NSURL in your usual browser."""
    import AppKit

    if link is not None and link.scheme() in ("http", "https"):
        AppKit.NSWorkspace.sharedWorkspace().openURL_(link)


def choose_where_to_save(name: str) -> Optional[str]:
    """The Mac's own Save dialog, starting in Downloads (None if you cancel)."""
    import AppKit

    panel = AppKit.NSSavePanel.savePanel()
    panel.setNameFieldStringValue_(name)
    downloads: List[Any] = AppKit.NSSearchPathForDirectoriesInDomains(
        AppKit.NSDownloadsDirectory, AppKit.NSUserDomainMask, True)
    if downloads:
        panel.setDirectoryURL_(AppKit.NSURL.fileURLWithPath_(downloads[0]))
    return str(panel.URL().path()) if panel.runModal() == AppKit.NSModalResponseOK else None


def _complain(message: str) -> None:
    """Say what's wrong: in the terminal, or in a dialog when opened from the Dock."""
    print(message, file=sys.stderr, flush=True)
    if sys.stderr.isatty():
        return
    import AppKit

    app = AppKit.NSApplication.sharedApplication()
    app.setActivationPolicy_(AppKit.NSApplicationActivationPolicyRegular)
    app.activateIgnoringOtherApps_(True)
    alert = AppKit.NSAlert.alloc().init()
    alert.setMessageText_(TITLE)
    alert.setInformativeText_(message)
    alert.runModal()
