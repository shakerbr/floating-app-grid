import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

const STORE_VERSION = 1;
const SAVE_DEBOUNCE_SECONDS = 15;
const FOCUS_COOLDOWN_MS = 30 * 1000;
const MAX_ACTIVE_SLICE_SEC = 1800; // cap single unattended focus slice to 30 min
const FRECENCY_HALF_LIFE_DAYS = 14;
const MAX_TRACKED_APPS = 300;

export class AppUsageTracker {
    constructor() {
        this._appSystem = Shell.AppSystem.get_default();
        this._windowTracker = Shell.WindowTracker.get_default();

        const stateDir = GLib.build_filenamev([GLib.get_user_state_dir(), 'floating-app-grid']);
        GLib.mkdir_with_parents(stateDir, 0o755);
        this._storePath = GLib.build_filenamev([stateDir, 'app-usage.json']);
        this._storeFile = Gio.File.new_for_path(this._storePath);

        this._records = new Map(); // appId -> { lastUsed, launchCount, focusCount, activeSeconds }
        this._lastFocusCountAt = new Map(); // appId -> ms (30s anti-spam cooldown)
        this._activeAppId = null;
        this._activeSinceMs = 0;
        this._dirty = false;
        this._needsPrune = true;
        this._saveTimeoutId = 0;
        this._runningIds = new Set();

        this._load();
        this._seedIfEmpty();
        this.pruneDeletedApps(true);

        // Snapshot currently running apps so we only count future STOPPED -> RUNNING transitions as launches
        for (const app of this._appSystem.get_running()) {
            const id = this._getValidAppId(app);
            if (id)
                this._runningIds.add(id);
        }

        const currentFocus = this._windowTracker.focus_app;
        const focusId = this._getValidAppId(currentFocus);
        if (focusId) {
            this._activeAppId = focusId;
            this._activeSinceMs = Date.now();
        }

        this._focusChangedId = this._windowTracker.connect('notify::focus-app', () => {
            this._onFocusChanged();
        });

        this._appStateChangedId = this._appSystem.connect('app-state-changed', (_sys, app) => {
            this._onAppStateChanged(app);
        });

        this._installedChangedId = this._appSystem.connect('installed-changed', () => {
            this._needsPrune = true;
            this.pruneDeletedApps(true);
        });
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
        if (info && !info.should_show())
            return null;
        return id;
    }

    _isInstalledAndVisible(id) {
        if (!id)
            return false;
        try {
            const app = this._appSystem.lookup_app(id);
            if (!app)
                return false;
            const info = app.get_app_info?.();
            if (info && !info.should_show())
                return false;
            return true;
        } catch (_e) {
            return false;
        }
    }

