import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Capacitor config for the Companion Scan iOS + Android shell.
 *
 * README.md lists the checks before a store submission: a device measurement
 * step, the xr.js licence check, and Apple 4.2 and 4.2.1.
 *
 * The shell ships the web build as it is. `npm run build` in this directory
 * builds ../src with VITE_DISABLE_PWA set (no service worker, no manifest) into
 * www/, then runs `cap sync`. The bundle is the app: there is no remote `url`.
 */
const config: CapacitorConfig = {
  appId: 'com.companionintelligence.scan',
  appName: 'Companion Scan',
  webDir: 'www',
  server: {
    // Android serves the bundle from https://localhost (iOS: capacitor://localhost).
    androidScheme: 'https',
    // HTTPS only: no cleartext to any host.
    cleartext: false,
    // Shown instead of a blank screen: by Android when its WebView is older than android.minWebViewVersion,
    // and by either platform when the app's own page fails to load. build-web.mjs copies it into www/.
    errorPath: 'webview-update.html',
  },
  // Scan night-space background (--background in index.html, the theme colour).
  backgroundColor: '#041620',
  // Added to the WebView's own User-Agent, on iOS and Android. A tile host that wants to know
  // which app it is serving (OpenStreetMap's tile policy asks apps for a distinct, stable
  // User-Agent) reads this. No version, which changes with releases and would make it unstable.
  appendUserAgent: 'CompanionScan',
  ios: {
    // Pinch-zoom stays on (WCAG 1.4.4). Capacitor defaults this to false.
    zoomEnabled: true,
    // Capacitor logs no plugin call, in any build. Its default, `debug`, prints the first 256 characters of every answer
    // in a debug build, and ScanKeychain's carry the Scan server's session and the Portal sign-in's tokens.
    // mobile/README.md says how to turn the log on for a build that stays on one developer's own phone.
    loggingBehavior: 'none',
  },
  android: {
    zoomEnabled: true,
    // HTTPS pages may not load HTTP subresources.
    allowMixedContent: false,
    // The oldest Chrome the web build is written for (Vite's default build target). An old phone whose
    // WebView was never updated is told to update it.
    minWebViewVersion: 111,
    // Capacitor logs no plugin call, in any build. Its default, `debug`, logs every call's data in a debuggable build,
    // and ScanKeystore's carry the Scan server's session and the Portal sign-in's tokens. mobile/README.md says how to
    // turn the log on for a build that stays on one developer's own phone.
    loggingBehavior: 'none',
  },
  plugins: {
    // Light icons as the app starts: Android draws the system bars over its dark window even in light mode. A pale page
    // takes dark ones once it is open (src/ui/system-bars.ts).
    SystemBars: { style: 'DARK' },
    // No HTTP bridge: fetch and XHR go straight to the WebView, so the HTTPS-only rule holds.
    CapacitorHttp: { enabled: false },
  },
  experimental: {
    ios: {
      // `cap sync` writes the Xcode project's iOS 18 into ios/App/CapApp-SPM/Package.swift, and
      // SwiftPM knows .iOS(.v18) only from tools version 6.0.
      spm: { swiftToolsVersion: '6.0' },
    },
  },
};

export default config;
