import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as AppDisplay from 'resource:///org/gnome/shell/ui/appDisplay.js';
import * as AppFavorites from 'resource:///org/gnome/shell/ui/appFavorites.js';
import * as IconGrid from 'resource:///org/gnome/shell/ui/iconGrid.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { AppUsageTracker } from './usageTracker.js';

const FOLDER_DIALOG_ANIMATION_TIME = 200;

const DEFAULT_FILTER_ORDER = ['all', 'az', 'recent', 'frequent', 'pinned'];
const FILTER_LABELS = {
    all: 'All Apps',
    az: 'A–Z',
    recent: 'Most Recent',
    frequent: 'Frequent',
    pinned: 'Pinned',
};

function createVirtualPinnedFolderShim() {
    return {
        get_string(key) {
            return key === 'name' ? 'Pinned' : '';
        },
        get_boolean(_key) {
            return false;
        },
        get_strv(_key) {
            return [];
        },
        set_string() {},
        set_boolean() {},
        set_strv() {},
        connect() {
            return 0;
        },
        disconnect() {},
        connectObject() {},
        disconnectObject() {},
    };
}

const VirtualPinnedFolderView = GObject.registerClass(
class VirtualPinnedFolderView extends AppDisplay.FolderView {
    _init(folderShim, parentView) {
        this._appFavorites = AppFavorites.getAppFavorites();
        super._init(folderShim, '__fag_pinned_folder__', parentView);
    }

    _loadApps() {
        this._apps = this._appFavorites.getFavorites().filter(app => app);
        const items = [];
        for (const app of this._apps) {
            const id = app.get_id();
            let icon = this._items.get(id);
            if (!icon) {
                icon = new AppDisplay.AppIcon(app, {
                    isDraggable: false,
                    expandTitleOnHover: true,
                });
            }
            items.push(icon);
        }
        return items;
    }

    acceptDrop() {
        return false;
    }
});

const VirtualPinnedFolderIcon = GObject.registerClass(
class VirtualPinnedFolderIcon extends AppDisplay.AppViewItem {
    _init(parentView) {
        super._init({
            style_class: 'overview-tile app-folder fag-pinned-folder-tile',
            button_mask: St.ButtonMask.PRIMARY,
            can_focus: true,
        }, false);

        this.add_accessible_state(Atk.StateType.EXPANDABLE);

        this._id = '__fag_pinned_folder__';
        this._name = 'Pinned';
        this._parentView = parentView;
        this._folder = createVirtualPinnedFolderShim();
        this._dialog = null;

        this.icon = new IconGrid.BaseIcon('Pinned', {
            createIcon: iconSize => this.view.createFolderIcon(iconSize),
            setSizeManually: true,
        });
        this.set_child(this.icon);
        this.label_actor = this.icon.label;

        this.view = new VirtualPinnedFolderView(this._folder, parentView);
        this._sync();
    }

    get id() {
        return this._id;
    }

    get name() {
        return this._name;
    }

    _onDestroy() {
        super._onDestroy();
        if (this._dialog) {
            this._dialog.destroy();
            this._dialog = null;
        } else if (this.view) {
            this.view.destroy();
        }
    }

    vfunc_clicked() {
        this.open();
    }

    vfunc_unmap() {
        if (this._dialog)
            this._dialog.popdown();
        super.vfunc_unmap();
    }

    open() {
        this._ensureFolderDialog();
        if (this.view?._scrollView?.vadjustment)
            this.view._scrollView.vadjustment.value = 0;
        this._dialog.popup();
    }

    _sync() {
        this.view._redisplay();
        this.visible = this.view.getAllItems().length > 0;
        if (this.icon.iconSize > 0)
            this.icon.update();
    }

    _ensureFolderDialog() {
        if (this._dialog)
            return;

        this._dialog = new AppDisplay.AppFolderDialog(this, this._folder, this._parentView);
        // Disable renaming on the virtual Pinned folder while keeping 100% native dialog behavior
        if (this._dialog._editButton) {
            this._dialog._editButton.visible = false;
            this._dialog._editButton.reactive = false;
        }
        this._parentView.addFolderDialog(this._dialog);
        this._dialog.connect('open-state-changed', (_popup, isOpen) => {
            const duration = FOLDER_DIALOG_ANIMATION_TIME / 2;
            const mode = isOpen
                ? Clutter.AnimationMode.EASE_OUT_QUAD
                : Clutter.AnimationMode.EASE_IN_QUAD;

            this.ease({
                opacity: isOpen ? 0 : 255,
                duration,
                mode,
                delay: isOpen ? 0 : FOLDER_DIALOG_ANIMATION_TIME - duration,
            });

            if (isOpen)
                this.add_accessible_state(Atk.StateType.EXPANDED);
            else
                this.remove_accessible_state(Atk.StateType.EXPANDED);
        });
    }
});

const SMOOTH_FADE_DECLS = `
uniform float fade_top;
uniform float fade_bottom;
uniform float fade_height;
uniform float view_height;
`;

const SMOOTH_FADE_POST = `
float y = cogl_tex_coord_in[0].y * view_height;
float alpha = 1.0;
if (fade_top > 0.001) {
    float t = clamp((y - 6.0) / max(1.0, fade_height - 6.0), 0.0, 1.0);
    float smooth_t = t * t * (3.0 - 2.0 * t);
    alpha *= mix(1.0, smooth_t, fade_top);
}
if (fade_bottom > 0.001) {
    float b = view_height - y;
    float t = clamp((b - 6.0) / max(1.0, fade_height - 6.0), 0.0, 1.0);
    float smooth_t = t * t * (3.0 - 2.0 * t);
    alpha *= mix(1.0, smooth_t, fade_bottom);
}
cogl_color_out *= alpha;
`;

const SmoothScrollFadeEffect = GObject.registerClass(
class SmoothScrollFadeEffect extends Clutter.ShaderEffect {
    _init(fadeHeight = 56.0) {
        super._init();
        this._fadeTop = 0.0;
        this._fadeBottom = 0.0;
        this._fadeHeight = fadeHeight;
        this._viewHeight = 400.0;
        this.enabled = false;
    }

    vfunc_get_static_snippet() {
        return Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, SMOOTH_FADE_DECLS, SMOOTH_FADE_POST);
    }

    update(fadeTop, fadeBottom, viewHeight) {
        const vh = Math.max(1.0, Math.round(viewHeight));
        const shouldEnable = fadeTop > 0.001 || fadeBottom > 0.001;

        if (!shouldEnable) {
            if (this.enabled) {
                this._fadeTop = 0.0;
                this._fadeBottom = 0.0;
                this.enabled = false;
            }
            return;
        }

        if (this.enabled &&
            Math.abs(fadeTop - this._fadeTop) < 0.005 &&
            Math.abs(fadeBottom - this._fadeBottom) < 0.005 &&
            Math.abs(vh - this._viewHeight) < 1.0)
            return;

        this._fadeTop = fadeTop;
        this._fadeBottom = fadeBottom;
        this._viewHeight = vh;
        if (!this.enabled)
            this.enabled = true;
        this.set_uniform_float('fade_top', 1, [this._fadeTop]);
        this.set_uniform_float('fade_bottom', 1, [this._fadeBottom]);
        this.set_uniform_float('fade_height', 1, [this._fadeHeight]);
        this.set_uniform_float('view_height', 1, [this._viewHeight]);
        this.queue_repaint();
    }
});

