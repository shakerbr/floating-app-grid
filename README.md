<div align="center">

<img src="assets/logo.svg" alt="Floating App Grid Logo" width="120" height="120" />

# Floating App Grid

**A fast, native-feeling floating App Grid overlay for GNOME Shell 48–51.**  
Opens right on your desktop without triggering Workspace Overview—and inside Overview without closing it.

[![CI](https://img.shields.io/github/actions/workflow/status/shakerbr/floating-app-grid/ci.yml?branch=main&style=for-the-badge&logo=githubactions&logoColor=white&label=CI)](https://github.com/shakerbr/floating-app-grid/actions/workflows/ci.yml)
[![GNOME Shell](https://img.shields.io/badge/GNOME%20Shell-48%20%7C%2049%20%7C%2050%20%7C%2051-4A86CF?style=for-the-badge&logo=gnome&logoColor=white)](https://extensions.gnome.org/)
[![Wayland & X11](https://img.shields.io/badge/Session-Wayland%20%26%20X11-26A269?style=for-the-badge)](https://wayland.freedesktop.org/)
[![License: GPL-3.0](https://img.shields.io/badge/License-GPL--3.0-E66100?style=for-the-badge)](LICENSE)
[![Release](https://img.shields.io/github/v/release/shakerbr/floating-app-grid?style=for-the-badge&color=813D9C)](https://github.com/shakerbr/floating-app-grid/releases)

<br />

<img src="assets/demo.gif" alt="Floating App Grid Demo" width="840" />

<sub><a href="assets/demo.mp4">Watch full 1080p MP4 demo (14s)</a></sub>

</div>

---

## Screenshots

| All Apps & Virtual Pinned Folder | A–Z Flat Grid & Smooth Scroll Fade | Instant Search & Keyboard Nav |
| :---: | :---: | :---: |
| <img src="assets/screenshot-main.png" alt="All Apps Grid" width="280" /> | <img src="assets/screenshot-az.png" alt="A-Z Flat Grid" width="280" /> | <img src="assets/screenshot-search.png" alt="Instant Search" width="280" /> |

---

## Features

- **100% Real GNOME Widgets, 2-Way Sync & Drag-to-Dock**  
  Embeds GNOME Shell's genuine `AppDisplay`, `AppIcon`, `FolderIcon`, and `AppFolderDialog`—not mocked tiles. Drag-and-drop sorting, folder creation, folder renaming, and **dragging apps directly to Ubuntu Dock / Dash to Dock to pin** work seamlessly from every tab and stay synced with GNOME's native App Grid.
- **Seamless Theme & Blur my Shell Integration**  
  Adapts automatically to **Light** and **Dark** modes, with or without **Blur my Shell** (`popup-menu-content` + `bms-popup-blur-target`). Includes a live **Corner Radius** slider (`0–48px`) synced directly to Blur my Shell's blur mask with zero corner artifacts.
- **Virtual “Pinned” Folder (Non-Destructive)**  
  Optionally groups dock-pinned apps into a real native `AppFolderDialog` folder at the start of the floating grid. Updates live when pinning/unpinning without modifying GNOME's native folders or layout.
- **Instant Search (Apps Only or Full GNOME Search) & Customizable Filter Bar**  
  - Compact centered search bar with type-to-search (no click needed), switchable between **Apps Only** and **Full GNOME Search** (Files, Settings, Calculator, Characters, and all installed GNOME search providers rendered inside the same unified scroll & theme surface).
  - Full 4-way arrow navigation, `Tab` / `Shift+Tab` tab cycling, and `Enter` to launch or immediately focus/switch to already-open windows.
  - Optional **Filter Bar** (`All Apps`, `A–Z`, **Home**, `Most Recent`, `Frequent`, `Pinned`, plus unlimited **Custom Tabs**) with per-tab enable/disable, drag-and-drop tab reordering, custom default tab (via Preferences or right-clicking any tab), optional session tab memory, and a single shared cubic GLSL smoothstep scroll-fade shader.
  - **Custom Tabs & Home Tab:** Create horizontal paged tabs (real `AppDisplay` with folders, drag-and-drop ordering, dots, and arrows matching `All Apps`) or vertical scrollable tabs with optional sections (`Apps`, `Pinned`, `Most Recent`, `Frequent`, `All Apps`), per-tab style overrides, and smart visible-app deduplication (`Apply To` + `Keep First In`).
  - **Interactive Swipe Carousel:** Smooth 1:1 reversible tab slides via **2-finger**, **3-finger**, or **mouse wheel** (configurable multi-select + **Loop Tabs** + **Slide / Fade / None** animation), centered `Leaving › Coming` gap pill, and a **3-second 2-step edge hint** on multi-page tabs.
  - **Persistent Usage Tracking:** Records real launches, focus switches, and active time in `~/.local/state/floating-app-grid/app-usage.json` using 14-day half-life frecency and automatic uninstalled-app pruning.
- **Granular Trigger Control**  
  Every trigger can be toggled independently (disabling any trigger cleanly restores GNOME's native behavior):

| Trigger | Behavior |
| :--- | :--- |
| **Dock “Show Apps” Button** | Opens floating box right over Desktop or Overview |
| **System Keyboard Shortcut** | Automatically tracks GNOME's *Show all apps* shortcut |
| **Three-Finger Swipe in Overview** | Swipe up to open; swipe down closes *only* when opened by swipe |
| **Super Key** | **Regular** (1 tap Overview, 2 taps App Grid) or **Reverse** (1 tap App Grid, keeping Hot Corner/Activities intact), configurable action while open (**Do Nothing**, **Close**, or **Open Overview**), plus optional **Long-Press Super** (**Floating**, **Native**, or **Overview**, triggered **While Holding** or **On Release**) |

- **Engineered for Speed & Low Overhead**  
  Lazy overlay and `AppDisplay` construction (`0 MB` boot UI RAM), event-driven Super long-press via `Clutter.Keymap::state-changed` (`0` idle wakeups/s), dynamic input filter active only while Super is held, cached settings/metrics, in-place label/dot updates, pooled swipe-preview tiles, auto-disabled GPU scroll shader, non-blocking async usage persistence, and 60-second idle cache reclamation.

---

## Installation

### Option 1 — Build & Install from Source

```bash
git clone https://github.com/shakerbr/floating-app-grid.git
cd floating-app-grid
make install
```

### Option 2 — Install from GitHub Releases

Download `floating-app-grid@shakerbr.shell-extension.zip` from the [Releases](https://github.com/shakerbr/floating-app-grid/releases) page, then run:

```bash
gnome-extensions install --force floating-app-grid@shakerbr.shell-extension.zip
```

### Enable & Configure

1. **Wayland:** Log out and log back in (on X11, press `Alt+F2`, type `r`, and press `Enter`).
2. Enable the extension:
   ```bash
   gnome-extensions enable floating-app-grid@shakerbr
   ```
3. Open Preferences:
   ```bash
   gnome-extensions prefs floating-app-grid@shakerbr
   ```

### Uninstall

```bash
make uninstall
```

---

## Preferences Overview

- **Layout:** Visual monitor position presets, box width/height, inner padding, corner radius, screen alignment & X/Y offsets, icon size, tile spacing, dynamic max columns, virtual Pinned folder, app labels, and running-app dot.
- **Tabs:** Filter Bar toggle, session tab memory, drag-to-reorder tabs, per-tab enable/disable, default tab selector, **Create New** custom tab wizard (horizontal paged or vertical sections, per-tab style overrides, smart deduplication), **Horizontal Scroll** inputs (`2-Finger`, `3-Finger`, `Mouse`), **Loop Tabs**, and **Slide / Fade / None** animation.
- **Search:** Toggle search box, **Apps Only** vs **GNOME Search** mode, top/bottom position, auto-focus on open, description/keyword matching, launch on Enter, and custom placeholder text.
- **Behavior:** Independent trigger toggles, Super Key mode & while-open action, **Long-Press Super** (action, While Holding / On Release trigger, hold duration), close on click outside / app launch, and open/close animation style & duration.
- Clean native Libadwaita UI with editable slider values, per-section reset buttons, and a **Reset All Settings** danger zone.

---

## Troubleshooting

- **Check GNOME Shell logs for extension messages:**
  ```bash
  journalctl -b /usr/bin/gnome-shell | grep -iE "floating-app-grid|FloatingAppGrid"
  ```
- **Updates not taking effect on Wayland:** GNOME Shell caches ES modules per session—log out and log back in after installing or updating.
- **Reset usage history:** Delete `~/.local/state/floating-app-grid/app-usage.json` and log out/in to start fresh.

---

## Compatibility

- **GNOME Shell:** `48`, `49`, `50`, `51`
- **Sessions:** Wayland & X11
- **Tested Alongside:** [Blur my Shell Plus](https://github.com/shakerbr/blur-my-shell-plus), Blur my Shell, Ubuntu Dock / Dash to Dock, Tiling Shell

---

## License

Released under the [GNU General Public License v3.0](LICENSE). See [CHANGELOG.md](CHANGELOG.md) for release history.
