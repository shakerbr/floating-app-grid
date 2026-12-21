# Changelog

All notable changes to **Floating App Grid** will be documented in this file.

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
