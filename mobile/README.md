# Freehand mobile shells

These small native apps display Freehand's existing web client. Freehand remains the service and must run on the same
computer as the iOS/Android simulator; mobile does not embed a second agent runtime or introduce additional model tools.
The native shells do not save the URL or bearer token in app preferences. They accept only loopback URLs so credentials are not sent to an arbitrary host. Freehand itself stores its token in web storage while connected; iOS uses a non-persistent store and Android clears WebView data on disconnect and on the next launch (a force-stopped Android process may retain it until that next launch).

## Start the Freehand service

From `freehand/`, run:

```sh
uv run freehand web --port 8765 --no-open
```

Copy the complete URL printed by Freehand, including `?token=...`, into the app. The web client and API remain on the
same origin, preserving Freehand's existing Host, Origin, and bearer-token checks.

### iOS simulator

Requirements: Xcode command-line tools and `xcodegen`.

```sh
cd mobile/ios
./build-install.sh
```

This builds an unsigned simulator `.app`, then installs and launches it on the already booted simulator. Start the Freehand
server on the Mac first. The simulator's loopback address reaches the Mac host service.

For a check without typing the address, hand the URL over in the environment and the app connects to it on its own:

```sh
SIMCTL_CHILD_FREEHAND_MOBILE_URL="$(the URL Freehand printed)" xcrun simctl launch booted org.freehand.mobile
```

### Android emulator

Requirements: JDK 17, Android SDK Platform 35, Android Build Tools 35.0.0, and accepted Android SDK component licenses.
The build script downloads Gradle 8.11.1 into the user's cache and verifies its SHA-256 before executing it. It does not
install an SDK or accept licenses.

```sh
export JAVA_HOME=/path/to/jdk-17
export ANDROID_HOME=/path/to/android-sdk
cd mobile/android
./build.sh
```

For a running Android emulator, forward loopback traffic to the Freehand server on the host:

```sh
adb reverse tcp:8765 tcp:8765
```

Then enter `http://127.0.0.1:8765/?token=...` in the app. The output is `app/build/outputs/apk/debug/app-debug.apk`;
`build.sh` prints its SHA-256. The Android app allows cleartext HTTP only to loopback because the Freehand server currently
uses local HTTP and rejects non-local Host/Origin headers. It is not configured for real phones or remote servers.

## How the page fits a phone

The web client is Freehand's own; the shells only give it a phone-shaped window. Two layers do the adapting:

- **In the page** (upstream snapshot, patched by `patches/freehand/0002-mobile-ui-adaptation.patch`): the viewport asks for
  `viewport-fit=cover` and `interactive-widget=resizes-content`; the safe-area insets keep the header, the conversation and
  the composer clear of the notch and the home bar; the on-screen keyboard is measured through `visualViewport` and its height
  is given back to the page as `--kb-inset`, so the composer moves above the keyboard instead of under it; on a coarse pointer
  the input is at least 16px (iOS would zoom in otherwise) and the controls that are hit often are at least 40px; the line
  about the Enter key is hidden, since a phone has no Enter key.
- **In the shells**: iOS lets the page reach the screen's bottom edge and moves the web view up by the keyboard's height when
  the keyboard appears; Android applies the system-bar and keyboard insets to the page's frame, and on Android 15 and later
  handles the keyboard inset itself, because the window is no longer resized for it.

## Security and current boundary

The app accepts only `http://127.0.0.1/` and `http://localhost/` URLs containing a non-empty Freehand token. Keep the full
URL private. iOS browser storage is ephemeral; Android WebView storage is cleared on disconnect and at next startup, but may remain after a force-stop until the next launch. The current Freehand service is loopback-only, so these builds target simulators/emulators and do not claim remote-phone access.
