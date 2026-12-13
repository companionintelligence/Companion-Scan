//! "Solve on this Mac": the commands the editor (src/viewer/mac-splat-solve.ts) uses to give a scan's camera frames to
//! the bundled solver and read the splat back. The solver is `scan-splat-solve`, beside the app's executable, built
//! from mobile/ios/SplatKit by scripts/native/build-splat-solver.mjs; it runs the iPhone's on-device solve on a session
//! folder.
//!
//! The page passes numbers and bytes only (splat_input.rs). The app makes every path under its own cache folder, runs
//! only the solver beside it with arguments of its own, and writes a splat elsewhere only where the person picks in the
//! system's save panel. One solve at a time. Its folder, with the frames, is removed when the solve is discarded,
//! replaced or cancelled, when the page is left, when the app quits, and at the next launch; the frames themselves go as
//! soon as the solve succeeds.

use crate::splat_input::{self, FrameMeta, Output};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::ipc::{Channel, InvokeBody, Request, Response};
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Builder, Manager, RunEvent, Runtime, State, WebviewWindow, Wry};

const SOLVER: &str = "scan-splat-solve";
/// A line of the solver's output longer than this is not one of its events.
const MAX_LINE: u64 = 64 * 1024;
/// How long a stopped solver gets to end itself (it allows itself 10 s) before it is killed.
const KILL_AFTER: Duration = Duration::from_secs(12);
/// How long `--check` may take; a first launch can wait on the system's checks of a new program.
const CHECK_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Clone, Debug, Serialize)]
pub struct SolveError {
    code: &'static str,
    message: String,
}

fn error(code: &'static str, message: impl Into<String>) -> SolveError {
    SolveError { code, message: message.into() }
}

fn io_error(context: &str, e: std::io::Error) -> SolveError {
    error("io", format!("{context}: {e}"))
}

#[derive(Clone, Serialize)]
pub struct Status {
    available: bool,
    reason: Option<String>,
}

#[derive(PartialEq, Eq, Debug)]
enum Phase {
    Receiving,
    Running,
    Done,
}

struct Job {
    id: String,
    dir: PathBuf,
    expected: BTreeSet<u32>,
    received: BTreeSet<u32>,
    bytes: u64,
    phase: Phase,
    /// The running solver.
    solver: Option<Running>,
    /// The solve was cancelled, replaced or left: whatever it produces goes.
    cancelled: bool,
    /// The solver's name for the splat, which the save panel offers.
    name: Option<String>,
}

/// A started solver process: its id, and whether it has been waited for (so a stale id is never signalled).
#[derive(Clone)]
struct Running {
    pid: u32,
    exited: Arc<AtomicBool>,
}

type Jobs = Arc<Mutex<Option<Job>>>;

#[derive(Default)]
pub struct Solver {
    job: Jobs,
    status: Mutex<Option<Status>>,
    ids: AtomicU64,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// The folder every solve's own folder is made in: the app's cache, which Time Machine leaves out.
fn jobs_root<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    app.path().app_cache_dir().ok().map(|dir| dir.join("splat-solve"))
}

/// Removes what an earlier run left behind (a crash, or a quit during a solve).
pub fn purge<R: Runtime>(app: &AppHandle<R>) {
    if let Some(root) = jobs_root(app) {
        let _ = fs::remove_dir_all(root);
    }
}

/// The bundled solver: beside the app's executable (Contents/MacOS), and in a debug build run from the source tree, the
/// one scripts/native/build-splat-solver.mjs leaves in src-tauri/binaries.
fn solver_path() -> Option<PathBuf> {
    let beside = std::env::current_exe().ok()?.parent()?.join(SOLVER);
    if beside.is_file() {
        return Some(beside);
    }
    if cfg!(debug_assertions) {
        let built = Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries").join(SOLVER);
        if built.is_file() {
            return Some(built);
        }
    }
    None
}

fn send_signal(pid: u32, signal: libc::c_int) {
    if let Ok(pid) = libc::pid_t::try_from(pid) {
        if pid > 1 {
            // SAFETY: kill() takes a process id and a signal number; the id is of a child this app started.
            unsafe {
                libc::kill(pid, signal);
            }
        }
    }
}

