import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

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
    'enabled-filter-tabs',
    'default-filter-tab',
    'show-app-labels',
    'show-running-indicator',
];

const DEFAULT_FILTER_ORDER = ['all', 'az', 'custom', 'recent', 'frequent', 'pinned'];
const FILTER_LABELS = {
    all: 'All Apps',
    az: 'A–Z',
    custom: 'Home',
    recent: 'Most Recent',
    frequent: 'Frequent',
    pinned: 'Pinned',
};

const DEFAULT_CUSTOM_SECTION_ORDER = ['pinned', 'recent', 'frequent', 'all'];
const CUSTOM_SECTION_LABELS = {
    pinned: 'Pinned',
    recent: 'Most Recent',
    frequent: 'Frequent',
    all: 'All Apps',
};

const CUSTOM_TAB_SECTION_KEYS = [
    'custom-tab-name',
    'custom-tab-section-order',
    'custom-tab-show-pinned',
    'custom-tab-show-recent',
    'custom-tab-show-frequent',
    'custom-tab-show-all',
    'custom-tab-pinned-rows',
    'custom-tab-recent-rows',
    'custom-tab-frequent-rows',
    'custom-tab-show-headers',
    'custom-tab-deduplicate',
    'custom-tab-dedup-sections',
    'custom-tab-dedup-priority',
    'custom-tab-all-mode',
    'custom-tab-show-mode-switch',
];

const CUSTOM_TAB_STYLE_KEYS = [
    'custom-tab-override-style',
    'custom-tab-columns',
    'custom-tab-icon-size',
    'custom-tab-tile-spacing',
    'custom-tab-section-spacing',
    'custom-tab-show-labels',
    'custom-tab-show-running-dot',
];

const CUSTOM_TAB_KEYS = [
    ...CUSTOM_TAB_SECTION_KEYS,
    ...CUSTOM_TAB_STYLE_KEYS,
];

