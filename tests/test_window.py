"""The Mac window's server, port checks and fallbacks (finance_tracker/window.py).

The window itself needs a Mac, pywebview and a screen, so it isn't opened here."""

import contextlib
import importlib.util
import io
import os
import socket
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from unittest import mock

from finance_tracker import cli, window

HAS_WEB = all(importlib.util.find_spec(name) for name in ("fastapi", "uvicorn", "httpx"))


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@contextlib.contextmanager
def another_program(status=200, body=b"<html>hello</html>"):
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(status)
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever)
    thread.start()
    try:
        yield server.server_address[1]
    finally:
        server.shutdown()
        thread.join()
        server.server_close()


class LinkTests(unittest.TestCase):
    def test_only_the_app_itself_stays_in_the_window(self):
        home = "http://127.0.0.1:8000"
        for url in ("http://127.0.0.1:8000/", "http://127.0.0.1:8000/#/ask", "about:blank", "blob:http://127.0.0.1:8000/1"):
            self.assertFalse(window.is_outside(url, home), url)
        for url in ("https://example.com/", "http://127.0.0.1:9000/", "https://127.0.0.1:8000/",
                    "http://127.0.0.1:8000.example.com/", "http://127.0.0.1:8000@example.com/"):
            self.assertTrue(window.is_outside(url, home), url)


class PortTests(unittest.TestCase):
    def test_who_is_on_the_port(self):
        self.assertIsNone(window.whats_on(free_port()))
        with another_program() as port:
            self.assertEqual(window.whats_on(port), "other")
        with another_program(status=404) as port:
            self.assertEqual(window.whats_on(port), "other")
        with another_program(body=b'["passcode_set"]') as port:
            self.assertEqual(window.whats_on(port), "other")
        with another_program(body=b'{"passcode_set": true, "signed_in": false}') as port:
            self.assertEqual(window.whats_on(port), "ours")


class FallbackTests(unittest.TestCase):
    def test_says_what_is_missing(self):
        with mock.patch.object(window.sys, "platform", "linux"):
            self.assertIn("only for Macs", window.whats_missing())
        with mock.patch.object(window.sys, "platform", "darwin"):
            with mock.patch.object(window.importlib.util, "find_spec", return_value=None):
                self.assertIn("requirements-mac.txt", window.whats_missing())
            with mock.patch.object(window.importlib.util, "find_spec", return_value=object()):
                self.assertEqual(window.whats_missing(), "")

    @unittest.skipUnless(HAS_WEB, "needs the web packages")
    def test_without_pywebview_it_opens_the_browser(self):
        with tempfile.TemporaryDirectory() as folder:
            db = os.path.join(folder, "t.db")
            with mock.patch("finance_tracker.window.whats_missing", return_value="No pywebview."), \
                    mock.patch("finance_tracker.api.serve") as serve, \
                    contextlib.redirect_stdout(io.StringIO()) as out:
                cli.main(["--window", "--port", "8123", "--db", db])
        serve.assert_called_once_with(db, port=8123, open_browser=True)
        self.assertIn("No pywebview. Opening it in your browser instead.", out.getvalue())

    @unittest.skipUnless(HAS_WEB, "needs the web packages")
    def test_the_window_gets_your_choices_and_its_exit_code_is_used(self):
        with tempfile.TemporaryDirectory() as folder:
            db = os.path.join(folder, "t.db")
            with mock.patch("finance_tracker.window.whats_missing", return_value=""), \
                    mock.patch("finance_tracker.window.run", return_value=1) as run, \
                    self.assertRaises(SystemExit) as ended:
                cli.main(["--window", "--port", "8123", "--db", db])
        run.assert_called_once_with(db, port=8123, chose_db=True)
        self.assertEqual(ended.exception.code, 1)

    def test_leaving_only_cuts_off_what_would_keep_the_program_open(self):
        with mock.patch.object(window.os, "_exit", side_effect=RuntimeError("cut off")) as cut_off:
            with self.assertRaises(SystemExit) as ended:
                window.leave(0)
            self.assertEqual(ended.exception.code, 0)
            cut_off.assert_not_called()

            finish = threading.Event()
            slow = threading.Thread(target=finish.wait)
            slow.start()
            try:
                with self.assertRaisesRegex(RuntimeError, "cut off"):
                    window.leave(1)
                cut_off.assert_called_once_with(1)
            finally:
                finish.set()
                slow.join()

    @unittest.skipUnless(HAS_WEB, "needs the web packages")
    def test_web_alone_opens_nothing(self):
        with tempfile.TemporaryDirectory() as folder:
            db = os.path.join(folder, "t.db")
            with mock.patch("finance_tracker.api.serve") as serve, mock.patch("finance_tracker.window.run") as run:
                cli.main(["--web", "--db", db])
        serve.assert_called_once_with(db, port=8000, open_browser=False)
        run.assert_not_called()


@unittest.skipUnless(HAS_WEB, "needs the web packages")
class ServerTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.db = os.path.join(folder.name, "t.db")
        site = os.path.join(folder.name, "dist")
        os.mkdir(site)
        with open(os.path.join(site, "index.html"), "w") as f:
            f.write("<html></html>")
        patch = mock.patch("finance_tracker.api.FRONTEND_DIST", window.Path(site))
        patch.start()
        self.addCleanup(patch.stop)

    def test_starts_answers_and_lets_go_of_the_port(self):
        server = window.Server(self.db, 0)
        server.start()
        self.assertEqual(window.whats_on(server.port), "ours")
        server.stop()
        self.assertFalse(server.thread.is_alive())
        self.assertIsNone(window.whats_on(server.port))
        server.stop()  # closing the window and quitting can both ask

        again = window.Server(self.db, server.port)  # the port is free for next time
        again.start()
        again.stop()

    def test_a_taken_port_is_explained(self):
        with another_program() as port:
            with self.assertRaises(window.WindowError) as caught:
                window.Server(self.db, port)
        self.assertIn(f"Port {port} can't be used", str(caught.exception))

    def run_and_listen(self, **kwargs):
        said = []
        with mock.patch.object(window, "_complain", said.append), mock.patch.object(window, "_show") as show, \
                mock.patch.object(window, "_background", return_value="#ffffff"), \
                contextlib.redirect_stdout(io.StringIO()):
            code = window.run(self.db, **kwargs)
        return code, said, show

    def test_never_shows_another_programs_page(self):
        with another_program() as port:
            code, said, show = self.run_and_listen(port=port)
        self.assertEqual(code, 1)
        self.assertIn("Another program is using port", said[0])
        show.assert_not_called()

    def test_shows_the_one_already_running_unless_you_chose_the_data(self):
        with another_program(body=b'{"passcode_set": true}') as port:
            code, said, show = self.run_and_listen(port=port)
            self.assertEqual((code, said), (0, []))
            self.assertEqual(show.call_args.args[0], f"http://127.0.0.1:{port}")
            self.assertIsNone(show.call_args.args[2])  # not ours to stop

            code, said, show = self.run_and_listen(port=port, chose_db=True)
        self.assertEqual(code, 1)
        self.assertIn("already running", said[0])
        show.assert_not_called()

    def test_the_server_stops_even_if_the_window_fails(self):
        port = free_port()
        said = []
        with mock.patch.object(window, "_complain", said.append), \
                mock.patch.object(window, "_background", return_value="#ffffff"), \
                mock.patch.object(window, "_show", side_effect=RuntimeError("no screen")), \
                contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(window.run(self.db, port=port), 1)
        self.assertIn("no screen", said[0])
        self.assertIsNone(window.whats_on(port))


if __name__ == "__main__":
    unittest.main()
