// Shared custom-tab schema, defaults, normalization, and filter-bar helpers
// imported by both overlay.js (GNOME Shell) and prefs.js (GTK4/Libadwaita).

export const BUILTIN_FILTER_LABELS = {
    all: 'All Apps',
    az: 'A–Z',
    recent: 'Most Recent',
    frequent: 'Frequent',
    pinned: 'Pinned',
};

export const DEFAULT_FILTER_ORDER = ['all', 'az', 'custom', 'recent', 'frequent', 'pinned'];

export const USER_SECTION_LABELS = {
    apps: 'Selected Apps',
    pinned: 'Pinned',
    recent: 'Most Recent',
    frequent: 'Frequent',
    all: 'All Apps',
};

export const DEFAULT_USER_SECTION_ORDER = ['apps', 'pinned', 'recent', 'frequent', 'all'];
export const DEDUP_SECTION_IDS = ['apps', 'pinned', 'recent', 'frequent'];

const clampInt = (v, min, max, fallback) =>
    Number.isFinite(v) ? Math.max(min, Math.min(max, Math.round(v))) : fallback;

export function createDefaultHomeTab() {
    return {
        id: 'custom',
        name: 'Home',
        apps: [],
        folders: [],
        scrollMode: 'vertical',
        sortOrder: 'manual',
        overrideStyle: false,
        columns: 6,
        rows: 4,
        iconSize: 64,
        tileSpacing: 36,
        showLabels: true,
        showRunningDot: true,
        useSections: true,
        showHeaders: true,
        sectionSpacing: 20,
        sectionOrder: ['pinned', 'recent', 'frequent', 'all', 'apps'],
        showAppsSection: false,
        showPinned: true,
        pinnedRows: 1,
        showRecent: true,
        recentRows: 1,
        showFrequent: true,
        frequentRows: 1,
        showAll: true,
        allMode: 'native',
        showModeSwitch: true,
        deduplicate: true,
        dedupSections: ['pinned', 'recent', 'frequent'],
        dedupPriority: 'order',
    };
}

export function createNewUserTab(settings) {
    return {
        id: `utab-${Date.now().toString(36)}`,
        name: '',
        apps: [],
        folders: [],
        scrollMode: 'vertical',
        sortOrder: 'manual',
        overrideStyle: false,
        columns: settings ? settings.get_int('grid-columns') : 6,
        rows: 4,
        iconSize: settings ? settings.get_int('icon-size') : 64,
        tileSpacing: settings ? settings.get_int('tile-spacing') : 36,
        showLabels: settings ? settings.get_boolean('show-app-labels') : true,
        showRunningDot: settings ? settings.get_boolean('show-running-indicator') : true,
        useSections: false,
        showHeaders: true,
        sectionSpacing: 20,
        sectionOrder: [...DEFAULT_USER_SECTION_ORDER],
        showAppsSection: true,
        showPinned: false,
        pinnedRows: 1,
        showRecent: false,
        recentRows: 1,
        showFrequent: false,
        frequentRows: 1,
        showAll: false,
        allMode: 'native',
        showModeSwitch: true,
        deduplicate: true,
        dedupSections: [...DEDUP_SECTION_IDS],
        dedupPriority: 'order',
    };
}

export function isCustomTabId(id) {
    return typeof id === 'string' && (id === 'custom' || id.startsWith('utab-'));
}

