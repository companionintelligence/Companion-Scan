/**
 * What a test's Chromium has to allow before a walk starts: the camera, and the motion sensors the scan follows the phone by.
 *
 * Newer Chromium lets a page ask for motion access (`DeviceMotionEvent.requestPermission`: 147 does not, 159 does). Chrome
 * answers "granted" without a prompt unless the person blocked it, but the headless browser refuses all that a test did not
 * grant. The app then says "Motion access is off" and opens no camera.
 */
export const WALK_PERMISSIONS = ['camera', 'accelerometer', 'gyroscope']