const FlatAppGridLayout = GObject.registerClass(
class FlatAppGridLayout extends Clutter.LayoutManager {
    _init() {
        super._init();
        this._columns = 6;
        this._cellSize = 122;
        this._colSpacing = 36;
        this._rowSpacing = 36;
        this._topPadding = 14;
        this._bottomPadding = 48;
        this._childBox = new Clutter.ActorBox();
    }

    configure({ columns, cellSize, colSpacing, rowSpacing, topPadding, bottomPadding }) {
        const c = Number.isFinite(columns) ? Math.max(1, Math.round(columns)) : 6;
        const s = Number.isFinite(cellSize) ? Math.max(72, Math.round(cellSize)) : 122;
        const h = Number.isFinite(colSpacing) ? Math.max(0, Math.round(colSpacing)) : 36;
        const v = Number.isFinite(rowSpacing) ? Math.max(0, Math.round(rowSpacing)) : 36;
        const tp = Number.isFinite(topPadding) ? Math.max(0, Math.round(topPadding)) : 14;
        const bp = Number.isFinite(bottomPadding) ? Math.max(0, Math.round(bottomPadding)) : 48;

        if (c === this._columns && s === this._cellSize &&
            h === this._colSpacing && v === this._rowSpacing &&
            tp === this._topPadding && bp === this._bottomPadding)
            return;

        this._columns = c;
        this._cellSize = s;
        this._colSpacing = h;
        this._rowSpacing = v;
        this._topPadding = tp;
        this._bottomPadding = bp;
        this.layout_changed();
    }

    vfunc_get_preferred_width(_container, _forHeight) {
        const totalW = this._columns * this._cellSize + Math.max(0, this._columns - 1) * this._colSpacing;
        return [totalW, totalW];
    }

    vfunc_get_preferred_height(container, _forWidth) {
        let count = 0;
        let firstVisible = null;
        for (let c = container.get_first_child(); c !== null; c = c.get_next_sibling()) {
            if (c.visible) {
                if (count === 0)
                    firstVisible = c;
                count += 1;
            }
        }
        if (count === 0)
            return [0, 0];
        if (count === 1 && firstVisible.has_style_class_name?.('fag-empty-label')) {
            const [minH, natH] = firstVisible.get_preferred_height(-1);
            return [
                minH + this._topPadding + this._bottomPadding,
                natH + this._topPadding + this._bottomPadding,
            ];
        }
        const rows = Math.ceil(count / this._columns);
        const totalH = this._topPadding + this._bottomPadding +
            rows * this._cellSize + Math.max(0, rows - 1) * this._rowSpacing;
        return [totalH, totalH];
    }

    vfunc_allocate(container, box) {
        const availW = box.get_width();
        const childBox = this._childBox;

        let visibleCount = 0;
        let firstVisible = null;
        for (let c = container.get_first_child(); c !== null; c = c.get_next_sibling()) {
            if (c.visible) {
                if (visibleCount === 0)
                    firstVisible = c;
                visibleCount += 1;
            }
        }
        if (visibleCount === 0)
            return;

        if (visibleCount === 1 && firstVisible.has_style_class_name?.('fag-empty-label')) {
            const [, natH] = firstVisible.get_preferred_height(availW);
            childBox.set_origin(0, this._topPadding);
            childBox.set_size(availW, Math.ceil(natH));
            firstVisible.allocate(childBox);
            return;
        }

        const cols = this._columns;
        const cell = this._cellSize;
        const hGap = this._colSpacing;
        const vGap = this._rowSpacing;
        const gridW = cols * cell + Math.max(0, cols - 1) * hGap;
        const leftOffset = Math.max(0, Math.floor((availW - gridW) / 2));

        let i = 0;
        for (let child = container.get_first_child(); child !== null; child = child.get_next_sibling()) {
            if (!child.visible)
                continue;
            const idx = Number.isInteger(child._fagIndex) ? child._fagIndex : i;
            const col = idx % cols;
            const row = Math.floor(idx / cols);
            const [, natH] = child.get_preferred_height(cell);
            const h = Math.max(cell, Math.ceil(natH));

            childBox.set_origin(
                leftOffset + col * (cell + hGap),
                this._topPadding + row * (cell + vGap)
            );
            childBox.set_size(cell, h);
            child.allocate(childBox);
            i += 1;
        }
    }
});

const BMS_OVERVIEW_CLASSES = [
    'overview-components-transparent',
    'overview-components-light',
    'overview-components-dark',
];

const BMS_POPUP_CLASSES = [
    'bms-popup-background-transparent',
    'bms-popup-background-light',
    'bms-popup-background-dark',
    'bms-popup-surface-transparent',
    'bms-popup-surface-light',
    'bms-popup-surface-dark',
];

const MIN_TILE_WIDTH = 132;
const MIN_TILE_HEIGHT = 128;

export class FloatingAppGridOverlay {
    constructor(settings, onVisibilityChanged, onSuperPressed) {
        this._settings = settings;
        this._onVisibilityChanged = onVisibilityChanged;
        this._onSuperPressed = onSuperPressed;
        this._isOpen = false;
        this._grab = null;
        this._openedBySwipe = false;
        this._swipeDx = 0;
        this._swipeDy = 0;
        this._searchQuery = '';
        this._activeFilter = 'all';
        this._currentApps = [];
        this._currentTiles = [];
        this._selectedIndex = -1;
        this._gridSelectedTile = null;
        this._gridSelectedIndex = -1;
        this._effectiveCols = 6;
        this._effectiveRows = 4;
        this._searchCols = 6;
        this._pinnedFolderTile = null;

        this._appSystem = Shell.AppSystem.get_default();
        this._appFavorites = AppFavorites.getAppFavorites();
        this._interfaceSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
        this._usageTracker = new AppUsageTracker();
        this._indexDirty = true;
        this._layoutDirty = true;
        this._hasOpenedOnce = false;
        this._measuredNativeMetrics = null;
        this._tabContextMenu = null;
        this._layoutIdleId = 0;
        this._cacheTrimTimeoutId = 0;
        this._lastContainerStyle = '';
        this._lastGridStyle = '';
        this._lastChildOrderKey = '';
        this._appEntries = [];
        this._appEntriesAZ = [];
        this._appEntryById = new Map();
        this._searchTileCache = new Map(); // appId -> AppDisplay.AppIcon

        this._buildUI();

        this._installedChangedId = this._appSystem.connect('installed-changed', () => {
            this._invalidateSearchIndex();
            this._usageTracker.pruneDeletedApps(true);
            if (this._isOpen && (this._searchQuery.length > 0 || this._activeFilter !== 'all'))
                this._renderSearchResults();
        });

        this._favoritesChangedId = this._appFavorites.connect('changed', () => {
            if (this._pinnedFolderTile && this._settings?.get_boolean('group-pinned-in-folder')) {
                this._pinnedFolderTile._sync();
                this._applyTileAppearance(
                    this._pinnedFolderTile,
                    this._settings.get_boolean('show-app-labels'),
                    this._settings.get_boolean('show-running-indicator')
                );
            } else {
                this._syncPinnedFolderTile();
            }
            if (this._isOpen && this._activeFilter === 'pinned' && this._searchQuery.length === 0)
                this._renderSearchResults();
        });

        this._interfaceChangedId = this._interfaceSettings.connect('changed', () => {
            this._syncOverviewThemeClasses();
        });

        this._settingsChangedId = this._settings.connect('changed', (_s, key) => {
            this._onSettingChanged(key);
        });

        // Clip _backdrop to _container during item drags so DND.get_actor_at_pos(ALL)
        // passes straight through outside the box to Ubuntu Dock / Dash to Dock!
        this._dragBeginId = Main.overview.connect('item-drag-begin', () => {
            if (!this._isOpen || !this._backdrop || !this._container)
                return;
            this._backdrop.set_clip(
                this._container.x,
                this._container.y,
                this._container.width,
                this._container.height
            );
        });
        const restoreBackdropClip = () => {
            if (this._backdrop)
                this._backdrop.remove_clip();
        };
        this._dragEndId = Main.overview.connect('item-drag-end', restoreBackdropClip);
        this._dragCancelId = Main.overview.connect('item-drag-cancelled', restoreBackdropClip);

        this._applyLayout();
    }