export function normalizeUserTab(item) {
    if (!item || !isCustomTabId(item.id))
        return null;

    const folders = [];
    const seenFolders = new Set();
    if (Array.isArray(item.folders)) {
        for (const f of item.folders) {
            if (!f || typeof f.id !== 'string' || !f.id.startsWith('ufold-') || seenFolders.has(f.id))
                continue;
            seenFolders.add(f.id);
            folders.push({
                id: f.id,
                name: (typeof f.name === 'string' && f.name.trim()) ? f.name.trim() : 'Folder',
                apps: Array.isArray(f.apps) ? f.apps.filter(a => typeof a === 'string') : [],
            });
        }
    }

    const rawPages = Array.isArray(item.pages)
        ? item.pages.filter(p => Array.isArray(p)).map(p => p.filter(a => typeof a === 'string'))
        : null;

    const order = [];
    if (Array.isArray(item.sectionOrder)) {
        for (const s of item.sectionOrder) {
            if (USER_SECTION_LABELS[s] && !order.includes(s))
                order.push(s);
        }
    }
    for (const s of DEFAULT_USER_SECTION_ORDER) {
        if (!order.includes(s))
            order.push(s);
    }

    const isHome = item.id === 'custom';
    return {
        id: item.id,
        name: (typeof item.name === 'string' && item.name.trim()) ? item.name.trim() : (isHome ? 'Home' : 'Custom'),
        apps: Array.isArray(item.apps) ? item.apps.filter(a => typeof a === 'string') : [],
        folders,
        ...(rawPages ? { pages: rawPages } : {}),
        scrollMode: item.scrollMode === 'horizontal' ? 'horizontal' : 'vertical',
        sortOrder: ['manual', 'az', 'recent', 'frequent'].includes(item.sortOrder) ? item.sortOrder : 'manual',
        overrideStyle: Boolean(item.overrideStyle),
        columns: clampInt(item.columns, 2, 10, 6),
        rows: clampInt(item.rows, 1, 6, 4),
        iconSize: clampInt(item.iconSize, 32, 96, 64),
        tileSpacing: clampInt(item.tileSpacing, 4, 72, 36),
        showLabels: item.showLabels !== undefined ? Boolean(item.showLabels) : true,
        showRunningDot: item.showRunningDot !== undefined ? Boolean(item.showRunningDot) : true,
        useSections: item.useSections !== undefined ? Boolean(item.useSections) : isHome,
        showHeaders: item.showHeaders !== undefined ? Boolean(item.showHeaders) : true,
        sectionSpacing: clampInt(item.sectionSpacing, 8, 48, 20),
        sectionOrder: order,
        showAppsSection: item.showAppsSection !== undefined ? Boolean(item.showAppsSection) : !isHome,
        showPinned: item.showPinned !== undefined ? Boolean(item.showPinned) : isHome,
        pinnedRows: clampInt(item.pinnedRows, 1, 4, 1),
        showRecent: item.showRecent !== undefined ? Boolean(item.showRecent) : isHome,
        recentRows: clampInt(item.recentRows, 1, 4, 1),
        showFrequent: item.showFrequent !== undefined ? Boolean(item.showFrequent) : isHome,
        frequentRows: clampInt(item.frequentRows, 1, 4, 1),
        showAll: item.showAll !== undefined ? Boolean(item.showAll) : isHome,
        allMode: item.allMode === 'az' ? 'az' : 'native',
        showModeSwitch: item.showModeSwitch !== undefined ? Boolean(item.showModeSwitch) : true,
        deduplicate: item.deduplicate !== undefined ? Boolean(item.deduplicate) : true,
        dedupSections: Array.isArray(item.dedupSections)
            ? item.dedupSections.filter(s => DEDUP_SECTION_IDS.includes(s))
            : [...DEDUP_SECTION_IDS],
        dedupPriority: ['order', ...DEDUP_SECTION_IDS].includes(item.dedupPriority)
            ? item.dedupPriority
            : 'order',
    };
}

export function cloneUserTab(tab) {
    return {
        ...tab,
        apps: [...(tab.apps || [])],
        folders: (tab.folders || []).map(f => ({ id: f.id, name: f.name, apps: [...f.apps] })),
        ...(Array.isArray(tab.pages) ? { pages: tab.pages.map(p => [...p]) } : {}),
        sectionOrder: [...(tab.sectionOrder || DEFAULT_USER_SECTION_ORDER)],
        dedupSections: [...(tab.dedupSections || DEDUP_SECTION_IDS)],
    };
}

export function loadUserTabs(settings) {
    const out = [];
    const seen = new Set();
    try {
        const raw = settings?.get_string('user-custom-tabs') || '[]';
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
            for (const item of parsed) {
                const tab = normalizeUserTab(item);
                if (!tab || seen.has(tab.id))
                    continue;
                seen.add(tab.id);
                out.push(tab);
            }
        }
    } catch (_e) {
        // ignore malformed JSON
    }

    // Seamless upgrade path: if existing user settings reference 'custom' (Home)
    // but user-custom-tabs doesn't have it yet, synthesize the default Home tab.
    if (!seen.has('custom') && settings) {
        const enabled = settings.get_strv('enabled-filter-tabs') || [];
        const order = settings.get_strv('filter-tab-order') || [];
        const def = settings.get_string('default-filter-tab') || '';
        if (enabled.includes('custom') || order.includes('custom') || def === 'custom')
            out.unshift(createDefaultHomeTab());
    }
    return out;
}

