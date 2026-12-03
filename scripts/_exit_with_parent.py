"""Stop a worker when the server that started it goes away, shared by this repo's Python workers.

The server starts `panoptic_worker.py`, `lingbot_map_worker.py` and `floor_plan_worker.py` in a process group of
their own, and stops that group when it is stopped (`stopProcessGroupsOnExit` in `server/subprocess.ts`). A server
that is killed outright (SIGKILL, the OOM killer, a crash of Node itself) stops nothing. The next server stops what it
left running before it requeues the job (`stopLeftoverProcessGroups`), but until that server starts, the worker would
run on, on the GPU, for nobody.

So the server also gives each worker a stdin pipe it never writes to. The operating system closes the server's end
when the server process ends, however it ends, and a read of the worker's end then returns end-of-file.
`exit_with_parent()` reads it on a thread of its own and, at end-of-file, stops the worker's process group, which is
the worker and anything it started, as SplatKit's `scan-splat-solve --exit-with-parent` stops when its parent goes.
The stop does not depend on stderr, whose reader goes with the server too. The two Python workers that are not this
repo's (splat-detect's run_local.py, SenseNova's launcher) cannot call this, and run under server/exit_with_parent.ts,
which watches the pipe for them.

It watches only when stdin is a pipe or a socket and the worker leads a session of its own, which is how the server
starts it (`detached`, with a stdin pipe). A worker run by hand, by a test or by another program does not lead its
session (its shell or its parent does), so it is not watched, and an empty stdin there does not stop it. POSIX only:
the server starts no process groups on Windows, and nothing is watched there.

Leading underscore: an importable helper, not an entrypoint, with only the stdlib. It is deployed beside the workers,
as `_torch_device.py` is (`docs/pipelines/panoptic-scan.md`, the `Dockerfile`). A worker that cannot import it says so
on stderr and runs without it: the server still stops its group when the server is stopped normally.
"""
from __future__ import annotations

import os
import signal
import stat
import sys
import threading

# What the worker exits with if the SIGTERM to its group has not ended it: 130, "stopped", as scan-splat-solve uses.
STOPPED = 130


def started_by_the_server() -> bool:
    """Whether stdin is a pipe or a socket and this process leads its own session, as the server starts its workers."""
    if not hasattr(os, "getsid"):
        return False
    try:
        mode = os.fstat(0).st_mode
        leads_session = os.getsid(0) == os.getpid()
    except OSError:
        return False
    return leads_session and (stat.S_ISFIFO(mode) or stat.S_ISSOCK(mode))


def _stop(name: str) -> None:
    # The stop must not depend on stderr. The server pipes the worker's stderr, and that pipe goes with the server: a
    # write to it then raises BrokenPipeError (Python ignores SIGPIPE), which would end this thread before the group is
    # stopped, in the very case this is for.
    try:
        print(f"{name}: stdin closed, so the server that started this worker has gone; stopping", file=sys.stderr, flush=True)
    except (OSError, ValueError):
        pass
    # A session leader leads its process group too, so the group is the worker and whatever it started.
    try:
        os.killpg(os.getpid(), signal.SIGTERM)
    except OSError:
        pass
    os._exit(STOPPED)


def _watch(name: str) -> None:
    try:
        while os.read(0, 65536):
            pass
    except OSError:
        pass
    finally:
        # However the read ended, the worker can no longer tell that its server is there.
        _stop(name)


def exit_with_parent(name: str) -> threading.Thread | None:
    """Stop this worker when the server that started it is gone: when its stdin pipe reaches end-of-file.

    Returns the watching thread, or None when the worker was not started the way the server starts it, and nothing
    is watched. `name` starts the line printed on stderr before the stop. Call it first thing in a worker's main(),
    before anything slow, so that a server that dies while the worker loads its model is noticed too.
    """
    if not started_by_the_server():
        return None
    thread = threading.Thread(target=_watch, args=(name,), name="exit-with-parent", daemon=True)
    thread.start()
    return thread
