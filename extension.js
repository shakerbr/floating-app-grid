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
    }

    disable() {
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
