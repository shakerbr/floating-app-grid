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
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as IconGrid from 'resource:///org/gnome/shell/ui/iconGrid.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Search from 'resource:///org/gnome/shell/ui/search.js';
import * as SwipeTracker from 'resource:///org/gnome/shell/ui/swipeTracker.js';

import { AppUsageTracker } from './usageTracker.js';
import {
    USER_SECTION_LABELS,
    applyFolderMutationToTab,
    cloneUserTab,
    detachAppFromTabFolder,
    getDefaultFilterTab,
    getEnabledFilterIds,
    getFilterLabel,
    loadUserTabs,
    saveUserTabs,
} from './tabStore.js';

const FOLDER_DIALOG_ANIMATION_TIME = 200;
const PINNED_FOLDER_ID = '__fag_pinned_folder__';
const TAB_SLIDE_GAP = 180;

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

function suggestFolderName(apps) {
    try {
        if (!Array.isArray(apps) || apps.length < 2)
            return 'New Folder';
        const ignored = new Set(['GTK', 'Qt', 'GNOME', 'KDE', 'X-GNOME', 'Application', 'Core']);
        const catsA = (apps[0]?.app_info?.get_categories?.() || '').split(';').filter(Boolean);
        const catsB = new Set((apps[1]?.app_info?.get_categories?.() || '').split(';').filter(Boolean));
        for (const c of catsA) {
            if (!ignored.has(c) && catsB.has(c))
                return c;
        }
    } catch (_e) {
        // fallback below
    }
    return 'New Folder';
}

function createFolderSettingsShim(folderData, onRename) {
    return {
        get_string: key => (key === 'name' ? (folderData.name || 'Folder') : ''),
        get_boolean: () => false,
        get_strv: key => (key === 'apps' ? [...(folderData.apps || [])] : []),
        set_string(key, value) {
            if (key === 'name' && typeof value === 'string') {
                const trimmed = value.trim() || 'Folder';
                folderData.name = trimmed;
                onRename?.(folderData.id, trimmed);
            }
        },
        set_boolean() {},
        set_strv(key, value) {
            if (key === 'apps' && Array.isArray(value))
                folderData.apps = [...value];
        },
        connect: () => 0,
        disconnect() {},
        connectObject() {},
        disconnectObject() {},
    };
}

// Unified virtual FolderView backing both the virtual "Pinned" folder (read-only)
// and custom-tab folders (draggable, reorderable, add/remove/dissolve).
const VirtualFolderView = GObject.registerClass(
class VirtualFolderView extends AppDisplay.FolderView {
    _init(folderShim, folderData, parentView, opts = {}) {
        this._appSystem = Shell.AppSystem.get_default();
        this._appFavorites = AppFavorites.getAppFavorites();
        this._folderData = folderData;
        this._isPinned = Boolean(opts.isPinned);
        this._tabId = opts.tabId || null;
        this._onMutated = opts.onMutated || null;
        super._init(folderShim, folderData.id, parentView);
    }

    syncFolderData(folderData) {
        this._folderData = folderData;
    }

    _loadApps() {
        const apps = this._isPinned
            ? this._appFavorites.getFavorites().filter(Boolean)
            : (this._folderData.apps || []).map(id => this._appSystem.lookup_app(id)).filter(Boolean);

        this._apps = apps;
        const items = [];
        for (const app of apps) {
            const id = app.get_id();
            let icon = this._items.get(id);
            if (!icon) {
                icon = new AppDisplay.AppIcon(app, {
                    isDraggable: !this._isPinned,
                    expandTitleOnHover: true,
                });
            }
            if (!this._isPinned) {
                icon._fagFromUserTabId = this._tabId;
                icon._fagFromFolderId = this._folderData.id;
            }
            items.push(icon);
        }
        return items;
    }

    acceptDrop(source) {
        if (this._isPinned || !super.acceptDrop(source))
            return false;
        this._folderData.apps = this._orderedItems.map(item => item.id);
        this._onMutated?.('reorder', this._folderData.id, null);
        return true;
    }

    addApp(app) {
        if (this._isPinned)
            return;
        const appId = app?.get_id?.() || app?.id;
        if (!appId)
            return;
        if (!this._folderData.apps.includes(appId))
            this._folderData.apps.push(appId);
        this._redisplay();
        this._onMutated?.('add', this._folderData.id, appId);
    }

    removeApp(app) {
        if (this._isPinned)
            return;
        const appId = app?.get_id?.() || app?.id;
        if (!appId)
            return;
        this._folderData.apps = this._folderData.apps.filter(id => id !== appId);
        if (this._folderData.apps.length <= 1) {
            this._deletingFolder = true;
            this._onMutated?.('dissolve', this._folderData.id, appId);
            this._deletingFolder = false;
        } else {
            this._redisplay();
            this._onMutated?.('remove', this._folderData.id, appId);
        }
    }
});

// Unified virtual FolderIcon inheriting AppDisplay.AppViewItem (100% native
// styling, hover expansion, drag actor, and AppFolderDialog animations).
const VirtualFolderIcon = GObject.registerClass({
    Signals: { 'apps-changed': {} },
}, class VirtualFolderIcon extends AppDisplay.AppViewItem {
    _init(folderData, parentView, opts = {}) {
        const isPinned = Boolean(opts.isPinned);
        super._init({
            style_class: isPinned
                ? 'overview-tile app-folder fag-pinned-folder-tile'
                : 'overview-tile app-folder',
            button_mask: St.ButtonMask.PRIMARY,
            can_focus: true,
        }, !isPinned);

        this.add_accessible_state(Atk.StateType.EXPANDABLE);

        this._isPinned = isPinned;
        this._isUserTabFolder = !isPinned;
        this._userTabId = opts.tabId || null;
        this._id = folderData.id;
        this._folderData = {
            id: folderData.id,
            name: folderData.name || (isPinned ? 'Pinned' : 'Folder'),
            apps: [...(folderData.apps || [])],
        };
        this._name = this._folderData.name;
        this._parentView = parentView;
        this._callbacks = opts;
        this._dialog = null;
        this._dragOutMonitor = null;
        this._dragOutTimeoutId = 0;

        this._folder = createFolderSettingsShim(this._folderData, isPinned ? null : (fid, newName) => {
            this._name = newName;
            if (this.icon?.label)
                this.icon.label.text = newName;
            this._callbacks.onRename?.(fid, newName);
        });

        this.icon = new IconGrid.BaseIcon(this._name, {
            createIcon: iconSize => this._createIcon(iconSize),
            setSizeManually: true,
        });
        this.set_child(this.icon);
        this.label_actor = this.icon.label;

        this.view = new VirtualFolderView(this._folder, this._folderData, parentView, {
            isPinned,
            tabId: this._userTabId,
            onMutated: (kind, fid, appId) => {
                if (!this.view.deletingFolder) {
                    this.visible = this.view.getAllItems().length > 0;
                    if (this.icon.iconSize > 0)
                        this.icon.update();
                    this.emit('apps-changed');
                }
                this._callbacks.onMutated?.(kind, fid, appId, this._folderData);
            },
        });
        this.syncFolder(this._folderData);
    }

    get id() {
        return this._id;
    }

    get name() {
        return this._name;
    }

    getAppIds() {
        return this.view.getAllItems().map(item => item.id);
    }

    _createIcon(iconSize) {
        return this.view.createFolderIcon(iconSize, this);
    }

    // Matches native FolderIcon.getDragActor() so dragging a folder never segfaults DND
    getDragActor() {
        const icon = new IconGrid.BaseIcon(this.name, {
            createIcon: iconSize => this._createIcon(iconSize),
            showLabel: this.icon.label !== null,
            setSizeManually: false,
        });
        icon.style_class = this.style_class;
        return icon;
    }

    getDragActorSource() {
        return this;
    }

    _canAccept(source) {
        if (this._isPinned || !(source instanceof AppDisplay.AppIcon))
            return false;
        return !this._folderData.apps.includes(source.id);
    }

    _setHoveringByDnd(hovering) {
        if (this._otherIconIsHovering === hovering)
            return;
        super._setHoveringByDnd(hovering);
        if (hovering)
            this.add_style_pseudo_class('drop');
        else
            this.remove_style_pseudo_class('drop');
    }

    _onDragMotion(dragEvent) {
        if (!this._canAccept(dragEvent.source))
            this._setHoveringByDnd(false);
        return super._onDragMotion(dragEvent);
    }

    acceptDrop(source) {
        if (this._isPinned || !super.acceptDrop(source))
            return false;
        this.view.addApp(source.app);
        return true;
    }

    syncFolder(folderData = null) {
        if (folderData) {
            this._folderData.name = folderData.name || (this._isPinned ? 'Pinned' : 'Folder');
            this._folderData.apps = [...(folderData.apps || [])];
            this._name = this._folderData.name;
            if (this.icon?.label && this.icon.label.text !== this._name)
                this.icon.label.text = this._name;
            this.view.syncFolderData(this._folderData);
        }
        this.view._redisplay();
        this.visible = this.view.getAllItems().length > 0;
        if (this.icon.iconSize > 0)
            this.icon.update();
    }

    _removeDragOutMonitor() {
        if (this._dragOutTimeoutId) {
            GLib.source_remove(this._dragOutTimeoutId);
            this._dragOutTimeoutId = 0;
        }
        if (this._dragOutMonitor) {
            DND.removeDragMonitor(this._dragOutMonitor);
            this._dragOutMonitor = null;
        }
    }

    _onDestroy() {
        this._removeDragOutMonitor();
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
        this._removeDragOutMonitor();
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

    _ensureFolderDialog() {
        if (this._dialog)
            return;

        this._dialog = new AppDisplay.AppFolderDialog(this, this._folder, this._parentView);
        if (this._isPinned && this._dialog._editButton) {
            this._dialog._editButton.visible = false;
            this._dialog._editButton.reactive = false;
        }
        this._parentView.addFolderDialog(this._dialog);
        this._dialog.connect('open-state-changed', (_popup, isOpen) => {
            const duration = FOLDER_DIALOG_ANIMATION_TIME / 2;
            this.ease({
                opacity: isOpen ? 0 : 255,
                duration,
                mode: isOpen ? Clutter.AnimationMode.EASE_OUT_QUAD : Clutter.AnimationMode.EASE_IN_QUAD,
                delay: isOpen ? 0 : FOLDER_DIALOG_ANIMATION_TIME - duration,
            });
            if (isOpen)
                this.add_accessible_state(Atk.StateType.EXPANDED);
            else
                this.remove_accessible_state(Atk.StateType.EXPANDED);

            if (this._isPinned)
                return;

            if (isOpen && !this._dragOutMonitor) {
                this._dragOutMonitor = {
                    dragMotion: dragEvent => {
                        if (dragEvent.source?._fagFromFolderId !== this._id)
                            return DND.DragMotionResult.CONTINUE;
                        const boxActor = this._dialog?._viewBox || this._dialog?.child;
                        if (!boxActor)
                            return DND.DragMotionResult.CONTINUE;
                        const [bx, by] = boxActor.get_transformed_position();
                        const [bw, bh] = boxActor.get_transformed_size();
                        const pad = 16;
                        const outside =
                            dragEvent.x < bx - pad || dragEvent.x > bx + bw + pad ||
                            dragEvent.y < by - pad || dragEvent.y > by + bh + pad;
                        if (outside) {
                            if (!this._dragOutTimeoutId) {
                                this._dragOutTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 220, () => {
                                    this._dragOutTimeoutId = 0;
                                    this._dialog?.popdown();
                                    return GLib.SOURCE_REMOVE;
                                });
                            }
                        } else if (this._dragOutTimeoutId) {
                            GLib.source_remove(this._dragOutTimeoutId);
                            this._dragOutTimeoutId = 0;
                        }
                        return DND.DragMotionResult.CONTINUE;
                    },
                };
                DND.addDragMonitor(this._dragOutMonitor);
            } else if (!isOpen) {
                this._removeDragOutMonitor();
            }
        });
    }
});

// Lightweight proxy icon for displaying real GNOME folders inside sectioned tabs
// without duplicating their FolderView trees.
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
        this._onOpen?.(this._nativeFolder, this);
    }
});

class InMemoryPageManager {
    constructor() {
        this._pages = [];
    }

    getAppPosition(appId) {
        for (let p = 0; p < this._pages.length; p++) {
            const pageData = this._pages[p];
            if (pageData && Object.prototype.hasOwnProperty.call(pageData, appId))
                return [p, pageData[appId].position];
        }
        return [-1, -1];
    }

    set pages(p) {
        this._pages = Array.isArray(p) ? p : [];
    }

    get pages() {
        return this._pages;
    }
}

