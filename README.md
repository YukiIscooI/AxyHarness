# AxyHarness

AxyHarness is a local workbench for running coding agents on Windows 11 and Android. Connect your own model endpoint, open a project and choose which tools can read or change its files.

## Getting started

Download a build from [Releases](../../releases). On Windows, choose x64 for most Intel and AMD PCs or ARM64 for Windows on Arm. The portable build runs without installation. Both editions require the WebView2 runtime. The Windows binaries are unsigned.

On Android, install the APK on Android 8 or later with a current Android System WebView. The APK is signed with a local development key.

1. Select **Add provider** and enter the API base URL, protocol and authentication details.
2. Enter a model ID or select **Discover** if the provider supports model listing.
3. Select **Save & use**. A regular message uses the project agent. Review approval prompts and use **Timeline** to inspect or restore earlier file versions.
4. Type `/` for commands. Try `/chat` without tools, `/ask` for read-only access, `/plan` for a proposal or `/review` for feedback. Each command applies only to its own message.

Scroll inside a code block to read at your own pace. Select **Latest** to follow the conversation again.

`/agents` starts a coordinator and two workers. For example, `/agents 4 review the project structure` requests four agents in total. Model calls and compatibility scans may incur charges from your provider.

## Data and permissions

Sessions and project history are stored locally. Requests send relevant conversation and project context to your configured model provider. API keys use Windows DPAPI or Android Keystore-backed encryption. File checkpoints do not reverse external actions performed by MCP servers.

## Build on Windows

Use Node.js 22.22 or newer with npm. For Android, set `JAVA_HOME` to JDK 17 and `ANDROID_HOME` to an SDK with Android Platform 35 and Build Tools 35.0.0. The Windows build script retrieves a pinned .NET SDK into a local tools directory.

```powershell
npm ci --legacy-peer-deps --ignore-scripts
npm test
npm run build
.\windows\build.ps1 -RequireUI
.\android\build.ps1
```

Packages are written to `release`. The Android build creates a signing key on first use. Keep `android/.tools/local.keystore` and `android/.tools/local.pass` private and back them up for future updates.

## Preview status

Artifact previews are static. Android background execution is subject to system limits. The ARM64 and Android builds have not been tested on physical devices. The automated provider tests use mocked responses.
