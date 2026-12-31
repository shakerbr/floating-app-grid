import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

const STORE_VERSION = 1;
const SAVE_DEBOUNCE_SECONDS = 15;
const FOCUS_COOLDOWN_MS = 30 * 1000;
const MAX_ACTIVE_SLICE_SEC = 1800;
const FRECENCY_HALF_LIFE_DAYS = 14;
const FREQUENT_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_TRACKED_APPS = 300;

export class AppUsageTracker {
    constructor() {
        this._appSystem = Shell.AppSystem.get_default();
        this._windowTracker = Shell.WindowTracker.get_default();

        const stateDir = GLib.build_filenamev([GLib.get_user_state_dir(), 'floating-app-grid']);
        GLib.mkdir_with_parents(stateDir, 0o755);
        this._storePath = GLib.build_filenamev([stateDir, 'app-usage.json']);
        this._storeFile = Gio.File.new_for_path(this._storePath);

        this._records = new Map();
        this._lastFocusCountAt = new Map();
        this._runningIds = new Set();
        this._validAppIds = new Set();
        this._activeAppId = null;
        this._activeSinceMs = 0;
        this._dirty = false;
        this._needsPrune = true;
        this._saveTimeoutId = 0;

        this._version = 1;
        this._cachedRecent = null;
        this._cachedFrequent = null;
        this._cachedFrequentAt = 0;

        this._rebuildValidAppSet();
        this._load();
        this._seedIfEmpty();
        this.pruneDeletedApps(true);

        for (const app of this._appSystem.get_running()) {
            const id = this._getValidAppId(app);
            if (id)
                this._runningIds.add(id);
        }

        const focusId = this._getValidAppId(this._windowTracker.focus_app);
        if (focusId) {
            this._activeAppId = focusId;
            this._activeSinceMs = Date.now();
        }

        this._focusChangedId = this._windowTracker.connect('notify::focus-app', () => this._onFocusChanged());
        this._appStateChangedId = this._appSystem.connect('app-state-changed', (_s, app) => this._onAppStateChanged(app));
        this._installedChangedId = this._appSystem.connect('installed-changed', () => {
            this._rebuildValidAppSet();
            this._needsPrune = true;
            this.pruneDeletedApps(true);
        });
    }

    _rebuildValidAppSet() {
        this._validAppIds.clear();
        for (const appInfo of this._appSystem.get_installed()) {
            let id;
            try {
                id = appInfo?.get_id?.();
            } catch (_e) {
                continue;
            }
            if (id && !id.startsWith('window:') && appInfo.should_show())
                this._validAppIds.add(id);
        }
    }

    get version() {
        return this._version;
    }

    _invalidateCaches() {
        this._version += 1;
        this._cachedRecent = null;
        this._cachedFrequent = null;
        this._cachedFrequentAt = 0;
    }

    _getValidAppId(app) {
        if (!app)
            return null;
        let id;
        try {
            id = app.get_id?.();
        } catch (_e) {
            return null;
        }
        if (!id || id.startsWith('window:'))
            return null;
        const info = app.get_app_info?.();
        return (!info || info.should_show()) ? id : null;
    }

    _isInstalledAndVisible(id) {
        return Boolean(id && this._validAppIds.has(id));
    }

    _getOrCreateRecord(id) {
        let rec = this._records.get(id);
        if (!rec) {
            rec = { lastUsed: 0, launchCount: 0, focusCount: 0, activeSeconds: 0 };
            this._records.set(id, rec);
        }
        return rec;
    }

