//! What the desktop app accepts from its page for "Solve on this Mac" (splat_solve.rs), and the session folder it
//! writes from it. The page shows a server the person typed in, so every number and byte is bounded, and the page never
//! names a file: the app lays the folder out itself, as the Scan server does (server/wp-a-keyframes.ts), and the solver
//! reads it with the server's rules (mobile/ios/SplatKit/Sources/SplatSolve/Core/SessionFolder.swift).

use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::ffi::OsString;
use std::path::Path;

/// The most frames a session holds (the server's MAX_KEYFRAMES_PER_SESSION).
pub const MAX_FRAMES: usize = 2000;
/// The largest frame index: the server writes five digits.
pub const MAX_INDEX: u32 = 99_999;
/// Bytes of one JPEG, and of all of a solve's together (the server's session budget).
pub const MAX_FRAME_BYTES: usize = 16 * 1024 * 1024;
pub const MAX_SESSION_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const MAX_SIDE: u32 = 8192;
const MAX_PIXELS: u64 = 40_000_000;

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Position {
    pub x: f64,
    pub y: f64,
    pub z: f64,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Rotation {
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub w: f64,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Pose {
    pub position: Position,
    pub rotation: Rotation,
}

/// The lens the record gave: the picture size it describes, and fx, fy, cx, cy or the vertical field of view.
#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Intrinsics {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fov_y_deg: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fx: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fy: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cx: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cy: Option<f64>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FrameMeta {
    pub index: u32,
    pub epoch: u32,
    pub pose: Pose,
    pub intrinsics: Intrinsics,
}

/// A line of keyframes.jsonl as the solver reads it.
#[derive(Serialize)]
struct Line<'a> {
    index: u32,
    file: String,
    epoch: u32,
    pose: &'a Pose,
    intrinsics: &'a Intrinsics,
}

/// The name of frame `index`'s file, the only kind of name the app writes.
pub fn frame_file_name(index: u32) -> String {
    format!("kf-{index:05}.jpg")
}

fn bounded(value: f64, limit: f64) -> bool {
    value.is_finite() && value.abs() <= limit
}

fn check_frame(frame: &FrameMeta) -> Result<(), String> {
    if frame.index > MAX_INDEX {
        return Err(format!("frame index {} is out of range", frame.index));
    }
    let p = &frame.pose.position;
    let r = &frame.pose.rotation;
    let norm = (r.x * r.x + r.y * r.y + r.z * r.z + r.w * r.w).sqrt();
    if ![p.x, p.y, p.z].iter().all(|&v| bounded(v, 1e5)) || !(norm > 0.5 && norm < 2.0) {
        return Err(format!("frame {} has no usable pose", frame.index));
    }
    let k = &frame.intrinsics;
    let positive = |v: Option<f64>, limit: f64| v.is_none_or(|v| v > 0.0 && bounded(v, limit));
    if !(positive(k.width, 65_536.0)
        && positive(k.height, 65_536.0)
        && positive(k.fov_y_deg, 179.0)
        && [k.fx, k.fy, k.cx, k.cy].into_iter().all(|v| positive(v, 1e6)))
    {
        return Err(format!("frame {} has a lens out of range", frame.index));
    }
    Ok(())
}

/// Checks a solve's frame list; the indices it declares.
pub fn check_frames(frames: &[FrameMeta]) -> Result<BTreeSet<u32>, String> {
    if frames.is_empty() || frames.len() > MAX_FRAMES {
        return Err(format!("a solve takes 1 to {MAX_FRAMES} frames"));
    }
    let mut indices = BTreeSet::new();
    for frame in frames {
        check_frame(frame)?;
        if !indices.insert(frame.index) {
            return Err(format!("frame {} is listed twice", frame.index));
        }
    }
    Ok(indices)
}