/// Asks a running solver to stop, and kills it if it has not by [`KILL_AFTER`].
fn stop(running: Running) {
    if running.exited.load(Ordering::SeqCst) {
        return;
    }
    send_signal(running.pid, libc::SIGTERM);
    std::thread::spawn(move || {
        std::thread::sleep(KILL_AFTER);
        if !running.exited.load(Ordering::SeqCst) {
            send_signal(running.pid, libc::SIGKILL);
        }
    });
}

/// Ends the current job. A running solver is stopped and its folder removed by the thread waiting for it; otherwise the
/// folder goes now.
fn end(jobs: &Jobs) {
    let mut guard = lock(jobs);
    let Some(job) = guard.as_mut() else { return };
    if let Some(running) = job.solver.clone() {
        job.cancelled = true;
        drop(guard);
        stop(running);
    } else {
        let gone = guard.take();
        drop(guard);
        if let Some(gone) = gone {
            let _ = fs::remove_dir_all(gone.dir);
        }
    }
}

impl Solver {
    /// Stops and removes whatever is going on: the page is being left, or the app is quitting.
    pub fn abort(&self) {
        end(&self.job);
    }
}

/// The current job when it is `id` and not ending, else an error.
fn current<'a>(guard: &'a mut MutexGuard<'_, Option<Job>>, id: &str) -> Result<&'a mut Job, SolveError> {
    match guard.as_mut() {
        Some(job) if job.id == id && !job.cancelled => Ok(job),
        _ => Err(error("no-job", "That solve is gone. Start it again.")),
    }
}

fn check_solver() -> Status {
    let unavailable = |reason: &str| Status { available: false, reason: Some(reason.to_string()) };
    if !cfg!(target_arch = "aarch64") {
        return unavailable("Solving a splat needs a Mac with Apple silicon.");
    }
    let Some(path) = solver_path() else {
        return unavailable("This build of the app has no splat solver.");
    };
    let cannot_run = "The solver cannot run on this Mac. It needs Apple silicon and macOS 15 or later.";
    let Ok(mut child) = Command::new(path).arg("--check").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn() else {
        return unavailable(cannot_run);
    };
    let deadline = Instant::now() + CHECK_TIMEOUT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(50)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };
    let mut text = String::new();
    if let Some(stdout) = child.stdout.take() {
        let _ = stdout.take(MAX_LINE).read_to_string(&mut text);
    }
    if status.is_some_and(|status| status.success()) {
        return Status { available: true, reason: None };
    }
    let reason = text
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .find_map(|event| event.get("reason").and_then(Value::as_str).map(str::to_string));
    unavailable(reason.as_deref().unwrap_or(cannot_run))
}

#[tauri::command]
pub async fn splat_solve_status(solver: State<'_, Solver>) -> Result<Status, SolveError> {
    if let Some(status) = lock(&solver.status).clone() {
        return Ok(status);
    }
    let status = tauri::async_runtime::spawn_blocking(check_solver)
        .await
        .map_err(|e| error("solve-failed", e.to_string()))?;
    // Only a yes is kept: a busy GPU can fail the check once, and the next page asks again.
    if status.available {
        *lock(&solver.status) = Some(status.clone());
    }
    Ok(status)
}

/// Starts a solve: its folder and the session's keyframes.jsonl. The frames follow by [`splat_solve_frame`].
#[tauri::command]
pub async fn splat_solve_begin<R: Runtime>(
    app: AppHandle<R>,
    solver: State<'_, Solver>,
    frames: Vec<FrameMeta>,
) -> Result<String, SolveError> {
    let expected = splat_input::check_frames(&frames).map_err(|e| error("bad-frames", e))?;
    let index = splat_input::index_file(&frames).map_err(|e| error("bad-frames", e))?;
    if solver_path().is_none() {
        return Err(error("unavailable", "This build of the app has no splat solver."));
    }
    end(&solver.job);
    let root = jobs_root(&app).ok_or_else(|| error("io", "The app has no cache folder."))?;
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or_default();
    let id = format!("solve-{nanos}-{}", solver.ids.fetch_add(1, Ordering::Relaxed));
    let dir = root.join(&id);
    let session = dir.join("session");
    fs::create_dir_all(&session).map_err(|e| io_error("The solve folder could not be made", e))?;
    fs::write(session.join("keyframes.jsonl"), index).map_err(|e| io_error("The frame list could not be written", e))?;
    // A solve still stopping is replaced here: the thread waiting for its solver removes its folder.
    *lock(&solver.job) = Some(Job {
        id: id.clone(),
        dir,
        expected,
        received: BTreeSet::new(),
        bytes: 0,
        phase: Phase::Receiving,
        solver: None,
        cancelled: false,
        name: None,
    });
    Ok(id)
}

