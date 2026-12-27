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
import * as Search from 'resource:///org/gnome/shell/ui/search.js';

import { AppUsageTracker } from './usageTracker.js';

const FOLDER_DIALOG_ANIMATION_TIME = 200;

const DEFAULT_FILTER_ORDER = ['all', 'az', 'custom', 'recent', 'frequent', 'pinned'];
const FILTER_LABELS = {
    all: 'All Apps',
    az: 'A–Z',
    custom: 'Home',
    recent: 'Most Recent',
    frequent: 'Frequent',
    pinned: 'Pinned',
};

const DIALOG_SHADE_NORMAL = new Cogl.Color({ red: 0, green: 0, blue: 0, alpha: 102 });
const DIALOG_SHADE_TRANSPARENT = new Cogl.Color({ red: 0, green: 0, blue: 0, alpha: 0 });
const PINNED_FOLDER_ID = '__fag_pinned_folder__';

const DEFAULT_CUSTOM_SECTION_ORDER = ['pinned', 'recent', 'frequent', 'all'];
const CUSTOM_SECTION_LABELS = {
    pinned: 'Pinned',
    recent: 'Most Recent',
    frequent: 'Frequent',
    all: 'All Apps',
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

const NativeFolderProxyIcon = GObject.registerClass(
class NativeFolderProxyIcon extends AppDisplay.AppViewItem {
    _init(nativeFolder, onOpen) {
        super._init({
            style_class: 'overview-tile app-folder',
            button_mask: St.ButtonMask.PRIMARY,
            can_focus: true,
        }, false);

        this.add_accessible_state(Atk.StateType.EXPANDABLE);
        this._nativeFolder = nativeFolder;
        this._onOpen = onOpen;

        this.icon = new IconGrid.BaseIcon(nativeFolder.name || '', {
            createIcon: iconSize => nativeFolder.view.createFolderIcon(iconSize, this),
            setSizeManually: true,
        });
        this.set_child(this.icon);
        this.label_actor = this.icon.label;
    }

    vfunc_clicked() {
        this.open();
    }

    open() {
        if (typeof this._onOpen === 'function')
            this._onOpen(this._nativeFolder, this);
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

    get spacing() {
        return this._colSpacing;
    }

    set spacing(_value) {
        // Controlled via configure() so GNOME Search's GridSearchResults style-changed
        // handler cannot override unified tile spacing.
    }

    columnsForWidth(_width) {
        return this._columns;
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
        this._lastGnomeContentStyle = '';
        this._lastCustomBoxStyle = '';
        this._lastChildOrderKey = '';
        this._appEntries = [];
        this._appEntriesAZ = [];
        this._appEntryById = new Map();
        this._searchTileCache = new Map(); // appId -> AppDisplay.AppIcon
        this._gnomeSearchResults = null;
        this._gnomeSearchWrapper = null;

        // Customizable Home tab caches & keyboard navigation state
        this._customTileCache = new Map(); // `${sectionId}:${appId}` -> AppDisplay.AppIcon (short sections only)
        this._customFolderProxies = new Map(); // folderId -> { tile, nativeFolder, sigId }
        this._customSectionGrids = [];
        this._customRows = [];
        this._customFlatTiles = [];
        this._customSelectedIndex = -1;
        this._preserveCustomScroll = false;
        this._folderSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.app-folders' });

        this._buildUI();

        this._installedChangedId = this._appSystem.connect('installed-changed', () => {
            this._invalidateSearchIndex();
            this._usageTracker.pruneDeletedApps(true);
            if (this._isOpen) {
                if (this._searchQuery.length > 0 || (this._activeFilter !== 'all' && this._activeFilter !== 'custom'))
                    this._renderSearchResults();
                else if (this._activeFilter === 'custom') {
                    const keepScroll = this._preserveCustomScroll;
                    this._preserveCustomScroll = false;
                    this._renderCustomTab({ preserveScroll: keepScroll });
                }
            }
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
            const pinnedProxy = this._customFolderProxies.get(PINNED_FOLDER_ID);
            if (pinnedProxy?.tile?.icon?.iconSize > 0)
                pinnedProxy.tile.icon.update();
            if (this._isOpen && this._searchQuery.length === 0) {
                if (this._activeFilter === 'pinned')
                    this._renderSearchResults();
                else if (this._activeFilter === 'custom') {
                    const keepScroll = this._preserveCustomScroll;
                    this._preserveCustomScroll = false;
                    this._renderCustomTab({ preserveScroll: keepScroll });
                }
            }
        });

        this._customFoldersChangedId = this._folderSettings.connect('changed::folder-children', () => {
            if (this._isOpen && this._activeFilter === 'custom' && this._searchQuery.length === 0 &&
                this._settings.get_string('custom-tab-all-mode') === 'native') {
                this._scheduleLayoutRefresh();
            }
        });
        this._customLayoutChangedId = global.settings.connect('changed::app-picker-layout', () => {
            if (this._isOpen && this._activeFilter === 'custom' && this._searchQuery.length === 0 &&
                this._settings.get_string('custom-tab-all-mode') === 'native') {
                this._scheduleLayoutRefresh();
            }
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
            this._searchEntry.hint_text = this._getSearchPlaceholder();
            return;
        }
        if (key === 'search-mode') {
            this._searchEntry.hint_text = this._getSearchPlaceholder();
            if (this._isOpen && this._searchQuery.length > 0)
                this._syncActiveView();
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
            if (this._isOpen && this._activeFilter === 'custom' && this._searchQuery.length === 0)
                this._scheduleLayoutRefresh();
            return;
        }
        if (key === 'filter-tab-order' || key === 'enabled-filter-tabs' ||
            key === 'default-filter-tab' || key === 'custom-tab-name') {
            this._rebuildFilterBar();
            if (key !== 'custom-tab-name') {
                const enabled = this._getEnabledFilterIds();
                if (!enabled.includes(this._activeFilter) &&
                    this._settings.get_boolean('show-filter-pills')) {
                    this._activeFilter = this._getDefaultFilterTab();
                    this._updateFilterButtonStyles();
                    if (this._isOpen)
                        this._syncActiveView();
                }
            }
            return;
        }

        // Fast-path mode switch inside Home tab (preserve scroll position when flipping Native <-> A-Z)
        if (key === 'custom-tab-all-mode') {
            if (this._isOpen && this._activeFilter === 'custom' && this._searchQuery.length === 0) {
                this._preserveCustomScroll = true;
                this._scheduleLayoutRefresh();
            }
            return;
        }
        if (key === 'custom-tab-show-mode-switch' ||
            key === 'custom-tab-show-headers' || key.startsWith('custom-tab-')) {
            if (this._isOpen && this._activeFilter === 'custom' && this._searchQuery.length === 0)
                this._scheduleLayoutRefresh();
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
            this._scheduleLayoutRefresh();
        }
        // All other keys (triggers, super-key, animations, close-on-*, etc.) need zero overlay work
    }

    _scheduleLayoutRefresh() {
        if (this._layoutIdleId)
            return;
        this._layoutIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._layoutIdleId = 0;
            if (!this._settings || !this._container)
                return GLib.SOURCE_REMOVE;
            if (this._layoutDirty)
                this._applyLayout();
            if (this._isOpen) {
                if (this._searchQuery.length > 0 || (this._activeFilter !== 'all' && this._activeFilter !== 'custom'))
                    this._renderSearchResults();
                else if (this._activeFilter === 'custom') {
                    const keepScroll = this._preserveCustomScroll;
                    this._preserveCustomScroll = false;
                    this._renderCustomTab({ preserveScroll: keepScroll });
                }
            }
            return GLib.SOURCE_REMOVE;
        });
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
        this._currentApps = [];
        this._currentTiles = [];
        this._selectedIndex = -1;
        this._clearCustomTabContainers();
        this._searchGridWidget.remove_all_children();
        for (const tile of this._searchTileCache.values())
            tile.destroy();
        this._searchTileCache.clear();
        for (const tile of this._customTileCache.values())
            tile.destroy();
        this._customTileCache.clear();
        if (!this.hasOpenFolderDialog)
            this._clearCustomFolderProxies();
    }

    _trimIdleSearchTileCache() {
        if (this._isOpen)
            return;
        this._searchGridWidget.remove_all_children();
        this._currentApps = [];
        this._currentTiles = [];
        this._selectedIndex = -1;
        for (const tile of this._searchTileCache.values())
            tile.destroy();
        this._searchTileCache.clear();

        this._clearCustomTabContainers();
        for (const tile of this._customTileCache.values())
            tile.destroy();
        this._customTileCache.clear();
        if (!this.hasOpenFolderDialog)
            this._clearCustomFolderProxies();
        if (this._gnomeSearchResults && this._searchQuery.length === 0)
            this._gnomeSearchResults._clearDisplay?.();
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
            this._clearCustomSelection();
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

            // Full GNOME Search mode: hand Down / Right-at-end / Tab to SearchResultsView
            if (this._isUsingGnomeSearch()) {
                if (this._gnomeSearchResults) {
                    if (sym === Clutter.KEY_Tab) {
                        this._gnomeSearchResults.navigateFocus(St.DirectionType.TAB_FORWARD);
                        return Clutter.EVENT_STOP;
                    }
                    if (sym === Clutter.KEY_ISO_Left_Tab) {
                        this._gnomeSearchResults.navigateFocus(St.DirectionType.TAB_BACKWARD);
                        return Clutter.EVENT_STOP;
                    }
                    if (sym === Clutter.KEY_Down) {
                        this._gnomeSearchResults.navigateFocus(St.DirectionType.DOWN);
                        return Clutter.EVENT_STOP;
                    }
                    if (sym === Clutter.KEY_Right && this._searchEntry.clutter_text.cursor_position === -1) {
                        this._gnomeSearchResults.navigateFocus(St.DirectionType.RIGHT);
                        return Clutter.EVENT_STOP;
                    }
                }
                return Clutter.EVENT_PROPAGATE;
            }

            if (this._handleTabSwitchKey(sym, event.get_state()))
                return Clutter.EVENT_STOP;
            if (this._searchQuery.length === 0 && this._activeFilter === 'custom') {
                if (this._handleCustomNavigationKey(sym)) {
                    this._container.grab_key_focus();
                    return Clutter.EVENT_STOP;
                }
                return Clutter.EVENT_PROPAGATE;
            }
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
            if (this._isUsingGnomeSearch() && this._gnomeSearchResults) {
                if (this._settings.get_boolean('launch-first-on-enter')) {
                    const defId = this._gnomeSearchResults._defaultResult?.metaInfo?.id;
                    if (defId && this._appEntryById.has(defId) && this._usageTracker)
                        this._usageTracker.recordLaunch(defId);
                    this._gnomeSearchResults.activateDefault();
                }
                return;
            }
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

        // 2. ONE single shared St.ScrollView for ALL scrollable views:
        //    Search/Filters, Home tab, and GNOME Search — identical fade, clipping, and #appDisplay styling!
        this._searchGridLayout = new FlatAppGridLayout();
        this._searchGridWidget = new St.Widget({
            layout_manager: this._searchGridLayout,
            x_expand: true,
            y_expand: false,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.START,
        });

        this._customSectionsBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'fag-custom-sections',
            visible: false,
            x_expand: true,
            y_expand: false,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.START,
        });

        this._sharedScrollContent = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: false,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.START,
        });
        this._sharedScrollContent.add_child(this._searchGridWidget);
        this._sharedScrollContent.add_child(this._customSectionsBox);

        this._sharedScrollView = new St.ScrollView({
            visible: false,
            x_expand: true,
            y_expand: true,
            child: this._sharedScrollContent,
        });
        this._configureSmoothScrollView(this._sharedScrollView, this._sharedScrollContent);

        // Aliases pointing to the single shared scroll view
        this._searchScrollView = this._sharedScrollView;
        this._customScrollView = this._sharedScrollView;

        this._emptyLabel = new St.Label({
            style_class: 'fag-empty-label',
            x_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
        });

        this._contentBin.add_child(this._sharedScrollView);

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
        const customOverrides = this._activeFilter === 'custom' &&
            this._settings.get_boolean('custom-tab-override-style');
        for (const tile of this._searchTileCache.values()) {
            if (customOverrides && tile._fagSectionGrid)
                continue;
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
        this._syncGnomeSearchAppearance();

        if (this._isOpen && this._activeFilter === 'custom' && this._searchQuery.length === 0 &&
            !this._settings.get_boolean('custom-tab-override-style')) {
            this._renderCustomTab();
        }
    }

    _applyLayout() {
        if (!this._settings || !this._container)
            return;

        this._layoutDirty = false;
        this._syncOverviewThemeClasses();

        const showSearch = this._settings.get_boolean('show-search-bar');
        const showFilterBar = this._settings.get_boolean('show-filter-pills');
        const searchPos = this._settings.get_string('search-bar-position');
        const placeholder = this._getSearchPlaceholder();

        this._searchEntry.visible = showSearch;
        this._searchEntry.hint_text = placeholder;
        this._filterBar.visible = showFilterBar;
        if (!showFilterBar) {
            const defTab = this._getDefaultFilterTab();
            const target = (defTab === 'custom' || defTab === 'all') ? defTab : 'all';
            if (this._activeFilter !== target) {
                this._activeFilter = target;
                this._updateFilterButtonStyles();
            }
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
        this._clearCustomSelection();
        this._searchQuery = '';
        if (!this._settings.get_boolean('show-filter-pills')) {
            const defTab = this._getDefaultFilterTab();
            this._activeFilter = (defTab === 'custom' || defTab === 'all') ? defTab : 'all';
        } else if (!this._hasOpenedOnce || !this._settings.get_boolean('remember-last-filter')) {
            this._activeFilter = this._getDefaultFilterTab();
        } else {
            const enabled = this._getEnabledFilterIds();
            if (!enabled.includes(this._activeFilter))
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
        if (this._gnomeSearchResults) {
            this._gnomeSearchResults.highlightDefault(false);
            this._gnomeSearchResults.setTerms([]);
        }
        if (this._gnomeSearchWrapper)
            this._gnomeSearchWrapper.visible = false;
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

    _getAllOrderedFilterIds() {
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

    _getEnabledFilterIds() {
        let enabled = [];
        try {
            enabled = this._settings?.get_strv('enabled-filter-tabs') || [];
        } catch (_e) {
            enabled = [];
        }
        const ordered = this._getAllOrderedFilterIds();
        const filtered = ordered.filter(id => enabled.includes(id));
        return filtered.length > 0 ? filtered : [ordered[0] || 'all'];
    }

    _getOrderedFilterIds() {
        return this._getEnabledFilterIds();
    }

    _getDefaultFilterTab() {
        const showBar = this._settings?.get_boolean('show-filter-pills');
        const enabled = this._getEnabledFilterIds();
        try {
            const def = this._settings?.get_string('default-filter-tab');
            if (def && FILTER_LABELS[def] && (!showBar || enabled.includes(def)))
                return def;
        } catch (_e) {
            // fallback
        }
        return enabled[0] || 'all';
    }

    _getCustomTabLabel() {
        const raw = this._settings?.get_string('custom-tab-name')?.trim();
        return raw && raw.length > 0 ? raw : 'Home';
    }

    _getFilterLabel(id) {
        return id === 'custom' ? this._getCustomTabLabel() : (FILTER_LABELS[id] || id);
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
                label: this._getFilterLabel(id),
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
        const isScrollable = this._searchQuery.length > 0 || this._activeFilter !== 'all';
        const searchBottom = this._settings.get_boolean('show-search-bar') &&
            this._settings.get_string('search-bar-position') === 'bottom';
        // When showing scrollable Search/Filter/Home views (with search at top), remove bottom
        // container padding so the scroll viewport & fade extend cleanly to the bottom edge
        // without negative margins or losing vertical space.
        const bottomPad = (isScrollable && !searchBottom) ? 0 : pad;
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

    _getSearchPlaceholder() {
        const custom = this._settings?.get_string('search-placeholder');
        const mode = this._settings?.get_string('search-mode') || 'apps';
        if (mode === 'gnome' && (!custom || custom === 'Search apps…'))
            return 'Search…';
        return custom || 'Search apps…';
    }

    _isUsingGnomeSearch() {
        return this._searchQuery.length > 0 &&
            this._settings?.get_string('search-mode') === 'gnome';
    }

    // Single shared scroll-view configuration used by Search/Filters, Home, and GNOME Search
    // so smooth top/bottom clipping, scrollbar policy, and #appDisplay styling stay 100% identical.
    _configureSmoothScrollView(scrollView, contentActor = null) {
        if (!scrollView)
            return;
        scrollView.name = 'appDisplay';
        scrollView.remove_style_class_name('vfade');
        scrollView.style_class = 'fag-scroll-view';
        scrollView.overlay_scrollbars = true;
        scrollView.enable_mouse_scrolling = true;
        scrollView.hscrollbar_policy = St.PolicyType.NEVER;
        scrollView.vscrollbar_policy = St.PolicyType.EXTERNAL;

        const fadeEffect = new SmoothScrollFadeEffect(56.0);
        scrollView.add_effect_with_name('fag-smooth-fade', fadeEffect);

        const updateFade = () => {
            const adj = scrollView.vadjustment;
            const h = scrollView.height;
            if (!adj || h <= 0)
                return;
            const val = adj.value;
            const maxScroll = Math.max(0, adj.upper - adj.page_size);
            const fTop = Math.min(1.0, Math.max(0.0, val / 16.0));
            const fBot = maxScroll > 1.0 ? Math.min(1.0, Math.max(0.0, (maxScroll - val) / 16.0)) : 0.0;
            fadeEffect.update(fTop, fBot, h);
        };

        scrollView._fagUpdateFade = updateFade;
        scrollView.connect('notify::allocation', updateFade);
        if (contentActor)
            contentActor.connect('notify::allocation', updateFade);
        const adj = scrollView.vadjustment;
        if (adj) {
            adj.connect('notify::value', updateFade);
            adj.connect('notify::upper', updateFade);
            adj.connect('notify::page-size', updateFade);
        }
    }

    _syncGnomeSearchAppearance() {
        if (!this._gnomeSearchResults)
            return;
        const m = this._computeFlatGridMetrics();
        const iconSize = this._getNativeIconSize();
        const showLabels = this._settings.get_boolean('show-app-labels');
        const showRunningDot = this._settings.get_boolean('show-running-indicator');

        // Match top/bottom fade clearance to FlatAppGridLayout & Home tab inside the shared ScrollView
        if (this._gnomeSearchResults._content) {
            const nextStyle = `padding: ${m.topPadding}px 0px ${m.bottomPadding}px 0px;`;
            if (nextStyle !== this._lastGnomeContentStyle) {
                this._lastGnomeContentStyle = nextStyle;
                this._gnomeSearchResults._content.set_style(nextStyle);
            }
        }

        // Reuse the EXACT same FlatAppGridLayout & metrics as Apps Only / Filter Tabs / Home
        for (const provider of this._gnomeSearchResults._providers || []) {
            const grid = provider.display?._grid;
            if (!grid)
                continue;
            if (grid.layout_manager instanceof FlatAppGridLayout) {
                grid.layout_manager.configure({
                    columns: m.columns,
                    cellSize: m.cellSize,
                    colSpacing: m.colSpacing,
                    rowSpacing: m.rowSpacing,
                    topPadding: 0,
                    bottomPadding: 14,
                });
            }
            let idx = 0;
            for (let child = grid.get_first_child(); child !== null; child = child.get_next_sibling()) {
                child._fagIndex = idx++;
                this._styleGnomeSearchTile(child, iconSize, showLabels, showRunningDot);
            }
        }
    }

    _styleGnomeSearchTile(tile, iconSize, showLabels, showRunningDot) {
        if (!tile)
            return;
        tile.add_style_class_name('fag-search-tile');
        tile.set_style(null);
        if (tile.icon?._setSizeManually && tile.icon.iconSize !== iconSize &&
            typeof tile.icon.setIconSize === 'function')
            tile.icon.setIconSize(iconSize);
        this._applyTileAppearance(tile, showLabels, showRunningDot);
    }

    _ensureGnomeSearchResults() {
        if (this._gnomeSearchResults)
            return this._gnomeSearchResults;

        const resultsView = new Search.SearchResultsView();

        // Mount GNOME Search's content & status box directly inside our ONE shared ScrollView
        // so it inherits the exact same SmoothScrollFadeEffect, clipping, and #appDisplay styling!
        const innerScroll = resultsView._scrollView;
        if (innerScroll && resultsView._content) {
            innerScroll.child = null;
            innerScroll.destroy();
        }
        if (resultsView._statusContainer?.get_parent() === resultsView)
            resultsView.remove_child(resultsView._statusContainer);

        resultsView._scrollView = this._sharedScrollView;

        // SearchResultsView._updateSearchProgress sets `this._scrollView.visible = haveResults`.
        // Since _scrollView is our shared ScrollView, never let GNOME Search hide it when
        // clearing the query back to another tab (or when showing GNOME Search's status text).
        const origUpdateProgress = resultsView._updateSearchProgress.bind(resultsView);
        resultsView._updateSearchProgress = () => {
            origUpdateProgress();
            if (!this._isUsingGnomeSearch()) {
                const useCustom = this._searchQuery.length === 0 && this._activeFilter === 'custom';
                const useListGrid = this._searchQuery.length > 0 || (!useCustom && this._activeFilter !== 'all');
                this._sharedScrollView.visible = useListGrid || useCustom;
            } else {
                this._sharedScrollView.visible = true;
                if (resultsView._content)
                    resultsView._content.visible = !resultsView._statusContainer?.visible;
            }
        };

        this._gnomeSearchWrapper = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'fag-gnome-search',
            visible: false,
            x_expand: true,
            y_expand: false,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.START,
        });
        if (resultsView._content) {
            resultsView._content.clip_to_allocation = false;
            this._gnomeSearchWrapper.add_child(resultsView._content);
        }
        if (resultsView._statusContainer)
            this._gnomeSearchWrapper.add_child(resultsView._statusContainer);

        global.focus_manager.add_group(this._gnomeSearchWrapper);
        resultsView.navigateFocus = direction => {
            const rtl = this._gnomeSearchWrapper.get_text_direction() === Clutter.TextDirection.RTL;
            if (direction === St.DirectionType.TAB_BACKWARD ||
                direction === (rtl ? St.DirectionType.RIGHT : St.DirectionType.LEFT) ||
                direction === St.DirectionType.UP) {
                this._gnomeSearchWrapper.navigate_focus(null, direction, false);
                return;
            }
            this._gnomeSearchWrapper.navigate_focus(resultsView._defaultResult ?? null, direction, false);
        };

        // Plug our EXACT SAME FlatAppGridLayout + AppIcon directly into GNOME Search's grid providers
        // so app tiles have identical size, column count, spacing, hover-expansion, and zero clipping!
        for (const provider of resultsView._providers || []) {
            if (provider.id === 'applications' && typeof provider.createResultObject === 'function') {
                const origCreate = provider.createResultObject.bind(provider);
                provider.createResultObject = resultMeta => {
                    if (resultMeta.id.endsWith('.desktop')) {
                        const app = this._appSystem.lookup_app(resultMeta.id);
                        if (app) {
                            return new AppDisplay.AppIcon(app, {
                                isDraggable: global.settings.is_writable('favorite-apps'),
                                expandTitleOnHover: true,
                            });
                        }
                    }
                    return origCreate(resultMeta);
                };
            }
            const display = provider.display;
            const grid = display?._grid;
            if (!grid)
                continue;

            const flatLayout = new FlatAppGridLayout();
            grid.layout_manager = flatLayout;
            grid.clip_to_allocation = false;
            grid.x_expand = true;
            grid.x_align = Clutter.ActorAlign.FILL;

            display.clip_to_allocation = false;
            if (display._resultDisplayBin) {
                display._resultDisplayBin.clip_to_allocation = false;
                if (display._resultDisplayBin.child) {
                    display._resultDisplayBin.child.clip_to_allocation = false;
                    display._resultDisplayBin.child.x_expand = true;
                    display._resultDisplayBin.child.x_align = Clutter.ActorAlign.FILL;
                }
            }

            display._getMaxDisplayedResults = () => this._computeFlatGridMetrics().columns;

            grid.connect('child-added', (_g, child) => {
                let idx = 0;
                for (let c = grid.get_first_child(); c !== null; c = c.get_next_sibling())
                    c._fagIndex = idx++;
                this._styleGnomeSearchTile(
                    child,
                    this._getNativeIconSize(),
                    this._settings.get_boolean('show-app-labels'),
                    this._settings.get_boolean('show-running-indicator')
                );
                if (!child._fagHoverRaiseConnected) {
                    child._fagHoverRaiseConnected = true;
                    child.connect('notify::hover', () => {
                        if (child.hover && child.get_parent() === grid)
                            grid.set_child_above_sibling(child, null);
                    });
                }
            });
        }

        this._gnomeSearchResults = resultsView;
        this._sharedScrollContent.add_child(this._gnomeSearchWrapper);
        this._syncGnomeSearchAppearance();
        return resultsView;
    }

    _syncActiveView() {
        const useGnomeSearch = this._isUsingGnomeSearch();
        const useCustom = this._searchQuery.length === 0 && this._activeFilter === 'custom';
        const useListGrid = !useGnomeSearch &&
            (this._searchQuery.length > 0 || (!useCustom && this._activeFilter !== 'all'));
        const useSharedScroll = useGnomeSearch || useListGrid || useCustom;
        if (useSharedScroll && this._nativeAppDisplay.visible)
            this._captureNativeGridMetrics();

        this._nativeAppDisplay.visible = !useSharedScroll;
        this._sharedScrollView.visible = useSharedScroll;
        this._searchGridWidget.visible = useListGrid;
        this._customSectionsBox.visible = useCustom;
        if (this._gnomeSearchWrapper)
            this._gnomeSearchWrapper.visible = useGnomeSearch;
        this._syncContainerPadding();

        if (!useListGrid) {
            this._searchGridWidget.remove_all_children();
            this._currentApps = [];
            this._currentTiles = [];
            this._selectedIndex = -1;
        }
        if (!useCustom)
            this._clearCustomTabContainers();

        if (useGnomeSearch) {
            this._clearGridSelection();
            this._clearCustomSelection();
            const resultsView = this._ensureGnomeSearchResults();
            this._gnomeSearchWrapper.visible = true;
            const raw = (this._searchEntry.get_text() || '').trim();
            const terms = raw ? raw.split(/\s+/) : [];
            resultsView.setTerms(terms);
            resultsView.highlightDefault(this._settings.get_boolean('launch-first-on-enter'));
            this._syncGnomeSearchAppearance();
            if (this._sharedScrollView.vadjustment)
                this._sharedScrollView.vadjustment.value = 0;
            this._sharedScrollView._fagUpdateFade?.();
        } else {
            if (this._gnomeSearchResults) {
                this._gnomeSearchResults.highlightDefault(false);
                this._gnomeSearchResults.setTerms([]);
            }
            if (useListGrid) {
                this._clearGridSelection();
                this._clearCustomSelection();
                this._renderSearchResults();
            } else if (useCustom) {
                this._clearGridSelection();
                this._renderCustomTab();
            }
        }
    }

    // ══════════════════════════════════════════════════════════════════
    // Customizable Home Tab (Unified Vertically-Scrollable View)
    // ══════════════════════════════════════════════════════════════════

    _getCustomSectionOrder() {
        let saved = [];
        try {
            saved = this._settings?.get_strv('custom-tab-section-order') || [];
        } catch (_e) {
            saved = [];
        }
        const out = [];
        for (const id of saved) {
            if (CUSTOM_SECTION_LABELS[id] && !out.includes(id))
                out.push(id);
        }
        for (const id of DEFAULT_CUSTOM_SECTION_ORDER) {
            if (!out.includes(id))
                out.push(id);
        }
        return out;
    }

    _computeCustomTabMetrics() {
        const sectionSpacing = this._settings.get_int('custom-tab-section-spacing');
        const overrideStyle = this._settings.get_boolean('custom-tab-override-style');

        if (!overrideStyle) {
            const m = this._computeFlatGridMetrics();
            return {
                columns: m.columns,
                cellSize: m.cellSize,
                colSpacing: m.colSpacing,
                rowSpacing: m.rowSpacing,
                iconSize: this._getNativeIconSize(),
                sectionSpacing,
                showLabels: this._settings.get_boolean('show-app-labels'),
                showRunningDot: this._settings.get_boolean('show-running-indicator'),
            };
        }

        const iconSize = this._settings.get_int('custom-tab-icon-size');
        const spacing = this._settings.get_int('custom-tab-tile-spacing');
        const requestedCols = this._settings.get_int('custom-tab-columns');
        const m = this._computeGridMetricsFor(iconSize, spacing, requestedCols);
        return {
            columns: m.columns,
            cellSize: m.cellSize,
            colSpacing: m.colSpacing,
            rowSpacing: m.rowSpacing,
            iconSize,
            sectionSpacing,
            showLabels: this._settings.get_boolean('custom-tab-show-labels'),
            showRunningDot: this._settings.get_boolean('custom-tab-show-running-dot'),
        };
    }

    _updateCustomFade() {
        this._customScrollView?._fagUpdateFade?.();
    }

    _clearCustomSelection() {
        if (this._customSelectedIndex >= 0 && this._customSelectedIndex < this._customFlatTiles.length) {
            this._customFlatTiles[this._customSelectedIndex].remove_style_pseudo_class('selected');
        }
        this._customSelectedIndex = -1;
    }

    _clearCustomFolderProxies() {
        for (const rec of this._customFolderProxies.values()) {
            if (rec.sigId && rec.nativeFolder) {
                try {
                    if (rec.sigTarget)
                        rec.sigTarget.disconnect(rec.sigId);
                } catch (_e) {
                    // ignore already-disposed signal target
                }
            }
            if (rec.nativeFolder?._dialog?._fagProxySource === rec.tile)
                rec.nativeFolder._dialog._fagProxySource = null;
            rec.tile.destroy();
        }
        this._customFolderProxies.clear();
    }

    _clearCustomTabContainers() {
        this._clearCustomSelection();
        // Detach cached tiles/folders and shared _emptyLabel BEFORE destroying wrappers
        // so caches and _emptyLabel survive intact across tab switches!
        for (const grid of this._customSectionGrids)
            grid.remove_all_children();
        if (this._emptyLabel?.get_parent() === this._customSectionsBox)
            this._customSectionsBox.remove_child(this._emptyLabel);
        this._customSectionGrids = [];
        this._customRows = [];
        this._customFlatTiles = [];
        if (this._customSectionsBox)
            this._customSectionsBox.destroy_all_children();
    }

    _getOrCreateCustomAppTile(sectionId, app) {
        // Reuse the shared search tile cache for the full 'all' section (A-Z mode)
        // since _searchScrollView and _customScrollView are mutually exclusive.
        if (sectionId === 'all') {
            const entry = this._appEntryById.get(app.get_id()) || { app, id: app.get_id() };
            return this._getOrCreateSearchTile(entry);
        }

        const id = app.get_id();
        const key = `${sectionId}:${id}`;
        let tile = this._customTileCache.get(key);
        if (tile)
            return tile;

        const isDraggable = global.settings.is_writable('favorite-apps');
        tile = new AppDisplay.AppIcon(app, {
            isDraggable,
            expandTitleOnHover: true,
        });
        tile.add_style_class_name('fag-search-tile');
        tile.connect('notify::hover', () => {
            if (!tile.hover)
                return;
            if (tile._fagSectionGrid && tile.get_parent() === tile._fagSectionGrid)
                tile._fagSectionGrid.set_child_above_sibling(tile, null);
        });
        this._customTileCache.set(key, tile);
        return tile;
    }

    _ensureProxyDialogPatches(dialog) {
        if (dialog._fagProxyPatched)
            return;
        dialog._fagProxyPatched = true;

        const origZoomIn = dialog._zoomAndFadeIn.bind(dialog);
        const origZoomOut = dialog._zoomAndFadeOut.bind(dialog);

        dialog._zoomAndFadeIn = function () {
            const proxy = this._fagProxySource;
            if (!proxy || !proxy.mapped || this.child.width <= 0 || this.child.height <= 0) {
                if (proxy) {
                    this.child.set({ translation_x: 0, translation_y: 0, scale_x: 1, scale_y: 1, opacity: 255 });
                    this.background_color = DIALOG_SHADE_NORMAL;
                    this._needsZoomAndFade = false;
                    return;
                }
                origZoomIn();
                return;
            }

            const [sourceX, sourceY] = proxy.get_transformed_position();
            const [dialogX, dialogY] = this.child.get_transformed_position();
            this.child.set({
                translation_x: sourceX - dialogX,
                translation_y: sourceY - dialogY,
                scale_x: Math.max(0.05, proxy.width / this.child.width),
                scale_y: Math.max(0.05, proxy.height / this.child.height),
                opacity: 0,
            });
            this.ease({
                background_color: DIALOG_SHADE_NORMAL,
                duration: FOLDER_DIALOG_ANIMATION_TIME,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
            this.child.ease({
                translation_x: 0,
                translation_y: 0,
                scale_x: 1,
                scale_y: 1,
                opacity: 255,
                duration: FOLDER_DIALOG_ANIMATION_TIME,
                mode: Clutter.AnimationMode.EASE_OUT_EXPO,
            });
            this._needsZoomAndFade = false;
        };

        dialog._zoomAndFadeOut = function () {
            if (!this._isOpen)
                return;
            const proxy = this._fagProxySource;
            if (!proxy) {
                origZoomOut();
                return;
            }
            if (!proxy.mapped || this.child.width <= 0 || this.child.height <= 0) {
                this.hide();
                this._popdownCallbacks.forEach(func => func());
                this._popdownCallbacks = [];
                this._needsZoomAndFade = false;
                return;
            }
            const [sourceX, sourceY] = proxy.get_transformed_position();
            const [dialogX, dialogY] = this.child.get_transformed_position();
            this.ease({
                background_color: DIALOG_SHADE_TRANSPARENT,
                duration: FOLDER_DIALOG_ANIMATION_TIME,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
            this.child.ease({
                opacity: 0,
                duration: FOLDER_DIALOG_ANIMATION_TIME,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
            this.child.ease({
                translation_x: sourceX - dialogX,
                translation_y: sourceY - dialogY,
                scale_x: Math.max(0.05, proxy.width / this.child.width),
                scale_y: Math.max(0.05, proxy.height / this.child.height),
                duration: FOLDER_DIALOG_ANIMATION_TIME,
                mode: Clutter.AnimationMode.EASE_OUT_EXPO,
                onComplete: () => {
                    this.child.set({ translation_x: 0, translation_y: 0, scale_x: 1, scale_y: 1, opacity: 255 });
                    this.hide();
                    this._popdownCallbacks.forEach(func => func());
                    this._popdownCallbacks = [];
                },
            });
            this._needsZoomAndFade = false;
        };

        dialog.connect('open-state-changed', (_popup, isOpen) => {
            const proxy = dialog._fagProxySource;
            if (!proxy)
                return;
            const duration = FOLDER_DIALOG_ANIMATION_TIME / 2;
            const mode = isOpen
                ? Clutter.AnimationMode.EASE_OUT_QUAD
                : Clutter.AnimationMode.EASE_IN_QUAD;
            try {
                proxy.ease({
                    opacity: isOpen ? 0 : 255,
                    duration,
                    mode,
                    delay: isOpen ? 0 : FOLDER_DIALOG_ANIMATION_TIME - duration,
                });
                if (isOpen)
                    proxy.add_accessible_state(Atk.StateType.EXPANDED);
                else
                    proxy.remove_accessible_state(Atk.StateType.EXPANDED);
            } catch (_e) {
                // ignore if proxy was removed mid-close
            }
            if (!isOpen)
                dialog._fagProxySource = null;
        });
    }

    _openNativeFolderFromProxy(nativeFolder, proxyTile) {
        if (!nativeFolder || typeof nativeFolder._ensureFolderDialog !== 'function')
            return;
        nativeFolder._ensureFolderDialog();
        const dialog = nativeFolder._dialog;
        if (!dialog)
            return;
        this._ensureProxyDialogPatches(dialog);
        dialog._fagProxySource = proxyTile;
        if (nativeFolder.view?._scrollView?.vadjustment)
            nativeFolder.view._scrollView.vadjustment.value = 0;
        dialog.popup();
    }

    _getOrCreateCustomFolderProxy(folderId, nativeFolder) {
        const existing = this._customFolderProxies.get(folderId);
        if (existing && existing.nativeFolder === nativeFolder) {
            const nextName = nativeFolder.name || '';
            if (existing.tile.icon?.label && existing.tile.icon.label.text !== nextName)
                existing.tile.icon.label.text = nextName;
            return existing.tile;
        }
        if (existing) {
            if (existing.sigId && existing.sigTarget) {
                try {
                    existing.sigTarget.disconnect(existing.sigId);
                } catch (_e) {
                    // ignore
                }
            }
            existing.tile.destroy();
            this._customFolderProxies.delete(folderId);
        }

        // Inherit directly from AppDisplay.AppViewItem (exact same base class, BaseIcon,
        // styling, and hover expansion as FolderIcon in All Apps) while reusing the real
        // native FolderView & AppFolderDialog with zero duplicate FolderView trees.
        const tile = new NativeFolderProxyIcon(
            nativeFolder,
            (folder, proxyTile) => this._openNativeFolderFromProxy(folder, proxyTile)
        );
        tile.connect('notify::hover', () => {
            if (tile.hover && tile._fagSectionGrid && tile.get_parent() === tile._fagSectionGrid)
                tile._fagSectionGrid.set_child_above_sibling(tile, null);
        });

        let sigTarget = null;
        let sigId = 0;
        if (nativeFolder._folder && typeof nativeFolder._folder.connect === 'function' &&
            folderId !== PINNED_FOLDER_ID) {
            sigTarget = nativeFolder._folder;
            sigId = sigTarget.connect('changed', () => {
                if (tile.icon?.label)
                    tile.icon.label.text = nativeFolder.name || '';
                if (tile.icon?.iconSize > 0)
                    tile.icon.update();
            });
        }

        this._customFolderProxies.set(folderId, { tile, nativeFolder, sigTarget, sigId });
        return tile;
    }

    _getCustomSectionItems(sectionId, cols, excludeIds = null) {
        if (sectionId === 'pinned') {
            if (!this._settings.get_boolean('custom-tab-show-pinned'))
                return [];
            const maxItems = Math.max(1, this._settings.get_int('custom-tab-pinned-rows')) * cols;
            const out = [];
            for (const app of this._appFavorites.getFavorites()) {
                if (!app)
                    continue;
                if (excludeIds?.has(app.get_id()))
                    continue;
                out.push({ kind: 'app', app });
                if (out.length >= maxItems)
                    break;
            }
            return out;
        }

        if (sectionId === 'recent') {
            if (!this._settings.get_boolean('custom-tab-show-recent'))
                return [];
            const maxItems = Math.max(1, this._settings.get_int('custom-tab-recent-rows')) * cols;
            const out = [];
            for (const id of this._usageTracker.getMostRecentIds()) {
                if (excludeIds?.has(id))
                    continue;
                const entry = this._appEntryById.get(id);
                if (!entry)
                    continue;
                out.push({ kind: 'app', app: entry.app });
                if (out.length >= maxItems)
                    break;
            }
            return out;
        }

        if (sectionId === 'frequent') {
            if (!this._settings.get_boolean('custom-tab-show-frequent'))
                return [];
            const maxItems = Math.max(1, this._settings.get_int('custom-tab-frequent-rows')) * cols;
            const out = [];
            for (const id of this._usageTracker.getFrequentIds()) {
                if (excludeIds?.has(id))
                    continue;
                const entry = this._appEntryById.get(id);
                if (!entry)
                    continue;
                out.push({ kind: 'app', app: entry.app });
                if (out.length >= maxItems)
                    break;
            }
            return out;
        }

        // 'all' section
        if (!this._settings.get_boolean('custom-tab-show-all'))
            return [];

        const mode = this._settings.get_string('custom-tab-all-mode') || 'native';
        if (mode === 'az') {
            return this._appEntriesAZ.map(entry => ({ kind: 'app', app: entry.app }));
        }

        // 'native' mode: exact live All Apps order reusing real GNOME folders via lightweight proxies
        const out = [];
        const showPinnedSection = this._settings.get_boolean('custom-tab-show-pinned');
        if (!showPinnedSection &&
            this._settings.get_boolean('group-pinned-in-folder') &&
            this._pinnedFolderTile &&
            this._appFavorites.getFavorites().some(a => a)) {
            out.push({
                kind: 'folder-proxy',
                folderId: PINNED_FOLDER_ID,
                nativeFolder: this._pinnedFolderTile,
            });
        }

        const ordered = this._nativeAppDisplay?._orderedItems || [];
        for (const item of ordered) {
            if (!item || !item.visible)
                continue;
            if (typeof item.getAppIds === 'function' && item._folder) {
                out.push({
                    kind: 'folder-proxy',
                    folderId: item.id,
                    nativeFolder: item,
                });
            } else if (item.app) {
                out.push({ kind: 'app', app: item.app });
            }
        }
        return out;
    }

    _buildAllAppsModeSwitch() {
        const curMode = this._settings.get_string('custom-tab-all-mode') || 'native';
        const box = new St.BoxLayout({
            style_class: 'fag-mode-switch',
            y_align: Clutter.ActorAlign.CENTER,
        });
        const modes = [
            { id: 'native', label: 'Native' },
            { id: 'az', label: 'A–Z' },
        ];
        for (const m of modes) {
            const btn = new St.Button({
                label: m.label,
                style_class: curMode === m.id
                    ? 'fag-mode-btn fag-mode-btn-active'
                    : 'fag-mode-btn',
                can_focus: true,
                reactive: true,
                track_hover: true,
            });
            btn.connect('clicked', () => {
                if (this._settings.get_string('custom-tab-all-mode') !== m.id)
                    this._settings.set_string('custom-tab-all-mode', m.id);
            });
            box.add_child(btn);
        }
        return box;
    }

    _resolveCustomQuickSectionItems(sectionOrder, cols) {
        const enabledQuick = sectionOrder.filter(id =>
            (id === 'pinned' && this._settings.get_boolean('custom-tab-show-pinned')) ||
            (id === 'recent' && this._settings.get_boolean('custom-tab-show-recent')) ||
            (id === 'frequent' && this._settings.get_boolean('custom-tab-show-frequent'))
        );
        const result = new Map();

        if (!this._settings.get_boolean('custom-tab-deduplicate') || enabledQuick.length < 2) {
            for (const id of enabledQuick)
                result.set(id, this._getCustomSectionItems(id, cols, null));
            return result;
        }

        // Only filter by custom-tab-dedup-sections when all 3 quick sections are enabled;
        // when only 2 are enabled, both automatically participate.
        let participating = enabledQuick;
        if (enabledQuick.length === 3) {
            const selected = new Set(this._settings.get_strv('custom-tab-dedup-sections'));
            const filtered = enabledQuick.filter(id => selected.has(id));
            if (filtered.length >= 2)
                participating = filtered;
        }

        const priority = this._settings.get_string('custom-tab-dedup-priority') || 'order';
        const chain = (priority !== 'order' && participating.includes(priority))
            ? [priority, ...participating.filter(id => id !== priority)]
            : participating;

        const seen = new Set();
        for (const id of chain) {
            const items = this._getCustomSectionItems(id, cols, seen);
            result.set(id, items);
            for (const entry of items)
                seen.add(entry.app.get_id());
        }
        // Any enabled quick section excluded from deduplication stays untouched
        for (const id of enabledQuick) {
            if (!result.has(id))
                result.set(id, this._getCustomSectionItems(id, cols, null));
        }
        return result;
    }

    _renderCustomTab({ preserveScroll = false } = {}) {
        const prevScroll = preserveScroll ? (this._customScrollView?.vadjustment?.value || 0) : 0;
        this._ensureSearchIndex();
        this._clearCustomTabContainers();

        const m = this._computeCustomTabMetrics();
        const showHeaders = this._settings.get_boolean('custom-tab-show-headers');
        const showModeSwitch = this._settings.get_boolean('custom-tab-show-mode-switch');
        const pad = this._settings.get_int('box-padding');
        const sectionOrder = this._getCustomSectionOrder();
        const quickItemsBySection = this._resolveCustomQuickSectionItems(sectionOrder, m.columns);

        // Match top/bottom fade clearance identically to FlatAppGridLayout & GNOME Search
        const customBoxStyle =
            `padding: 24px 0px ${Math.max(36, pad + 24)}px 0px; spacing: ${m.sectionSpacing}px;`;
        if (customBoxStyle !== this._lastCustomBoxStyle) {
            this._lastCustomBoxStyle = customBoxStyle;
            this._customSectionsBox.set_style(customBoxStyle);
        }

        let renderedCount = 0;

        for (const sectionId of sectionOrder) {
            const items = sectionId === 'all'
                ? this._getCustomSectionItems('all', m.columns)
                : (quickItemsBySection.get(sectionId) || []);
            const showSwitchHere = sectionId === 'all' &&
                this._settings.get_boolean('custom-tab-show-all') &&
                showModeSwitch;
            if (items.length === 0 && !showSwitchHere)
                continue;

            const sectionBox = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                style_class: 'fag-custom-section',
                x_expand: true,
                y_expand: false,
            });

            if (showHeaders || showSwitchHere) {
                const headerRow = new St.BoxLayout({
                    style_class: 'fag-section-header',
                    x_expand: false,
                    y_align: Clutter.ActorAlign.CENTER,
                    x_align: Clutter.ActorAlign.CENTER,
                });
                const gridW = m.columns * m.cellSize + Math.max(0, m.columns - 1) * m.colSpacing;
                const boxMetrics = this._computeBoxMetrics();
                const contentW = Math.max(240, (boxMetrics?.boxW || 900) - pad * 2);
                headerRow.set_style(`width: ${Math.min(gridW, Math.max(240, contentW - 24))}px;`);

                const titleLabel = new St.Label({
                    text: showHeaders ? CUSTOM_SECTION_LABELS[sectionId] : '',
                    style_class: 'fag-section-title',
                    x_expand: true,
                    y_align: Clutter.ActorAlign.CENTER,
                });
                headerRow.add_child(titleLabel);

                if (showSwitchHere)
                    headerRow.add_child(this._buildAllAppsModeSwitch());

                sectionBox.add_child(headerRow);
            }

            if (items.length > 0) {
                const gridLayout = new FlatAppGridLayout();
                gridLayout.configure({
                    columns: m.columns,
                    cellSize: m.cellSize,
                    colSpacing: m.colSpacing,
                    rowSpacing: m.rowSpacing,
                    topPadding: 6,
                    bottomPadding: 8,
                });
                const sectionGrid = new St.Widget({
                    layout_manager: gridLayout,
                    x_expand: true,
                    y_expand: false,
                    x_align: Clutter.ActorAlign.FILL,
                    y_align: Clutter.ActorAlign.START,
                });
                this._customSectionGrids.push(sectionGrid);
                sectionBox.add_child(sectionGrid);
                this._customSectionsBox.add_child(sectionBox);

                let currentRow = [];
                for (let i = 0; i < items.length; i++) {
                    const entry = items[i];
                    let tile = null;
                    if (entry.kind === 'app')
                        tile = this._getOrCreateCustomAppTile(sectionId, entry.app);
                    else if (entry.kind === 'folder-proxy')
                        tile = this._getOrCreateCustomFolderProxy(entry.folderId, entry.nativeFolder);

                    if (!tile)
                        continue;

                    tile._fagIndex = i;
                    tile._fagSectionBox = sectionBox;
                    tile._fagSectionGrid = sectionGrid;
                    sectionGrid.add_child(tile);

                    if (tile.icon && tile.icon.iconSize !== m.iconSize &&
                        typeof tile.icon.setIconSize === 'function')
                        tile.icon.setIconSize(m.iconSize);
                    this._applyTileAppearance(tile, m.showLabels, m.showRunningDot);

                    this._customFlatTiles.push(tile);
                    currentRow.push(tile);
                    if (currentRow.length >= m.columns) {
                        this._customRows.push(currentRow);
                        currentRow = [];
                    }
                }
                if (currentRow.length > 0)
                    this._customRows.push(currentRow);
            } else {
                this._customSectionsBox.add_child(sectionBox);
            }

            renderedCount += 1;
        }

        if (renderedCount === 0) {
            this._emptyLabel.text = `Enable at least one section in ${this._getCustomTabLabel()} settings`;
            this._customSectionsBox.add_child(this._emptyLabel);
        }

        const adj = this._customScrollView.vadjustment;
        if (adj) {
            if (preserveScroll && prevScroll > 0) {
                GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    if (this._customScrollView?.vadjustment) {
                        const a = this._customScrollView.vadjustment;
                        const maxVal = Math.max(0, a.upper - a.page_size);
                        a.value = Math.min(prevScroll, maxVal);
                    }
                    this._updateCustomFade();
                    return GLib.SOURCE_REMOVE;
                });
            } else {
                adj.value = 0;
            }
        }
        this._updateCustomFade();
    }

    _selectCustomTile(index) {
        this._clearCustomSelection();
        if (index < 0 || index >= this._customFlatTiles.length)
            return;
        this._customSelectedIndex = index;
        const tile = this._customFlatTiles[index];
        tile.add_style_pseudo_class('selected');

        // Auto-scroll Home tab so selected tile stays clear of top/bottom smooth fade bands
        const adj = this._customScrollView?.vadjustment;
        const scrollH = this._customScrollView?.height || 0;
        if (adj && scrollH > 0) {
            const [, scrollY] = this._customScrollView.get_transformed_position();
            const [, tileY] = tile.get_transformed_position();
            const [, tileH] = tile.get_transformed_size();
            const relTop = tileY - scrollY;
            const relBot = relTop + tileH;
            const margin = 52;
            if (relTop < margin)
                adj.value = Math.max(0, adj.value - (margin - relTop));
            else if (relBot > scrollH - margin)
                adj.value = Math.min(Math.max(0, adj.upper - adj.page_size), adj.value + (relBot - (scrollH - margin)));
        }
    }

    _handleCustomNavigationKey(symbol) {
        const total = this._customFlatTiles.length;
        if (total === 0)
            return false;

        if (symbol === Clutter.KEY_Return || symbol === Clutter.KEY_KP_Enter) {
            if (this._customSelectedIndex >= 0 && this._customSelectedIndex < total) {
                const tile = this._customFlatTiles[this._customSelectedIndex];
                this._clearCustomSelection();
                if (typeof tile.open === 'function')
                    tile.open();
                else if (tile.app)
                    this._launchApp(tile.app, false);
                else if (typeof tile.activate === 'function')
                    tile.activate(1);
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

        if (this._customSelectedIndex === -1) {
            this._selectCustomTile((symbol === Clutter.KEY_Down || symbol === Clutter.KEY_Right) ? 0 : total - 1);
            return true;
        }

        if (symbol === Clutter.KEY_Right) {
            this._selectCustomTile((this._customSelectedIndex + 1) % total);
            return true;
        }
        if (symbol === Clutter.KEY_Left) {
            this._selectCustomTile((this._customSelectedIndex - 1 + total) % total);
            return true;
        }

        // Row-aware Up/Down navigation across sections
        const curTile = this._customFlatTiles[this._customSelectedIndex];
        let rowIdx = -1;
        let colIdx = 0;
        for (let r = 0; r < this._customRows.length; r++) {
            const c = this._customRows[r].indexOf(curTile);
            if (c !== -1) {
                rowIdx = r;
                colIdx = c;
                break;
            }
        }
        if (rowIdx === -1)
            return false;

        const targetRowIdx = symbol === Clutter.KEY_Down
            ? Math.min(this._customRows.length - 1, rowIdx + 1)
            : Math.max(0, rowIdx - 1);
        const targetRow = this._customRows[targetRowIdx];
        const targetTile = targetRow[Math.min(colIdx, targetRow.length - 1)];
        const flatIdx = this._customFlatTiles.indexOf(targetTile);
        if (flatIdx !== -1)
            this._selectCustomTile(flatIdx);
        return true;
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

    _computeGridMetricsFor(iconSize, spacing, requestedCols) {
        const boxMetrics = this._computeBoxMetrics();
        const padding = this._settings.get_int('box-padding');
        const boxW = boxMetrics?.boxW || 900;
        const contentW = Math.max(240, boxW - padding * 2);
        const usableW = Math.max(240, contentW - 40);
        const minTileW = Math.max(88, iconSize + 36);
        const maxSafeCols = Math.max(2, Math.min(10, Math.floor((usableW + spacing) / (minTileW + spacing))));
        const columns = Math.max(1, Math.min(requestedCols, maxSafeCols));

        const maxAllowedW = Math.max(240, contentW - 36);
        const maxCellForCols = Math.floor((maxAllowedW - (columns - 1) * spacing) / columns);
        // Match native IconGridLayout._getChildrenMaxSize():
        // iconSize + 6px spacing + ~18px label + 24px .overview-tile padding = iconSize + 48px
        const desiredCell = Math.max(96, iconSize + 48);
        const cellSize = Math.max(iconSize + 32, Math.min(desiredCell, maxCellForCols));

        return {
            columns,
            cellSize,
            colSpacing: spacing,
            rowSpacing: spacing,
            topPadding: 24,
            bottomPadding: Math.max(36, padding + 24),
        };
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
        return this._computeGridMetricsFor(
            this._getNativeIconSize(),
            this._settings.get_int('tile-spacing'),
            columns
        );
    }

    _updateSearchFade() {
        this._searchScrollView?._fagUpdateFade?.();
    }

    _syncSearchGridStyle() {
        const m = this._computeFlatGridMetrics();
        this._searchCols = m.columns;
        this._searchGridLayout.configure(m);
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
        tile._fagSectionGrid = null;
        tile._fagSectionBox = null;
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
            if (!tile.hover)
                return;
            if (tile.get_parent() === this._searchGridWidget)
                this._searchGridWidget.set_child_above_sibling(tile, null);
            else if (tile._fagSectionGrid && tile.get_parent() === tile._fagSectionGrid)
                tile._fagSectionGrid.set_child_above_sibling(tile, null);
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
            if (this._customSelectedIndex !== -1) {
                this._clearCustomSelection();
                return Clutter.EVENT_STOP;
            }
            if (global.stage.get_key_focus() === this._searchEntry.clutter_text) {
                this._container.grab_key_focus();
                return Clutter.EVENT_STOP;
            }
            this.close(false);
            return Clutter.EVENT_STOP;
        }

        if (this._isUsingGnomeSearch()) {
            if (symbol === Clutter.KEY_Tab && this._gnomeSearchResults) {
                this._gnomeSearchResults.navigateFocus(St.DirectionType.TAB_FORWARD);
                return Clutter.EVENT_STOP;
            }
            if (symbol === Clutter.KEY_ISO_Left_Tab && this._gnomeSearchResults) {
                this._gnomeSearchResults.navigateFocus(St.DirectionType.TAB_BACKWARD);
                return Clutter.EVENT_STOP;
            }
            if (symbol === Clutter.KEY_Return || symbol === Clutter.KEY_KP_Enter) {
                if (this._gnomeSearchResults && this._settings.get_boolean('launch-first-on-enter')) {
                    const defId = this._gnomeSearchResults._defaultResult?.metaInfo?.id;
                    if (defId && this._appEntryById.has(defId) && this._usageTracker)
                        this._usageTracker.recordLaunch(defId);
                    this._gnomeSearchResults.activateDefault();
                    return Clutter.EVENT_STOP;
                }
            }
            // Let focused SearchResultsView buttons handle Up/Down/Left/Right/Enter natively
            const focus = global.stage.get_key_focus();
            if (focus && this._gnomeSearchWrapper?.contains(focus))
                return Clutter.EVENT_PROPAGATE;
        } else if (this._handleTabSwitchKey(symbol, event.get_state())) {
            return Clutter.EVENT_STOP;
        }

        if (this._searchQuery.length === 0 && this._activeFilter === 'custom') {
            if (this._handleCustomNavigationKey(symbol))
                return Clutter.EVENT_STOP;
        } else {
            const usingListGrid = this._searchQuery.length > 0 || this._activeFilter !== 'all';
            if (usingListGrid && this._currentApps.length > 0) {
                if (this._handleSearchNavigationKey(symbol))
                    return Clutter.EVENT_STOP;
            } else if (!usingListGrid) {
                if (this._handleGridNavigationKey(symbol))
                    return Clutter.EVENT_STOP;
            }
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
        if (this._customFoldersChangedId && this._folderSettings) {
            this._folderSettings.disconnect(this._customFoldersChangedId);
            this._customFoldersChangedId = 0;
        }
        this._folderSettings = null;
        if (this._customLayoutChangedId) {
            global.settings.disconnect(this._customLayoutChangedId);
            this._customLayoutChangedId = 0;
        }
        this._detachPinnedFolderTile();
        if (this._pinnedFolderTile) {
            this._pinnedFolderTile.destroy();
            this._pinnedFolderTile = null;
        }
        this._clearCustomTabContainers();
        this._clearCustomFolderProxies();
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
        if (this._gnomeSearchWrapper) {
            try {
                global.focus_manager.remove_group(this._gnomeSearchWrapper);
            } catch (_e) {
                // ignore if already removed
            }
        }
        if (this._gnomeSearchResults) {
            this._gnomeSearchResults._scrollView = null;
            this._gnomeSearchResults.destroy();
            this._gnomeSearchResults = null;
        }
        this._gnomeSearchWrapper = null;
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
