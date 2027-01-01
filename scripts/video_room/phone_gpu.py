"""Receive one private Scan archive via a trusted local HTTPS proxy and train it."""
import argparse
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import secrets
import signal
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
import threading
import time
from urllib.parse import urlsplit
import zipfile

from . import train_splat, worker
from .worker import MB, require

ROOM = '/v1/room'
FILES = {ROOM+'/room.ply': ('room.ply', 128*MB, 'application/octet-stream'),
         ROOM+'/quality.json': ('quality.json', 256*1024, 'application/json')}
SITE = 'https://scan.ci.computer'
# Keep the explicit native opt-ins aligned with server/origin.ts.
SHELLS = {'capacitor://localhost', 'https://localhost', 'tauri://localhost',
          'http://tauri.localhost', 'https://tauri.localhost'}
MAX_ARCHIVE = 72*MB


def origin(value, *, site=False):
    """No URL paths, credentials or extra URL components in the pairing text."""
    if site and value in SHELLS:
        return value
    require(re.fullmatch(r'https?://[a-z0-9.-]+(?::[1-9][0-9]{0,4})?', value))
    url = urlsplit(value)
    local = url.hostname in ('localhost', '127.0.0.1')
    require((value == SITE or not site or local) and (local or url.scheme == 'https'))
    require(url.port != (443 if url.scheme == 'https' else 80))
    require(all(re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?', part)
                for part in url.hostname.split('.')))
    return value


def one_segment(path):
    # Reject archives spanning rooms, resets or export parts before starting
    # the trainer. Its unpack() and inventory() still verify every file and pose.
    with zipfile.ZipFile(path) as z:
        entries = z.infolist()
        require(19 <= len(entries) <= 481)
        names = {f.orig_filename for f in entries}
        require(len(names) == len(entries))
        require(all(train_splat.ENTRY.fullmatch(n) for n in names))
        base = '/'.join(entries[0].orig_filename.split('/')[:2])+'/'
        require(base+'poses.json' in names)
        require(all(n.startswith(base+'part-1/') for n in names-{base+'poses.json'}))


