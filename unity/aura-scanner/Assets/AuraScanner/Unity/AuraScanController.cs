using System;
using System.Collections;
using AuraScanner.Core;
using UnityEngine;
#if UNITY_ANDROID && !UNITY_EDITOR
using UnityEngine.Android;
#endif

namespace AuraScanner.Runtime
{
    /// Runs one room scan on the Aura. Start opens a Companion Scan session. While the wearer walks, a pose-tagged keyframe
    /// goes up whenever they have moved or turned enough. Stop finalizes the session, and Withdraw deletes its frames on
    /// the server. The HUD is IMGUI, so no prefab is needed. Keyframe meta follows src/capture/keyframes.ts.
    public sealed class AuraScanController : MonoBehaviour
    {
        [Header("Server")]
        [Tooltip("Base URL of the Companion Scan server, with no trailing slash.")]
        [SerializeField] private string serverUrl = "http://localhost:8000";
        [Tooltip("Companion session token, sent as Authorization: Bearer. Needed when the server has sign-in on. Empty otherwise.")]
        [SerializeField] private string bearerToken = "";

        [Header("Keyframe trigger (as src/capture/keyframes.ts)")]
        [SerializeField] private float minIntervalSeconds = 1.2f;
        [SerializeField] private float minMoveMetres = 0.30f;
        [SerializeField] private float minTurnDegrees = 20f;

        [Header("Frames")]
        [Tooltip("Send generated JPEGs instead of camera frames. Tests the upload path only: those frames show no room.")]
        [SerializeField] private bool placeholderFrames = false;
        [SerializeField] private int requestedWidth = 1280;
        [SerializeField] private int requestedHeight = 720;
        [SerializeField] private int requestedFps = 15;
        [SerializeField, Range(1, 100)] private int jpegQuality = 80;
        [Tooltip("Vertical field of view written into the intrinsics. Not measured: calibrate on the device before relying on it.")]
        [SerializeField] private float fovYDegrees = 60f;

        /// The server refuses an index at or past this (server/main.ts, MAX_KEYFRAMES_PER_SESSION).
        private const int MaxKeyframesPerSession = 2000;
        /// After a failed upload, capture waits this long (the web client's OFFLINE_RETRY_MS).
        private const float RetryPauseSeconds = 10f;
        /// How long a stop lets the last upload land before it is cancelled (the web client drains for 5 s).
        private const float DrainSeconds = 5f;
        /// How long the camera permission prompt may take before the scan gives up.
        private const float PermissionWaitSeconds = 60f;

        private enum Phase { Idle, Opening, Recording, Finalizing, Withdrawing }

        private CompanionClient _client;
        private IFrameSource _frames;
        private KeyframeSchedule _schedule;
        private RoomGuide _guide;
        private Phase _phase = Phase.Idle;
        /// Bumped by Start and by Withdraw, so a coroutine that has been overtaken knows to stop.
        private int _run;
        /// True from Start until the session is open or abandoned. Start is refused meanwhile.
        private bool _setupInFlight;
        private string _sessionId;
        private string _lastSessionId;
        private int _nextIndex;
        private int _epoch;
        private bool _hasTracked;
        private bool _trackingLost;
        private bool _uploadInFlight;
        private int _sent;
        private int _failed;
        private float _pausedUntil;
        private string _lastError = "";
        private bool _details;
        private bool _finalized;

        /// Starts a scan. Pressing Start is the wearer's yes: frames go to serverUrl until Stop, Withdraw or the app pauses.
        public void StartScan()
        {
            if (_phase != Phase.Idle || _setupInFlight) return;
            if (_uploadInFlight)
            {
                _lastError = "the last upload is still finishing; try again in a moment";
                return;
            }
            if (!TryGetServerBase(out string baseUrl, out string urlError))
            {
                _lastError = urlError;
                return;
            }
            // Cancelling while opening can only withdraw the new session, never
            // the previous completed walk (possibly on a different server).
            _lastSessionId = null;
            _client = new CompanionClient(baseUrl, bearerToken);
            _schedule = new KeyframeSchedule(minIntervalSeconds, float.PositiveInfinity, minMoveMetres, minTurnDegrees);
            _lastError = "";
            _finalized = false;
            _phase = Phase.Opening;
            _setupInFlight = true;
            _run++;
            StartCoroutine(Open(_run));
        }