    _getOrCreateRecord(id) {
        let rec = this._records.get(id);
        if (!rec) {
            rec = {
                lastUsed: 0,
                launchCount: 0,
                focusCount: 0,
                activeSeconds: 0,
            };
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
            const text = new TextDecoder('utf-8').decode(bytes);
            const data = JSON.parse(text);
            if (!data || typeof data !== 'object' || !data.apps || typeof data.apps !== 'object')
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

        // Seed with currently running apps first
        for (const app of this._appSystem.get_running()) {
            const id = this._getValidAppId(app);
            if (!id)
                continue;
            const rec = this._getOrCreateRecord(id);
            rec.lastUsed = now - offset * 1000;
            rec.launchCount = Math.max(rec.launchCount, 1);
            offset += 1;
        }

        // Seed initial baseline from GNOME AppUsage so first-run tabs aren't empty
        try {
            const usage = Shell.AppUsage.get_default();
            const mostUsed = usage ? usage.get_most_used() : [];
            const total = mostUsed.length;
            for (let i = 0; i < total; i++) {
                const id = this._getValidAppId(mostUsed[i]);
                if (!id)
                    continue;
                const rec = this._getOrCreateRecord(id);
                if (rec.lastUsed === 0)
                    rec.lastUsed = now - (offset + i + 1) * 60000;
                rec.launchCount = Math.max(rec.launchCount, Math.max(1, Math.ceil((total - i) / 3)));
            }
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
            this._scheduleSave();
        }
    }

    _onFocusChanged() {
        const now = Date.now();
        this._creditActiveTime(now);

        const app = this._windowTracker.focus_app;
        const id = this._getValidAppId(app);
        this._activeAppId = id;
        this._activeSinceMs = id ? now : 0;

        if (!id)
            return;

        const rec = this._getOrCreateRecord(id);
        rec.lastUsed = now;

        const prevCountAt = this._lastFocusCountAt.get(id) || 0;
        if (now - prevCountAt >= FOCUS_COOLDOWN_MS) {
            rec.focusCount += 1;
            this._lastFocusCountAt.set(id, now);
        }

        this._scheduleSave();
    }

    _onAppStateChanged(app) {
        if (!app)
            return;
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

        // Trim oldest entries if store ever grows past MAX_TRACKED_APPS
        if (this._records.size > MAX_TRACKED_APPS) {
            const sorted = [...this._records.entries()]
                .sort((a, b) => b[1].lastUsed - a[1].lastUsed)
                .slice(0, MAX_TRACKED_APPS);
            this._records = new Map(sorted);
            removed = true;
        }

        if (removed)
            this._scheduleSave();
    }

    getMostRecentIds() {
        this.pruneDeletedApps();
        return [...this._records.entries()]
            .filter(([, rec]) => rec.lastUsed > 0)
            .sort((a, b) => b[1].lastUsed - a[1].lastUsed)
            .map(([id]) => id);
    }

    getFrequentIds() {
        this.pruneDeletedApps();
        const now = Date.now();
        const msPerDay = 86400 * 1000;

        const scored = [];
        for (const [id, rec] of this._records.entries()) {
            const base =
                rec.launchCount * 3.0 +
                rec.focusCount * 1.0 +
                Math.min(rec.activeSeconds / 300, 120);
            if (base <= 0)
                continue;
            const ageDays = rec.lastUsed > 0 ? Math.max(0, (now - rec.lastUsed) / msPerDay) : 30;
            const decay = Math.pow(0.5, ageDays / FRECENCY_HALF_LIFE_DAYS);
            scored.push([id, base * decay, rec.lastUsed]);
        }

        scored.sort((a, b) => (b[1] - a[1]) || (b[2] - a[2]));
        return scored.map(([id]) => id);
    }

    _scheduleSave() {
        this._dirty = true;
        if (this._saveTimeoutId)
            return;
        this._saveTimeoutId = GLib.timeout_add_seconds(
            GLib.PRIORITY_LOW,
            SAVE_DEBOUNCE_SECONDS,
            () => {
                this._saveTimeoutId = 0;
                this._saveAsync();
                return GLib.SOURCE_REMOVE;
            }
        );
    }

    _serializePayload() {
        const appsObj = {};
        for (const [id, rec] of this._records.entries())
            appsObj[id] = rec;

        return JSON.stringify({
            version: STORE_VERSION,
            apps: appsObj,
        });
    }

    _saveAsync() {
        if (!this._dirty || !this._storeFile)
            return;
        this._dirty = false;

        try {
            const bytes = new GLib.Bytes(new TextEncoder().encode(this._serializePayload()));
            this._storeFile.replace_contents_bytes_async(
                bytes,
                null,
                false,
                Gio.FileCreateFlags.REPLACE_DESTINATION,
                null,
                (file, res) => {
                    try {
                        file.replace_contents_finish(res);
                    } catch (e) {
                        logError(e, 'FloatingAppGrid: async save failed');
                    }
                }
            );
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

        if (this._focusChangedId && this._windowTracker) {
            this._windowTracker.disconnect(this._focusChangedId);
            this._focusChangedId = 0;
        }
        if (this._appStateChangedId && this._appSystem) {
            this._appSystem.disconnect(this._appStateChangedId);
            this._appStateChangedId = 0;
        }
        if (this._installedChangedId && this._appSystem) {
            this._appSystem.disconnect(this._installedChangedId);
            this._installedChangedId = 0;
        }

        this._windowTracker = null;
        this._appSystem = null;
        this._records.clear();
        this._lastFocusCountAt.clear();
        this._runningIds.clear();
    }
}
