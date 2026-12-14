# Floating App Grid

A lightweight GNOME Shell extension (GNOME 48–51) that transforms the native GNOME App Grid into a compact, customizable floating overlay box—opening right on your desktop without triggering Workspace Overview, and inside Overview without closing it.

## Highlights

- **100% Native GNOME Widgets & Sync:** Embeds GNOME Shell's real `AppDisplay`, `AppIcon`, `FolderIcon`, and `AppFolderDialog`—full 2-way sync with GNOME's `app-picker-layout` and app folders, drag-and-drop reordering, and native folder renaming.
- **Native Theme & Blur my Shell Integration:** Inherits your active GNOME Shell theme (Light & Dark modes, with or without Blur my Shell) via `popup-menu-content` and `bms-popup-blur-target`, including live customizable **Corner Radius** synced to Blur my Shell's blur mask.
- **Optional Virtual “Pinned” Folder:** Group dock-pinned apps into a native-styled **Pinned** folder at the start of the floating grid—updates live when pinning/unpinning without modifying GNOME's native folders or layout.
- **Integrated Instant Search & Filter Bar:**
  - Centered search box with instant in-memory filtering, full arrow-key navigation (in both search and the main grid), type-to-search without clicking, and Enter to launch.
  - Optional **Filter Bar** (`All Apps`, `A–Z`, `Most Recent`, `Frequent`, `Pinned`) with optional session tab memory and a smooth cubic GLSL scroll fade shader.
  - **Persistent Usage Tracking:** Tracks real app launches, focus switches, and active time in `~/.local/state/floating-app-grid/app-usage.json` with 14-day half-life frecency and automatic uninstalled-app pruning.
- **Flexible Triggers:**
  - Dock **Show Apps** button (toggleable)
  - System **Show all apps** keyboard shortcut (tracks GNOME Settings automatically)
  - **Three-finger swipe up** in Workspace Overview (with three-finger swipe down to close when opened by swipe)
  - **Super Key** customization: **Regular** (1 tap Overview, 2 taps App Grid) or **Reverse** (1 tap App Grid, without affecting Hot Corner / Activities), plus configurable behavior while open (**Do Nothing**, **Close**, or **Open Overview**).
- **Performance Optimized:** Zero-churn open path, key-routed frame-coalesced settings updates, auto-disabled GPU fade shader when not scrolling, non-blocking async state saves, and automatic 60-second idle RAM cache reclamation.

## Compatibility

- GNOME Shell **48**, **49**, **50**, **51** (Wayland & X11)
- Works seamlessly with **Blur my Shell** and **Ubuntu Dock / Dash to Dock**

## Installation

### From Source (Recommended)

```bash
git clone https://github.com/shakerbr/floating-app-grid.git
cd floating-app-grid
make install
```

Then:
1. **Wayland:** Log out and log back in.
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

## License

Licensed under the [GNU General Public License v3.0](LICENSE).