        /// Ends the walk. The last upload gets up to DrainSeconds to land, then the session is finalized on the server.
        public void StopScan()
        {
            if (_phase != Phase.Recording) return;
            _phase = Phase.Finalizing;
            _lastSessionId = _sessionId;
            StartCoroutine(Finalize(_run, _sessionId));
        }

        /// Withdraws consent. Nothing more is sent, the upload in flight is cancelled, and the session's frames are deleted
        /// on the server.
        public void WithdrawConsent()
        {
            if (_phase == Phase.Idle && _lastSessionId == null) return;
            _run++;
            string target = _sessionId ?? _lastSessionId;
            _sessionId = null;
            _lastSessionId = target;
            _client?.CancelUploads();
            ReleaseFrames();
            _finalized = false;
            _phase = Phase.Withdrawing;
            StartCoroutine(Delete(_run, target));
        }

        private IEnumerator Open(int run)
        {
            yield return Setup(run);
            _setupInFlight = false;
        }

        private IEnumerator Setup(int run)
        {
            CompanionClient client = _client;
            yield return PrepareFrames();
            if (run != _run)
            {
                ReleaseFrames();
                yield break;
            }
            if (_frames == null)
            {
                _phase = Phase.Idle;
                yield break;
            }

            ApiResult result = default;
            string sessionId = null;
            yield return client.CreateSession((r, id) =>
            {
                result = r;
                sessionId = id;
            });
            if (run != _run)
            {
                // Withdrawn while the session was being opened: its frames are deleted as soon as it exists.
                ReleaseFrames();
                if (!string.IsNullOrEmpty(sessionId)) yield return client.DeleteSession(sessionId, _ => { });
                yield break;
            }
            if (!result.Ok || string.IsNullOrEmpty(sessionId))
            {
                ReleaseFrames();
                _lastError = "could not open a session: " + result.Describe();
                _phase = Phase.Idle;
                yield break;
            }

            _sessionId = sessionId;
            _nextIndex = 0;
            _epoch = 0;
            _hasTracked = _trackingLost = false;
            _pausedUntil = 0;
            _guide = new RoomGuide();
            _sent = 0;
            _failed = 0;
            _schedule.Reset();
            _phase = Phase.Recording;
        }

        /// Starts the frame source: generated frames when asked, otherwise the camera. Camera permission is requested on
        /// Android and the scan waits for the answer.
        private IEnumerator PrepareFrames()
        {
            if (placeholderFrames)
            {
                _frames = new PlaceholderFrame();
                _frames.Start(requestedWidth, requestedHeight, requestedFps);
                yield break;
            }
#if UNITY_ANDROID && !UNITY_EDITOR
            if (!Permission.HasUserAuthorizedPermission(Permission.Camera))
            {
                Permission.RequestUserPermission(Permission.Camera);
                float deadline = Time.realtimeSinceStartup + PermissionWaitSeconds;
                while (!Permission.HasUserAuthorizedPermission(Permission.Camera) && Time.realtimeSinceStartup < deadline)
                {
                    yield return null;
                }
            }
#endif
            var camera = new WebCamFrameSource();
            if (camera.Start(requestedWidth, requestedHeight, requestedFps))
            {
                _frames = camera;
            }
            else
            {
                camera.Dispose();
                _lastError = "no camera frames: no camera was found, or permission was refused (see the README)";
            }
        }

