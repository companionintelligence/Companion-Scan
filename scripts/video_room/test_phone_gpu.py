"""HTTP integration of one private upload. No camera, network service or GPU needed."""
from concurrent.futures import ThreadPoolExecutor
import contextlib
from http.client import HTTPConnection, RemoteDisconnected
import io
import json
import os
from pathlib import Path
from types import SimpleNamespace
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
import zipfile

from . import phone_gpu as app
from .worker import digest, encode


def archive(count=18, split=False):
    buf = io.BytesIO()
    root = 'walk-1/room-3-epoch-4/'
    with zipfile.ZipFile(buf, 'w') as z:
        frames = []
        for i in range(count):
            name = f'part-1/frame-{i:06d}.jpg'
            prefix = root if not split or i else 'walk-1/room-4-epoch-5/'
            z.writestr(prefix+name, b'\xff\xd8\xffJPEG\xff\xd9')
            frames.append(dict(file=name, position=[i/100, 0, 0], rotation=[0, 0, 0, 1], timestamp=i))
        z.writestr(root+'poses.json', encode(dict(version=1, frames=frames)))
    return buf.getvalue()


class Stub:
    """Model the existing CLI process boundary without invoking Brush."""
    def __init__(self, output, code, hold=False, mismatch=False):
        self.returncode = code
        self.release = threading.Event()
        if not hold:
            self.release.set()
        self.stdout = io.BytesIO(b'Training 30000 steps on 8 cameras. 10/10 checks placed.\n')
        if code in (0, 3):
            output.mkdir(parents=True)
            self.ply = b'private test PLY data'
            (output/'room.ply').write_bytes(self.ply)
            self.report = dict(schema='companion.trained-room.v1', sha256=digest(b'' if mismatch else self.ply),
                               bytes=len(self.ply), quality=dict(passed=code == 0), iterations=30000,
                               wideView=dict(supported=6700, samples=9216))
            (output/'quality.json').write_bytes(encode(self.report))

    def poll(self):
        return self.returncode if self.release.is_set() else None

    def wait(self):
        return self.returncode


