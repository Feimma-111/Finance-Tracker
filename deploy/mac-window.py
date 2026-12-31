"""What Finance Tracker.app runs when it has its own window: `main.py --window`.

deploy/make-mac-app.sh copies this into the app, where the app's own program
(deploy/mac-launcher.c) runs it. By then the project folder is there and macOS
lets the app read it.

Arguments: the project folder, and the port.
"""

import importlib.util
import os
import subprocess
import sys
from pathlib import Path


def main() -> None:
    project, port = Path(sys.argv[1]), sys.argv[2]
    log = os.open(Path.home() / "Library/Logs/Finance Tracker.log", os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
    os.dup2(log, 1)
    os.dup2(log, 2)

    if importlib.util.find_spec("webview") is None or not (project / "frontend/dist/index.html").is_file():
        # Something's been removed or not built yet. This opens it in your browser, building the website if needed.
        print("No window (pywebview or the built website is missing): opening Finance Tracker.command", flush=True)
        subprocess.run(["open", str(project / "Finance Tracker.command")])
        return

    os.chdir(project)
    sys.path.insert(0, str(project))
    from datetime import datetime

    from finance_tracker.cli import main as finance_tracker

    print(f"--- started {datetime.now():%c}", flush=True)
    finance_tracker(["--window", "--port", port])


main()
