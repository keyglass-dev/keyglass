# Code Signing Policy

Free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org).

## Project

- **Repository:** https://github.com/keyglass-dev/keyglass
- **Releases:** https://github.com/keyglass-dev/keyglass/releases
- **License:** Dual-licensed under MIT or Apache-2.0 (`LICENSE-MIT`, `LICENSE-APACHE`)

## Signing Scope

The following Windows release artifacts built from this repository are signed with the SignPath Foundation certificate:

- `keyglass-studio.exe` (desktop application)
- `keyglassd.exe` (local background daemon)
- `fluxctl.exe` (command-line interface)
- `keyglass-studio_<version>_x64-setup.exe` (NSIS installer)

The following artifacts are **not** signed with the SignPath Foundation certificate:

- Bundled FFmpeg helper binaries (`keyglass-ffmpeg.exe`, `keyglass-ffprobe.exe`), which are compiled from upstream FFmpeg source in CI
- Optional/community modules from external repositories or catalogs
- Pull-request, development, local, or fork builds
- macOS binaries (signed with Apple Developer ID and notarized by Apple) and keyboard Linux/RP2040 packages (signed with Keyglass's offline-rooted minisign release key)

## Build and Signing Process

Official Windows releases are built exclusively on GitHub-hosted `windows-latest` runners by [`.github/workflows/release.yml`](.github/workflows/release.yml) from version tags (`v*`) on protected `main`.

1. GitHub Actions compiles the Windows executables and uploads the project-owned `.exe` files as a workflow artifact (`windows-executables-unsigned`).
2. SignPath verifies the GitHub Actions origin and signs those executables (`executables` artifact configuration) after manual maintainer approval.
3. GitHub Actions bundles the signed executables into the NSIS installer and uploads it as a workflow artifact (`windows-installers-unsigned`).
4. SignPath verifies the origin and signs the NSIS setup executable (`installers` artifact configuration) after manual maintainer approval.
5. CI verifies the Authenticode signatures and publishes the signed installer to GitHub Releases.

## Team Roles

Keyglass is currently a single-maintainer open-source project under the `keyglass-dev` GitHub organization:

- **Committer, Reviewer, Release Approver, and Signing Approver:** [`@Scott-Meyer`](https://github.com/Scott-Meyer) ([`keyglass-dev` organization owner](https://github.com/orgs/keyglass-dev/people))

Multi-factor authentication (MFA) is required for GitHub and SignPath access. Every production signing request requires manual approval.

## Privacy Policy

Keyglass runs locally on your computer and talks to your keyboard over USB. It does not collect analytics, telemetry, or crash reports, and it will not transfer information to networked systems unless specifically requested or configured by the user (for example: checking for software updates from `https://keyglass-dev.github.io/keyglass/`, browsing or installing optional modules from a catalog, or enabling network-using modules such as weather, MQTT, or printer status).

## System Changes and Uninstallation

The Windows installer:

- Installs Keyglass Studio and its local helpers under the selected installation directory (`%LOCALAPPDATA%\Programs\Keyglass Studio` or `Program Files`), creates a Start Menu shortcut, and registers an uninstall entry
- Optionally registers a per-user sign-in entry for the local daemon (`keyglassd.exe`)
- Stores user configuration, media, and installed modules under `%LOCALAPPDATA%\keyglass`
- Communicates with connected Flux keyboard USB interfaces (WinUSB / HID)

To uninstall, open **Windows Settings → Apps → Installed apps** (or **Control Panel → Programs and Features**), select **Keyglass Studio**, and choose **Uninstall**.

## Verifying a Signature

Right-click any signed `.exe` file → **Properties → Digital Signatures** and confirm a valid SHA-256 timestamped signature issued to **SignPath Foundation**, or run in PowerShell:

```powershell
Get-AuthenticodeSignature .\keyglass-studio_<version>_x64-setup.exe | Format-List
```
