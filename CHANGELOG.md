# Changelog

All notable changes to **Floating App Grid** will be documented in this file.

## [1.3.0] - 2026-12-31

### Added
- **Custom Tabs (Horizontal & Vertical):** Create, rename, reorder, customize, and delete custom tabs (with confirmation prompt; **Home** stays undeleteable). Supports horizontal paged mode (real `AppDisplay` subclass with native ordering, folders, dots, and arrows matching `All Apps` pixel-for-pixel) or vertical scrollable mode with optional sections (`Apps`, `Pinned`, `Most Recent`, `Frequent`, `All Apps`), per-tab style overrides, and smart duplicate avoidance.
- **Interactive 1:1 Tab Slide Carousel & Gesture Control:** Unified GNOME `SwipeTracker` drives **2-finger**, **3-finger**, and **mouse wheel** horizontal scrolling (multi-select in the new **Tabs** Preferences page), plus **Loop Tabs** and **Slide / Fade / None** switch animations. Outgoing and incoming tabs slide side-by-side at full opacity separated by a `180 px` gap with a centered pill showing both leaving and coming tabs (`Leaving  ›  Coming`), fully reversible halfway and catchable mid-settle.
- **2-Step Multi-Page Edge Hint:** On multi-page tabs (`All Apps` or horizontal custom tabs), swiping or scrolling past the first/last page shows a subtle rubber-band nudge and a `14 px`-inset edge pill for `3 s`; a second swipe/scroll in the same direction within `3 s` slides smoothly to the neighboring tab.
- **Dedicated Tabs Preferences Page:** Promoted tab management, horizontal scroll inputs, looping, and switch animation into a dedicated **Tabs** page (`Layout` · `Tabs` · `Search` · `Behavior`).

### Changed
- **Major Architecture Unification:** Introduced shared `tabStore.js`, unified `Home` into `user-custom-tabs` (removing 24 obsolete schema keys), unified `VirtualPinnedFolder*` / `VirtualUserTabFolder*` into one `VirtualFolderView` + `VirtualFolderIcon` (fixing folder-drag crashes), unified vertical views into a single renderer (`_renderSectionsInto`), replaced fake horizontal custom tabs with `UserTabAppDisplay extends AppDisplay.AppDisplay`, and collapsed `stylesheet.css` to 241 lines via `.fag-tile`.
- **Event-Driven Performance & Caching:** Lazy overlay and `AppDisplay` construction (`0 MB` boot UI RAM), event-driven Super long-press via `Clutter.Keymap::state-changed` (**0 idle wakeups/s** when idle), dynamic `Clutter.event_add_filter` installed only while Super is held, cached `_cfg` hot settings + memoized box/grid metrics, in-place label/dot appearance updates, single-pass `FlatAppGridLayout.vfunc_allocate`, pooled `_previewTileCache` for hitch-free vertical tab swipes, and O(1) valid-app lookup in `usageTracker.js`.

### Fixed
- **Fixed `AppDisplay` Lock/Unlock Memory Leak & `nPages` Crash:** Captured and disconnected anonymous `AppSystem` signals, disconnected `Main.overview`'s `'hidden'` callback (`_overviewHiddenId`), and disposed private `_folderSettings` on teardown (and disabled it on `UserTabAppDisplay`), eliminating `TypeError: can't access property "nPages", this.layout_manager is null` after lock/unlock cycles.
- **Fixed Search, A–Z, Recent, and Frequent Blank Views:** Corrected `Shell.AppSystem.get_installed()` handling (`Gio.DesktopAppInfo` vs `Shell.App`) and reparent guards across all tile/preview insertions.
- **Fixed Wayland Gesture & Preview Issues:** Blocked synthesized discrete touchpad `LEFT`/`RIGHT` events from hijacking smooth 2-finger `ScrollGesture`, bound `St.Adjustment` to `_container` for native release/cancel easing, aligned edge/gap pills inside `Clutter.BinLayout`, matched `_previewScrollView` wrapper padding to `_sharedScrollView`, and kept `All Apps` / horizontal tab bottom padding and page indicators aligned during slides.
- **Fixed Folder-Drag Segfault & Reverse Hot Corner:** Implemented `getDragActor()`/`getDragActorSource()` on `VirtualFolderIcon` and restored reliable `Main.overview.toggle` caller checks so Hot Corner and Activities open native Overview in Reverse Super mode.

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