/// keyframes.jsonl of the frames.
pub fn index_file(frames: &[FrameMeta]) -> Result<String, String> {
    let mut text = String::new();
    for frame in frames {
        let line = Line {
            index: frame.index,
            file: frame_file_name(frame.index),
            epoch: frame.epoch,
            pose: &frame.pose,
            intrinsics: &frame.intrinsics,
        };
        text.push_str(&serde_json::to_string(&line).map_err(|e| e.to_string())?);
        text.push('\n');
    }
    Ok(text)
}

/// The width and height a JPEG's first start-of-frame marker gives.
pub fn jpeg_size(bytes: &[u8]) -> Option<(u32, u32)> {
    if !bytes.starts_with(&[0xFF, 0xD8]) {
        return None;
    }
    let mut i = 2;
    while i + 9 < bytes.len() {
        if bytes[i] != 0xFF {
            i += 1;
            continue;
        }
        let mut marker = bytes[i + 1];
        while marker == 0xFF && i + 2 < bytes.len() {
            i += 1;
            marker = bytes[i + 1];
        }
        i += 2;
        if matches!(marker, 0x01 | 0xD0..=0xD9) {
            continue;
        }
        if i + 1 >= bytes.len() {
            break;
        }
        let length = usize::from(bytes[i]) << 8 | usize::from(bytes[i + 1]);
        if length < 2 {
            return None;
        }
        if matches!(marker, 0xC0..=0xCF) && !matches!(marker, 0xC4 | 0xC8 | 0xCC) {
            if i + 6 >= bytes.len() {
                return None;
            }
            let height = u32::from(bytes[i + 3]) << 8 | u32::from(bytes[i + 4]);
            let width = u32::from(bytes[i + 5]) << 8 | u32::from(bytes[i + 6]);
            return (width > 0 && height > 0).then_some((width, height));
        }
        i += length;
    }
    None
}

/// Whether `bytes` is a JPEG the solver may decode: within the byte bound, and its picture within the size bound, so a
/// small file cannot ask for a huge picture.
pub fn check_jpeg(bytes: &[u8]) -> Result<(), String> {
    if bytes.len() > MAX_FRAME_BYTES {
        return Err("a frame is larger than the app accepts".into());
    }
    let (width, height) = jpeg_size(bytes).ok_or("a frame is not a JPEG")?;
    if width > MAX_SIDE || height > MAX_SIDE || u64::from(width) * u64::from(height) > MAX_PIXELS {
        return Err("a frame's picture is larger than the app accepts".into());
    }
    Ok(())
}

/// A finished splat's files: the ones in the solver's output folder, named by the app.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Output {
    Ply,
    Spz,
    /// The SPZ without the background shell, for showing in the editor.
    View,
}

impl Output {
    pub fn file_name(self) -> &'static str {
        match self {
            Output::Ply => "splat.ply",
            Output::Spz => "splat.spz",
            Output::View => "splat.view.spz",
        }
    }

    pub fn extension(self) -> &'static str {
        match self {
            Output::Ply => "ply",
            Output::Spz | Output::View => "spz",
        }
    }
}

/// The name the save panel offers: the solver's `splat-yyyyMMdd-HHmmss` name when it reports one in that shape,
/// otherwise `splat`.
pub fn save_name(solver_name: Option<&str>, output: Output) -> String {
    let stamped = solver_name.filter(|name| {
        let rest = name.strip_prefix("splat-").unwrap_or("");
        !rest.is_empty() && rest.len() <= 24 && rest.bytes().all(|b| b.is_ascii_digit() || b == b'-')
    });
    format!("{}.{}", stamped.unwrap_or("splat"), output.extension())
}

/// The setting that asks a solve for a quality number: see [`holdout_every`]. Off unless it is set, because a solve that
/// holds frames out trains on 7 frames in 8, so its splat is not the one a person would otherwise get.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))] // read by splat_solve.rs alone
pub const HOLDOUT_ENV: &str = "SPLATKIT_HOLDOUT";
/// The interval `--holdout` takes when the setting only says yes: one frame in eight, as the Scan server's `evalHoldout` does.
const HOLDOUT_EVERY: u32 = 8;
/// The intervals the solver accepts for `--holdout`.
const HOLDOUT_RANGE: std::ops::RangeInclusive<u32> = 2..=1000;

