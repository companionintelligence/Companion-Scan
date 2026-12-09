/// The app's own commands. Naming them makes each one need a permission, so only the capability that lists it lets the
/// page call it: the phone server's (src/phone_server.rs) in capabilities/default.json, and "Solve on this Mac"'s
/// (src/splat_solve.rs) in capabilities/splat-solve.json, on macOS.
const COMMANDS: &[&str] = &[
    "phone_server_start",
    "phone_server_stop",
    "phone_server_status",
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
    // The scanner the app serves to phones (tauri.conf.json bundles it as `web/`). `tauri build` makes it first
    // (scripts/native/build-web.mjs); `cargo test` and `tauri dev` do not, and then the app says it carries none.
    std::fs::create_dir_all("../served-web").expect("failed to create desktop/served-web");
    let manifest = tauri_build::AppManifest::new().commands(COMMANDS);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest)).expect("failed to run tauri-build");
}
