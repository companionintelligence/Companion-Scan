#!/usr/bin/env python3
"""Tests for scripts/_exit_with_parent.py: a worker the server started stops when the server goes.

    python3 -I -B -m unittest discover -s tests/unit/python -p test_exit_with_parent.py

The worker here is a few lines of Python that call `exit_with_parent()` and start a child of their own. It is started
the way server/subprocess.ts starts the repo's workers: in a session of its own (`start_new_session`, which is what
Node's `detached` does) with a stdin pipe nobody writes to, and its stdout and stderr piped, as the runners pipe them.
The "server" is either this test, which closes the pipe, or a small Python process that the test kills outright, which
takes its end of the worker's stderr with it. Then the three workers are checked to call the helper first.
tests/unit/server/process_groups.test.ts starts the same worker from Node, through server/subprocess.ts.
"""
import contextlib
import importlib.util
import io
import os
import signal
import subprocess
import sys
import textwrap
import time
import types
import unittest
from pathlib import Path
from unittest import mock

SCRIPTS = Path(__file__).resolve().parents[3] / "scripts"
POSIX = os.name == "posix"

# Prints "<child pid> armed|not-armed" once it has started a child, then runs until it is stopped.
WORKER = textwrap.dedent(f"""
    import subprocess, sys, time
    sys.path.insert(0, {str(SCRIPTS)!r})
    from _exit_with_parent import exit_with_parent
    watching = exit_with_parent("test worker")
    child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"], stdin=subprocess.DEVNULL)
    print(child.pid, "armed" if watching else "not-armed", flush=True)
    time.sleep(60)
""")

# Starts WORKER as the server does, prints "<worker pid> <child pid> <armed>", then runs until it is killed. The worker's
# stderr is a pipe this server never reads, as the runners' is: killed, the server takes its end of that pipe with it.
SERVER = textwrap.dedent(f"""
    import subprocess, sys, time
    worker = subprocess.Popen([sys.executable, "-c", {WORKER!r}], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE, start_new_session=True)
    print(worker.pid, worker.stdout.readline().decode().strip(), flush=True)
    time.sleep(60)
""")


