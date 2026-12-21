import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk';
import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const LAYOUT_KEYS = [
    'box-width-percent',
    'box-height-percent',
    'box-padding',
    'corner-radius',
    'horizontal-alignment',
    'vertical-alignment',
    'offset-x',
    'offset-y',
];

const GRID_KEYS = [
    'grid-columns',
    'icon-size',
    'tile-spacing',
    'group-pinned-in-folder',
    'show-filter-pills',
    'remember-last-filter',
    'filter-tab-order',
    'default-filter-tab',
    'show-app-labels',
    'show-running-indicator',
];

const DEFAULT_FILTER_ORDER = ['all', 'az', 'recent', 'frequent', 'pinned'];
const FILTER_LABELS = {
    all: 'All Apps',
    az: 'A–Z',
    recent: 'Most Recent',
    frequent: 'Frequent',
    pinned: 'Pinned',
};

const SEARCH_KEYS = [
    'show-search-bar',
    'search-bar-position',
    'auto-focus-search',
    'search-descriptions',
    'launch-first-on-enter',
    'search-placeholder',
];

const TRIGGER_KEYS = [
    'intercept-show-apps',
    'intercept-system-shortcut',
    'intercept-overview-swipe',
    'intercept-super-shortcuts',
];

const SUPER_KEY_KEYS = [
    'super-key-mode',
    'super-when-open',
];

const BEHAVIOR_KEYS = [
    ...TRIGGER_KEYS,
    ...SUPER_KEY_KEYS,
    'close-on-click-outside',
    'close-on-launch',
    'animation-style',
    'animation-duration',
];

const ALL_KEYS = [
    ...LAYOUT_KEYS,
    ...GRID_KEYS,
    ...SEARCH_KEYS,
    ...BEHAVIOR_KEYS,
];