    _load() {
        try {
            if (!GLib.file_test(this._storePath, GLib.FileTest.EXISTS))
                return;
            const [ok, bytes] = GLib.file_get_contents(this._storePath);
            if (!ok || !bytes)
                return;
            const data = JSON.parse(new TextDecoder('utf-8').decode(bytes));
            if (!data?.apps || typeof data.apps !== 'object')
                return;
            for (const [id, raw] of Object.entries(data.apps)) {
                if (!raw || typeof raw !== 'object')
                    continue;
                this._records.set(id, {
                    lastUsed: Number.isFinite(raw.lastUsed) ? raw.lastUsed : 0,
                    launchCount: Number.isFinite(raw.launchCount) ? Math.max(0, raw.launchCount) : 0,
                    focusCount: Number.isFinite(raw.focusCount) ? Math.max(0, raw.focusCount) : 0,
                    activeSeconds: Number.isFinite(raw.activeSeconds) ? Math.max(0, raw.activeSeconds) : 0,
                });
            }
        } catch (e) {
            logError(e, 'FloatingAppGrid: failed to load persistent app usage');
        }
    }

    _seedIfEmpty() {
        if (this._records.size > 0)
            return;
        const now = Date.now();
        let offset = 0;
        for (const app of this._appSystem.get_running()) {
            const id = this._getValidAppId(app);
            if (!id)
                continue;
            const rec = this._getOrCreateRecord(id);
            rec.lastUsed = now - offset++ * 1000;
            rec.launchCount = Math.max(rec.launchCount, 1);
        }
        try {
            const mostUsed = Shell.AppUsage.get_default()?.get_most_used() || [];
            mostUsed.forEach((app, i) => {
                const id = this._getValidAppId(app);
                if (!id)
                    return;
                const rec = this._getOrCreateRecord(id);
                if (rec.lastUsed === 0)
                    rec.lastUsed = now - (offset + i + 1) * 60000;
                rec.launchCount = Math.max(rec.launchCount, Math.max(1, Math.ceil((mostUsed.length - i) / 3)));
            });
        } catch (_e) {
            // ignore
        }
        if (this._records.size > 0)
            this._scheduleSave();
    }

    _creditActiveTime(now) {
        if (!this._activeAppId || !this._activeSinceMs)
            return;
        const elapsedSec = Math.floor((now - this._activeSinceMs) / 1000);
        if (elapsedSec >= 3 && this._isInstalledAndVisible(this._activeAppId)) {
            const rec = this._getOrCreateRecord(this._activeAppId);
            rec.activeSeconds += Math.min(elapsedSec, MAX_ACTIVE_SLICE_SEC);
            rec.lastUsed = Math.max(rec.lastUsed, now);
            this._invalidateCaches();
            this._scheduleSave();
        }
    }

    _onFocusChanged() {
        const now = Date.now();
        this._creditActiveTime(now);
        const id = this._getValidAppId(this._windowTracker.focus_app);
        this._activeAppId = id;
        this._activeSinceMs = id ? now : 0;
        if (!id)
            return;

        const rec = this._getOrCreateRecord(id);
        rec.lastUsed = now;
        if (now - (this._lastFocusCountAt.get(id) || 0) >= FOCUS_COOLDOWN_MS) {
            rec.focusCount += 1;
            this._lastFocusCountAt.set(id, now);
        }
        this._invalidateCaches();
        this._scheduleSave();
    }

    _onAppStateChanged(app) {
        const id = this._getValidAppId(app);
        if (!id)
            return;
        const state = app.get_state();
        if (state === Shell.AppState.RUNNING) {
            if (!this._runningIds.has(id)) {
                this._runningIds.add(id);
                this.recordLaunch(id);
            }
        } else if (state === Shell.AppState.STOPPED) {
            this._runningIds.delete(id);
        }
    }

    recordLaunch(appId) {
        if (!this._isInstalledAndVisible(appId))
            return;
        const now = Date.now();
        const rec = this._getOrCreateRecord(appId);
        rec.lastUsed = now;
        rec.launchCount += 1;
        this._lastFocusCountAt.set(appId, now);
        this._invalidateCaches();
        this._scheduleSave();
    }

