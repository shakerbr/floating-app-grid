import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { ControlsState } from 'resource:///org/gnome/shell/ui/overviewControls.js';
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';

import { FloatingAppGridOverlay } from './overlay.js';
import { AppUsageTracker } from './usageTracker.js';

const SHELL_KEYBINDINGS_SCHEMA = 'org.gnome.shell.keybindings';

export default class FloatingAppGridExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._controls = Main.overview._overview.controls;
        this._patches = [];
        this._syncingButton = false;
        this._bypassIntercept = false;
        this._pendingToggleId = 0;

        // Long-press Super key state
        this._superPollId = 0;
        this._superPollIntervalMs = 0;
        this._superSignals = [];
        this._sessionModeId = 0;
        this._shellKeybindingsSettings = null;
        this._eventFilterId = 0;
        this._superHeld = false;
        this._superCancelled = false;
        this._superLongPressFired = false;
        this._superPressTimeUs = 0;
        this._pendingReleaseLongPressUntilUs = 0;
        this._superLongPressTimerId = 0;
        this._suppressNextOverlayKey = false;
        this._suppressResetTimerId = 0;
        this._superKeymap = null;
        this._superKeymapSigId = 0;

        // Start lightweight usage tracker at login (~20KB, zero Clutter actors),
        // and construct FloatingAppGridOverlay lazily on first open (0 MB boot UI RAM!).
        this._usageTracker = new AppUsageTracker();
        this._overlay = null;

        Main.wm.allowKeybinding(
            'overlay-key',
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP
        );

        this._patchTriggers();
        this._hookSystemAppShortcut();
        this._longPressSettingId = this._settings.connect('changed::super-long-press-enabled', () => {
            this._syncSuperLongPressFilter();
        });
        this._syncSuperLongPressFilter();
    }

    disable() {
        if (this._longPressSettingId && this._settings) {
            this._settings.disconnect(this._longPressSettingId);
            this._longPressSettingId = 0;
        }
        this._removeSuperLongPressFilter();
        this._clearSource('_pendingToggleId');
        this._restoreSystemAppShortcut();
        this._unpatchTriggers();

        Main.wm.allowKeybinding('overlay-key', Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW);

        this._overlay?.destroy();
        this._overlay = null;
        this._usageTracker?.destroy();
        this._usageTracker = null;
        this._shellKeybindingsSettings = null;
        this._controls = null;
        this._settings = null;
    }

    _ensureOverlay() {
        if (!this._overlay && this._settings) {
            this._overlay = new FloatingAppGridOverlay(
                this._settings,
                isOpen => { if (!isOpen) this._resetShowAppsButton(); },
                () => this._handleSuperWhileOpen(),
                this._usageTracker
            );
        }
        return this._overlay;
    }

    _clearSource(prop) {
        if (this[prop]) {
            GLib.source_remove(this[prop]);
            this[prop] = 0;
        }
    }

    _patchMethod(obj, prop, makeWrapper) {
        const hasOwn = Object.prototype.hasOwnProperty.call(obj, prop);
        const orig = obj[prop];
        obj[prop] = makeWrapper(orig);
        this._patches.push({ obj, prop, hasOwn, orig });
        return orig;
    }

    _unpatchTriggers() {
        while (this._patches.length > 0) {
            const { obj, prop, hasOwn, orig } = this._patches.pop();
            if (hasOwn)
                obj[prop] = orig;
            else
                delete obj[prop];
        }
        this._origOverviewShow = null;
        this._origOverviewHide = null;
    }

    _scheduleToggle(forceOpen = false, openedBySwipe = false) {
        if (this._pendingToggleId)
            return;
        this._pendingToggleId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._pendingToggleId = 0;
            this._resetShowAppsButton();
            const overlay = this._ensureOverlay();
            if (overlay) {
                if (forceOpen)
                    overlay.open({ openedBySwipe });
                else
                    overlay.toggle({ openedBySwipe });
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _getShellKeybindingsSettings() {
        if (!this._shellKeybindingsSettings)
            this._shellKeybindingsSettings = new Gio.Settings({ schema_id: SHELL_KEYBINDINGS_SCHEMA });
        return this._shellKeybindingsSettings;
    }

    _hookSystemAppShortcut() {
        try {
            Main.wm.removeKeybinding('toggle-application-view');
            Main.wm.addKeybinding(
                'toggle-application-view',
                this._getShellKeybindingsSettings(),
                Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
                Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP,
                () => this._onSystemAppShortcut()
            );
            this._hookedSystemShortcut = true;
        } catch (e) {
            logError(e, 'FloatingAppGrid: failed to hook toggle-application-view');
            this._hookedSystemShortcut = false;
        }
    }

    _restoreSystemAppShortcut() {
        if (!this._hookedSystemShortcut || !this._controls)
            return;
        try {
            Main.wm.removeKeybinding('toggle-application-view');
            Main.wm.addKeybinding(
                'toggle-application-view',
                this._getShellKeybindingsSettings(),
                Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
                Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW,
                this._controls._toggleAppsPage.bind(this._controls)
            );
        } catch (e) {
            logError(e, 'FloatingAppGrid: failed to restore toggle-application-view');
        }
        this._hookedSystemShortcut = false;
    }

    _onSystemAppShortcut() {
        if (!this._settings)
            return;
        if (this._settings.get_boolean('intercept-system-shortcut')) {
            this._resetShowAppsButton();
            this._ensureOverlay()?.toggle();
            return;
        }
        if (this._overlay?.isOpen)
            this._overlay.close(true);
        this._bypassIntercept = true;
        try {
            this._controls._toggleAppsPage();
        } finally {
            this._bypassIntercept = false;
        }
    }

    _patchTriggers() {
        const ext = this;

        // 1. Dock "Show Apps" on Desktop
        this._origOverviewShow = this._patchMethod(Main.overview, 'show', orig => function (state = ControlsState.WINDOW_PICKER) {
            if (!ext._bypassIntercept && state === ControlsState.APP_GRID && ext._settings?.get_boolean('intercept-show-apps')) {
                if (ext._syncingButton)
                    return;
                ext._resetShowAppsButton();
                ext._scheduleToggle(false);
                return;
            }
            return orig.call(this, state);
        });

        // 2. Dock "Show Apps" inside Overview
        this._patchMethod(this._controls, '_onShowAppsButtonToggled', orig => function (...args) {
            if (ext._syncingButton)
                return;
            const isChecking = Boolean(this.dash?.showAppsButton?.checked || this._searchController?._showAppsButton?.checked);
            const alreadyInNativeGrid = this._stateAdjustment && this._stateAdjustment.value >= ControlsState.APP_GRID - 0.05;
            if (!ext._bypassIntercept && isChecking && !alreadyInNativeGrid && ext._settings?.get_boolean('intercept-show-apps')) {
                ext._resetShowAppsButton();
                ext._scheduleToggle(false);
                return;
            }
            return orig.apply(this, args);
        });

        // 3. Double-tap Super (shiftState UP)
        this._patchMethod(this._controls, '_shiftState', orig => function (direction) {
            if (direction === Meta.MotionDirection.UP && ext._settings) {
                if (ext._consumeReleaseLongPress())
                    return;
                if (ext._superHeld && !ext._superLongPressFired)
                    ext._cancelSuperLongPressState();
                else if (ext._consumeSuppressedOverlayKey())
                    return;
                if (ext._overlay?.isOpen && ext._settings.get_boolean('intercept-super-shortcuts')) {
                    ext._handleSuperWhileOpen();
                    return;
                }
                if (ext._settings.get_boolean('intercept-super-shortcuts')) {
                    ext._resetShowAppsButton();
                    ext._scheduleToggle(true, false);
                    return;
                }
                ext._bypassIntercept = true;
                try {
                    return orig.call(this, direction);
                } finally {
                    ext._bypassIntercept = false;
                }
            }
            return orig.call(this, direction);
        });

        // 4. 3-finger swipe up in Workspace Overview
        this._patchMethod(this._controls, 'gestureProgress', orig => function (progress) {
            if (ext._settings?.get_boolean('intercept-overview-swipe') && progress > ControlsState.WINDOW_PICKER)
                return orig.call(this, ControlsState.WINDOW_PICKER);
            return orig.call(this, progress);
        });

        this._patchMethod(this._controls, 'gestureEnd', orig => function (target, duration, onComplete) {
            if (target === ControlsState.APP_GRID && ext._settings) {
                if (ext._settings.get_boolean('intercept-overview-swipe')) {
                    this._stateAdjustment.remove_transition('value');
                    this._stateAdjustment.ease(ControlsState.WINDOW_PICKER, {
                        duration,
                        mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
                        onComplete,
                    });
                    this._stateAdjustment.gestureInProgress = false;
                    ext._resetShowAppsButton();
                    ext._scheduleToggle(true, true);
                    return;
                }
                ext._bypassIntercept = true;
                try {
                    return orig.call(this, target, duration, onComplete);
                } finally {
                    ext._bypassIntercept = false;
                }
            }
            return orig.call(this, target, duration, onComplete);
        });

        // 5. Mutter overlay-key (Super) — never intercepts Hot Corner / Activities button
        this._patchMethod(Main.overview, 'toggle', orig => function () {
            if (ext._consumeReleaseLongPress())
                return;
            if (ext._superHeld && !ext._superLongPressFired)
                ext._cancelSuperLongPressState();
            else if (ext._consumeSuppressedOverlayKey())
                return;

            const superEnabled = ext._settings?.get_boolean('intercept-super-shortcuts');
            const isOpen = Boolean(ext._overlay?.isOpen);
            const isReverseClosed = !isOpen && superEnabled &&
                ext._settings.get_string('super-key-mode') === 'reverse' && !Main.overview.visible;

            if (!isOpen && !isReverseClosed)
                return orig.call(this);

            const stack = new Error().stack || '';
            if (stack.includes('layout.js') || stack.includes('HotCorner') ||
                stack.includes('_toggleOverview') || stack.includes('panel.js') || stack.includes('activities')) {
                if (isOpen)
                    ext._overlay.close(true);
                return orig.call(this);
            }

            if (isOpen) {
                if (stack.includes('search.js') || ext._overlay?.isSearchActivation?.()) {
                    if (ext._settings?.get_boolean('close-on-launch'))
                        ext._overlay.close(false);
                    return;
                }
                if (superEnabled)
                    ext._handleSuperWhileOpen();
                return;
            }

            ext._resetShowAppsButton();
            ext._ensureOverlay()?.open({ openedBySwipe: false });
        });

        // 6. Auto-close when launching an app inside real AppDisplay / AppFolderDialog
        this._origOverviewHide = this._patchMethod(Main.overview, 'hide', orig => function (...args) {
            if (ext._overlay?.isOpen && ext._settings?.get_boolean('close-on-launch'))
                ext._overlay.close(false);
            return orig.apply(this, args);
        });
    }

    // ══════════════════════════════════════════════════════════════════
    // Super Key Long-Press Detection (Hold & Release modes, Wayland-safe)
    // ══════════════════════════════════════════════════════════════════

    _syncSuperLongPressFilter() {
        if (this._settings?.get_boolean('super-long-press-enabled'))
            this._installSuperLongPressFilter();
        else
            this._removeSuperLongPressFilter();
    }

    _setSuperPollInterval(ms) {
        if (this._superPollId && this._superPollIntervalMs === ms)
            return;
        this._clearSource('_superPollId');
        this._superPollIntervalMs = ms;
        if (ms <= 0)
            return;
        const prio = ms >= 100 ? GLib.PRIORITY_LOW : GLib.PRIORITY_DEFAULT;
        this._superPollId = GLib.timeout_add(prio, ms, () => {
            if (!this._pollSuperModifier()) {
                this._superPollId = 0;
                this._superPollIntervalMs = 0;
                return GLib.SOURCE_REMOVE;
            }
            return GLib.SOURCE_CONTINUE;
        });
    }

    _attachSuperKeymap() {
        if (this._superKeymap)
            return true;
        try {
            const device = global.backend?.get_last_input_device?.();
            const keymap = device?.get_seat?.()?.get_keymap?.();
            if (!keymap)
                return false;
            const sigId = keymap.connect('state-changed', () => this._handleSuperModifierState());
            this._superKeymap = keymap;
            this._superKeymapSigId = sigId;
            return true;
        } catch (_e) {
            return false;
        }
    }

    _installSuperLongPressFilter() {
        // Pause polling completely while screen is locked (0 wakeups on lock screen)
        if (!this._sessionModeId && Main.sessionMode) {
            this._sessionModeId = Main.sessionMode.connect('updated', () => {
                if (!this._settings?.get_boolean('super-long-press-enabled'))
                    return;
                if (Main.sessionMode.isLocked || !Main.sessionMode.hasOverview) {
                    this._cancelSuperLongPressState();
                    this._setSuperPollInterval(0);
                } else if (this._attachSuperKeymap()) {
                    this._setSuperPollInterval(0);
                } else {
                    this._setSuperPollInterval(100);
                }
            });
        }

        this._attachSuperKeymap();
        if (this._superKeymap)
            this._setSuperPollInterval(0);
        else if (!Main.sessionMode?.isLocked && Main.sessionMode?.hasOverview)
            this._setSuperPollInterval(100);

        if (this._superSignals.length === 0) {
            const watch = (obj, sig) => {
                if (obj)
                    this._superSignals.push({ obj, id: obj.connect(sig, () => this._markSuperComboUsed()) });
            };
            watch(global.display, 'accelerator-activated');
            watch(global.display, 'grab-op-begin');
            watch(global.display, 'notify::focus-window');
            watch(global.workspace_manager, 'active-workspace-changed');
        }
    }

    _attachEventFilter() {
        if (this._eventFilterId)
            return;
        const addFilter = typeof Clutter.event_add_filter === 'function'
            ? Clutter.event_add_filter
            : Clutter.Event?.add_filter;
        if (typeof addFilter !== 'function')
            return;
        try {
            this._eventFilterId = addFilter(global.stage, event => this._onGlobalEventFilter(event));
        } catch (e) {
            logError(e, 'FloatingAppGrid: failed to install Super long-press event filter');
            this._eventFilterId = 0;
        }
    }

    _detachEventFilter() {
        if (!this._eventFilterId)
            return;
        const removeFilter = typeof Clutter.event_remove_filter === 'function'
            ? Clutter.event_remove_filter
            : Clutter.Event?.remove_filter;
        try {
            removeFilter?.(this._eventFilterId);
        } catch (e) {
            logError(e, 'FloatingAppGrid: failed to remove Super long-press event filter');
        }
        this._eventFilterId = 0;
    }

    _removeSuperLongPressFilter() {
        this._cancelSuperLongPressState();
        this._clearSource('_suppressResetTimerId');
        this._suppressNextOverlayKey = false;
        this._setSuperPollInterval(0);
        if (this._sessionModeId && Main.sessionMode) {
            Main.sessionMode.disconnect(this._sessionModeId);
            this._sessionModeId = 0;
        }

        while (this._superSignals.length > 0) {
            const { obj, id } = this._superSignals.pop();
            obj?.disconnect(id);
        }

        this._detachEventFilter();

        if (this._superKeymap && this._superKeymapSigId) {
            try {
                this._superKeymap.disconnect(this._superKeymapSigId);
            } catch (_e) {
                // ignore
            }
        }
        this._superKeymap = null;
        this._superKeymapSigId = 0;
    }

    _cancelSuperLongPressState() {
        this._clearSource('_superLongPressTimerId');
        this._detachEventFilter();
        this._superHeld = false;
        this._superCancelled = false;
        this._superLongPressFired = false;
        this._superPressTimeUs = 0;
        if (this._superPollId && this._superPollIntervalMs !== 100)
            this._setSuperPollInterval(100);
    }

    _getSuperLongPressDurationMs() {
        return Math.max(250, Math.min(1000, this._settings?.get_int('super-long-press-duration') || 450));
    }

    _consumeReleaseLongPress() {
        if (!this._settings?.get_boolean('super-long-press-enabled') ||
            (this._settings.get_string('super-long-press-trigger') || 'hold') !== 'release')
            return false;

        const now = GLib.get_monotonic_time();
        if (this._superHeld && !this._superCancelled && this._superPressTimeUs > 0 &&
            (now - this._superPressTimeUs) >= this._getSuperLongPressDurationMs() * 1000) {
            this._pendingReleaseLongPressUntilUs = 0;
            this._cancelSuperLongPressState();
            this._executeSuperLongPress();
            return true;
        }
        if (this._pendingReleaseLongPressUntilUs > 0) {
            const valid = now <= this._pendingReleaseLongPressUntilUs;
            this._pendingReleaseLongPressUntilUs = 0;
            if (valid) {
                this._executeSuperLongPress();
                return true;
            }
        }
        return false;
    }

    _markSuperComboUsed() {
        if (!this._superHeld || this._superLongPressFired)
            return;
        this._superCancelled = true;
        this._clearSource('_superLongPressTimerId');
        this._detachEventFilter();
    }

    _consumeSuppressedOverlayKey() {
        if (!this._suppressNextOverlayKey)
            return false;
        this._suppressNextOverlayKey = false;
        this._clearSource('_suppressResetTimerId');
        return true;
    }

    _getPointerModifiers() {
        const [, , ptrMods] = global.get_pointer();
        const superDown = (ptrMods & (Clutter.ModifierType.MOD4_MASK | Clutter.ModifierType.SUPER_MASK)) !== 0;
        const otherMods = (ptrMods & (
            Clutter.ModifierType.CONTROL_MASK | Clutter.ModifierType.MOD1_MASK | Clutter.ModifierType.SHIFT_MASK |
            Clutter.ModifierType.BUTTON1_MASK | Clutter.ModifierType.BUTTON2_MASK | Clutter.ModifierType.BUTTON3_MASK
        )) !== 0;
        return { superDown, otherMods };
    }

    _isSuperKeyEvent(event) {
        const sym = event.get_key_symbol();
        if (sym === Clutter.KEY_Super_L || sym === Clutter.KEY_Super_R ||
            sym === Clutter.KEY_Meta_L || sym === Clutter.KEY_Meta_R)
            return true;
        const code = event.get_key_code?.() || 0;
        return code === 133 || code === 134;
    }

    _pollSuperModifier() {
        if (!this._superKeymap && this._attachSuperKeymap()) {
            this._superPollIntervalMs = 0;
            this._handleSuperModifierState();
            return false;
        }
        this._handleSuperModifierState();
        return true;
    }

    _handleSuperModifierState() {
        if (Main.sessionMode?.isLocked || !Main.sessionMode?.hasOverview) {
            if (this._superHeld)
                this._cancelSuperLongPressState();
            return;
        }

        const { superDown, otherMods } = this._getPointerModifiers();
        if (superDown) {
            if (otherMods) {
                this._superHeld = true;
                this._superCancelled = true;
                this._clearSource('_superLongPressTimerId');
                return;
            }
            if (!this._superHeld)
                this._armSuperLongPress();
            return;
        }

        if (this._superHeld || this._superLongPressFired) {
            const hadFired = this._superLongPressFired;
            const now = GLib.get_monotonic_time();
            if ((this._settings?.get_string('super-long-press-trigger') || 'hold') === 'release' &&
                !this._superCancelled && this._superPressTimeUs > 0 &&
                (now - this._superPressTimeUs) >= this._getSuperLongPressDurationMs() * 1000) {
                this._pendingReleaseLongPressUntilUs = now + 300_000;
            }
            this._cancelSuperLongPressState();
            if (hadFired) {
                this._clearSource('_suppressResetTimerId');
                this._suppressResetTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 300, () => {
                    this._suppressResetTimerId = 0;
                    this._suppressNextOverlayKey = false;
                    return GLib.SOURCE_REMOVE;
                });
            }
        }
    }

    _armSuperLongPress() {
        this._clearSource('_superLongPressTimerId');
        this._clearSource('_suppressResetTimerId');
        this._superHeld = true;
        this._superCancelled = false;
        this._superLongPressFired = false;
        this._suppressNextOverlayKey = false;
        this._pendingReleaseLongPressUntilUs = 0;
        this._superPressTimeUs = GLib.get_monotonic_time();
        this._attachEventFilter();
        if (!this._superKeymap)
            this._setSuperPollInterval(50); // fallback: crisp release timing only while Super is held

        if ((this._settings?.get_string('super-long-press-trigger') || 'hold') === 'release')
            return;

        this._superLongPressTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, this._getSuperLongPressDurationMs(), () => {
            this._superLongPressTimerId = 0;
            if (!this._superHeld || this._superCancelled || this._superLongPressFired)
                return GLib.SOURCE_REMOVE;
            const { superDown, otherMods } = this._getPointerModifiers();
            if (Main.sessionMode?.isLocked || !Main.sessionMode?.hasOverview || !superDown || otherMods) {
                this._cancelSuperLongPressState();
                return GLib.SOURCE_REMOVE;
            }
            this._superLongPressFired = true;
            this._suppressNextOverlayKey = true;
            this._detachEventFilter();
            this._executeSuperLongPress();
            return GLib.SOURCE_REMOVE;
        });
    }

    _onGlobalEventFilter(event) {
        try {
            if (!this._superHeld || this._superLongPressFired)
                return Clutter.EVENT_PROPAGATE;
            const type = event.type();
            if (type === Clutter.EventType.KEY_PRESS) {
                if (!this._isSuperKeyEvent(event) && event.get_key_symbol() !== 0)
                    this._markSuperComboUsed();
            } else if (type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.SCROLL) {
                this._markSuperComboUsed();
            }
        } catch (e) {
            logError(e, 'FloatingAppGrid: error in Super long-press filter');
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _executeSuperLongPress() {
        if (!this._settings)
            return;
        const action = this._settings.get_string('super-long-press-action') || 'floating-grid';
        if (action === 'floating-grid') {
            this._resetShowAppsButton();
            this._ensureOverlay()?.toggle({ openedBySwipe: false });
            return;
        }

        const wasOpen = Boolean(this._overlay?.isOpen);
        if (wasOpen)
            this._overlay.close(true);

        const runOverviewAction = () => {
            if (!this._controls)
                return GLib.SOURCE_REMOVE;
            const adjVal = this._controls._stateAdjustment?.value ?? 0;
            this._bypassIntercept = true;
            try {
                if (action === 'native-grid') {
                    if (Main.overview.visible && adjVal >= ControlsState.APP_GRID - 0.05)
                        this._origOverviewHide.call(Main.overview);
                    else
                        this._origOverviewShow.call(Main.overview, ControlsState.APP_GRID);
                } else {
                    if (Main.overview.visible && adjVal < ControlsState.APP_GRID - 0.05)
                        this._origOverviewHide.call(Main.overview);
                    else
                        this._origOverviewShow.call(Main.overview, ControlsState.WINDOW_PICKER);
                }
            } finally {
                this._bypassIntercept = false;
            }
            return GLib.SOURCE_REMOVE;
        };

        if (wasOpen)
            GLib.idle_add(GLib.PRIORITY_DEFAULT, runOverviewAction);
        else
            runOverviewAction();
    }

    _handleSuperWhileOpen() {
        if (!this._overlay?.isOpen)
            return false;
        const action = this._settings?.get_string('super-when-open') || 'open-overview';
        if (action === 'nothing')
            return true;
        if (action === 'close-only') {
            this._overlay.close(false);
            return true;
        }
        this._overlay.close(true);
        if (!Main.overview.visible) {
            GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                this._origOverviewShow.call(Main.overview, ControlsState.WINDOW_PICKER);
                return GLib.SOURCE_REMOVE;
            });
        }
        return true;
    }

    _resetShowAppsButton() {
        if (this._syncingButton || !this._controls)
            return;
        this._syncingButton = true;
        try {
            for (const btn of [this._controls.dash?.showAppsButton, this._controls._searchController?._showAppsButton]) {
                if (!btn)
                    continue;
                if ('_fromDesktop' in btn)
                    btn._fromDesktop = false;
                if (btn.checked)
                    btn.checked = false;
            }
        } catch (_e) {
            // ignore if dash replaced
        } finally {
            this._syncingButton = false;
        }
    }
}