export default class FloatingAppGridPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window.set_default_size(700, 660);
        window.set_search_enabled(true);

        const toast = title => {
            window.add_toast(new Adw.Toast({ title, timeout: 2 }));
        };

        const resetKeys = (keys, label) => {
            for (const key of keys)
                settings.reset(key);
            toast(`${label} reset to defaults`);
        };

        // ═══════════════════════════════════════════════════════════
        // PAGE 1: LAYOUT
        // ═══════════════════════════════════════════════════════════
        const layoutPage = new Adw.PreferencesPage({
            title: 'Layout',
            icon_name: 'view-grid-symbolic',
        });
        window.add(layoutPage);

        const quickPresetGroup = new Adw.PreferencesGroup({
            title: 'Quick Layout Presets',
            description: 'Pick a balanced starting size in one click. Surface theme and blur automatically follow GNOME and Blur my Shell.',
        });
        layoutPage.add(quickPresetGroup);

        const quickBox = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 8,
            homogeneous: true,
            margin_top: 4,
            margin_bottom: 4,
        });

        const presets = [
            { label: 'Compact', w: 46, h: 58, cols: 5, icon: 48, vAlign: 'center', hAlign: 'center' },
            { label: 'Balanced', w: 58, h: 68, cols: 6, icon: 56, vAlign: 'center', hAlign: 'center' },
            { label: 'Spacious', w: 74, h: 78, cols: 8, icon: 60, vAlign: 'center', hAlign: 'center' },
            { label: 'Dock Popup', w: 52, h: 62, cols: 6, icon: 52, vAlign: 'bottom', hAlign: 'center' },
        ];

        for (const p of presets) {
            const btn = new Gtk.Button({
                label: p.label,
                css_classes: ['pill'],
            });
            btn.connect('clicked', () => {
                settings.set_int('box-width-percent', p.w);
                settings.set_int('box-height-percent', p.h);
                settings.set_int('grid-columns', p.cols);
                settings.set_int('icon-size', p.icon);
                settings.set_string('vertical-alignment', p.vAlign);
                settings.set_string('horizontal-alignment', p.hAlign);
                settings.set_int('offset-x', 0);
                settings.set_int('offset-y', 0);
                toast(`Applied “${p.label}” layout`);
            });
            quickBox.append(btn);
        }
        quickPresetGroup.add(quickBox);

        const boxGroup = new Adw.PreferencesGroup({
            title: 'Box Geometry and Position',
            header_suffix: this._makeSectionResetButton(() => resetKeys(LAYOUT_KEYS, 'Box geometry')),
        });
        layoutPage.add(boxGroup);

        boxGroup.add(this._makeSliderRow(settings, 'box-width-percent', 'Box Width', 'Percentage of active monitor width', 30, 95, 1, '%'));
        boxGroup.add(this._makeSliderRow(settings, 'box-height-percent', 'Box Height', 'Percentage of active monitor height', 35, 95, 1, '%'));
        boxGroup.add(this._makeSliderRow(settings, 'box-padding', 'Inner Padding', 'Breathing room inside the floating box', 8, 48, 2, 'px'));
        boxGroup.add(this._makeSliderRow(settings, 'corner-radius', 'Corner Radius', 'Roundness of the floating box corners', 0, 48, 2, 'px'));
        boxGroup.add(this._makeSegmentedRow(
            settings,
            'horizontal-alignment',
            'Horizontal Position',
            'Anchor edge on screen',
            [
                { value: 'left', label: 'Left' },
                { value: 'center', label: 'Center' },
                { value: 'right', label: 'Right' },
            ]
        ));
        boxGroup.add(this._makeSegmentedRow(
            settings,
            'vertical-alignment',
            'Vertical Position',
            'Anchor height on screen',
            [
                { value: 'top', label: 'Top' },
                { value: 'center', label: 'Center' },
                { value: 'bottom', label: 'Bottom' },
            ]
        ));
        boxGroup.add(this._makeSliderRow(settings, 'offset-x', 'Horizontal Offset', 'Nudge left (-) or right (+)', -400, 400, 10, 'px'));
        boxGroup.add(this._makeSliderRow(settings, 'offset-y', 'Vertical Offset', 'Nudge up (-) or down (+)', -400, 400, 10, 'px'));

        const gridGroup = new Adw.PreferencesGroup({
            title: 'App Grid and Folders',
            description: 'Customize columns, icon size, spacing, Pinned folder, and filter bar without affecting native GNOME.',
            header_suffix: this._makeSectionResetButton(() => resetKeys(GRID_KEYS, 'Grid settings')),
        });
        layoutPage.add(gridGroup);

        gridGroup.add(this._makeSliderRow(settings, 'icon-size', 'Icon Size', 'App icon size in pixels', 32, 96, 4, 'px'));
        gridGroup.add(this._makeSliderRow(settings, 'tile-spacing', 'Tile Spacing', 'Gap between app tiles', 4, 72, 2, 'px'));

        const colsRow = this._makeSliderRow(settings, 'grid-columns', 'Columns', 'Number of apps per row (max adapts to box width, icon size, and spacing)', 2, 10, 1, '');
        gridGroup.add(colsRow);

        const updateMaxCols = () => {
            const display = Gdk.Display.get_default();
            const monitors = display?.get_monitors();
            const primary = monitors && monitors.get_n_items() > 0 ? monitors.get_item(0) : null;
            const monW = primary ? primary.get_geometry().width : 1920;

            const wPct = settings.get_int('box-width-percent');
            const pad = settings.get_int('box-padding');
            const iconSz = settings.get_int('icon-size');
            const spacing = settings.get_int('tile-spacing');
            const boxW = Math.min(Math.max(420, monW - 56), Math.max(420, Math.round(monW * (wPct / 100))));
            const usableW = Math.max(240, boxW - pad * 2 - 72);
            const minTileW = Math.max(88, iconSz + 36);
            const maxSafeCols = Math.max(2, Math.min(10, Math.floor((usableW + spacing) / (minTileW + spacing))));

            colsRow._setDynamicMax(maxSafeCols, `Up to ${maxSafeCols} columns fit at current width, icon size, and spacing`);
        };
        settings.connect('changed::box-width-percent', updateMaxCols);
        settings.connect('changed::box-padding', updateMaxCols);
        settings.connect('changed::icon-size', updateMaxCols);
        settings.connect('changed::tile-spacing', updateMaxCols);
        updateMaxCols();
        gridGroup.add(this._makeSwitchRow(
            settings,
            'group-pinned-in-folder',
            'Group Dock Apps in “Pinned” Folder',
            'Show a virtual Pinned folder in the floating grid for your dock apps (does not modify native GNOME)'
        ));
        const showFilterRow = new Adw.ActionRow({
            title: 'Show Filter Bar',
            subtitle: 'Show customizable tabs (All Apps, A–Z, Most Recent, Frequent, Pinned) inside the floating box',
        });
        const filterConfigBtn = new Gtk.Button({
            icon_name: 'emblem-system-symbolic',
            valign: Gtk.Align.CENTER,
            tooltip_text: 'Reorder filter tabs and choose default tab',
            css_classes: ['flat'],
        });
        filterConfigBtn.connect('clicked', () => {
            this._openFilterTabsDialog(window, settings);
        });
        const showFilterSwitch = new Gtk.Switch({
            valign: Gtk.Align.CENTER,
        });
        settings.bind('show-filter-pills', showFilterSwitch, 'active', Gio.SettingsBindFlags.DEFAULT);
        showFilterRow.add_suffix(filterConfigBtn);
        showFilterRow.add_suffix(showFilterSwitch);
        showFilterRow.activatable_widget = showFilterSwitch;
        gridGroup.add(showFilterRow);

        const rememberFilterRow = this._makeSwitchRow(
            settings,
            'remember-last-filter',
            'Remember Last Filter Tab',
            'Reopen on the last selected filter tab during the current session'
        );
        gridGroup.add(rememberFilterRow);
        const syncFilterSensitivity = () => {
            const enabled = settings.get_boolean('show-filter-pills');
            rememberFilterRow.sensitive = enabled;
            filterConfigBtn.sensitive = enabled;
        };
        settings.connect('changed::show-filter-pills', syncFilterSensitivity);
        syncFilterSensitivity();
        gridGroup.add(this._makeSwitchRow(settings, 'show-app-labels', 'Show App Names', 'Display labels below each icon'));
        gridGroup.add(this._makeSwitchRow(settings, 'show-running-indicator', 'Running App Dot', 'Show a subtle dot under open apps'));

        // ═══════════════════════════════════════════════════════════
        // PAGE 2: SEARCH
        // ═══════════════════════════════════════════════════════════
        const searchPage = new Adw.PreferencesPage({
            title: 'Search',
            icon_name: 'system-search-symbolic',
        });
        window.add(searchPage);

        const searchGroup = new Adw.PreferencesGroup({
            title: 'Integrated Search Box',
            description: 'Instant app search right inside the floating box with arrow-key selection.',
            header_suffix: this._makeSectionResetButton(() => resetKeys(SEARCH_KEYS, 'Search settings')),
        });
        searchPage.add(searchGroup);

        searchGroup.add(this._makeSwitchRow(settings, 'show-search-bar', 'Show Search Box', 'Include a search input inside the floating launcher'));

        const searchPosRow = this._makeSegmentedRow(
            settings,
            'search-bar-position',
            'Search Box Position',
            'Place search at the top or bottom of the box',
            [
                { value: 'top', label: 'Top' },
                { value: 'bottom', label: 'Bottom' },
            ]
        );
        const autoFocusRow = this._makeSwitchRow(settings, 'auto-focus-search', 'Auto-Focus on Open', 'Start typing right away when opened');
        const searchDescRow = this._makeSwitchRow(settings, 'search-descriptions', 'Match Descriptions and Keywords', 'Also match app descriptions and desktop keywords');
        const enterLaunchRow = this._makeSwitchRow(settings, 'launch-first-on-enter', 'Launch Selected Match on Enter', 'Pressing Enter launches the highlighted search result');

        const placeholderRow = new Adw.EntryRow({
            title: 'Placeholder Text',
            text: settings.get_string('search-placeholder'),
        });
        placeholderRow.connect('changed', () => {
            settings.set_string('search-placeholder', placeholderRow.get_text());
        });
        settings.connect('changed::search-placeholder', () => {
            const val = settings.get_string('search-placeholder');
            if (placeholderRow.get_text() !== val)
                placeholderRow.set_text(val);
        });

        searchGroup.add(searchPosRow);
        searchGroup.add(autoFocusRow);
        searchGroup.add(searchDescRow);
        searchGroup.add(enterLaunchRow);
        searchGroup.add(placeholderRow);

        const syncSearch = () => {
            const enabled = settings.get_boolean('show-search-bar');
            searchPosRow.sensitive = enabled;
            autoFocusRow.sensitive = enabled;
            searchDescRow.sensitive = enabled;
            enterLaunchRow.sensitive = enabled;
            placeholderRow.sensitive = enabled;
        };
        settings.connect('changed::show-search-bar', syncSearch);
        syncSearch();

        // ═══════════════════════════════════════════════════════════
        // PAGE 3: BEHAVIOR
        // ═══════════════════════════════════════════════════════════
        const behaviorPage = new Adw.PreferencesPage({
            title: 'Behavior',
            icon_name: 'preferences-system-symbolic',
        });
        window.add(behaviorPage);

        const triggerGroup = new Adw.PreferencesGroup({
            title: 'Triggers',
            description: 'Choose which actions open the floating box instead of GNOME’s native App Grid.',
            header_suffix: this._makeSectionResetButton(() => resetKeys(TRIGGER_KEYS, 'Trigger settings')),
        });
        behaviorPage.add(triggerGroup);

        triggerGroup.add(this._makeSwitchRow(
            settings,
            'intercept-show-apps',
            'Dock “Show Apps” Button',
            'Open the floating box when clicking the dock Show Apps button (disable for native)'
        ));
        triggerGroup.add(this._makeSwitchRow(
            settings,
            'intercept-system-shortcut',
            'System Keyboard Shortcut',
            'Follows GNOME’s “Show all apps” shortcut automatically (disable for native)'
        ));
        triggerGroup.add(this._makeSwitchRow(
            settings,
            'intercept-overview-swipe',
            'Three-Finger Swipe in Workspace Overview',
            'Float the box when swiping up in Workspace Overview (disable for native)'
        ));
        triggerGroup.add(this._makeSwitchRow(
            settings,
            'intercept-super-shortcuts',
            'Super Key',
            'Enable Super Key customization below (disable to keep GNOME’s default Super behavior)'
        ));

        const superGroup = new Adw.PreferencesGroup({
            title: 'Super Key',
            description: 'Active only when the Super Key trigger above is enabled.',
            header_suffix: this._makeSectionResetButton(() => resetKeys(SUPER_KEY_KEYS, 'Super key settings')),
        });
        behaviorPage.add(superGroup);

        const superModeRow = this._makeSegmentedRow(
            settings,
            'super-key-mode',
            'Super Key Mode',
            'Regular: 1 tap Overview, 2 taps App Menu. Reverse: 1 tap App Menu.',
            [
                { value: 'regular', label: 'Regular' },
                { value: 'reverse', label: 'Reverse' },
            ]
        );
        superGroup.add(superModeRow);

        const superWhenOpenRow = this._makeSegmentedRow(
            settings,
            'super-when-open',
            'While App Menu Is Open',
            'Action when pressing Super while the floating box is already open',
            [
                { value: 'nothing', label: 'Do Nothing' },
                { value: 'close-only', label: 'Close' },
                { value: 'open-overview', label: 'Open Overview' },
            ]
        );
        superGroup.add(superWhenOpenRow);

        const syncSuperGroup = () => {
            const enabled = settings.get_boolean('intercept-super-shortcuts');
            superModeRow.sensitive = enabled;
            superWhenOpenRow.sensitive = enabled;
        };
        settings.connect('changed::intercept-super-shortcuts', syncSuperGroup);
        syncSuperGroup();

        const windowGroup = new Adw.PreferencesGroup({
            title: 'Window Behavior',
        });
        behaviorPage.add(windowGroup);

        windowGroup.add(this._makeSwitchRow(
            settings,
            'close-on-click-outside',
            'Close on Click Outside',
            'Clicking outside dismisses the box without closing Overview'
        ));
        windowGroup.add(this._makeSwitchRow(
            settings,
            'close-on-launch',
            'Close After Launching App',
            'Automatically dismiss the box when launching an app'
        ));

        const motionGroup = new Adw.PreferencesGroup({
            title: 'Animation',
        });
        behaviorPage.add(motionGroup);

        motionGroup.add(this._makeSegmentedRow(
            settings,
            'animation-style',
            'Animation Style',
            'Transition used when opening and closing the floating box',
            [
                { value: 'scale-fade', label: 'Scale' },
                { value: 'fade', label: 'Fade' },
                { value: 'slide-up', label: 'Slide Up' },
                { value: 'none', label: 'None' },
            ]
        ));
        motionGroup.add(this._makeSliderRow(settings, 'animation-duration', 'Animation Speed', 'Transition duration in milliseconds', 0, 350, 10, 'ms'));

        const resetGroup = new Adw.PreferencesGroup({
            title: 'Reset',
            description: 'Restore all options across every tab back to factory defaults.',
        });
        behaviorPage.add(resetGroup);

        const resetAllRow = new Adw.ActionRow({
            title: 'Reset All Settings',
            subtitle: 'Reverts layout, grid, search, animation, and behavior options to defaults',
        });
        const resetAllBtn = new Gtk.Button({
            label: 'Reset to Defaults',
            valign: Gtk.Align.CENTER,
            css_classes: ['destructive-action', 'pill'],
        });
        resetAllBtn.connect('clicked', () => {
            const dialog = new Adw.AlertDialog({
                heading: 'Reset All Settings?',
                body: 'Every Floating App Grid preference will be restored to its default value.',
            });
            dialog.add_response('cancel', 'Cancel');
            dialog.add_response('reset', 'Reset');
            dialog.set_response_appearance('reset', Adw.ResponseAppearance.DESTRUCTIVE);
            dialog.set_default_response('cancel');
            dialog.set_close_response('cancel');
            dialog.connect('response', (_dlg, response) => {
                if (response === 'reset')
                    resetKeys(ALL_KEYS, 'All settings');
            });
            dialog.present(window);
        });
        resetAllRow.add_suffix(resetAllBtn);
        resetAllRow.set_activatable_widget(resetAllBtn);
        resetGroup.add(resetAllRow);
    }

    _openFilterTabsDialog(parentWindow, settings) {
        const dialog = new Adw.Dialog({
            title: 'Filter Bar Tabs',
            content_width: 440,
            content_height: 410,
        });

        const toolbarView = new Adw.ToolbarView();
        const headerBar = new Adw.HeaderBar();
        const resetBtn = new Gtk.Button({
            icon_name: 'edit-undo-symbolic',
            tooltip_text: 'Reset tab order and default',
            css_classes: ['flat'],
        });
        resetBtn.connect('clicked', () => {
            settings.reset('filter-tab-order');
            settings.reset('default-filter-tab');
        });
        headerBar.pack_start(resetBtn);
        toolbarView.add_top_bar(headerBar);

        const contentBox = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 12,
            margin_top: 16,
            margin_bottom: 16,
            margin_start: 16,
            margin_end: 16,
        });

        const descLabel = new Gtk.Label({
            label: 'Drag rows to reorder tabs and pick which tab opens by default. You can also right-click any tab in the app grid.',
            wrap: true,
            xalign: 0,
            css_classes: ['dim-label'],
        });
        contentBox.append(descLabel);

        const listBox = new Gtk.ListBox({
            selection_mode: Gtk.SelectionMode.NONE,
            css_classes: ['boxed-list'],
        });
        contentBox.append(listBox);

        const getOrder = () => {
            const raw = settings.get_strv('filter-tab-order') || [];
            const out = [];
            for (const id of raw) {
                if (FILTER_LABELS[id] && !out.includes(id))
                    out.push(id);
            }
            for (const id of DEFAULT_FILTER_ORDER) {
                if (!out.includes(id))
                    out.push(id);
            }
            return out;
        };

        const rebuildList = () => {
            let child = listBox.get_first_child();
            while (child) {
                const next = child.get_next_sibling();
                listBox.remove(child);
                child = next;
            }

            const order = getOrder();
            const defaultId = settings.get_string('default-filter-tab') || 'all';

            order.forEach((id, idx) => {
                const isDefault = id === defaultId;
                const row = new Adw.ActionRow({
                    title: FILTER_LABELS[id],
                    subtitle: isDefault ? 'Default tab on open' : '',
                });

                const dragHandle = new Gtk.Image({
                    icon_name: 'list-drag-handle-symbolic',
                    valign: Gtk.Align.CENTER,
                    css_classes: ['dim-label'],
                });
                row.add_prefix(dragHandle);

                const defaultBtn = new Gtk.Button({
                    label: isDefault ? 'Default' : 'Set Default',
                    valign: Gtk.Align.CENTER,
                    css_classes: isDefault ? ['suggested-action', 'pill'] : ['flat'],
                    sensitive: !isDefault,
                });
                defaultBtn.connect('clicked', () => {
                    settings.set_string('default-filter-tab', id);
                });
                row.add_suffix(defaultBtn);

                // GTK4 drag-and-drop reordering
                const dragSource = new Gtk.DragSource({
                    actions: Gdk.DragAction.MOVE,
                });
                dragSource.connect('prepare', () => {
                    return Gdk.ContentProvider.new_for_value(id);
                });
                dragSource.connect('drag-begin', (_src, drag) => {
                    row.opacity = 0.45;
                    const icon = Gtk.DragIcon.get_for_drag(drag);
                    const preview = new Gtk.Label({
                        label: FILTER_LABELS[id],
                        css_classes: ['card'],
                        margin_top: 4,
                        margin_bottom: 4,
                        margin_start: 8,
                        margin_end: 8,
                    });
                    icon.set_child(preview);
                });
                dragSource.connect('drag-end', () => {
                    row.opacity = 1.0;
                });
                row.add_controller(dragSource);

                const dropTarget = Gtk.DropTarget.new(GObject.TYPE_STRING, Gdk.DragAction.MOVE);
                dropTarget.connect('drop', (_target, draggedId) => {
                    if (typeof draggedId !== 'string' || draggedId === id)
                        return false;
                    const nextOrder = getOrder();
                    const fromIdx = nextOrder.indexOf(draggedId);
                    const toIdx = nextOrder.indexOf(id);
                    if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx)
                        return false;
                    nextOrder.splice(fromIdx, 1);
                    nextOrder.splice(toIdx, 0, draggedId);
                    settings.set_strv('filter-tab-order', nextOrder);
                    return true;
                });
                row.add_controller(dropTarget);

                listBox.append(row);
            });
        };

        const orderId = settings.connect('changed::filter-tab-order', rebuildList);
        const defId = settings.connect('changed::default-filter-tab', rebuildList);
        dialog.connect('closed', () => {
            settings.disconnect(orderId);
            settings.disconnect(defId);
        });

        rebuildList();
        toolbarView.set_content(contentBox);
        dialog.set_child(toolbarView);
        dialog.present(parentWindow);
    }

    _makeSectionResetButton(onReset) {
        const btn = new Gtk.Button({
            icon_name: 'view-refresh-symbolic',
            tooltip_text: 'Reset this section to defaults',
            valign: Gtk.Align.CENTER,
            css_classes: ['flat'],
        });
        btn.connect('clicked', onReset);
        return btn;
    }

    _makeSliderRow(settings, key, title, subtitle, min, max, step, unit) {
        const row = new Adw.PreferencesRow({
            activatable: false,
        });

        const outer = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 4,
            margin_top: 10,
            margin_bottom: 10,
            margin_start: 14,
            margin_end: 14,
        });

        const header = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 8,
        });

        const titleBox = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 2,
            hexpand: true,
        });

        titleBox.append(new Gtk.Label({
            label: title,
            xalign: 0,
            wrap: true,
        }));

        let subLabel = null;
        if (subtitle) {
            subLabel = new Gtk.Label({
                label: subtitle,
                xalign: 0,
                wrap: true,
                css_classes: ['caption', 'dim-label'],
            });
            titleBox.append(subLabel);
        }

        const formatVal = v => (unit ? `${v} ${unit}` : `${v}`);
        const valueLabel = new Gtk.Label({
            label: formatVal(settings.get_int(key)),
            valign: Gtk.Align.CENTER,
            css_classes: ['numeric', 'dim-label'],
        });

        const defaultVal = settings.get_default_value(key).unpack();
        const resetBtn = new Gtk.Button({
            icon_name: 'edit-undo-symbolic',
            tooltip_text: `Reset to default (${formatVal(defaultVal)})`,
            valign: Gtk.Align.CENTER,
            css_classes: ['flat', 'circular'],
            sensitive: settings.get_int(key) !== defaultVal,
        });
        resetBtn.connect('clicked', () => settings.reset(key));

        header.append(titleBox);
        header.append(valueLabel);
        header.append(resetBtn);

        let currentMax = max;
        const adj = new Gtk.Adjustment({
            lower: min,
            upper: max,
            step_increment: step,
            page_increment: step * 5,
            value: settings.get_int(key),
        });
        const scale = new Gtk.Scale({
            orientation: Gtk.Orientation.HORIZONTAL,
            adjustment: adj,
            draw_value: false,
            hexpand: true,
        });
        scale.set_round_digits(0);

        let syncing = false;
        scale.connect('value-changed', () => {
            if (syncing)
                return;
            const raw = Math.round(scale.get_value() / step) * step;
            const clamped = Math.max(min, Math.min(currentMax, raw));
            valueLabel.set_label(formatVal(clamped));
            resetBtn.sensitive = clamped !== defaultVal;
            if (settings.get_int(key) !== clamped)
                settings.set_int(key, clamped);
        });

        settings.connect(`changed::${key}`, () => {
            syncing = true;
            const val = settings.get_int(key);
            scale.set_value(Math.min(val, currentMax));
            valueLabel.set_label(formatVal(val));
            resetBtn.sensitive = val !== defaultVal;
            syncing = false;
        });

        row._setDynamicMax = (newMax, newSubtitle) => {
            currentMax = Math.max(min, newMax);
            syncing = true;
            adj.set_upper(currentMax);
            if (subLabel && newSubtitle)
                subLabel.set_label(newSubtitle);
            const curVal = settings.get_int(key);
            if (curVal > currentMax) {
                settings.set_int(key, currentMax);
                scale.set_value(currentMax);
                valueLabel.set_label(formatVal(currentMax));
            } else {
                scale.set_value(curVal);
            }
            syncing = false;
        };

        outer.append(header);
        outer.append(scale);
        row.set_child(outer);
        return row;
    }

    _makeSegmentedRow(settings, key, title, subtitle, options) {
        const row = new Adw.PreferencesRow({
            activatable: false,
        });

        const outer = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 8,
            margin_top: 10,
            margin_bottom: 12,
            margin_start: 14,
            margin_end: 14,
        });

        const titleBox = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 2,
        });
        titleBox.append(new Gtk.Label({
            label: title,
            xalign: 0,
            wrap: true,
        }));
        let subLabel = null;
        if (subtitle) {
            subLabel = new Gtk.Label({
                label: subtitle,
                xalign: 0,
                wrap: true,
                css_classes: ['caption', 'dim-label'],
            });
            titleBox.append(subLabel);
        }

        const groupBox = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            homogeneous: true,
            hexpand: true,
            css_classes: ['linked'],
        });

        let firstBtn = null;
        const buttons = new Map();
        let syncing = false;

        for (const opt of options) {
            const btn = new Gtk.ToggleButton({
                label: opt.label,
            });
            if (firstBtn)
                btn.set_group(firstBtn);
            else
                firstBtn = btn;

            btn.connect('toggled', () => {
                if (syncing || !btn.active)
                    return;
                if (settings.get_string(key) !== opt.value)
                    settings.set_string(key, opt.value);
            });

            buttons.set(opt.value, btn);
            groupBox.append(btn);
        }

        const syncFromSettings = () => {
            syncing = true;
            const cur = settings.get_string(key);
            const target = buttons.get(cur) || firstBtn;
            if (target && !target.active)
                target.active = true;
            syncing = false;
        };

        syncFromSettings();
        settings.connect(`changed::${key}`, syncFromSettings);

        outer.append(titleBox);
        outer.append(groupBox);
        row.set_child(outer);
        return row;
    }

    _makeSwitchRow(settings, key, title, subtitle) {
        const row = new Adw.SwitchRow({
            title,
            subtitle,
        });
        settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
        return row;
    }
}
