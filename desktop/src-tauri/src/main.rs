// Companion Scan desktop shell: the bundled Scan web app (../../src) in a Tauri window. The window
// opens the editor and viewer (viewer.html); there is no AR capture on the desktop itself, which serves the
// scanner to phones instead (src/phone_server.rs).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::plugin::{Builder as PluginBuilder, TauriPlugin};
use tauri::{Manager, Runtime, Url, WebviewWindowBuilder};

mod phone_server;
// "Solve on this Mac": macOS only. The checks on what it takes from the page also compile into the tests everywhere.
#[cfg(any(target_os = "macos", test))]
mod splat_input;
#[cfg(target_os = "macos")]
mod splat_solve;

/// True for a page of the app itself: the bundle (tauri://localhost on macOS and Linux,
/// http(s)://tauri.localhost on Windows), the dev server in a debug build, and the blank and
/// blob pages a webview uses on its own.
// In a release build cfg! is false, and clippy would then fold the match into a matches! that a debug build cannot use.
#[allow(clippy::match_like_matches_macro)]
fn is_app_page(url: &Url) -> bool {
    match url.scheme() {
        "tauri" => url.host_str() == Some("localhost"),
        "http" | "https" => match url.host_str() {
            Some("tauri.localhost") => true,
            Some("localhost") | Some("127.0.0.1") => cfg!(debug_assertions),
            _ => false,
        },
        "about" | "blob" | "data" => true,
        _ => false,
    }
}

/// True for the public Pascal viewer that "Check floor plan" shows in a frame (src/viewer/pascal-viewer.ts). WebKit, on
/// macOS and Linux, asks about a frame's address as it does about the window's, and does not say which of the two it is.
fn is_embedded_viewer(url: &Url) -> bool {
    url.scheme() == "https"
        && url.host_str() == Some("editor.pascal.app")
        && url.port().is_none()
        && url.path().starts_with("/viewer/")
        && url.query_pairs().any(|(name, value)| name == "embed" && value == "1")
}

/// What the web view may open itself. Everything else goes to the browser.
fn stays_in_app(url: &Url) -> bool {
    is_app_page(url) || is_embedded_viewer(url)
}

/// Keeps the window on the app. A link anywhere else (a Scan server's own pages, a licence, a
/// map) opens in the person's browser instead of replacing the app in its window, where there
/// would be no way back. Links with target="_blank" are the opener plugin's: it sends them to
/// the browser before they navigate.
fn external_links<R: Runtime>() -> TauriPlugin<R> {
    PluginBuilder::new("external-links")
        .on_navigation(|_webview, url| {
            if stays_in_app(url) {
                return true;
            }
            if matches!(url.scheme(), "https" | "http" | "mailto") {
                let _ = tauri_plugin_opener::open_url(url.as_str(), None::<&str>);
            }
            false
        })
        .build()
}

fn main() {
    let builder = tauri::Builder::default()
        // Registered first, so a second launch hands over and quits before anything else starts.
        // A Companion Account sign-in ends in the browser at computer.ci.scan.desktop://auth?code=…
        // On Windows and Linux that link starts a second copy of the app; the deep-link feature
        // passes the link to this copy, which then comes to the front.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        // The sign-in return. src/shared/shell-sign-in.ts reads it through window.__TAURI__.deepLink.
        .plugin(tauri_plugin_deep_link::init())
        // Opens the Scan server's sign-in page in the system browser (window.__TAURI__.opener).
        .plugin(tauri_plugin_opener::init())
        .plugin(external_links())
        // Off until the editor starts it (src/viewer/phone-server.ts).
        .manage(phone_server::PhoneServer::default())
        .setup(|app| {
            // A solve's frames left by a crash, or a quit during one, go at the next launch.
            #[cfg(target_os = "macos")]
            splat_solve::purge(app.handle());
            // The installers register the URL scheme (NSIS, MSI, deb and rpm; Info.plist on macOS).
            // A debug run from the source tree was never installed, so it registers itself for the
            // current user instead.
            #[cfg(all(debug_assertions, any(windows, target_os = "linux")))]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                app.deep_link().register_all()?;
            }
            // tauri.conf.json describes the window and leaves making it to this ("create": false), because a download
            // handler can only be given here. The editor saves a file by following a blob: link to it
            // (src/shared/save-file.ts). WebKit on macOS saves none without a handler. With one it saves to Downloads.
            // The web views on Windows and Linux do that by themselves.
            let window = WebviewWindowBuilder::from_config(app.handle(), &app.config().app.windows[0])?;
            #[cfg(target_os = "macos")]
            let window = window.on_download(|_webview, _event| true);
            window.build()?;
            Ok(())
        });
    // A builder takes one invoke_handler: on macOS splat_solve::register names these beside its own.
    #[cfg(not(target_os = "macos"))]
    builder
        .invoke_handler(tauri::generate_handler![
            phone_server::phone_server_start,
            phone_server::phone_server_stop,
            phone_server::phone_server_status
        ])
        .run(tauri::generate_context!())
        .expect("error while running Companion Scan Editor");
    #[cfg(target_os = "macos")]
    splat_solve::register(builder)
        .build(tauri::generate_context!())
        .expect("error while running Companion Scan Editor")
        .run(splat_solve::on_run_event);
}

#[cfg(test)]
mod tests {
    use super::{is_app_page, stays_in_app};
    use tauri::Url;

    fn page(url: &str) -> bool {
        is_app_page(&Url::parse(url).unwrap())
    }

    #[test]
    fn the_bundle_is_the_app_on_every_platform() {
        assert!(page("tauri://localhost/viewer.html"));
        assert!(page("http://tauri.localhost/viewer.html?project=p1"));
        assert!(page("https://tauri.localhost/index.html"));
        assert!(page("about:blank"));
    }

    #[test]
    fn anything_else_is_not() {
        assert!(!page("https://scan.example.ts.net/authenticate/oidc?shell=desktop"));
        assert!(!page("https://github.com/8thwall/engine/blob/main/LICENSE"));
        assert!(!page("tauri://evil.example/"));
        assert!(!page("http://tauri.localhost.evil.example/"));
        assert!(!page("file:///C:/Windows/"));
        assert!(!page("computer.ci.scan.desktop://auth?code=x"));
    }

    #[test]
    fn the_floor_plan_preview_loads_in_its_frame_and_no_other_site_does() {
        let stays = |url: &str| stays_in_app(&Url::parse(url).unwrap());
        assert!(stays("tauri://localhost/viewer.html"));
        assert!(stays("https://editor.pascal.app/viewer/demo-123?embed=1&camera=saved"));
        for elsewhere in [
            "https://editor.pascal.app/viewer/demo-123",
            "https://editor.pascal.app/editor/demo-123?embed=1",
            "https://editor.pascal.app:8443/viewer/demo-123?embed=1",
            "http://editor.pascal.app/viewer/demo-123?embed=1",
            "https://editor.pascal.app.example.org/viewer/demo-123?embed=1",
            "https://editor.pascal.app@example.org/viewer/demo-123?embed=1",
            "https://scan.example.ts.net/viewer/demo-123?embed=1",
        ] {
            assert!(!stays(elsewhere), "{elsewhere}");
        }
    }
}