class Receiver(ThreadingHTTPServer):
    """A capability identifies exactly one accepted upload for this process."""
    daemon_threads = False

    def __init__(self, output, *, port=8765, site=SITE, public=None, minutes=360):
        self.output = worker.root(output)
        require(self.output.parent.is_dir() and not self.output.exists())
        self.sites = {origin(s, site=True) for s in ([site] if isinstance(site, str) else site)}
        require(self.sites)
        require(1 <= minutes <= 720 and 0 <= port <= 65535)
        self.expires = time.monotonic()+60*minutes
        self.secret = secrets.token_urlsafe(32)
        self.state = dict(state='idle')
        self.digests = {}
        self.lock = threading.Lock()
        self.slots = threading.BoundedSemaphore(4)
        self.stopping = threading.Event()
        if public is not None:
            public = origin(public)
        super().__init__(('127.0.0.1', port), Handler)
        local = '127.0.0.1:'+str(self.server_port)
        self.address = public or 'http://'+local
        self.hosts = {local, 'localhost:'+str(self.server_port), urlsplit(self.address).netloc}

    def alive(self):
        return not self.stopping.is_set() and time.monotonic() < self.expires

    def process_request(self, request, client_address):
        if not self.slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
        request.settimeout(30)
        super().process_request(request, client_address)

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.slots.release()

    def handle_error(self, request, client_address):
        # Never log an HTTP request, including malformed headers or URL.
        pass

    def server_close(self):
        self.stopping.set()
        super().server_close()

    def progress(self, state):
        with self.lock:
            self.state = dict(state=state, sha256=self.state['sha256'])

    def train(self, path):
        # The network process never decodes images. A private child runs the
        # existing archive validator, solver, Brush and withheld-image checks.
        result = path.parent/'result'
        cmd = [sys.executable, '-u', '-m', 'scripts.video_room.train_splat',
               str(path), str(result), '--archive']
        require(self.alive())
        self.progress('solving')
        with subprocess.Popen(cmd, cwd=worker.HERE.parents[1], stdin=subprocess.DEVNULL,
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                              start_new_session=os.name == 'posix') as process:
            # Do not keep an unbounded log or include arbitrary trainer text in status.
            def relay():
                for line in process.stdout:
                    if line.startswith(b'Training '):
                        self.progress('training')
                    elif line.startswith(b'Rendering the saved model'):
                        self.progress('checking')

            reader = threading.Thread(target=relay, daemon=True)
            reader.start()
            try:
                while process.poll() is None and self.alive():
                    self.stopping.wait(.25)
            finally:
                if process.poll() is None:
                    if os.name == 'posix':
                        os.killpg(process.pid, signal.SIGKILL)
                    else:
                        process.kill()
                process.wait()
                reader.join()
        require(process.returncode in (0, 3))
        jobs = worker.children(result, 1)
        require(jobs)
        directory = result/jobs.pop()
        require(worker.children(directory, 2) == {'room.ply', 'quality.json'})
        files = {}
        for name, cap, _ in FILES.values():
            data = worker.read(directory/name, cap)
            files[name] = worker.digest(data)
            if name == 'quality.json':
                report = json.loads(data, object_pairs_hook=worker.unique)
        passed = process.returncode == 0
        require(report['schema'] == 'companion.trained-room.v1' and
                report['sha256'] == files['room.ply'] and
                report['bytes'] == (directory/'room.ply').stat().st_size and
                report['iterations'] == train_splat.STEPS and report['quality']['passed'] is passed)
        status = dict(state='ready' if passed else 'review', sha256=self.state['sha256'],
                      wideView=report['wideView'])
        with self.lock:
            require(self.alive() and worker.root(self.output) == self.output and not self.output.exists())
            directory.rename(self.output)
            self.digests, self.state = files, status


