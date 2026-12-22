# Orca Development Environment

Setup details beyond [`CONTRIBUTING.md`](../.github/CONTRIBUTING.md).

## Prerequisites

Install Node 24 (24.16.0 or later), the pnpm version in `packageManager` in [`package.json`](../package.json), and the Bun version in [`config/.bun-version`](../config/.bun-version).

The server, its workers, and its packaged dependencies target Node 24. Older builds of `node:sqlite` truncate saved operation keys at the first NUL. If you run the server with your own Node executable, use 24.16.0 or later in the 24.x line, or 26.1.0 or newer.

The compatibility launcher and CLI still target Node 18. The launcher hands off to bundled Node 24 before loading server code. WSL guest programs and host discovery retain their Node 18 minimum. Keep Node 24 APIs and server imports out of these host compatibility paths.

`corepack enable` needs Corepack 0.34.5 or newer (`npm install -g corepack@latest`). On Windows it fails with `EPERM` outside an elevated shell when Node is in `C:\Program Files\nodejs`; run `npm install -g pnpm@<that version>` instead.

`pnpm install` compiles native modules such as `node-pty`, so a fresh machine also needs:

- **macOS**: Xcode Command Line Tools (`xcode-select --install`).
- **Windows**: Python 3 and Visual Studio Build Tools with the "Desktop development with C++" workload.
- **Linux**: a C++ toolchain, Python 3, Electron's libraries, and `xvfb` (used by `*.electron.test.ts` when `DISPLAY` is unset). On Ubuntu 24.04+ and Debian 13+ (older releases name the last package `libasound2`):

  ```bash
  sudo apt-get update && sudo apt-get install -y build-essential python3 xvfb libgtk-3-0 libnss3 libgbm1 libasound2t64
  ```

  On openSUSE:

  ```bash
  sudo zypper install -y gcc gcc-c++ make python3 xorg-x11-server-Xvfb xvfb-run libgtk-3-0 mozilla-nss libgbm1 libasound2
  ```

  On openSUSE Leap 15 / SLES 15 (where default `gcc-c++` is GCC 7, too old for Node 24's C++20 requirement), also install `gcc13 gcc13-c++` (or newer) and export the matching compiler variables (for example `export CC=gcc-13 CXX=g++-13`) before running `pnpm install`, `pnpm test`, and `pnpm dev`.

Re-run `pnpm -C mobile install --frozen-lockfile` whenever `mobile/pnpm-lock.yaml` changes.

## Dev Profiles and Parallel Instances

`pnpm dev` in a linked Git worktree uses its own profile, renderer port (from 15200), and CDP port (from 9333), so worktrees run side by side. The main checkout uses the shared `orca-dev` profile. The chosen profile and ports are printed on an `ORCA_DEV_INSTANCE` line and written to `out/dev-instance.json`.

| Option                                                                  | Effect                                                     |
| ----------------------------------------------------------------------- | ---------------------------------------------------------- |
| `pnpm dev --shared-profile` or `ORCA_DEV_PROFILE=shared`                | Use the shared `orca-dev` profile                          |
| `pnpm dev --worktree-profile` or `ORCA_DEV_PROFILE=worktree`            | Use a per-worktree profile, including in the main checkout |
| `ORCA_DEV_USER_DATA_PATH=<dir>`                                         | Use an explicit profile directory                          |
| `REMOTE_DEBUGGING_PORT=<port>`, `ORCA_DEV_RENDERER_PORT=<port>`         | Pin a port                                                 |
| `pnpm dev --seed-profile[=<dir>]` or `ORCA_DEV_SEED_PROFILE=<dir or 1>` | Seed an empty profile on first launch                      |

After a worktree is removed and no process still uses its profile, a later `pnpm dev` can automatically delete that profile and its saved state. Back up any state you need before removing the worktree; the `userData` field in `ORCA_DEV_INSTANCE` or `out/dev-instance.json` gives the profile directory.

Seeding copies projects, workspaces, settings, SSH targets, and the Orca account session from another profile (default `orca-dev`, else the installed app's). Seed from `orca-dev` if you need to stay signed in: dev builds cannot decrypt secrets the installed app encrypted.

```bash
pnpm dev:seed-profile [--from=<profile dir>] [--to=<profile dir>] [--reset]
pnpm dev:fresh [--keep] [--seed-from[=<profile dir>]]   # temporary profile, removed on exit
```

### Tern terminal experiment (macOS desktop)

After installing the locked root dependencies, run `sh config/scripts/development/launch/tern-lab.sh` from this checkout. The launcher uses a separate home, Orca profile and Codex home under `~/.orca-tern-lab/`; it does not seed the installed app's accounts or sessions. It accepts the tools in `~/.orca-tern-lab/tools/node_modules/.bin` or the system path. The first run verifies and caches the two Tern 1.0.1 web assets (about 114 MiB). They are not shipped in the packaged application.

The launcher also caches Tern's pinned **Noto Sans CJK SC** fallback and SIL Open Font License (about 16 MiB). Panes request the verified local face only when needed; rendering Chinese characters does not send text or font requests to the Internet. If the local font is missing or invalid, that pane switches to xterm rather than continuing to paint missing-glyph boxes. This covers display, not IME composition.

Open a **local** terminal. From the checkout, run `node config/scripts/development/tern-lab-mermaid.mjs` to print a native Mermaid flowchart through the PTY. In other folders pass the absolute path to that script. Tern renders live bytes; xterm still handles snapshots, normal terminal replies and flow control. **Use xterm** returns to the same shell. Set `localStorage.setItem('orca.ternLab', '0')` in this dev renderer to disable Tern for new panes.

To try **diagrams, math and live pages** as one terminal output, launch the lab with `ORCA_TERN_WEB_ORIGINS=http://127.0.0.1:4173 sh config/scripts/development/launch/tern-lab.sh` from the checkout. In a local terminal inside it, change to the same checkout by absolute path (the lab home is isolated) and run `./node_modules/.bin/bun config/scripts/development/tern-lab-graphics-demo.ts`. The sample serves only its counter page on loopback; click its block, click **Increment**, then **Return to terminal**. Ctrl+C stops the sample server.

For local Codex CLI replies, use `codex --no-alt-screen` in a visible lab terminal with Orca's Codex hooks enabled. Completed Mermaid fences, TeX math, and allowed links are projected into Tern's transcript; shell text, quoted examples and tool output are not treated as assistant replies. A standalone `webpage: https://preview.example/path` requests a page. A page stays at its Tern web-block position, not a separate browser tab. Tern's static scrollback copy supplies the page geometry; a sandboxed, credentialless iframe hosts the live page on click.

Web frames are denied unless their origin is listed at launch. Use comma-separated exact origins (no paths or trailing slash), either HTTPS DNS names or `http://127.0.0.1:<port>`; the latter also permits HTTPS at that host and port. Sites that refuse framing cannot be embedded. Clipboard paste, IME composition, rich-history restore from xterm snapshots and fullscreen alternate-buffer reply projection are not supported in this experiment.

**Kiro notebook (local macOS, V3).** In a visible local Kiro CLI pane with Orca's Kiro hooks enabled, each completed turn appends a cell containing the prompt and the final assistant reply. Artifacts appear where the reply references them, not in a pinned tray. The original terminal is the last cell: **Show live terminal** returns to its input; **Terminal only** and **Notebook** switch views without restarting Kiro. If you are reading an earlier cell, a new reply does not pull you to the bottom.

Use Markdown image references for workspace PNGs, Mermaid fences for diagrams, and TeX for math. Named Markdown links to workspace `.html`/`.htm` files offer inert, structural snapshots (no authored scripts, CSS, network resources or navigation). An approved HTTP(S) link offers a real page on click, subject to the origin policy above. Named links to `.xlsx` files preview cached values from up to four visible sheets, A1:P40, without evaluating formulas. Only accepted, bounded local files are loaded. Updating a file after a turn does not replace an earlier cell's snapshot.

Notebook history is in memory for the current bound terminal and Kiro session, up to 64 completed turns or 24 MiB of content. Earlier cells are evicted with a notice. History is not an `.ipynb` file, does not survive a detach or restart, and does not backfill conversations from before the notebook mounted.

Notebook delivery belongs to the local terminal, not to the optional Tern canvas. If Tern times out or you choose **Use xterm**, the same cells and terminal remain. The launcher checks the lab journal and the invoking account's `KIRO_HOME` (default `~/.kiro`) **read-only**, for the exact session and workspace only. To keep journal lookup exclusively inside the lab, set `ORCA_TERN_KIRO_JOURNAL_HOME=''` when launching. A second root does not grant access to artifacts outside the workspace or import login credentials.

To test beside an already running lab instance, use a separate checkout and an absolute `ORCA_TERN_LAB_DIR`, e.g. `ORCA_TERN_LAB_DIR="$HOME/.orca-kiro-lab" sh config/scripts/development/launch/tern-lab.sh`. Never point concurrent instances at the same profile. A new profile may require its own Kiro login and Kiro hook setup.

## Installs and Builds

- Local installs use pnpm's global virtual store (`~/pnpm/store`) shared by all worktrees. Do not keep a `node_modules` in your home directory: it hides missing-dependency bugs. Set `ORCA_PNPM_GLOBAL_VIRTUAL_STORE=0` in your shell to opt out.
- Before a cross-architecture build (including `pnpm build:mac`, which builds x64 and arm64), run `pnpm install:release`.
- On macOS, `pnpm build` and `pnpm build:native` build universal (arm64 + x86_64) Swift helpers, which need full Xcode. If the Command Line Tools are the active developer directory, run `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer pnpm build` or `sudo xcode-select -s /Applications/Xcode.app/Contents/Developer`.
- On Linux, `pnpm build`, `pnpm build:native`, and packaging need a running Docker daemon for the clipboard helper. For native Wayland development, run `pnpm build:native` before `pnpm dev`. See the [clipboard build guide](../native/wayland-clipboard/README.md#building-and-testing).

## Troubleshooting

- Main-process source maps are off in local builds and `pnpm dev` to save disk space and build time; set `ORCA_DEV_MAIN_SOURCEMAPS=1` (or `ORCA_MAIN_SOURCEMAPS=1` for `pnpm build`) when you need them.
- Renderer misbehaving in dev: set `ORCA_DEV_BUNDLED=0` to turn off bundled dev mode, and report it.
- Test passes alone but fails after others: add `// @orca-isolated-worker` to the file; `ORCA_VITEST_ISOLATE_EVERY_FILE=1` isolates every file to confirm a leak. Windows always isolates every file, because native addons kept across files corrupt the heap.
- Slow typechecks: where supported, `pnpm tc` keeps incremental caches in `.cache/typecheck/`; delete it to force a fresh check.