    _onSettingChanged(key) {
        if (!this._settings || !this._container)
            return;

        // Fast-path keys that need zero grid relayout
        if (key === 'corner-radius') {
            this._syncContainerPadding();
            return;
        }
        if (key === 'search-placeholder') {
            this._searchEntry.hint_text = this._settings.get_string('search-placeholder') || 'Search apps…';
            return;
        }
        if (key === 'offset-x' || key === 'offset-y' ||
            key === 'horizontal-alignment' || key === 'vertical-alignment') {
            if (this._isOpen)
                this._positionOverlay();
            return;
        }
        if (key === 'show-app-labels' || key === 'show-running-indicator') {
            this._applyGridAppearance();
            return;
        }
        if (key === 'group-pinned-in-folder') {
            this._syncPinnedFolderTile();
            return;
        }
        if (key === 'filter-tab-order' || key === 'default-filter-tab') {
            this._rebuildFilterBar();
            return;
        }

        // Layout-affecting keys: coalesce rapid slider drags to 1 frame
        if (key === 'box-width-percent' || key === 'box-height-percent' ||
            key === 'box-padding' || key === 'grid-columns' ||
            key === 'icon-size' || key === 'tile-spacing' ||
            key === 'show-search-bar' || key === 'show-filter-pills' ||
            key === 'search-bar-position') {
            this._measuredNativeMetrics = null;
            this._layoutDirty = true;
            if (!this._layoutIdleId) {
                this._layoutIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    this._layoutIdleId = 0;
                    if (!this._settings || !this._container)
                        return GLib.SOURCE_REMOVE;
                    this._applyLayout();
                    if (this._isOpen && (this._searchQuery.length > 0 || this._activeFilter !== 'all'))
                        this._renderSearchResults();
                    return GLib.SOURCE_REMOVE;
                });
            }
        }
        // All other keys (triggers, super-key, animations, close-on-*, etc.) need zero overlay work
    }

    get isOpen() {
        return this._isOpen;
    }

    get hasOpenFolderDialog() {
        return Boolean(this._nativeAppDisplay?._currentDialog?._isOpen);
    }

    _invalidateSearchIndex() {
        this._indexDirty = true;
        this._appEntries = [];
        this._appEntriesAZ = [];
        this._appEntryById.clear();
        this._searchGridWidget.remove_all_children();
        for (const tile of this._searchTileCache.values())
            tile.destroy();
        this._searchTileCache.clear();
    }

    _trimIdleSearchTileCache() {
        if (this._isOpen || this._searchTileCache.size === 0)
            return;
        this._searchGridWidget.remove_all_children();
        this._currentApps = [];
        this._currentTiles = [];
        this._selectedIndex = -1;
        for (const tile of this._searchTileCache.values())
            tile.destroy();
        this._searchTileCache.clear();
    }

    _ensureSearchIndex() {
        if (!this._indexDirty)
            return;

        this._indexDirty = false;
        this._appEntries = [];
        this._appEntryById.clear();

        for (const appInfo of this._appSystem.get_installed()) {
            let id;
            try {
                id = appInfo.get_id();
            } catch (_e) {
                continue;
            }
            if (!id || !appInfo.should_show())
                continue;

            const app = this._appSystem.lookup_app(id);
            if (!app)
                continue;

            const name = app.get_name() || id;
            const desc = app.get_description() || '';
            let kwLower = '';
            try {
                const kws = appInfo.get_keywords ? appInfo.get_keywords() : null;
                if (kws && kws.length > 0)
                    kwLower = kws.join(' ').toLowerCase();
            } catch (_e) {
                // ignore
            }

            const entry = {
                app,
                id,
                nameLower: name.toLowerCase(),
                descLower: desc.toLowerCase(),
                kwLower,
            };
            this._appEntries.push(entry);
            this._appEntryById.set(id, entry);
        }

        // Pre-sort A-Z once so switching to A-Z tab is O(1) with zero ICU collation per click
        this._appEntriesAZ = [...this._appEntries].sort((a, b) => a.nameLower.localeCompare(b.nameLower));
    }

    _isDarkMode() {
        try {
            const scheme = this._interfaceSettings.get_string('color-scheme');
            if (scheme === 'prefer-dark')
                return true;
            if (scheme === 'prefer-light')
                return false;
            const gtkTheme = this._interfaceSettings.get_string('gtk-theme') || '';
            return gtkTheme.toLowerCase().endsWith('-dark');
        } catch (_e) {
            return true;
        }
    }

    _isBmsActive() {
        const overviewActor = Main.overview?._overview;
        if (overviewActor) {
            for (const cls of BMS_OVERVIEW_CLASSES) {
                if (overviewActor.has_style_class_name(cls))
                    return true;
            }
        }
        if (Main.uiGroup) {
            for (const cls of BMS_POPUP_CLASSES) {
                if (Main.uiGroup.has_style_class_name(cls))
                    return true;
            }
        }
        return false;
    }

    _syncOverviewThemeClasses() {
        if (!this._container)
            return;

        const isDark = this._isDarkMode();
        const isBms = this._isBmsActive();

        this._container.remove_style_class_name('fag-dark');
        this._container.remove_style_class_name('fag-light');
        this._container.remove_style_class_name('fag-bms');
        this._container.remove_style_class_name('fag-no-bms');

        this._container.add_style_class_name(isDark ? 'fag-dark' : 'fag-light');
        this._container.add_style_class_name(isBms ? 'fag-bms' : 'fag-no-bms');

        // Only mirror BMS dark-overview component classes in Dark Mode + BMS ON.
        // In Light Mode, those classes force white text (!important), which clashes
        // with Light Mode's white / light-frosted popup-menu-content surface.
        const overviewActor = Main.overview?._overview;
        for (const cls of BMS_OVERVIEW_CLASSES) {
            if (isDark && isBms && overviewActor?.has_style_class_name(cls))
                this._container.add_style_class_name(cls);
            else
                this._container.remove_style_class_name(cls);
        }

        const dialog = this._nativeAppDisplay?._currentDialog;
        if (dialog) {
            dialog.remove_style_class_name('fag-folder-dialog-light');
            dialog.remove_style_class_name('fag-folder-dialog-no-bms');
            if (!isDark) {
                dialog.add_style_class_name('fag-folder-dialog-light');
                if (!isBms)
                    dialog.add_style_class_name('fag-folder-dialog-no-bms');
            }
        }
    }

    _buildUI() {
        this._backdrop = new St.Widget({
            style_class: 'fag-backdrop',
            reactive: true,
            visible: false,
            layout_manager: new Clutter.FixedLayout(),
        });

        this._backdrop.connect('button-press-event', (_actor, event) => {
            if (this._tabContextMenu) {
                const [mx, my] = event.get_coords();
                const [tx, ty] = this._tabContextMenu.get_transformed_position();
                const [tw, th] = this._tabContextMenu.get_transformed_size();
                const insideMenu = mx >= tx && mx <= tx + tw && my >= ty && my <= ty + th;
                if (!insideMenu) {
                    this._closeTabContextMenu();
                    return Clutter.EVENT_STOP;
                }
                return Clutter.EVENT_PROPAGATE;
            }

            if (this.hasOpenFolderDialog)
                return Clutter.EVENT_PROPAGATE;

            const [x, y] = event.get_coords();
            const [cx, cy] = this._container.get_transformed_position();
            const [cw, ch] = this._container.get_transformed_size();
            const insideBox = x >= cx && x <= cx + cw && y >= cy && y <= cy + ch;

            if (!insideBox) {
                if (this._settings.get_boolean('close-on-click-outside')) {
                    this.close(false);
                    return Clutter.EVENT_STOP;
                }
                return Clutter.EVENT_PROPAGATE;
            }

            // Clicking inside the box clears keyboard grid highlight and unfocuses search if outside it
            this._clearGridSelection();
            if (this._searchEntry.visible) {
                const [sx, sy] = this._searchEntry.get_transformed_position();
                const [sw, sh] = this._searchEntry.get_transformed_size();
                const insideSearch = x >= sx && x <= sx + sw && y >= sy && y <= sy + sh;
                if (!insideSearch && global.stage.get_key_focus() === this._searchEntry.clutter_text)
                    this._container.grab_key_focus();
            }

            return Clutter.EVENT_PROPAGATE;
        });

        this._backdrop.connect('key-press-event', (_actor, event) => {
            return this._onKeyPress(event);
        });

        // 3-finger swipe down closes the box IF AND ONLY IF it was opened by 3-finger swipe on Overview
        this._backdrop.connect('event::touchpad', (_actor, event) => {
            if (!this._isOpen || !this._openedBySwipe || this.hasOpenFolderDialog)
                return Clutter.EVENT_PROPAGATE;

            if (event.type() !== Clutter.EventType.TOUCHPAD_SWIPE)
                return Clutter.EVENT_PROPAGATE;

            const phase = event.get_gesture_phase();
            if (phase === Clutter.TouchpadGesturePhase.BEGIN) {
                this._swipeDx = 0;
                this._swipeDy = 0;
                return Clutter.EVENT_PROPAGATE;
            }

            if (phase === Clutter.TouchpadGesturePhase.END ||
                phase === Clutter.TouchpadGesturePhase.CANCEL) {
                this._swipeDx = 0;
                this._swipeDy = 0;
                return Clutter.EVENT_PROPAGATE;
            }

            if (phase === Clutter.TouchpadGesturePhase.UPDATE &&
                event.get_touchpad_gesture_finger_count() === 3) {
                const [dx, dy] = event.get_gesture_motion_delta_unaccelerated();
                this._swipeDx += dx;
                this._swipeDy += dy;

                if (this._swipeDy > 42 && Math.abs(this._swipeDy) > Math.abs(this._swipeDx) * 1.2) {
                    this._swipeDx = 0;
                    this._swipeDy = 0;
                    this.close(false);
                    return Clutter.EVENT_STOP;
                }
            }

            return Clutter.EVENT_PROPAGATE;
        });

        this._container = new St.BoxLayout({
            style_class: 'popup-menu-content bms-popup-blur-target fag-container',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
            can_focus: true,
        });
        this._container.set_pivot_point(0.5, 0.5);
        this._backdrop.add_child(this._container);

        // Compact, centered native search-entry
        this._searchIcon = new St.Icon({
            icon_name: 'edit-find-symbolic',
            style_class: 'fag-search-icon',
        });

        this._clearBtn = new St.Button({
            style_class: 'fag-clear-btn',
            visible: false,
            child: new St.Icon({
                icon_name: 'edit-clear-symbolic',
                icon_size: 14,
            }),
        });
        this._clearBtn.connect('clicked', () => {
            this._searchEntry.set_text('');
            this._container.grab_key_focus();
        });

        this._searchEntry = new St.Entry({
            style_class: 'search-entry fag-search-entry',
            can_focus: true,
            x_expand: false,
            x_align: Clutter.ActorAlign.CENTER,
            primary_icon: this._searchIcon,
            secondary_icon: this._clearBtn,
        });

        // Intercept ALL 4 arrow keys, Enter, and Tab/Shift+Tab in CAPTURE phase
        // BEFORE Clutter.Text can move its text cursor or focus!
        this._searchEntry.clutter_text.connect('captured-event', (_actor, event) => {
            if (event.type() !== Clutter.EventType.KEY_PRESS)
                return Clutter.EVENT_PROPAGATE;
            const sym = event.get_key_symbol();
            if (this._handleTabSwitchKey(sym, event.get_state()))
                return Clutter.EVENT_STOP;
            const usingListGrid = this._searchQuery.length > 0 || this._activeFilter !== 'all';
            if (usingListGrid && this._currentApps.length > 0) {
                if (this._handleSearchNavigationKey(sym))
                    return Clutter.EVENT_STOP;
            } else if (!usingListGrid) {
                if (this._handleGridNavigationKey(sym)) {
                    this._container.grab_key_focus();
                    return Clutter.EVENT_STOP;
                }
            }
            return Clutter.EVENT_PROPAGATE;
        });

        this._searchEntry.clutter_text.connect('text-changed', () => {
            const text = this._searchEntry.get_text() || '';
            this._searchQuery = text.trim().toLowerCase();
            this._clearBtn.visible = text.length > 0;
            this._syncActiveView();
        });

        this._searchEntry.clutter_text.connect('activate', () => {
            if (this._settings.get_boolean('launch-first-on-enter') && this._currentApps.length > 0) {
                const idx = this._selectedIndex >= 0 && this._selectedIndex < this._currentApps.length
                    ? this._selectedIndex
                    : 0;
                this._launchApp(this._currentApps[idx], false);
            }
        });

        // Filter Bar (order & default configurable via GSettings or right-click)
        this._filterBar = new St.BoxLayout({
            style_class: 'fag-filter-bar',
            x_align: Clutter.ActorAlign.CENTER,
            x_expand: false,
            visible: false,
        });
        this._filterButtons = new Map();
        this._rebuildFilterBar();

        this._contentBin = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            y_expand: true,
        });

        // 1. REAL native GNOME Shell AppDisplay
        this._nativeAppDisplay = new AppDisplay.AppDisplay();
        this._nativeAppDisplay.name = 'appDisplay';
        this._nativeAppDisplay.x_expand = true;
        this._nativeAppDisplay.y_expand = true;

        const nativeAppDisplay = this._nativeAppDisplay;
        const overlay = this;
        nativeAppDisplay.addFolderDialog = function (dialog) {
            if (dialog._viewBox)
                dialog._viewBox.add_style_class_name('bms-popup-blur-target');
            if (!overlay._isDarkMode()) {
                dialog.add_style_class_name('fag-folder-dialog-light');
                if (!overlay._isBmsActive())
                    dialog.add_style_class_name('fag-folder-dialog-no-bms');
            }
            Main.uiGroup.add_child(dialog);
            dialog.connect('open-state-changed', (_o, isOpen) => {
                this._currentDialog?.disconnectObject(this);
                this._currentDialog = null;
                if (isOpen) {
                    this._currentDialog = dialog;
                    Main.uiGroup.set_child_above_sibling(dialog, overlay._backdrop);
                    this._currentDialog.connectObject('destroy', () => {
                        this._currentDialog = null;
                    }, this);
                }
                this._displayingDialog = isOpen;
            });
        };

        this._contentBin.add_child(this._nativeAppDisplay);

        // Keep label & running-dot visibility synced whenever GNOME adds/reloads grid items
        if (this._nativeAppDisplay?._grid) {
            this._nativeAppDisplay._grid.connect('child-added', (_grid, child) => {
                this._applyTileAppearance(
                    child,
                    this._settings.get_boolean('show-app-labels'),
                    this._settings.get_boolean('show-running-indicator')
                );
            });
        }

        // Safely inject/detach virtual "Pinned" folder without ever leaking into native GNOME app-picker-layout
        if (typeof nativeAppDisplay._redisplay === 'function') {
            const origRedisplay = nativeAppDisplay._redisplay.bind(nativeAppDisplay);
            nativeAppDisplay._redisplay = () => {
                this._detachPinnedFolderTile();
                origRedisplay();
                this._syncPinnedFolderTile();
            };
        }
        if (typeof nativeAppDisplay._savePages === 'function') {
            const origSavePages = nativeAppDisplay._savePages.bind(nativeAppDisplay);
            nativeAppDisplay._savePages = () => {
                const hadPinned = Boolean(this._pinnedFolderTile && this._pinnedFolderTile.get_parent());
                if (hadPinned)
                    this._detachPinnedFolderTile();
                try {
                    origSavePages();
                } finally {
                    if (hadPinned)
                        this._syncPinnedFolderTile();
                }
            };
        }

        // 2. Instant Search & Filter views using REAL AppDisplay.AppIcon tiles in an IconGrid-style layout
        this._searchGridLayout = new FlatAppGridLayout();
        this._searchGridWidget = new St.Widget({
            layout_manager: this._searchGridLayout,
            x_expand: true,
            y_expand: false,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.START,
        });
        this._searchGridWrapper = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: false,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.START,
        });
        this._searchGridWrapper.add_child(this._searchGridWidget);

        this._searchScrollView = new St.ScrollView({
            name: 'appDisplay',
            style_class: 'fag-search-scroll',
            visible: false,
            x_expand: true,
            y_expand: true,
            overlay_scrollbars: true,
            enable_mouse_scrolling: true,
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.EXTERNAL,
            child: this._searchGridWrapper,
        });

        // Silky cubic smoothstep fade shader with 6px dead-zero edge buffer (zero sharp clip!)
        this._searchFadeEffect = new SmoothScrollFadeEffect(56.0);
        this._searchScrollView.add_effect_with_name('fag-smooth-fade', this._searchFadeEffect);
        const updateSearchFade = () => this._updateSearchFade();
        this._searchScrollView.connect('notify::allocation', updateSearchFade);
        const vAdj = this._searchScrollView.vadjustment;
        if (vAdj) {
            vAdj.connect('notify::value', updateSearchFade);
            vAdj.connect('notify::upper', updateSearchFade);
            vAdj.connect('notify::page-size', updateSearchFade);
        }

        this._emptyLabel = new St.Label({
            style_class: 'fag-empty-label',
            x_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
        });

        this._contentBin.add_child(this._searchScrollView);

        this._container.add_child(this._searchEntry);
        this._container.add_child(this._contentBin);

        Main.uiGroup.add_child(this._backdrop);
    }

    _computeBoxMetrics() {
        const monitor = Main.layoutManager.currentMonitor || Main.layoutManager.primaryMonitor;
        if (!monitor)
            return null;

        const widthPct = this._settings.get_int('box-width-percent');
        const heightPct = this._settings.get_int('box-height-percent');
        const padding = this._settings.get_int('box-padding');
        const requestedCols = this._settings.get_int('grid-columns');
        const iconSize = this._settings.get_int('icon-size');
        const spacing = this._settings.get_int('tile-spacing');
        const showSearch = this._settings.get_boolean('show-search-bar');
        const showFilterBar = this._settings.get_boolean('show-filter-pills');

        const margin = 28;
        const maxW = Math.max(420, monitor.width - margin * 2);
        const maxH = Math.max(320, monitor.height - margin * 2);

        const boxW = Math.min(maxW, Math.max(420, Math.round(monitor.width * (widthPct / 100))));
        const boxH = Math.min(maxH, Math.max(320, Math.round(monitor.height * (heightPct / 100))));

        // Dynamically cap columns based on box width, icon size, and tile spacing
        const usableW = Math.max(240, boxW - padding * 2 - 72);
        const minTileW = Math.max(88, iconSize + 36);
        const maxSafeCols = Math.max(2, Math.min(10, Math.floor((usableW + spacing) / (minTileW + spacing))));
        const effectiveCols = Math.min(requestedCols, maxSafeCols);

        // Compute rows that cleanly fit box height (4 rows at default 68% even with Filter Bar enabled)
        const searchReserve = (showSearch ? 46 : 0) + (showFilterBar ? 34 : 0);
        const minTileH = Math.max(92, iconSize + 44);
        const usableH = Math.max(180, boxH - padding * 2 - searchReserve - 24);
        const effectiveRows = Math.max(2, Math.min(6, Math.floor((usableH + spacing) / (minTileH + spacing))));

        return { monitor, boxW, boxH, padding, effectiveCols, effectiveRows };
    }

    _applyGridDimensions(effectiveCols, effectiveRows) {
        this._effectiveCols = effectiveCols;
        this._effectiveRows = effectiveRows;

        const gridLayout = this._nativeAppDisplay?._grid?.layoutManager;
        if (!gridLayout)
            return;

        // Lock _fixedCols and _fixedRows so IconGridLayout.adaptToSize() NEVER
        // randomly resets columns back to 5 AND scales icons cleanly to fit without overlap!
        const changed =
            gridLayout._fixedCols !== effectiveCols ||
            gridLayout._fixedRows !== effectiveRows;

        gridLayout._fixedCols = effectiveCols;
        gridLayout._fixedRows = effectiveRows;
        gridLayout.columns_per_page = effectiveCols;
        gridLayout.rows_per_page = effectiveRows;

        if (changed) {
            gridLayout._pageWidth = 0;
            gridLayout._pageHeight = 0;
            // Re-distribute apps across pages so page 2 and navigation arrows appear properly!
            if (typeof this._nativeAppDisplay._redisplay === 'function')
                this._nativeAppDisplay._redisplay();
            this._nativeAppDisplay._grid.queue_relayout();
        }
    }

    _applyTileAppearance(tile, showLabels, showRunningDot) {
        if (!tile)
            return;
        if (tile.icon && tile.icon.label)
            tile.icon.label.visible = showLabels;
        if (tile._dot)
            tile._dot.opacity = showRunningDot ? 255 : 0;
        // Also propagate into open/cached folder child items
        if (tile.view?._grid) {
            for (const sub of tile.view._grid.get_children()) {
                if (sub.icon && sub.icon.label)
                    sub.icon.label.visible = showLabels;
                if (sub._dot)
                    sub._dot.opacity = showRunningDot ? 255 : 0;
            }
        }
    }

    _applyGridAppearance() {
        const iconSize = this._settings.get_int('icon-size');
        const spacing = this._settings.get_int('tile-spacing');
        const showLabels = this._settings.get_boolean('show-app-labels');
        const showRunningDot = this._settings.get_boolean('show-running-indicator');

        // Running dot & label CSS hooks
        if (showLabels)
            this._container.remove_style_class_name('fag-hide-labels');
        else
            this._container.add_style_class_name('fag-hide-labels');

        if (showRunningDot)
            this._container.remove_style_class_name('fag-hide-running-dot');
        else
            this._container.add_style_class_name('fag-hide-running-dot');

        const grid = this._nativeAppDisplay?._grid;
        const gridLayout = grid?.layoutManager;
        if (grid && gridLayout) {
            // Keep tile spacing constant when box width changes (only column count adapts)
            gridLayout.pageHalign = Clutter.ActorAlign.CENTER;
            const gridStyle =
                `row-spacing: ${spacing}px; column-spacing: ${spacing}px; ` +
                `max-row-spacing: ${spacing}px; max-column-spacing: ${spacing}px;`;
            if (gridStyle !== this._lastGridStyle) {
                this._lastGridStyle = gridStyle;
                grid.set_style(gridStyle);
            }

            // Apply live icon size to native IconGridLayout
            const sizeChanged = gridLayout.fixedIconSize !== iconSize;
            gridLayout.fixedIconSize = iconSize;

            // Update label & running-dot visibility on all existing native tiles & folders
            for (let child = grid.get_first_child(); child !== null; child = child.get_next_sibling())
                this._applyTileAppearance(child, showLabels, showRunningDot);

            if (sizeChanged) {
                gridLayout._pageWidth = 0;
                gridLayout._pageHeight = 0;
                grid.queue_relayout();
            }
        }

        // Sync cached search tiles as well (only resize tiles currently on stage to avoid theme_node warnings)
        for (const tile of this._searchTileCache.values()) {
            if (tile.get_parent() && tile.icon && tile.icon.iconSize !== iconSize &&
                typeof tile.icon.setIconSize === 'function')
                tile.icon.setIconSize(iconSize);
            this._applyTileAppearance(tile, showLabels, showRunningDot);
        }

        if (this._pinnedFolderTile) {
            if (this._pinnedFolderTile.icon && this._pinnedFolderTile.icon.iconSize !== iconSize &&
                typeof this._pinnedFolderTile.icon.setIconSize === 'function')
                this._pinnedFolderTile.icon.setIconSize(iconSize);
            this._applyTileAppearance(this._pinnedFolderTile, showLabels, showRunningDot);
        }

        this._syncSearchGridStyle();
    }

    _applyLayout() {
        if (!this._settings || !this._container)
            return;

        this._layoutDirty = false;
        this._syncOverviewThemeClasses();

        const showSearch = this._settings.get_boolean('show-search-bar');
        const showFilterBar = this._settings.get_boolean('show-filter-pills');
        const searchPos = this._settings.get_string('search-bar-position');
        const placeholder = this._settings.get_string('search-placeholder') || 'Search apps…';

        this._searchEntry.visible = showSearch;
        this._searchEntry.hint_text = placeholder;
        this._filterBar.visible = showFilterBar;
        if (!showFilterBar && this._activeFilter !== 'all') {
            this._activeFilter = 'all';
            this._updateFilterButtonStyles();
        }

        // Only re-parent container children when visibility or search-bar position actually changed
        const childOrderKey = `${searchPos}:${showSearch}:${showFilterBar}`;
        if (childOrderKey !== this._lastChildOrderKey) {
            this._lastChildOrderKey = childOrderKey;
            this._container.remove_all_children();
            if (searchPos === 'bottom') {
                if (showFilterBar)
                    this._container.add_child(this._filterBar);
                this._container.add_child(this._contentBin);
                if (showSearch)
                    this._container.add_child(this._searchEntry);
            } else {
                if (showSearch)
                    this._container.add_child(this._searchEntry);
                if (showFilterBar)
                    this._container.add_child(this._filterBar);
                this._container.add_child(this._contentBin);
            }
        }

        this._syncContainerPadding();
        this._applyGridAppearance();

        // Only create/destroy the virtual Pinned folder when its toggle state doesn't match
        const wantPinned = this._settings.get_boolean('group-pinned-in-folder');
        if (wantPinned !== Boolean(this._pinnedFolderTile))
            this._syncPinnedFolderTile();

        const metrics = this._computeBoxMetrics();
        if (metrics) {
            this._applyGridDimensions(metrics.effectiveCols, metrics.effectiveRows);
            if (this._isOpen) {
                this._positionOverlay(metrics);
                this._syncActiveView();
            }
        }
    }

    _positionOverlay(metrics = null) {
        const m = metrics || this._computeBoxMetrics();
        if (!m)
            return;

        const { monitor, boxW, boxH, effectiveCols, effectiveRows } = m;
        this._applyGridDimensions(effectiveCols, effectiveRows);

        this._backdrop.set_position(monitor.x, monitor.y);
        this._backdrop.set_size(monitor.width, monitor.height);

        const hAlign = this._settings.get_string('horizontal-alignment');
        const vAlign = this._settings.get_string('vertical-alignment');
        const offsetX = this._settings.get_int('offset-x');
        const offsetY = this._settings.get_int('offset-y');
        const margin = 28;

        let x;
        if (hAlign === 'left')
            x = margin;
        else if (hAlign === 'right')
            x = monitor.width - boxW - margin;
        else
            x = Math.round((monitor.width - boxW) / 2);

        let y;
        if (vAlign === 'top')
            y = margin + 20;
        else if (vAlign === 'bottom')
            y = monitor.height - boxH - margin - 32;
        else
            y = Math.round((monitor.height - boxH) / 2);

        x = Math.max(8, Math.min(monitor.width - boxW - 8, x + offsetX));
        y = Math.max(8, Math.min(monitor.height - boxH - 8, y + offsetY));

        this._container.set_size(boxW, boxH);
        this._container.set_position(x, y);
    }

    open({ openedBySwipe = false } = {}) {
        if (this._isOpen)
            return;

        if (this._cacheTrimTimeoutId) {
            GLib.source_remove(this._cacheTrimTimeoutId);
            this._cacheTrimTimeoutId = 0;
        }

        this._isOpen = true;
        this._openedBySwipe = Boolean(openedBySwipe);
        this._swipeDx = 0;
        this._swipeDy = 0;
        this._closeTabContextMenu();
        this._clearGridSelection();
        this._searchQuery = '';
        if (!this._settings.get_boolean('show-filter-pills')) {
            this._activeFilter = 'all';
        } else if (!this._hasOpenedOnce || !this._settings.get_boolean('remember-last-filter')) {
            this._activeFilter = this._getDefaultFilterTab();
        }
        this._hasOpenedOnce = true;
        this._updateFilterButtonStyles();
        this._searchEntry.set_text('');
        this._clearBtn.visible = false;

        try {
            if (this._layoutDirty)
                this._applyLayout();
            else
                this._syncOverviewThemeClasses();
            this._positionOverlay();
            this._syncActiveView();
            this._nativeAppDisplay.goToPage(0, false);
        } catch (e) {
            this._isOpen = false;
            logError(e, 'FloatingAppGrid: failed to open overlay');
            return;
        }

        this._backdrop.show();
        Main.uiGroup.set_child_above_sibling(this._backdrop, null);

        this._grab = Main.pushModal(this._backdrop, {
            actionMode: Shell.ActionMode.POPUP,
        });

        const animStyle = this._settings.get_string('animation-style');
        const duration = animStyle === 'none' ? 0 : this._settings.get_int('animation-duration');

        this._backdrop.remove_all_transitions();
        this._container.remove_all_transitions();

        if (duration > 0) {
            this._backdrop.opacity = 255;
            if (animStyle === 'scale-fade') {
                this._container.opacity = 0;
                this._container.set_scale(0.94, 0.94);
                this._container.ease({
                    opacity: 255,
                    scale_x: 1.0,
                    scale_y: 1.0,
                    duration,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                });
            } else if (animStyle === 'slide-up') {
                this._container.opacity = 0;
                this._container.set_scale(1.0, 1.0);
                this._container.translation_y = 24;
                this._container.ease({
                    opacity: 255,
                    translation_y: 0,
                    duration,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                });
            } else {
                this._container.opacity = 0;
                this._container.set_scale(1.0, 1.0);
                this._container.ease({
                    opacity: 255,
                    duration,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                });
            }
        } else {
            this._backdrop.opacity = 255;
            this._container.opacity = 255;
            this._container.set_scale(1.0, 1.0);
            this._container.translation_y = 0;
        }

        if (this._settings.get_boolean('show-search-bar') &&
            this._settings.get_boolean('auto-focus-search')) {
            this._searchEntry.clutter_text.grab_key_focus();
        } else {
            this._container.grab_key_focus();
        }

        if (this._onVisibilityChanged)
            this._onVisibilityChanged(true);
    }

    close(instant = false) {
        if (!this._isOpen)
            return;

        this._isOpen = false;
        this._openedBySwipe = false;
        this._swipeDx = 0;
        this._swipeDy = 0;
        this._clearGridSelection();

        this._closeTabContextMenu();
        if (this._backdrop)
            this._backdrop.remove_clip();
        if (this._nativeAppDisplay?._currentDialog)
            this._nativeAppDisplay._currentDialog.popdown();

        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }

        this._backdrop.remove_all_transitions();
        this._container.remove_all_transitions();

        const animStyle = this._settings.get_string('animation-style');
        const duration = (instant || animStyle === 'none')
            ? 0
            : Math.round(this._settings.get_int('animation-duration') * 0.7);

        if (duration > 0) {
            const onDone = () => {
                if (!this._isOpen)
                    this._backdrop.hide();
            };
            if (animStyle === 'scale-fade') {
                this._container.ease({
                    opacity: 0,
                    scale_x: 0.95,
                    scale_y: 0.95,
                    duration,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    onComplete: onDone,
                });
            } else if (animStyle === 'slide-up') {
                this._container.ease({
                    opacity: 0,
                    translation_y: 18,
                    duration,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    onComplete: onDone,
                });
            } else {
                this._container.ease({
                    opacity: 0,
                    duration,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    onComplete: onDone,
                });
            }
        } else {
            this._backdrop.hide();
        }

        if (this._onVisibilityChanged)
            this._onVisibilityChanged(false);

        // Reclaim off-stage cached search/filter AppIcon RAM after 60s idle
        if (this._cacheTrimTimeoutId)
            GLib.source_remove(this._cacheTrimTimeoutId);
        this._cacheTrimTimeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 60, () => {
            this._cacheTrimTimeoutId = 0;
            this._trimIdleSearchTileCache();
            return GLib.SOURCE_REMOVE;
        });
    }

    toggle(opts = {}) {
        if (this._isOpen)
            this.close(false);
        else
            this.open(opts);
    }

    _getOrderedFilterIds() {
        let saved = [];
        try {
            saved = this._settings?.get_strv('filter-tab-order') || [];
        } catch (_e) {
            saved = [];
        }
        const result = [];
        for (const id of saved) {
            if (FILTER_LABELS[id] && !result.includes(id))
                result.push(id);
        }
        for (const id of DEFAULT_FILTER_ORDER) {
            if (!result.includes(id))
                result.push(id);
        }
        return result;
    }

    _getDefaultFilterTab() {
        try {
            const def = this._settings?.get_string('default-filter-tab');
            if (def && FILTER_LABELS[def])
                return def;
        } catch (_e) {
            // fallback
        }
        return 'all';
    }

    _rebuildFilterBar() {
        if (!this._filterBar)
            return;
        this._closeTabContextMenu();
        this._filterBar.destroy_all_children();
        this._filterButtons.clear();

        const order = this._getOrderedFilterIds();
        for (const id of order) {
            const btn = new St.Button({
                label: FILTER_LABELS[id],
                style_class: 'fag-filter-pill',
                can_focus: true,
                reactive: true,
                track_hover: true,
            });
            btn.connect('clicked', () => {
                this._closeTabContextMenu();
                this._setActiveFilter(id);
            });
            btn.connect('button-press-event', (_actor, event) => {
                if (event.get_button() === Clutter.BUTTON_SECONDARY) {
                    this._showTabContextMenu(btn, id);
                    return Clutter.EVENT_STOP;
                }
                return Clutter.EVENT_PROPAGATE;
            });
            this._filterBar.add_child(btn);
            this._filterButtons.set(id, btn);
        }
        this._updateFilterButtonStyles();
    }

    _closeTabContextMenu() {
        if (this._tabContextMenu) {
            this._tabContextMenu.destroy();
            this._tabContextMenu = null;
        }
    }

    _showTabContextMenu(anchorBtn, tabId) {
        this._closeTabContextMenu();

        const isDefault = this._getDefaultFilterTab() === tabId;
        const menu = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'popup-menu-content fag-tab-context-menu',
            reactive: true,
        });
        if (!this._isDarkMode())
            menu.add_style_class_name('fag-tab-context-menu-light');

        const itemBtn = new St.Button({
            label: isDefault ? '✓ Default Tab' : 'Set as Default Tab',
            style_class: 'fag-tab-context-item',
            can_focus: true,
            reactive: true,
            track_hover: true,
        });
        itemBtn.connect('clicked', () => {
            if (!isDefault)
                this._settings.set_string('default-filter-tab', tabId);
            this._closeTabContextMenu();
        });
        menu.add_child(itemBtn);

        this._backdrop.add_child(menu);
        this._backdrop.set_child_above_sibling(menu, this._container);

        const [bx, by] = anchorBtn.get_transformed_position();
        const [bw, bh] = anchorBtn.get_transformed_size();
        const [backdropX, backdropY] = this._backdrop.get_transformed_position();
        const [, natW] = menu.get_preferred_width(-1);
        const relX = Math.round(bx - backdropX + (bw - natW) / 2);
        const relY = Math.round(by - backdropY + bh + 6);
        menu.set_position(Math.max(8, relX), Math.max(8, relY));

        this._tabContextMenu = menu;
    }

    _handleTabSwitchKey(symbol, state) {
        if (!this._settings?.get_boolean('show-filter-pills'))
            return false;
        const isNext = symbol === Clutter.KEY_Tab &&
            (state & Clutter.ModifierType.SHIFT_MASK) === 0;
        const isPrev = symbol === Clutter.KEY_ISO_Left_Tab ||
            (symbol === Clutter.KEY_Tab && (state & Clutter.ModifierType.SHIFT_MASK) !== 0);
        if (!isNext && !isPrev)
            return false;

        const order = this._getOrderedFilterIds();
        if (order.length <= 1)
            return true;

        const curIdx = order.indexOf(this._activeFilter);
        const delta = isNext ? 1 : -1;
        const nextIdx = (curIdx === -1 ? 0 : curIdx + delta + order.length) % order.length;
        this._closeTabContextMenu();
        this._setActiveFilter(order[nextIdx]);
        return true;
    }

    _updateFilterButtonStyles() {
        if (!this._filterButtons)
            return;
        for (const [id, btn] of this._filterButtons.entries()) {
            if (id === this._activeFilter)
                btn.add_style_class_name('fag-filter-pill-active');
            else
                btn.remove_style_class_name('fag-filter-pill-active');
        }
    }

    _setActiveFilter(filterId) {
        if (this._searchQuery.length > 0) {
            this._searchQuery = '';
            this._searchEntry.set_text('');
            this._clearBtn.visible = false;
        }
        this._activeFilter = filterId;
        this._updateFilterButtonStyles();
        this._syncActiveView();
    }

    _detachPinnedFolderTile() {
        const grid = this._nativeAppDisplay?._grid;
        if (this._pinnedFolderTile && grid && this._pinnedFolderTile.get_parent()) {
            try {
                grid.removeItem(this._pinnedFolderTile);
            } catch (_e) {
                this._pinnedFolderTile.get_parent()?.remove_child(this._pinnedFolderTile);
            }
        }
    }

    _syncPinnedFolderTile() {
        this._detachPinnedFolderTile();
        if (this._pinnedFolderTile) {
            this._pinnedFolderTile.destroy();
            this._pinnedFolderTile = null;
        }

        if (!this._settings?.get_boolean('group-pinned-in-folder'))
            return;

        const grid = this._nativeAppDisplay?._grid;
        if (!grid)
            return;

        const favs = this._appFavorites.getFavorites().filter(app => app);
        if (favs.length === 0)
            return;

        const tile = new VirtualPinnedFolderIcon(this._nativeAppDisplay);
        this._pinnedFolderTile = tile;
        try {
            grid.addItem(tile, 0, 0);
            const iconSize = this._getNativeIconSize();
            tile.icon.setIconSize(iconSize);
            this._applyTileAppearance(
                tile,
                this._settings.get_boolean('show-app-labels'),
                this._settings.get_boolean('show-running-indicator')
            );
        } catch (e) {
            logError(e, 'FloatingAppGrid: failed to attach virtual Pinned folder');
            tile.destroy();
            this._pinnedFolderTile = null;
        }
    }

    _syncContainerPadding() {
        if (!this._container || !this._settings)
            return;
        const pad = this._settings.get_int('box-padding');
        const radius = this._settings.get_int('corner-radius');
        const useListGrid = this._searchQuery.length > 0 || this._activeFilter !== 'all';
        const searchBottom = this._settings.get_boolean('show-search-bar') &&
            this._settings.get_string('search-bar-position') === 'bottom';
        // When showing scrollable Search/Filter views (with search at top), remove bottom
        // container padding so the scroll viewport & fade extend cleanly to the bottom edge
        // without negative margins or losing vertical space.
        const bottomPad = (useListGrid && !searchBottom) ? 0 : pad;
        const style = `padding: ${pad}px ${pad}px ${bottomPad}px ${pad}px; border-radius: ${radius}px;`;
        if (style !== this._lastContainerStyle) {
            this._lastContainerStyle = style;
            this._container.set_style(style);
        }
    }

    _captureNativeGridMetrics() {
        const grid = this._nativeAppDisplay?._grid;
        const nativeLayout = grid?.layoutManager;
        if (!grid || !nativeLayout || !this._nativeAppDisplay?.visible)
            return;

        const items = typeof grid.getItemsAtPage === 'function'
            ? (grid.getItemsAtPage(grid.currentPage) || grid.getItemsAtPage(0) || [])
            : [];
        if (items.length === 0)
            return;

        const cols = Math.max(1, nativeLayout.columns_per_page || this._effectiveCols);
        const b0 = items[0].get_allocation_box();
        const w0 = Math.round(b0.get_width());
        if (w0 < 64 || w0 > 220)
            return;

        const configuredSpacing = this._settings.get_int('tile-spacing');
        let colSpacing = configuredSpacing;
        let rowSpacing = configuredSpacing;
        let topPadding = 22;

        if (items.length >= 2 && cols >= 2) {
            const b1 = items[1].get_allocation_box();
            const dx = Math.round(b1.x1 - b0.x2);
            if (dx >= 0 && dx <= 120)
                colSpacing = dx;
        }
        if (items.length > cols) {
            const bRow1 = items[cols].get_allocation_box();
            const dy = Math.round(bRow1.y1 - b0.y2);
            if (dy >= 0 && dy <= 120)
                rowSpacing = dy;
        }
        if (this._contentBin) {
            const [, contentY] = this._contentBin.get_transformed_position();
            const [, item0Y] = items[0].get_transformed_position();
            const relTop = Math.round(item0Y - contentY);
            if (relTop >= 18 && relTop <= 64)
                topPadding = Math.max(22, relTop);
        }

        const iconSize = nativeLayout._iconSize > 0
            ? nativeLayout._iconSize
            : this._settings.get_int('icon-size');

        this._measuredNativeMetrics = {
            columns: cols,
            cellSize: w0,
            colSpacing,
            rowSpacing,
            topPadding,
            iconSize,
        };
    }

    _syncActiveView() {
        const useListGrid = this._searchQuery.length > 0 || this._activeFilter !== 'all';
        if (useListGrid && this._nativeAppDisplay.visible)
            this._captureNativeGridMetrics();

        this._nativeAppDisplay.visible = !useListGrid;
        this._searchScrollView.visible = useListGrid;
        this._syncContainerPadding();

        if (useListGrid) {
            this._clearGridSelection();
            this._renderSearchResults();
        }
    }

    _clearGridSelection() {
        if (this._gridSelectedTile) {
            this._gridSelectedTile.remove_style_pseudo_class('selected');
            this._gridSelectedTile = null;
        }
        this._gridSelectedIndex = -1;
    }

    _selectGridItem(items, index) {
        this._clearGridSelection();
        if (!items || index < 0 || index >= items.length)
            return;
        const tile = items[index];
        this._gridSelectedTile = tile;
        this._gridSelectedIndex = index;
        tile.add_style_pseudo_class('selected');
    }

    _handleGridNavigationKey(symbol) {
        const grid = this._nativeAppDisplay?._grid;
        if (!grid)
            return false;

        const page = grid.currentPage;
        const nPages = grid.nPages || 1;
        const items = grid.getItemsAtPage(page) || [];
        if (items.length === 0)
            return false;

        const cols = Math.max(1, grid.layoutManager?.columns_per_page || this._effectiveCols);

        // Enter launches highlighted app or opens highlighted folder
        if (symbol === Clutter.KEY_Return || symbol === Clutter.KEY_KP_Enter) {
            if (this._gridSelectedTile) {
                const tile = this._gridSelectedTile;
                this._clearGridSelection();
                if (typeof tile.open === 'function') {
                    tile.open();
                } else if (tile.app) {
                    this._launchApp(tile.app, false);
                } else if (typeof tile.activate === 'function') {
                    tile.activate(1);
                }
                return true;
            }
            return false;
        }

        const isArrow =
            symbol === Clutter.KEY_Down ||
            symbol === Clutter.KEY_Right ||
            symbol === Clutter.KEY_Up ||
            symbol === Clutter.KEY_Left;

        if (!isArrow)
            return false;

        // First arrow press: Down/Right -> first item, Up/Left -> last item
        if (this._gridSelectedIndex === -1) {
            if (symbol === Clutter.KEY_Down || symbol === Clutter.KEY_Right)
                this._selectGridItem(items, 0);
            else
                this._selectGridItem(items, items.length - 1);
            return true;
        }

        let next = this._gridSelectedIndex;
        if (symbol === Clutter.KEY_Right) {
            if (next + 1 < items.length) {
                next += 1;
            } else if (page + 1 < nPages) {
                this._nativeAppDisplay.goToPage(page + 1, true);
                const nextItems = grid.getItemsAtPage(page + 1) || [];
                if (nextItems.length > 0)
                    this._selectGridItem(nextItems, 0);
                return true;
            } else {
                next = 0;
            }
        } else if (symbol === Clutter.KEY_Left) {
            if (next - 1 >= 0) {
                next -= 1;
            } else if (page - 1 >= 0) {
                this._nativeAppDisplay.goToPage(page - 1, true);
                const prevItems = grid.getItemsAtPage(page - 1) || [];
                if (prevItems.length > 0)
                    this._selectGridItem(prevItems, prevItems.length - 1);
                return true;
            } else {
                next = items.length - 1;
            }
        } else if (symbol === Clutter.KEY_Down) {
            next = Math.min(items.length - 1, next + cols);
        } else if (symbol === Clutter.KEY_Up) {
            next = Math.max(0, next - cols);
        }

        this._selectGridItem(items, next);
        return true;
    }

    _updateSelectedTile(newIndex) {
        if (this._selectedIndex >= 0 && this._selectedIndex < this._currentTiles.length) {
            const prev = this._currentTiles[this._selectedIndex];
            prev.remove_style_pseudo_class('selected');
        }

        this._selectedIndex = newIndex;

        if (this._selectedIndex >= 0 && this._selectedIndex < this._currentTiles.length) {
            const cur = this._currentTiles[this._selectedIndex];
            cur.add_style_pseudo_class('selected');
        }
    }

    _handleSearchNavigationKey(symbol) {
        const cols = this._searchCols || this._effectiveCols;
        const total = this._currentApps.length;
        if (total === 0)
            return false;

        if (this._selectedIndex === -1) {
            if (symbol === Clutter.KEY_Right || symbol === Clutter.KEY_Down) {
                this._updateSelectedTile(0);
                return true;
            }
            if (symbol === Clutter.KEY_Left || symbol === Clutter.KEY_Up) {
                this._updateSelectedTile(total - 1);
                return true;
            }
        }

        if (symbol === Clutter.KEY_Right) {
            this._updateSelectedTile((this._selectedIndex + 1) % total);
            return true;
        }
        if (symbol === Clutter.KEY_Left) {
            this._updateSelectedTile((this._selectedIndex - 1 + total) % total);
            return true;
        }
        if (symbol === Clutter.KEY_Down) {
            this._updateSelectedTile(Math.min(total - 1, this._selectedIndex + cols));
            return true;
        }
        if (symbol === Clutter.KEY_Up) {
            this._updateSelectedTile(Math.max(0, this._selectedIndex - cols));
            return true;
        }
        if (symbol === Clutter.KEY_Return || symbol === Clutter.KEY_KP_Enter) {
            if (this._selectedIndex < 0 && this._searchQuery.length === 0)
                return false;
            const idx = this._selectedIndex >= 0 ? this._selectedIndex : 0;
            this._launchApp(this._currentApps[idx], false);
            return true;
        }
        return false;
    }

    _computeFlatGridMetrics() {
        const padding = this._settings.get_int('box-padding');
        const measured = this._measuredNativeMetrics;
        if (measured) {
            return {
                columns: measured.columns,
                cellSize: measured.cellSize,
                colSpacing: measured.colSpacing,
                rowSpacing: measured.rowSpacing,
                topPadding: measured.topPadding,
                bottomPadding: Math.max(36, padding + 24),
            };
        }

        const boxMetrics = this._computeBoxMetrics();
        const columns = Math.max(1, boxMetrics?.effectiveCols || this._effectiveCols);
        const iconSize = this._getNativeIconSize();
        const spacing = this._settings.get_int('tile-spacing');

        // Always use canonical boxMetrics.boxW (NEVER transient _contentBin.width)
        // so Search & Filter tabs ALWAYS match All Apps column count!
        const boxW = boxMetrics?.boxW || 900;
        const contentW = Math.max(240, boxW - padding * 2);

        const maxAllowedW = Math.max(240, contentW - 36);
        const maxCellForCols = Math.floor((maxAllowedW - (columns - 1) * spacing) / columns);
        const desiredCell = Math.max(96, iconSize + 52);
        const cellSize = Math.max(iconSize + 32, Math.min(desiredCell, maxCellForCols));

        // topPadding (24px) matches native page-padding-top AND stays > 16px ramp + 6px dead-zero buffer
        return {
            columns,
            cellSize,
            colSpacing: spacing,
            rowSpacing: spacing,
            topPadding: 24,
            bottomPadding: Math.max(36, padding + 24),
        };
    }

    _updateSearchFade() {
        if (!this._searchFadeEffect || !this._searchScrollView)
            return;
        const adj = this._searchScrollView.vadjustment;
        const h = this._searchScrollView.height;
        if (!adj || h <= 0)
            return;
        const val = adj.value;
        const maxScroll = Math.max(0, adj.upper - adj.page_size);
        const fTop = Math.min(1.0, Math.max(0.0, val / 16.0));
        const fBot = maxScroll > 1.0 ? Math.min(1.0, Math.max(0.0, (maxScroll - val) / 16.0)) : 0.0;
        this._searchFadeEffect.update(fTop, fBot, h);
    }

    _syncSearchGridStyle() {
        const m = this._computeFlatGridMetrics();
        this._searchCols = m.columns;
        this._searchGridLayout.configure(m);
        this._searchScrollView.set_style('padding: 0px; margin: 0px;');
        return m;
    }

    _getNativeIconSize() {
        // Match the exact icon size currently rendered by the native All Apps IconGrid
        if (this._measuredNativeMetrics?.iconSize > 0)
            return this._measuredNativeMetrics.iconSize;
        const nativeLayout = this._nativeAppDisplay?._grid?.layoutManager;
        if (nativeLayout && nativeLayout._iconSize > 0)
            return nativeLayout._iconSize;
        const configured = this._settings?.get_int('icon-size');
        if (configured && configured >= 32)
            return configured;
        return 64;
    }

    _resetDetachedTileState(tile) {
        if (!tile)
            return;
        tile.remove_style_pseudo_class('selected');
        tile._expand = false;
        if (tile.icon) {
            tile.icon.clip_to_allocation = false;
            const ct = tile.icon.label?.clutter_text;
            if (ct)
                ct.ellipsize = Pango.EllipsizeMode.END;
        }
    }

    _renderSearchResults() {
        this._ensureSearchIndex();
        const metrics = this._syncSearchGridStyle();

        for (const tile of this._currentTiles)
            this._resetDetachedTileState(tile);

        this._searchGridWidget.remove_all_children();
        this._currentApps = [];
        this._currentTiles = [];
        this._selectedIndex = -1;

        const q = this._searchQuery;
        const searchDesc = this._settings.get_boolean('search-descriptions');

        let matched = [];
        if (q.length > 0) {
            const prefixMatches = [];
            const otherMatches = [];

            for (const entry of this._appEntries) {
                if (entry.nameLower.startsWith(q)) {
                    prefixMatches.push(entry);
                } else if (
                    entry.nameLower.includes(q) ||
                    (searchDesc && (entry.descLower.includes(q) || entry.kwLower.includes(q)))
                ) {
                    otherMatches.push(entry);
                }
            }
            matched = [...prefixMatches, ...otherMatches];
        } else if (this._activeFilter === 'az') {
            matched = this._appEntriesAZ;
        } else if (this._activeFilter === 'recent') {
            for (const id of this._usageTracker.getMostRecentIds()) {
                const entry = this._appEntryById.get(id);
                if (entry)
                    matched.push(entry);
            }
        } else if (this._activeFilter === 'pinned') {
            const favs = this._appFavorites.getFavorites().filter(app => app);
            matched = favs.map(app => ({ app, id: app.get_id() }));
        } else if (this._activeFilter === 'frequent') {
            for (const id of this._usageTracker.getFrequentIds()) {
                const entry = this._appEntryById.get(id);
                if (entry)
                    matched.push(entry);
            }
        }

        if (matched.length === 0) {
            if (q.length > 0)
                this._emptyLabel.text = `No apps match “${this._searchEntry.get_text()}”`;
            else if (this._activeFilter === 'pinned')
                this._emptyLabel.text = 'No pinned dock apps yet';
            else if (this._activeFilter === 'recent')
                this._emptyLabel.text = 'No recently used apps yet';
            else
                this._emptyLabel.text = 'No frequently used apps yet';
            this._searchGridWidget.add_child(this._emptyLabel);
            return;
        }

        const iconSize = this._getNativeIconSize();
        const showLabels = this._settings.get_boolean('show-app-labels');
        const showRunningDot = this._settings.get_boolean('show-running-indicator');

        for (let i = 0; i < matched.length; i++) {
            const entry = matched[i];
            const tile = this._getOrCreateSearchTile(entry);
            tile._fagIndex = i;
            this._currentApps.push(entry.app);
            this._currentTiles.push(tile);
            this._searchGridWidget.add_child(tile);
            // Set icon size AFTER attaching to stage only when changed
            if (tile.icon && tile.icon.iconSize !== iconSize &&
                typeof tile.icon.setIconSize === 'function')
                tile.icon.setIconSize(iconSize);
            this._applyTileAppearance(tile, showLabels, showRunningDot);
        }

        if (q.length > 0)
            this._updateSelectedTile(0);

        const vAdj = this._searchScrollView.vadjustment;
        if (vAdj)
            vAdj.value = 0;
        this._updateSearchFade();
    }

    _getOrCreateSearchTile(entry) {
        let tile = this._searchTileCache.get(entry.id);
        if (tile)
            return tile;

        const isDraggable = global.settings.is_writable('favorite-apps');
        tile = new AppDisplay.AppIcon(entry.app, {
            isDraggable,
            expandTitleOnHover: true,
        });
        tile.add_style_class_name('fag-search-tile');
        tile.connect('notify::hover', () => {
            if (tile.hover && tile.get_parent() === this._searchGridWidget)
                this._searchGridWidget.set_child_above_sibling(tile, null);
        });
        this._searchTileCache.set(entry.id, tile);
        return tile;
    }

    _onKeyPress(event) {
        if (this.hasOpenFolderDialog)
            return Clutter.EVENT_PROPAGATE;

        const symbol = event.get_key_symbol();

        if (symbol === Clutter.KEY_Escape) {
            if (this._tabContextMenu) {
                this._closeTabContextMenu();
                return Clutter.EVENT_STOP;
            }
            if (this._searchQuery.length > 0) {
                this._searchEntry.set_text('');
                this._container.grab_key_focus();
                return Clutter.EVENT_STOP;
            }
            if (this._gridSelectedIndex !== -1) {
                this._clearGridSelection();
                return Clutter.EVENT_STOP;
            }
            if (global.stage.get_key_focus() === this._searchEntry.clutter_text) {
                this._container.grab_key_focus();
                return Clutter.EVENT_STOP;
            }
            this.close(false);
            return Clutter.EVENT_STOP;
        }

        if (this._handleTabSwitchKey(symbol, event.get_state()))
            return Clutter.EVENT_STOP;

        const usingListGrid = this._searchQuery.length > 0 || this._activeFilter !== 'all';
        if (usingListGrid && this._currentApps.length > 0) {
            if (this._handleSearchNavigationKey(symbol))
                return Clutter.EVENT_STOP;
        } else if (!usingListGrid) {
            if (this._handleGridNavigationKey(symbol))
                return Clutter.EVENT_STOP;
        }

        if (this._settings.get_boolean('show-search-bar')) {
            const clutterText = this._searchEntry.clutter_text;
            if (global.stage.get_key_focus() !== clutterText) {
                const state = event.get_state();
                const hasMod = (state & (Clutter.ModifierType.CONTROL_MASK | Clutter.ModifierType.MOD1_MASK)) !== 0;
                const unichar = event.get_key_unicode();
                if (!hasMod && unichar && unichar.length > 0 && unichar.charCodeAt(0) >= 32) {
                    clutterText.grab_key_focus();
                    const cur = this._searchEntry.get_text() || '';
                    this._searchEntry.set_text(cur + unichar);
                    clutterText.set_cursor_position(-1);
                    return Clutter.EVENT_STOP;
                }
                if (symbol === Clutter.KEY_BackSpace) {
                    clutterText.grab_key_focus();
                    const cur = this._searchEntry.get_text() || '';
                    if (cur.length > 0)
                        this._searchEntry.set_text(cur.slice(0, -1));
                    clutterText.set_cursor_position(-1);
                    return Clutter.EVENT_STOP;
                }
            }
        }

        return Clutter.EVENT_PROPAGATE;
    }

    _launchApp(app, newWindow) {
        if (!app)
            return;

        // Capture the real Wayland/Mutter input event timestamp synchronously
        // BEFORE closing or deferring, so Mutter switches workspaces & raises
        // already-open windows instead of showing an "App is ready" notification!
        const timestamp = global.get_current_time();
        const id = app.get_id?.();
        if (id && this._usageTracker)
            this._usageTracker.recordLaunch(id);

        if (this._settings.get_boolean('close-on-launch'))
            this.close(false);

        if (newWindow) {
            app.open_new_window(-1);
            return;
        }

        const windows = typeof app.get_windows === 'function' ? app.get_windows() : [];
        if (windows.length > 0) {
            Main.activateWindow(windows[0], timestamp);
        } else if (typeof app.activate_full === 'function') {
            app.activate_full(-1, timestamp);
        } else {
            app.activate();
        }
    }

    destroy() {
        if (this._layoutIdleId) {
            GLib.source_remove(this._layoutIdleId);
            this._layoutIdleId = 0;
        }
        if (this._cacheTrimTimeoutId) {
            GLib.source_remove(this._cacheTrimTimeoutId);
            this._cacheTrimTimeoutId = 0;
        }
        if (this._isOpen)
            this.close(true);
        if (this._cacheTrimTimeoutId) {
            GLib.source_remove(this._cacheTrimTimeoutId);
            this._cacheTrimTimeoutId = 0;
        }

        if (this._installedChangedId) {
            this._appSystem.disconnect(this._installedChangedId);
            this._installedChangedId = 0;
        }
        if (this._usageTracker) {
            this._usageTracker.destroy();
            this._usageTracker = null;
        }
        if (this._favoritesChangedId && this._appFavorites) {
            this._appFavorites.disconnect(this._favoritesChangedId);
            this._favoritesChangedId = 0;
        }
        this._detachPinnedFolderTile();
        if (this._pinnedFolderTile) {
            this._pinnedFolderTile.destroy();
            this._pinnedFolderTile = null;
        }
        if (this._interfaceChangedId && this._interfaceSettings) {
            this._interfaceSettings.disconnect(this._interfaceChangedId);
            this._interfaceChangedId = 0;
        }
        this._interfaceSettings = null;
        if (this._settingsChangedId && this._settings) {
            this._settings.disconnect(this._settingsChangedId);
            this._settingsChangedId = 0;
        }
        if (this._dragBeginId) {
            Main.overview.disconnect(this._dragBeginId);
            this._dragBeginId = 0;
        }
        if (this._dragEndId) {
            Main.overview.disconnect(this._dragEndId);
            this._dragEndId = 0;
        }
        if (this._dragCancelId) {
            Main.overview.disconnect(this._dragCancelId);
            this._dragCancelId = 0;
        }

        this._invalidateSearchIndex();
        if (this._emptyLabel) {
            this._emptyLabel.destroy();
            this._emptyLabel = null;
        }
        if (this._nativeAppDisplay) {
            this._nativeAppDisplay.destroy();
            this._nativeAppDisplay = null;
        }
        if (this._backdrop) {
            this._backdrop.destroy();
            this._backdrop = null;
        }
        this._container = null;
        this._settings = null;
    }
}
