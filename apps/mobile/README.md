# Amate mobile clients

The Android and iOS applications share the Rust library and Tauri configuration in src-tauri. They open /app on an existing Amate Server.

Install the workspace dependencies and the Tauri prerequisites for your platform. Run `make dev` from the root. Start the iOS simulator with `pnpm ios dev` on macOS with Xcode and Rust. Start Android with `pnpm android dev` after setting up Android Studio, the NDK and ADB. Use `adb reverse tcp:3180 tcp:3180` to reach localhost from a connected Android device.

For an Apple Silicon simulator, install the aarch64-apple-ios-sim Rust target and run `pnpm ios build --debug --target aarch64-sim --no-sign`. Set AMATE_MOBILE_WEB_URL to the HTTPS address of your own server for a release. Use your own app identifiers and signing configuration. Keep keys outside the repository.
