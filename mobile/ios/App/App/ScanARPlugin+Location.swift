import Capacitor
import CoreLocation
import UIKit

/// The scanner's location in the iOS app (src/geo/native-position.ts): Core Location, in place of the web view's
/// geolocation, which asks a second time, naming "localhost", after the app's own question. Positions reach the page as
/// `location` events and failures as `locationError`, until stopLocation or until the page is gone.
extension ScanARPlugin {
    @objc func startLocation(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard UIApplication.shared.applicationState == .active else {
                call.reject("The scanner is not active.")
                return
            }
            let feed = self.locationFeed ?? ScanLocationFeed(plugin: self)
            self.locationFeed = feed
            feed.start()
            call.resolve()
        }
    }

    @objc func stopLocation(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.stopLocationFeed()
            call.resolve()
        }
    }

    /// On the main queue.
    func stopLocationFeed() {
        locationFeed?.stop()
        locationFeed = nil
    }
}

/// One run of Core Location for the page. Made, used and called back on the main queue.
final class ScanLocationFeed: NSObject, CLLocationManagerDelegate {
    private let manager = CLLocationManager()
    private weak var plugin: CAPPlugin?
    private var timeout: DispatchWorkItem?
    private var running = false

    init(plugin: CAPPlugin) {
        self.plugin = plugin
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyBest
    }

    func start() {
        running = true
        startIfAllowed()
    }

    func stop() {
        running = false
        timeout?.cancel()
        manager.stopUpdatingLocation()
        manager.delegate = nil
    }

    private func startIfAllowed() {
        guard running else { return }
        switch manager.authorizationStatus {
        case .authorizedWhenInUse, .authorizedAlways:
            manager.startUpdatingLocation()
            expectPosition()
        default:
            stop()
            fail(1, "Location is off for this app.")
        }
    }

    /// As the web's watch does: no position 15 seconds after the permission is a timeout, and the updates keep running.
    private func expectPosition() {
        timeout?.cancel()
        let work = DispatchWorkItem { [weak self] in
            self?.fail(3, "No position in 15 seconds.")
        }
        timeout = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 15, execute: work)
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        startIfAllowed()
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        // A position cached from before the watch counts only if it is a few seconds old, as the web watch's maximumAge.
        guard running, let latest = locations.last, latest.horizontalAccuracy >= 0,
              -latest.timestamp.timeIntervalSinceNow <= 5 else { return }
        timeout?.cancel()
        var position: [String: Any] = [
            "latitude": latest.coordinate.latitude,
            "longitude": latest.coordinate.longitude,
            "accuracy": latest.horizontalAccuracy,
            "timestamp": latest.timestamp.timeIntervalSince1970 * 1000,
        ]
        // Metres above sea level, as the web view reported it.
        if latest.verticalAccuracy > 0 { position["altitude"] = latest.altitude }
        plugin?.notifyListeners("location", data: position)
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        let code = (error as? CLError)?.code
        // Not yet known is passing: the updates keep running.
        if code == .locationUnknown { return }
        fail(code == .denied ? 1 : 2, error.localizedDescription)
    }

    /// A failure with the web's GeolocationPositionError codes: 1 denied, 2 unavailable, 3 timed out.
    private func fail(_ code: Int, _ message: String) {
        plugin?.notifyListeners("locationError", data: ["code": code, "message": message])
    }
}