export function saveUserTabs(settings, tabs) {
    settings.set_string('user-custom-tabs', JSON.stringify(tabs));
}

export function getAllOrderedFilterIds(settings, userTabs) {
    const validCustom = new Set(userTabs.map(t => t.id));
    const isValid = id => Boolean(BUILTIN_FILTER_LABELS[id] || validCustom.has(id));
    const result = [];

    let saved = [];
    try {
        saved = settings?.get_strv('filter-tab-order') || [];
    } catch (_e) {
        saved = [];
    }
    for (const id of saved) {
        if (isValid(id) && !result.includes(id))
            result.push(id);
    }
    for (const id of DEFAULT_FILTER_ORDER) {
        if (isValid(id) && !result.includes(id))
            result.push(id);
    }
    for (const tab of userTabs) {
        if (!result.includes(tab.id))
            result.push(tab.id);
    }
    return result;
}

export function getEnabledFilterIds(settings, userTabs) {
    let enabled = [];
    try {
        enabled = settings?.get_strv('enabled-filter-tabs') || [];
    } catch (_e) {
        enabled = [];
    }
    const ordered = getAllOrderedFilterIds(settings, userTabs);
    const filtered = ordered.filter(id => enabled.includes(id));
    return filtered.length > 0 ? filtered : [ordered[0] || 'all'];
}

export function getDefaultFilterTab(settings, userTabs) {
    const showBar = settings?.get_boolean('show-filter-pills');
    const enabled = getEnabledFilterIds(settings, userTabs);
    const validCustom = new Set(userTabs.map(t => t.id));
    try {
        const def = settings?.get_string('default-filter-tab');
        if (def && (BUILTIN_FILTER_LABELS[def] || validCustom.has(def)) &&
            (!showBar || enabled.includes(def)))
            return def;
    } catch (_e) {
        // fallback
    }
    return enabled[0] || 'all';
}

export function getFilterLabel(id, userTabs) {
    const found = userTabs.find(t => t.id === id);
    if (found)
        return found.name;
    return BUILTIN_FILTER_LABELS[id] || id;
}

export function applyFolderMutationToTab(tab, kind, folderId, appId, folderApps) {
    const fIdx = tab.folders.findIndex(f => f.id === folderId);
    if (fIdx === -1)
        return false;
    if (kind === 'dissolve') {
        const remaining = folderApps?.[0] || null;
        tab.folders.splice(fIdx, 1);
        const pos = tab.apps.indexOf(folderId);
        if (remaining && pos !== -1)
            tab.apps.splice(pos, 1, remaining);
        else if (pos !== -1)
            tab.apps.splice(pos, 1);
        if (Array.isArray(tab.pages)) {
            tab.pages = tab.pages
                .map(pg => (remaining ? pg.map(x => (x === folderId ? remaining : x)) : pg.filter(x => x !== folderId)))
                .filter(pg => pg.length > 0);
        }
    } else {
        tab.folders[fIdx].apps = [...(folderApps || [])];
        if (kind === 'add' && appId) {
            tab.apps = tab.apps.filter(x => x !== appId);
            if (Array.isArray(tab.pages))
                tab.pages = tab.pages.map(pg => pg.filter(x => x !== appId)).filter(pg => pg.length > 0);
        }
    }
    return true;
}

export function detachAppFromTabFolder(tab, folderId, appId) {
    if (!folderId)
        return;
    const fIdx = tab.folders.findIndex(f => f.id === folderId);
    if (fIdx === -1)
        return;
    const remaining = tab.folders[fIdx].apps.filter(a => a !== appId);
    if (remaining.length <= 1)
        applyFolderMutationToTab(tab, 'dissolve', folderId, appId, remaining);
    else
        tab.folders[fIdx].apps = remaining;
}