class Handler(BaseHTTPRequestHandler):
    server: Receiver

    def log_message(self, *args):
        pass

    def send_error(self, code, *args):
        # BaseHTTPRequestHandler would otherwise echo unsupported methods.
        self.reply(code)

    def header(self, key):
        values = self.headers.get_all(key, [])
        return values[0] if len(values) == 1 else ''

    def reply(self, code, body=b'', media='application/json'):
        self.close_connection = True
        self.send_response(code)
        self.send_header('Cache-Control', 'private, no-store')
        self.send_header('Connection', 'close')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Vary', 'Origin')
        if hasattr(self, 'headers') and self.header('Origin') in self.server.sites:
            self.send_header('Access-Control-Allow-Origin', self.header('Origin'))
            if code == 204:
                self.send_header('Access-Control-Allow-Methods', 'GET, POST')
                self.send_header('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Scan-SHA256, '
                                 'Cache-Control, Pragma')
                self.send_header('Access-Control-Allow-Private-Network', 'true')
        if code != 204:
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Content-Type', media)
        self.end_headers()
        if body:
            self.wfile.write(body)

    def allowed(self):
        server = self.server
        if (self.header('Origin') not in server.sites or self.header('Host') not in server.hosts
                or self.path not in (ROOM, *FILES) or not server.alive()):
            self.reply(403)
            return False
        if self.command != 'OPTIONS' and not secrets.compare_digest(
                self.header('Authorization').encode('latin-1'), ('Bearer '+server.secret).encode()):
            self.reply(401)
            return False
        return True

    def do_OPTIONS(self):
        if self.allowed():
            self.reply(204)

    def do_GET(self):
        if not self.allowed():
            return
        server = self.server
        with server.lock:
            status = server.state
            files = server.digests
        if self.path == ROOM:
            return self.reply(200, worker.encode(status))
        name, cap, media = FILES[self.path]
        if name not in files:
            return self.reply(404)
        try:
            require(worker.root(server.output) == server.output)
            data = worker.read(server.output/name, cap)
            require(worker.digest(data) == files[name] and server.alive())
        except worker.ERRORS:
            return self.reply(409)
        self.reply(200, data, media)

    def do_POST(self):
        if not self.allowed():
            return
        server = self.server
        if self.path != ROOM:
            return self.reply(405)
        length = self.header('Content-Length')
        digest = self.header('X-Scan-SHA256')
        if (self.header('Content-Type') != 'application/zip'
                or 'Transfer-Encoding' in self.headers or 'Content-Encoding' in self.headers
                or not re.fullmatch('[1-9][0-9]{0,8}', length)
                or not re.fullmatch('[0-9a-f]{64}', digest)):
            return self.reply(400)
        if int(length) > MAX_ARCHIVE:
            return self.reply(413)
        with TemporaryDirectory(prefix='.scan-phone-', dir=server.output.parent) as scratch:
            path = Path(scratch)/'input.zip'
            hasher = hashlib.sha256()
            remaining = int(length)
            deadline = time.monotonic()+300
            with path.open('xb') as upload:
                while remaining:
                    chunk = self.rfile.read1(min(remaining, MB))
                    if not chunk or not server.alive() or time.monotonic() >= deadline:
                        return self.reply(400)
                    upload.write(chunk)
                    hasher.update(chunk)
                    remaining -= len(chunk)
            if hasher.hexdigest() != digest:
                return self.reply(400)
            with server.lock:
                status = server.state
                if status['state'] == 'idle':
                    try:
                        one_segment(path)
                        require(server.alive())
                    except (zipfile.BadZipFile, *worker.ERRORS):
                        return self.reply(400)
                    server.state = dict(state='queued', sha256=digest)
            if status['state'] != 'idle':
                if status['sha256'] != digest:
                    return self.reply(409)
                return self.reply(200, worker.encode(status))
            try:
                self.reply(202, worker.encode(server.state))
                # A proxy must be able to finish the response immediately,
                # even when training runs for hours on this request thread.
                self.connection.shutdown(socket.SHUT_WR)
            finally:
                # A disconnect while delivering the acknowledgement must not
                # lose an accepted job. Retries only return the current state.
                try:
                    server.train(path)
                except Exception:
                    server.progress('failed')


def serve(args):
    require(args.pair_file is not None or sys.stdout.isatty())
    train_splat.brush_binary()
    with Receiver(args.output, port=args.port, site=args.site or SITE, public=args.origin,
                  minutes=args.ttl_minutes) as server:
        pair = server.address+'#'+server.secret+'\n'
        if args.pair_file:
            target = worker.root(args.pair_file)
            require(target != server.output)
            fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, 'wb') as file:
                file.write(pair.encode())
        else:
            print('Private one-room pairing. Keep this off the web and out of chat.')
            print(pair, end='', flush=True)
        server.timeout = .5
        while server.alive():
            server.handle_request()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path, help='Unused output folder in an existing private directory')
    parser.add_argument('--port', type=int, default=8765, help='Loopback port. Zero chooses a free port.')
    parser.add_argument('--origin', help='Private HTTPS origin forwarding to this loopback port')
    parser.add_argument('--site', action='append', help='Allowed Scan origin. Repeat for multiple devices. '
                        'Defaults to only the published site when omitted.')
    parser.add_argument('--pair-file', type=Path, help='Write the secret to a new private file instead of the terminal')
    parser.add_argument('--ttl-minutes', type=int, default=360, help='Stop after 1–720 minutes, including training')
    args = parser.parse_args()
    if os.name == 'posix':
        os.umask(0o077)
        # Run the same private scratch and trainer cleanup on service stop
        # as on Ctrl+C, even with an active Brush child process.
        signal.signal(signal.SIGTERM, signal.default_int_handler)
    try:
        serve(args)
    except KeyboardInterrupt:
        return 0
    except train_splat.ERRORS:
        parser.error('Check Brush 0.3.0, the port, trusted origins, paths and terminal or --pair-file.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
