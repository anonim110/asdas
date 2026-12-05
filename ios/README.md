# Murmur for iOS

This is an iOS 16+ native WebKit shell for the existing HTTPS Murmur web application. It uses the same origin for API and session cookies, and loads the production website at launch. External links open in Safari. The UI is updated by deploying the web client, not embedded in this IPA. Google login via external browser is not integrated with WebKit session transfer; use email/password for now.

The GitHub Actions workflow builds an unsigned arm64 IPA. Sign it with your own Apple account before installing on a device. This is not an App Store submission. The app needs the server and database to be online. No secrets are embedded.

To generate locally on macOS: install XcodeGen, prepare the icon asset as in the workflow, then run xcodegen in ios/ and build with Xcode.
