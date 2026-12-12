<p align="center">
  <img src="extension/icons/sift.svg" width="112" alt="Sift icon">
</p>

<h1 align="center">Sift</h1>

<p align="center">
  Spotlight-style search, an app grid, and a workspace switcher for GNOME Shell 51.
</p>

<p align="center">
  <a href="https://github.com/AlphaBeast97/sift/actions/workflows/ci.yml"><img src="https://github.com/AlphaBeast97/sift/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/AlphaBeast97/sift/releases/latest"><img src="https://img.shields.io/github/v/release/AlphaBeast97/sift" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0--or--later-blue.svg" alt="License"></a>
  <a href="https://www.gnome.org/"><img src="https://img.shields.io/badge/GNOME%20Shell-51-4a86cf" alt="GNOME Shell 51"></a>
</p>

Sift replaces the GNOME overview with a fast, local-first launcher. Press
**Super**, type, and open an app, file, folder, settings panel, or web result,
or copy and paste a calculation, currency conversion, or emoji. **Super+A**
opens an app grid and **Super+Tab** opens a workspace switcher with live window
thumbnails. The interface and liquid glass run in GJS; file indexing, fuzzy
matching, calculations, currency conversion, and emoji lookup run in a small
Rust daemon (`siftd`) so the shell stays responsive.

Sift never phones home. File search reads names only, app usage stays on your
machine, and web search is off until you turn it on.

## Install

The recommended install downloads the latest release, verifies its
`SHA256SUMS`, and installs under `~/.local` without root:

```bash
curl -fsSL https://github.com/AlphaBeast97/sift/releases/latest/download/get.sh | bash
```

Pin a version with `SIFT_VERSION=v1.5.3`:

```bash
curl -fsSL https://github.com/AlphaBeast97/sift/releases/latest/download/get.sh \
  | SIFT_VERSION=v1.5.3 bash
```