        private void Update()
        {
            if (_phase != Phase.Recording || _frames == null) return;
            float now = Time.realtimeSinceStartup;
            if (!_uploadInFlight && _nextIndex >= MaxKeyframesPerSession)
            {
                _lastError = "the session reached the server's keyframe limit, so it was finalized";
                StopScan();
                return;
            }

            if (!HeadPoseSource.TryGetPose(out PoseF pose) || !RoomGuide.Valid(pose))
            {
                if (_hasTracked) _trackingLost = true;
                return;
            }
            if (_trackingLost)
            {
                // Tracking came back after a gap, possibly in a new coordinate frame: the epoch moves on.
                _epoch++;
                _guide = new RoomGuide();
                _trackingLost = false;
                _schedule.Reset();
            }
            _hasTracked = true;
            if (_uploadInFlight || now < _pausedUntil) return;

            if (!_schedule.ShouldCapture(now, pose, _frames is PlaceholderFrame ? -1 : _sent)) return;
            double timeMs = Time.realtimeSinceStartupAsDouble * 1000.0;
            if (!_frames.TryCapture(jpegQuality, out byte[] jpeg, out int width, out int height))
            {
                _schedule.Reset();
                return;
            }

            int index = _nextIndex++;
            var intrinsics = new FrameIntrinsics
            {
                FovYDeg = fovYDegrees,
                Aspect = (float)width / height,
                Width = width,
                Height = height,
                SourceWidth = width,
                SourceHeight = height,
            };
            string meta = KeyframeRecord.ToJson(index, timeMs,
                                                DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), _epoch, pose, intrinsics);
            _uploadInFlight = true;
            StartCoroutine(Upload(_sessionId, index, jpeg, meta, pose, _epoch, timeMs, intrinsics));
        }

        private IEnumerator Upload(string sessionId, int index, byte[] jpeg, string meta, PoseF pose, int epoch,
                                   double timeMs, FrameIntrinsics intrinsics)
        {
            ApiResult result = default;
            yield return _client.UploadKeyframe(sessionId, index, jpeg, meta, r => result = r);
            _uploadInFlight = false;
            if (sessionId != _sessionId) yield break; // stopped or withdrawn while this was in flight

            if (result.Ok)
            {
                _sent++;
                if (_phase == Phase.Recording && !_trackingLost && epoch == _epoch && !(_frames is PlaceholderFrame))
                    _guide.Accepted(pose, timeMs, intrinsics);
            }
            else
            {
                _failed++;
                _schedule.Reset(); // retry after the pause even if the wearer held still
                _lastError = "keyframe " + index + ": " + result.Describe();
                _pausedUntil = Time.realtimeSinceStartup + RetryPauseSeconds;
            }
        }

        private IEnumerator Finalize(int run, string sessionId)
        {
            float deadline = Time.realtimeSinceStartup + DrainSeconds;
            while (_uploadInFlight && run == _run && Time.realtimeSinceStartup < deadline) yield return null;
            if (run != _run) yield break; // withdrawn meanwhile: the withdrawal deletes the session

            if (_uploadInFlight) _client.CancelUploads();
            _sessionId = null;
            ReleaseFrames();
            ApiResult result = default;
            yield return _client.FinalizeSession(sessionId, r => result = r);
            if (run != _run) yield break;

            _phase = Phase.Idle;
            _finalized = result.Ok;
            if (!result.Ok) _lastError = "finalize failed: " + result.Describe();
        }

        private IEnumerator Delete(int run, string sessionId)
        {
            if (!string.IsNullOrEmpty(sessionId))
            {
                ApiResult result = default;
                yield return _client.DeleteSession(sessionId, r => result = r);
                _lastError = result.Ok || result.Status == 404
                    ? "consent withdrawn: the session's frames are deleted on the server"
                    : "the server did not confirm the delete: " + result.Describe();
            }
            if (run != _run) yield break;

            _lastSessionId = null;
            _phase = Phase.Idle;
        }