/// One frame's JPEG, as the request's raw body, for the job and index the headers name.
#[tauri::command]
pub async fn splat_solve_frame(solver: State<'_, Solver>, request: Request<'_>) -> Result<(), SolveError> {
    let header = |name: &str| request.headers().get(name).and_then(|value| value.to_str().ok()).map(str::to_string);
    let job = header("x-solve-job").ok_or_else(|| error("bad-frame", "The frame names no solve."))?;
    let index: u32 = header("x-frame-index")
        .and_then(|value| value.parse().ok())
        .ok_or_else(|| error("bad-frame", "The frame has no index."))?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(error("bad-frame", "The frame is not bytes."));
    };
    splat_input::check_jpeg(bytes).map_err(|e| error("bad-frame", e))?;
    let mut guard = lock(&solver.job);
    let job = current(&mut guard, &job)?;
    if job.phase != Phase::Receiving || !job.expected.contains(&index) || job.received.contains(&index) {
        return Err(error("bad-frame", format!("Frame {index} was not asked for.")));
    }
    let total = job.bytes.saturating_add(bytes.len() as u64);
    if total > splat_input::MAX_SESSION_BYTES {
        return Err(error("bad-frame", "These frames are larger together than the app accepts."));
    }
    let path = job.dir.join("session").join(splat_input::frame_file_name(index));
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .and_then(|mut file| file.write_all(bytes))
        .map_err(|e| io_error("A frame could not be written", e))?;
    job.bytes = total;
    job.received.insert(index);
    Ok(())
}

/// The solver's events as far as they matter after it exits.
#[derive(Default)]
struct Outcome {
    done: Option<Value>,
    error: Option<Value>,
}

