# Changelog

All notable changes to **Floating App Grid** will be documented in this file.

## [1.2.0] - 2026-12-27

### Added
- **Long-Press Super Key:** Optional Super hold action (**Floating App Grid**, **Native App Grid**, or **Overview**) with configurable hold duration (`250–1000 ms`) and **While Holding** vs **On Release** trigger modes, working reliably across Wayland/X11 windows, desktop, Overview, and open menus without misfiring on `Super+<key>` shortcuts.
- **Full GNOME Search Mode:** Switch between **Apps Only** and **GNOME Search** (Files, Settings, Calculator, Characters, and all system search providers) inside the same unified scroll container, smooth-fade shader, `FlatAppGridLayout`, and theme rules.
- **Customizable Home Tab:** Renameable unified vertical view combining configurable rows of `Pinned`, `Most Recent`, `Frequent`, and `All Apps` (Native folders or A–Z, with optional in-menu toggle), drag-to-reorder sections, independent sizing/spacing overrides, and smart visible-app deduplication (`Apply To` + `Keep First In` priority).
- **Per-Tab Enable/Disable:** Show or hide individual Filter Bar tabs from the Filter Bar manager dialog.

### Changed
- **Redesigned Libadwaita Preferences UI:** Clean 3-page layout (`540×620`) with Cairo-drawn visual monitor position presets, editable numeric slider rows, stock `.linked` segmented controls, nested Filter Bar / Home Tab dialogs, and zero custom GTK CSS.
- **Unified Styling & Scroll Architecture:** Consolidated all scrollable views (Filter Tabs, Home, Apps Only, GNOME Search) onto a single `St.ScrollView` + `SmoothScrollFadeEffect` shader and shared CSS rule blocks across Dark+BMS, Dark+No-BMS, Light+BMS, and Light+No-BMS.
- **Performance & Memory Polish:** Lightweight `NativeFolderProxyIcon` (extending `AppDisplay.AppViewItem`) reusing real native `FolderView` + `AppFolderDialog`, lazy GNOME Search instantiation with 60s idle display reclamation, memoized container styles to avoid per-keystroke CSS re-parses, clean `focus_manager` group teardown, and 75 ms long-press modifier polling.

## [1.1.0] - 2026-12-21

### Added
- **Customizable Filter Bar Tabs:** Reorder tabs via drag-and-drop and choose any tab as the default on open from Preferences (gear button beside **Show Filter Bar**) or by right-clicking any tab directly inside the floating box.
- **Keyboard Tab Switching:** Press `Tab` / `Shift+Tab` to cycle forward/backward through your Filter Bar tabs whether the search bar is focused or not.
- **Drag-to-Dock Pinning:** Drag any app directly from **All Apps**, **A–Z**, **Most Recent**, **Frequent**, or **Search** onto Ubuntu Dock / Dash to Dock to pin it.

### Fixed
- **Unified Grid Styling Across All Tabs:** Synced live allocated icon size, tile size, column/row spacing, and top alignment from GNOME's native `All Apps` grid so every filter tab and Search matches `All Apps` pixel-for-pixel.
- **Instant Window Focus on `Enter`:** Captured the real Wayland/Mutter input event timestamp synchronously on `Enter` so activating an already-open app immediately switches workspaces and raises its window instead of showing an "App is ready" notification.
- **Aligned Preferences Switches:** Placed the Filter Bar gear button to the left of its switch so all switches stay right-aligned.

## [1.0.0] - 2026-12-14

### Added
- Native GNOME Shell `AppDisplay`, `AppIcon`, `FolderIcon`, and `AppFolderDialog` floating overlay with full 2-way sync to GNOME's `app-picker-layout` and app folders.
- Automatic Light/Dark theme adaptation and native **Blur my Shell** (`bms-popup-blur-target`) integration with live **Corner Radius** (`0–48px`) synced to BMS's blur mask.
- Non-destructive virtual **Pinned** dock folder built on real `AppDisplay.FolderView` and `AppDisplay.AppFolderDialog`.
- Integrated instant search box with full 4-way arrow navigation, type-to-search, and Enter-to-launch.
- Optional **Filter Bar** (`All Apps`, `A–Z`, `Most Recent`, `Frequent`, `Pinned`) with session tab memory and custom cubic GLSL smoothstep scroll-fade shader.
- Persistent usage tracker (`~/.local/state/floating-app-grid/app-usage.json`) with 14-day half-life frecency, async disk writes, and automatic uninstalled-app pruning.
- Independent trigger controls: Dock “Show Apps” button, System *Show all apps* shortcut, 3-finger Overview swipe (with 3-finger swipe down to close when opened by swipe), and **Super Key** Regular/Reverse mode + while-open actions.
- Libadwaita Preferences UI with dynamic max columns, per-slider undo, per-section reset, and Reset All Settings.
- Performance optimizations: zero-churn open path, key-routed frame-coalesced settings, auto-disabled GPU fade shader when not scrolling, and 60-second idle RAM cache reclamation.