Prefer to inspect first? Download `get.sh`, `sift-linux-x86_64.tar.gz`, and
`SHA256SUMS` from the [latest release](https://github.com/AlphaBeast97/sift/releases/latest),
verify the checksum, then extract and run the installer:

```bash
sha256sum -c --ignore-missing SHA256SUMS
tar -xzf sift-linux-x86_64.tar.gz
bash install.sh
```

On Wayland, GNOME Shell only rescans extensions at login. If the installer
prints the logout note, log out and back in, then run:

```bash
gnome-extensions enable sift@alphabeast97.github.io
```

Sift runs only in the user session. It is disabled while the screen is locked,
does not load at the GDM login screen, and comes back after unlock.

### From source

```bash
git clone https://github.com/AlphaBeast97/sift.git
cd sift
npm ci
make install
```

`make install` builds `siftd`, packs the extension, installs both under
`~/.local`, writes the D-Bus activation file, and enables the extension. Use
`make install PREFIX=/usr/local` only when that prefix is writable.

### Packages

Release assets also include system-wide packages for people who do not want to
build or run a user installer:

```bash
# Debian / Ubuntu
sudo apt install ./sift_1.5.3_amd64.deb

# Fedora / openSUSE
sudo dnf install ./sift-1.5.3-1.x86_64.rpm

# Arch Linux
sudo pacman -U ./sift-1.5.3-1-x86_64.pkg.tar.zst
```

Then enable Sift for your user and log out and back in on Wayland:

```bash
gnome-extensions enable sift@alphabeast97.github.io
```

Sift is not in distro repositories yet, so `apt`, `dnf`, `zypper`, and `pacman`
will not find new versions. To update, download the new package from the
[latest release](https://github.com/AlphaBeast97/sift/releases/latest) and
install it the same way. Sift's updater detects a system-wide install and links
to that page instead of replacing system files.

Use either the one-line installer or a package, not both. A copy installed in
your home folder takes precedence over the system package; removing the package
does not remove the home copy.

### Requirements

| | Needed for | Debian / Ubuntu | Fedora | Arch | openSUSE |
| --- | --- | --- | --- | --- | --- |
| GNOME Shell 51 | Runtime | `gnome-shell` | `gnome-shell` | `gnome-shell` | `gnome-shell` |
| GJS | Runtime | `gjs` | `gjs` | `gjs` | `gjs` |
| GLib tools | Build / tests | `libglib2.0-bin` | `glib2` | `glib2` | `glib2-tools` |
| Rust 1.99.1 | Build from source | [rustup](https://rustup.rs/) | rustup | rustup | rustup |
| Node.js + npm | Build / lint / tests | `nodejs npm` | `nodejs npm` | `nodejs npm` | `nodejs npm` |
| zip | Packing | `zip` | `zip` | `zip` | `zip` |

Prebuilt releases are Linux x86_64 and need glibc 2.35 or newer (Ubuntu 22.04+,
Debian 12+, Fedora 36+). Other architectures can build from source.

## Use

Sift disables the GNOME overview by default. Activities, the hot corner, swipe,
and the login overview do nothing, and login goes straight to the desktop. With
the overview disabled, the default shortcuts are:

| Action | Shortcut |
| --- | --- |
| Open or close search | **Super** |
| Open the app grid | **Super+A** |
| Open the workspace switcher | **Super+Tab** |
| Move the selection | **Up/Down**, **Tab**, **Page Up/Page Down**, **Home/End** |
| Open the selected item, or copy and paste a calculation or emoji | **Enter** |
| Open a new app window, or reveal a file | **Ctrl+Enter** |
| Preview the selected file | **Ctrl+Space** |
| Copy the selected calculation or emoji | **Ctrl+C** |
| Close the panel | **Escape** |

Turn off **Disable the GNOME overview** in preferences to keep GNOME's
overview. Super, Super+A, and Super+Tab go back to GNOME, and Sift opens with
**Ctrl+Space**, **Alt+A**, and **Ctrl+Super+Tab**. Record different shortcuts in
preferences; a recorded shortcut replaces its default.

Sift stays closed while an app is fullscreen. Turn off **Disable in fullscreen
apps** under Search → Fullscreen to allow shortcuts there.

### Search

- Type to search applications. Two or more characters also search file and
  folder names and evaluate arithmetic and unit expressions. Currency
  conversions such as `10 USD to EUR` use daily exchange rates; turn off
  **Currency conversion** under Search → Results to stop both conversion and the
  daily request. Type `roll 4d6` or `roll d20` to roll dice. Type `:` followed
  by an emoji shortcode, such as `:fire` or `:heart`, to search emoji. Turn on
  **Search inside files** under Search → File contents, then type `c TODO` or
  `in:TODO` to search text, PDF, and modern Word, LibreOffice, PowerPoint and
  Excel documents and show the matching snippet. The index is built in the
  background and updates as files change. It skips generated folders, binary
  files, and junk or secret filenames, and keeps at most 4 MB of text per file.
  Choose **Light** (128 MB of text or 50,000 files), **Balanced** (512 MB or
  150,000), or **Deep** (2 GB or 250,000) under Files → Content search to cap
  the total text and file count. **Clear content index** in the same section
  frees its disk space and turns the setting off.
- **Enter** opens an app or file; on a calculation, currency conversion, dice
  roll, or emoji it copies the result, closes, and pastes it into the focused
  window when there is one. Terminals get the paste shortcut they expect.
  **Ctrl+Enter** opens a new app window or reveals a file in the file manager.
  **Ctrl+C** copies the selected calculation, currency conversion, dice roll, or
  emoji without pasting. **Ctrl+Space** previews the selected file with GNOME
  Sushi when it is installed.
- Web results are off by default. Turn on **Search the web** under Search → Web,
  then type an address such as `example.com`, or a phrase to get a last
  **Search the web** row. Sift only contacts the network for web results you
  open, or for the fixed daily currency-rate refresh.
- Settings panel results are off by default. Turn on **Search settings panels**
  under Search → Results, then type part of a panel name such as `display` or
  `wifi` to open it directly.
- The panel height stays fixed while typing; extra results scroll.

### App grid

The grid button in the search bar and the empty-state button open the grid.
Arrows and paging keys move between tiles, an icon opens on **Enter**, and
typing switches back to search. Smart is the default order; **Order apps** under
Search → App grid can also sort A-Z, by recent use, most used, or a custom order.

Drag an app onto another app to create a folder, or onto a folder to add it.
A folder opens as a floating panel over the grid; click its name to rename it,
and drag an app out of the panel to remove it. Dragging a tile to a new position
switches the grid to a custom order; the first reorder explains that once. With
a folder open, **Esc** closes the panel before it closes Sift. Clicking anywhere
else in Sift, including the search bar or footer, also closes the folder.

### Workspaces and windows

The window button in the search bar or **Super+Tab** opens the workspace view.
Every workspace is a fixed-width card in a horizontal strip with live window
thumbnails. Minimized windows stay in their card and use the app icon in place
of the live thumbnail. About two and a half cards fit across, and each card
shows a row and a half of thumbnails; the partly visible card or row means
there is more.

- Click a workspace card or header, or press **Enter**, to switch to it.
  **Up/Down** select a window and **Enter** focuses it.
- Drag a window onto the middle of another card to move it there. Dropping it on
  a card edge, a gap between cards, or past the last card creates a new
  workspace at that spot, so an app can be placed behind the workspace it came
  from.
- Drag a workspace header onto another position to reorder it with its apps.
  **Ctrl+Left/Right** reorders the selected workspace and
  **Shift+Left/Right** moves the selected window to the previous or next
  workspace.
- Each window and workspace card has a close button. Empty workspaces left
  behind when their last window closes disappear immediately, and at most one
  empty workspace is kept.
- **Left/Right** move between workspaces, and pressing the workspace shortcut
  again returns to search.
- Type to filter windows by title or app name. Non-matching windows hide, the
  first match is selected, and **Enter** focuses it. **Esc** clears the filter
  first, then closes the view.
- When the strip does not fit, **Shift+wheel** or a horizontal wheel pans it, a
  plain vertical wheel pans it when the pointer is not over a scrolling card,
  and dragging near either edge scrolls automatically.

## Updates

Sift checks GitHub once a day while enabled, and whenever you open
**Preferences → About**. A newer release shows a notification and an
**Install update** button. The About page also shows the available release's
changelog; when Sift is up to date it shows a plain note instead. The updater
downloads the release, verifies `SHA256SUMS`, runs the same installer, and
removes the temporary files. On Wayland, log out and back in after installing.
Turn off **Check for updates automatically** to stop the background check;
manual checks still work.

System-wide packages are not self-updated, and Sift is not in distro
repositories yet. **Preferences → About** links to the release page; download
the new `.deb`, `.rpm`, or Arch package and install it with `apt`, `dnf`,
`zypper`, or `pacman`. Do not also run the one-line installer: a home-folder
copy takes precedence over the package.

## Preferences

```bash
gnome-extensions prefs sift@alphabeast97.github.io
# or
make prefs
```

The window covers glass mode, brightness, style, corner radius, blur strength,
animations, search panel height, maximum results, web search, settings panel
search, the fullscreen guard, app-grid labels, icon size, and order,
learned-ranking clearing, the GNOME overview takeover, and all three shortcuts.
An **About** page shows the version, links, update controls, and the available
release's changelog. A **Files** page configures the index and a **How to use**
page covers shortcuts, navigation, calculator examples, the app grid,
workspaces, privacy, and current limits. Changes apply live.

Extension settings are ordinary GSettings under
`org.gnome.shell.extensions.sift` and can be scripted with `gsettings`.

## File index

The daemon indexes `$HOME` by default, skipping hidden entries, symlinks,
unreadable folders, and common build, dependency, and cache directories. Its
configuration is `${XDG_CONFIG_HOME:-~/.config}/sift/config.toml`:

```toml
roots = ["~", "/data/projects"]
exclude_dirs = ["node_modules", "go/pkg/mod", ".cargo/registry", "~/Videos/raw"]
exclude_files = ["*.bak", "package-lock.json"]
content_budget = "balanced"
max_entries = 250000
```

- `roots` are expanded against `$HOME`. `roots = []` disables file search.
- `exclude_dirs` accepts a folder name (matches anywhere, such as
  `node_modules`), a relative path from the root, an absolute path, or a `~/`
  path. The built-in list covers Go, Rust, Java, Node, container, Steam, and
  other app caches; see `daemon/src/config.rs`.
- `exclude_files` skips matching file names in the content index only. It
  accepts globs such as `*.log` and is case-insensitive; name search still
  finds those files.
- `content_budget` is `light` (128 MB of text or 50,000 files), `balanced`
  (512 MB or 150,000), or `deep` (2 GB or 250,000).
- `max_entries` caps how many entries are kept (default 250,000, maximum
  1,000,000). Reaching the cap is reported as `Search index truncated`.

Edit these on the **Files** page in preferences; saving rewrites the TOML and
asks the daemon to rebuild in place. To do it by hand, edit the file and call:

```bash
gdbus call --session --dest io.github.alphabeast97.Sift \
    --object-path /io/github/alphabeast97/Sift \
    --method io.github.alphabeast97.Sift.Reindex
```

The index cache lives in `${XDG_CACHE_HOME:-~/.cache}/sift/`. A completed scan
writes it immediately; watcher changes are batched and flushed within ten
minutes or on quit. The footer shows `Indexing files…` while a scan runs and
`Search index degraded` / `Search index truncated` when the daemon cannot watch
a root, watches only part of it, or hits `max_entries`.

The daemon is D-Bus activated. The extension starts it on enable, a query
restarts it after a crash or manual stop, and disabling the extension asks it to
quit. The index stays on disk, so the next start reuses it.

The daemon watches every included folder, so changes appear without a reindex.
If the kernel's inotify watch limit is exhausted, `Status.watcher` becomes
`partial`; changes in unwatched folders appear on the next reconcile scan. Raise
`fs.inotify.max_user_watches` and run `Reindex` to try again. If the kernel's
event queue overflows, the daemon rebuilds its watches and rescans
automatically.

## Privacy

- File and folder search reads names only unless **Search inside files** is on.
  Content search is off by default; when turned on, it extracts text from files
  under the search roots into
  `${XDG_CACHE_HOME:-~/.cache}/sift/content-v1/`. PDF text uses `pdftotext` when
  it is installed. The index never leaves the machine. Hidden folders and secret
  filenames such as `*.pem`, `*.key`, and `id_rsa*` are skipped, and **Ignore
  file types** under Files → Content search adds your own patterns; name search
  still finds those files. Removing a folder from the indexed roots drops its
  content from the index and reclaims the space in the background. Turning the
  setting off stops updates and keeps the cache; use **Clear content index**
  under Search → File contents to delete it and reclaim the space immediately.
- App launches and repeated search choices stay in
  `~/.local/state/sift/usage.json` and never leave the machine. Picking a
  non-first app, file, or folder result twice promotes it for that query and its
  prefixes. A settings panel selected twice is favored whenever it appears in
  later searches. Learned choices do not expire; the store only drops the
  oldest entries when it grows beyond 300 apps or 200 queries. Clear the counts
  with **Clear learned ranking** in preferences.
- Web search is off by default and only runs when you choose a web result.
- Sift runs as your user. It never asks for root and has no telemetry.

## Performance

Measured with `make perf` on an Intel i5-8365U and GNOME Shell 51.1. The daemon
numbers are the median of 100 queries over a synthetic 250,000-entry index. The
shell numbers come from the headless harness at 1280x720 with 92 installed apps.
Re-run the command on your machine; these are measurements, not estimates.

| Daemon query | p50 | p95 |
| --- | --- | --- |
| Exact file name | 1.8ms | 3.0ms |
| Broad prefix (`file-24`, nearly every entry matches) | 8.7ms | 13.0ms |
| Fuzzy | 2.0ms | 3.1ms |
| Multi-word | 2.4ms | 4.5ms |

| Extension path | Time |
| --- | --- |
| Enable (disable to active) | 39.8ms |
| First app snapshot, 92 apps | 0.2ms |
| Cached app snapshot | 0.1ms |
| App search, exact name | 0.1ms |
| Warm search open | 4.9ms |
| Typing an exact app name | 0.7ms |
| First app-grid open, max frame | 17.0ms |
| First app-grid open, p95 frame | 16.8ms |
| First app-grid open, `open()` | 54.4ms |
| Prewarmed app-grid open | 33.7ms |

`make perf` rebuilds the extension zip, runs the release Rust benchmark, and
runs the headless shell benchmark; it prints both tables.

`make perf-views` measures opens and view switches frame by frame at glass blur
100%, 50%, and 0%. p50 stays at 16.7ms across search, grid, and workspace
transitions at every blur setting. Opens still block the main loop while the
overlay is transparent (workspace 9-29ms, grid 40-72ms), and some transitions
keep a few isolated first-paint or commit frames; no transition has sustained
jank. The
numbers are relative: the headless `FrameMeter` samples the main loop before
each redraw, so it does not see compositor or GPU blur cost.

Each release runs `make resources` on GNOME Shell 51 and includes the resulting
table in its release notes. Shell RSS is the whole headless GNOME Shell process,
so treat it as a trend rather than Sift's exact footprint.

## Troubleshooting

- **Something looks wrong.** Run `sift --doctor`. One report covers the shell
  and extension versions, extension state, daemon version and status, config
  validity, index roots, content index size and limits, `pdftotext`, cache and
  state permissions, the inotify watch limit, and recent Sift log lines. Paste
  the whole report into a bug report. The command exits non-zero when a check
  fails.
- **No file results, footer says the index is degraded.** Check whether the
  daemon runs:

  ```bash
  gdbus call --session --dest io.github.alphabeast97.Sift \
      --object-path /io/github/alphabeast97/Sift \
      --method io.github.alphabeast97.Sift.Ping
  ```

  Reinstall to restore the D-Bus service file, and check the journal for
  `siftd` errors.
- **The extension is installed but does not open.** Confirm it is enabled with
  `gnome-extensions info sift@alphabeast97.github.io`; on Wayland, log out and
  back in after the first install.
- **Glass looks flat or the text is hard to read.** Pick a glass mode and style
  in preferences. Auto follows the system color scheme; Light and Dark force
  their glass with their own brightness sliders; Clear is a near-transparent
  veil that keeps the desktop visible, with clean light text and a filled
  selection. Liquid bends the backdrop at the rim, Crystal sharpens that bend
  into a bright edge, Glow replaces the bend with a soft halo, and Flat is a
  solid panel with no blur or desktop translucency.

## Development

```bash
npm ci
make test          # GJS unit tests, schema test, Rust tests, lifecycle, eslint
make test-shell    # headless GNOME Shell smoke test
SIFT_E2E=1 make test-shell   # daemon + file-search end-to-end test
make check-pack    # metadata, schema, icon, and zip sanity check
make resources     # measure shell resource use for the release notes
make release       # build dist/ artifacts and SHA256SUMS
make packages      # build the .deb, .rpm and Arch packages (nfpm required)
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for the layout, style, and release
process. CI is owner-gated: it runs when the owner pushes to `main`, adds the
`ci` label to a pull request, or dispatches the workflow manually.

The extension talks to `siftd` over the session bus at
`io.github.alphabeast97.Sift` / `/io/github/alphabeast97/Sift`. The daemon
exposes `Ping`, `Query`, `Reindex`, `EnsureFresh`, `SetCurrencyEnabled`,
`SetContentEnabled`, `ClearContent`, and `Quit`, plus `Status` and `Config`
properties. The extension and daemon are versioned together.

## Uninstall

`make uninstall` stops the daemon and removes everything Sift added: the
extension, `siftd`, `sift`, the D-Bus activation file, GSettings, learned
ranking, config, cache and index data.

```bash
make uninstall          # full removal
make uninstall KEEP=1   # keep settings, ranking, config, cache and index data
```

Or call `packaging/install.sh --uninstall [--keep-data]` directly. `--keep-data`
is only useful for a later reinstall; without it nothing is left behind. These
commands remove a user install. If Sift came from a system package, remove it
with `apt`, `dnf`, `zypper` or `pacman`.

If you installed both, remove the home copy first (`make uninstall`), then the
package. Removing the package alone leaves the home copy, and GNOME Shell keeps
an extension loaded until you log out.

## License

GPL-3.0-or-later. See [LICENSE](LICENSE) and
[THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES). Release notes live in
[docs/release-notes](docs/release-notes) and the changelog in
[CHANGELOG.md](CHANGELOG.md).