fn follow(stdout: impl Read, on_event: &Channel<Value>) -> Outcome {
    let mut reader = BufReader::new(stdout);
    let mut outcome = Outcome::default();
    let mut line = Vec::new();
    loop {
        line.clear();
        match (&mut reader).take(MAX_LINE).read_until(b'\n', &mut line) {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        let Ok(event) = serde_json::from_slice::<Value>(&line) else { continue };
        match event.get("event").and_then(Value::as_str) {
            Some("progress" | "warning" | "session") => {
                let _ = on_event.send(event);
            }
            Some("done") => outcome.done = Some(event),
            Some("error") => outcome.error = Some(event),
            _ => {}
        }
    }
    outcome
}

fn failure(outcome: &Outcome, status: ExitStatus) -> SolveError {
    let message = outcome
        .error
        .as_ref()
        .and_then(|event| event.get("message"))
        .and_then(Value::as_str)
        .map(str::to_string);
    match message {
        Some(message) => error("solve-failed", message),
        None => error("solve-failed", format!("The solver stopped unexpectedly ({status}).")),
    }
}

/// Solves the job's frames, reporting on `on_event`; the solver's summary of the splat.
#[tauri::command]
pub async fn splat_solve_run(
    solver: State<'_, Solver>,
    job: String,
    on_event: Channel<Value>,
) -> Result<Value, SolveError> {
    let path = solver_path().ok_or_else(|| error("unavailable", "This build of the app has no splat solver."))?;
    let jobs = Arc::clone(&solver.job);
    let (child, running, dir) = {
        let mut guard = lock(&jobs);
        let current = current(&mut guard, &job)?;
        if current.phase != Phase::Receiving || current.received.is_empty() {
            return Err(error("bad-frame", "The frames have not arrived."));
        }
        let log = fs::File::create(current.dir.join("solver.log")).map_err(|e| io_error("The log could not be made", e))?;
        let holdout = splat_input::holdout_every(std::env::var(splat_input::HOLDOUT_ENV).ok().as_deref());
        let child = Command::new(path)
            .args(splat_input::solver_args(&current.dir.join("session"), &current.dir.join("out"), holdout))
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(log)
            .spawn()
            .map_err(|e| io_error("The solver could not be started", e))?;
        let running = Running { pid: child.id(), exited: Arc::new(AtomicBool::new(false)) };
        current.phase = Phase::Running;
        current.solver = Some(running.clone());
        (child, running, current.dir.clone())
    };
    tauri::async_runtime::spawn_blocking(move || {
        let mut child = child;
        let outcome = child.stdout.take().map(|stdout| follow(stdout, &on_event)).unwrap_or_default();
        let status = child.wait();
        running.exited.store(true, Ordering::SeqCst);
        settle(&jobs, &job, &dir, status, outcome)
    })
    .await
    .map_err(|e| error("solve-failed", e.to_string()))?
}

/// What a finished solver leaves: the splat of the current job, or nothing.
fn settle(
    jobs: &Jobs,
    job: &str,
    dir: &Path,
    status: std::io::Result<ExitStatus>,
    outcome: Outcome,
) -> Result<Value, SolveError> {
    let mut guard = lock(jobs);
    let mine = guard.as_ref().is_some_and(|current| current.id == job);
    let cancelled = guard.as_ref().is_none_or(|current| current.id != job || current.cancelled);
    let out = dir.join("out");
    let finished = status.as_ref().is_ok_and(ExitStatus::success)
        && [Output::Ply, Output::Spz, Output::View].iter().all(|o| out.join(o.file_name()).is_file());
    if let (false, true, Some(done), Some(current)) = (cancelled, finished, outcome.done.as_ref(), guard.as_mut()) {
        current.phase = Phase::Done;
        current.solver = None;
        current.name = done.get("name").and_then(Value::as_str).map(str::to_string);
        drop(guard);
        // The frames are photographs of the room; the splat is all that is kept.
        let _ = fs::remove_dir_all(dir.join("session"));
        return Ok(json!({
            "gaussians": done.get("gaussians"),
            // The background shell's rows, at the end of the PLY: a splat sent to the server leaves them out.
            "background": done.get("background"),
            "frames": done.get("frames"),
            "iterations": done.get("iterations"),
            "seconds": done.get("seconds"),
            // The held-out and training PSNR and SSIM, when the solve was asked for them (null otherwise).
            "holdout": done.get("holdout"),
        }));
    }
    if mine {
        guard.take();
    }
    drop(guard);
    let _ = fs::remove_dir_all(dir);
    match status {
        _ if cancelled => Err(error("cancelled", "The solve was cancelled.")),
        Err(e) => Err(io_error("The solver could not be waited for", e)),
        Ok(status) if status.code() == Some(130) => Err(error("cancelled", "The solve was cancelled.")),
        Ok(status) => Err(failure(&outcome, status)),
    }
}

/// Stops the job: a running solver is asked to end (and killed if it does not); a job still receiving frames goes.
#[tauri::command]
pub async fn splat_solve_cancel(solver: State<'_, Solver>, job: String) -> Result<(), SolveError> {
    let unfinished = lock(&solver.job)
        .as_ref()
        .is_some_and(|current| current.id == job && current.phase != Phase::Done);
    if unfinished {
        end(&solver.job);
    }
    Ok(())
}

fn finished_file(solver: &Solver, job: &str, output: Output) -> Result<(PathBuf, Option<String>), SolveError> {
    let mut guard = lock(&solver.job);
    let current = current(&mut guard, job)?;
    if current.phase != Phase::Done {
        return Err(error("no-job", "That solve has not finished."));
    }
    Ok((current.dir.join("out").join(output.file_name()), current.name.clone()))
}

/// The bytes of a finished splat's file.
#[tauri::command]
pub async fn splat_solve_output(solver: State<'_, Solver>, job: String, format: Output) -> Result<Response, SolveError> {
    let (path, _) = finished_file(&solver, &job, format)?;
    let bytes = tauri::async_runtime::spawn_blocking(move || fs::read(path))
        .await
        .map_err(|e| error("io", e.to_string()))?
        .map_err(|e| io_error("The splat could not be read", e))?;
    Ok(Response::new(bytes))
}

/// Saves a finished splat where the person picks. Answers whether it was saved.
#[tauri::command]
pub async fn splat_solve_save<R: Runtime>(
    window: WebviewWindow<R>,
    solver: State<'_, Solver>,
    job: String,
    format: Output,
) -> Result<bool, SolveError> {
    if format == Output::View {
        return Err(error("bad-format", "Save the .ply or the .spz."));
    }
    let (source, name) = finished_file(&solver, &job, format)?;
    let picked = rfd::AsyncFileDialog::new()
        .set_parent(&window)
        .set_title("Save splat")
        .set_file_name(splat_input::save_name(name.as_deref(), format))
        .add_filter(format.extension().to_uppercase(), &[format.extension()])
        .save_file()
        .await;
    let Some(file) = picked else {
        return Ok(false);
    };
    let destination = file.path().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || fs::copy(source, destination))
        .await
        .map_err(|e| error("io", e.to_string()))?
        .map_err(|e| io_error("The splat could not be saved", e))?;
    Ok(true)
}