const SEARCH_KEYS = [
    'show-search-bar',
    'search-mode',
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

const SUPER_LONG_PRESS_KEYS = [
    'super-long-press-enabled',
    'super-long-press-action',
    'super-long-press-trigger',
    'super-long-press-duration',
];

const BEHAVIOR_KEYS = [
    ...TRIGGER_KEYS,
    ...SUPER_KEY_KEYS,
    ...SUPER_LONG_PRESS_KEYS,
    'close-on-click-outside',
    'close-on-launch',
    'animation-style',
    'animation-duration',
];

const ALL_KEYS = [
    ...LAYOUT_KEYS,
    ...GRID_KEYS,
    ...CUSTOM_TAB_KEYS,
    ...SEARCH_KEYS,
    ...BEHAVIOR_KEYS,
];

const PRESETS = [
    {id: 'compact', label: 'Compact', w: 46, h: 58, cols: 5, icon: 48, vAlign: 'center', hAlign: 'center'},
    {id: 'balanced', label: 'Balanced', w: 54, h: 68, cols: 6, icon: 64, vAlign: 'center', hAlign: 'center'},
    {id: 'spacious', label: 'Spacious', w: 74, h: 78, cols: 8, icon: 60, vAlign: 'center', hAlign: 'center'},
    {id: 'dock', label: 'Dock', w: 52, h: 62, cols: 6, icon: 52, vAlign: 'bottom', hAlign: 'center'},
];

function getAccentRGBA() {
    try {
        const sm = Adw.StyleManager.get_default();
        if (typeof sm.get_accent_color_rgba === 'function')
            return sm.get_accent_color_rgba();
    } catch {
        // Fallback below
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

export default class FloatingAppGridPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window.set_default_size(540, 620);
        window.set_search_enabled(true);

        const trackedSignals = [];
        this._connectSetting = (signal, cb) => {
            const id = settings.connect(signal, cb);
            trackedSignals.push(id);
            return id;
        };

        window.connect('close-request', () => {
            for (const id of trackedSignals)
                settings.disconnect(id);
            trackedSignals.length = 0;
            return false;
        });

        const toast = title => window.add_toast(new Adw.Toast({title, timeout: 2}));
        const resetKeys = (keys, label) => {
            for (const key of keys)
                settings.reset(key);
            toast(`${label} reset`);
        };

        // =====================================================================
        // PAGE 1: LAYOUT
        // =====================================================================
        const layoutPage = new Adw.PreferencesPage({
            title: 'Layout',
            icon_name: 'view-grid-symbolic',
        });
        window.add(layoutPage);

        // --- Visual Preset Cards (matching auto-brightness-sync card style) ---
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
            for (const item of presetCards) {
                const p = item.p;
                item.setSelected(
                    w === p.w && h === p.h && c === p.cols && i === p.icon &&
                    va === p.vAlign && ha === p.hAlign && ox === 0 && oy === 0
                );
            }
        };
        syncPresets();
        for (const key of ['box-width-percent', 'box-height-percent', 'grid-columns', 'icon-size', 'vertical-alignment', 'horizontal-alignment', 'offset-x', 'offset-y'])
            this._connectSetting(`changed::${key}`, syncPresets);

        presetRow.set_child(presetGrid);
        presetGroup.add(presetRow);

        // --- Box Geometry & Position ---
        const boxGroup = new Adw.PreferencesGroup({
            title: 'Box',
            header_suffix: this._makeSectionResetButton(() => resetKeys(LAYOUT_KEYS, 'Box')),
        });
        layoutPage.add(boxGroup);

        boxGroup.add(this._makeEditableSliderRow({
            settings,
            key: 'box-width-percent',
            title: 'Width',
            lower: 30,
            upper: 95,
            step: 1,
            unit: '%',
            marks: [{value: 30, label: '30%'}, {value: 60, label: '60%'}, {value: 95, label: '95%'}],
        }));
        boxGroup.add(this._makeEditableSliderRow({
            settings,
            key: 'box-height-percent',
            title: 'Height',
            lower: 35,
            upper: 95,
            step: 1,
            unit: '%',
            marks: [{value: 35, label: '35%'}, {value: 65, label: '65%'}, {value: 95, label: '95%'}],
        }));
        boxGroup.add(this._makeEditableSliderRow({
            settings,
            key: 'box-padding',
            title: 'Padding',
            lower: 8,
            upper: 48,
            step: 2,
            unit: 'px',
            marks: [{value: 8, label: '8'}, {value: 28, label: '28'}, {value: 48, label: '48'}],
        }));
        boxGroup.add(this._makeEditableSliderRow({
            settings,
            key: 'corner-radius',
            title: 'Corner Radius',
            lower: 0,
            upper: 48,
            step: 2,
            unit: 'px',
            marks: [{value: 0, label: '0'}, {value: 24, label: '24'}, {value: 48, label: '48'}],
        }));
        boxGroup.add(this._makeSegmentedRow(settings, 'horizontal-alignment', 'Horizontal', '', [
            {value: 'left', label: 'Left'},
            {value: 'center', label: 'Center'},
            {value: 'right', label: 'Right'},
        ]));
        boxGroup.add(this._makeSegmentedRow(settings, 'vertical-alignment', 'Vertical', '', [
            {value: 'top', label: 'Top'},
            {value: 'center', label: 'Center'},
            {value: 'bottom', label: 'Bottom'},
        ]));
        boxGroup.add(this._makeEditableSliderRow({
            settings,
            key: 'offset-x',
            title: 'Offset X',
            lower: -400,
            upper: 400,
            step: 10,
            unit: 'px',
            marks: [{value: -400, label: '-400'}, {value: 0, label: '0'}, {value: 400, label: '+400'}],
        }));
        boxGroup.add(this._makeEditableSliderRow({
            settings,
            key: 'offset-y',
            title: 'Offset Y',
            lower: -400,
            upper: 400,
            step: 10,
            unit: 'px',
            marks: [{value: -400, label: '-400'}, {value: 0, label: '0'}, {value: 400, label: '+400'}],
        }));

        // --- App Grid & Tabs ---
        const gridGroup = new Adw.PreferencesGroup({
            title: 'Grid and Tabs',
            header_suffix: this._makeSectionResetButton(() => resetKeys(GRID_KEYS, 'Grid')),
        });
        layoutPage.add(gridGroup);

        gridGroup.add(this._makeEditableSliderRow({
            settings,
            key: 'icon-size',
            title: 'Icon Size',
            lower: 32,
            upper: 96,
            step: 4,
            unit: 'px',
            marks: [{value: 32, label: '32'}, {value: 64, label: '64'}, {value: 96, label: '96'}],
        }));
        gridGroup.add(this._makeEditableSliderRow({
            settings,
            key: 'tile-spacing',
            title: 'Tile Spacing',
            lower: 4,
            upper: 72,
            step: 2,
            unit: 'px',
            marks: [{value: 4, label: '4'}, {value: 36, label: '36'}, {value: 72, label: '72'}],
        }));

        const colsRow = this._makeEditableSliderRow({
            settings,
            key: 'grid-columns',
            title: 'Columns',
            lower: 2,
            upper: 10,
            step: 1,
            marks: [{value: 2, label: '2'}, {value: 6, label: '6'}, {value: 10, label: '10'}],
        });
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

            colsRow._setDynamicMax(maxSafeCols, `Max ${maxSafeCols} fit at current width`);
        };
        this._connectSetting('changed::box-width-percent', updateMaxCols);
        this._connectSetting('changed::box-padding', updateMaxCols);
        this._connectSetting('changed::icon-size', updateMaxCols);
        this._connectSetting('changed::tile-spacing', updateMaxCols);
        updateMaxCols();

        const pinnedRow = new Adw.SwitchRow({
            title: 'Pinned Folder',
            subtitle: 'Virtual folder for dock apps',
        });
        settings.bind('group-pinned-in-folder', pinnedRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        gridGroup.add(pinnedRow);

        const showFilterRow = new Adw.ActionRow({title: 'Filter Bar'});
        const filterConfigBtn = new Gtk.Button({
            icon_name: 'emblem-system-symbolic',
            valign: Gtk.Align.CENTER,
            tooltip_text: 'Configure tabs',
            css_classes: ['flat'],
        });
        filterConfigBtn.connect('clicked', () => this._openFilterTabsDialog(window, settings));

        const showFilterSwitch = new Gtk.Switch({valign: Gtk.Align.CENTER});
        settings.bind('show-filter-pills', showFilterSwitch, 'active', Gio.SettingsBindFlags.DEFAULT);
        showFilterRow.add_suffix(filterConfigBtn);
        showFilterRow.add_suffix(showFilterSwitch);
        showFilterRow.activatable_widget = showFilterSwitch;
        gridGroup.add(showFilterRow);

        const rememberFilterRow = new Adw.SwitchRow({title: 'Remember Last Tab'});
        settings.bind('remember-last-filter', rememberFilterRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        const rememberFilterReveal = this._makeAnimatedRow(
            rememberFilterRow,
            settings.get_boolean('show-filter-pills')
        );
        gridGroup.add(rememberFilterReveal.row);

        const syncFilterState = () => {
            const on = settings.get_boolean('show-filter-pills');
            rememberFilterReveal.setVisible(on);
            filterConfigBtn.sensitive = on;
        };
        syncFilterState();
        this._connectSetting('changed::show-filter-pills', syncFilterState);

        const labelsRow = new Adw.SwitchRow({title: 'App Names'});
        settings.bind('show-app-labels', labelsRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        gridGroup.add(labelsRow);

        const dotRow = new Adw.SwitchRow({title: 'Running Dot'});
        settings.bind('show-running-indicator', dotRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        gridGroup.add(dotRow);

        // =====================================================================
        // PAGE 2: SEARCH
        // =====================================================================
        const searchPage = new Adw.PreferencesPage({
            title: 'Search',
            icon_name: 'system-search-symbolic',
        });
        window.add(searchPage);

        const searchGroup = new Adw.PreferencesGroup({
            title: 'Search Bar',
            header_suffix: this._makeSectionResetButton(() => resetKeys(SEARCH_KEYS, 'Search')),
        });
        searchPage.add(searchGroup);

        const showSearchRow = new Adw.SwitchRow({title: 'Show Search Bar'});
        settings.bind('show-search-bar', showSearchRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        searchGroup.add(showSearchRow);

        const searchModeRow = this._makeSegmentedRow(
            settings,
            'search-mode',
            'Search Mode',
            'Apps Only or all GNOME providers',
            [
                {value: 'apps', label: 'Apps Only'},
                {value: 'gnome', label: 'GNOME Search'},
            ]
        );
        const searchPosRow = this._makeSegmentedRow(settings, 'search-bar-position', 'Position', '', [
            {value: 'top', label: 'Top'},
            {value: 'bottom', label: 'Bottom'},
        ]);
        const autoFocusRow = new Adw.SwitchRow({title: 'Auto-Focus on Open'});
        settings.bind('auto-focus-search', autoFocusRow, 'active', Gio.SettingsBindFlags.DEFAULT);

        const searchDescRow = new Adw.SwitchRow({
            title: 'Match Descriptions',
            subtitle: 'Include comments and keywords',
        });
        settings.bind('search-descriptions', searchDescRow, 'active', Gio.SettingsBindFlags.DEFAULT);

        const enterLaunchRow = new Adw.SwitchRow({title: 'Enter Launches Selected'});
        settings.bind('launch-first-on-enter', enterLaunchRow, 'active', Gio.SettingsBindFlags.DEFAULT);

        const placeholderRow = new Adw.EntryRow({
            title: 'Placeholder',
            text: settings.get_string('search-placeholder'),
        });
        placeholderRow.connect('changed', () => {
            settings.set_string('search-placeholder', placeholderRow.get_text());
        });
        this._connectSetting('changed::search-placeholder', () => {
            const val = settings.get_string('search-placeholder');
            if (placeholderRow.get_text() !== val)
                placeholderRow.set_text(val);
        });

        const initSearchOn = settings.get_boolean('show-search-bar');
        const initAppsMode = settings.get_string('search-mode') !== 'gnome';
        const searchModeReveal = this._makeAnimatedRow(searchModeRow, initSearchOn);
        const searchPosReveal = this._makeAnimatedRow(searchPosRow, initSearchOn);
        const autoFocusReveal = this._makeAnimatedRow(autoFocusRow, initSearchOn);
        const searchDescReveal = this._makeAnimatedRow(searchDescRow, initSearchOn && initAppsMode);
        const enterLaunchReveal = this._makeAnimatedRow(enterLaunchRow, initSearchOn);
        const placeholderReveal = this._makeAnimatedRow(placeholderRow, initSearchOn);

        searchGroup.add(searchModeReveal.row);
        searchGroup.add(searchPosReveal.row);
        searchGroup.add(autoFocusReveal.row);
        searchGroup.add(searchDescReveal.row);
        searchGroup.add(enterLaunchReveal.row);
        searchGroup.add(placeholderReveal.row);

        const syncSearchRows = () => {
            const on = settings.get_boolean('show-search-bar');
            const appsMode = settings.get_string('search-mode') !== 'gnome';
            searchModeReveal.setVisible(on);
            searchPosReveal.setVisible(on);
            autoFocusReveal.setVisible(on);
            searchDescReveal.setVisible(on && appsMode);
            enterLaunchReveal.setVisible(on);
            placeholderReveal.setVisible(on);
        };
        this._connectSetting('changed::show-search-bar', syncSearchRows);
        this._connectSetting('changed::search-mode', syncSearchRows);

        // =====================================================================
        // PAGE 3: BEHAVIOR
        // =====================================================================
        const behaviorPage = new Adw.PreferencesPage({
            title: 'Behavior',
            icon_name: 'preferences-system-symbolic',
        });
        window.add(behaviorPage);

        // --- Triggers ---
        const triggerGroup = new Adw.PreferencesGroup({
            title: 'Triggers',
            header_suffix: this._makeSectionResetButton(() => resetKeys(TRIGGER_KEYS, 'Triggers')),
        });
        behaviorPage.add(triggerGroup);

        const dockBtnRow = new Adw.SwitchRow({title: 'Dock “Show Apps”'});
        settings.bind('intercept-show-apps', dockBtnRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        triggerGroup.add(dockBtnRow);

        const shortcutRow = new Adw.SwitchRow({
            title: 'System Shortcut',
            subtitle: 'Follows GNOME Show All Apps',
        });
        settings.bind('intercept-system-shortcut', shortcutRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        triggerGroup.add(shortcutRow);

        const swipeRow = new Adw.SwitchRow({
            title: 'Overview Swipe',
            subtitle: 'Three-finger swipe up',
        });
        settings.bind('intercept-overview-swipe', swipeRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        triggerGroup.add(swipeRow);

        const superTriggerRow = new Adw.SwitchRow({title: 'Super Key'});
        settings.bind('intercept-super-shortcuts', superTriggerRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        triggerGroup.add(superTriggerRow);

        // --- Super Key ---
        const superGroup = new Adw.PreferencesGroup({
            title: 'Super Key',
            header_suffix: this._makeSectionResetButton(() => resetKeys(SUPER_KEY_KEYS, 'Super key')),
        });
        behaviorPage.add(superGroup);

        const superModeRow = this._makeSegmentedRow(
            settings,
            'super-key-mode',
            'Mode',
            'Regular: Overview first · Reverse: Menu first',
            [
                {value: 'regular', label: 'Regular'},
                {value: 'reverse', label: 'Reverse'},
            ]
        );
        const superWhenOpenRow = this._makeSegmentedRow(settings, 'super-when-open', 'When Open', '', [
            {value: 'nothing', label: 'Nothing'},
            {value: 'close-only', label: 'Close'},
            {value: 'open-overview', label: 'Overview'},
        ]);
        superGroup.add(superModeRow);
        superGroup.add(superWhenOpenRow);

        const syncSuperGroup = () => {
            const on = settings.get_boolean('intercept-super-shortcuts');
            superGroup.visible = on;
        };
        syncSuperGroup();
        this._connectSetting('changed::intercept-super-shortcuts', syncSuperGroup);

        // --- Long-Press Super ---
        const longPressGroup = new Adw.PreferencesGroup({
            title: 'Long-Press Super',
            header_suffix: this._makeSectionResetButton(() => resetKeys(SUPER_LONG_PRESS_KEYS, 'Long-press Super')),
        });
        behaviorPage.add(longPressGroup);

        const lpEnableRow = new Adw.SwitchRow({title: 'Enable Long-Press'});
        settings.bind('super-long-press-enabled', lpEnableRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        longPressGroup.add(lpEnableRow);

        const lpActionRow = this._makeSegmentedRow(settings, 'super-long-press-action', 'Action', '', [
            {value: 'floating-grid', label: 'Floating'},
            {value: 'native-grid', label: 'Native'},
            {value: 'overview', label: 'Overview'},
        ]);
        const lpTriggerRow = this._makeSegmentedRow(settings, 'super-long-press-trigger', 'Trigger', '', [
            {value: 'hold', label: 'While Holding'},
            {value: 'release', label: 'On Release'},
        ]);
        const lpDurationRow = this._makeEditableSliderRow({
            settings,
            key: 'super-long-press-duration',
            title: 'Hold Duration',
            lower: 250,
            upper: 1000,
            step: 25,
            unit: 'ms',
            marks: [{value: 250, label: '250'}, {value: 600, label: '600'}, {value: 1000, label: '1000'}],
        });

        const initLp = settings.get_boolean('super-long-press-enabled');
        const lpActionReveal = this._makeAnimatedRow(lpActionRow, initLp);
        const lpTriggerReveal = this._makeAnimatedRow(lpTriggerRow, initLp);
        const lpDurationReveal = this._makeAnimatedRow(lpDurationRow, initLp);
        longPressGroup.add(lpActionReveal.row);
        longPressGroup.add(lpTriggerReveal.row);
        longPressGroup.add(lpDurationReveal.row);

        this._connectSetting('changed::super-long-press-enabled', () => {
            const on = settings.get_boolean('super-long-press-enabled');
            lpActionReveal.setVisible(on);
            lpTriggerReveal.setVisible(on);
            lpDurationReveal.setVisible(on);
        });

        // --- Window & Motion ---
        const windowGroup = new Adw.PreferencesGroup({title: 'Window'});
        behaviorPage.add(windowGroup);

        const closeOutRow = new Adw.SwitchRow({title: 'Close on Click Outside'});
        settings.bind('close-on-click-outside', closeOutRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        windowGroup.add(closeOutRow);

        const closeLaunchRow = new Adw.SwitchRow({title: 'Close After Launch'});
        settings.bind('close-on-launch', closeLaunchRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        windowGroup.add(closeLaunchRow);

        const motionGroup = new Adw.PreferencesGroup({title: 'Animation'});
        behaviorPage.add(motionGroup);

        motionGroup.add(this._makeSegmentedRow(settings, 'animation-style', 'Style', '', [
            {value: 'scale-fade', label: 'Scale'},
            {value: 'fade', label: 'Fade'},
            {value: 'slide-up', label: 'Slide'},
            {value: 'none', label: 'None'},
        ]));

        const animDurRow = this._makeEditableSliderRow({
            settings,
            key: 'animation-duration',
            title: 'Duration',
            lower: 0,
            upper: 350,
            step: 10,
            unit: 'ms',
            marks: [{value: 0, label: '0'}, {value: 150, label: '150'}, {value: 350, label: '350'}],
        });
        const animDurReveal = this._makeAnimatedRow(
            animDurRow,
            settings.get_string('animation-style') !== 'none'
        );
        motionGroup.add(animDurReveal.row);
        this._connectSetting('changed::animation-style', () => {
            animDurReveal.setVisible(settings.get_string('animation-style') !== 'none');
        });

        // --- Danger Zone ---
        const footerGroup = new Adw.PreferencesGroup({title: 'Danger Zone'});
        behaviorPage.add(footerGroup);

        const resetAllRow = new Adw.ActionRow({title: 'Reset All Settings'});
        const resetAllBtn = new Gtk.Button({
            label: 'Reset',
            valign: Gtk.Align.CENTER,
            css_classes: ['destructive-action'],
        });
        resetAllBtn.connect('clicked', () => {
            const dialog = new Adw.AlertDialog({
                heading: 'Reset All Settings?',
                body: 'All Floating App Grid preferences will be restored to their default values.',
            });
            dialog.add_response('cancel', 'Cancel');
            dialog.add_response('reset', 'Reset All');
            dialog.set_response_appearance('reset', Adw.ResponseAppearance.DESTRUCTIVE);
            dialog.set_default_response('cancel');
            dialog.set_close_response('cancel');
            dialog.connect('response', (_d, response) => {
                if (response === 'reset')
                    resetKeys(ALL_KEYS, 'All settings');
            });
            dialog.present(window);
        });
        resetAllRow.add_suffix(resetAllBtn);
        footerGroup.add(resetAllRow);
    }

    /**
     * Toggles row visibility directly without nesting Adw rows inside GtkRevealer
     * (which triggers Libadwaita warnings when placed outside a GtkListBox).
     */
    _makeAnimatedRow(contentWidget, initialVisible = true) {
        contentWidget.visible = initialVisible;
        return {
            row: contentWidget,
            setVisible: show => {
                contentWidget.visible = show;
            },
        };
    }

    _makePresetPreviewCard(preset, onSelect) {
        const outer = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 6,
            hexpand: true,
        });

        let isSelected = false;

        const drawing = new Gtk.DrawingArea({
            hexpand: true,
            height_request: 60,
        });

        drawing.set_draw_func((_a, cr, w, h) => {
            const accent = getAccentRGBA();
            const isDark = Adw.StyleManager.get_default().dark;

            // Mini monitor frame
            roundedRect(cr, 1.5, 1.5, w - 3, h - 3, 10);
            cr.setSourceRGBA(isDark ? 1 : 0, isDark ? 1 : 0, isDark ? 1 : 0, isSelected ? 0.09 : 0.04);
            cr.fillPreserve();

            cr.setLineWidth(isSelected ? 2 : 1);
            if (isSelected)
                cr.setSourceRGBA(accent.red, accent.green, accent.blue, 0.95);
            else
                cr.setSourceRGBA(isDark ? 1 : 0, isDark ? 1 : 0, isDark ? 1 : 0, 0.14);
            cr.stroke();

            // Proportional floating box silhouette
            const innerW = w - 16;
            const innerH = h - 14;
            const bw = Math.max(24, innerW * (preset.w / 100));
            const bh = Math.max(18, innerH * (preset.h / 100));
            const bx = (w - bw) / 2;
            const by = preset.vAlign === 'bottom'
                ? h - bh - 7
                : (h - bh) / 2;

            roundedRect(cr, bx, by, bw, bh, 5);
            if (isSelected)
                cr.setSourceRGBA(accent.red, accent.green, accent.blue, 0.25);
            else
                cr.setSourceRGBA(isDark ? 1 : 0, isDark ? 1 : 0, isDark ? 1 : 0, 0.10);
            cr.fillPreserve();

            cr.setLineWidth(1);
            if (isSelected)
                cr.setSourceRGBA(accent.red, accent.green, accent.blue, 0.95);
            else
                cr.setSourceRGBA(isDark ? 1 : 0, isDark ? 1 : 0, isDark ? 1 : 0, 0.26);
            cr.stroke();

            // Subtle dot grid inside the mini box reflecting column density
            const cols = Math.min(4, Math.max(3, Math.round(preset.cols / 2)));
            const rows = 2;
            const gapX = (bw - 10) / cols;
            const gapY = (bh - 10) / rows;
            for (let r = 0; r < rows; r++) {
                for (let c = 0; c < cols; c++) {
                    const cx = bx + 5 + gapX * (c + 0.5);
                    const cy = by + 5 + gapY * (r + 0.5);
                    cr.arc(cx, cy, 1.8, 0, Math.PI * 2);
                    if (isSelected)
                        cr.setSourceRGBA(accent.red, accent.green, accent.blue, 0.9);
                    else
                        cr.setSourceRGBA(isDark ? 1 : 0, isDark ? 1 : 0, isDark ? 1 : 0, 0.35);
                    cr.fill();
                }
            }
        });

        const label = new Gtk.Label({
            label: preset.label,
            css_classes: ['caption'],
            halign: Gtk.Align.CENTER,
        });

        const click = new Gtk.GestureClick();
        click.connect('released', () => onSelect());
        outer.add_controller(click);

        outer.append(drawing);
        outer.append(label);

        return {
            widget: outer,
            setSelected: selected => {
                isSelected = selected;
                if (selected)
                    label.add_css_class('accent');
                else
                    label.remove_css_class('accent');
                drawing.queue_draw();
            },
        };
    }

    _getMergedOrder(settings, key, defaultOrder, labelsMap) {
        const raw = settings.get_strv(key) || [];
        const out = [];
        for (const id of raw) {
            if (labelsMap[id] && !out.includes(id))
                out.push(id);
        }
        for (const id of defaultOrder) {
            if (!out.includes(id))
                out.push(id);
        }
        return out;
    }

    _getCustomTabName(settings) {
        const raw = settings.get_string('custom-tab-name')?.trim();
        return raw && raw.length > 0 ? raw : 'Home';
    }

    _getFilterLabel(settings, id) {
        return id === 'custom' ? this._getCustomTabName(settings) : (FILTER_LABELS[id] || id);
    }

    _openFilterTabsDialog(parentWindow, settings) {
        const dialog = new Adw.Dialog({
            title: 'Filter Bar Tabs',
            content_width: 440,
            content_height: 440,
        });

        const toolbarView = new Adw.ToolbarView();
        const headerBar = new Adw.HeaderBar();
        const resetBtn = new Gtk.Button({
            icon_name: 'edit-undo-symbolic',
            tooltip_text: 'Reset tabs',
            css_classes: ['flat'],
        });
        resetBtn.connect('clicked', () => {
            settings.reset('filter-tab-order');
            settings.reset('enabled-filter-tabs');
            settings.reset('default-filter-tab');
        });
        headerBar.pack_start(resetBtn);
        toolbarView.add_top_bar(headerBar);

        const page = new Adw.PreferencesPage();
        const tabsGroup = new Adw.PreferencesGroup({
            description: 'Drag to reorder · Star sets default',
        });
        page.add(tabsGroup);

        const getOrder = () => this._getMergedOrder(settings, 'filter-tab-order', DEFAULT_FILTER_ORDER, FILTER_LABELS);
        const getEnabledSet = () => {
            const raw = settings.get_strv('enabled-filter-tabs') || [];
            const valid = raw.filter(id => FILTER_LABELS[id]);
            return valid.length > 0 ? new Set(valid) : new Set(DEFAULT_FILTER_ORDER);
        };

        let rowWidgets = [];
        const rebuildList = () => {
            for (const row of rowWidgets)
                tabsGroup.remove(row);
            rowWidgets = [];

            const order = getOrder();
            const enabledSet = getEnabledSet();
            const defaultId = settings.get_string('default-filter-tab') || 'all';

            for (const id of order) {
                const label = this._getFilterLabel(settings, id);
                const isEnabled = enabledSet.has(id);
                const isDefault = id === defaultId;

                const row = new Adw.ActionRow({
                    title: label,
                    subtitle: isEnabled ? '' : 'Hidden',
                });

                row.add_prefix(new Gtk.Image({
                    icon_name: 'list-drag-handle-symbolic',
                    valign: Gtk.Align.CENTER,
                    css_classes: ['dim-label'],
                }));

                // Gear precedes the star so stars and switches stay aligned across every row
                if (id === 'custom') {
                    const gearBtn = new Gtk.Button({
                        icon_name: 'emblem-system-symbolic',
                        valign: Gtk.Align.CENTER,
                        tooltip_text: `Customize “${label}”`,
                        css_classes: ['flat'],
                    });
                    gearBtn.connect('clicked', () => this._openCustomTabDialog(parentWindow, settings));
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
                    const nextEnabled = getEnabledSet();
                    nextEnabled.add(id);
                    settings.set_strv('enabled-filter-tabs', [...nextEnabled]);
                    settings.set_string('default-filter-tab', id);
                });
                row.add_suffix(defaultBtn);

                const toggleSwitch = new Gtk.Switch({
                    active: isEnabled,
                    valign: Gtk.Align.CENTER,
                    sensitive: !(isEnabled && enabledSet.size <= 1),
                    margin_start: 4,
                });
                toggleSwitch.connect('notify::active', () => {
                    const nextEnabled = getEnabledSet();
                    if (toggleSwitch.active) {
                        nextEnabled.add(id);
                    } else {
                        if (nextEnabled.size <= 1)
                            return;
                        nextEnabled.delete(id);
                        if (settings.get_string('default-filter-tab') === id) {
                            const fallback = getOrder().find(t => nextEnabled.has(t)) || 'all';
                            settings.set_string('default-filter-tab', fallback);
                        }
                    }
                    settings.set_strv('enabled-filter-tabs', [...nextEnabled]);
                });
                row.add_suffix(toggleSwitch);

                this._attachDragReorder(row, id, label, () => getOrder(), next => settings.set_strv('filter-tab-order', next));

                tabsGroup.add(row);
                rowWidgets.push(row);
            }
        };

        const signalIds = [
            settings.connect('changed::filter-tab-order', rebuildList),
            settings.connect('changed::enabled-filter-tabs', rebuildList),
            settings.connect('changed::default-filter-tab', rebuildList),
            settings.connect('changed::custom-tab-name', rebuildList),
        ];
        dialog.connect('closed', () => {
            for (const sid of signalIds)
                settings.disconnect(sid);
        });

        rebuildList();
        toolbarView.set_content(page);
        dialog.set_child(toolbarView);
        dialog.present(parentWindow);
    }

    _openCustomTabDialog(parentWindow, settings) {
        const dialog = new Adw.Dialog({
            title: `${this._getCustomTabName(settings)} Tab`,
            content_width: 490,
            content_height: 590,
        });

        const signalIds = [];
        const watch = (signal, cb) => signalIds.push(settings.connect(signal, cb));

        const toolbarView = new Adw.ToolbarView();
        const headerBar = new Adw.HeaderBar();
        const resetAllBtn = new Gtk.Button({
            icon_name: 'edit-undo-symbolic',
            tooltip_text: 'Reset tab',
            css_classes: ['flat'],
        });
        resetAllBtn.connect('clicked', () => {
            for (const key of CUSTOM_TAB_KEYS)
                settings.reset(key);
        });
        headerBar.pack_start(resetAllBtn);
        toolbarView.add_top_bar(headerBar);

        const page = new Adw.PreferencesPage();

        // --- General ---
        const generalGroup = new Adw.PreferencesGroup({title: 'General'});
        page.add(generalGroup);

        const nameRow = new Adw.EntryRow({
            title: 'Tab Name',
            text: settings.get_string('custom-tab-name') || 'Home',
        });
        nameRow.connect('changed', () => {
            const val = nameRow.get_text();
            if (settings.get_string('custom-tab-name') !== val)
                settings.set_string('custom-tab-name', val);
        });
        watch('changed::custom-tab-name', () => {
            const raw = settings.get_string('custom-tab-name');
            if (nameRow.get_text() !== raw)
                nameRow.set_text(raw);
            dialog.set_title(`${this._getCustomTabName(settings)} Tab`);
        });
        generalGroup.add(nameRow);

        const headersRow = new Adw.SwitchRow({title: 'Section Titles'});
        settings.bind('custom-tab-show-headers', headersRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        generalGroup.add(headersRow);

        // --- Sections ---
        const sectionsGroup = new Adw.PreferencesGroup({
            title: 'Sections',
            description: 'Drag to reorder',
            header_suffix: this._makeSectionResetButton(() => {
                for (const key of CUSTOM_TAB_SECTION_KEYS) {
                    if (key !== 'custom-tab-name')
                        settings.reset(key);
                }
            }),
        });
        page.add(sectionsGroup);

        const sectionMeta = {
            pinned: {toggle: 'custom-tab-show-pinned', rows: 'custom-tab-pinned-rows'},
            recent: {toggle: 'custom-tab-show-recent', rows: 'custom-tab-recent-rows'},
            frequent: {toggle: 'custom-tab-show-frequent', rows: 'custom-tab-frequent-rows'},
            all: {toggle: 'custom-tab-show-all', rows: null},
        };

        const getSectionOrder = () => this._getMergedOrder(
            settings,
            'custom-tab-section-order',
            DEFAULT_CUSTOM_SECTION_ORDER,
            CUSTOM_SECTION_LABELS
        );

        let sectionRows = [];
        const rebuildSections = () => {
            for (const row of sectionRows)
                sectionsGroup.remove(row);
            sectionRows = [];

            for (const secId of getSectionOrder()) {
                const meta = sectionMeta[secId];
                const label = CUSTOM_SECTION_LABELS[secId];
                const row = new Adw.ActionRow({title: label});

                row.add_prefix(new Gtk.Image({
                    icon_name: 'list-drag-handle-symbolic',
                    valign: Gtk.Align.CENTER,
                    css_classes: ['dim-label'],
                }));

                let spinBox = null;
                if (meta.rows) {
                    spinBox = new Gtk.Box({
                        orientation: Gtk.Orientation.HORIZONTAL,
                        spacing: 6,
                        valign: Gtk.Align.CENTER,
                        margin_end: 6,
                    });
                    spinBox.append(new Gtk.Label({
                        label: 'Rows',
                        css_classes: ['caption', 'dim-label'],
                    }));
                    const spinBtn = new Gtk.SpinButton({
                        adjustment: new Gtk.Adjustment({
                            lower: 1,
                            upper: 4,
                            step_increment: 1,
                            page_increment: 1,
                            value: settings.get_int(meta.rows),
                        }),
                        numeric: true,
                        valign: Gtk.Align.CENTER,
                        width_chars: 2,
                    });
                    settings.bind(meta.rows, spinBtn, 'value', Gio.SettingsBindFlags.DEFAULT);
                    spinBox.append(spinBtn);
                    row.add_suffix(spinBox);
                }

                const sw = new Gtk.Switch({valign: Gtk.Align.CENTER});
                settings.bind(meta.toggle, sw, 'active', Gio.SettingsBindFlags.DEFAULT);
                if (spinBox) {
                    const syncSpin = () => { spinBox.sensitive = sw.active; };
                    sw.connect('notify::active', syncSpin);
                    syncSpin();
                }
                row.add_suffix(sw);
                row.activatable_widget = sw;

                this._attachDragReorder(row, secId, label, getSectionOrder, next => settings.set_strv('custom-tab-section-order', next));

                sectionsGroup.add(row);
                sectionRows.push(row);
            }
        };
        watch('changed::custom-tab-section-order', rebuildSections);
        rebuildSections();

        // --- Duplicate Apps (single collapsible ExpanderRow, linked pill controls, zero popovers) ---
        const dedupGroup = new Adw.PreferencesGroup();
        page.add(dedupGroup);

        const dedupExpander = new Adw.ExpanderRow({
            title: 'Avoid Duplicate Apps',
            show_enable_switch: true,
        });
        settings.bind('custom-tab-deduplicate', dedupExpander, 'enable-expansion', Gio.SettingsBindFlags.DEFAULT);
        dedupGroup.add(dedupExpander);

        const SHORT_QUICK_LABELS = {pinned: 'Pinned', recent: 'Recent', frequent: 'Frequent'};

        // Sub-row 1 (only shown when all 3 quick sections are enabled): toggle which sections participate
        const applyToRow = new Adw.ActionRow({title: 'Apply To'});
        const applyToBox = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            valign: Gtk.Align.CENTER,
            css_classes: ['linked'],
        });
        applyToRow.add_suffix(applyToBox);
        dedupExpander.add_row(applyToRow);

        const applyBtns = new Map();
        let syncingApply = false;
        for (const id of ['pinned', 'recent', 'frequent']) {
            const btn = new Gtk.ToggleButton({label: SHORT_QUICK_LABELS[id]});
            btn.connect('toggled', () => {
                if (syncingApply)
                    return;
                const active = ['pinned', 'recent', 'frequent'].filter(k => applyBtns.get(k)?.active);
                if (active.length < 2) {
                    // Always keep at least 2 sections participating
                    syncingApply = true;
                    btn.active = true;
                    syncingApply = false;
                    return;
                }
                settings.set_strv('custom-tab-dedup-sections', active);
            });
            applyBtns.set(id, btn);
            applyToBox.append(btn);
        }

        // Sub-row 2: Keep First In (linked segmented buttons for Order + participating sections)
        const priorityRow = new Adw.ActionRow({title: 'Keep First In'});
        const priorityBox = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            valign: Gtk.Align.CENTER,
            css_classes: ['linked'],
        });
        priorityRow.add_suffix(priorityBox);
        dedupExpander.add_row(priorityRow);

        let syncingPriority = false;
        const syncDedupUI = () => {
            const enabledQuick = getSectionOrder().filter(id =>
                (id === 'pinned' && settings.get_boolean('custom-tab-show-pinned')) ||
                (id === 'recent' && settings.get_boolean('custom-tab-show-recent')) ||
                (id === 'frequent' && settings.get_boolean('custom-tab-show-frequent'))
            );

            dedupGroup.visible = enabledQuick.length >= 2;
            if (enabledQuick.length < 2)
                return;

            // Sync Apply To toggle buttons (only needed when all 3 quick sections are enabled)
            applyToRow.visible = enabledQuick.length === 3;
            let participating = enabledQuick;
            if (enabledQuick.length === 3) {
                const saved = new Set(settings.get_strv('custom-tab-dedup-sections'));
                const valid = enabledQuick.filter(id => saved.has(id));
                participating = valid.length >= 2 ? valid : enabledQuick;
                const partSet = new Set(participating);
                syncingApply = true;
                for (const [id, btn] of applyBtns)
                    btn.active = partSet.has(id);
                syncingApply = false;
            }

            // Rebuild Keep First In linked segmented buttons for Order + participating sections
            let child = priorityBox.get_first_child();
            while (child) {
                const next = child.get_next_sibling();
                priorityBox.remove(child);
                child = next;
            }

            const choices = [
                {value: 'order', label: 'Order'},
                ...participating.map(id => ({value: id, label: SHORT_QUICK_LABELS[id]})),
            ];
            let cur = settings.get_string('custom-tab-dedup-priority') || 'order';
            if (!choices.some(c => c.value === cur))
                cur = 'order';

            syncingPriority = true;
            let firstBtn = null;
            for (const opt of choices) {
                const btn = new Gtk.ToggleButton({label: opt.label});
                if (firstBtn)
                    btn.set_group(firstBtn);
                else
                    firstBtn = btn;
                btn.active = opt.value === cur;
                btn.connect('toggled', () => {
                    if (!syncingPriority && btn.active &&
                        settings.get_string('custom-tab-dedup-priority') !== opt.value)
                        settings.set_string('custom-tab-dedup-priority', opt.value);
                });
                priorityBox.append(btn);
            }
            syncingPriority = false;
        };

        for (const sig of [
            'changed::custom-tab-section-order',
            'changed::custom-tab-show-pinned',
            'changed::custom-tab-show-recent',
            'changed::custom-tab-show-frequent',
            'changed::custom-tab-dedup-sections',
            'changed::custom-tab-dedup-priority',
        ])
            watch(sig, syncDedupUI);
        syncDedupUI();

        // --- All Apps ---
        const allAppsGroup = new Adw.PreferencesGroup({title: 'All Apps'});
        page.add(allAppsGroup);

        allAppsGroup.add(this._makeSegmentedRow(settings, 'custom-tab-all-mode', 'Style', '', [
            {value: 'native', label: 'Native'},
            {value: 'az', label: 'A–Z'},
        ], watch));

        const modeSwitchRow = new Adw.SwitchRow({title: 'In-Menu Toggle'});
        settings.bind('custom-tab-show-mode-switch', modeSwitchRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        allAppsGroup.add(modeSwitchRow);

        const syncAllApps = () => {
            allAppsGroup.visible = settings.get_boolean('custom-tab-show-all');
        };
        watch('changed::custom-tab-show-all', syncAllApps);
        syncAllApps();

        // --- Appearance ---
        const styleGroup = new Adw.PreferencesGroup({
            title: 'Appearance',
            header_suffix: this._makeSectionResetButton(() => {
                for (const key of CUSTOM_TAB_STYLE_KEYS)
                    settings.reset(key);
            }),
        });
        page.add(styleGroup);

        styleGroup.add(this._makeEditableSliderRow({
            settings,
            key: 'custom-tab-section-spacing',
            title: 'Section Spacing',
            lower: 8,
            upper: 48,
            step: 2,
            unit: 'px',
            marks: [{value: 8, label: '8'}, {value: 28, label: '28'}, {value: 48, label: '48'}],
            connectFn: watch,
        }));

        const overrideRow = new Adw.SwitchRow({title: 'Custom Style'});
        settings.bind('custom-tab-override-style', overrideRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        styleGroup.add(overrideRow);

        const iconSizeRow = this._makeEditableSliderRow({
            settings,
            key: 'custom-tab-icon-size',
            title: 'Icon Size',
            lower: 32,
            upper: 96,
            step: 4,
            unit: 'px',
            marks: [{value: 32, label: '32'}, {value: 64, label: '64'}, {value: 96, label: '96'}],
            connectFn: watch,
        });
        const tileSpacingRow = this._makeEditableSliderRow({
            settings,
            key: 'custom-tab-tile-spacing',
            title: 'Tile Spacing',
            lower: 4,
            upper: 72,
            step: 2,
            unit: 'px',
            marks: [{value: 4, label: '4'}, {value: 36, label: '36'}, {value: 72, label: '72'}],
            connectFn: watch,
        });
        const colsRow = this._makeEditableSliderRow({
            settings,
            key: 'custom-tab-columns',
            title: 'Columns',
            lower: 2,
            upper: 10,
            step: 1,
            marks: [{value: 2, label: '2'}, {value: 6, label: '6'}, {value: 10, label: '10'}],
            connectFn: watch,
        });
        const labelsRow = new Adw.SwitchRow({title: 'App Names'});
        settings.bind('custom-tab-show-labels', labelsRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        const dotRow = new Adw.SwitchRow({title: 'Running Dot'});
        settings.bind('custom-tab-show-running-dot', dotRow, 'active', Gio.SettingsBindFlags.DEFAULT);

        const initCustom = settings.get_boolean('custom-tab-override-style');
        const iconSizeReveal = this._makeAnimatedRow(iconSizeRow, initCustom);
        const tileSpacingReveal = this._makeAnimatedRow(tileSpacingRow, initCustom);
        const colsReveal = this._makeAnimatedRow(colsRow, initCustom);
        const labelsReveal = this._makeAnimatedRow(labelsRow, initCustom);
        const dotReveal = this._makeAnimatedRow(dotRow, initCustom);

        styleGroup.add(iconSizeReveal.row);
        styleGroup.add(tileSpacingReveal.row);
        styleGroup.add(colsReveal.row);
        styleGroup.add(labelsReveal.row);
        styleGroup.add(dotReveal.row);

        const updateMaxCols = () => {
            const display = Gdk.Display.get_default();
            const monitors = display?.get_monitors();
            const primary = monitors && monitors.get_n_items() > 0 ? monitors.get_item(0) : null;
            const monW = primary ? primary.get_geometry().width : 1920;

            const wPct = settings.get_int('box-width-percent');
            const pad = settings.get_int('box-padding');
            const iconSz = settings.get_int('custom-tab-icon-size');
            const spacing = settings.get_int('custom-tab-tile-spacing');
            const boxW = Math.min(Math.max(420, monW - 56), Math.max(420, Math.round(monW * (wPct / 100))));
            const usableW = Math.max(240, boxW - pad * 2 - 40);
            const minTileW = Math.max(88, iconSz + 36);
            const maxSafeCols = Math.max(2, Math.min(10, Math.floor((usableW + spacing) / (minTileW + spacing))));

            colsRow._setDynamicMax(maxSafeCols, `Max ${maxSafeCols} fit at current width`);
        };
        watch('changed::box-width-percent', updateMaxCols);
        watch('changed::box-padding', updateMaxCols);
        watch('changed::custom-tab-icon-size', updateMaxCols);
        watch('changed::custom-tab-tile-spacing', updateMaxCols);
        updateMaxCols();

        watch('changed::custom-tab-override-style', () => {
            const on = settings.get_boolean('custom-tab-override-style');
            iconSizeReveal.setVisible(on);
            tileSpacingReveal.setVisible(on);
            colsReveal.setVisible(on);
            labelsReveal.setVisible(on);
            dotReveal.setVisible(on);
        });

        dialog.connect('closed', () => {
            for (const sid of signalIds)
                settings.disconnect(sid);
        });

        toolbarView.set_content(page);
        dialog.set_child(toolbarView);
        dialog.present(parentWindow);
    }

    _attachDragReorder(row, id, label, getOrder, setOrder) {
        const dragSource = new Gtk.DragSource({actions: Gdk.DragAction.MOVE});
        dragSource.connect('prepare', () => Gdk.ContentProvider.new_for_value(id));
        dragSource.connect('drag-begin', (_src, drag) => {
            row.opacity = 0.45;
            const icon = Gtk.DragIcon.get_for_drag(drag);
            icon.set_child(new Gtk.Label({
                label,
                css_classes: ['card'],
                margin_top: 4,
                margin_bottom: 4,
                margin_start: 10,
                margin_end: 10,
            }));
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
            setOrder(nextOrder);
            return true;
        });
        row.add_controller(dropTarget);
    }

    _makeSectionResetButton(onClick) {
        const btn = new Gtk.Button({
            icon_name: 'edit-undo-symbolic',
            tooltip_text: 'Reset section',
            valign: Gtk.Align.CENTER,
            css_classes: ['flat'],
        });
        btn.connect('clicked', onClick);
        return btn;
    }

    _makeEditableSliderRow({settings, key, title, lower, upper, step, unit = '', marks = [], connectFn = null}) {
        const connectSetting = connectFn || this._connectSetting;
        const row = new Adw.PreferencesRow({activatable: false});
        const box = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 4,
            margin_top: 10,
            margin_bottom: 10,
            margin_start: 14,
            margin_end: 14,
        });

        const initVal = settings.get_int(key);

        const header = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 6,
            valign: Gtk.Align.CENTER,
        });
        const titleBox = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 1,
            hexpand: true,
        });
        titleBox.append(new Gtk.Label({label: title, xalign: 0}));
        const subLabel = new Gtk.Label({
            label: '',
            xalign: 0,
            visible: false,
            css_classes: ['caption', 'dim-label'],
        });
        titleBox.append(subLabel);
        header.append(titleBox);

        const spinAdj = new Gtk.Adjustment({
            lower,
            upper,
            step_increment: step,
            page_increment: step * 5,
            value: initVal,
        });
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

        const scaleAdj = new Gtk.Adjustment({
            lower,
            upper,
            step_increment: step,
            page_increment: step * 5,
            value: initVal,
        });
        const scale = new Gtk.Scale({
            orientation: Gtk.Orientation.HORIZONTAL,
            adjustment: scaleAdj,
            draw_value: false,
            hexpand: true,
        });

        for (const m of marks)
            scale.add_mark(m.value, Gtk.PositionType.BOTTOM, m.label);

        let currentMax = upper;
        let updating = false;
        const commitVal = val => {
            if (updating)
                return;
            updating = true;
            const snapped = Math.round(val / step) * step;
            const clamped = Math.max(lower, Math.min(currentMax, snapped));
            scale.set_value(clamped);
            spin.set_value(clamped);
            if (settings.get_int(key) !== clamped)
                settings.set_int(key, clamped);
            updating = false;
        };

        scale.connect('value-changed', () => commitVal(scale.get_value()));
        spin.connect('value-changed', () => commitVal(spin.get_value()));

        connectSetting(`changed::${key}`, () => {
            if (updating)
                return;
            updating = true;
            const v = Math.min(settings.get_int(key), currentMax);
            scale.set_value(v);
            spin.set_value(v);
            updating = false;
        });

        row._setDynamicMax = (newMax, newSubtitle) => {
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
            if (newSubtitle) {
                subLabel.label = newSubtitle;
                subLabel.visible = true;
            }
            const curVal = settings.get_int(key);
            if (curVal > currentMax) {
                settings.set_int(key, currentMax);
                scale.set_value(currentMax);
                spin.set_value(currentMax);
            } else {
                scale.set_value(curVal);
                spin.set_value(curVal);
            }
            updating = false;
        };

        box.append(scale);
        row.set_child(box);
        return row;
    }

    _makeSegmentedRow(settings, key, title, subtitle, options, connectFn = null) {
        const connectSetting = connectFn || this._connectSetting;
        const row = new Adw.ActionRow({title, subtitle});
        const box = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            valign: Gtk.Align.CENTER,
            css_classes: ['linked'],
        });

        let firstBtn = null;
        const buttons = new Map();
        const currentVal = settings.get_string(key);

        for (const opt of options) {
            const btn = new Gtk.ToggleButton({
                label: opt.label,
                active: opt.value === currentVal,
            });
            if (firstBtn)
                btn.set_group(firstBtn);
            else
                firstBtn = btn;

            btn.connect('toggled', () => {
                if (btn.active && settings.get_string(key) !== opt.value)
                    settings.set_string(key, opt.value);
            });
            buttons.set(opt.value, btn);
            box.append(btn);
        }

        connectSetting(`changed::${key}`, () => {
            const v = settings.get_string(key);
            const btn = buttons.get(v);
            if (btn && !btn.active)
                btn.active = true;
        });

        row.add_suffix(box);
        return row;
    }
}