// Real GNOME Shell AppDisplay subclass for horizontal custom tabs:
// inherits 100% native AppGrid, PageIndicators, nav arrows, DND animations,
// folder creation, and AppFolderDialog while storing state in user-custom-tabs JSON.
const UserTabAppDisplay = GObject.registerClass(
class UserTabAppDisplay extends AppDisplay.AppDisplay {
    _init(overlay) {
        this._overlay = overlay;
        this._tabData = null;
        this._savingInternal = false;
        this._sortRankMap = null;
        super._init();

        this._pageManager = new InMemoryPageManager();
        this._overviewHiddenId = -1; // never reset page on native Overview hide
        this.name = 'appDisplay';
        this.visible = false;
    }

    _ensureDefaultFolders() {
        // Never touch native org.gnome.desktop.app-folders
    }

    setTab(tab) {
        if (!tab) {
            this._tabData = null;
            return;
        }
        const prevTabId = this._tabData?.id;
        this._tabData = cloneUserTab(tab);

        const pages = [];
        if (Array.isArray(this._tabData.pages) && this._tabData.pages.length > 0) {
            for (const pageIds of this._tabData.pages) {
                if (!Array.isArray(pageIds))
                    continue;
                const pageData = {};
                pageIds.forEach((id, idx) => { pageData[id] = { position: idx }; });
                pages.push(pageData);
            }
        } else {
            const pageData = {};
            this._tabData.apps.forEach((id, idx) => { pageData[id] = { position: idx }; });
            pages.push(pageData);
        }
        this._pageManager.pages = pages;

        this._sortRankMap = null;
        if (this._tabData.sortOrder === 'recent' || this._tabData.sortOrder === 'frequent') {
            this._sortRankMap = new Map();
            const ids = this._tabData.sortOrder === 'recent'
                ? this._overlay._usageTracker.getMostRecentIds()
                : this._overlay._usageTracker.getFrequentIds();
            ids.forEach((id, idx) => this._sortRankMap.set(id, idx));
        }

        if (prevTabId && prevTabId !== this._tabData.id) {
            for (const item of [...this._items.values()]) {
                this._removeItem(item);
                item.destroy();
            }
            this._folderIcons = [];
        }

        this._redisplay();
    }

    _redisplay() {
        if (!this._tabData)
            return;
        super._redisplay();
    }

    _compareItems(a, b) {
        if (this._tabData?.sortOrder === 'az')
            return (a.name || '').localeCompare(b.name || '');
        if (this._sortRankMap) {
            const ra = this._sortRankMap.get(a.id) ?? 1e9;
            const rb = this._sortRankMap.get(b.id) ?? 1e9;
            if (ra !== rb)
                return ra - rb;
            return (a.name || '').localeCompare(b.name || '');
        }
        return super._compareItems(a, b);
    }

    _loadApps() {
        if (!this._tabData)
            return [];

        const appSys = Shell.AppSystem.get_default();
        const isManual = this._tabData.sortOrder === 'manual';
        const appIcons = [];
        const appsInsideFolders = new Set();
        this._folderIcons = [];
        this._appInfoList = [];

        if (isManual) {
            for (const folder of (this._tabData.folders || [])) {
                const validApps = folder.apps.filter(aid => appSys.lookup_app(aid) != null);
                if (validApps.length === 0)
                    continue;
                folder.apps = validApps;

                let icon = this._items.get(folder.id);
                if (!icon || !(icon instanceof VirtualFolderIcon)) {
                    icon?.destroy();
                    icon = new VirtualFolderIcon(folder, this, {
                        isPinned: false,
                        tabId: this._tabData.id,
                        onRename: (fid, newName) => {
                            const f = this._tabData?.folders?.find(x => x.id === fid);
                            if (f) {
                                f.name = newName;
                                this._persistTabNow();
                            }
                        },
                        onMutated: (kind, fid, appId, folderData) => {
                            if (!this._tabData || !applyFolderMutationToTab(this._tabData, kind, fid, appId, folderData.apps))
                                return;
                            this._redisplay();
                            this._savePages();
                        },
                    });
                } else {
                    icon.syncFolder(folder);
                }

                if (!icon.visible) {
                    icon.destroy();
                    continue;
                }
                appIcons.push(icon);
                this._folderIcons.push(icon);
                for (const aid of folder.apps)
                    appsInsideFolders.add(aid);
            }
        }

        const seen = new Set();
        const pushAppId = id => {
            if (seen.has(id) || appsInsideFolders.has(id))
                return;
            const app = appSys.lookup_app(id);
            if (!app)
                return;
            seen.add(id);
            const info = app.get_app_info?.();
            if (info)
                this._appInfoList.push(info);
            let icon = this._items.get(id);
            if (!icon || !(icon instanceof AppDisplay.AppIcon)) {
                icon = new AppDisplay.AppIcon(app, {
                    isDraggable: isManual || global.settings.is_writable('favorite-apps'),
                    expandTitleOnHover: true,
                });
            }
            appIcons.push(icon);
        };

        for (const id of (this._tabData.apps || [])) {
            if (id.startsWith('ufold-')) {
                if (!isManual) {
                    const folder = (this._tabData.folders || []).find(f => f.id === id);
                    if (folder)
                        folder.apps.forEach(pushAppId);
                }
            } else {
                pushAppId(id);
            }
        }

        if (this._placeholder)
            appIcons.push(this._placeholder);
        return appIcons;
    }

    _persistTabNow() {
        if (!this._tabData || this._savingInternal)
            return;
        this._savingInternal = true;
        try {
            this._overlay._saveUserCustomTab(cloneUserTab(this._tabData), { skipUserDisplayReload: true });
        } finally {
            this._savingInternal = false;
        }
    }

    _savePages() {
        if (!this._tabData || this._tabData.sortOrder !== 'manual')
            return;

        const pagesMap = [];
        const pagesArrays = [];
        const flatApps = [];
        for (let i = 0; i < this._grid.nPages; i++) {
            const pageItems = this._grid.getItemsAtPage(i).filter(c => c.visible && c !== this._placeholder);
            const pageData = {};
            const pageIds = [];
            pageItems.forEach((item, idx) => {
                pageData[item.id] = { position: idx };
                pageIds.push(item.id);
                flatApps.push(item.id);
            });
            if (pageIds.length > 0) {
                pagesMap.push(pageData);
                pagesArrays.push(pageIds);
            }
        }
        this._pageManager.pages = pagesMap;
        this._tabData.apps = flatApps;
        this._tabData.pages = pagesArrays;
        this._persistTabNow();
    }

    _onDragBegin(overview, source) {
        Object.getPrototypeOf(AppDisplay.AppDisplay.prototype)._onDragBegin.call(this, overview, source);
        if (source?._fagFromFolderId && source?._fagFromUserTabId === this._tabData?.id)
            this._ensurePlaceholder(source);
    }

    acceptDrop(source) {
        if (!this._tabData || this._tabData.sortOrder !== 'manual')
            return false;
        if (!Object.getPrototypeOf(AppDisplay.AppDisplay.prototype).acceptDrop.call(this, source))
            return false;

        this._savePages();
        if (source?._fagFromFolderId && source?._fagFromUserTabId === this._tabData.id) {
            const folderIcon = this._folderIcons.find(f => f.id === source._fagFromFolderId);
            folderIcon?.view?.removeApp(source.app);
        }
        this._currentDialog?.popdown();
        return true;
    }

    createFolder(apps) {
        if (!this._tabData || this._tabData.sortOrder !== 'manual' || !Array.isArray(apps) || apps.length < 2)
            return false;

        const targetItem = this._items.get(apps[0]);
        if (!targetItem)
            return false;

        let [folderPage, folderPosition] = this._grid.getItemPosition(targetItem);
        folderPosition -= apps.reduce((counter, appId) => {
            const it = this._items.get(appId);
            if (!it)
                return counter;
            const [page, pos] = this._grid.getItemPosition(it);
            return (page === folderPage && pos < folderPosition) ? counter + 1 : counter;
        }, 0);

        const appObjs = apps.map(id => this._items.get(id)?.app).filter(Boolean);
        const newFolderId = `ufold-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
        this._tabData.folders.push({ id: newFolderId, name: suggestFolderName(appObjs), apps: [...apps] });
        this._tabData.apps = this._tabData.apps.filter(id => !apps.includes(id));
        this._tabData.apps.push(newFolderId);

        this._redisplay();
        const folderItem = this._items.get(newFolderId);
        if (folderItem)
            this._moveItem(folderItem, Math.max(0, folderPage), Math.max(0, folderPosition));
        this._savePages();
        return true;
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
        this._visibleChildren = [];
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
        // Controlled via configure() so GNOME Search cannot override unified tile spacing.
    }

    columnsForWidth() {
        return this._columns;
    }

    vfunc_get_preferred_width() {
        const totalW = this._columns * this._cellSize + Math.max(0, this._columns - 1) * this._colSpacing;
        return [totalW, totalW];
    }

    vfunc_get_preferred_height(container) {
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
            return [minH + this._topPadding + this._bottomPadding, natH + this._topPadding + this._bottomPadding];
        }
        const rows = Math.ceil(count / this._columns);
        const totalH = this._topPadding + this._bottomPadding +
            rows * this._cellSize + Math.max(0, rows - 1) * this._rowSpacing;
        return [totalH, totalH];
    }

    vfunc_allocate(container, box) {
        const availW = box.get_width();
        const childBox = this._childBox;
        const children = this._visibleChildren;
        children.length = 0;
        for (let c = container.get_first_child(); c !== null; c = c.get_next_sibling()) {
            if (c.visible)
                children.push(c);
        }
        const visibleCount = children.length;
        if (visibleCount === 0)
            return;

        if (visibleCount === 1 && children[0].has_style_class_name?.('fag-empty-label')) {
            const [, natH] = children[0].get_preferred_height(availW);
            childBox.set_origin(0, this._topPadding);
            childBox.set_size(availW, Math.ceil(natH));
            children[0].allocate(childBox);
            return;
        }

        const cols = this._columns;
        const cell = this._cellSize;
        const hGap = this._colSpacing;
        const vGap = this._rowSpacing;
        const gridW = cols * cell + Math.max(0, cols - 1) * hGap;
        const leftOffset = Math.max(0, Math.floor((availW - gridW) / 2));

        for (let i = 0; i < visibleCount; i++) {
            const child = children[i];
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
        }
    }
});

export class FloatingAppGridOverlay {
    constructor(settings, onVisibilityChanged, onSuperPressed, sharedUsageTracker = null) {
        this._settings = settings;
        this._onVisibilityChanged = onVisibilityChanged;
        this._onSuperPressed = onSuperPressed;
        this._refreshSettingsCache();
        this._boxMetricsCache = null;
        this._gridMetricsCache = null;

        this._isOpen = false;
        this._grab = null;
        this._openedBySwipe = false;
        this._swipeDx = 0;
        this._swipeDy = 0;
        this._tabSwipeTracker = null;
        this._carouselAdj = null;
        this._swipe = null;
        this._vScrollActive = false;
        this._vScrollLastMs = 0;
        this._edgeHintDir = 0;
        this._edgeHintTimerId = 0;
        this._wheelCooldownUntilMs = 0;
        this._previewScrollView = null;
        this._previewSectionsBox = null;
        this._searchQuery = '';
        this._activeFilter = 'all';

        this._effectiveCols = 6;
        this._effectiveRows = 4;
        this._pinnedFolderTile = null;
        this._tabContextMenu = null;
        this._layoutIdleId = 0;
        this._cacheTrimTimeoutId = 0;
        this._indexDirty = true;
        this._layoutDirty = true;
        this._hasOpenedOnce = false;
        this._firstOpenSynced = false;
        this._measuredNativeMetrics = null;
        this._preserveScroll = false;
        this._skipNextUserDisplayReload = false;

        this._lastContainerStyle = '';
        this._lastGnomeContentStyle = '';
        this._lastSectionsBoxStyle = '';
        this._lastChildOrderKey = '';
        this._lastThemeKey = '';
        this._lastAppearanceFlags = '';
        this._lastPositionKey = '';

        this._appSystem = Shell.AppSystem.get_default();
        this._appFavorites = AppFavorites.getAppFavorites();
        this._interfaceSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.interface' });
        this._folderSettings = new Gio.Settings({ schema_id: 'org.gnome.desktop.app-folders' });
        this._ownsUsageTracker = !sharedUsageTracker;
        this._usageTracker = sharedUsageTracker || new AppUsageTracker();
        this._dataVersion = 1;
        this._lastVerticalRenderKey = '';

        this._appEntries = [];
        this._appEntriesAZ = [];
        this._appEntryById = new Map();
        this._userTabsCache = null;
        this._userTabsById = null;

        // Unified vertical view state (handles Search, Filters, Home, and Vertical Custom Tabs)
        this._tileCache = new Map(); // `${scope}:${appId}` -> AppDisplay.AppIcon
        this._customFolderProxies = new Map(); // folderId -> { tile, nativeFolder, sigTarget, sigId }
        this._userTabFolderCache = new Map(); // `${tabId}:${folderId}` -> VirtualFolderIcon
        this._previewTileCache = new Map(); // pooled preview-only tiles (reused across tab previews)
        this._previewRenderCounts = null;
        this._verticalGrids = [];
        this._verticalRows = [];
        this._verticalFlatTiles = [];
        this._verticalSelectedIndex = -1;
        this._dndDropTarget = null;

        // Paged AppDisplay state (both lazy-constructed on demand!)
        this._gridSelectedTile = null;
        this._gridSelectedIndex = -1;
        this._nativeAppDisplay = null;
        this._nativeViewLoadedId = 0;
        this._userTabAppDisplay = null;
        this._gnomeSearchResults = null;
        this._gnomeSearchWrapper = null;

        this._buildUI();
        this._connectSignals();
        this._applyLayout();
    }

    _connectSignals() {
        this._installedChangedId = this._appSystem.connect('installed-changed', () => {
            this._dataVersion += 1;
            this._invalidateSearchIndex();
            this._usageTracker.pruneDeletedApps(true);
            if (this._isOpen)
                this._syncActiveView();
        });

        this._favoritesChangedId = this._appFavorites.connect('changed', () => {
            this._dataVersion += 1;
            if (this._pinnedFolderTile && this._cfg.groupPinnedInFolder) {
                this._pinnedFolderTile.syncFolder();
                this._applyTileAppearance(
                    this._pinnedFolderTile,
                    this._cfg.showLabels,
                    this._cfg.showRunningDot
                );
            } else {
                this._syncPinnedFolderTile();
            }
            const pinnedProxy = this._customFolderProxies.get(PINNED_FOLDER_ID);
            if (pinnedProxy?.tile?.icon?.iconSize > 0)
                pinnedProxy.tile.icon.update();
            if (this._isOpen && this._searchQuery.length === 0) {
                const tab = this._getUserTab(this._activeFilter);
                if (this._activeFilter === 'pinned' || tab?.useSections)
                    this._syncActiveView();
            }
        });

        const onNativeOrderChanged = () => {
            this._dataVersion += 1;
            const tab = this._getUserTab(this._activeFilter);
            if (this._isOpen && this._searchQuery.length === 0 && tab?.useSections && tab.allMode === 'native')
                this._scheduleLayoutRefresh();
        };
        this._customFoldersChangedId = this._folderSettings.connect('changed::folder-children', onNativeOrderChanged);
        this._customLayoutChangedId = global.settings.connect('changed::app-picker-layout', onNativeOrderChanged);
        this._interfaceChangedId = this._interfaceSettings.connect('changed', () => this._syncOverviewThemeClasses());
        this._settingsChangedId = this._settings.connect('changed', (_s, key) => this._onSettingChanged(key));

        // Clip _backdrop to _container during item drags so outside drops reach Ubuntu Dock
        this._dragBeginId = Main.overview.connect('item-drag-begin', () => {
            if (this._isOpen && this._backdrop && this._container) {
                this._backdrop.set_clip(
                    this._container.x,
                    this._container.y,
                    this._container.width,
                    this._container.height
                );
            }
        });
        const restoreBackdropClip = () => {
            this._backdrop?.remove_clip();
            this._setDndDropTarget(null);
        };
        this._dragEndId = Main.overview.connect('item-drag-end', restoreBackdropClip);
        this._dragCancelId = Main.overview.connect('item-drag-cancelled', restoreBackdropClip);
    }

    _refreshSettingsCache() {
        const s = this._settings;
        if (!s)
            return;
        this._cfg = {
            showLabels: s.get_boolean('show-app-labels'),
            showRunningDot: s.get_boolean('show-running-indicator'),
            iconSize: s.get_int('icon-size'),
            tileSpacing: s.get_int('tile-spacing'),
            showSearch: s.get_boolean('show-search-bar'),
            showFilterPills: s.get_boolean('show-filter-pills'),
            groupPinnedInFolder: s.get_boolean('group-pinned-in-folder'),
            boxPadding: s.get_int('box-padding'),
            boxWidthPercent: s.get_int('box-width-percent'),
            boxHeightPercent: s.get_int('box-height-percent'),
            gridColumns: s.get_int('grid-columns'),
            cornerRadius: s.get_int('corner-radius'),
            launchFirstOnEnter: s.get_boolean('launch-first-on-enter'),
            closeOnClickOutside: s.get_boolean('close-on-click-outside'),
            closeOnLaunch: s.get_boolean('close-on-launch'),
            autoFocusSearch: s.get_boolean('auto-focus-search'),
            rememberLastFilter: s.get_boolean('remember-last-filter'),
            searchDescriptions: s.get_boolean('search-descriptions'),
            searchMode: s.get_string('search-mode') || 'apps',
            searchBarPosition: s.get_string('search-bar-position'),
            animationStyle: s.get_string('animation-style'),
            animationDuration: s.get_int('animation-duration'),
            horizontalAlignment: s.get_string('horizontal-alignment'),
            verticalAlignment: s.get_string('vertical-alignment'),
            offsetX: s.get_int('offset-x'),
            offsetY: s.get_int('offset-y'),
            tabScrollInputs: s.get_strv('tab-scroll-inputs') || [],
            tabSwitchLoop: s.get_boolean('tab-switch-loop'),
            searchPlaceholder: s.get_string('search-placeholder'),
        };
        this._boxMetricsCache = null;
        this._gridMetricsCache = null;
    }

    _onSettingChanged(key) {
        if (!this._settings || !this._container)
            return;
        this._refreshSettingsCache();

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
            this._applyGridAppearance({ labelsOnly: true });
            return;
        }
        if (key === 'filter-tab-order' || key === 'enabled-filter-tabs' ||
            key === 'default-filter-tab' || key === 'user-custom-tabs') {
            if (key === 'user-custom-tabs') {
                this._dataVersion += 1;
                this._userTabsCache = null;
                this._userTabsById = null;
                this._pruneOrphanFolderCache();
            }
            this._rebuildFilterBar();
            const enabled = getEnabledFilterIds(this._settings, this._getUserTabs());
            if (!enabled.includes(this._activeFilter) && this._cfg.showFilterPills) {
                this._activeFilter = getDefaultFilterTab(this._settings, this._getUserTabs());
                this._updateFilterButtonStyles();
                if (this._isOpen)
                    this._syncActiveView();
            } else if (key === 'user-custom-tabs' && this._isOpen &&
                       this._searchQuery.length === 0 && this._getUserTab(this._activeFilter)) {
                if (this._skipNextUserDisplayReload) {
                    this._skipNextUserDisplayReload = false;
                    return;
                }
                this._syncActiveView();
            }
            return;
        }
        if (key === 'auto-focus-search' || key === 'search-descriptions' ||
            key === 'launch-first-on-enter' || key === 'animation-style' ||
            key === 'animation-duration' || key === 'close-on-click-outside' ||
            key === 'close-on-launch' || key === 'remember-last-filter' ||
            key.startsWith('tab-') || key.startsWith('intercept-') || key.startsWith('super-'))
            return;

        if (!this._isOpen) {
            this._layoutDirty = true;
            return;
        }
        this._scheduleLayoutRefresh();
    }

    _scheduleLayoutRefresh() {
        if (this._layoutIdleId)
            return;
        this._layoutIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._layoutIdleId = 0;
            this._applyLayout();
            return GLib.SOURCE_REMOVE;
        });
    }

    get isOpen() {
        return this._isOpen;
    }

    get hasOpenFolderDialog() {
        return Boolean(
            this._nativeAppDisplay?._currentDialog?._isOpen ||
            this._userTabAppDisplay?._currentDialog?._isOpen
        );
    }

    isSearchActivation() {
        if (!this._gnomeSearchWrapper?.visible)
            return false;
        const focus = global.stage.get_key_focus();
        if (focus && this._gnomeSearchWrapper.contains(focus))
            return true;
        const [x, y] = global.get_pointer();
        const [wx, wy] = this._gnomeSearchWrapper.get_transformed_position();
        const [ww, wh] = this._gnomeSearchWrapper.get_transformed_size();
        return x >= wx && x <= wx + ww && y >= wy && y <= wy + wh;
    }

    _getUserTabs() {
        if (this._userTabsCache)
            return this._userTabsCache;
        const tabs = loadUserTabs(this._settings);
        const byId = new Map();
        for (const t of tabs)
            byId.set(t.id, t);
        this._userTabsCache = tabs;
        this._userTabsById = byId;
        return tabs;
    }

    _getUserTab(id) {
        if (!id)
            return null;
        if (!this._userTabsById)
            this._getUserTabs();
        return this._userTabsById?.get(id) || null;
    }

    _saveUserCustomTab(updatedTab, { preserveScroll = false, skipUserDisplayReload = false } = {}) {
        const tabs = this._getUserTabs();
        const found = tabs.some(t => t.id === updatedTab.id);
        const next = found
            ? tabs.map(t => (t.id === updatedTab.id ? updatedTab : t))
            : [...tabs, updatedTab];
        if (preserveScroll)
            this._preserveScroll = true;
        if (skipUserDisplayReload)
            this._skipNextUserDisplayReload = true;
        this._userTabsCache = null;
        this._userTabsById = null;
        saveUserTabs(this._settings, next);
    }

    _pruneOrphanFolderCache() {
        const valid = new Set();
        for (const tab of this._getUserTabs()) {
            for (const f of (tab.folders || []))
                valid.add(`${tab.id}:${f.id}`);
        }
        for (const [key, tile] of this._userTabFolderCache.entries()) {
            if (!valid.has(key)) {
                tile.destroy();
                this._userTabFolderCache.delete(key);
            }
        }
    }

    _invalidateSearchIndex() {
        this._indexDirty = true;
        this._lastVerticalRenderKey = '';
        this._appEntries = [];
        this._appEntriesAZ = [];
        this._appEntryById.clear();
        this._clearVerticalContainers();
        for (const tile of this._tileCache.values())
            tile.destroy();
        this._tileCache.clear();
        this._destroyPreviewTiles();
        if (!this.hasOpenFolderDialog)
            this._clearCustomFolderProxies();
    }

    _destroyGnomeSearchResults() {
        if (this._gnomeSearchWrapper) {
            try {
                global.focus_manager.remove_group(this._gnomeSearchWrapper);
            } catch (_e) {
                // ignore
            }
            this._gnomeSearchWrapper.get_parent()?.remove_child(this._gnomeSearchWrapper);
            this._gnomeSearchWrapper.destroy();
            this._gnomeSearchWrapper = null;
        }
        if (this._gnomeSearchResults) {
            this._gnomeSearchResults._scrollView = null;
            this._gnomeSearchResults.destroy();
            this._gnomeSearchResults = null;
        }
        this._lastGnomeContentStyle = '';
    }

    _trimIdleTileCache() {
        if (this._isOpen)
            return;
        this._lastVerticalRenderKey = '';
        this._clearVerticalContainers();
        for (const tile of this._tileCache.values())
            tile.destroy();
        this._tileCache.clear();
        if (!this.hasOpenFolderDialog) {
            this._clearCustomFolderProxies();
            for (const tile of this._userTabFolderCache.values())
                tile.destroy();
            this._userTabFolderCache.clear();
        }
        // Reclaim GNOME Search providers (Files, Calculator, Settings, Characters) after idle
        if (this._gnomeSearchResults && this._searchQuery.length === 0)
            this._destroyGnomeSearchResults();
        this._destroyPreviewTiles();
        if (this._previewScrollView) {
            this._previewScrollView.destroy();
            this._previewScrollView = null;
            this._previewSectionsBox = null;
        }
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
                id = appInfo?.get_id?.();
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
            let kw = '';
            try {
                const kwList = appInfo.get_keywords?.();
                if (Array.isArray(kwList))
                    kw = kwList.join(' ');
            } catch (_e) {
                // optional
            }
            const entry = {
                app,
                id,
                nameLower: name.toLowerCase(),
                descLower: desc.toLowerCase(),
                kwLower: kw.toLowerCase(),
            };
            this._appEntries.push(entry);
            this._appEntryById.set(id, entry);
        }
        this._appEntriesAZ = [...this._appEntries].sort((a, b) => a.nameLower.localeCompare(b.nameLower));
    }

    // ══════════════════════════════════════════════════════════════════
    // Theme & Shared AppDisplay Helpers (100% shared: All Apps + Horizontal Tabs)
    // ══════════════════════════════════════════════════════════════════

    _isDarkMode() {
        try {
            const scheme = this._interfaceSettings.get_string('color-scheme');
            if (scheme === 'prefer-dark')
                return true;
            if (scheme === 'prefer-light')
                return false;
            return (this._interfaceSettings.get_string('gtk-theme') || '').toLowerCase().endsWith('-dark');
        } catch (_e) {
            return true;
        }
    }

    _isBmsActive() {
        const overviewActor = Main.overview?._overview;
        if (overviewActor && BMS_OVERVIEW_CLASSES.some(c => overviewActor.has_style_class_name(c)))
            return true;
        return Boolean(Main.uiGroup && BMS_POPUP_CLASSES.some(c => Main.uiGroup.has_style_class_name(c)));
    }

    _styleFolderDialogForTheme(dialog) {
        if (!dialog)
            return;
        const isDark = this._isDarkMode();
        const isBms = this._isBmsActive();
        dialog.remove_style_class_name('fag-folder-dialog-light');
        dialog.remove_style_class_name('fag-folder-dialog-no-bms');
        if (!isDark && !dialog._bms_appfolder_pipeline) {
            dialog.add_style_class_name('fag-folder-dialog-light');
            if (!isBms)
                dialog.add_style_class_name('fag-folder-dialog-no-bms');
        }
    }

    _syncOverviewThemeClasses() {
        if (!this._container)
            return;

        const isDark = this._isDarkMode();
        const isBms = this._isBmsActive();
        const overviewActor = Main.overview?._overview;
        const activeBmsClasses = (isDark && isBms && overviewActor)
            ? BMS_OVERVIEW_CLASSES.filter(cls => overviewActor.has_style_class_name(cls))
            : [];
        const themeKey = `${isDark}:${isBms}:${activeBmsClasses.join(',')}`;

        if (themeKey !== this._lastThemeKey) {
            this._lastThemeKey = themeKey;
            this._container.remove_style_class_name(isDark ? 'fag-light' : 'fag-dark');
            this._container.add_style_class_name(isDark ? 'fag-dark' : 'fag-light');
            this._container.remove_style_class_name(isBms ? 'fag-no-bms' : 'fag-bms');
            this._container.add_style_class_name(isBms ? 'fag-bms' : 'fag-no-bms');
            for (const cls of BMS_OVERVIEW_CLASSES) {
                if (activeBmsClasses.includes(cls))
                    this._container.add_style_class_name(cls);
                else
                    this._container.remove_style_class_name(cls);
            }
        }

        this._styleFolderDialogForTheme(this._nativeAppDisplay?._currentDialog);
        this._styleFolderDialogForTheme(this._userTabAppDisplay?._currentDialog);
    }

    _applyBmsAppFolderBlur(dialog) {
        if (!dialog)
            return;
        const bmsFolderBlur = global.blur_my_shell?._appfolder_blur;
        if (!bmsFolderBlur?.enabled || bmsFolderBlur.dialogs?.has(dialog))
            return;

        try {
            if (typeof bmsFolderBlur.blur_dialog === 'function') {
                bmsFolderBlur.blur_dialog(dialog);
            } else if (typeof bmsFolderBlur.blur_appfolders === 'function' &&
                       typeof bmsFolderBlur.get_app_display === 'function') {
                const origGetAppDisplay = bmsFolderBlur.get_app_display;
                bmsFolderBlur.get_app_display = () => ({
                    _folderIcons: [{ _ensureFolderDialog() {}, _dialog: dialog }],
                });
                try {
                    bmsFolderBlur.blur_appfolders();
                } finally {
                    bmsFolderBlur.get_app_display = origGetAppDisplay;
                }
            }
        } catch (e) {
            logError(e, 'FloatingAppGrid: failed to apply Blur my Shell AppFoldersBlur');
        }
    }

    _attachFolderDialogHandler(display) {
        const overlay = this;
        display.addFolderDialog = function (dialog) {
            dialog.add_style_class_name('fag-folder-dialog');
            Main.uiGroup.add_child(dialog);
            overlay._applyBmsAppFolderBlur(dialog);
            overlay._styleFolderDialogForTheme(dialog);

            dialog.connect('open-state-changed', (_o, isOpen) => {
                this._currentDialog?.disconnectObject(this);
                this._currentDialog = null;
                if (isOpen) {
                    this._currentDialog = dialog;
                    overlay._applyBmsAppFolderBlur(dialog);
                    Main.uiGroup.set_child_above_sibling(dialog, overlay._backdrop);
                    const backdropActor = dialog._bms_appfolder_backdrop_pipeline?.actor;
                    if (backdropActor && backdropActor.get_parent() === Main.uiGroup)
                        Main.uiGroup.set_child_below_sibling(backdropActor, dialog);
                    this._currentDialog.connectObject('destroy', () => {
                        this._currentDialog = null;
                        if (overlay._tabSwipeTracker)
                            overlay._tabSwipeTracker.enabled = overlay._isOpen && !overlay.hasOpenFolderDialog;
                    }, this);
                }
                this._displayingDialog = isOpen;
                if (overlay._tabSwipeTracker)
                    overlay._tabSwipeTracker.enabled = overlay._isOpen && !isOpen;
            });
        };
    }

    // Float PageIndicators inside _contentBin wrapped in a bottom-center St.Bin so
    // showing/hiding dots NEVER shifts grid spacing and NEVER stretches dots to the middle.
    _floatPageIndicators(display) {
        const indicators = display?._pageIndicators;
        if (!indicators)
            return null;
        indicators.get_parent()?.remove_child(indicators);
        indicators.set({
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.END,
            x_expand: false,
            y_expand: false,
            visible: true,
        });
        const indBin = new St.Bin({
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.END,
            x_expand: true,
            y_expand: true,
            reactive: false,
            visible: false,
            style: 'padding-bottom: 6px;',
            child: indicators,
        });
        this._contentBin.add_child(indBin);

        const origSetNPages = indicators.setNPages.bind(indicators);
        indicators.setNPages = nPages => {
            origSetNPages(nPages);
            indicators.visible = true;
            indBin.visible = Boolean(display.visible && indicators._nPages > 1);
            if (indBin.visible && indBin.get_parent() === this._contentBin)
                this._contentBin.set_child_above_sibling(indBin, null);
        };
        display._fagIndicatorsBin = indBin;
        return indBin;
    }

    _syncDisplayIndicators(display) {
        const ind = display?._pageIndicators;
        const bin = display?._fagIndicatorsBin;
        if (!ind || !bin)
            return;
        ind.visible = true;
        bin.visible = Boolean(display.visible && ind._nPages > 1);
        if (bin.visible && bin.get_parent() === this._contentBin)
            this._contentBin.set_child_above_sibling(bin, null);
    }

    // Single source of truth for AppDisplay grid layout, spacing, icon size, labels, & running dot
    // used identically by BOTH All Apps (_nativeAppDisplay) and Horizontal Custom Tabs (_userTabAppDisplay).
    _configureAppDisplayGrid(display, { cols, rows, iconSize, spacing, showLabels, showRunningDot }, redisplayOnDimChange = true) {
        const grid = display?._grid;
        const layout = grid?.layoutManager;
        if (!grid || !layout)
            return;

        const dimChanged = layout._fixedCols !== cols || layout._fixedRows !== rows;
        layout._fixedCols = cols;
        layout._fixedRows = rows;
        layout.columns_per_page = cols;
        layout.rows_per_page = rows;
        layout.pageHalign = Clutter.ActorAlign.CENTER;

        const gridStyle =
            `row-spacing: ${spacing}px; column-spacing: ${spacing}px; ` +
            `max-row-spacing: ${spacing}px; max-column-spacing: ${spacing}px;`;
        if (grid._fagLastGridStyle !== gridStyle) {
            grid._fagLastGridStyle = gridStyle;
            grid.set_style(gridStyle);
        }

        const sizeChanged = layout.fixedIconSize !== iconSize;
        layout.fixedIconSize = iconSize;

        if (dimChanged || sizeChanged) {
            layout._pageWidth = 0;
            layout._pageHeight = 0;
            if (dimChanged && redisplayOnDimChange && typeof display._redisplay === 'function')
                display._redisplay();
            grid.queue_relayout();
        }

        const tileFlagKey = `${showLabels}:${showRunningDot}`;
        if (grid._fagLastTileFlags !== tileFlagKey || dimChanged || sizeChanged) {
            grid._fagLastTileFlags = tileFlagKey;
            for (let child = grid.get_first_child(); child !== null; child = child.get_next_sibling())
                this._applyTileAppearance(child, showLabels, showRunningDot);
        }
    }

    _applyTileAppearance(tile, showLabels, showRunningDot) {
        if (!tile)
            return;
        const flagKey = `${showLabels ? 1 : 0}${showRunningDot ? 1 : 0}`;
        if (tile._fagLastAppearance !== flagKey) {
            tile._fagLastAppearance = flagKey;
            tile.add_style_class_name?.('fag-tile');
            if (tile.icon?.label)
                tile.icon.label.visible = showLabels;
            if (tile._dot)
                tile._dot.opacity = showRunningDot ? 255 : 0;
        }
        if (tile.view?._grid) {
            for (const sub of tile.view._grid.get_children()) {
                if (sub._fagLastAppearance === flagKey)
                    continue;
                sub._fagLastAppearance = flagKey;
                sub.add_style_class_name?.('fag-tile');
                if (sub.icon?.label)
                    sub.icon.label.visible = showLabels;
                if (sub._dot)
                    sub._dot.opacity = showRunningDot ? 255 : 0;
            }
        }
    }

    // ══════════════════════════════════════════════════════════════════
    // UI Construction
    // ══════════════════════════════════════════════════════════════════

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
                if (mx < tx || mx > tx + tw || my < ty || my > ty + th) {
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
            if (x < cx || x > cx + cw || y < cy || y > cy + ch) {
                if (this._cfg.closeOnClickOutside) {
                    this.close(false);
                    return Clutter.EVENT_STOP;
                }
                return Clutter.EVENT_PROPAGATE;
            }

            this._clearGridSelection();
            this._clearVerticalSelection();
            if (this._searchEntry.visible) {
                const [sx, sy] = this._searchEntry.get_transformed_position();
                const [sw, sh] = this._searchEntry.get_transformed_size();
                const insideSearch = x >= sx && x <= sx + sw && y >= sy && y <= sy + sh;
                if (!insideSearch && global.stage.get_key_focus() === this._searchEntry.clutter_text)
                    this._container.grab_key_focus();
            }
            return Clutter.EVENT_PROPAGATE;
        });

        this._backdrop.connect('key-press-event', (_actor, event) => this._onKeyPress(event));

        // 3-finger swipe down closes ONLY when opened by 3-finger swipe on Overview
        this._backdrop.connect('event::touchpad', (_actor, event) => {
            if (!this._isOpen || !this._openedBySwipe || this.hasOpenFolderDialog ||
                event.type() !== Clutter.EventType.TOUCHPAD_SWIPE ||
                event.get_touchpad_gesture_finger_count() !== 3)
                return Clutter.EVENT_PROPAGATE;
            if (event.get_gesture_phase() !== Clutter.TouchpadGesturePhase.UPDATE) {
                this._swipeDx = 0;
                this._swipeDy = 0;
                return Clutter.EVENT_PROPAGATE;
            }
            const [dx, dy] = event.get_gesture_motion_delta_unaccelerated();
            this._swipeDx += dx;
            this._swipeDy += dy;
            if (this._swipeDy > 42 && Math.abs(this._swipeDy) > Math.abs(this._swipeDx) * 1.35) {
                this._swipeDx = 0;
                this._swipeDy = 0;
                this.close(false);
                return Clutter.EVENT_STOP;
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
        this._setupTabSwipeTracker();
        this._backdrop.add_child(this._container);

        // Compact centered native search entry
        this._searchIcon = new St.Icon({
            icon_name: 'edit-find-symbolic',
            style_class: 'fag-search-icon',
        });
        this._clearBtn = new St.Button({
            style_class: 'fag-clear-btn',
            visible: false,
            child: new St.Icon({ icon_name: 'edit-clear-symbolic', icon_size: 14 }),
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

        // Capture arrows, Tab/Shift+Tab before Clutter.Text moves cursor
        this._searchEntry.clutter_text.connect('captured-event', (_actor, event) => {
            if (event.type() !== Clutter.EventType.KEY_PRESS)
                return Clutter.EVENT_PROPAGATE;
            const sym = event.get_key_symbol();

            if (this._isUsingGnomeSearch() && this._gnomeSearchResults) {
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
                return Clutter.EVENT_PROPAGATE;
            }

            if (this._handleTabSwitchKey(sym, event.get_state()))
                return Clutter.EVENT_STOP;

            const activePaged = this._getActivePagedDisplay();
            if (activePaged) {
                if (this._handleGridNavigationKey(sym, activePaged)) {
                    this._container.grab_key_focus();
                    return Clutter.EVENT_STOP;
                }
            } else if (this._handleVerticalNavigationKey(sym)) {
                if (this._searchQuery.length === 0)
                    this._container.grab_key_focus();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        this._searchEntry.clutter_text.connect('text-changed', () => {
            const text = this._searchEntry.get_text() || '';
            this._searchQuery = text.trim().toLowerCase();
            this._clearBtn.visible = text.length > 0;
            if (this._searchQuery.length > 0) {
                this._setEdgeHint(0);
                this._finishSwipe(false);
            }
            this._syncActiveView();
        });

        this._searchEntry.clutter_text.connect('activate', () => {
            if (!this._cfg.launchFirstOnEnter)
                return;
            if (this._isUsingGnomeSearch() && this._gnomeSearchResults) {
                const defId = this._gnomeSearchResults._defaultResult?.metaInfo?.id;
                if (defId && this._appEntryById.has(defId))
                    this._usageTracker?.recordLaunch(defId);
                this._gnomeSearchResults.activateDefault();
            } else if (this._verticalFlatTiles.length > 0) {
                const idx = this._verticalSelectedIndex >= 0 ? this._verticalSelectedIndex : 0;
                this._activateTile(this._verticalFlatTiles[idx]);
            }
        });

        // Filter Bar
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
        this._contentBin.set_pivot_point(0.5, 0.5);

        // 1. Native GNOME Shell AppDisplay is constructed lazily via _ensureNativeAppDisplay()
        //    so users whose default tab is A-Z, Recent, Frequent, Pinned, or a Custom Tab
        //    pay ZERO AppDisplay RAM/startup cost until All Apps or Native Home is actually viewed.

        // 2. ONE shared smooth-scrolling viewport for ALL vertical views
        //    (Apps-Only Search, GNOME Search, Built-in Filters, Home, Vertical Custom Tabs)
        this._sectionsBox = new St.BoxLayout({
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
        this._sharedScrollContent.add_child(this._sectionsBox);

        this._sharedScrollView = new St.ScrollView({
            visible: false,
            x_expand: true,
            y_expand: true,
            child: this._sharedScrollContent,
        });
        this._configureSmoothScrollView(this._sharedScrollView, this._sharedScrollContent);

        this._emptyLabel = new St.Label({
            style_class: 'fag-empty-label',
            x_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
        });

        // Reusable pill for both the gap label between sliding tabs and the 3s multi-page edge hint
        this._tabPill = new St.Label({
            style_class: 'fag-filter-pill fag-filter-pill-active',
            reactive: false,
            visible: false,
            x_expand: false,
            y_expand: false,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._contentBin.add_child(this._sharedScrollView);
        this._contentBin.add_child(this._tabPill);
        this._container.add_child(this._searchEntry);
        this._container.add_child(this._contentBin);
        Main.uiGroup.add_child(this._backdrop);
    }

    _createManagedAppDisplay(factory) {
        // Capture anonymous signal IDs that AppDisplay._init() connects to singletons
        // so teardown disconnects them instead of leaking across lock/unlock cycles.
        const origConnect = this._appSystem.connect;
        const sysIds = [];
        this._appSystem.connect = function (sig, cb) {
            const id = origConnect.call(this, sig, cb);
            sysIds.push(id);
            return id;
        };
        let display;
        try {
            display = factory();
        } finally {
            this._appSystem.connect = origConnect;
        }
        display._fagAppSystemIds = sysIds;
        return display;
    }

    _destroyManagedAppDisplay(display) {
        if (!display)
            return;
        if (display._overviewHiddenId > 0) {
            try {
                Main.overview.disconnect(display._overviewHiddenId);
            } catch (_e) {
                // ignore
            }
        }
        display._overviewHiddenId = -1;
        for (const id of display._fagAppSystemIds || []) {
            try {
                this._appSystem?.disconnect(id);
            } catch (_e) {
                // ignore
            }
        }
        display._fagAppSystemIds = [];
        try {
            display._folderSettings?.run_dispose?.();
        } catch (_e) {
            // ignore
        }
        display.destroy();
    }

    _ensureNativeAppDisplay() {
        if (this._nativeAppDisplay)
            return this._nativeAppDisplay;

        const display = this._createManagedAppDisplay(() => new AppDisplay.AppDisplay());
        display.name = 'appDisplay';
        display.x_expand = true;
        display.y_expand = true;
        display.visible = false;
        // Let our unified _tabSwipeTracker drive both page flips and tab carousels without conflict
        if (display._swipeTracker) {
            display._swipeTracker.enabled = false;
            display._swipeTracker.destroy();
            display._swipeTracker = { enabled: false, destroy() {} };
        }
        this._attachFolderDialogHandler(display);
        this._contentBin.add_child(display);
        this._floatPageIndicators(display);

        this._nativeViewLoadedId = display.connect('view-loaded', () => {
            const tab = this._getUserTab(this._activeFilter);
            if (this._isOpen && this._searchQuery.length === 0 && tab?.useSections && tab.allMode === 'native') {
                this._lastVerticalRenderKey = '';
                this._renderActiveVerticalView({ preserveScroll: true });
            }
        });

        display._grid?.connect('child-added', (_grid, child) => {
            this._applyTileAppearance(
                child,
                this._cfg.showLabels,
                this._cfg.showRunningDot
            );
        });

        if (typeof display._redisplay === 'function') {
            const origRedisplay = display._redisplay.bind(display);
            display._redisplay = () => {
                this._detachPinnedFolderTile();
                origRedisplay();
                this._syncPinnedFolderTile();
            };
        }
        if (typeof display._savePages === 'function') {
            const origSavePages = display._savePages.bind(display);
            display._savePages = () => {
                const hadPinned = Boolean(this._pinnedFolderTile?.get_parent());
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

        this._nativeAppDisplay = display;
        this._configureAppDisplayGrid(display, {
            cols: this._effectiveCols,
            rows: this._effectiveRows,
            iconSize: this._cfg.iconSize,
            spacing: this._cfg.tileSpacing,
            showLabels: this._cfg.showLabels,
            showRunningDot: this._cfg.showRunningDot,
        });
        if (this._cfg.groupPinnedInFolder)
            this._syncPinnedFolderTile();
        this._syncContainerPadding();
        return display;
    }

    _ensureUserTabAppDisplay() {
        if (this._userTabAppDisplay)
            return this._userTabAppDisplay;

        const display = this._createManagedAppDisplay(() => new UserTabAppDisplay(this));
        display.x_expand = true;
        display.y_expand = true;
        if (display._swipeTracker) {
            display._swipeTracker.enabled = false;
            display._swipeTracker.destroy();
            display._swipeTracker = { enabled: false, destroy() {} };
        }
        this._attachFolderDialogHandler(display);
        this._contentBin.add_child(display);
        this._floatPageIndicators(display);

        display._grid?.connect('child-added', (_grid, child) => {
            const tab = display._tabData;
            this._applyTileAppearance(
                child,
                tab?.overrideStyle ? tab.showLabels : this._cfg.showLabels,
                tab?.overrideStyle ? tab.showRunningDot : this._cfg.showRunningDot
            );
        });

        this._userTabAppDisplay = display;
        return display;
    }

    _getActivePagedDisplay() {
        if (this._nativeAppDisplay?.visible)
            return this._nativeAppDisplay;
        if (this._userTabAppDisplay?.visible)
            return this._userTabAppDisplay;
        return null;
    }

    // ══════════════════════════════════════════════════════════════════
    // Layout, Sizing, & Open/Close Lifecycle
    // ══════════════════════════════════════════════════════════════════

    _computeBoxMetrics() {
        const monitor = Main.layoutManager.currentMonitor || Main.layoutManager.primaryMonitor;
        if (!monitor)
            return null;

        const c = this._cfg;
        const cacheKey = `${monitor.x},${monitor.y},${monitor.width},${monitor.height}|` +
            `${c.boxWidthPercent},${c.boxHeightPercent},${c.boxPadding},${c.gridColumns},` +
            `${c.iconSize},${c.tileSpacing},${c.showSearch},${c.showFilterPills}`;
        if (this._boxMetricsCache?.key === cacheKey)
            return this._boxMetricsCache.value;

        const widthPct = c.boxWidthPercent;
        const heightPct = c.boxHeightPercent;
        const padding = c.boxPadding;
        const requestedCols = c.gridColumns;
        const iconSize = c.iconSize;
        const spacing = c.tileSpacing;
        const showSearch = c.showSearch;
        const showFilterBar = c.showFilterPills;

        const margin = 28;
        const boxW = Math.min(Math.max(420, monitor.width - margin * 2), Math.max(420, Math.round(monitor.width * (widthPct / 100))));
        const boxH = Math.min(Math.max(320, monitor.height - margin * 2), Math.max(320, Math.round(monitor.height * (heightPct / 100))));

        const usableW = Math.max(240, boxW - padding * 2 - 72);
        const minTileW = Math.max(88, iconSize + 36);
        const effectiveCols = Math.min(requestedCols, Math.max(2, Math.min(10, Math.floor((usableW + spacing) / (minTileW + spacing)))));

        const searchReserve = (showSearch ? 46 : 0) + (showFilterBar ? 34 : 0);
        const minTileH = Math.max(92, iconSize + 44);
        const usableH = Math.max(180, boxH - padding * 2 - searchReserve - 24);
        const effectiveRows = Math.max(2, Math.min(6, Math.floor((usableH + spacing) / (minTileH + spacing))));

        const value = { monitor, boxW, boxH, padding, effectiveCols, effectiveRows };
        this._boxMetricsCache = { key: cacheKey, value };
        return value;
    }

    _applyGridAppearance({ labelsOnly = false } = {}) {
        const iconSize = this._cfg.iconSize;
        const spacing = this._cfg.tileSpacing;
        const showLabels = this._cfg.showLabels;
        const showRunningDot = this._cfg.showRunningDot;

        const flagsKey = `${showLabels}:${showRunningDot}`;
        if (flagsKey !== this._lastAppearanceFlags) {
            this._lastAppearanceFlags = flagsKey;
            if (showLabels)
                this._container.remove_style_class_name('fag-hide-labels');
            else
                this._container.add_style_class_name('fag-hide-labels');
            if (showRunningDot)
                this._container.remove_style_class_name('fag-hide-running-dot');
            else
                this._container.add_style_class_name('fag-hide-running-dot');
        }

        if (this._nativeAppDisplay) {
            this._configureAppDisplayGrid(this._nativeAppDisplay, {
                cols: this._effectiveCols,
                rows: this._effectiveRows,
                iconSize,
                spacing,
                showLabels,
                showRunningDot,
            });
        }

        if (this._pinnedFolderTile) {
            if (this._pinnedFolderTile.icon && this._pinnedFolderTile.icon.iconSize !== iconSize)
                this._pinnedFolderTile.icon.setIconSize?.(iconSize);
            this._applyTileAppearance(this._pinnedFolderTile, showLabels, showRunningDot);
        }

        const activeTab = this._searchQuery.length === 0 ? this._getUserTab(this._activeFilter) : null;
        if (this._isOpen) {
            this._syncGnomeSearchAppearance();
            if (activeTab && !activeTab.useSections && activeTab.scrollMode === 'horizontal')
                this._syncUserTabAppDisplay(activeTab);
            else if (labelsOnly) {
                const tabFlags = activeTab
                    ? this._computeTabMetrics(activeTab)
                    : { showLabels, showRunningDot };
                for (const tile of this._verticalFlatTiles)
                    this._applyTileAppearance(tile, tabFlags.showLabels, tabFlags.showRunningDot);
            } else if (this._sharedScrollView.visible && !this._isUsingGnomeSearch()) {
                this._renderActiveVerticalView({ preserveScroll: true });
            }
        }
    }

    _applyLayout() {
        if (!this._settings || !this._container)
            return;
        this._layoutDirty = false;
        this._dataVersion += 1;
        this._syncOverviewThemeClasses();

        const showSearch = this._cfg.showSearch;
        const showFilterBar = this._cfg.showFilterPills;
        const searchPos = this._cfg.searchBarPosition;

        this._searchEntry.visible = showSearch;
        this._searchEntry.hint_text = this._getSearchPlaceholder();
        this._filterBar.visible = showFilterBar;
        if (!showFilterBar) {
            const defTab = getDefaultFilterTab(this._settings, this._getUserTabs());
            const target = (defTab === 'all' || this._getUserTab(defTab)) ? defTab : 'all';
            if (this._activeFilter !== target) {
                this._activeFilter = target;
                this._updateFilterButtonStyles();
            }
        }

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

        const wantPinned = this._cfg.groupPinnedInFolder;
        if (this._nativeAppDisplay && wantPinned !== Boolean(this._pinnedFolderTile))
            this._syncPinnedFolderTile();

        const metrics = this._computeBoxMetrics();
        if (metrics) {
            this._effectiveCols = metrics.effectiveCols;
            this._effectiveRows = metrics.effectiveRows;
            this._applyGridAppearance();
            this._syncContainerPadding();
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
        this._effectiveCols = effectiveCols;
        this._effectiveRows = effectiveRows;
        if (this._nativeAppDisplay) {
            this._configureAppDisplayGrid(this._nativeAppDisplay, {
                cols: effectiveCols,
                rows: effectiveRows,
                iconSize: this._cfg.iconSize,
                spacing: this._cfg.tileSpacing,
                showLabels: this._cfg.showLabels,
                showRunningDot: this._cfg.showRunningDot,
            });
        }

        const hAlign = this._cfg.horizontalAlignment;
        const vAlign = this._cfg.verticalAlignment;
        const offX = this._cfg.offsetX;
        const offY = this._cfg.offsetY;
        const posKey = `${monitor.x}:${monitor.y}:${monitor.width}:${monitor.height}:${boxW}:${boxH}:${hAlign}:${vAlign}:${offX}:${offY}`;
        if (posKey === this._lastPositionKey)
            return;
        this._lastPositionKey = posKey;

        this._backdrop.set_position(monitor.x, monitor.y);
        this._backdrop.set_size(monitor.width, monitor.height);

        const margin = 28;
        let x = hAlign === 'left' ? margin : hAlign === 'right' ? monitor.width - boxW - margin : Math.round((monitor.width - boxW) / 2);
        let y = vAlign === 'top' ? margin + 20 : vAlign === 'bottom' ? monitor.height - boxH - margin - 32 : Math.round((monitor.height - boxH) / 2);
        x = Math.max(8, Math.min(monitor.width - boxW - 8, x + offX));
        y = Math.max(8, Math.min(monitor.height - boxH - 8, y + offY));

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
        this._setEdgeHint(0);
        this._finishSwipe(false);
        this._clearGridSelection();
        this._clearVerticalSelection();
        this._searchQuery = '';

        const userTabs = this._getUserTabs();
        if (!this._cfg.showFilterPills) {
            const defTab = getDefaultFilterTab(this._settings, userTabs);
            this._activeFilter = (defTab === 'all' || this._getUserTab(defTab)) ? defTab : 'all';
        } else if (!this._hasOpenedOnce || !this._cfg.rememberLastFilter) {
            this._activeFilter = getDefaultFilterTab(this._settings, userTabs);
        } else if (!getEnabledFilterIds(this._settings, userTabs).includes(this._activeFilter)) {
            this._activeFilter = getDefaultFilterTab(this._settings, userTabs);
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
            this._container.opacity = 0;
            this._backdrop.show();
            Main.uiGroup.set_child_above_sibling(this._backdrop, null);
            this._syncActiveView();
            this._nativeAppDisplay?.goToPage(0, false);
        } catch (e) {
            this._isOpen = false;
            this._backdrop.hide();
            logError(e, 'FloatingAppGrid: failed to open overlay');
            return;
        }

        // First open after login: re-sync once on the next idle tick after stage allocation
        // completes so default tabs never appear empty until clicked again.
        if (!this._firstOpenSynced) {
            this._firstOpenSynced = true;
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                if (!this._isOpen)
                    return GLib.SOURCE_REMOVE;
                this._lastVerticalRenderKey = '';
                this._syncActiveView();
                this._container?.queue_relayout();
                return GLib.SOURCE_REMOVE;
            });
        }

        this._grab = Main.pushModal(this._backdrop, { actionMode: Shell.ActionMode.POPUP });
        if (this._tabSwipeTracker)
            this._tabSwipeTracker.enabled = true;

        const animStyle = this._cfg.animationStyle;
        const duration = animStyle === 'none' ? 0 : this._cfg.animationDuration;
        this._backdrop.remove_all_transitions();
        this._container.remove_all_transitions();
        this._contentBin.remove_all_transitions();
        this._contentBin.opacity = 255;
        this._contentBin.translation_x = 0;
        this._contentBin.set_scale(1.0, 1.0);
        this._contentBin.clip_to_allocation = false;
        this._backdrop.opacity = 255;

        if (duration > 0) {
            this._container.opacity = 0;
            if (animStyle === 'scale-fade') {
                this._container.set_scale(0.94, 0.94);
                this._container.ease({ opacity: 255, scale_x: 1.0, scale_y: 1.0, duration, mode: Clutter.AnimationMode.EASE_OUT_CUBIC });
            } else if (animStyle === 'slide-up') {
                this._container.set_scale(1.0, 1.0);
                this._container.translation_y = 24;
                this._container.ease({ opacity: 255, translation_y: 0, duration, mode: Clutter.AnimationMode.EASE_OUT_CUBIC });
            } else {
                this._container.set_scale(1.0, 1.0);
                this._container.ease({ opacity: 255, duration, mode: Clutter.AnimationMode.EASE_OUT_QUAD });
            }
        } else {
            this._container.opacity = 255;
            this._container.set_scale(1.0, 1.0);
            this._container.translation_y = 0;
        }

        if (this._cfg.showSearch && this._cfg.autoFocusSearch)
            this._searchEntry.clutter_text.grab_key_focus();
        else
            this._container.grab_key_focus();

        this._onVisibilityChanged?.(true);
    }

    close(instant = false) {
        if (!this._isOpen)
            return;

        this._isOpen = false;
        this._openedBySwipe = false;
        this._swipeDx = 0;
        this._swipeDy = 0;
        this._clearGridSelection();
        this._clearVerticalSelection();
        this._closeTabContextMenu();
        this._setEdgeHint(0);
        this._finishSwipe(false);
        if (this._tabSwipeTracker)
            this._tabSwipeTracker.enabled = false;

        if (this._gnomeSearchResults) {
            this._gnomeSearchResults.highlightDefault(false);
            this._gnomeSearchResults.setTerms([]);
        }
        if (this._gnomeSearchWrapper)
            this._gnomeSearchWrapper.visible = false;
        this._backdrop?.remove_clip();
        this._nativeAppDisplay?._currentDialog?.popdown();
        this._userTabAppDisplay?._currentDialog?.popdown();

        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }

        this._backdrop.remove_all_transitions();
        this._container.remove_all_transitions();

        const animStyle = this._cfg.animationStyle;
        const duration = (instant || animStyle === 'none') ? 0 : Math.round(this._cfg.animationDuration * 0.7);
        if (duration > 0) {
            const onComplete = () => { if (!this._isOpen) this._backdrop.hide(); };
            const params = { opacity: 0, duration, mode: Clutter.AnimationMode.EASE_OUT_QUAD, onComplete };
            if (animStyle === 'scale-fade') {
                params.scale_x = 0.95;
                params.scale_y = 0.95;
            } else if (animStyle === 'slide-up') {
                params.translation_y = 18;
            }
            this._container.ease(params);
        } else {
            this._backdrop.hide();
        }

        this._onVisibilityChanged?.(false);

        if (this._cacheTrimTimeoutId)
            GLib.source_remove(this._cacheTrimTimeoutId);
        this._cacheTrimTimeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 60, () => {
            this._cacheTrimTimeoutId = 0;
            this._trimIdleTileCache();
            return GLib.SOURCE_REMOVE;
        });
    }

    toggle(opts = {}) {
        if (this._isOpen)
            this.close(false);
        else
            this.open(opts);
    }

    // ══════════════════════════════════════════════════════════════════
    // Filter Bar & Context Menu
    // ══════════════════════════════════════════════════════════════════

    _rebuildFilterBar() {
        if (!this._filterBar)
            return;
        this._closeTabContextMenu();
        this._filterBar.destroy_all_children();
        this._filterButtons.clear();

        const userTabs = this._getUserTabs();
        for (const id of getEnabledFilterIds(this._settings, userTabs)) {
            const btn = new St.Button({
                label: getFilterLabel(id, userTabs),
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
        const isDefault = getDefaultFilterTab(this._settings, this._getUserTabs()) === tabId;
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
        this._backdrop.set_child_above_sibling(menu, null);

        const [bx, by] = anchorBtn.get_transformed_position();
        const [, bh] = anchorBtn.get_transformed_size();
        const [backX, backY] = this._backdrop.get_transformed_position();
        const [, menuW] = menu.get_preferred_width(-1);
        menu.set_position(
            Math.max(8, Math.min(this._backdrop.width - Math.ceil(menuW) - 8, Math.round(bx - backX))),
            Math.round(by - backY + bh + 6)
        );
        this._tabContextMenu = menu;
    }

    _stepFilterTab(delta) {
        const nextId = this._getNeighborTab(delta);
        if (!nextId)
            return false;
        this._closeTabContextMenu();
        this._setActiveFilter(nextId, delta > 0 ? 1 : -1);
        return true;
    }

    _handleTabSwitchKey(symbol, state) {
        if (!this._cfg.showFilterPills || this._searchQuery.length > 0)
            return false;
        const isNext = symbol === Clutter.KEY_Tab && (state & Clutter.ModifierType.SHIFT_MASK) === 0;
        const isPrev = symbol === Clutter.KEY_ISO_Left_Tab ||
            (symbol === Clutter.KEY_Tab && (state & Clutter.ModifierType.SHIFT_MASK) !== 0);
        if (!isNext && !isPrev)
            return false;
        this._stepFilterTab(isNext ? 1 : -1);
        return true;
    }

    _getNeighborTab(delta) {
        const order = getEnabledFilterIds(this._settings, this._getUserTabs());
        if (order.length < 2)
            return null;
        const cur = Math.max(0, order.indexOf(this._activeFilter));
        const next = this._cfg.tabSwitchLoop
            ? (cur + delta + order.length) % order.length
            : Math.max(0, Math.min(order.length - 1, cur + delta));
        return next === cur ? null : order[next];
    }

    _setActorSlideX(actor, x) {
        if (!actor)
            return;
        actor.translation_x = x;
        if (actor._fagIndicatorsBin)
            actor._fagIndicatorsBin.translation_x = x;
    }

    _hideViewActor(actor, isPreview = false) {
        if (!actor)
            return;
        this._setActorSlideX(actor, 0);
        actor.visible = false;
        if (actor._fagIndicatorsBin)
            actor._fagIndicatorsBin.visible = false;
        if (isPreview) {
            this._clearPreviewBox();
        } else if (actor === this._sharedScrollView) {
            this._lastVerticalRenderKey = '';
            this._clearVerticalContainers();
        }
    }

    _easeSwipe(target, duration, onDone) {
        const dur = duration > 0 ? Math.max(140, Math.min(360, duration)) : 0;
        if (dur <= 0) {
            this._carouselAdj.value = target;
            this._applySwipeProgress(target);
            onDone();
        } else {
            this._carouselAdj.ease(target, { duration: dur, mode: Clutter.AnimationMode.EASE_OUT_CUBIC, onComplete: onDone });
        }
    }

    _setEdgeHint(dir, { arm = false, peek = null, animate = false } = {}) {
        if (this._edgeHintTimerId) {
            GLib.source_remove(this._edgeHintTimerId);
            this._edgeHintTimerId = 0;
        }
        const pill = this._tabPill;
        if (!dir) {
            this._edgeHintDir = 0;
            if (!pill || this._swipe?.incoming)
                return;
            pill.remove_all_transitions();
            if (animate && pill.visible)
                pill.ease({ opacity: 0, duration: 160, mode: Clutter.AnimationMode.EASE_OUT_QUAD, onComplete: () => { if (!this._edgeHintDir && !this._swipe?.incoming) pill.visible = false; } });
            else
                pill.set({ opacity: 0, visible: false });
            return;
        }
        const targetId = this._getNeighborTab(dir);
        if (!targetId || !pill || !this._contentBin)
            return;
        const label = getFilterLabel(targetId, this._getUserTabs());
        pill.remove_all_transitions();
        pill.set({ text: dir > 0 ? `${label}  ›` : `‹  ${label}`, visible: true });
        this._contentBin.set_child_above_sibling(pill, null);
        const contentW = Math.max(240, Math.round(this._contentBin.width || this._container.width || 800));
        const [, pillW] = pill.get_preferred_width(-1);
        const baseX = Math.round(dir * Math.max(0, contentW / 2 - pillW / 2 - 14));
        if (peek !== null) {
            pill.set({ translation_x: Math.round(baseX + dir * (1 - peek) * 14), opacity: Math.round(peek * 255) });
        } else if (arm) {
            this._edgeHintDir = dir;
            if (pill.opacity < 20)
                pill.translation_x = baseX + dir * 14;
            pill.ease({ translation_x: baseX, opacity: 255, duration: 160, mode: Clutter.AnimationMode.EASE_OUT_CUBIC });
            this._edgeHintTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 3000, () => {
                this._edgeHintTimerId = 0;
                this._setEdgeHint(0, { animate: true });
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _setupTabSwipeTracker() {
        this._carouselAdj = new St.Adjustment({ actor: this._container, lower: -10, upper: 1000, value: 0, page_size: 0 });
        this._carouselAdj.connect('notify::value', adj => { if (this._swipe?.animating) this._applySwipeProgress(adj.value); });

        const tracker = new SwipeTracker.SwipeTracker(
            this._backdrop, Clutter.Orientation.HORIZONTAL, Shell.ActionMode.POPUP,
            { allowDrag: false, allowScroll: true, name: 'FAG Tab SwipeTracker' }
        );
        tracker.enabled = false;
        this._tabSwipeTracker = tracker;

        const isHoriz = (dx, dy) => Math.abs(dx) > Math.abs(dy) * 1.25;
        const sg = tracker._scrollGesture;
        if (sg) {
            const orig = sg.canHandleEvent.bind(sg);
            sg.canHandleEvent = ev => {
                if (!orig(ev) || !this._isOpen || this.hasOpenFolderDialog || ev.get_scroll_direction() !== Clutter.ScrollDirection.SMOOTH)
                    return false;
                const [dx, dy] = ev.get_scroll_delta();
                return sg._began || (dx !== 0 && !this._vScrollActive && isHoriz(dx, dy));
            };
        }

        // Capture horizontal scrolls before _sharedScrollView consumes them; keep vertical scrolling native
        this._backdrop.connect('captured-event', (_a, ev) => {
            if (!this._isOpen || this.hasOpenFolderDialog || ev.type() !== Clutter.EventType.SCROLL)
                return Clutter.EVENT_PROPAGATE;
            const dir = ev.get_scroll_direction();
            const isPad = ev.get_scroll_source() === Clutter.ScrollSource.FINGER ||
                ev.get_source_device?.()?.get_device_type?.() === Clutter.InputDeviceType.TOUCHPAD_DEVICE;
            if (dir === Clutter.ScrollDirection.LEFT || dir === Clutter.ScrollDirection.RIGHT)
                return isPad ? Clutter.EVENT_STOP : this._handleMouseHorizontalWheel(dir === Clutter.ScrollDirection.RIGHT ? 1 : -1);
            if (dir !== Clutter.ScrollDirection.SMOOTH)
                return Clutter.EVENT_PROPAGATE;
            const [dx, dy] = ev.get_scroll_delta();
            if (!isPad || !sg)
                return (Math.abs(dx) > 0.05 && isHoriz(dx, dy)) ? this._handleMouseHorizontalWheel(dx > 0 ? 1 : -1) : Clutter.EVENT_PROPAGATE;

            const now = GLib.get_monotonic_time() / 1000;
            if ((dx === 0 && dy === 0) || sg._began) {
                if (dx === 0 && dy === 0) this._vScrollActive = false;
                return sg._began ? sg._handleEvent(this._backdrop, ev) : Clutter.EVENT_PROPAGATE;
            }
            if ((this._vScrollActive && now - this._vScrollLastMs < 140) || !isHoriz(dx, dy)) {
                this._vScrollActive = true;
                this._vScrollLastMs = now;
                return Clutter.EVENT_PROPAGATE;
            }
            this._vScrollActive = false;
            const res = sg._handleEvent(this._backdrop, ev);
            if (tracker._state === 0) { sg._began = false; return Clutter.EVENT_PROPAGATE; }
            return res;
        });

        tracker.connect('begin', t => this._onSwipeBegin(t));
        tracker.connect('update', (_t, p) => { if (this._swipe) { this._carouselAdj.value = p; this._applySwipeProgress(p); } });
        tracker.connect('end', (_t, duration, endP) => this._onSwipeEnd(duration, endP));
    }

    _handleMouseHorizontalWheel(delta) {
        if (!(this._cfg.tabScrollInputs || []).includes('mouse'))
            return Clutter.EVENT_PROPAGATE;
        const now = GLib.get_monotonic_time() / 1000;
        if (now < this._wheelCooldownUntilMs)
            return Clutter.EVENT_STOP;

        const paged = this._getActivePagedDisplay();
        const nPages = paged?._grid?.nPages || 1;
        const tabAllowed = this._searchQuery.length === 0 && this._cfg.showFilterPills;

        if (paged && nPages > 1) {
            const cur = paged._grid.currentPage || 0;
            if ((delta > 0 && cur < nPages - 1) || (delta < 0 && cur > 0)) {
                this._setEdgeHint(0);
                paged.goToPage(cur + delta, true);
                this._wheelCooldownUntilMs = now + 240;
                return Clutter.EVENT_STOP;
            }
            if (!tabAllowed)
                return Clutter.EVENT_PROPAGATE;
            const targetId = this._getNeighborTab(delta);
            if (targetId && this._edgeHintDir === delta) {
                this._wheelCooldownUntilMs = now + 320;
                this._setActiveFilter(targetId, delta);
            } else if (targetId) {
                this._setActorSlideX(paged, -delta * 26);
                for (const a of [paged, paged._fagIndicatorsBin])
                    a?.ease({ translation_x: 0, duration: 220, mode: Clutter.AnimationMode.EASE_OUT_CUBIC });
                this._setEdgeHint(delta, { arm: true });
                this._wheelCooldownUntilMs = now + 260;
            }
            return Clutter.EVENT_STOP;
        }
        if (!tabAllowed)
            return Clutter.EVENT_PROPAGATE;
        this._wheelCooldownUntilMs = now + 280;
        this._stepFilterTab(delta);
        return Clutter.EVENT_STOP;
    }

    _prepareIncoming(targetId, outgoing) {
        if (this._nativeAppDisplay?.visible)
            this._captureNativeGridMetrics();
        const tab = this._getUserTab(targetId);
        const isPagedCustom = Boolean(tab && !tab.useSections && tab.scrollMode === 'horizontal');
        if (targetId === 'all' && outgoing !== this._nativeAppDisplay) {
            const d = this._ensureNativeAppDisplay();
            d.visible = true;
            this._syncDisplayIndicators(d);
            return { actor: d, isPreview: false };
        }
        if (isPagedCustom && outgoing !== this._userTabAppDisplay) {
            this._syncUserTabAppDisplay(tab);
            return { actor: this._userTabAppDisplay, isPreview: false };
        }
        if (targetId !== 'all' && !isPagedCustom && outgoing !== this._sharedScrollView) {
            this._sharedScrollView.visible = true;
            this._sectionsBox.visible = true;
            if (this._gnomeSearchWrapper) this._gnomeSearchWrapper.visible = false;
            this._renderActiveVerticalView({ filterId: targetId });
            return { actor: this._sharedScrollView, isPreview: false };
        }
        this._populatePreviewBox(targetId);
        return { actor: this._previewScrollView, isPreview: true };
    }

    _positionCarousel(s, tabP) {
        const dir = tabP > 0.001 ? 1 : tabP < -0.001 ? -1 : s.dir;
        if (dir !== 0 && (s.dir !== dir || !s.incoming)) {
            this._hideViewActor(s.incoming, s.isPreview);
            s.incoming = null;
            const targetId = dir > 0 ? s.nextId : s.prevId;
            if (targetId) {
                const { actor, isPreview } = this._prepareIncoming(targetId, s.outgoing);
                Object.assign(s, { dir, targetId, incoming: actor, isPreview });
                if (this._tabPill) {
                    const tabs = this._getUserTabs();
                    const from = getFilterLabel(this._activeFilter, tabs);
                    const to = getFilterLabel(targetId, tabs);
                    this._tabPill.remove_all_transitions();
                    this._tabPill.set({ text: dir > 0 ? `${from}  ›  ${to}` : `${to}  ‹  ${from}`, visible: true });
                    this._contentBin.set_child_above_sibling(this._tabPill, null);
                }
            }
        }
        this._setActorSlideX(s.outgoing, -tabP * s.stride);
        if (s.incoming && s.dir)
            this._setActorSlideX(s.incoming, (s.dir - tabP) * s.stride);
        if (this._tabPill && s.dir) {
            this._tabPill.set({
                translation_x: Math.round((s.dir * 0.5 - tabP) * s.stride),
                opacity: Math.min(255, Math.round(Math.sin(Math.min(1, Math.abs(tabP)) * Math.PI) * 380)),
            });
        }
    }

    _finishSwipe(commit) {
        this._carouselAdj?.remove_transition('value');
        const s = this._swipe;
        this._swipe = null;
        if (this._contentBin)
            this._contentBin.clip_to_allocation = false;

        if (!s?.incoming) {
            for (const a of [this._nativeAppDisplay, this._userTabAppDisplay, this._sharedScrollView])
                this._setActorSlideX(a, 0);
            return;
        }
        if (this._tabPill && !this._edgeHintDir) {
            this._tabPill.remove_all_transitions();
            this._tabPill.set({ opacity: 0, visible: false });
        }
        this._setActorSlideX(s.outgoing, 0);
        this._setActorSlideX(s.incoming, 0);

        if (commit && s.targetId) {
            this._activeFilter = s.targetId;
            this._updateFilterButtonStyles();
            if (s.isPreview) {
                this._syncActiveView();
                this._hideViewActor(this._previewScrollView, true);
            } else {
                if (s.outgoing && s.outgoing !== s.incoming)
                    this._hideViewActor(s.outgoing);
                s.incoming.visible = true;
                this._syncDisplayIndicators(s.incoming);
                this._syncContainerPadding();
            }
        } else {
            this._hideViewActor(s.incoming, s.isPreview);
            this._updateFilterButtonStyles();
        }
    }

    _onSwipeBegin(tracker) {
        if (!this._isOpen || this.hasOpenFolderDialog)
            return;
        if (this._swipe?.animating && this._swipe.mode === 'tab' && !this._swipe.isClick) {
            this._carouselAdj.remove_transition('value');
            this._swipe.animating = false;
            tracker.confirmSwipe(this._swipe.stride, this._swipe.points, this._carouselAdj.value, 0);
            return;
        }
        if (this._swipe)
            this._finishSwipe(Boolean(this._swipe.commitTarget));

        const input = this._tabSwipeTracker?._touchpadGesture?._state === 2 ? 'three-finger' : 'two-finger';
        const tabAllowed = this._searchQuery.length === 0 &&
            this._cfg.showFilterPills &&
            (this._cfg.tabScrollInputs || []).includes(input);

        const paged = this._getActivePagedDisplay();
        const adj = paged?._adjustment;
        const nPages = paged?._grid?.nPages || 1;
        const contentW = Math.max(240, Math.round(this._contentBin.width || this._container.width || 800));
        const stride = contentW + TAB_SLIDE_GAP;
        const prevId = tabAllowed ? this._getNeighborTab(-1) : null;
        const nextId = tabAllowed ? this._getNeighborTab(+1) : null;
        const base = {
            outgoing: paged || this._sharedScrollView, incoming: null, isPreview: false, dir: 0, targetId: null,
            prevId, nextId, contentW, stride, animating: false, commitTarget: false,
        };

        if (paged && nPages > 1 && adj && adj.page_size > 0) {
            adj.remove_transition('value');
            for (const a of [paged, paged._fagIndicatorsBin]) a?.remove_transition('translation-x');
            const curFloat = adj.value / adj.page_size;
            const curPage = Math.round(curFloat);
            if (this._edgeHintDir && !((this._edgeHintDir === -1 && curPage === 0) || (this._edgeHintDir === 1 && curPage === nPages - 1)))
                this._setEdgeHint(0);

            const points = Array.from({ length: nPages }, (_, i) => i);
            const hasL = Boolean(prevId && curPage === 0);
            const hasR = Boolean(nextId && curPage === nPages - 1);
            if (hasL) points.unshift(-1);
            if (hasR) points.push(nPages);
            const armedDir = (hasL && this._edgeHintDir === -1) ? -1 : (hasR && this._edgeHintDir === 1) ? 1 : 0;

            this._swipe = { ...base, mode: 'paged', adj, nPages, curPage, points, armedDir, maxOvershoot: 0, overshootDir: 0 };
            this._carouselAdj.value = curFloat;
            tracker.confirmSwipe(contentW, points, curFloat, curPage);
            return;
        }
        if (!tabAllowed || (!prevId && !nextId))
            return;
        this._setEdgeHint(0);
        const points = [...(prevId ? [-1] : []), 0, ...(nextId ? [1] : [])];
        this._contentBin.clip_to_allocation = true;
        this._swipe = { ...base, mode: 'tab', points };
        this._carouselAdj.value = 0;
        tracker.confirmSwipe(stride, points, 0, 0);
    }

    _applySwipeProgress(progress) {
        const s = this._swipe;
        if (!s)
            return;
        if (s.mode === 'tab') {
            this._positionCarousel(s, progress);
            return;
        }
        const edgeDir = progress < -0.0001 ? -1 : progress > s.nPages - 1 + 0.0001 ? 1 : 0;
        if (edgeDir !== 0) {
            s.adj.value = (edgeDir < 0 ? 0 : s.nPages - 1) * s.adj.page_size;
            const tabP = edgeDir < 0 ? progress : progress - (s.nPages - 1);
            if (s.armedDir === edgeDir) {
                if (!s.incoming) { this._setEdgeHint(0); this._contentBin.clip_to_allocation = true; }
                this._positionCarousel(s, tabP);
            } else {
                const mag = Math.abs(tabP);
                if (mag > s.maxOvershoot) { s.maxOvershoot = mag; s.overshootDir = edgeDir; }
                this._setActorSlideX(s.outgoing, -edgeDir * Math.tanh(mag * 2.2) * 52);
                this._setEdgeHint(edgeDir, { peek: Math.min(1, mag / 0.25) });
            }
            return;
        }
        if (s.incoming) this._positionCarousel(s, 0);
        else this._setActorSlideX(s.outgoing, 0);
        if ((s.incoming || !this._edgeHintDir) && this._tabPill) this._tabPill.opacity = 0;
        if (this._edgeHintDir && Math.abs(progress - s.curPage) > 0.15) this._setEdgeHint(0);
        s.adj.value = progress * s.adj.page_size;
    }

    _onSwipeEnd(duration, endP) {
        const s = this._swipe;
        if (!s)
            return;
        const edgeDir = s.mode === 'paged' ? (endP < 0 ? -1 : endP > s.nPages - 1 ? 1 : 0) : 0;
        if (s.mode === 'tab' || s.incoming) {
            const commit = s.mode === 'tab' ? Math.abs(endP) >= 0.5 : (edgeDir !== 0 && edgeDir === s.armedDir);
            const target = (s.mode === 'paged' && !commit) ? Math.max(0, Math.min(s.nPages - 1, Math.round(endP))) : endP;
            s.animating = true;
            s.commitTarget = commit;
            this._easeSwipe(target, duration, () => {
                this._finishSwipe(commit);
                if (s.mode === 'paged' && !commit) s.outgoing.goToPage(target, false);
            });
            return;
        }

        const hitEdge = edgeDir !== 0 || (s.maxOvershoot >= 0.08 && Math.round(endP) === s.curPage);
        this._swipe = null;
        if (hitEdge) {
            for (const a of [s.outgoing, s.outgoing._fagIndicatorsBin])
                a?.ease({ translation_x: 0, duration: 220, mode: Clutter.AnimationMode.EASE_OUT_CUBIC });
            s.adj.ease(s.curPage * s.adj.page_size, { duration: 180, mode: Clutter.AnimationMode.EASE_OUT_CUBIC });
            this._setEdgeHint(edgeDir || s.overshootDir, { arm: true });
            return;
        }
        this._setActorSlideX(s.outgoing, 0);
        if (endP !== s.curPage) this._setEdgeHint(0);
        else if (!this._edgeHintDir && this._tabPill) this._tabPill.visible = false;

        if (duration <= 0) s.outgoing.goToPage(endP, false);
        else s.adj.ease(endP * s.adj.page_size, { duration, mode: Clutter.AnimationMode.EASE_OUT_CUBIC, onComplete: () => s.outgoing.goToPage(endP, false) });
    }

    _updateFilterButtonStyles(activeId = this._activeFilter) {
        for (const [id, btn] of this._filterButtons.entries())
            btn[id === activeId ? 'add_style_class_name' : 'remove_style_class_name']('fag-filter-pill-active');
    }

    _setActiveFilter(filterId, direction = 0) {
        this._setEdgeHint(0);
        if (this._swipe)
            this._finishSwipe(Boolean(this._swipe.commitTarget));

        const prevFilter = this._activeFilter;
        if (this._searchQuery.length > 0) {
            this._searchQuery = '';
            this._searchEntry.set_text('');
            this._clearBtn.visible = false;
        }
        if (!direction && prevFilter !== filterId) {
            const order = getEnabledFilterIds(this._settings, this._getUserTabs());
            direction = order.indexOf(filterId) >= order.indexOf(prevFilter) ? 1 : -1;
        }

        const style = this._settings?.get_string('tab-switch-animation') || 'slide';
        const seq = (this._tabSwitchSeq = (this._tabSwitchSeq || 0) + 1);
        const bin = this._contentBin;
        if (style === 'none' || prevFilter === filterId || !this._isOpen || !bin) {
            this._activeFilter = filterId;
            this._updateFilterButtonStyles();
            this._syncActiveView();
            return;
        }
        if (style === 'slide') {
            const dir = direction || 1;
            const contentW = Math.max(240, Math.round(bin.width || this._container.width || 800));
            bin.clip_to_allocation = true;
            this._updateFilterButtonStyles(filterId);
            this._swipe = {
                mode: 'tab', outgoing: this._getActivePagedDisplay() || this._sharedScrollView,
                incoming: null, isPreview: false, dir: 0, targetId: null,
                prevId: dir < 0 ? filterId : null, nextId: dir > 0 ? filterId : null,
                contentW, stride: contentW + TAB_SLIDE_GAP, animating: true, isClick: true, commitTarget: true,
            };
            this._carouselAdj.value = 0;
            this._positionCarousel(this._swipe, 0.001 * dir);
            this._easeSwipe(dir, 290, () => this._finishSwipe(true));
            return;
        }

        this._activeFilter = filterId;
        this._updateFilterButtonStyles();
        bin.remove_all_transitions();
        bin.ease({
            opacity: 0, duration: 55, mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onStopped: () => {
                if (seq !== this._tabSwitchSeq || !this._isOpen) return;
                this._syncActiveView();
                bin.opacity = 0;
                bin.ease({ opacity: 255, duration: 150, mode: Clutter.AnimationMode.EASE_OUT_QUAD });
            },
        });
    }

    // ══════════════════════════════════════════════════════════════════
    // Virtual Pinned Folder & Container Metrics
    // ══════════════════════════════════════════════════════════════════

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
        this._pinnedFolderTile?.destroy();
        this._pinnedFolderTile = null;

        if (!this._cfg.groupPinnedInFolder || !this._nativeAppDisplay?._grid)
            return;
        if (!this._appFavorites.getFavorites().some(Boolean))
            return;

        const tile = new VirtualFolderIcon({ id: PINNED_FOLDER_ID, name: 'Pinned', apps: [] }, this._nativeAppDisplay, {
            isPinned: true,
        });
        this._pinnedFolderTile = tile;
        try {
            this._nativeAppDisplay._grid.addItem(tile, 0, 0);
            tile.icon.setIconSize(this._getNativeIconSize());
            this._applyTileAppearance(
                tile,
                this._cfg.showLabels,
                this._cfg.showRunningDot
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
        const pad = this._cfg.boxPadding;
        const radius = this._cfg.cornerRadius;
        const searchBottom = this._cfg.showSearch &&
            this._cfg.searchBarPosition === 'bottom';
        // Keep _container bottom padding constant when search is at top so vertical <-> paged
        // tab slides never shift height; paged displays carry their own symmetric bottom padding.
        const bottomPad = searchBottom ? pad : 0;
        const style = `padding: ${pad}px ${pad}px ${bottomPad}px ${pad}px; border-radius: ${radius}px;`;
        if (style !== this._lastContainerStyle) {
            this._lastContainerStyle = style;
            this._container.set_style(style);
        }
        const pagedPad = searchBottom ? 0 : pad;
        for (const d of [this._nativeAppDisplay, this._userTabAppDisplay]) {
            if (!d)
                continue;
            d.set_style(pagedPad > 0 ? `padding-bottom: ${pagedPad}px;` : null);
            d._fagIndicatorsBin?.set_style(`padding-bottom: ${pagedPad + 6}px;`);
        }
    }

    _captureNativeGridMetrics() {
        const grid = this._nativeAppDisplay?._grid;
        const layout = grid?.layoutManager;
        if (!grid || !layout || !this._nativeAppDisplay?.visible)
            return;
        const items = grid.getItemsAtPage?.(grid.currentPage) || grid.getItemsAtPage?.(0) || [];
        if (items.length === 0)
            return;

        const cols = Math.max(1, layout.columns_per_page || this._effectiveCols);
        const b0 = items[0].get_allocation_box();
        const w0 = Math.round(b0.get_width());
        if (w0 < 64 || w0 > 220)
            return;

        const configuredSpacing = this._cfg.tileSpacing;
        let colSpacing = configuredSpacing;
        let rowSpacing = configuredSpacing;
        let topPadding = 22;

        if (items.length >= 2 && cols >= 2) {
            const dx = Math.round(items[1].get_allocation_box().x1 - b0.x2);
            if (dx >= 0 && dx <= 120)
                colSpacing = dx;
        }
        if (items.length > cols) {
            const dy = Math.round(items[cols].get_allocation_box().y1 - b0.y2);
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

        this._measuredNativeMetrics = {
            columns: cols,
            cellSize: w0,
            colSpacing,
            rowSpacing,
            topPadding,
            iconSize: layout._iconSize > 0 ? layout._iconSize : this._cfg.iconSize,
        };
    }

    _getNativeIconSize() {
        if (this._measuredNativeMetrics?.iconSize > 0)
            return this._measuredNativeMetrics.iconSize;
        const nativeLayout = this._nativeAppDisplay?._grid?.layoutManager;
        if (nativeLayout?._iconSize > 0)
            return nativeLayout._iconSize;
        return Math.max(32, this._cfg.iconSize || 64);
    }

    _computeGridMetricsFor(iconSize, spacing, requestedCols) {
        const boxMetrics = this._computeBoxMetrics();
        const padding = this._cfg.boxPadding;
        const boxKey = boxMetrics ? `${boxMetrics.boxW}|${boxMetrics.effectiveCols}` : 'default';
        const cacheKey = `${boxKey}|${iconSize}|${spacing}|${requestedCols}`;
        const cached = this._gridMetricsCache?.get(cacheKey);
        if (cached)
            return cached;

        const contentW = Math.max(240, (boxMetrics?.boxW || 900) - padding * 2);
        const usableW = Math.max(240, contentW - 40);
        const minTileW = Math.max(88, iconSize + 36);
        const columns = Math.max(1, Math.min(requestedCols, Math.max(2, Math.min(10, Math.floor((usableW + spacing) / (minTileW + spacing))))));
        const maxCellForCols = Math.floor((Math.max(240, contentW - 36) - (columns - 1) * spacing) / columns);
        const cellSize = Math.max(iconSize + 32, Math.min(Math.max(96, iconSize + 48), maxCellForCols));

        const result = {
            columns,
            cellSize,
            colSpacing: spacing,
            rowSpacing: spacing,
            topPadding: 24,
            bottomPadding: Math.max(36, padding + 24),
        };
        if (!this._gridMetricsCache)
            this._gridMetricsCache = new Map();
        if (this._gridMetricsCache.size >= 32)
            this._gridMetricsCache.clear();
        this._gridMetricsCache.set(cacheKey, result);
        return result;
    }

    _computeFlatGridMetrics() {
        const padding = this._cfg.boxPadding;
        const m = this._measuredNativeMetrics;
        if (m) {
            return {
                columns: m.columns,
                cellSize: m.cellSize,
                colSpacing: m.colSpacing,
                rowSpacing: m.rowSpacing,
                topPadding: m.topPadding,
                bottomPadding: Math.max(36, padding + 24),
            };
        }
        return this._computeGridMetricsFor(
            this._getNativeIconSize(),
            this._cfg.tileSpacing,
            Math.max(1, this._computeBoxMetrics()?.effectiveCols || this._effectiveCols)
        );
    }

    _computeTabMetrics(tab) {
        if (!tab || !tab.overrideStyle) {
            const base = this._computeFlatGridMetrics();
            return {
                ...base,
                rows: Math.max(1, this._effectiveRows || 4),
                iconSize: this._getNativeIconSize(),
                spacing: this._cfg.tileSpacing,
                showLabels: this._cfg.showLabels,
                showRunningDot: this._cfg.showRunningDot,
            };
        }
        const m = this._computeGridMetricsFor(tab.iconSize, tab.tileSpacing, tab.columns);
        return {
            ...m,
            rows: Math.max(1, tab.rows || 4),
            iconSize: tab.iconSize,
            spacing: tab.tileSpacing,
            showLabels: tab.showLabels,
            showRunningDot: tab.showRunningDot,
        };
    }

    _getSearchPlaceholder() {
        const custom = this._cfg.searchPlaceholder;
        if ((this._cfg.searchMode || 'apps') === 'gnome' &&
            (!custom || custom === 'Search apps…'))
            return 'Search…';
        return custom || 'Search apps…';
    }

    _isUsingGnomeSearch() {
        return this._searchQuery.length > 0 && this._cfg.searchMode === 'gnome';
    }

    // ══════════════════════════════════════════════════════════════════
    // Shared Smooth ScrollView & Full GNOME Search
    // ══════════════════════════════════════════════════════════════════

    _configureSmoothScrollView(scrollView, contentActor = null) {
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
            if (!this._isOpen || !scrollView.visible)
                return;
            const adj = scrollView.vadjustment;
            const h = scrollView.height;
            if (!adj || h <= 0)
                return;
            const val = adj.value;
            const maxScroll = Math.max(0, adj.upper - adj.page_size);
            fadeEffect.update(
                Math.min(1.0, Math.max(0.0, val / 16.0)),
                maxScroll > 1.0 ? Math.min(1.0, Math.max(0.0, (maxScroll - val) / 16.0)) : 0.0,
                h
            );
        };

        scrollView._fagUpdateFade = updateFade;
        scrollView.connect('notify::allocation', updateFade);
        contentActor?.connect('notify::allocation', updateFade);
        const adj = scrollView.vadjustment;
        if (adj) {
            adj.connect('notify::value', updateFade);
            adj.connect('notify::upper', updateFade);
            adj.connect('notify::page-size', updateFade);
        }
    }

    _styleGnomeSearchTile(tile, iconSize, showLabels, showRunningDot) {
        if (!tile)
            return;
        tile.add_style_class_name('fag-tile');
        tile.set_style(null);
        if (tile.icon?._setSizeManually && tile.icon.iconSize !== iconSize)
            tile.icon.setIconSize?.(iconSize);
        this._applyTileAppearance(tile, showLabels, showRunningDot);
    }

    _syncGnomeSearchAppearance() {
        if (!this._gnomeSearchResults)
            return;
        const m = this._computeFlatGridMetrics();
        const iconSize = this._getNativeIconSize();
        const showLabels = this._cfg.showLabels;
        const showRunningDot = this._cfg.showRunningDot;

        if (this._gnomeSearchResults._content) {
            const style = `padding: ${m.topPadding}px 0px ${m.bottomPadding}px 0px;`;
            if (style !== this._lastGnomeContentStyle) {
                this._lastGnomeContentStyle = style;
                this._gnomeSearchResults._content.set_style(style);
            }
        }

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

    _ensureGnomeSearchResults() {
        if (this._gnomeSearchResults)
            return this._gnomeSearchResults;

        const resultsView = new Search.SearchResultsView();
        if (resultsView._scrollView && resultsView._content) {
            resultsView._scrollView.child = null;
            resultsView._scrollView.destroy();
        }
        if (resultsView._statusContainer?.get_parent() === resultsView)
            resultsView.remove_child(resultsView._statusContainer);
        resultsView._scrollView = this._sharedScrollView;

        const origUpdateProgress = resultsView._updateSearchProgress.bind(resultsView);
        resultsView._updateSearchProgress = () => {
            origUpdateProgress();
            if (!this._isUsingGnomeSearch()) {
                this._sharedScrollView.visible = !this._getActivePagedDisplay();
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
            if (display?._providerIcon)
                display._providerIcon.add_style_class_name('fag-tile');
            if (display?._content && !display._grid) {
                display._content.connect('child-added', (_c, child) => {
                    child.add_style_class_name('fag-tile');
                });
            }
            const grid = display?._grid;
            if (!grid)
                continue;

            grid.layout_manager = new FlatAppGridLayout();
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
                    this._cfg.showLabels,
                    this._cfg.showRunningDot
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

    // ══════════════════════════════════════════════════════════════════
    // Active View Dispatcher (3 clean views: All Apps | UserTabAppDisplay | SharedScrollView)
    // ══════════════════════════════════════════════════════════════════

    _syncActiveView() {
        const useGnomeSearch = this._isUsingGnomeSearch();
        const activeUserTab = this._searchQuery.length === 0 ? this._getUserTab(this._activeFilter) : null;
        const usePagedUserTab = Boolean(!useGnomeSearch && activeUserTab && !activeUserTab.useSections && activeUserTab.scrollMode === 'horizontal');
        const useAllApps = !useGnomeSearch && !usePagedUserTab && this._searchQuery.length === 0 && this._activeFilter === 'all';
        const useVertical = !useGnomeSearch && !usePagedUserTab && !useAllApps;
        const useSharedScroll = useGnomeSearch || useVertical;

        if ((useSharedScroll || usePagedUserTab) && this._nativeAppDisplay?.visible)
            this._captureNativeGridMetrics();

        if (useAllApps)
            this._ensureNativeAppDisplay();
        if (this._nativeAppDisplay) {
            this._nativeAppDisplay.visible = useAllApps;
            this._syncDisplayIndicators(this._nativeAppDisplay);
        }

        if (this._userTabAppDisplay) {
            this._userTabAppDisplay.visible = usePagedUserTab;
            this._syncDisplayIndicators(this._userTabAppDisplay);
        }

        this._sharedScrollView.visible = useSharedScroll;
        this._sectionsBox.visible = useVertical;
        if (this._gnomeSearchWrapper)
            this._gnomeSearchWrapper.visible = useGnomeSearch;
        this._syncContainerPadding();

        if (!useVertical) {
            this._lastVerticalRenderKey = '';
            this._clearVerticalContainers();
        }

        if (useGnomeSearch) {
            this._clearGridSelection();
            const resultsView = this._ensureGnomeSearchResults();
            this._gnomeSearchWrapper.visible = true;
            const raw = (this._searchEntry.get_text() || '').trim();
            resultsView.setTerms(raw ? raw.split(/\s+/) : []);
            resultsView.highlightDefault(this._cfg.launchFirstOnEnter);
            this._syncGnomeSearchAppearance();
            if (this._sharedScrollView.vadjustment)
                this._sharedScrollView.vadjustment.value = 0;
            this._sharedScrollView._fagUpdateFade?.();
            return;
        }

        if (this._gnomeSearchResults) {
            this._gnomeSearchResults.highlightDefault(false);
            this._gnomeSearchResults.setTerms([]);
        }

        if (usePagedUserTab) {
            this._clearGridSelection();
            this._syncUserTabAppDisplay(activeUserTab);
        } else if (useVertical) {
            this._clearGridSelection();
            const keepScroll = this._preserveScroll;
            this._preserveScroll = false;
            this._renderActiveVerticalView({ preserveScroll: keepScroll });
        }
    }

    _syncUserTabAppDisplay(tab) {
        if (!tab)
            return;
        const display = this._ensureUserTabAppDisplay();
        display.visible = true;
        const m = this._computeTabMetrics(tab);

        // Configure grid with the EXACT same helper as All Apps BEFORE & AFTER setTab
        this._configureAppDisplayGrid(display, {
            cols: m.columns,
            rows: m.rows,
            iconSize: m.iconSize,
            spacing: m.spacing,
            showLabels: m.showLabels,
            showRunningDot: m.showRunningDot,
        }, false);

        display.setTab(tab);

        for (let child = display._grid?.get_first_child(); child !== null; child = child.get_next_sibling()) {
            if (child.icon && child.icon.iconSize !== m.iconSize)
                child.icon.setIconSize?.(m.iconSize);
            this._applyTileAppearance(child, m.showLabels, m.showRunningDot);
        }
        display._grid?.queue_relayout();
        display._appGridLayout?._syncPageIndicatorsVisibility?.(false);
        this._syncDisplayIndicators(display);
        this._syncContainerPadding();
    }

    // ══════════════════════════════════════════════════════════════════
    // ONE Unified Vertical Engine (Search, Filters, Home, Vertical Custom Tabs)
    // ══════════════════════════════════════════════════════════════════

    _clearVerticalSelection() {
        if (this._verticalSelectedIndex >= 0 && this._verticalSelectedIndex < this._verticalFlatTiles.length)
            this._verticalFlatTiles[this._verticalSelectedIndex].remove_style_pseudo_class('selected');
        this._verticalSelectedIndex = -1;
    }

    _clearVerticalContainers() {
        this._clearVerticalSelection();
        for (const grid of this._verticalGrids) {
            for (let c = grid.get_first_child(); c !== null; c = c.get_next_sibling()) {
                c.remove_style_pseudo_class('selected');
                c._expand = false;
                c._fagSectionGrid = null;
                if (c.icon?.label?.clutter_text)
                    c.icon.label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            }
            grid.remove_all_children();
        }
        if (this._emptyLabel?.get_parent() === this._sectionsBox)
            this._sectionsBox.remove_child(this._emptyLabel);
        this._verticalGrids = [];
        this._verticalRows = [];
        this._verticalFlatTiles = [];
        this._sectionsBox?.destroy_all_children();
    }

    _clearCustomFolderProxies() {
        for (const rec of this._customFolderProxies.values()) {
            if (rec.sigId && rec.sigTarget) {
                try {
                    rec.sigTarget.disconnect(rec.sigId);
                } catch (_e) {
                    // ignore
                }
            }
            if (rec.nativeFolder?._dialog?._fagProxySource === rec.tile)
                rec.nativeFolder._dialog._fagProxySource = null;
            rec.tile.destroy();
        }
        this._customFolderProxies.clear();
    }

    _getOrCreateAppTile(scope, app) {
        const key = `${scope}:${app.get_id()}`;
        let tile = this._tileCache.get(key);
        if (tile)
            return tile;

        tile = new AppDisplay.AppIcon(app, {
            isDraggable: global.settings.is_writable('favorite-apps'),
            expandTitleOnHover: true,
        });
        tile.add_style_class_name('fag-tile');
        tile.connect('notify::hover', () => {
            if (tile.hover && tile._fagSectionGrid && tile.get_parent() === tile._fagSectionGrid)
                tile._fagSectionGrid.set_child_above_sibling(tile, null);
        });
        this._tileCache.set(key, tile);
        return tile;
    }

    _ensureProxyDialogPatches(dialog) {
        if (dialog._fagProxyPatched)
            return;
        dialog._fagProxyPatched = true;

        const origZoomIn = dialog._zoomAndFadeIn;
        const origZoomOut = dialog._zoomAndFadeOut;

        dialog._zoomAndFadeIn = function (...params) {
            const proxy = this._fagProxySource;
            if (!proxy || !proxy.mapped || this.child.width <= 0 || this.child.height <= 0)
                return origZoomIn.apply(this, params);
            const realSource = this._source;
            const savedMappedId = this._sourceMappedId;
            this._source = proxy;
            if (savedMappedId === 0)
                this._sourceMappedId = -1;
            try {
                return origZoomIn.apply(this, params);
            } finally {
                if (savedMappedId === 0 && this._sourceMappedId === -1)
                    this._sourceMappedId = 0;
                this._source = realSource;
            }
        };

        dialog._zoomAndFadeOut = function (...params) {
            const proxy = this._fagProxySource;
            if (!proxy)
                return origZoomOut.apply(this, params);
            const realSource = this._source;
            this._source = proxy;
            try {
                return origZoomOut.apply(this, params);
            } finally {
                this._source = realSource;
            }
        };

        dialog.connect('open-state-changed', (_popup, isOpen) => {
            const proxy = dialog._fagProxySource;
            if (!proxy)
                return;
            const duration = FOLDER_DIALOG_ANIMATION_TIME / 2;
            try {
                proxy.ease({
                    opacity: isOpen ? 0 : 255,
                    duration,
                    mode: isOpen ? Clutter.AnimationMode.EASE_OUT_QUAD : Clutter.AnimationMode.EASE_IN_QUAD,
                    delay: isOpen ? 0 : FOLDER_DIALOG_ANIMATION_TIME - duration,
                });
                if (isOpen)
                    proxy.add_accessible_state(Atk.StateType.EXPANDED);
                else
                    proxy.remove_accessible_state(Atk.StateType.EXPANDED);
            } catch (_e) {
                // ignore if detached mid-close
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

    _getOrCreateFolderProxy(folderId, nativeFolder) {
        const existing = this._customFolderProxies.get(folderId);
        if (existing && existing.nativeFolder === nativeFolder) {
            const nextName = nativeFolder.name || '';
            if (existing.tile.icon?.label && existing.tile.icon.label.text !== nextName)
                existing.tile.icon.label.text = nextName;
            return existing.tile;
        }
        if (existing) {
            try {
                if (existing.sigId && existing.sigTarget)
                    existing.sigTarget.disconnect(existing.sigId);
            } catch (_e) {
                // ignore
            }
            existing.tile.destroy();
            this._customFolderProxies.delete(folderId);
        }

        const tile = new NativeFolderProxyIcon(nativeFolder, (f, p) => this._openNativeFolderFromProxy(f, p));
        tile.connect('notify::hover', () => {
            if (tile.hover && tile._fagSectionGrid && tile.get_parent() === tile._fagSectionGrid)
                tile._fagSectionGrid.set_child_above_sibling(tile, null);
        });

        let sigTarget = null;
        let sigId = 0;
        if (nativeFolder._folder && typeof nativeFolder._folder.connect === 'function' && folderId !== PINNED_FOLDER_ID) {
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

    _getOrCreateUserTabFolderTile(tab, folder) {
        const key = `${tab.id}:${folder.id}`;
        let tile = this._userTabFolderCache.get(key);
        if (tile) {
            tile.syncFolder(folder);
            return tile;
        }

        tile = new VirtualFolderIcon(folder, this._ensureNativeAppDisplay(), {
            isPinned: false,
            tabId: tab.id,
            onRename: (folderId, newName) => {
                const liveTab = this._getUserTab(tab.id);
                if (!liveTab)
                    return;
                const next = cloneUserTab(liveTab);
                const target = next.folders.find(f => f.id === folderId);
                if (target && target.name !== newName) {
                    target.name = newName;
                    this._saveUserCustomTab(next, { preserveScroll: true });
                }
            },
            onMutated: (kind, folderId, appId, folderData) => {
                const liveTab = this._getUserTab(tab.id);
                if (!liveTab)
                    return;
                const next = cloneUserTab(liveTab);
                if (!applyFolderMutationToTab(next, kind, folderId, appId, folderData.apps))
                    return;
                GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                    this._saveUserCustomTab(next, { preserveScroll: true });
                    return GLib.SOURCE_REMOVE;
                });
            },
        });
        tile.connect('notify::hover', () => {
            if (tile.hover && tile._fagSectionGrid && tile.get_parent() === tile._fagSectionGrid)
                tile._fagSectionGrid.set_child_above_sibling(tile, null);
        });
        this._userTabFolderCache.set(key, tile);
        return tile;
    }

    _getUserTabItems(tab) {
        if (!tab)
            return [];
        const folderById = new Map((tab.folders || []).map(f => [f.id, f]));

        if (tab.sortOrder === 'manual') {
            const items = [];
            const seen = new Set();
            for (const id of tab.apps) {
                if (seen.has(id))
                    continue;
                seen.add(id);
                if (id.startsWith('ufold-')) {
                    const folder = folderById.get(id);
                    const validApps = folder?.apps?.filter(aid => this._appEntryById.has(aid)) || [];
                    if (validApps.length > 0)
                        items.push({ kind: 'user-folder', id: folder.id, folder: { ...folder, apps: validApps }, tab });
                } else {
                    const entry = this._appEntryById.get(id);
                    if (entry)
                        items.push({ kind: 'app', id, app: entry.app });
                }
            }
            return items;
        }

        const entries = [];
        const seen = new Set();
        const pushAppId = id => {
            if (seen.has(id))
                return;
            const entry = this._appEntryById.get(id);
            if (!entry)
                return;
            seen.add(id);
            entries.push(entry);
        };
        for (const id of tab.apps) {
            if (id.startsWith('ufold-'))
                folderById.get(id)?.apps?.forEach(pushAppId);
            else
                pushAppId(id);
        }

        if (tab.sortOrder === 'az') {
            entries.sort((a, b) => a.nameLower.localeCompare(b.nameLower));
        } else {
            const ids = tab.sortOrder === 'recent'
                ? this._usageTracker.getMostRecentIds()
                : this._usageTracker.getFrequentIds();
            const rank = new Map(ids.map((id, i) => [id, i]));
            entries.sort((a, b) => (rank.get(a.id) ?? 1e9) - (rank.get(b.id) ?? 1e9));
        }
        return entries.map(e => ({ kind: 'app', id: e.id, app: e.app }));
    }

    _getSectionItems(sectionId, tab, cols, excludeIds = null) {
        if (sectionId === 'apps') {
            if (!tab?.showAppsSection)
                return [];
            return this._getUserTabItems(tab).filter(item =>
                item.kind === 'user-folder' || !excludeIds?.has(item.id)
            );
        }

        if (sectionId === 'pinned') {
            if (!tab.showPinned)
                return [];
            const max = Math.max(1, tab.pinnedRows) * cols;
            const out = [];
            for (const app of this._appFavorites.getFavorites()) {
                if (!app || excludeIds?.has(app.get_id()))
                    continue;
                out.push({ kind: 'app', app });
                if (out.length >= max)
                    break;
            }
            return out;
        }

        if (sectionId === 'recent' || sectionId === 'frequent') {
            const enabled = sectionId === 'recent' ? tab.showRecent : tab.showFrequent;
            if (!enabled)
                return [];
            const max = Math.max(1, sectionId === 'recent' ? tab.recentRows : tab.frequentRows) * cols;
            const ids = sectionId === 'recent'
                ? this._usageTracker.getMostRecentIds()
                : this._usageTracker.getFrequentIds();
            const out = [];
            for (const id of ids) {
                if (excludeIds?.has(id))
                    continue;
                const entry = this._appEntryById.get(id);
                if (!entry)
                    continue;
                out.push({ kind: 'app', app: entry.app });
                if (out.length >= max)
                    break;
            }
            return out;
        }

        // 'all' section
        if (!tab.showAll)
            return [];
        if (tab.allMode === 'az')
            return this._appEntriesAZ.map(e => ({ kind: 'app', app: e.app }));

        const nativeDisplay = this._ensureNativeAppDisplay();
        const out = [];
        if (!tab.showPinned && this._cfg.groupPinnedInFolder &&
            this._pinnedFolderTile && this._appFavorites.getFavorites().some(Boolean)) {
            out.push({ kind: 'folder-proxy', folderId: PINNED_FOLDER_ID, nativeFolder: this._pinnedFolderTile });
        }
        let ordered = nativeDisplay?._orderedItems || [];
        if (ordered.length === 0 && typeof nativeDisplay?._redisplay === 'function') {
            nativeDisplay._redisplay();
            ordered = nativeDisplay?._orderedItems || [];
        }
        for (const item of ordered) {
            if (!item?.visible)
                continue;
            if (typeof item.getAppIds === 'function' && item._folder)
                out.push({ kind: 'folder-proxy', folderId: item.id, nativeFolder: item });
            else if (item.app)
                out.push({ kind: 'app', app: item.app });
        }
        return out.length > 0 ? out : this._appEntriesAZ.map(e => ({ kind: 'app', app: e.app }));
    }

    _resolveDeduplicatedSections(tab, cols) {
        const enabledQuick = tab.sectionOrder.filter(id =>
            (id === 'apps' && tab.showAppsSection) ||
            (id === 'pinned' && tab.showPinned) ||
            (id === 'recent' && tab.showRecent) ||
            (id === 'frequent' && tab.showFrequent)
        );
        const result = new Map();

        if (!tab.deduplicate || enabledQuick.length < 2) {
            for (const id of enabledQuick)
                result.set(id, this._getSectionItems(id, tab, cols));
            return result;
        }

        let participating = enabledQuick;
        if (enabledQuick.length >= 3) {
            const sel = new Set(tab.dedupSections);
            const filtered = enabledQuick.filter(id => sel.has(id));
            if (filtered.length >= 2)
                participating = filtered;
        }

        const prio = tab.dedupPriority || 'order';
        const chain = (prio !== 'order' && participating.includes(prio))
            ? [prio, ...participating.filter(id => id !== prio)]
            : participating;

        const seen = new Set();
        for (const id of chain) {
            const items = this._getSectionItems(id, tab, cols, seen);
            result.set(id, items);
            for (const entry of items) {
                if (entry.kind === 'user-folder')
                    entry.folder.apps.forEach(aid => seen.add(aid));
                else if (entry.app)
                    seen.add(entry.app.get_id());
            }
        }
        for (const id of enabledQuick) {
            if (!result.has(id))
                result.set(id, this._getSectionItems(id, tab, cols));
        }
        return result;
    }

    _buildAllAppsModeSwitch(tab) {
        const box = new St.BoxLayout({ style_class: 'fag-mode-switch', y_align: Clutter.ActorAlign.CENTER });
        for (const m of [{ id: 'native', label: 'Native' }, { id: 'az', label: 'A–Z' }]) {
            const btn = new St.Button({
                label: m.label,
                style_class: tab.allMode === m.id ? 'fag-mode-btn fag-mode-btn-active' : 'fag-mode-btn',
                can_focus: true,
                reactive: true,
                track_hover: true,
            });
            btn.connect('clicked', () => {
                if (tab.allMode === m.id)
                    return;
                const next = cloneUserTab(tab);
                next.allMode = m.id;
                this._saveUserCustomTab(next, { preserveScroll: true });
            });
            box.add_child(btn);
        }
        return box;
    }

    _buildVerticalSpec(filterId, query = '') {
        this._ensureSearchIndex();
        const activeTab = query.length === 0 ? this._getUserTab(filterId) : null;
        const m = activeTab ? this._computeTabMetrics(activeTab) : {
            ...this._computeFlatGridMetrics(),
            iconSize: this._getNativeIconSize(),
            showLabels: this._cfg.showLabels,
            showRunningDot: this._cfg.showRunningDot,
        };

        const sections = [];
        let emptyText = 'No apps found';
        let sectionSpacing = 20;
        let autoSelectFirst = false;

        if (query.length > 0) {
            const searchDesc = this._cfg.searchDescriptions;
            const prefix = [];
            const other = [];
            for (const e of this._appEntries) {
                if (e.nameLower.startsWith(query))
                    prefix.push({ kind: 'app', app: e.app });
                else if (e.nameLower.includes(query) || (searchDesc && (e.descLower.includes(query) || e.kwLower.includes(query))))
                    other.push({ kind: 'app', app: e.app });
            }
            sections.push({ id: 'main', items: [...prefix, ...other] });
            emptyText = `No apps match “${this._searchEntry.get_text()}”`;
            autoSelectFirst = true;
        } else if (activeTab?.useSections) {
            sectionSpacing = activeTab.sectionSpacing;
            const quickMap = this._resolveDeduplicatedSections(activeTab, m.columns);
            for (const sid of activeTab.sectionOrder) {
                const items = sid === 'all'
                    ? this._getSectionItems('all', activeTab, m.columns)
                    : (quickMap.get(sid) || []);
                const showSwitch = sid === 'all' && activeTab.showAll && activeTab.showModeSwitch;
                if (items.length === 0 && !showSwitch)
                    continue;
                sections.push({
                    id: sid,
                    title: activeTab.showHeaders ? (sid === 'apps' ? activeTab.name : USER_SECTION_LABELS[sid]) : '',
                    showSwitch,
                    items,
                    dndTab: sid === 'apps' ? activeTab : null,
                });
            }
            emptyText = `Enable at least one section in ${activeTab.name} settings`;
        } else if (activeTab) {
            sections.push({ id: 'main', items: this._getUserTabItems(activeTab), dndTab: activeTab });
            emptyText = `No apps in “${activeTab.name}” yet`;
        } else {
            let items = [];
            if (filterId === 'az') {
                items = this._appEntriesAZ.map(e => ({ kind: 'app', app: e.app }));
            } else if (filterId === 'pinned') {
                items = this._appFavorites.getFavorites().filter(Boolean).map(app => ({ kind: 'app', app }));
                emptyText = 'No pinned dock apps yet';
            } else {
                const ids = filterId === 'recent'
                    ? this._usageTracker.getMostRecentIds()
                    : this._usageTracker.getFrequentIds();
                items = ids.map(id => this._appEntryById.get(id)).filter(Boolean).map(e => ({ kind: 'app', app: e.app }));
                emptyText = filterId === 'recent' ? 'No recently used apps yet' : 'No frequently used apps yet';
            }
            sections.push({ id: 'main', items });
        }

        return { activeTab, m, sections, emptyText, sectionSpacing, autoSelectFirst };
    }

    _renderSectionsInto(targetBox, spec, { preview = false } = {}) {
        const { activeTab, m, sections, emptyText, sectionSpacing, autoSelectFirst } = spec;
        const pad = this._cfg.boxPadding;
        const boxStyle = `padding: 24px 0px ${Math.max(36, pad + 24)}px 0px; spacing: ${sectionSpacing}px;`;
        if (preview) {
            targetBox.set_style(boxStyle);
        } else if (boxStyle !== this._lastSectionsBoxStyle) {
            this._lastSectionsBoxStyle = boxStyle;
            targetBox.set_style(boxStyle);
        }

        if (preview)
            this._previewRenderCounts = new Map();

        const contentW = Math.max(240, (this._computeBoxMetrics()?.boxW || 900) - pad * 2);
        const gridW = m.columns * m.cellSize + Math.max(0, m.columns - 1) * m.colSpacing;
        let remaining = preview
            ? m.columns * (activeTab?.scrollMode === 'horizontal' && !activeTab?.useSections ? (m.rows || 4) : 6)
            : Infinity;
        let rendered = 0;

        for (const sec of sections) {
            if (remaining <= 0 || (sec.items.length === 0 && !sec.showSwitch))
                continue;
            const sectionBox = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                style_class: 'fag-custom-section',
                x_expand: true,
                y_expand: false,
            });
            if (sec.title || sec.showSwitch) {
                const headerRow = new St.BoxLayout({
                    style_class: 'fag-section-header',
                    x_expand: false,
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                });
                headerRow.set_style(`width: ${Math.min(gridW, Math.max(240, contentW - 24))}px;`);
                headerRow.add_child(new St.Label({
                    text: sec.title || '',
                    style_class: 'fag-section-title',
                    x_expand: true,
                    y_align: Clutter.ActorAlign.CENTER,
                }));
                if (!preview && sec.showSwitch && activeTab)
                    headerRow.add_child(this._buildAllAppsModeSwitch(activeTab));
                sectionBox.add_child(headerRow);
            }

            const items = preview ? sec.items.slice(0, remaining) : sec.items;
            remaining -= items.length;
            if (items.length > 0) {
                const gridLayout = new FlatAppGridLayout();
                gridLayout.configure({
                    columns: m.columns, cellSize: m.cellSize, colSpacing: m.colSpacing, rowSpacing: m.rowSpacing,
                    topPadding: (sec.title || sec.showSwitch) ? 6 : 0, bottomPadding: 8,
                });
                const sectionGrid = new St.Widget({
                    layout_manager: gridLayout,
                    reactive: Boolean(!preview && sec.dndTab),
                    x_expand: true, y_expand: false,
                    x_align: Clutter.ActorAlign.FILL, y_align: Clutter.ActorAlign.START,
                });
                if (!preview) {
                    if (sec.dndTab)
                        this._attachUserTabDnd(sectionGrid, sec.dndTab);
                    this._verticalGrids.push(sectionGrid);
                }
                sectionBox.add_child(sectionGrid);

                let currentRow = [];
                for (let i = 0; i < items.length; i++) {
                    const entry = items[i];
                    let tile = null;
                    if (preview) {
                        tile = this._getOrCreatePreviewTile(entry);
                    } else {
                        const scope = sec.id === 'all' ? 'main' : sec.id;
                        if (entry.kind === 'app')
                            tile = this._getOrCreateAppTile(scope, entry.app);
                        else if (entry.kind === 'folder-proxy')
                            tile = this._getOrCreateFolderProxy(entry.folderId, entry.nativeFolder);
                        else if (entry.kind === 'user-folder')
                            tile = this._getOrCreateUserTabFolderTile(entry.tab, entry.folder);
                    }
                    if (!tile)
                        continue;
                    tile._fagIndex = i;
                    if (!preview)
                        tile._fagSectionGrid = sectionGrid;
                    tile.get_parent()?.remove_child(tile);
                    sectionGrid.add_child(tile);
                    if (tile.icon && (preview || tile.icon.iconSize !== m.iconSize))
                        tile.icon.setIconSize?.(m.iconSize);
                    this._applyTileAppearance(tile, m.showLabels, m.showRunningDot);
                    if (!preview) {
                        this._verticalFlatTiles.push(tile);
                        currentRow.push(tile);
                        if (currentRow.length >= m.columns) {
                            this._verticalRows.push(currentRow);
                            currentRow = [];
                        }
                    }
                }
                if (!preview && currentRow.length > 0)
                    this._verticalRows.push(currentRow);
            }
            targetBox.add_child(sectionBox);
            rendered += 1;
        }

        if (rendered === 0) {
            if (preview) {
                targetBox.add_child(new St.Label({
                    text: emptyText, style_class: 'fag-empty-label', x_align: Clutter.ActorAlign.CENTER, x_expand: true,
                }));
            } else {
                this._emptyLabel.text = emptyText;
                targetBox.add_child(this._emptyLabel);
            }
        } else if (!preview && autoSelectFirst && this._verticalFlatTiles.length > 0) {
            this._selectVerticalTile(0);
        }
    }

    _populatePreviewBox(filterId) {
        if (!this._previewScrollView) {
            this._previewSectionsBox = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL, style_class: 'fag-custom-sections',
                x_expand: true, y_expand: false, x_align: Clutter.ActorAlign.FILL, y_align: Clutter.ActorAlign.START,
            });
            const previewContent = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                x_expand: true, y_expand: false, x_align: Clutter.ActorAlign.FILL, y_align: Clutter.ActorAlign.START,
            });
            previewContent.add_child(this._previewSectionsBox);
            this._previewScrollView = new St.ScrollView({
                visible: false, reactive: false, x_expand: true, y_expand: true, child: previewContent,
            });
            this._configureSmoothScrollView(this._previewScrollView, previewContent);
            this._previewScrollView.enable_mouse_scrolling = false;
            this._contentBin.add_child(this._previewScrollView);
        }
        this._clearPreviewBox();
        this._renderSectionsInto(this._previewSectionsBox, this._buildVerticalSpec(filterId, ''), { preview: true });
        this._previewScrollView.visible = true;
        if (this._previewScrollView.vadjustment)
            this._previewScrollView.vadjustment.value = 0;
        this._previewScrollView._fagUpdateFade?.();
    }

    _clearPreviewBox() {
        if (!this._previewSectionsBox)
            return;
        for (const tile of this._previewTileCache.values())
            tile.get_parent()?.remove_child(tile);
        this._previewSectionsBox.destroy_all_children();
    }

    _destroyPreviewTiles() {
        this._clearPreviewBox();
        for (const tile of this._previewTileCache.values())
            tile.destroy();
        this._previewTileCache.clear();
        this._previewRenderCounts = null;
    }

    _getOrCreatePreviewTile(entry) {
        let baseKey;
        if (entry.kind === 'app')
            baseKey = `app:${entry.app.get_id()}`;
        else if (entry.kind === 'folder-proxy')
            baseKey = `folder:${entry.folderId}`;
        else if (entry.kind === 'user-folder')
            baseKey = `ufolder:${entry.tab.id}:${entry.folder.id}`;
        else
            return null;

        let occ = 0;
        if (this._previewRenderCounts) {
            occ = this._previewRenderCounts.get(baseKey) || 0;
            this._previewRenderCounts.set(baseKey, occ + 1);
        }
        const key = `${baseKey}#${occ}`;
        let tile = this._previewTileCache.get(key);

        if (entry.kind === 'app') {
            if (!tile) {
                tile = new AppDisplay.AppIcon(entry.app, { isDraggable: false, expandTitleOnHover: false });
                this._previewTileCache.set(key, tile);
            }
            return tile;
        }

        if (entry.kind === 'folder-proxy') {
            if (!tile || tile._nativeFolder !== entry.nativeFolder) {
                tile?.destroy();
                tile = new NativeFolderProxyIcon(entry.nativeFolder, null);
                this._previewTileCache.set(key, tile);
            }
            return tile;
        }

        const sourceTile = this._getOrCreateUserTabFolderTile(entry.tab, entry.folder);
        if (!tile || tile._previewSourceTile !== sourceTile) {
            tile?.destroy();
            tile = new NativeFolderProxyIcon(sourceTile, null);
            tile._previewSourceTile = sourceTile;
            this._previewTileCache.set(key, tile);
        }
        return tile;
    }

    _renderActiveVerticalView({ filterId = this._activeFilter, preserveScroll = false } = {}) {
        const q = filterId === this._activeFilter ? this._searchQuery : '';
        const renderKey = `${filterId}|${q}|${this._dataVersion}|${this._usageTracker.version}|${this._cfg.showLabels}|${this._cfg.showRunningDot}`;
        if (renderKey === this._lastVerticalRenderKey && this._sectionsBox.get_n_children() > 0) {
            if (!preserveScroll && this._sharedScrollView.vadjustment)
                this._sharedScrollView.vadjustment.value = 0;
            this._sharedScrollView._fagUpdateFade?.();
            return;
        }
        this._lastVerticalRenderKey = renderKey;

        const prevScroll = preserveScroll ? (this._sharedScrollView?.vadjustment?.value || 0) : 0;
        this._clearVerticalContainers();
        this._renderSectionsInto(this._sectionsBox, this._buildVerticalSpec(filterId, q), { preview: false });

        const adj = this._sharedScrollView.vadjustment;
        if (adj) {
            if (preserveScroll && prevScroll > 0) {
                GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    if (this._sharedScrollView?.vadjustment) {
                        const a = this._sharedScrollView.vadjustment;
                        a.value = Math.min(prevScroll, Math.max(0, a.upper - a.page_size));
                    }
                    this._sharedScrollView?._fagUpdateFade?.();
                    return GLib.SOURCE_REMOVE;
                });
            } else {
                adj.value = 0;
            }
        }
        this._sharedScrollView._fagUpdateFade?.();
    }

    // ══════════════════════════════════════════════════════════════════
    // Vertical Custom-Tab DND (Reorder + Folder Creation/Add/Drag-Out)
    // ══════════════════════════════════════════════════════════════════

    _setDndDropTarget(tile) {
        if (this._dndDropTarget === tile)
            return;
        this._dndDropTarget?.remove_style_pseudo_class('drop');
        this._dndDropTarget = tile || null;
        this._dndDropTarget?.add_style_pseudo_class('drop');
    }

    _resolveDropAction(container, source, x, y) {
        const isFolder = Boolean(source?._isUserTabFolder);
        const dragId = isFolder ? source.id : source?.app?.get_id?.();
        if (!dragId)
            return null;

        const children = [];
        for (let c = container.get_first_child(); c !== null; c = c.get_next_sibling()) {
            if (c.visible && !c.has_style_class_name?.('fag-empty-label'))
                children.push(c);
        }
        children.sort((a, b) => (a._fagIndex ?? 0) - (b._fagIndex ?? 0));

        for (let i = 0; i < children.length; i++) {
            const tile = children[i];
            const box = tile.get_allocation_box();
            if (x >= box.x1 && x <= box.x2 && y >= box.y1 && y <= box.y2) {
                const rx = (x - box.x1) / Math.max(1, box.x2 - box.x1);
                const ry = (y - box.y1) / Math.max(1, box.y2 - box.y1);
                const inCenter = rx >= 0.22 && rx <= 0.78 && ry >= 0.22 && ry <= 0.78;
                const targetId = tile._isUserTabFolder ? tile.id : tile.app?.get_id?.();

                if (inCenter && !isFolder && targetId && targetId !== dragId) {
                    if (tile._isUserTabFolder)
                        return { type: 'add-to-folder', dragId, targetTile: tile, targetFolderId: tile.id };
                    if (tile.app)
                        return { type: 'create-folder', dragId, targetTile: tile, targetAppId: targetId, targetApp: tile.app };
                }
                return { type: 'reorder', dragId, targetTile: null, targetIndex: rx < 0.5 ? i : i + 1 };
            }
        }

        const layout = container.layout_manager;
        const cols = Math.max(1, layout?._columns || this._effectiveCols);
        const cell = layout?._cellSize || 112;
        const hGap = layout?._colSpacing ?? 36;
        const vGap = layout?._rowSpacing ?? 36;
        const leftOffset = Math.max(0, Math.floor(((container.width || 900) - (cols * cell + Math.max(0, cols - 1) * hGap)) / 2));
        const col = Math.max(0, Math.min(cols - 1, Math.round((x - leftOffset - cell / 2) / Math.max(1, cell + hGap))));
        const row = Math.max(0, Math.floor((y - (layout?._topPadding ?? 6)) / Math.max(1, cell + vGap)));
        return { type: 'reorder', dragId, targetTile: null, targetIndex: Math.min(children.length, row * cols + col) };
    }

    _attachUserTabDnd(container, tab) {
        container._delegate = {
            handleDragOver: (source, _actor, x, y) => {
                const liveTab = this._getUserTab(tab.id);
                if (!liveTab || liveTab.sortOrder !== 'manual') {
                    this._setDndDropTarget(null);
                    return DND.DragMotionResult.CONTINUE;
                }
                const valid = Boolean((source?.app && !source._isUserTabFolder) ||
                    (source?._isUserTabFolder && source._userTabId === liveTab.id));
                const action = valid ? this._resolveDropAction(container, source, x, y) : null;
                if (!action) {
                    this._setDndDropTarget(null);
                    return DND.DragMotionResult.CONTINUE;
                }
                this._setDndDropTarget(action.type === 'reorder' ? null : action.targetTile);
                return DND.DragMotionResult.MOVE_DROP;
            },

            acceptDrop: (source, _actor, x, y) => {
                this._setDndDropTarget(null);
                const liveTab = this._getUserTab(tab.id);
                if (!liveTab || liveTab.sortOrder !== 'manual')
                    return false;
                const valid = Boolean((source?.app && !source._isUserTabFolder) ||
                    (source?._isUserTabFolder && source._userTabId === liveTab.id));
                const action = valid ? this._resolveDropAction(container, source, x, y) : null;
                if (!action)
                    return false;

                const next = cloneUserTab(liveTab);
                const fromFolderId = source?._fagFromUserTabId === liveTab.id ? source._fagFromFolderId : null;

                if (action.type === 'create-folder') {
                    detachAppFromTabFolder(next, fromFolderId, action.dragId);
                    next.apps = next.apps.filter(id => id !== action.dragId);
                    const tIdx = next.apps.indexOf(action.targetAppId);
                    if (tIdx === -1)
                        return false;
                    const newFolder = {
                        id: `ufold-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
                        name: suggestFolderName([action.targetApp, source.app]),
                        apps: [action.targetAppId, action.dragId],
                    };
                    next.folders.push(newFolder);
                    next.apps.splice(tIdx, 1, newFolder.id);
                } else if (action.type === 'add-to-folder') {
                    if (fromFolderId === action.targetFolderId)
                        return false;
                    detachAppFromTabFolder(next, fromFolderId, action.dragId);
                    const tf = next.folders.find(f => f.id === action.targetFolderId);
                    if (!tf)
                        return false;
                    next.apps = next.apps.filter(id => id !== action.dragId);
                    if (!tf.apps.includes(action.dragId))
                        tf.apps.push(action.dragId);
                } else {
                    detachAppFromTabFolder(next, fromFolderId, action.dragId);
                    const oldIdx = next.apps.indexOf(action.dragId);
                    let targetIdx = Math.max(0, Math.min(next.apps.length, action.targetIndex));
                    if (oldIdx !== -1) {
                        next.apps.splice(oldIdx, 1);
                        if (oldIdx < targetIdx)
                            targetIdx -= 1;
                    }
                    next.apps.splice(Math.max(0, Math.min(next.apps.length, targetIdx)), 0, action.dragId);
                }

                // Defer re-render so DND._dragComplete finishes cleanly on the dragged actor
                GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                    this._saveUserCustomTab(next, { preserveScroll: true });
                    return GLib.SOURCE_REMOVE;
                });
                return true;
            },
        };
    }

    // ══════════════════════════════════════════════════════════════════
    // Unified Keyboard Navigation (1 Vertical Navigator + 1 Paged Navigator)
    // ══════════════════════════════════════════════════════════════════

    _activateTile(tile) {
        if (!tile)
            return;
        if (typeof tile.open === 'function')
            tile.open();
        else if (tile.app)
            this._launchApp(tile.app, false);
        else if (typeof tile.activate === 'function')
            tile.activate(1);
    }

    _selectVerticalTile(index) {
        this._clearVerticalSelection();
        if (index < 0 || index >= this._verticalFlatTiles.length)
            return;
        this._verticalSelectedIndex = index;
        const tile = this._verticalFlatTiles[index];
        tile.add_style_pseudo_class('selected');

        const adj = this._sharedScrollView?.vadjustment;
        const scrollH = this._sharedScrollView?.height || 0;
        if (adj && scrollH > 0) {
            const [, scrollY] = this._sharedScrollView.get_transformed_position();
            const [, tileY] = tile.get_transformed_position();
            const [, tileH] = tile.get_transformed_size();
            const relTop = tileY - scrollY;
            const margin = 52;
            if (relTop < margin)
                adj.value = Math.max(0, adj.value - (margin - relTop));
            else if (relTop + tileH > scrollH - margin)
                adj.value = Math.min(Math.max(0, adj.upper - adj.page_size), adj.value + (relTop + tileH - (scrollH - margin)));
        }
    }

    _handleVerticalNavigationKey(symbol) {
        const total = this._verticalFlatTiles.length;
        if (total === 0)
            return false;

        if (symbol === Clutter.KEY_Return || symbol === Clutter.KEY_KP_Enter) {
            if (this._verticalSelectedIndex < 0 && this._searchQuery.length === 0)
                return false;
            const idx = this._verticalSelectedIndex >= 0 ? this._verticalSelectedIndex : 0;
            const tile = this._verticalFlatTiles[idx];
            this._clearVerticalSelection();
            this._activateTile(tile);
            return true;
        }

        const isArrow = symbol === Clutter.KEY_Down || symbol === Clutter.KEY_Right ||
            symbol === Clutter.KEY_Up || symbol === Clutter.KEY_Left;
        if (!isArrow)
            return false;

        if (this._verticalSelectedIndex === -1) {
            this._selectVerticalTile((symbol === Clutter.KEY_Down || symbol === Clutter.KEY_Right) ? 0 : total - 1);
            return true;
        }
        if (symbol === Clutter.KEY_Right) {
            this._selectVerticalTile((this._verticalSelectedIndex + 1) % total);
            return true;
        }
        if (symbol === Clutter.KEY_Left) {
            this._selectVerticalTile((this._verticalSelectedIndex - 1 + total) % total);
            return true;
        }

        const curTile = this._verticalFlatTiles[this._verticalSelectedIndex];
        let rowIdx = -1;
        let colIdx = 0;
        for (let r = 0; r < this._verticalRows.length; r++) {
            const c = this._verticalRows[r].indexOf(curTile);
            if (c !== -1) {
                rowIdx = r;
                colIdx = c;
                break;
            }
        }
        if (rowIdx === -1)
            return false;

        const targetRow = this._verticalRows[symbol === Clutter.KEY_Down
            ? Math.min(this._verticalRows.length - 1, rowIdx + 1)
            : Math.max(0, rowIdx - 1)];
        const flatIdx = this._verticalFlatTiles.indexOf(targetRow[Math.min(colIdx, targetRow.length - 1)]);
        if (flatIdx !== -1)
            this._selectVerticalTile(flatIdx);
        return true;
    }

    _clearGridSelection() {
        this._gridSelectedTile?.remove_style_pseudo_class('selected');
        this._gridSelectedTile = null;
        this._gridSelectedIndex = -1;
    }

    _selectGridItem(items, index) {
        this._clearGridSelection();
        if (!items || index < 0 || index >= items.length)
            return;
        this._gridSelectedTile = items[index];
        this._gridSelectedIndex = index;
        this._gridSelectedTile.add_style_pseudo_class('selected');
    }

    _handleGridNavigationKey(symbol, appDisplay) {
        const grid = appDisplay?._grid;
        if (!grid)
            return false;

        const page = grid.currentPage;
        const nPages = grid.nPages || 1;
        const items = grid.getItemsAtPage(page) || [];
        if (items.length === 0)
            return false;

        if (symbol === Clutter.KEY_Return || symbol === Clutter.KEY_KP_Enter) {
            if (!this._gridSelectedTile)
                return false;
            const tile = this._gridSelectedTile;
            this._clearGridSelection();
            this._activateTile(tile);
            return true;
        }

        const isArrow = symbol === Clutter.KEY_Down || symbol === Clutter.KEY_Right ||
            symbol === Clutter.KEY_Up || symbol === Clutter.KEY_Left;
        if (!isArrow)
            return false;

        if (this._gridSelectedIndex === -1) {
            this._selectGridItem(items, (symbol === Clutter.KEY_Down || symbol === Clutter.KEY_Right) ? 0 : items.length - 1);
            return true;
        }

        const cols = Math.max(1, grid.layoutManager?.columns_per_page || this._effectiveCols);
        let next = this._gridSelectedIndex;
        if (symbol === Clutter.KEY_Right) {
            if (next + 1 < items.length) {
                next += 1;
            } else if (page + 1 < nPages) {
                appDisplay.goToPage(page + 1, true);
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
                appDisplay.goToPage(page - 1, true);
                const prevItems = grid.getItemsAtPage(page - 1) || [];
                if (prevItems.length > 0)
                    this._selectGridItem(prevItems, prevItems.length - 1);
                return true;
            } else {
                next = items.length - 1;
            }
        } else if (symbol === Clutter.KEY_Down) {
            next = Math.min(items.length - 1, next + cols);
        } else {
            next = Math.max(0, next - cols);
        }

        this._selectGridItem(items, next);
        return true;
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
            if (this._verticalSelectedIndex !== -1) {
                this._clearVerticalSelection();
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
            if ((symbol === Clutter.KEY_Return || symbol === Clutter.KEY_KP_Enter) &&
                this._gnomeSearchResults && this._cfg.launchFirstOnEnter) {
                const defId = this._gnomeSearchResults._defaultResult?.metaInfo?.id;
                if (defId && this._appEntryById.has(defId))
                    this._usageTracker?.recordLaunch(defId);
                this._gnomeSearchResults.activateDefault();
                return Clutter.EVENT_STOP;
            }
            const focus = global.stage.get_key_focus();
            if (focus && this._gnomeSearchWrapper?.contains(focus))
                return Clutter.EVENT_PROPAGATE;
        } else if (this._handleTabSwitchKey(symbol, event.get_state())) {
            return Clutter.EVENT_STOP;
        }

        const activePaged = this._getActivePagedDisplay();
        if (activePaged) {
            if (this._handleGridNavigationKey(symbol, activePaged))
                return Clutter.EVENT_STOP;
        } else if (this._handleVerticalNavigationKey(symbol)) {
            return Clutter.EVENT_STOP;
        }

        if (this._cfg.showSearch) {
            const clutterText = this._searchEntry.clutter_text;
            if (global.stage.get_key_focus() !== clutterText) {
                const hasMod = (event.get_state() & (Clutter.ModifierType.CONTROL_MASK | Clutter.ModifierType.MOD1_MASK)) !== 0;
                const unichar = event.get_key_unicode();
                if (!hasMod && unichar && unichar.charCodeAt(0) >= 32) {
                    clutterText.grab_key_focus();
                    this._searchEntry.set_text((this._searchEntry.get_text() || '') + unichar);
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
        const timestamp = global.get_current_time();
        const id = app.get_id?.();
        if (id)
            this._usageTracker?.recordLaunch(id);
        if (this._cfg.closeOnLaunch)
            this.close(false);

        if (newWindow) {
            app.open_new_window(-1);
            return;
        }
        const windows = app.get_windows?.() || [];
        if (windows.length > 0)
            Main.activateWindow(windows[0], timestamp);
        else if (typeof app.activate_full === 'function')
            app.activate_full(-1, timestamp);
        else
            app.activate();
    }

    destroy() {
        for (const prop of ['_layoutIdleId', '_cacheTrimTimeoutId', '_edgeHintTimerId']) {
            if (this[prop]) {
                GLib.source_remove(this[prop]);
                this[prop] = 0;
            }
        }
        if (this._isOpen)
            this.close(true);
        if (this._cacheTrimTimeoutId) {
            GLib.source_remove(this._cacheTrimTimeoutId);
            this._cacheTrimTimeoutId = 0;
        }
        if (this._tabSwipeTracker) {
            this._tabSwipeTracker.enabled = false;
            this._tabSwipeTracker.destroy();
            this._tabSwipeTracker = null;
        }
        this._carouselAdj = null;
        this._destroyPreviewTiles();
        this._previewScrollView?.destroy();
        this._previewScrollView = null;
        this._previewSectionsBox = null;

        const disconnect = (obj, prop) => {
            if (obj && this[prop]) {
                obj.disconnect(this[prop]);
                this[prop] = 0;
            }
        };
        disconnect(this._appSystem, '_installedChangedId');
        disconnect(this._appFavorites, '_favoritesChangedId');
        disconnect(this._folderSettings, '_customFoldersChangedId');
        disconnect(global.settings, '_customLayoutChangedId');
        disconnect(this._interfaceSettings, '_interfaceChangedId');
        disconnect(this._settings, '_settingsChangedId');
        disconnect(Main.overview, '_dragBeginId');
        disconnect(Main.overview, '_dragEndId');
        disconnect(Main.overview, '_dragCancelId');
        disconnect(this._nativeAppDisplay, '_nativeViewLoadedId');

        if (this._ownsUsageTracker)
            this._usageTracker?.destroy();
        this._usageTracker = null;
        this._folderSettings = null;
        this._interfaceSettings = null;

        this._setDndDropTarget(null);
        this._detachPinnedFolderTile();
        this._pinnedFolderTile?.destroy();
        this._pinnedFolderTile = null;

        for (const tile of this._userTabFolderCache.values())
            tile.destroy();
        this._userTabFolderCache.clear();
        this._clearVerticalContainers();
        this._clearCustomFolderProxies();
        this._invalidateSearchIndex();

        this._emptyLabel?.destroy();
        this._emptyLabel = null;

        this._destroyGnomeSearchResults();

        this._destroyManagedAppDisplay(this._userTabAppDisplay);
        this._userTabAppDisplay = null;
        this._destroyManagedAppDisplay(this._nativeAppDisplay);
        this._nativeAppDisplay = null;
        this._backdrop?.destroy();
        this._backdrop = null;
        this._container = null;
        this._settings = null;
    }
}
