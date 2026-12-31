import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk';
import Pango from 'gi://Pango';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {
    DEDUP_SECTION_IDS,
    DEFAULT_USER_SECTION_ORDER,
    USER_SECTION_LABELS,
    cloneUserTab,
    createNewUserTab,
    getAllOrderedFilterIds,
    getFilterLabel,
    loadUserTabs,
    saveUserTabs,
} from './tabStore.js';

const LAYOUT_KEYS = [
    'box-width-percent', 'box-height-percent', 'box-padding', 'corner-radius',
    'horizontal-alignment', 'vertical-alignment', 'offset-x', 'offset-y',
];

const GRID_KEYS = [
    'grid-columns', 'icon-size', 'tile-spacing', 'group-pinned-in-folder',
    'show-app-labels', 'show-running-indicator',
];

const TAB_KEYS = [
    'show-filter-pills', 'remember-last-filter', 'filter-tab-order',
    'enabled-filter-tabs', 'default-filter-tab', 'tab-scroll-inputs',
    'tab-switch-loop', 'tab-switch-animation',
];

const SEARCH_KEYS = [
    'show-search-bar', 'search-mode', 'search-bar-position',
    'auto-focus-search', 'search-descriptions', 'launch-first-on-enter', 'search-placeholder',
];

const TRIGGER_KEYS = ['intercept-show-apps', 'intercept-system-shortcut', 'intercept-overview-swipe', 'intercept-super-shortcuts'];
const SUPER_KEY_KEYS = ['super-key-mode', 'super-when-open'];
const SUPER_LONG_PRESS_KEYS = ['super-long-press-enabled', 'super-long-press-action', 'super-long-press-trigger', 'super-long-press-duration'];

const ALL_KEYS = [
    ...LAYOUT_KEYS, ...GRID_KEYS, ...TAB_KEYS, 'user-custom-tabs', ...SEARCH_KEYS,
    ...TRIGGER_KEYS, ...SUPER_KEY_KEYS, ...SUPER_LONG_PRESS_KEYS,
    'close-on-click-outside', 'close-on-launch', 'animation-style', 'animation-duration',
];

const PRESETS = [
    {id: 'compact', label: 'Compact', w: 46, h: 58, cols: 5, icon: 48, vAlign: 'center', hAlign: 'center'},
    {id: 'balanced', label: 'Balanced', w: 54, h: 68, cols: 6, icon: 64, vAlign: 'center', hAlign: 'center'},
    {id: 'spacious', label: 'Spacious', w: 74, h: 78, cols: 8, icon: 60, vAlign: 'center', hAlign: 'center'},
    {id: 'dock', label: 'Dock', w: 52, h: 62, cols: 6, icon: 52, vAlign: 'bottom', hAlign: 'center'},
];

const SHORT_SECTION_LABELS = {apps: 'Selected', pinned: 'Pinned', recent: 'Recent', frequent: 'Frequent'};

function getAccentRGBA() {
    try {
        const sm = Adw.StyleManager.get_default();
        if (typeof sm.get_accent_color_rgba === 'function')
            return sm.get_accent_color_rgba();
    } catch {
        // fallback below
    }
    return new Gdk.RGBA({red: 0.21, green: 0.52, blue: 0.89, alpha: 1.0});
}

function roundedRect(cr, x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    cr.newSubPath();
    cr.arc(x + w - rad, y + rad, rad, -Math.PI / 2, 0);
    cr.arc(x + w - rad, y + h - rad, rad, 0, Math.PI / 2);
    cr.arc(x + rad, y + h - rad, rad, Math.PI / 2, Math.PI);
    cr.arc(x + rad, y + rad, rad, Math.PI, (3 * Math.PI) / 2);
    cr.closePath();
}

function computeMaxSafeCols(wPct, pad, iconSz, spacing) {
    const monitors = Gdk.Display.get_default()?.get_monitors();
    const monW = monitors && monitors.get_n_items() > 0 ? monitors.get_item(0).get_geometry().width : 1920;
    const boxW = Math.min(Math.max(420, monW - 56), Math.max(420, Math.round(monW * (wPct / 100))));
    const usableW = Math.max(240, boxW - pad * 2 - 72);
    const minTileW = Math.max(88, iconSz + 36);
    return Math.max(2, Math.min(10, Math.floor((usableW + spacing) / (minTileW + spacing))));
}

