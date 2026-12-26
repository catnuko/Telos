<p align="center">
  <a href="https://catnuko.github.io/Telos/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="website/assets/telos-night.jpg">
      <img src="website/assets/telos-ios.jpg" width="100%" alt="Telos on iPhone with Tasks, Chat and Spaces">
    </picture>
  </a>
</p>

<div align="center">

# Telos

**An open-source personal AI assistant you can host yourself**

[Website](https://catnuko.github.io/Telos/) · [Downloads](https://github.com/catnuko/Telos/releases/latest) · [Quick start](#quick-start) · [简体中文](README.md)

</div>

Planning a sunrise shoot? Ask Telos to put the route and departure times on a card. Pair a computer to check the weekend forecast every Friday. Save the spots you like in a photo map you can use again.

| On iPhone | Try asking | What happens |
| --- | --- | --- |
| [Chat](website/assets/chat-light.webp) | Plan a walk to the coast for sunrise on Saturday. | Review the itinerary in chat and adjust the time or route. |
| [Tasks](website/assets/goals-light.webp) | Check the weekend forecast every Friday. | Track progress, check the next run or pause a schedule. |
| [Spaces](website/assets/spaces-light.webp) | Make a map of my favorite photo spots. | Keep a mini app that you can reopen and update with new places. |

Screenshots show a development build in the iPhone simulator with sample data in Chinese. [Explore the light and dark views](https://catnuko.github.io/Telos/#showcase).

## Quick start

[v0.2.0](https://github.com/catnuko/Telos/releases/tag/v0.2.0) includes Apple silicon macOS, Windows x64, and Linux server packages. Build and sign iOS locally. The signed Android installer is still available in [v0.1.0](https://github.com/catnuko/Telos/releases/tag/v0.1.0); its features and interface may differ from the latest source.

| Platform | Get started |
| --- | --- |
| Android | [Download v0.1.0 APK](https://github.com/catnuko/Telos/releases/download/v0.1.0/Telos-0.1.0-android.apk) |
| macOS · Apple silicon | [Download v0.2.0 DMG](https://github.com/catnuko/Telos/releases/download/v0.2.0/Telos-0.2.0-arm64.dmg) |
| iPhone | [Build with Xcode](#ios) |
| Windows x64 | [Installer](https://github.com/catnuko/Telos/releases/download/v0.2.0/Telos-0.2.0-setup.exe) · [Portable ZIP](https://github.com/catnuko/Telos/releases/download/v0.2.0/Telos-0.2.0-win64.zip) |
| Linux x64 / ARM64 | [Offline npm package](https://github.com/catnuko/Telos/releases/download/v0.2.0/catnuko-telos-0.2.0.tgz) · [Server deployment guide](server/README.md) |
| Web · Docker | [Run from source or self-host](#self-hosting) |

Add a model endpoint in Settings and select a default model. Use OpenAI, Anthropic or a compatible local service. The iPhone app can run without a Telos host. Requests still go to the configured provider, whose fees may apply.

### iOS

On a Mac with Xcode, start an iOS 17 or newer simulator. Install XcodeGen and build the app.

```sh
brew install xcodegen
git clone --branch v0.2.0 https://github.com/catnuko/Telos.git
cd Telos
./mobile/ios/build-install.sh
```

For a physical iPhone, set `DEVELOPMENT_TEAM` and a unique `PRODUCT_BUNDLE_IDENTIFIER` in the local file `mobile/ios/.env.local`. Connect and unlock the phone, then run `./mobile/ios/install-device.sh` from the repository root.

### Self-hosting

For the web app and host service, use Node.js 22 or later and pnpm. If you already cloned the repository, start at the install step in the project root.

```sh
git clone --branch v0.2.0 https://github.com/catnuko/Telos.git
cd Telos
pnpm install
pnpm build
pnpm start
```

Open the [local web app](http://127.0.0.1:8787). You can also open a paired host in a mobile browser and add the web app to your home screen.

**Docker Compose**

Set `TELOS_ACCESS_TOKEN` to a long, random passphrase in a local `.env` file at the repository root, then start the container.

```sh
docker compose up -d --build
docker compose ps
```

The default port is `8787`. The `telos_home` and `telos_workspace` volumes store state and workspace files respectively. Use HTTPS or a trusted private network for remote access.

## How the phone and computer work together

- **On your phone** — Use the main chat for ongoing work and side chats for separate questions. Save models, skills and custom records as reusable resources.
- **Pair a host** — Generate a pairing code in the host settings and scan it from the phone’s connection settings. Sync chats and tasks, and use files, the terminal and the browser on the host. Keep the host online for scheduled runs.
- **Control access** — Review operations that require approval before they run. Host tools inherit the permissions of the user running Telos. Pair only trusted devices and services.

<details>
<summary>Architecture, development and packaging</summary>

The SwiftUI and Jetpack Compose clients each have an on-device engine. When paired, a Fastify service coordinates model calls, tools, approvals and schedules. The web app, Electron client and CLI share host state, which the daemon restores from its event log.

| Task | Run from the repository root |
| --- | --- |
| Web development | `pnpm dev` |
| Desktop development | `pnpm dev:desktop` |
| Checks and tests | `pnpm typecheck` · `pnpm test` |
| Package on the target OS | `pnpm package:mac` · `pnpm package:win` |
| Android · JDK 17 + SDK 35 | `./mobile/android/build.sh` |
| Inspect a running host | `pnpm cli status` · `pnpm cli tasks` |

</details>

[Report an issue](https://github.com/catnuko/Telos/issues) · [Pull requests](https://github.com/catnuko/Telos/pulls) · [Apache License 2.0](LICENSE)
