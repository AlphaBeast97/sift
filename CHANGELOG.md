# Changelog

All notable changes to Sift are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and releases use
[Semantic Versioning](https://semver.org/).

Query timings are the median of 100 runs over a synthetic 250,000-entry index,
measured with `make perf` on GNOME Shell 51. Lower is better.

## [Unreleased]

### Fixed

- Sift now restarts the search daemon automatically after it is stopped, and
  disabling the extension stops the daemon instead of leaving it running.

### Added

- Content search: turn on **Search inside files** under Search → File contents to
  index text, PDF, and modern Word, LibreOffice, PowerPoint and Excel
  documents in the background, then type `c TODO` or `in:TODO` to see ranked
  matches with a snippet. The index lives in the local cache and updates as
  files change. Generated folders, binary files, and junk or secret filenames
  are skipped, each file is capped at 2 MB of text, and the total index is
  bounded by a Light, Balanced, or Deep preset under Files → Content search.
  **Ignore file types** adds your own patterns. Removing an indexed folder
  drops its content automatically, and **Clear content index** frees the cache
  at any time.

### Changed

- `sift --doctor` is now a one-stop report for bug reports. It adds extension
  and daemon versions, live index and content status, root and permission
  checks, `pdftotext`, and recent log lines, and validates the config with
  `siftd --check-config`.
- Preferences have a clearer hierarchy: glass, brightness and motion are
  separate sections, file-content settings and shortcuts have their own groups,
  and the Files page now shows live name and content index status with a
  refresh button. The help text covers content search and its limits.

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