export default class FloatingAppGridPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window.set_default_size(540, 620);
        window.set_search_enabled(true);

        const trackedSignals = [];
        const onSetting = (key, cb) => {
            const id = settings.connect(`changed::${key}`, cb);
            trackedSignals.push(id);
            return id;
        };
        window.connect('close-request', () => {
            trackedSignals.forEach(id => settings.disconnect(id));
            trackedSignals.length = 0;
            return false;
        });

        const toast = title => window.add_toast(new Adw.Toast({title, timeout: 2}));
        const resetKeys = (keys, label) => {
            keys.forEach(k => settings.reset(k));
            toast(`${label} reset`);
        };
        const bindSwitch = (group, key, title, subtitle = '', visible = true) => {
            const row = new Adw.SwitchRow({title, ...(subtitle ? {subtitle} : {}), visible});
            settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
            group.add(row);
            return row;
        };
        const settingsSlider = (group, opts) => {
            const row = this._makeSliderRow({
                ...opts,
                get: () => settings.get_int(opts.key),
                set: v => settings.set_int(opts.key, v),
                connectExternal: cb => onSetting(opts.key, cb),
            });
            group.add(row);
            return row;
        };
        const settingsSegmented = (group, key, title, subtitle, options, visible = true) => {
            const row = this._makeSegmentedRow({
                title,
                subtitle,
                options,
                get: () => settings.get_string(key),
                set: v => settings.set_string(key, v),
                connectExternal: cb => onSetting(key, cb),
            });
            row.visible = visible;
            group.add(row);
            return row;
        };

        // =====================================================================
        // PAGE 1: LAYOUT
        // =====================================================================
        const layoutPage = new Adw.PreferencesPage({title: 'Layout', icon_name: 'view-grid-symbolic'});
        window.add(layoutPage);

        const presetGroup = new Adw.PreferencesGroup({title: 'Layout Preset'});
        layoutPage.add(presetGroup);

        const presetRow = new Adw.PreferencesRow({activatable: false});
        const presetGrid = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 10,
            homogeneous: true,
            margin_top: 12,
            margin_bottom: 12,
            margin_start: 12,
            margin_end: 12,
        });
        const presetCards = PRESETS.map(p => {
            const card = this._makePresetPreviewCard(p, () => {
                settings.set_int('box-width-percent', p.w);
                settings.set_int('box-height-percent', p.h);
                settings.set_int('grid-columns', p.cols);
                settings.set_int('icon-size', p.icon);
                settings.set_string('vertical-alignment', p.vAlign);
                settings.set_string('horizontal-alignment', p.hAlign);
                settings.set_int('offset-x', 0);
                settings.set_int('offset-y', 0);
                toast(`${p.label} applied`);
            });
            presetGrid.append(card.widget);
            return {p, ...card};
        });
        const syncPresets = () => {
            const w = settings.get_int('box-width-percent');
            const h = settings.get_int('box-height-percent');
            const c = settings.get_int('grid-columns');
            const i = settings.get_int('icon-size');
            const va = settings.get_string('vertical-alignment');
            const ha = settings.get_string('horizontal-alignment');
            const ox = settings.get_int('offset-x');
            const oy = settings.get_int('offset-y');
            for (const {p, setSelected} of presetCards)
                setSelected(w === p.w && h === p.h && c === p.cols && i === p.icon && va === p.vAlign && ha === p.hAlign && ox === 0 && oy === 0);
        };
        syncPresets();
        ['box-width-percent', 'box-height-percent', 'grid-columns', 'icon-size', 'vertical-alignment', 'horizontal-alignment', 'offset-x', 'offset-y']
            .forEach(k => onSetting(k, syncPresets));
        presetRow.set_child(presetGrid);
        presetGroup.add(presetRow);

        const boxGroup = new Adw.PreferencesGroup({
            title: 'Box',
            header_suffix: this._makeResetBtn(() => resetKeys(LAYOUT_KEYS, 'Box')),
        });
        layoutPage.add(boxGroup);
        settingsSlider(boxGroup, {key: 'box-width-percent', title: 'Width', lower: 35, upper: 92, step: 1, unit: '%', marks: [{value: 35, label: '35%'}, {value: 64, label: '64%'}, {value: 92, label: '92%'}]});
        settingsSlider(boxGroup, {key: 'box-height-percent', title: 'Height', lower: 35, upper: 90, step: 1, unit: '%', marks: [{value: 35, label: '35%'}, {value: 62, label: '62%'}, {value: 90, label: '90%'}]});
        settingsSlider(boxGroup, {key: 'box-padding', title: 'Padding', lower: 8, upper: 48, step: 2, unit: 'px', marks: [{value: 8, label: '8'}, {value: 28, label: '28'}, {value: 48, label: '48'}]});
        settingsSlider(boxGroup, {key: 'corner-radius', title: 'Corner Radius', lower: 0, upper: 48, step: 2, unit: 'px', marks: [{value: 0, label: '0'}, {value: 24, label: '24'}, {value: 48, label: '48'}]});
        settingsSegmented(boxGroup, 'horizontal-alignment', 'Horizontal', '', [{value: 'left', label: 'Left'}, {value: 'center', label: 'Center'}, {value: 'right', label: 'Right'}]);
        settingsSegmented(boxGroup, 'vertical-alignment', 'Vertical', '', [{value: 'top', label: 'Top'}, {value: 'center', label: 'Center'}, {value: 'bottom', label: 'Bottom'}]);
        settingsSlider(boxGroup, {key: 'offset-x', title: 'Offset X', lower: -400, upper: 400, step: 10, unit: 'px', marks: [{value: -400, label: '-400'}, {value: 0, label: '0'}, {value: 400, label: '+400'}]});
        settingsSlider(boxGroup, {key: 'offset-y', title: 'Offset Y', lower: -400, upper: 400, step: 10, unit: 'px', marks: [{value: -400, label: '-400'}, {value: 0, label: '0'}, {value: 400, label: '+400'}]});

        const gridGroup = new Adw.PreferencesGroup({
            title: 'App Grid',
            header_suffix: this._makeResetBtn(() => resetKeys(GRID_KEYS, 'App Grid')),
        });
        layoutPage.add(gridGroup);
        settingsSlider(gridGroup, {key: 'icon-size', title: 'Icon Size', lower: 32, upper: 96, step: 4, unit: 'px', marks: [{value: 32, label: '32'}, {value: 64, label: '64'}, {value: 96, label: '96'}]});
        settingsSlider(gridGroup, {key: 'tile-spacing', title: 'Tile Spacing', lower: 4, upper: 72, step: 2, unit: 'px', marks: [{value: 4, label: '4'}, {value: 36, label: '36'}, {value: 72, label: '72'}]});
        const colsRow = settingsSlider(gridGroup, {key: 'grid-columns', title: 'Columns', lower: 2, upper: 10, step: 1, marks: [{value: 2, label: '2'}, {value: 6, label: '6'}, {value: 10, label: '10'}]});

        const updateMaxCols = () => {
            const maxSafe = computeMaxSafeCols(
                settings.get_int('box-width-percent'),
                settings.get_int('box-padding'),
                settings.get_int('icon-size'),
                settings.get_int('tile-spacing')
            );
            colsRow._setDynamicMax(maxSafe, `Max ${maxSafe} fit at current width`);
        };
        ['box-width-percent', 'box-padding', 'icon-size', 'tile-spacing'].forEach(k => onSetting(k, updateMaxCols));
        updateMaxCols();

        bindSwitch(gridGroup, 'group-pinned-in-folder', 'Pinned Folder', 'Virtual folder for dock apps');
        bindSwitch(gridGroup, 'show-app-labels', 'App Names');
        bindSwitch(gridGroup, 'show-running-indicator', 'Running Dot');

        // =====================================================================
        // PAGE 2: TABS
        // =====================================================================
        const tabsPage = new Adw.PreferencesPage({title: 'Tabs', icon_name: 'view-paged-symbolic'});
        window.add(tabsPage);

        const barGroup = new Adw.PreferencesGroup({
            title: 'Filter Bar',
            header_suffix: this._makeResetBtn(() => resetKeys(TAB_KEYS, 'Tabs')),
        });
        tabsPage.add(barGroup);
        bindSwitch(barGroup, 'show-filter-pills', 'Show Filter Bar');
        const rememberFilterRow = bindSwitch(barGroup, 'remember-last-filter', 'Remember Last Tab', '', settings.get_boolean('show-filter-pills'));

        const tabsListGroup = new Adw.PreferencesGroup({
            title: 'Tabs',
            description: 'Drag to reorder · Star sets default',
            visible: settings.get_boolean('show-filter-pills'),
        });
        tabsPage.add(tabsListGroup);

        const createGroup = new Adw.PreferencesGroup({visible: settings.get_boolean('show-filter-pills')});
        const createBtnRow = new Adw.ButtonRow({title: 'Create New', start_icon_name: 'list-add-symbolic'});
        createBtnRow.connect('activated', () => this._openTabDialog(window, settings, null));
        createGroup.add(createBtnRow);
        tabsPage.add(createGroup);

        const navGroup = new Adw.PreferencesGroup({
            title: 'Tab Switching',
            visible: settings.get_boolean('show-filter-pills'),
        });
        tabsPage.add(navGroup);

        const scrollInputsRow = new Adw.ActionRow({
            title: 'Horizontal Scroll',
            subtitle: 'Select inputs that switch tabs',
        });
        const scrollInputsBox = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            valign: Gtk.Align.CENTER,
            css_classes: ['linked'],
        });
        const scrollInputButtons = new Map();
        let syncingInputs = false;
        const initInputs = new Set(settings.get_strv('tab-scroll-inputs') || []);
        for (const opt of [
            {value: 'two-finger', label: '2-Finger'},
            {value: 'three-finger', label: '3-Finger'},
            {value: 'mouse', label: 'Mouse'},
        ]) {
            const btn = new Gtk.ToggleButton({label: opt.label, active: initInputs.has(opt.value)});
            btn.connect('toggled', () => {
                if (syncingInputs)
                    return;
                const next = [...scrollInputButtons.entries()].filter(([, b]) => b.active).map(([k]) => k);
                settings.set_strv('tab-scroll-inputs', next);
            });
            scrollInputButtons.set(opt.value, btn);
            scrollInputsBox.append(btn);
        }
        onSetting('tab-scroll-inputs', () => {
            syncingInputs = true;
            const cur = new Set(settings.get_strv('tab-scroll-inputs') || []);
            for (const [k, b] of scrollInputButtons.entries())
                b.active = cur.has(k);
            syncingInputs = false;
        });
        scrollInputsRow.add_suffix(scrollInputsBox);
        navGroup.add(scrollInputsRow);

        bindSwitch(navGroup, 'tab-switch-loop', 'Loop Tabs', 'Wrap between first and last tab');
        settingsSegmented(navGroup, 'tab-switch-animation', 'Animation', '', [
            {value: 'slide', label: 'Slide'},
            {value: 'fade', label: 'Fade'},
            {value: 'none', label: 'None'},
        ]);

        let tabRowWidgets = [];
        const rebuildTabsList = () => {
            tabRowWidgets.forEach(r => tabsListGroup.remove(r));
            tabRowWidgets = [];

            const userTabs = loadUserTabs(settings);
            const userTabById = new Map(userTabs.map(t => [t.id, t]));
            const order = getAllOrderedFilterIds(settings, userTabs);
            const rawEnabled = (settings.get_strv('enabled-filter-tabs') || []).filter(id => order.includes(id));
            const enabledSet = new Set(rawEnabled.length > 0 ? rawEnabled : order);
            const defaultId = settings.get_string('default-filter-tab') || 'all';

            for (const id of order) {
                const userTab = userTabById.get(id) || null;
                const label = getFilterLabel(id, userTabs);
                const isEnabled = enabledSet.has(id);
                const isDefault = id === defaultId;

                const row = new Adw.ActionRow({title: label, subtitle: isEnabled ? '' : 'Hidden'});
                row.add_prefix(new Gtk.Image({icon_name: 'list-drag-handle-symbolic', valign: Gtk.Align.CENTER, css_classes: ['dim-label']}));

                if (userTab) {
                    if (userTab.id !== 'custom') {
                        const delBtn = new Gtk.Button({
                            icon_name: 'user-trash-symbolic',
                            valign: Gtk.Align.CENTER,
                            tooltip_text: `Delete “${label}”`,
                            css_classes: ['flat'],
                        });
                        delBtn.connect('clicked', () => this._confirmDeleteUserTab(window, settings, userTab));
                        row.add_suffix(delBtn);
                    }
                    const gearBtn = new Gtk.Button({
                        icon_name: 'emblem-system-symbolic',
                        valign: Gtk.Align.CENTER,
                        tooltip_text: `Edit “${label}”`,
                        css_classes: ['flat'],
                    });
                    gearBtn.connect('clicked', () => this._openTabDialog(window, settings, userTab.id));
                    row.add_suffix(gearBtn);
                }

                const defaultBtn = new Gtk.Button({
                    icon_name: isDefault ? 'starred-symbolic' : 'non-starred-symbolic',
                    valign: Gtk.Align.CENTER,
                    tooltip_text: isDefault ? 'Default tab' : 'Set as default',
                    css_classes: isDefault ? ['flat', 'accent'] : ['flat', 'dim-label'],
                });
                defaultBtn.connect('clicked', () => {
                    if (isDefault)
                        return;
                    const next = new Set(enabledSet);
                    next.add(id);
                    settings.set_strv('enabled-filter-tabs', [...next]);
                    settings.set_string('default-filter-tab', id);
                });
                row.add_suffix(defaultBtn);

                const sw = new Gtk.Switch({
                    active: isEnabled,
                    valign: Gtk.Align.CENTER,
                    sensitive: !(isEnabled && enabledSet.size <= 1),
                    margin_start: 4,
                });
                sw.connect('notify::active', () => {
                    const next = new Set(enabledSet);
                    if (sw.active) {
                        next.add(id);
                    } else {
                        if (next.size <= 1)
                            return;
                        next.delete(id);
                        if (settings.get_string('default-filter-tab') === id)
                            settings.set_string('default-filter-tab', order.find(t => next.has(t)) || 'all');
                    }
                    settings.set_strv('enabled-filter-tabs', [...next]);
                });
                row.add_suffix(sw);

                this._attachDragReorder(
                    row, id, label,
                    () => getAllOrderedFilterIds(settings, loadUserTabs(settings)),
                    next => settings.set_strv('filter-tab-order', next)
                );
                tabsListGroup.add(row);
                tabRowWidgets.push(row);
            }
        };
        ['filter-tab-order', 'enabled-filter-tabs', 'default-filter-tab', 'user-custom-tabs']
            .forEach(k => onSetting(k, rebuildTabsList));
        rebuildTabsList();

        onSetting('show-filter-pills', () => {
            const on = settings.get_boolean('show-filter-pills');
            rememberFilterRow.visible = on;
            tabsListGroup.visible = on;
            createGroup.visible = on;
            navGroup.visible = on;
        });

        // =====================================================================
        // PAGE 2: SEARCH
        // =====================================================================
        const searchPage = new Adw.PreferencesPage({title: 'Search', icon_name: 'system-search-symbolic'});
        window.add(searchPage);

        const searchGroup = new Adw.PreferencesGroup({
            title: 'Search Bar',
            header_suffix: this._makeResetBtn(() => resetKeys(SEARCH_KEYS, 'Search')),
        });
        searchPage.add(searchGroup);

        bindSwitch(searchGroup, 'show-search-bar', 'Show Search Bar');
        const initSearchOn = settings.get_boolean('show-search-bar');
        const initAppsMode = settings.get_string('search-mode') !== 'gnome';

        const searchModeRow = settingsSegmented(searchGroup, 'search-mode', 'Search Mode', 'Apps Only or all GNOME providers', [
            {value: 'apps', label: 'Apps Only'},
            {value: 'gnome', label: 'GNOME Search'},
        ], initSearchOn);
        const searchPosRow = settingsSegmented(searchGroup, 'search-bar-position', 'Position', '', [
            {value: 'top', label: 'Top'},
            {value: 'bottom', label: 'Bottom'},
        ], initSearchOn);
        const autoFocusRow = bindSwitch(searchGroup, 'auto-focus-search', 'Auto-Focus on Open', '', initSearchOn);
        const searchDescRow = bindSwitch(searchGroup, 'search-descriptions', 'Match Descriptions', 'Include comments and keywords', initSearchOn && initAppsMode);
        const enterLaunchRow = bindSwitch(searchGroup, 'launch-first-on-enter', 'Enter Launches Selected', '', initSearchOn);

        const placeholderRow = new Adw.EntryRow({
            title: 'Placeholder',
            text: settings.get_string('search-placeholder'),
            visible: initSearchOn,
        });
        placeholderRow.connect('changed', () => settings.set_string('search-placeholder', placeholderRow.get_text()));
        onSetting('search-placeholder', () => {
            const v = settings.get_string('search-placeholder');
            if (placeholderRow.get_text() !== v)
                placeholderRow.set_text(v);
        });
        searchGroup.add(placeholderRow);

        const syncSearchRows = () => {
            const on = settings.get_boolean('show-search-bar');
            const appsMode = settings.get_string('search-mode') !== 'gnome';
            for (const r of [searchModeRow, searchPosRow, autoFocusRow, enterLaunchRow, placeholderRow])
                r.visible = on;
            searchDescRow.visible = on && appsMode;
        };
        onSetting('show-search-bar', syncSearchRows);
        onSetting('search-mode', syncSearchRows);

        // =====================================================================
        // PAGE 3: BEHAVIOR
        // =====================================================================
        const behaviorPage = new Adw.PreferencesPage({title: 'Behavior', icon_name: 'preferences-system-symbolic'});
        window.add(behaviorPage);

        const triggerGroup = new Adw.PreferencesGroup({
            title: 'Triggers',
            header_suffix: this._makeResetBtn(() => resetKeys(TRIGGER_KEYS, 'Triggers')),
        });
        behaviorPage.add(triggerGroup);
        bindSwitch(triggerGroup, 'intercept-show-apps', 'Dock “Show Apps”');
        bindSwitch(triggerGroup, 'intercept-system-shortcut', 'System Shortcut', 'Follows GNOME Show All Apps');
        bindSwitch(triggerGroup, 'intercept-overview-swipe', 'Overview Swipe', 'Three-finger swipe up');
        bindSwitch(triggerGroup, 'intercept-super-shortcuts', 'Super Key');

        const superGroup = new Adw.PreferencesGroup({
            title: 'Super Key',
            header_suffix: this._makeResetBtn(() => resetKeys(SUPER_KEY_KEYS, 'Super key')),
            visible: settings.get_boolean('intercept-super-shortcuts'),
        });
        behaviorPage.add(superGroup);
        settingsSegmented(superGroup, 'super-key-mode', 'Mode', 'Regular: Overview first · Reverse: Menu first', [
            {value: 'regular', label: 'Regular'},
            {value: 'reverse', label: 'Reverse'},
        ]);
        settingsSegmented(superGroup, 'super-when-open', 'When Open', '', [
            {value: 'nothing', label: 'Nothing'},
            {value: 'close-only', label: 'Close'},
            {value: 'open-overview', label: 'Overview'},
        ]);
        onSetting('intercept-super-shortcuts', () => {
            superGroup.visible = settings.get_boolean('intercept-super-shortcuts');
        });

        const longPressGroup = new Adw.PreferencesGroup({
            title: 'Long-Press Super',
            header_suffix: this._makeResetBtn(() => resetKeys(SUPER_LONG_PRESS_KEYS, 'Long-press Super')),
        });
        behaviorPage.add(longPressGroup);
        bindSwitch(longPressGroup, 'super-long-press-enabled', 'Enable Long-Press');
        const initLp = settings.get_boolean('super-long-press-enabled');
        const lpActionRow = settingsSegmented(longPressGroup, 'super-long-press-action', 'Action', '', [
            {value: 'floating-grid', label: 'Floating'},
            {value: 'native-grid', label: 'Native'},
            {value: 'overview', label: 'Overview'},
        ], initLp);
        const lpTriggerRow = settingsSegmented(longPressGroup, 'super-long-press-trigger', 'Trigger', '', [
            {value: 'hold', label: 'While Holding'},
            {value: 'release', label: 'On Release'},
        ], initLp);
        const lpDurationRow = settingsSlider(longPressGroup, {
            key: 'super-long-press-duration', title: 'Hold Duration', lower: 250, upper: 1000, step: 25, unit: 'ms',
            marks: [{value: 250, label: '250'}, {value: 600, label: '600'}, {value: 1000, label: '1000'}],
        });
        lpDurationRow.visible = initLp;
        onSetting('super-long-press-enabled', () => {
            const on = settings.get_boolean('super-long-press-enabled');
            lpActionRow.visible = on;
            lpTriggerRow.visible = on;
            lpDurationRow.visible = on;
        });

        const windowGroup = new Adw.PreferencesGroup({title: 'Window'});
        behaviorPage.add(windowGroup);
        bindSwitch(windowGroup, 'close-on-click-outside', 'Close on Click Outside');
        bindSwitch(windowGroup, 'close-on-launch', 'Close After Launch');

        const motionGroup = new Adw.PreferencesGroup({title: 'Animation'});
        behaviorPage.add(motionGroup);
        settingsSegmented(motionGroup, 'animation-style', 'Style', '', [
            {value: 'scale-fade', label: 'Scale'},
            {value: 'fade', label: 'Fade'},
            {value: 'slide-up', label: 'Slide'},
            {value: 'none', label: 'None'},
        ]);
        const animDurRow = settingsSlider(motionGroup, {
            key: 'animation-duration', title: 'Duration', lower: 0, upper: 350, step: 10, unit: 'ms',
            marks: [{value: 0, label: '0'}, {value: 150, label: '150'}, {value: 350, label: '350'}],
        });
        animDurRow.visible = settings.get_string('animation-style') !== 'none';
        onSetting('animation-style', () => {
            animDurRow.visible = settings.get_string('animation-style') !== 'none';
        });

        const footerGroup = new Adw.PreferencesGroup({title: 'Danger Zone'});
        behaviorPage.add(footerGroup);
        const resetAllRow = new Adw.ActionRow({title: 'Reset All Settings'});
        const resetAllBtn = new Gtk.Button({label: 'Reset', valign: Gtk.Align.CENTER, css_classes: ['destructive-action']});
        resetAllBtn.connect('clicked', () => {
            const d = new Adw.AlertDialog({
                heading: 'Reset All Settings?',
                body: 'All Floating App Grid preferences will be restored to their default values.',
            });
            d.add_response('cancel', 'Cancel');
            d.add_response('reset', 'Reset All');
            d.set_response_appearance('reset', Adw.ResponseAppearance.DESTRUCTIVE);
            d.set_default_response('cancel');
            d.set_close_response('cancel');
            d.connect('response', (_dlg, res) => { if (res === 'reset') resetKeys(ALL_KEYS, 'All settings'); });
            d.present(window);
        });
        resetAllRow.add_suffix(resetAllBtn);
        footerGroup.add(resetAllRow);
    }

    _confirmDeleteUserTab(parentWindow, settings, tab) {
        if (!tab || tab.id === 'custom')
            return;
        const confirm = new Adw.AlertDialog({
            heading: `Delete “${tab.name}”?`,
            body: 'This custom tab will be permanently removed from the Filter Bar. Your apps are not affected.',
        });
        confirm.add_response('cancel', 'Cancel');
        confirm.add_response('delete', 'Delete');
        confirm.set_response_appearance('delete', Adw.ResponseAppearance.DESTRUCTIVE);
        confirm.set_default_response('cancel');
        confirm.set_close_response('cancel');

        confirm.connect('response', (_d, res) => {
            if (res !== 'delete')
                return;
            saveUserTabs(settings, loadUserTabs(settings).filter(t => t.id !== tab.id));
            settings.set_strv('filter-tab-order', (settings.get_strv('filter-tab-order') || []).filter(id => id !== tab.id));
            const nextEnabled = (settings.get_strv('enabled-filter-tabs') || []).filter(id => id !== tab.id);
            if (nextEnabled.length === 0)
                nextEnabled.push('all');
            settings.set_strv('enabled-filter-tabs', nextEnabled);
            if (settings.get_string('default-filter-tab') === tab.id)
                settings.set_string('default-filter-tab', nextEnabled[0] || 'all');
        });
        confirm.present(parentWindow);
    }

    // =========================================================================
    // ONE Unified Custom Tab Editor (handles Home, Existing Custom Tabs, & Create New)
    // =========================================================================

    _openTabDialog(parentWindow, settings, tabId) {
        const isCreate = !tabId;
        const existing = !isCreate ? loadUserTabs(settings).find(t => t.id === tabId) : null;
        if (!isCreate && !existing)
            return;

        const state = existing ? cloneUserTab(existing) : createNewUserTab(settings);
        const persist = () => {
            if (isCreate)
                return;
            const list = loadUserTabs(settings);
            const idx = list.findIndex(t => t.id === state.id);
            const nextTab = {...cloneUserTab(state), name: state.name.trim() || 'Custom'};
            if (idx >= 0)
                list[idx] = nextTab;
            else
                list.push(nextTab);
            saveUserTabs(settings, list);
        };

        const dialog = new Adw.Dialog({
            title: isCreate ? 'Create Custom Tab' : `${state.name} Tab`,
            content_width: 500,
            content_height: 620,
        });
        const toolbarView = new Adw.ToolbarView();
        const headerBar = new Adw.HeaderBar();
        let createBtn = null;
        if (isCreate) {
            headerBar.show_end_title_buttons = false;
            const cancelBtn = new Gtk.Button({label: 'Cancel'});
            cancelBtn.connect('clicked', () => dialog.close());
            headerBar.pack_start(cancelBtn);

            createBtn = new Gtk.Button({label: 'Create', sensitive: false, css_classes: ['suggested-action']});
            createBtn.connect('clicked', () => {
                const name = state.name.trim();
                if (!name)
                    return;
                const list = loadUserTabs(settings);
                list.push({...cloneUserTab(state), name});
                saveUserTabs(settings, list);
                const order = getAllOrderedFilterIds(settings, list);
                if (!order.includes(state.id))
                    order.push(state.id);
                settings.set_strv('filter-tab-order', order);
                const enabled = settings.get_strv('enabled-filter-tabs') || [];
                if (!enabled.includes(state.id))
                    enabled.push(state.id);
                settings.set_strv('enabled-filter-tabs', enabled);
                dialog.close();
            });
            headerBar.pack_end(createBtn);
        }
        toolbarView.add_top_bar(headerBar);

        const page = new Adw.PreferencesPage();
        const localSlider = (group, opts) => {
            const row = this._makeSliderRow({
                ...opts,
                get: () => state[opts.prop],
                set: v => {
                    state[opts.prop] = v;
                    opts.afterChange?.(v);
                    persist();
                },
            });
            if (opts.visible !== undefined)
                row.visible = opts.visible;
            group.add(row);
            return row;
        };
        const localSegmented = (group, prop, title, subtitle, options, visible = true) => {
            const row = this._makeSegmentedRow({
                title,
                subtitle,
                options,
                get: () => state[prop],
                set: v => {
                    state[prop] = v;
                    syncVisibility();
                    persist();
                },
            });
            row.visible = visible;
            group.add(row);
            return row;
        };
        const localSwitch = (group, prop, title, visible = true, onToggle = null) => {
            const row = new Adw.SwitchRow({title, active: state[prop], visible});
            row.connect('notify::active', () => {
                state[prop] = row.active;
                onToggle?.(row.active);
                persist();
            });
            group.add(row);
            return row;
        };

        // --- General ---
        const generalGroup = new Adw.PreferencesGroup();
        page.add(generalGroup);

        const nameRow = new Adw.EntryRow({title: 'Tab Name', text: state.name});
        nameRow.connect('changed', () => {
            state.name = nameRow.get_text();
            if (createBtn)
                createBtn.sensitive = state.name.trim().length > 0;
            else
                dialog.title = `${state.name.trim() || 'Custom'} Tab`;
            persist();
        });
        generalGroup.add(nameRow);

        let sectionsGroup;
        let allAppsGroup;
        let appsGroup;
        let secSpacingRow;
        let rowsRow;
        let syncDedupUI = () => {};

        const useSectionsRow = localSwitch(generalGroup, 'useSections', 'Use Sections', true, () => syncVisibility());
        const scrollModeRow = localSegmented(generalGroup, 'scrollMode', 'Scroll Mode', '', [
            {value: 'vertical', label: 'Vertical'},
            {value: 'horizontal', label: 'Horizontal'},
        ], !state.useSections);
        const showHeadersRow = localSwitch(generalGroup, 'showHeaders', 'Section Titles', state.useSections);
        localSegmented(generalGroup, 'sortOrder', 'Sort Order', '', [
            {value: 'manual', label: 'Manual'},
            {value: 'az', label: 'A–Z'},
            {value: 'recent', label: 'Recent'},
            {value: 'frequent', label: 'Frequent'},
        ]);

        // --- Sections (drag to reorder, rows per quick section, deduplication) ---
        sectionsGroup = new Adw.PreferencesGroup({
            title: 'Sections',
            description: 'Drag to reorder',
            visible: state.useSections,
        });
        page.add(sectionsGroup);

        const secToggleProp = {apps: 'showAppsSection', pinned: 'showPinned', recent: 'showRecent', frequent: 'showFrequent', all: 'showAll'};
        const secRowsProp = {pinned: 'pinnedRows', recent: 'recentRows', frequent: 'frequentRows'};
        let sectionRowWidgets = [];
        const rebuildSections = () => {
            sectionRowWidgets.forEach(r => sectionsGroup.remove(r));
            sectionRowWidgets = [];
            for (const id of state.sectionOrder) {
                const label = USER_SECTION_LABELS[id] || id;
                const row = new Adw.ActionRow({title: label});
                row.add_prefix(new Gtk.Image({icon_name: 'list-drag-handle-symbolic', valign: Gtk.Align.CENTER, css_classes: ['dim-label']}));

                let spin = null;
                if (secRowsProp[id]) {
                    const rp = secRowsProp[id];
                    spin = new Gtk.SpinButton({
                        adjustment: new Gtk.Adjustment({lower: 1, upper: 4, step_increment: 1, value: state[rp]}),
                        numeric: true,
                        width_chars: 2,
                        valign: Gtk.Align.CENTER,
                        sensitive: state[secToggleProp[id]],
                        tooltip_text: 'Visible rows',
                    });
                    spin.connect('value-changed', () => {
                        state[rp] = spin.get_value_as_int();
                        persist();
                    });
                    row.add_suffix(new Gtk.Label({label: 'Rows', css_classes: ['caption', 'dim-label'], valign: Gtk.Align.CENTER}));
                    row.add_suffix(spin);
                }

                const sw = new Gtk.Switch({active: state[secToggleProp[id]], valign: Gtk.Align.CENTER, margin_start: 6});
                sw.connect('notify::active', () => {
                    state[secToggleProp[id]] = sw.active;
                    if (spin)
                        spin.sensitive = sw.active;
                    syncVisibility();
                    persist();
                });
                row.add_suffix(sw);

                this._attachDragReorder(row, id, label, () => [...state.sectionOrder], next => {
                    state.sectionOrder = next;
                    rebuildSections();
                    syncDedupUI();
                    persist();
                });
                sectionsGroup.add(row);
                sectionRowWidgets.push(row);
            }
        };
        rebuildSections();

        // --- Avoid Duplicate Apps ---
        const dedupGroup = new Adw.PreferencesGroup();
        page.add(dedupGroup);

        const dedupExpander = new Adw.ExpanderRow({
            title: 'Avoid Duplicate Apps',
            show_enable_switch: true,
            enable_expansion: state.deduplicate,
            expanded: state.deduplicate,
        });
        dedupExpander.connect('notify::enable-expansion', () => {
            state.deduplicate = dedupExpander.enable_expansion;
            dedupExpander.expanded = state.deduplicate;
            syncDedupUI();
            persist();
        });
        dedupGroup.add(dedupExpander);

        const applyToRow = new Adw.ActionRow({title: 'Apply To'});
        const applyToBox = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, valign: Gtk.Align.CENTER, css_classes: ['linked']});
        applyToRow.add_suffix(applyToBox);
        dedupExpander.add_row(applyToRow);

        const priorityRow = new Adw.ActionRow({title: 'Keep First In'});
        const priorityBox = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, valign: Gtk.Align.CENTER, css_classes: ['linked']});
        priorityRow.add_suffix(priorityBox);
        dedupExpander.add_row(priorityRow);

        const clearBox = b => {
            let c = b.get_first_child();
            while (c) {
                const n = c.get_next_sibling();
                b.remove(c);
                c = n;
            }
        };

        syncDedupUI = () => {
            const enabledQuick = state.sectionOrder.filter(id => DEDUP_SECTION_IDS.includes(id) && state[secToggleProp[id]]);
            dedupGroup.visible = state.useSections && enabledQuick.length >= 2;
            if (!dedupGroup.visible)
                return;

            const showApply = enabledQuick.length >= 3;
            applyToRow.visible = showApply;
            const savedSet = new Set(state.dedupSections);
            let participating = enabledQuick;

            if (showApply) {
                clearBox(applyToBox);
                const validSelected = enabledQuick.filter(id => savedSet.has(id));
                const activeSet = new Set(validSelected.length >= 2 ? validSelected : enabledQuick);
                participating = enabledQuick.filter(id => activeSet.has(id));

                for (const id of enabledQuick) {
                    const btn = new Gtk.ToggleButton({label: SHORT_SECTION_LABELS[id], active: activeSet.has(id)});
                    btn.connect('toggled', () => {
                        if (!btn.active && activeSet.size <= 2) {
                            btn.active = true;
                            return;
                        }
                        if (btn.active)
                            activeSet.add(id);
                        else
                            activeSet.delete(id);
                        state.dedupSections = [...activeSet];
                        if (state.dedupPriority !== 'order' && !activeSet.has(state.dedupPriority))
                            state.dedupPriority = 'order';
                        syncDedupUI();
                        persist();
                    });
                    applyToBox.append(btn);
                }
            }

            if (state.dedupPriority !== 'order' && !participating.includes(state.dedupPriority)) {
                state.dedupPriority = 'order';
                persist();
            }

            dedupExpander.subtitle = state.deduplicate
                ? (state.dedupPriority === 'order' ? 'Top section keeps app' : `${SHORT_SECTION_LABELS[state.dedupPriority]} keeps app`)
                : 'Off';

            clearBox(priorityBox);
            const choices = [
                {value: 'order', label: 'Top'},
                ...participating.map(id => ({value: id, label: SHORT_SECTION_LABELS[id]})),
            ];
            let firstBtn = null;
            for (const opt of choices) {
                const btn = new Gtk.ToggleButton({label: opt.label, active: opt.value === state.dedupPriority});
                if (firstBtn)
                    btn.set_group(firstBtn);
                else
                    firstBtn = btn;
                btn.connect('toggled', () => {
                    if (btn.active && state.dedupPriority !== opt.value) {
                        state.dedupPriority = opt.value;
                        dedupExpander.subtitle = opt.value === 'order'
                            ? 'Top section keeps app'
                            : `${SHORT_SECTION_LABELS[opt.value]} keeps app`;
                        persist();
                    }
                });
                priorityBox.append(btn);
            }
        };

        // --- All Apps Section Options ---
        allAppsGroup = new Adw.PreferencesGroup({title: 'All Apps', visible: state.useSections && state.showAll});
        page.add(allAppsGroup);
        localSegmented(allAppsGroup, 'allMode', 'Style', '', [
            {value: 'native', label: 'Native'},
            {value: 'az', label: 'A–Z'},
        ]);
        localSwitch(allAppsGroup, 'showModeSwitch', 'In-Menu Toggle');

        // --- Apps Picker (preserves manual order and folders created in overlay) ---
        const selectedSet = new Set();
        state.apps.filter(id => !id.startsWith('ufold-')).forEach(id => selectedSet.add(id));
        (state.folders || []).forEach(f => f.apps.forEach(id => selectedSet.add(id)));

        const clearAppsBtn = new Gtk.Button({
            label: 'Clear',
            valign: Gtk.Align.CENTER,
            visible: selectedSet.size > 0,
            css_classes: ['flat'],
        });
        appsGroup = new Adw.PreferencesGroup({
            title: 'Apps',
            description: `${selectedSet.size} selected`,
            header_suffix: clearAppsBtn,
            visible: !state.useSections || state.showAppsSection,
        });
        page.add(appsGroup);

        let allInstalled = null;
        const getInstalledApps = () => {
            if (!allInstalled) {
                allInstalled = Gio.AppInfo.get_all()
                    .filter(a => a && a.should_show() && a.get_id())
                    .map(a => ({
                        id: a.get_id(),
                        name: a.get_name() || a.get_id(),
                        nameLower: (a.get_name() || a.get_id()).toLowerCase(),
                        icon: a.get_icon(),
                    }))
                    .sort((a, b) => a.nameLower.localeCompare(b.nameLower));
            }
            return allInstalled;
        };

        const searchEntry = new Gtk.SearchEntry({placeholder_text: 'Filter apps…', hexpand: true, margin_bottom: 8});
        appsGroup.add(searchEntry);

        const listBox = new Gtk.ListBox({selection_mode: Gtk.SelectionMode.NONE, css_classes: ['boxed-list']});
        appsGroup.add(new Gtk.ScrolledWindow({
            hscrollbar_policy: Gtk.PolicyType.NEVER,
            vscrollbar_policy: Gtk.PolicyType.AUTOMATIC,
            min_content_height: 200,
            max_content_height: 230,
            child: listBox,
        }));

        const applyAppToggle = (appId, isSelected) => {
            if (isSelected) {
                selectedSet.add(appId);
                const inFolder = (state.folders || []).some(f => f.apps.includes(appId));
                if (!inFolder && !state.apps.includes(appId))
                    state.apps.push(appId);
            } else {
                selectedSet.delete(appId);
                state.apps = state.apps.filter(id => id !== appId);
                if (Array.isArray(state.pages))
                    state.pages = state.pages.map(pg => pg.filter(id => id !== appId)).filter(pg => pg.length > 0);
                const nextFolders = [];
                for (const f of (state.folders || [])) {
                    const rem = f.apps.filter(id => id !== appId);
                    if (rem.length >= 2) {
                        nextFolders.push({...f, apps: rem});
                    } else if (rem.length === 1) {
                        const pos = state.apps.indexOf(f.id);
                        if (pos !== -1)
                            state.apps.splice(pos, 1, rem[0]);
                        else
                            state.apps.push(rem[0]);
                    } else {
                        state.apps = state.apps.filter(id => id !== f.id);
                    }
                }
                state.folders = nextFolders;
            }
            appsGroup.description = `${selectedSet.size} selected`;
            clearAppsBtn.visible = selectedSet.size > 0;
            persist();
        };

        const renderAppList = () => {
            if (!appsGroup.visible)
                return;
            clearBox(listBox);
            const installed = getInstalledApps();
            const q = (searchEntry.get_text() || '').trim().toLowerCase();
            const filtered = q
                ? installed.filter(a => a.nameLower.includes(q) || a.id.toLowerCase().includes(q))
                : [...installed].sort((a, b) => {
                    const sa = selectedSet.has(a.id) ? 0 : 1;
                    const sb = selectedSet.has(b.id) ? 0 : 1;
                    return sa !== sb ? sa - sb : a.nameLower.localeCompare(b.nameLower);
                });

            for (const app of filtered) {
                const row = new Gtk.ListBoxRow();
                const box = new Gtk.Box({
                    orientation: Gtk.Orientation.HORIZONTAL,
                    spacing: 10,
                    margin_top: 6,
                    margin_bottom: 6,
                    margin_start: 10,
                    margin_end: 10,
                });
                const check = new Gtk.CheckButton({active: selectedSet.has(app.id), valign: Gtk.Align.CENTER});
                const img = app.icon ? Gtk.Image.new_from_gicon(app.icon) : new Gtk.Image({icon_name: 'application-x-executable-symbolic'});
                img.pixel_size = 24;
                box.append(check);
                box.append(img);
                box.append(new Gtk.Label({label: app.name, xalign: 0, hexpand: true, ellipsize: Pango.EllipsizeMode.END}));
                row.set_child(box);

                let toggling = false;
                check.connect('toggled', () => { if (!toggling) applyAppToggle(app.id, check.active); });
                const click = new Gtk.GestureClick();
                click.connect('released', () => {
                    toggling = true;
                    check.active = !check.active;
                    toggling = false;
                    applyAppToggle(app.id, check.active);
                });
                row.add_controller(click);
                listBox.append(row);
            }
        };
        clearAppsBtn.connect('clicked', () => {
            selectedSet.clear();
            state.apps = [];
            state.folders = [];
            delete state.pages;
            appsGroup.description = '0 selected';
            clearAppsBtn.visible = false;
            persist();
            renderAppList();
        });
        searchEntry.connect('search-changed', renderAppList);
        renderAppList();

        // --- Appearance ---
        const styleGroup = new Adw.PreferencesGroup({title: 'Appearance'});
        page.add(styleGroup);

        secSpacingRow = localSlider(styleGroup, {
            prop: 'sectionSpacing', title: 'Section Spacing', lower: 8, upper: 48, step: 2, unit: 'px',
            marks: [{value: 8, label: '8'}, {value: 28, label: '28'}, {value: 48, label: '48'}],
            visible: state.useSections,
        });
        localSwitch(styleGroup, 'overrideStyle', 'Custom Style', true, () => syncVisibility());

        let colsRow = null;
        const updateLocalMaxCols = () => {
            if (!colsRow)
                return;
            const maxSafe = computeMaxSafeCols(
                settings.get_int('box-width-percent'),
                settings.get_int('box-padding'),
                state.iconSize,
                state.tileSpacing
            );
            colsRow._setDynamicMax(maxSafe, `Max ${maxSafe} fit at current width`);
        };
        const iconSizeRow = localSlider(styleGroup, {
            prop: 'iconSize', title: 'Icon Size', lower: 32, upper: 96, step: 4, unit: 'px',
            marks: [{value: 32, label: '32'}, {value: 64, label: '64'}, {value: 96, label: '96'}],
            visible: state.overrideStyle, afterChange: updateLocalMaxCols,
        });
        const tileSpacingRow = localSlider(styleGroup, {
            prop: 'tileSpacing', title: 'Tile Spacing', lower: 4, upper: 72, step: 2, unit: 'px',
            marks: [{value: 4, label: '4'}, {value: 36, label: '36'}, {value: 72, label: '72'}],
            visible: state.overrideStyle, afterChange: updateLocalMaxCols,
        });
        colsRow = localSlider(styleGroup, {
            prop: 'columns', title: 'Columns', lower: 2, upper: 10, step: 1,
            marks: [{value: 2, label: '2'}, {value: 6, label: '6'}, {value: 10, label: '10'}],
            visible: state.overrideStyle,
        });
        updateLocalMaxCols();

        rowsRow = localSlider(styleGroup, {
            prop: 'rows', title: 'Rows per Page', lower: 1, upper: 6, step: 1,
            marks: [{value: 1, label: '1'}, {value: 4, label: '4'}, {value: 6, label: '6'}],
            visible: !state.useSections && state.overrideStyle && state.scrollMode === 'horizontal',
        });
        const showLabelsRow = localSwitch(styleGroup, 'showLabels', 'App Names', state.overrideStyle);
        const showDotRow = localSwitch(styleGroup, 'showRunningDot', 'Running Dot', state.overrideStyle);

        function syncVisibility() {
            scrollModeRow.visible = !state.useSections;
            showHeadersRow.visible = state.useSections;
            sectionsGroup.visible = state.useSections;
            allAppsGroup.visible = state.useSections && state.showAll;
            appsGroup.visible = !state.useSections || state.showAppsSection;
            if (appsGroup.visible && !allInstalled)
                renderAppList();
            secSpacingRow.visible = state.useSections;
            for (const r of [iconSizeRow, tileSpacingRow, colsRow, showLabelsRow, showDotRow])
                r.visible = state.overrideStyle;
            rowsRow.visible = !state.useSections && state.overrideStyle && state.scrollMode === 'horizontal';
            syncDedupUI();
        }
        syncVisibility();

        toolbarView.set_content(page);
        dialog.set_child(toolbarView);
        dialog.present(parentWindow);
    }

    // =========================================================================
    // Shared Reusable Widgets (Preset Card, Drag-Reorder, Unified Slider & Segmented)
    // =========================================================================

    _makeResetBtn(onClick) {
        const btn = new Gtk.Button({
            icon_name: 'edit-undo-symbolic',
            tooltip_text: 'Reset section',
            valign: Gtk.Align.CENTER,
            css_classes: ['flat'],
        });
        btn.connect('clicked', onClick);
        return btn;
    }

    _makePresetPreviewCard(preset, onSelect) {
        const outer = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 6, hexpand: true});
        let isSelected = false;
        const drawing = new Gtk.DrawingArea({hexpand: true, height_request: 60});

        drawing.set_draw_func((_a, cr, w, h) => {
            const accent = getAccentRGBA();
            const isDark = Adw.StyleManager.get_default().dark;
            const fg = isDark ? 1 : 0;

            roundedRect(cr, 1.5, 1.5, w - 3, h - 3, 10);
            cr.setSourceRGBA(fg, fg, fg, isSelected ? 0.09 : 0.04);
            cr.fillPreserve();
            cr.setLineWidth(isSelected ? 2 : 1);
            if (isSelected)
                cr.setSourceRGBA(accent.red, accent.green, accent.blue, 0.95);
            else
                cr.setSourceRGBA(fg, fg, fg, 0.14);
            cr.stroke();

            const bw = Math.max(24, (w - 16) * (preset.w / 100));
            const bh = Math.max(18, (h - 14) * (preset.h / 100));
            const bx = (w - bw) / 2;
            const by = preset.vAlign === 'bottom' ? h - bh - 7 : (h - bh) / 2;

            roundedRect(cr, bx, by, bw, bh, 5);
            if (isSelected)
                cr.setSourceRGBA(accent.red, accent.green, accent.blue, 0.25);
            else
                cr.setSourceRGBA(fg, fg, fg, 0.10);
            cr.fillPreserve();
            cr.setLineWidth(1);
            if (isSelected)
                cr.setSourceRGBA(accent.red, accent.green, accent.blue, 0.95);
            else
                cr.setSourceRGBA(fg, fg, fg, 0.26);
            cr.stroke();

            const cols = Math.min(4, Math.max(3, Math.round(preset.cols / 2)));
            const gapX = (bw - 10) / cols;
            const gapY = (bh - 10) / 2;
            for (let r = 0; r < 2; r++) {
                for (let c = 0; c < cols; c++) {
                    cr.arc(bx + 5 + gapX * (c + 0.5), by + 5 + gapY * (r + 0.5), 1.8, 0, Math.PI * 2);
                    if (isSelected)
                        cr.setSourceRGBA(accent.red, accent.green, accent.blue, 0.9);
                    else
                        cr.setSourceRGBA(fg, fg, fg, 0.35);
                    cr.fill();
                }
            }
        });

        const label = new Gtk.Label({label: preset.label, css_classes: ['caption'], halign: Gtk.Align.CENTER});
        const click = new Gtk.GestureClick();
        click.connect('released', onSelect);
        outer.add_controller(click);
        outer.append(drawing);
        outer.append(label);

        return {
            widget: outer,
            setSelected: sel => {
                isSelected = sel;
                if (sel)
                    label.add_css_class('accent');
                else
                    label.remove_css_class('accent');
                drawing.queue_draw();
            },
        };
    }

    _attachDragReorder(row, id, label, getOrder, setOrder) {
        const dragSource = new Gtk.DragSource({actions: Gdk.DragAction.MOVE});
        dragSource.connect('prepare', () => Gdk.ContentProvider.new_for_value(id));
        dragSource.connect('drag-begin', (_src, drag) => {
            row.opacity = 0.45;
            Gtk.DragIcon.get_for_drag(drag).set_child(new Gtk.Label({
                label, css_classes: ['card'], margin_top: 4, margin_bottom: 4, margin_start: 10, margin_end: 10,
            }));
        });
        dragSource.connect('drag-end', () => { row.opacity = 1.0; });
        row.add_controller(dragSource);

        const dropTarget = Gtk.DropTarget.new(GObject.TYPE_STRING, Gdk.DragAction.MOVE);
        dropTarget.connect('drop', (_t, draggedId) => {
            if (typeof draggedId !== 'string' || draggedId === id)
                return false;
            const next = getOrder();
            const from = next.indexOf(draggedId);
            const to = next.indexOf(id);
            if (from === -1 || to === -1 || from === to)
                return false;
            next.splice(from, 1);
            next.splice(to, 0, draggedId);
            setOrder(next);
            return true;
        });
        row.add_controller(dropTarget);
    }

    _makeSliderRow({title, lower, upper, step, unit = '', marks = [], get, set, connectExternal = null}) {
        const row = new Adw.PreferencesRow({activatable: false});
        const box = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 4,
            margin_top: 10,
            margin_bottom: 10,
            margin_start: 14,
            margin_end: 14,
        });

        const initVal = get();
        const header = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, spacing: 6, valign: Gtk.Align.CENTER});
        const titleBox = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 1, hexpand: true});
        titleBox.append(new Gtk.Label({label: title, xalign: 0}));
        const subLabel = new Gtk.Label({label: '', xalign: 0, visible: false, css_classes: ['caption', 'dim-label']});
        titleBox.append(subLabel);
        header.append(titleBox);

        const spinAdj = new Gtk.Adjustment({lower, upper, step_increment: step, page_increment: step * 5, value: initVal});
        const spin = new Gtk.SpinButton({
            adjustment: spinAdj,
            numeric: true,
            width_chars: upper >= 100 || lower < 0 ? 4 : 3,
            valign: Gtk.Align.CENTER,
        });
        header.append(spin);
        if (unit)
            header.append(new Gtk.Label({label: unit, css_classes: ['dim-label'], valign: Gtk.Align.CENTER}));
        box.append(header);

        const scaleAdj = new Gtk.Adjustment({lower, upper, step_increment: step, page_increment: step * 5, value: initVal});
        const scale = new Gtk.Scale({orientation: Gtk.Orientation.HORIZONTAL, adjustment: scaleAdj, draw_value: false, hexpand: true});
        marks.forEach(m => scale.add_mark(m.value, Gtk.PositionType.BOTTOM, m.label));

        let currentMax = upper;
        let updating = false;
        const commit = val => {
            if (updating)
                return;
            updating = true;
            const clamped = Math.max(lower, Math.min(currentMax, Math.round(val / step) * step));
            scale.set_value(clamped);
            spin.set_value(clamped);
            if (get() !== clamped)
                set(clamped);
            updating = false;
        };
        scale.connect('value-changed', () => commit(scale.get_value()));
        spin.connect('value-changed', () => commit(spin.get_value()));

        connectExternal?.(() => {
            if (updating)
                return;
            updating = true;
            const v = Math.min(get(), currentMax);
            scale.set_value(v);
            spin.set_value(v);
            updating = false;
        });

        row._setDynamicMax = (newMax, subtitle) => {
            currentMax = Math.max(lower, newMax);
            updating = true;
            spinAdj.set_upper(currentMax);
            scaleAdj.set_upper(currentMax);
            scale.clear_marks();
            scale.add_mark(lower, Gtk.PositionType.BOTTOM, `${lower}`);
            const mid = Math.round((lower + currentMax) / 2);
            if (mid > lower && mid < currentMax)
                scale.add_mark(mid, Gtk.PositionType.BOTTOM, `${mid}`);
            if (currentMax > lower)
                scale.add_mark(currentMax, Gtk.PositionType.BOTTOM, `${currentMax}`);
            if (subtitle) {
                subLabel.label = subtitle;
                subLabel.visible = true;
            }
            const cur = get();
            if (cur > currentMax) {
                set(currentMax);
                scale.set_value(currentMax);
                spin.set_value(currentMax);
            } else {
                scale.set_value(cur);
                spin.set_value(cur);
            }
            updating = false;
        };

        box.append(scale);
        row.set_child(box);
        return row;
    }

    _makeSegmentedRow({title, subtitle = '', options, get, set, connectExternal = null}) {
        const row = new Adw.ActionRow({title, ...(subtitle ? {subtitle} : {})});
        const box = new Gtk.Box({orientation: Gtk.Orientation.HORIZONTAL, valign: Gtk.Align.CENTER, css_classes: ['linked']});

        let firstBtn = null;
        const buttons = new Map();
        const cur = get();
        for (const opt of options) {
            const btn = new Gtk.ToggleButton({label: opt.label, active: opt.value === cur});
            if (firstBtn)
                btn.set_group(firstBtn);
            else
                firstBtn = btn;
            btn.connect('toggled', () => {
                if (btn.active && get() !== opt.value)
                    set(opt.value);
            });
            buttons.set(opt.value, btn);
            box.append(btn);
        }

        connectExternal?.(() => {
            const btn = buttons.get(get());
            if (btn && !btn.active)
                btn.active = true;
        });

        row.add_suffix(box);
        return row;
    }
}
