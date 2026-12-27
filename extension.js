import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { ControlsState } from 'resource:///org/gnome/shell/ui/overviewControls.js';
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';

import { FloatingAppGridOverlay } from './overlay.js';

const SHELL_KEYBINDINGS_SCHEMA = 'org.gnome.shell.keybindings';

export default class FloatingAppGridExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._controls = Main.overview._overview.controls;
        this._syncingButton = false;
        this._bypassIntercept = false;
        this._pendingToggleId = 0;

        // Long-press Super key state (installed only when enabled)
        this._superPollId = 0;
        this._accelActivatedId = 0;
        this._grabOpBeginId = 0;
        this._focusWindowId = 0;
        this._workspaceChangedId = 0;
        this._eventFilterId = 0;
        this._superHeld = false;
        this._superCancelled = false;
        this._superLongPressFired = false;
        this._superPressTimeUs = 0;
        this._pendingReleaseLongPressUntilUs = 0;
        this._superLongPressTimerId = 0;
        this._suppressNextOverlayKey = false;
        this._suppressResetTimerId = 0;

        this._overlay = new FloatingAppGridOverlay(
            this._settings,
            isOpen => {
                if (!isOpen)
                    this._resetShowAppsButton();
            },
            () => this._handleSuperWhileOpen()
        );

        // Allow Mutter's overlay-key (Super) to fire in POPUP modal mode so pressing Super
        // while our floating box is open reliably triggers Main.overview.toggle() -> _handleSuperWhileOpen()!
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

        if (this._pendingToggleId) {
            GLib.source_remove(this._pendingToggleId);
            this._pendingToggleId = 0;
        }

        this._restoreSystemAppShortcut();
        this._unpatchTriggers();

        Main.wm.allowKeybinding(
            'overlay-key',
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW
        );

        if (this._overlay) {
            this._overlay.destroy();
            this._overlay = null;
        }

        this._controls = null;
        this._settings = null;
    }

    _scheduleToggle(forceOpen = false, openedBySwipe = false) {
        if (this._pendingToggleId)
            return;

        this._pendingToggleId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._pendingToggleId = 0;
            this._resetShowAppsButton();
            if (this._overlay) {
                if (forceOpen)
                    this._overlay.open({ openedBySwipe });
                else
                    this._overlay.toggle({ openedBySwipe });
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    // Re-register GNOME's own 'toggle-application-view' shortcut so it is completely
    // independent from the dock button AND automatically tracks any changes made in GNOME Settings!
    _hookSystemAppShortcut() {
        try {
            Main.wm.removeKeybinding('toggle-application-view');
            Main.wm.addKeybinding(
                'toggle-application-view',
                new Gio.Settings({ schema_id: SHELL_KEYBINDINGS_SCHEMA }),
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
                new Gio.Settings({ schema_id: SHELL_KEYBINDINGS_SCHEMA }),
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
            this._overlay.toggle();
            return;
        }

        // Disabled: invoke GNOME's native Show All Apps action without triggering our floating box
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

        // 1. Intercept Main.overview.show(ControlsState.APP_GRID) — Dock "Show Apps" on Desktop
        this._hasOwnOverviewShow = Object.prototype.hasOwnProperty.call(Main.overview, 'show');
        this._origOverviewShow = Main.overview.show;
        Main.overview.show = function (state = ControlsState.WINDOW_PICKER) {
            if (!ext._bypassIntercept &&
                state === ControlsState.APP_GRID &&
                ext._settings &&
                ext._settings.get_boolean('intercept-show-apps')) {
                if (ext._syncingButton)
                    return;
                ext._resetShowAppsButton();
                ext._scheduleToggle(false);
                return;
            }
            return ext._origOverviewShow.call(this, state);
        };

        // 2. Intercept controls._onShowAppsButtonToggled() — Dock "Show Apps" inside Overview
        //    Skip if _stateAdjustment is already at APP_GRID (async onComplete from native _shiftState!)
        //    and skip if showAppsButton is being unchecked (leaving native App Grid).
        this._hasOwnOnShowApps = Object.prototype.hasOwnProperty.call(
            this._controls,
            '_onShowAppsButtonToggled'
        );
        this._origOnShowApps = this._controls._onShowAppsButtonToggled;
        this._controls._onShowAppsButtonToggled = function (...args) {
            if (ext._syncingButton)
                return;

            const isChecking = Boolean(
                this.dash?.showAppsButton?.checked ||
                this._searchController?._showAppsButton?.checked
            );
            const alreadyInNativeGrid =
                this._stateAdjustment &&
                this._stateAdjustment.value >= ControlsState.APP_GRID - 0.05;

            if (!ext._bypassIntercept &&
                isChecking &&
                !alreadyInNativeGrid &&
                ext._settings &&
                ext._settings.get_boolean('intercept-show-apps')) {
                ext._resetShowAppsButton();
                ext._scheduleToggle(false);
                return;
            }
            return ext._origOnShowApps.apply(this, args);
        };

        // 3. Intercept controls._shiftState(Meta.MotionDirection.UP) — Double-Tap Super
        this._hasOwnShiftState = Object.prototype.hasOwnProperty.call(
            this._controls,
            '_shiftState'
        );
        this._origShiftState = this._controls._shiftState;
        this._controls._shiftState = function (direction) {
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
                    return ext._origShiftState.call(this, direction);
                } finally {
                    ext._bypassIntercept = false;
                }
            }
            return ext._origShiftState.call(this, direction);
        };

        // 4. Intercept 3-finger swipe up in Workspace Overview (gestureProgress + gestureEnd)
        this._hasOwnGestureProgress = Object.prototype.hasOwnProperty.call(
            this._controls,
            'gestureProgress'
        );
        this._origGestureProgress = this._controls.gestureProgress;
        this._controls.gestureProgress = function (progress) {
            if (ext._settings &&
                ext._settings.get_boolean('intercept-overview-swipe') &&
                progress > ControlsState.WINDOW_PICKER) {
                return ext._origGestureProgress.call(this, ControlsState.WINDOW_PICKER);
            }
            return ext._origGestureProgress.call(this, progress);
        };

        this._hasOwnGestureEnd = Object.prototype.hasOwnProperty.call(
            this._controls,
            'gestureEnd'
        );
        this._origGestureEnd = this._controls.gestureEnd;
        this._controls.gestureEnd = function (target, duration, onComplete) {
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
                    return ext._origGestureEnd.call(this, target, duration, onComplete);
                } finally {
                    ext._bypassIntercept = false;
                }
            }
            return ext._origGestureEnd.call(this, target, duration, onComplete);
        };

        // 5. Intercept Main.overview.toggle() — called by Mutter's overlay-key (Super)
        //    Only active when the master 'Super Key' trigger (intercept-super-shortcuts) is enabled!
        //    Never intercept Hot Corner or top-bar Activities button clicks.
        this._hasOwnOverviewToggle = Object.prototype.hasOwnProperty.call(Main.overview, 'toggle');
        this._origOverviewToggle = Main.overview.toggle;
        Main.overview.toggle = function () {
            // In 'release' trigger mode, overlay-key itself decides short-tap vs long-press
            if (ext._consumeReleaseLongPress())
                return;

            // Mutter swallows Super_L KEY_RELEASE and emits overlay-key instead.
            // If Super was still armed and hadn't reached long-press duration, this IS the
            // short-tap release — cancel long-press immediately and let the single-tap run.
            if (ext._superHeld && !ext._superLongPressFired)
                ext._cancelSuperLongPressState();
            else if (ext._consumeSuppressedOverlayKey())
                return;

            const superEnabled = ext._settings?.get_boolean('intercept-super-shortcuts');
            const isOpen = Boolean(ext._overlay?.isOpen);
            const isReverseClosed = !isOpen && superEnabled &&
                ext._settings.get_string('super-key-mode') === 'reverse' &&
                !Main.overview.visible;

            // Fast path: nothing to intercept, avoid Error().stack allocation completely
            if (!isOpen && !isReverseClosed)
                return ext._origOverviewToggle.call(this);

            const stack = new Error().stack || '';
            const isHotCornerOrPanel =
                stack.includes('layout.js') ||
                stack.includes('HotCorner') ||
                stack.includes('_toggleOverview') ||
                stack.includes('panel.js') ||
                stack.includes('activities');

            if (isHotCornerOrPanel) {
                if (isOpen)
                    ext._overlay.close(true);
                return ext._origOverviewToggle.call(this);
            }

            if (isOpen) {
                if (stack.includes('search.js')) {
                    if (ext._settings?.get_boolean('close-on-launch'))
                        ext._overlay.close(false);
                    return;
                }
                if (superEnabled) {
                    ext._handleSuperWhileOpen();
                    return;
                }
                return;
            }

            ext._resetShowAppsButton();
            ext._overlay.open({ openedBySwipe: false });
        };

        // 6. Intercept Main.overview.hide() so launching an app inside the real
        //    AppDisplay / AppFolderDialog automatically closes our floating box.
        this._hasOwnOverviewHide = Object.prototype.hasOwnProperty.call(Main.overview, 'hide');
        this._origOverviewHide = Main.overview.hide;
        Main.overview.hide = function (...args) {
            if (ext._overlay?.isOpen && ext._settings?.get_boolean('close-on-launch'))
                ext._overlay.close(false);
            return ext._origOverviewHide.apply(this, args);
        };
    }

    _unpatchTriggers() {
        if (this._origOverviewShow) {
            if (this._hasOwnOverviewShow)
                Main.overview.show = this._origOverviewShow;
            else
                delete Main.overview.show;
            this._origOverviewShow = null;
        }

        if (this._origOverviewHide) {
            if (this._hasOwnOverviewHide)
                Main.overview.hide = this._origOverviewHide;
            else
                delete Main.overview.hide;
            this._origOverviewHide = null;
        }

        if (this._origOverviewToggle) {
            if (this._hasOwnOverviewToggle)
                Main.overview.toggle = this._origOverviewToggle;
            else
                delete Main.overview.toggle;
            this._origOverviewToggle = null;
        }

        if (this._controls && this._origOnShowApps) {
            if (this._hasOwnOnShowApps)
                this._controls._onShowAppsButtonToggled = this._origOnShowApps;
            else
                delete this._controls._onShowAppsButtonToggled;
            this._origOnShowApps = null;
        }

        if (this._controls && this._origShiftState) {
            if (this._hasOwnShiftState)
                this._controls._shiftState = this._origShiftState;
            else
                delete this._controls._shiftState;
            this._origShiftState = null;
        }

        if (this._controls && this._origGestureProgress) {
            if (this._hasOwnGestureProgress)
                this._controls.gestureProgress = this._origGestureProgress;
            else
                delete this._controls.gestureProgress;
            this._origGestureProgress = null;
        }

        if (this._controls && this._origGestureEnd) {
            if (this._hasOwnGestureEnd)
                this._controls.gestureEnd = this._origGestureEnd;
            else
                delete this._controls.gestureEnd;
            this._origGestureEnd = null;
        }
    }

    _syncSuperLongPressFilter() {
        if (this._settings?.get_boolean('super-long-press-enabled'))
            this._installSuperLongPressFilter();
        else
            this._removeSuperLongPressFilter();
    }

    _installSuperLongPressFilter() {
        // 1. On Wayland, Mutter's own compositor filter forwards Super_L KEY_PRESS to focused
        //    Wayland clients and stops propagation before extension event filters run, while
        //    Clutter.Keymap::state-changed only fires for latched/locked modifiers (Caps/NumLock)
        //    and overlay-key only fires on release. Polling global.get_pointer()[2] every 75ms
        //    (~2us C struct read, ~0.0025% CPU, only while this feature is enabled) detects Super
        //    globally from any Wayland/XWayland window, desktop, Overview, or floating menu.
        if (!this._superPollId) {
            this._superPollId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 75, () => {
                this._pollSuperModifier();
                return GLib.SOURCE_CONTINUE;
            });
        }

        // 2. Cancel long-press immediately if any GNOME/Mutter/extension Super+<key> combo,
        //    window drag, focus switch, or workspace switch happens while Super is held.
        if (!this._accelActivatedId && global.display) {
            this._accelActivatedId = global.display.connect('accelerator-activated', () => {
                this._markSuperComboUsed();
            });
        }
        if (!this._grabOpBeginId && global.display) {
            this._grabOpBeginId = global.display.connect('grab-op-begin', () => {
                this._markSuperComboUsed();
            });
        }
        if (!this._focusWindowId && global.display) {
            this._focusWindowId = global.display.connect('notify::focus-window', () => {
                this._markSuperComboUsed();
            });
        }
        if (!this._workspaceChangedId && global.workspace_manager) {
            this._workspaceChangedId = global.workspace_manager.connect('active-workspace-changed', () => {
                this._markSuperComboUsed();
            });
        }

        // 3. Cancel long-press if any non-Super key, click, or scroll occurs while stage has focus
        if (!this._eventFilterId) {
            const addFilter = typeof Clutter.event_add_filter === 'function'
                ? Clutter.event_add_filter
                : Clutter.Event?.add_filter;
            if (typeof addFilter === 'function') {
                try {
                    this._eventFilterId = addFilter(global.stage, (event, _actor) => {
                        return this._onGlobalEventFilter(event);
                    });
                } catch (e) {
                    logError(e, 'FloatingAppGrid: failed to install Super long-press event filter');
                    this._eventFilterId = 0;
                }
            }
        }
    }

    _removeSuperLongPressFilter() {
        this._cancelSuperLongPressState();
        this._clearSuppressTimer();
        this._suppressNextOverlayKey = false;

        if (this._superPollId) {
            GLib.source_remove(this._superPollId);
            this._superPollId = 0;
        }

        if (this._accelActivatedId && global.display) {
            global.display.disconnect(this._accelActivatedId);
            this._accelActivatedId = 0;
        }
        if (this._grabOpBeginId && global.display) {
            global.display.disconnect(this._grabOpBeginId);
            this._grabOpBeginId = 0;
        }
        if (this._focusWindowId && global.display) {
            global.display.disconnect(this._focusWindowId);
            this._focusWindowId = 0;
        }
        if (this._workspaceChangedId && global.workspace_manager) {
            global.workspace_manager.disconnect(this._workspaceChangedId);
            this._workspaceChangedId = 0;
        }

        if (!this._eventFilterId)
            return;

        const removeFilter = typeof Clutter.event_remove_filter === 'function'
            ? Clutter.event_remove_filter
            : Clutter.Event?.remove_filter;
        if (typeof removeFilter === 'function') {
            try {
                removeFilter(this._eventFilterId);
            } catch (e) {
                logError(e, 'FloatingAppGrid: failed to remove Super long-press event filter');
            }
        }
        this._eventFilterId = 0;
    }

    _cancelSuperLongPressTimer() {
        if (this._superLongPressTimerId) {
            GLib.source_remove(this._superLongPressTimerId);
            this._superLongPressTimerId = 0;
        }
    }

    _cancelSuperLongPressState() {
        this._cancelSuperLongPressTimer();
        this._superHeld = false;
        this._superCancelled = false;
        this._superLongPressFired = false;
        this._superPressTimeUs = 0;
    }

    _getSuperLongPressDurationMs() {
        return Math.max(
            250,
            Math.min(1000, this._settings?.get_int('super-long-press-duration') || 450)
        );
    }

    _consumeReleaseLongPress() {
        if (!this._settings?.get_boolean('super-long-press-enabled'))
            return false;
        if ((this._settings.get_string('super-long-press-trigger') || 'hold') !== 'release')
            return false;

        const now = GLib.get_monotonic_time();
        const durationUs = this._getSuperLongPressDurationMs() * 1000;

        // Case 1: overlay-key arrived before the next 60ms poll tick
        if (this._superHeld && !this._superCancelled && this._superPressTimeUs > 0 &&
            (now - this._superPressTimeUs) >= durationUs) {
            this._pendingReleaseLongPressUntilUs = 0;
            this._cancelSuperLongPressState();
            this._executeSuperLongPress();
            return true;
        }

        // Case 2: 60ms poll saw Super release just before overlay-key arrived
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
        this._cancelSuperLongPressTimer();
    }

    _clearSuppressTimer() {
        if (this._suppressResetTimerId) {
            GLib.source_remove(this._suppressResetTimerId);
            this._suppressResetTimerId = 0;
        }
    }

    _consumeSuppressedOverlayKey() {
        if (!this._suppressNextOverlayKey)
            return false;
        this._suppressNextOverlayKey = false;
        this._clearSuppressTimer();
        return true;
    }

    _getPointerModifiers() {
        const [, , ptrMods] = global.get_pointer();
        const superDown = (ptrMods & (Clutter.ModifierType.MOD4_MASK | Clutter.ModifierType.SUPER_MASK)) !== 0;
        const otherMods = (ptrMods & (
            Clutter.ModifierType.CONTROL_MASK |
            Clutter.ModifierType.MOD1_MASK |
            Clutter.ModifierType.SHIFT_MASK |
            Clutter.ModifierType.BUTTON1_MASK |
            Clutter.ModifierType.BUTTON2_MASK |
            Clutter.ModifierType.BUTTON3_MASK
        )) !== 0;
        return { superDown, otherMods };
    }

    _isSuperKeyEvent(event) {
        const sym = event.get_key_symbol();
        if (sym === Clutter.KEY_Super_L || sym === Clutter.KEY_Super_R ||
            sym === Clutter.KEY_Meta_L || sym === Clutter.KEY_Meta_R)
            return true;
        const code = typeof event.get_key_code === 'function' ? event.get_key_code() : 0;
        return code === 133 || code === 134;
    }

    _pollSuperModifier() {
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
                this._cancelSuperLongPressTimer();
                return;
            }
            if (!this._superHeld)
                this._armSuperLongPress();
            return;
        }

        // Super was physically released
        if (this._superHeld || this._superLongPressFired) {
            const hadFired = this._superLongPressFired;
            const trigger = this._settings?.get_string('super-long-press-trigger') || 'hold';
            const now = GLib.get_monotonic_time();
            if (trigger === 'release' && !this._superCancelled && this._superPressTimeUs > 0 &&
                (now - this._superPressTimeUs) >= this._getSuperLongPressDurationMs() * 1000) {
                // Hold a brief window in case Mutter emits overlay-key right after this poll tick
                this._pendingReleaseLongPressUntilUs = now + 300_000;
            }
            this._cancelSuperLongPressState();
            if (hadFired) {
                // Keep suppression armed briefly in case Mutter emits overlay-key right after release
                this._clearSuppressTimer();
                this._suppressResetTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 300, () => {
                    this._suppressResetTimerId = 0;
                    this._suppressNextOverlayKey = false;
                    return GLib.SOURCE_REMOVE;
                });
            }
        }
    }

    _armSuperLongPress() {
        this._cancelSuperLongPressTimer();
        this._clearSuppressTimer();
        this._superHeld = true;
        this._superCancelled = false;
        this._superLongPressFired = false;
        this._suppressNextOverlayKey = false;
        this._pendingReleaseLongPressUntilUs = 0;
        this._superPressTimeUs = GLib.get_monotonic_time();

        // In 'release' mode, overlay-key on release decides short-tap vs long-press
        if ((this._settings?.get_string('super-long-press-trigger') || 'hold') === 'release')
            return;

        const duration = this._getSuperLongPressDurationMs();
        this._superLongPressTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, duration, () => {
            this._superLongPressTimerId = 0;
            if (!this._superHeld || this._superCancelled || this._superLongPressFired)
                return GLib.SOURCE_REMOVE;
            if (Main.sessionMode?.isLocked || !Main.sessionMode?.hasOverview) {
                this._cancelSuperLongPressState();
                return GLib.SOURCE_REMOVE;
            }

            const { superDown, otherMods } = this._getPointerModifiers();
            if (!superDown || otherMods) {
                this._cancelSuperLongPressState();
                return GLib.SOURCE_REMOVE;
            }

            this._superLongPressFired = true;
            this._suppressNextOverlayKey = true;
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
                const sym = event.get_key_symbol();
                if (!this._isSuperKeyEvent(event) && sym !== 0)
                    this._markSuperComboUsed();
            } else if (type === Clutter.EventType.BUTTON_PRESS ||
                type === Clutter.EventType.SCROLL) {
                this._markSuperComboUsed();
            }
        } catch (e) {
            logError(e, 'FloatingAppGrid: error in Super long-press filter');
        }

        // Always propagate so Mutter's modifier state and Super combos never get stuck!
        return Clutter.EVENT_PROPAGATE;
    }

    _executeSuperLongPress() {
        if (!this._settings || !this._overlay)
            return;

        const action = this._settings.get_string('super-long-press-action') || 'floating-grid';

        if (action === 'floating-grid') {
            this._resetShowAppsButton();
            if (this._overlay.isOpen)
                this._overlay.close(false);
            else
                this._overlay.open({ openedBySwipe: false });
            return;
        }

        const wasOpen = this._overlay.isOpen;
        if (wasOpen)
            this._overlay.close(true);

        const runOverviewAction = () => {
            if (!this._controls)
                return GLib.SOURCE_REMOVE;
            const adjVal = this._controls._stateAdjustment?.value ?? 0;
            this._bypassIntercept = true;
            try {
                if (action === 'native-grid') {
                    const inNativeGrid = Main.overview.visible && adjVal >= ControlsState.APP_GRID - 0.05;
                    if (inNativeGrid)
                        this._origOverviewHide.call(Main.overview);
                    else
                        this._origOverviewShow.call(Main.overview, ControlsState.APP_GRID);
                } else {
                    const inWindowPicker = Main.overview.visible && adjVal < ControlsState.APP_GRID - 0.05;
                    if (inWindowPicker)
                        this._origOverviewHide.call(Main.overview);
                    else
                        this._origOverviewShow.call(Main.overview, ControlsState.WINDOW_PICKER);
                }
            } finally {
                this._bypassIntercept = false;
            }
            return GLib.SOURCE_REMOVE;
        };

        // Defer one idle tick after closing the modal overlay so popModal completes before Overview grabs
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

        // 'open-overview': immediately close the floating box and open Workspace Overview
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
            const buttons = [
                this._controls.dash?.showAppsButton,
                this._controls._searchController?._showAppsButton,
            ];
            for (const btn of buttons) {
                if (!btn)
                    continue;
                if ('_fromDesktop' in btn)
                    btn._fromDesktop = false;
                if (btn.checked)
                    btn.checked = false;
            }
        } catch (_e) {
            // Ignore if dash replaced
        } finally {
            this._syncingButton = false;
        }
    }
}