def running(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def gone(pid, seconds=5.0):
    until = time.monotonic() + seconds
    while running(pid):
        if time.monotonic() > until:
            return False
        time.sleep(0.05)
    return True


def kill_quietly(*pids):
    for pid in pids:
        with contextlib.suppress(OSError):
            os.kill(pid, signal.SIGKILL)


@unittest.skipUnless(POSIX, "the server starts no process groups on Windows")
class ExitWithParent(unittest.TestCase):
    def start_worker(self, **popen):
        # stdout and stderr piped, as the runners pipe them.
        worker = subprocess.Popen([sys.executable, "-c", WORKER], stdout=subprocess.PIPE, stderr=subprocess.PIPE, **popen)
        child_pid, state = worker.stdout.readline().decode().split()

        def stop():
            kill_quietly(int(child_pid))
            if worker.poll() is None:
                worker.kill()
            worker.wait(timeout=5)
            for stream in (worker.stdin, worker.stdout, worker.stderr):
                if stream and not stream.closed:
                    stream.close()

        self.addCleanup(stop)
        return worker, int(child_pid), state

    def test_a_worker_started_as_the_server_starts_it_stops_with_its_child_when_the_pipe_closes(self):
        worker, child, state = self.start_worker(stdin=subprocess.PIPE, start_new_session=True)
        self.assertEqual(state, "armed")
        time.sleep(0.3)
        self.assertIsNone(worker.poll(), "an open pipe is a server still there")
        worker.stdin.close()
        worker.wait(timeout=5)
        # The worker stops its own group with SIGTERM, which ends it too, or it exits 130 first.
        self.assertIn(worker.returncode, (-signal.SIGTERM, 130))
        self.assertTrue(gone(child), "the worker's child outlived it")
        self.assertIn("test worker: stdin closed", worker.stderr.read().decode())

    def test_the_stop_does_not_need_stderr(self):
        # A server that is gone has taken its end of the worker's stderr with it, so the line the worker prints before
        # it stops cannot be written (BrokenPipeError). It stops all the same.
        worker, child, state = self.start_worker(stdin=subprocess.PIPE, start_new_session=True)
        self.assertEqual(state, "armed")
        worker.stderr.close()
        worker.stdin.close()
        worker.wait(timeout=5)
        self.assertIn(worker.returncode, (-signal.SIGTERM, 130))
        self.assertTrue(gone(child), "the worker's child outlived it")

    def test_a_server_killed_outright_takes_its_worker_and_the_workers_child(self):
        # The case the helper is for. Before its line to stderr was guarded, the worker's thread died on that line here,
        # and the worker and its child ran on.
        server = subprocess.Popen([sys.executable, "-c", SERVER], stdout=subprocess.PIPE)
        worker_pid, child_pid, state = server.stdout.readline().decode().split()
        worker_pid, child_pid = int(worker_pid), int(child_pid)
        self.addCleanup(kill_quietly, server.pid, worker_pid, child_pid)
        self.addCleanup(server.stdout.close)
        self.assertEqual(state, "armed")
        server.kill()
        server.wait(timeout=5)
        self.assertTrue(gone(worker_pid), "the worker outlived the server")
        self.assertTrue(gone(child_pid), "the worker's child outlived the server")

    def test_a_worker_run_some_other_way_is_not_watched(self):
        # A stdin pipe without a session of its own: a worker a test or another program started.
        worker, _, state = self.start_worker(stdin=subprocess.PIPE)
        self.assertEqual(state, "not-armed")
        worker.stdin.close()
        time.sleep(0.5)
        self.assertIsNone(worker.poll(), "a closed stdin stopped a worker the server did not start")
        # A session of its own, but no pipe: /dev/null, as a service or nohup gives.
        _, _, state = self.start_worker(stdin=subprocess.DEVNULL, start_new_session=True)
        self.assertEqual(state, "not-armed")


class TheWatch(unittest.TestCase):
    """The watching thread stops the worker however its read of stdin ends, without running anything here."""

    def test_end_of_file_an_error_and_anything_else_all_stop_the_worker(self):
        helper = load("_exit_with_parent")
        for name, read in (
            ("end of file", lambda fd, n: b""),
            ("a read error", mock.Mock(side_effect=OSError(9, "Bad file descriptor"))),
            ("anything else", mock.Mock(side_effect=RuntimeError("unexpected"))),
        ):
            with self.subTest(name):
                stops = []
                with mock.patch.object(helper.os, "read", read), \
                        mock.patch.object(helper, "_stop", lambda worker: stops.append(worker)):
                    try:
                        helper._watch("test worker")
                    except RuntimeError:
                        pass
                self.assertEqual(stops, ["test worker"])

    @unittest.skipUnless(POSIX, "the server starts no process groups on Windows")
    def test_a_stderr_that_cannot_be_written_does_not_keep_the_group_from_being_stopped(self):
        helper = load("_exit_with_parent")
        broken = mock.Mock()
        broken.write.side_effect = BrokenPipeError(32, "Broken pipe")
        calls = []
        with mock.patch.object(helper.sys, "stderr", broken), \
                mock.patch.object(helper.os, "killpg", lambda pgid, sig: calls.append(("killpg", pgid, sig))), \
                mock.patch.object(helper.os, "_exit", lambda code: calls.append(("exit", code))):
            helper._stop("test worker")
        self.assertEqual(calls, [("killpg", os.getpid(), signal.SIGTERM), ("exit", helper.STOPPED)])


def load(name, stand_ins=()):
    """Loads scripts/<name>.py as a module, with an empty module standing in for each of `stand_ins` not installed."""
    added = [m for m in stand_ins if importlib.util.find_spec(m) is None and m not in sys.modules]
    for m in added:
        sys.modules[m] = types.ModuleType(m)
    try:
        spec = importlib.util.spec_from_file_location(name, SCRIPTS / f"{name}.py")
        module = importlib.util.module_from_spec(spec)
        # Registered before it runs: a dataclass looks its module up there.
        sys.modules[name] = module
        spec.loader.exec_module(module)
        return module
    finally:
        for m in added:
            del sys.modules[m]


class WorkersCallItFirst(unittest.TestCase):
    """Each worker starts watching before it reads its arguments, so before anything slow."""

    def check(self, module, run):
        calls = []
        with mock.patch.object(module, "_exit_with_parent", lambda: calls.append("watch")), \
                mock.patch.dict(os.environ), contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaises(SystemExit) as stop:
                run()
        self.assertEqual(stop.exception.code, 0, "--help exits 0")
        self.assertEqual(calls, ["watch"])

    def test_panoptic_worker(self):
        module = load("panoptic_worker")
        with mock.patch.object(sys, "argv", ["panoptic_worker.py", "--help"]):
            self.check(module, module.main)

    def test_lingbot_map_worker(self):
        module = load("lingbot_map_worker")
        self.check(module, lambda: module.main(["--help"]))

    def test_floor_plan_worker(self):
        module = load("floor_plan_worker", stand_ins=("numpy",))
        with mock.patch.object(sys, "argv", ["floor_plan_worker.py", "--help"]):
            self.check(module, module.main)

    def test_a_worker_without_the_helper_beside_it_says_so_and_runs_on(self):
        for name in ("panoptic_worker", "lingbot_map_worker", "floor_plan_worker"):
            with self.subTest(name):
                module = load(name, stand_ins=("numpy",))
                err = io.StringIO()
                # None in sys.modules makes the import fail, as a copy deployed without the file would. The worker
                # then looks beside itself too, which adds its directory to sys.path: put back afterwards.
                with mock.patch.dict(sys.modules, {"_exit_with_parent": None}), \
                        mock.patch.object(sys, "path", list(sys.path)), contextlib.redirect_stderr(err):
                    module._exit_with_parent()
                self.assertIn("_exit_with_parent.py is not beside this worker", err.getvalue())

    def test_a_worker_whose_directory_is_not_on_sys_path_finds_the_helper_beside_it(self):
        # python -P or -I leaves the script's own directory off sys.path. The helper is found beside the worker anyway,
        # as _torch_device.py is. os.getsid is stubbed so that it never arms here, whatever started this test process.
        for name in ("panoptic_worker", "lingbot_map_worker", "floor_plan_worker"):
            with self.subTest(name):
                module = load(name, stand_ins=("numpy",))
                off_path = [p for p in sys.path if Path(p or ".").resolve() != SCRIPTS]
                err = io.StringIO()
                with mock.patch.object(sys, "path", off_path), mock.patch.dict(sys.modules), \
                        mock.patch.object(os, "getsid", lambda pid: -1, create=True), contextlib.redirect_stderr(err):
                    sys.modules.pop("_exit_with_parent", None)
                    module._exit_with_parent()
                    self.assertIn(str(SCRIPTS), sys.path)
                    self.assertIn("_exit_with_parent", sys.modules)
                self.assertEqual(err.getvalue(), "")


if __name__ == "__main__":
    unittest.main(verbosity=2)
