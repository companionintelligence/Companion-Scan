/// The app's own commands ("Solve on this Mac", src/splat_solve.rs). Naming them makes each one need a permission, so
/// only the capability that lists it (capabilities/splat-solve.json, on macOS) lets the page call it.
const COMMANDS: &[&str] = &[
    "splat_solve_status",
    "splat_solve_begin",
    "splat_solve_frame",
    "splat_solve_run",
    "splat_solve_cancel",
    "splat_solve_output",
    "splat_solve_save",
    "splat_solve_discard",
];

fn main() {
    let manifest = tauri_build::AppManifest::new().commands(COMMANDS);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest)).expect("failed to run tauri-build");
}
