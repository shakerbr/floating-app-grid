# Changelog

All notable changes to **Floating App Grid** will be documented in this file.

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