/// Removes a job and its files.
#[tauri::command]
pub async fn splat_solve_discard(solver: State<'_, Solver>, job: String) -> Result<(), SolveError> {
    if lock(&solver.job).as_ref().is_some_and(|current| current.id == job) {
        end(&solver.job);
    }
    Ok(())
}

/// Adds the commands, their state, and the end of a solve when its page is left. The phone server's commands are here
/// too, because a builder takes one invoke_handler.
pub fn register(builder: Builder<Wry>) -> Builder<Wry> {
    builder
        .manage(Solver::default())
        .invoke_handler(tauri::generate_handler![
            splat_solve_status,
            splat_solve_begin,
            splat_solve_frame,
            splat_solve_run,
            splat_solve_cancel,
            splat_solve_output,
            splat_solve_save,
            splat_solve_discard,
            crate::phone_server::phone_server_start,
            crate::phone_server::phone_server_stop,
            crate::phone_server::phone_server_status,
        ])
        .on_page_load(|webview, payload| {
            if payload.event() == PageLoadEvent::Started {
                webview.state::<Solver>().abort();
            }
        })
}

/// Ends a solve when the app quits.
pub fn on_run_event(app: &AppHandle, event: RunEvent) {
    if let RunEvent::Exit = event {
        app.state::<Solver>().abort();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::process::ExitStatusExt;

    /// A job whose solver has just exited, in a folder that holds the three files a finished solve leaves.
    fn finished_job(name: &str) -> (Jobs, PathBuf) {
        let dir = std::env::temp_dir().join(format!("splat-solve-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("out")).unwrap();
        for output in [Output::Ply, Output::Spz, Output::View] {
            fs::write(dir.join("out").join(output.file_name()), b"x").unwrap();
        }
        let job = Job {
            id: "job".to_string(),
            dir: dir.clone(),
            expected: BTreeSet::new(),
            received: BTreeSet::new(),
            bytes: 0,
            phase: Phase::Running,
            solver: None,
            cancelled: false,
            name: None,
        };
        (Arc::new(Mutex::new(Some(job))), dir)
    }

    #[test]
    fn a_finished_solve_hands_on_the_scores_it_printed_and_null_when_it_printed_none() {
        let scored = json!({
            "event": "done", "gaussians": 42, "frames": 60, "iterations": 12000, "seconds": 196.2, "name": "splat-x",
            "holdout": { "heldOut": { "psnr": 27.308, "ssim": 0.9151 }, "training": { "psnr": 28.936, "ssim": 0.9432 } },
        });
        let plain = json!({ "event": "done", "gaussians": 42, "frames": 60, "iterations": 12000, "seconds": 196.2, "name": "splat-y" });
        for (name, done, expected) in [("scored", scored.clone(), scored["holdout"].clone()), ("plain", plain, Value::Null)] {
            let (jobs, dir) = finished_job(name);
            let outcome = Outcome { done: Some(done), error: None };
            let summary = settle(&jobs, "job", &dir, Ok(ExitStatus::from_raw(0)), outcome).unwrap();
            assert_eq!(summary["holdout"], expected, "{name}");
            assert_eq!(summary["gaussians"], json!(42), "{name}");
            let _ = fs::remove_dir_all(&dir);
        }
    }
}
