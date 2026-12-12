# Changelog

All notable changes to Sift are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and releases use
[Semantic Versioning](https://semver.org/).

Query timings are the median of 100 runs over a synthetic 250,000-entry index,
measured with `make perf` on GNOME Shell 51. Lower is better.

## [Unreleased]

## [1.5.3] - 2026-12-12

### Added

- The Sift icon now heads the About page in Preferences, next to the name
  and version.

### Changed

- Preferences reorganized without new pages: the Search page opens with a
  merged Opening Sift group (overview, fullscreen guard and shortcuts),
  Reset-all settings moved from Appearance to About (and now also resets
  the terminal settings), and explanations are rewritten shorter
  throughout. How to use is now short rows instead of walls of text.

## [1.5.2] - 2026-12-12

### Fixed

- Preferences → About shows the new release's changelog again under
  "What's new". Dropping the GitHub API for the update check (1.3.1) had
  also dropped the release body that section rendered from, leaving a
  placeholder. The changelog is now fetched as the raw CHANGELOG.md pinned
  at the new release's tag — no API, no rate-limit exposure — and any
  failure falls back to the release-page placeholder.

## [1.5.1] - 2026-12-11

### Fixed

- Clicks and other presses inside an open folder in the app grid no longer
  close the folder. Presses inside the folder's scrollable tile list report
  no source actor, so they were mistaken for outside clicks; they are now
  located by hit-testing the click position. Clicking outside still closes
  the folder, and clicking the search entry still closes it and focuses the
  entry.

## [1.5.0] - 2026-12-11

### Added

- Shell commands: type `!` followed by a command in search (for example
  `!ls -la`) to run it in your terminal. Pick the terminal and whether it
  stays open after the command finishes under Preferences → Behavior →
  Commands; keeping it open is the default, so command output stays on
  screen in a fresh shell.

### Changed

- Content search limits loosened: PDFs up to 100 MB and Office documents up to
  50 MB are now indexed, each file contributes up to 4 MB of text (was 2 MB),
  and `pdftotext` gets 60 seconds, keeping partial text on timeout. The
  Light/Balanced/Deep presets now allow 128 MB/50,000 files, 512 MB/150,000,
  and 2 GB/250,000 respectively.

### Fixed

- A configured root that cannot be read right now (unplugged drive, automount
  not ready) no longer wipes the name index, the on-disk cache, or indexed
  file contents; the previous results stay searchable and the scan retries
  once the root is readable again.
- An invalid daemon config now fails at startup with the error instead of
  silently falling back to indexing the whole home directory.
- Files whose text extraction failed (busy disk, corrupt archive, missing
  `pdftotext`) are retried on the next refresh instead of being recorded as
  permanently empty; installing `pdftotext` no longer needs a daemon restart.
- Large folders dropped into a watched root are indexed in one pass instead
  of one sorted insertion per file, and a folder replaced by an atomic rename
  no longer leaves stale children searchable or goes unwatched.
- Slow content searches no longer trip the client's 500 ms timeout and block
  all queries for 5 seconds.
- Empty workspaces are no longer deleted when GNOME uses a fixed workspace
  count, and the keyboard selection is visible again in light and clear glass.
- Clicking outside an open folder in the app grid no longer throws a
  JavaScript error when the click reports no source actor.

## [1.4.0] - 2026-12-09

### Added

- Search inside files. Turn on **Search inside files** under Search → File
  contents to index text, PDF, and modern Office documents in the background,
  then type `c TODO` or `in:TODO` for ranked matches with a snippet. The index
  stays local, updates as files change, skips generated, binary, and sensitive
  files, and is bounded by a Light, Balanced, or Deep budget. Add your own
  ignore patterns or clear the index at any time.

### Changed

- `sift --doctor` is a full diagnostic report: extension and daemon versions,
  live index and content status, permissions, `pdftotext`, config validation,
  and recent log lines.
- Preferences are grouped into glass, brightness, motion, files, content, and
  shortcuts. The Files page shows live name and content index status.

### Fixed

- Sift restarts the search daemon automatically after it stops, and disabling
  the extension stops the daemon instead of leaving it running.
- Opening Sift and switching views is smoother: hidden views are prepared
  before the animation, footer hints are cached, the grid no longer animates a
  page jump on open, and the workspace rebuilds previews while hidden.

## [1.3.1] - 2026-12-05

### Fixed

- Update checks no longer fail with HTTP 403 when GitHub's anonymous API rate
  limit is exhausted; Sift reads the release page instead.

## [1.3.0] - 2026-12-05

### Added

- Currency conversion: type `10 USD to EUR` in search. Sift uses daily
  EUR-based rates, caches them locally, and refreshes at most once a day. Turn
  it off under Search → Results to stop conversions and the request.
- Dice roller: type `roll 4d6` or `roll d20` to roll dice with a system random
  source. The result shows the total and each die.
- Emoji search: type `:` followed by a shortcode such as `:fire` or `:heart`,
  then press Enter or Ctrl+C to copy the emoji.

### Changed

- Enter on a calculation or emoji now copies it and pastes it into the focused
  window. Ctrl+C still copies without pasting.

## [1.2.0] - 2026-12-03

### Added

- Type in the workspace view to filter windows by title or app name. Matching
  windows are highlighted and Enter focuses the first match; Esc clears the
  filter before closing the view.
- Ctrl+Space previews the selected file with GNOME Sushi when it is installed.
- App grid folders: drag an app onto another to group them. A folder opens as
  a floating panel over the grid; click its name to rename it, and drag apps
  out to remove them.
- Drag app tiles to reorder the grid. The first reorder switches to a Custom
  order and explains the change once.

### Changed

- The app grid now defaults to Smart. Existing explicit order choices are
  kept.

### Fixed

- Folder panels shrink to their contents, always show their apps, and close
  when clicking anywhere outside the panel.
- The workspace strip keeps its 8px inset and shares the fixed grid viewport,
  so a partly visible card reads as a pan hint and cards cannot push the footer
  out of the panel.

## [1.1.0] - 2026-11-30

### Added

- Glass corner radius and blur strength sliders, and an app grid icon-size
  slider.
- The Updates page is now an About page that shows the available release's
  changelog, with a plain note when Sift is up to date.

### Changed

- Flat glass is a solid panel with no blur, refraction, rim, halo, or desktop
  translucency. Its blur slider is disabled, and Clear disables both brightness
  sliders because they do not affect it.
- File search is up to five times faster on a full index, and the daemon uses
  about 4 MiB less memory at rest.
- App ranking is about 20% faster.

### Fixed

- Reopening the workspace view no longer rebuilds every window preview, which
  removes the repeated animation stutter while a window is open.
- Ctrl+C copies the selected file or folder path. Calculator copy is unchanged.
- Calculator unit results round to two decimals: `365 days to years` shows
  `approx. 1 year` instead of `approx. 0.9993368817 years`.
- Reset arrows disable immediately, so a double click cannot reset the same
  setting twice.

### Performance

| Query | p50 | p95 |
| --- | ---: | ---: |
| Exact file name | 1.6ms | 2.1ms |
| Broad prefix (`file-24`, nearly every entry matches) | 8.7ms | 13.8ms |
| Fuzzy (`projfile`) | 1.8ms | 1.9ms |
| Multi-word (`project 0421 file`) | 2.4ms | 4.1ms |

## [1.0.1] - 2026-11-28

### Fixed

- Pressing Enter on a calculation copies the result, like Ctrl+C.
- System-wide installs explain that Sift is not in a distro repository yet and
  link to the release page for package updates.
- Arch packages no longer print directory-permission warnings on install.

### Performance

The daemon is unchanged from 1.0.0; timings are repeated for comparison.

| Query | p50 | p95 |
| --- | ---: | ---: |
| Exact file name | 8.6ms | 8.9ms |
| Broad prefix (`file-24`, nearly every entry matches) | 24.1ms | 27.7ms |
| Fuzzy (`projfile`) | 6.3ms | 7.1ms |
| Multi-word (`project 0421 file`) | 10.4ms | 10.7ms |

## [1.0.0] - 2026-11-27

The first stable release.

### Added

- Spotlight-style search for applications, files, folders, settings panels,
  arithmetic, unit conversions, and optional web results.
- A-Z app grid with configurable order, labels, keyboard paging, and app
  actions.
- Workspace switcher with live window thumbnails, minimized-window cards,
  drag-and-drop window moves, workspace reordering, and close buttons.
- Liquid glass rendering with Auto, Light, Dark, and Clear modes and Liquid,
  Crystal, Glow, and Flat styles.
- Rust `siftd` daemon for file indexing, fuzzy matching, and calculations, with
  D-Bus activation and a local usage store.
- Login overview takeover that goes straight to the desktop, with a sentinel
  session mode so Sift never loads at GDM.
- One-line installer that downloads release artifacts and verifies
  `SHA256SUMS`.
- Debian/Ubuntu `.deb`, Fedora/openSUSE `.rpm`, and Arch Linux `.pkg.tar.zst` packages.
- Update checker and updater in Preferences, with a once-a-day background
  check and optional notification.
- `sift --doctor` diagnostics for the shell version, extension state, daemon,
  D-Bus service, config, cache, and inotify limit.
- Full uninstall that removes the extension, binaries, service file, settings,
  learned ranking, config, cache, and index data. `KEEP=1` preserves data for a
  later reinstall.
- Community files, issue and pull-request templates, release notes, and an SVG
  icon.

### Fixed

- App grid and workspace view open quickly and correctly after login, logout,
  or an extension reload.
- Minimized windows stay on their workspace card.
- The first workspace view shows the current windows.
- Sift starts before the login animation and does not flash the GNOME overview.

### Performance

| Query | p50 | p95 |
| --- | ---: | ---: |
| Exact file name | 8.6ms | 8.9ms |
| Broad prefix (`file-24`, nearly every entry matches) | 24.1ms | 27.7ms |
| Fuzzy (`projfile`) | 6.3ms | 7.1ms |
| Multi-word (`project 0421 file`) | 10.4ms | 10.7ms |