/// The interval to pass as `--holdout` for what [`HOLDOUT_ENV`] says, or None when it is off: unset, empty, "0", "off",
/// or anything that is not a number the solver accepts. "1", "true", "yes" and "on" ask for one frame in eight, and a
/// number from 2 to 1000 asks for that interval.
pub fn holdout_every(setting: Option<&str>) -> Option<u32> {
    let setting = setting?.trim().to_ascii_lowercase();
    match setting.as_str() {
        "1" | "true" | "yes" | "on" => Some(HOLDOUT_EVERY),
        number => number.parse::<u32>().ok().filter(|every| HOLDOUT_RANGE.contains(every)),
    }
}

/// What the solver is run with. High quality: a Mac has the time and memory for it, and the solver falls back to
/// standard under 12 GB. `--holdout` only when asked, so without it the arguments are the ones there always were.
pub fn solver_args(session: &Path, out: &Path, holdout: Option<u32>) -> Vec<OsString> {
    let mut args: Vec<OsString> =
        vec!["--session".into(), session.into(), "--out".into(), out.into(), "--quality".into(), "high".into()];
    if let Some(every) = holdout {
        args.push("--holdout".into());
        args.push(every.to_string().into());
    }
    args.push("--exit-with-parent".into());
    args
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(index: u32) -> FrameMeta {
        serde_json::from_value(serde_json::json!({
            "index": index, "epoch": 0,
            "pose": { "position": { "x": 0.1, "y": 1.2, "z": -0.3 }, "rotation": { "x": 0, "y": 0, "z": 0, "w": 1 } },
            "intrinsics": { "width": 960, "height": 1280, "fovYDeg": 65.5 }
        }))
        .unwrap()
    }

    /// A JPEG header: SOI, an APP0 segment, then a baseline start of frame of `width` x `height`.
    fn jpeg(width: u16, height: u16) -> Vec<u8> {
        let mut bytes = vec![0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x04, 0x00, 0x00, 0xFF, 0xC0, 0x00, 0x0B, 0x08];
        bytes.extend_from_slice(&height.to_be_bytes());
        bytes.extend_from_slice(&width.to_be_bytes());
        bytes.extend_from_slice(&[0x01, 0x01, 0x11, 0x00, 0xFF, 0xD9]);
        bytes
    }

    #[test]
    fn the_session_folder_is_the_servers_with_names_the_app_makes() {
        let frames = vec![frame(0), frame(12)];
        assert_eq!(check_frames(&frames).unwrap().into_iter().collect::<Vec<_>>(), vec![0, 12]);
        let text = index_file(&frames).unwrap();
        let lines: Vec<serde_json::Value> = text.lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        assert_eq!(lines[1]["file"], "kf-00012.jpg");
        assert_eq!(lines[1]["intrinsics"]["fovYDeg"], 65.5);
        assert!(lines[1]["intrinsics"].get("fx").is_none());
        assert_eq!(frame_file_name(MAX_INDEX), "kf-99999.jpg");
    }

    #[test]
    fn frames_the_app_does_not_take() {
        assert!(check_frames(&[]).is_err());
        assert!(check_frames(&[frame(1), frame(1)]).is_err());
        assert!(check_frames(&[frame(MAX_INDEX + 1)]).is_err());
        let mut far = frame(1);
        far.pose.position.x = 1e9;
        assert!(check_frames(&[far]).is_err());
        let mut zero = frame(1);
        zero.pose.rotation = Rotation { x: 0.0, y: 0.0, z: 0.0, w: 0.0 };
        assert!(check_frames(&[zero]).is_err());
        let mut lens = frame(1);
        lens.intrinsics.fx = Some(-1.0);
        assert!(check_frames(&[lens]).is_err());
        // A name or a path has nowhere to go: unknown fields are refused.
        let named = serde_json::from_value::<FrameMeta>(serde_json::json!({
            "index": 1, "epoch": 0, "file": "../../x",
            "pose": { "position": { "x": 0, "y": 0, "z": 0 }, "rotation": { "x": 0, "y": 0, "z": 0, "w": 1 } },
            "intrinsics": {}
        }));
        assert!(named.is_err());
        assert!(serde_json::from_value::<FrameMeta>(serde_json::json!({ "index": -1 })).is_err());
    }

    #[test]
    fn only_a_jpeg_of_a_bounded_size_is_written() {
        assert_eq!(jpeg_size(&jpeg(960, 1280)), Some((960, 1280)));
        assert!(check_jpeg(&jpeg(960, 1280)).is_ok());
        assert!(check_jpeg(&jpeg(60000, 60000)).is_err(), "a decompression bomb");
        assert!(check_jpeg(&jpeg(0, 10)).is_err());
        assert!(check_jpeg(b"\x89PNG\r\n\x1a\n0000000000000000").is_err());
        assert!(check_jpeg(&[0xFF, 0xD8]).is_err());
        assert!(check_jpeg(&vec![0; MAX_FRAME_BYTES + 1]).is_err());
    }

    #[test]
    fn the_page_chooses_only_which_file_not_its_name() {
        for (json, output) in [("\"ply\"", Output::Ply), ("\"spz\"", Output::Spz), ("\"view\"", Output::View)] {
            assert_eq!(serde_json::from_str::<Output>(json).unwrap(), output);
        }
        assert!(serde_json::from_str::<Output>("\"../x\"").is_err());
        // The solver's output names, and the budget of a session that every frame fits.
        assert_eq!([Output::Ply, Output::Spz, Output::View].map(Output::file_name), ["splat.ply", "splat.spz", "splat.view.spz"]);
        const { assert!(MAX_SESSION_BYTES >= MAX_FRAME_BYTES as u64) };
        assert_eq!(save_name(Some("splat-20261129-090744"), Output::Spz), "splat-20261129-090744.spz");
        assert_eq!(save_name(Some("../../etc/passwd"), Output::Ply), "splat.ply");
        assert_eq!(save_name(Some("splat-"), Output::Ply), "splat.ply");
        assert_eq!(save_name(None, Output::Spz), "splat.spz");
    }

    fn solver_arguments(holdout: Option<u32>) -> Vec<String> {
        solver_args(Path::new("/s"), Path::new("/o"), holdout).into_iter().map(|arg| arg.to_string_lossy().into_owned()).collect()
    }

    #[test]
    fn a_solve_is_run_without_a_quality_number_unless_asked() {
        assert_eq!(solver_arguments(None), ["--session", "/s", "--out", "/o", "--quality", "high", "--exit-with-parent"]);
    }

    #[test]
    fn a_solve_asked_for_a_quality_number_holds_frames_out() {
        assert_eq!(
            solver_arguments(Some(8)),
            ["--session", "/s", "--out", "/o", "--quality", "high", "--holdout", "8", "--exit-with-parent"]
        );
    }

    #[test]
    fn the_setting_is_off_unless_it_says_yes_or_a_number_the_solver_accepts() {
        for off in [
            None,
            Some(""),
            Some("  "),
            Some("0"),
            Some("off"),
            Some("no"),
            Some("false"),
            Some("eight"),
            Some("1001"),
            Some("-8"),
            Some("8.5"),
        ] {
            assert_eq!(holdout_every(off), None, "{off:?}");
        }
        for (setting, every) in [("1", 8), ("true", 8), ("YES", 8), (" on ", 8), ("2", 2), ("8", 8), ("12", 12), ("1000", 1000)] {
            assert_eq!(holdout_every(Some(setting)), Some(every), "{setting:?}");
        }
    }
}