        private void OnGUI()
        {
            var width = Mathf.Clamp(Screen.width - 48f, 256f, 540f);
            GUILayout.BeginArea(new Rect(24f, 24f, width, Mathf.Min(540f, Screen.height - 48f)));
            bool recording = _phase == Phase.Recording;
            bool idle = _phase == Phase.Idle;
            string title = recording ? "Scanning" : _phase == Phase.Finalizing ? "Saving…"
                : _phase == Phase.Opening ? "Connecting…" : _phase == Phase.Withdrawing ? "Removing frames…"
                : _finalized ? (_sent > 0 ? "Scan saved" : "Session ended without views") : "Room scan";
            GUILayout.Label(title);
            if (recording || _finalized || _phase == Phase.Finalizing)
                GUILayout.Label(_sent + " views sent" + (_failed > 0 ? " · " + _failed + " failed" : ""));

            if (recording)
            {
                GUILayout.Label(_frames is PlaceholderFrame ? "Test images only. No room views recorded."
                    : Time.realtimeSinceStartup < _pausedUntil ? "Upload paused. Waiting to retry."
                    : !_hasTracked || _trackingLost ? "Hold still until tracking resumes."
                    : _guide.NextView);
            }
            if (_lastError.Length > 0) GUILayout.Label(_lastError);
            if (idle)
            {
                // Display the destination without ever reflecting URL credentials onto a headset panel.
                bool valid = TryGetServerBase(out string destination, out string problem);
                GUILayout.Label(valid ? "Starting sends camera views to " + destination : problem);
                GUI.enabled = valid && !_setupInFlight && !_uploadInFlight;
                if (GUILayout.Button("Start scan", GUILayout.Height(60))) StartScan();
                GUI.enabled = true;
            }
            else if (recording)
            {
                if (GUILayout.Button("Stop and save", GUILayout.Height(60))) StopScan();
            }

            _details = GUILayout.Toggle(_details, "Show capture details", GUILayout.Height(44));
            if (_details) GUILayout.Label("Next view " + _nextIndex + " · Tracking segment " + _epoch);
            if (_phase == Phase.Opening || recording || _phase == Phase.Finalizing || (idle && _lastSessionId != null))
            {
                GUILayout.Space(20);
                if (GUILayout.Button("Withdraw consent and delete session frames", GUILayout.Height(46)))
                    WithdrawConsent();
            }
            GUILayout.EndArea();
        }

        private void OnApplicationPause(bool paused)
        {
            // Leaving the app ends the walk, so the session is finalized with the frames it holds.
            if (paused) StopScan();
        }

        private void OnDisable()
        {
            ReleaseFrames();
        }

        private void ReleaseFrames()
        {
            if (_frames != null) _frames.Dispose();
            _frames = null;
        }

        /// Camera frames and bearer credentials must not leave the device over cleartext HTTP. Loopback remains available
        /// for Editor-only development; every remote endpoint must use HTTPS. Query and fragment components are rejected
        /// so credentials cannot be placed in the URL instead of the Authorization header.
        private bool TryGetServerBase(out string baseUrl, out string error)
        {
            baseUrl = (serverUrl ?? "").Trim().TrimEnd('/');
            error = "";
            if (!Uri.TryCreate(baseUrl, UriKind.Absolute, out Uri endpoint) ||
                (endpoint.Scheme != Uri.UriSchemeHttp && endpoint.Scheme != Uri.UriSchemeHttps))
            {
                error = "server URL must be an absolute HTTP or HTTPS URL";
                return false;
            }
            if (endpoint.UserInfo.Length > 0 || endpoint.Query.Length > 0 || endpoint.Fragment.Length > 0)
            {
                error = "server URL cannot contain credentials, a query or a fragment";
                return false;
            }
            if (endpoint.Scheme != Uri.UriSchemeHttps && !endpoint.IsLoopback)
            {
                error = "remote Companion Scan servers require HTTPS to protect camera frames and session tokens";
                return false;
            }
            return true;
        }
    }
}