    pruneDeletedApps(force = false) {
        if (!force && !this._needsPrune)
            return;
        this._needsPrune = false;

        let removed = false;
        for (const id of [...this._records.keys()]) {
            if (!this._isInstalledAndVisible(id)) {
                this._records.delete(id);
                this._lastFocusCountAt.delete(id);
                this._runningIds.delete(id);
                if (this._activeAppId === id) {
                    this._activeAppId = null;
                    this._activeSinceMs = 0;
                }
                removed = true;
            }
        }
        if (this._records.size > MAX_TRACKED_APPS) {
            this._records = new Map([...this._records.entries()]
                .sort((a, b) => b[1].lastUsed - a[1].lastUsed)
                .slice(0, MAX_TRACKED_APPS));
            removed = true;
        }
        if (removed) {
            this._invalidateCaches();
            this._scheduleSave();
        }
    }

    getMostRecentIds() {
        this.pruneDeletedApps();
        if (!this._cachedRecent) {
            this._cachedRecent = [...this._records.entries()]
                .filter(([, rec]) => rec.lastUsed > 0)
                .sort((a, b) => b[1].lastUsed - a[1].lastUsed)
                .map(([id]) => id);
        }
        return this._cachedRecent;
    }

    getFrequentIds() {
        this.pruneDeletedApps();
        const now = Date.now();
        if (this._cachedFrequent && (now - this._cachedFrequentAt) < FREQUENT_CACHE_TTL_MS)
            return this._cachedFrequent;

        const msPerDay = 86400 * 1000;
        const scored = [];
        for (const [id, rec] of this._records.entries()) {
            const base = rec.launchCount * 3.0 + rec.focusCount + Math.min(rec.activeSeconds / 300, 120);
            if (base <= 0)
                continue;
            const ageDays = rec.lastUsed > 0 ? Math.max(0, (now - rec.lastUsed) / msPerDay) : 30;
            scored.push([id, base * Math.pow(0.5, ageDays / FRECENCY_HALF_LIFE_DAYS), rec.lastUsed]);
        }
        scored.sort((a, b) => (b[1] - a[1]) || (b[2] - a[2]));
        this._cachedFrequent = scored.map(([id]) => id);
        this._cachedFrequentAt = now;
        return this._cachedFrequent;
    }

    _scheduleSave() {
        this._dirty = true;
        if (this._saveTimeoutId)
            return;
        this._saveTimeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, SAVE_DEBOUNCE_SECONDS, () => {
            this._saveTimeoutId = 0;
            this._saveAsync();
            return GLib.SOURCE_REMOVE;
        });
    }

    _serializePayload() {
        return JSON.stringify({ version: STORE_VERSION, apps: Object.fromEntries(this._records) });
    }

    _saveAsync() {
        if (!this._dirty || !this._storeFile)
            return;
        this._dirty = false;
        try {
            const bytes = new GLib.Bytes(new TextEncoder().encode(this._serializePayload()));
            this._storeFile.replace_contents_bytes_async(bytes, null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null, (file, res) => {
                try {
                    file.replace_contents_finish(res);
                } catch (e) {
                    logError(e, 'FloatingAppGrid: async save failed');
                }
            });
        } catch (e) {
            logError(e, 'FloatingAppGrid: failed to start async save');
        }
    }

    saveNow() {
        if (!this._dirty)
            return;
        this._dirty = false;
        try {
            GLib.file_set_contents(this._storePath, this._serializePayload());
        } catch (e) {
            logError(e, 'FloatingAppGrid: failed to save persistent app usage');
        }
    }

    destroy() {
        this._creditActiveTime(Date.now());
        if (this._saveTimeoutId) {
            GLib.source_remove(this._saveTimeoutId);
            this._saveTimeoutId = 0;
        }
        this.saveNow();

        if (this._focusChangedId && this._windowTracker)
            this._windowTracker.disconnect(this._focusChangedId);
        if (this._appStateChangedId && this._appSystem)
            this._appSystem.disconnect(this._appStateChangedId);
        if (this._installedChangedId && this._appSystem)
            this._appSystem.disconnect(this._installedChangedId);

        this._focusChangedId = 0;
        this._appStateChangedId = 0;
        this._installedChangedId = 0;
        this._windowTracker = null;
        this._appSystem = null;
        this._records.clear();
        this._lastFocusCountAt.clear();
        this._runningIds.clear();
        this._validAppIds.clear();
        this._cachedRecent = null;
        this._cachedFrequent = null;
    }
}