class ReceiverTest(unittest.TestCase):
    def setUp(self):
        private = tempfile.TemporaryDirectory()
        self.addCleanup(private.cleanup)
        self.root = Path(private.name).resolve()
        self.output = self.root/'result'
        self.server = app.Receiver(self.output, port=0, site=[app.SITE, 'capacitor://localhost'])
        self.addCleanup(self.server.server_close)
        self.thread = threading.Thread(target=self.server.serve_forever, args=(.01,))
        self.thread.start()
        self.addCleanup(self.thread.join)
        self.addCleanup(self.server.shutdown)
        self.walk = archive()

    def request(self, method='GET', path=app.ROOM, body=None, **overrides):
        headers = {'Origin': app.SITE, 'Authorization': 'Bearer '+self.server.secret}
        if body is not None:
            headers.update({'Content-Type': 'application/zip', 'X-Scan-SHA256': digest(body)})
        headers.update(overrides)
        conn = HTTPConnection(*self.server.server_address, timeout=3)
        try:
            conn.request(method, path, body=body, headers={k: v for k, v in headers.items() if v is not None})
            response = conn.getresponse()
            return response.status, response.read(), response.headers
        finally:
            conn.close()

    def wait_for(self, state):
        end = time.monotonic()+3
        while time.monotonic() < end:
            code, body, _ = self.request()
            if code == 200 and json.loads(body)['state'] == state:
                return json.loads(body)
            time.sleep(.01)
        self.fail(f'Expected {state} state.')

    def child(self, code, hold=False, mismatch=False):
        def run(cmd, **kwargs):
            self.assertEqual(cmd[3], 'scripts.video_room.train_splat')
            self.assertEqual(cmd[-1], '--archive')
            self.assertEqual(Path(cmd[-3]).read_bytes(), self.walk)
            self.assertNotIn(self.server.secret, str(cmd))
            self.fake = Stub(Path(cmd[-2])/'walk-1-room-3-epoch-4-part-1', code, hold, mismatch)
            self.addCleanup(self.fake.release.set)
            return contextlib.nullcontext(self.fake)
        return patch.object(app.subprocess, 'Popen', side_effect=run)

    def test_loopback_site_and_bearer_required(self):
        self.assertEqual(self.server.server_address[0], '127.0.0.1')
        self.assertRegex(self.server.secret, '^[a-zA-Z0-9_-]{43}$')
        for headers in [{'Authorization': None}, {'Authorization': 'Bearer unknown'},
                        {'Origin': 'https://unexpected.invalid'}, {'Origin': None},
                        {'Host': 'unexpected.invalid'}]:
            for method in ('GET', 'POST'):
                code, body, _ = self.request(method, **headers)
                self.assertIn(code, (401, 403))
                self.assertFalse(body)
        for path in ('/', app.ROOM+'?token=private', app.ROOM+'/../walk.zip', app.ROOM+'/poses.json'):
            self.assertEqual(self.request(path=path)[0], 403)
        self.assertEqual(self.wait_for('idle'), dict(state='idle'))
        self.assertFalse(list(self.root.iterdir()))

    def test_preflight_allows_only_the_chosen_origin(self):
        code, _, h = self.request('OPTIONS', Authorization=None)
        self.assertEqual(code, 204)
        self.assertEqual(h['Access-Control-Allow-Origin'], app.SITE)
        self.assertIn('X-Scan-SHA256', h['Access-Control-Allow-Headers'])
        self.assertNotIn('Access-Control-Allow-Credentials', h)
        code, _, h = self.request('OPTIONS', Origin='https://other.invalid')
        self.assertEqual(code, 403)
        self.assertNotIn('Access-Control-Allow-Origin', h)
        self.assertEqual(self.request()[2]['Cache-Control'], 'private, no-store')

    def test_native_origins_require_exact_opt_in_and_same_bearer(self):
        ios = 'capacitor://localhost'
        self.assertEqual(self.request('OPTIONS', Origin=ios, Authorization=None)[2]['Access-Control-Allow-Origin'], ios)
        self.assertEqual(self.request(Origin=ios)[0], 200)
        self.assertEqual(self.request(Origin=ios, Authorization=None)[0], 401)
        for denied in ['capacitor://other', 'null', 'https://localhost', 'tauri://localhost']:
            self.assertEqual(self.request(Origin=denied)[0], 403)
        for shell in app.SHELLS:
            self.assertEqual(app.origin(shell, site=True), shell)
        with app.Receiver(self.output, port=0) as local:
            self.assertEqual(local.sites, {app.SITE})
        with app.Receiver(self.output, port=0, site=['https://localhost']) as native:
            self.assertEqual(native.sites, {'https://localhost'})

    def test_bad_content_never_claims_upload(self):
        for body, overrides in [(b'not a ZIP', {}), (archive(17), {}), (archive(split=True), {}),
                                (archive(481), {}), (self.walk, {'X-Scan-SHA256': '0'*64}),
                                (self.walk, {'Content-Type': 'text/plain'}),
                                (self.walk, {'Content-Encoding': 'gzip'})]:
            self.assertEqual(self.request('POST', body=body, **overrides)[0], 400)
        self.assertEqual(self.request('POST', body=b'', **{'Content-Length': str(app.MAX_ARCHIVE+1)})[0], 413)
        self.assertEqual(self.wait_for('idle'), dict(state='idle'))
        self.assertFalse(self.output.exists())

    def test_duplicate_retries_race_and_may_poll_while_training(self):
        with self.child(0, hold=True) as child:
            with ThreadPoolExecutor(max_workers=2) as workers:
                codes = list(workers.map(lambda _: self.request('POST', body=self.walk)[0], range(2)))
            self.assertEqual(sorted(codes), [200, 202])
            active = self.wait_for('training')
            self.assertEqual(active['sha256'], digest(self.walk))
            self.assertFalse(self.output.exists())
            self.assertEqual(self.request(path=app.ROOM+'/room.ply')[0], 404)
            self.assertEqual(self.request('POST', body=archive(19))[0], 409)
            self.fake.release.set()
            result = self.wait_for('ready')
            self.assertEqual(result['wideView'], self.fake.report['wideView'])
            self.assertEqual(self.request('POST', body=self.walk)[0], 200)
            self.assertEqual(self.request('POST', body=archive(19))[0], 409)
            child.assert_called_once()
        for name, expected in [('room.ply', self.fake.ply), ('quality.json', encode(self.fake.report))]:
            path = app.ROOM+'/'+name
            self.assertEqual(self.request(path=path, Authorization='Bearer wrong')[0], 401)
            self.assertEqual(self.request(path=path)[:2], (200, expected))
            (self.output/name).write_bytes(b'altered')
            self.assertEqual(self.request(path=path)[0], 409)
        self.server.expires = 0
        self.assertEqual(self.request()[0], 403)
        self.assertEqual(self.request(path=app.ROOM+'/room.ply')[0], 403)

    def test_review_verdict_is_distinct(self):
        with self.child(3):
            self.assertEqual(self.request('POST', body=self.walk)[0], 202)
            self.wait_for('review')
            self.assertFalse(json.loads(self.request(path=app.ROOM+'/quality.json')[1])['quality']['passed'])

    def test_lost_acknowledgement_does_not_lose_or_duplicate_training(self):
        reply = app.Handler.reply

        def drop_ack(handler, code, *args):
            if code == 202:
                raise BrokenPipeError()
            return reply(handler, code, *args)

        with self.child(0) as child, patch.object(app.Handler, 'reply', drop_ack):
            with self.assertRaises(RemoteDisconnected):
                self.request('POST', body=self.walk)
            self.wait_for('ready')
            self.assertEqual(self.request('POST', body=self.walk)[0], 200)
            child.assert_called_once()

    def test_destination_created_during_training_is_preserved(self):
        with self.child(0, hold=True):
            self.assertEqual(self.request('POST', body=self.walk)[0], 202)
            self.wait_for('training')
            self.output.mkdir()
            (self.output/'saved').write_bytes(b'existing')
            self.fake.release.set()
            self.wait_for('failed')
        self.assertEqual((self.output/'saved').read_bytes(), b'existing')
        self.assertEqual(self.request(path=app.ROOM+'/room.ply')[0], 404)

    def test_child_failure_is_terminal_and_no_private_error_text(self):
        with self.child(1) as child:
            self.assertEqual(self.request('POST', body=self.walk)[0], 202)
            self.assertEqual(self.wait_for('failed'), dict(state='failed', sha256=digest(self.walk)))
            self.assertEqual(self.request('POST', body=self.walk)[0], 200)
            child.assert_called_once()
        self.assertFalse(self.output.exists())
        self.assertEqual(self.request(path=app.ROOM+'/quality.json')[0], 404)

    def test_corrupt_pair_never_exposed(self):
        with self.child(0, mismatch=True):
            self.assertEqual(self.request('POST', body=self.walk)[0], 202)
            self.wait_for('failed')
        self.assertFalse(self.output.exists())

    def test_origins_and_output(self):
        for invalid in ['http://0.0.0.0', 'http://gpu.local', 'https://gpu.test/',
                        'https://user:pwd@gpu.test', 'https://gpu.test#oops', 'http://localhost:67777']:
            with self.assertRaises(ValueError):
                app.origin(invalid)
        with self.assertRaises(ValueError):
            app.origin('https://different.invalid', site=True)
        with app.Receiver(self.output, port=0, public='https://gpu.test', site='http://localhost:9010') as r:
            self.assertEqual(r.address, 'https://gpu.test')
            self.assertNotEqual(r.secret, self.server.secret)
        self.output.mkdir()
        with self.assertRaises(ValueError):
            app.Receiver(self.output)

    def test_pairing_never_goes_to_redirected_stdout_or_existing_files(self):
        args = SimpleNamespace(output=self.output, port=0, origin=None, site=app.SITE,
                               ttl_minutes=10, pair_file=None)
        with contextlib.redirect_stdout(io.StringIO()) as stdout, \
             patch.object(app.train_splat, 'brush_binary'), patch.object(app.Receiver, 'alive', return_value=False):
            with self.assertRaises(ValueError):
                app.serve(args)
            args.pair_file = self.output
            with self.assertRaises(ValueError):
                app.serve(args)
            args.pair_file = self.root/'private-pair'
            app.serve(args)
            code = args.pair_file.read_text()
            self.assertTrue(code.startswith('http://127.0.0.1:') and len(code.strip().split('#')[-1]) == 43)
            if os.name == 'posix':
                self.assertEqual(args.pair_file.stat().st_mode & 0o077, 0)
            with self.assertRaises(FileExistsError):
                app.serve(args)
            self.assertTrue(code == args.pair_file.read_text())
            self.assertFalse(stdout.getvalue())
