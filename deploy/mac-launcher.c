/* The program inside Finance Tracker.app: Python, running start.py (which is
   deploy/mac-window.py).

   A shell script would be simpler, but not in an app: when the project is in
   Documents or on the Desktop, macOS asks you before letting an app read it,
   and for an app that is a script it refuses without ever asking. Running
   Python in here, rather than starting it from here, also gives the window
   this app's name, Dock icon and saved sign-in instead of Python's.

   deploy/make-mac-app.sh compiles this, and writes config.h (PROJECT, PORT). */

#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <mach-o/dyld.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include "config.h"

int Py_BytesMain(int argc, char **argv); /* what `python` itself runs */

/* Show a dialog instead of just disappearing. */
static int explain(const char *message) {
    fprintf(stderr, "%s\n", message);
    execl("/usr/bin/osascript", "osascript",
          "-e", "on run argv",
          "-e", "display dialog (item 1 of argv) buttons {\"OK\"} default button 1 with icon stop with title \"Finance Tracker\"",
          "-e", "end run", message, (char *)NULL);
    return 1;
}

int main(void) {
    char here[PATH_MAX], start[PATH_MAX + 32];
    uint32_t size = sizeof here;
    if (_NSGetExecutablePath(here, &size) != 0) return 1;
    *strrchr(here, '/') = '\0'; /* .../Finance Tracker.app/Contents/MacOS */
    snprintf(start, sizeof start, "%s/../Resources/start.py", here);

    /* The first look into the project folder: this is when macOS asks, and it waits for your answer. */
    int file = open(PROJECT "/main.py", O_RDONLY);
    if (file < 0) {
        return explain(errno == ENOENT
            ? "Couldn't find the Finance Tracker folder. Run deploy/make-mac-app.sh again from the project folder."
            : "macOS isn't letting Finance Tracker read its own folder. In System Settings, open Privacy & Security, "
              "then Files & Folders, and turn it on under Finance Tracker. Then open the app again.");
    }
    close(file);

    setenv("__PYVENV_LAUNCHER__", PROJECT "/.venv/bin/python", 1); /* with the project's packages */
    char *args[] = {"python", start, PROJECT, PORT, NULL};
    return Py_BytesMain(4, args);
}
