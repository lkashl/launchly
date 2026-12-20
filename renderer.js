// Core UI logic for the sidebar: app switching, reordering, restore menu and persisted settings.
//
// Design notes
// - Sidebar items are created once per site and reused, so re-rendering never reloads icons or flickers.
// - App switches are serialised and collapse to the latest click, so rapid clicking cannot race the main process.
// - Open/active state is always read back from the main process (single source of truth).
// - Reordering is an "insert at position" operation with a drop indicator (what you see is what you get).
// - Config saves are serialised; the main process writes them atomically and validates them leniently.

let sites = [];
let config = { apps: [], lastApp: null, sidebarSide: 'left' };
let openApps = new Set();
let currentAppId = null;

const sidebar = document.getElementById('sidebar-container');
const loadingIndicator = document.getElementById('loading-indicator');

// ---------------------------------------------------------------------------
// Sidebar skeleton (built once)
// ---------------------------------------------------------------------------
const list = document.createElement('div');
list.className = 'sidebar-list';

const dropIndicator = document.createElement('div');
dropIndicator.className = 'drop-indicator';

const activeIndicator = document.createElement('div');
activeIndicator.className = 'active-indicator';

const footer = document.createElement('div');
footer.className = 'sidebar-footer';

const footerLeft = document.createElement('div');
footerLeft.className = 'sidebar-footer-left';

const switchBtn = document.createElement('button');
switchBtn.className = 'window-control-btn sidebar-switch-btn';
switchBtn.title = 'Move sidebar to right';
switchBtn.setAttribute('aria-label', 'Move sidebar to right');
const switchSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
switchSvg.setAttribute('viewBox', '0 0 16 16');
switchSvg.setAttribute('fill', 'none');
switchSvg.setAttribute('stroke', 'currentColor');
switchSvg.setAttribute('stroke-width', '1.8');
switchSvg.setAttribute('stroke-linecap', 'round');
switchSvg.setAttribute('stroke-linejoin', 'round');
const switchPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
switchPath.setAttribute('d', 'M3 8h10M9.5 4.5 13 8l-3.5 3.5');
switchSvg.appendChild(switchPath);
switchBtn.appendChild(switchSvg);
switchBtn.addEventListener('click', () => toggleSidebarSide());

const dragHandle = document.createElement('div');
dragHandle.className = 'window-drag-handle';
dragHandle.setAttribute('aria-label', 'Drag window');

footerLeft.append(switchBtn, dragHandle);

const controls = document.createElement('div');
controls.className = 'window-controls';
[
    ['minimize', 'Minimize', '\u2212', () => window.browserAPI.minimizeWindow()],
    ['maximize', 'Maximize', '\u25A1', () => window.browserAPI.maximizeWindow()],
    ['close', 'Close', '\u00D7', () => window.browserAPI.closeWindow()]
].forEach(([cls, title, glyph, handler]) => {
    const btn = document.createElement('button');
    btn.className = `window-control-btn ${cls}`;
    btn.title = title;
    btn.textContent = glyph;
    btn.addEventListener('click', handler);
    controls.appendChild(btn);
});

footer.append(footerLeft, controls);
sidebar.append(list, footer);

// ---------------------------------------------------------------------------
// Sidebar side switching (left <-> right)
// ---------------------------------------------------------------------------
let sidebarAnim = null;
let sidebarAnimSeq = 0;

function updateSwitchButtonLabels(side) {
    const label = side === 'right' ? 'Move sidebar to left' : 'Move sidebar to right';
    switchBtn.title = label;
    switchBtn.setAttribute('aria-label', label);
}

function applySidebarSideImmediate(side) {
    const isRight = side === 'right';
    document.body.classList.toggle('sidebar-right', isRight);
    sidebar.classList.toggle('side-right', isRight);
    updateSwitchButtonLabels(side);
}

async function toggleSidebarSide() {
    const prevSide = config.sidebarSide === 'right' ? 'right' : 'left';
    const nextSide = prevSide === 'right' ? 'left' : 'right';
    const seq = ++sidebarAnimSeq;

    if (sidebarAnim) {
        sidebarAnim.cancel();
        sidebarAnim = null;
    }

    if (menuEl) await closeMenu();

    config.sidebarSide = nextSide;
    saveConfig();

    // Update global layout class immediately so the background overlay glides in lockstep
    // with the native WebContentsView horizontal glide (both 240ms, zero reflow).
    document.body.classList.toggle('sidebar-right', nextSide === 'right');
    updateSwitchButtonLabels(nextSide);
    window.browserAPI.setSidebarSide(nextSide);

    // Slide sidebar out on the old edge, swap anchor, then slide in on the new edge
    const currentlyOnRight = sidebar.classList.contains('side-right');
    const targetIsRight = nextSide === 'right';
    const enterX = targetIsRight ? '100%' : '-100%';

    if (currentlyOnRight !== targetIsRight) {
        const exitX = currentlyOnRight ? '100%' : '-100%';
        const outAnim = sidebar.animate(
            [
                { transform: 'translateX(0)', opacity: 1 },
                { transform: `translateX(${exitX})`, opacity: 0 }
            ],
            { duration: 110, easing: 'cubic-bezier(0.4, 0, 1, 1)', fill: 'forwards' }
        );
        sidebarAnim = outAnim;

        try {
            await outAnim.finished;
        } catch {
            return; // cancelled by a newer toggle
        }
        if (seq !== sidebarAnimSeq) return;

        sidebar.classList.toggle('side-right', targetIsRight);
        outAnim.cancel();
    }

    const inAnim = sidebar.animate(
        [
            { transform: `translateX(${enterX})`, opacity: 0 },
            { transform: 'translateX(0)', opacity: 1 }
        ],
        { duration: 130, easing: 'cubic-bezier(0, 0, 0.2, 1)' }
    );
    sidebarAnim = inAnim;

    try {
        await inAnim.finished;
    } catch {
        return;
    }
    if (seq === sidebarAnimSeq) {
        sidebarAnim = null;
    }
}

// ---------------------------------------------------------------------------
// Config helpers & persistence
// ---------------------------------------------------------------------------
function orderedApps() {
    return config.apps.filter(a => a.slot !== null).sort((a, b) => a.slot - b.slot);
}

function hiddenApps() {
    return config.apps.filter(a => a.slot === null);
}

function normalizeSlots() {
    orderedApps().forEach((a, i) => { a.slot = i; });
}

let savePromise = Promise.resolve();
function saveConfig() {
    const snapshot = JSON.parse(JSON.stringify(config));
    savePromise = savePromise
        .then(() => window.browserAPI.saveUserConfig(snapshot))
        .then(result => {
            if (!result || !result.success) console.error('Failed to save settings:', result && result.error);
        })
        .catch(err => console.error('Failed to save settings:', err));
    return savePromise;
}

// ---------------------------------------------------------------------------
// Item creation (cached)
// ---------------------------------------------------------------------------
const itemCache = new Map();
let vacantItem = null;

function getItem(id) {
    if (itemCache.has(id)) return itemCache.get(id);
    const site = sites.find(s => s.id === id);
    if (!site) return null;

    const item = document.createElement('div');
    item.className = 'sidebar-item';
    item.dataset.id = site.id;
    item.title = site.name;
    item.draggable = true;
    item.style.setProperty('--theme', site.themeColor || 'rgba(147, 51, 234, 0.9)');

    const icon = document.createElement('div');
    icon.className = 'sidebar-icon';
    const img = document.createElement('img');
    img.src = site.iconUrl;
    img.alt = site.name;
    img.draggable = false;
    img.addEventListener('error', () => {
        img.remove();
        icon.textContent = (site.name || '?').charAt(0).toUpperCase();
    });
    icon.appendChild(img);

    const closeBtn = document.createElement('button');
    closeBtn.className = 'close-button';
    closeBtn.title = `Close ${site.name}`;
    closeBtn.textContent = '\u00D7';

    const removeBtn = document.createElement('button');
    removeBtn.className = 'remove-button';
    removeBtn.title = `Remove ${site.name} from sidebar`;
    removeBtn.textContent = '\u2212';

    icon.addEventListener('click', () => requestOpen(site.id));
    item.addEventListener('contextmenu', e => { e.preventDefault(); openAppMenu(item, site); });
    closeBtn.addEventListener('click', e => { e.stopPropagation(); closeApp(site.id); });
    removeBtn.addEventListener('click', e => { e.stopPropagation(); removeApp(site.id); });

    item.append(icon, closeBtn, removeBtn);
    itemCache.set(id, item);
    return item;
}

function getVacantItem() {
    if (vacantItem) return vacantItem;
    const item = document.createElement('div');
    item.className = 'sidebar-item vacant';
    item.title = 'Add app';

    const icon = document.createElement('div');
    icon.className = 'sidebar-icon vacant-icon';
    const plus = document.createElement('span');
    plus.className = 'plus-icon';
    plus.textContent = '+';
    icon.appendChild(plus);
    item.appendChild(icon);

    icon.addEventListener('click', () => (menuEl ? closeMenu() : openMenu(item)));
    vacantItem = item;
    return item;
}

// Reorder/attach DOM with a FLIP animation so changes glide instead of jump
function render(animate = false) {
    const before = new Map();
    if (animate) {
        list.querySelectorAll('.sidebar-item').forEach(el => before.set(el, el.getBoundingClientRect().top));
    }

    const children = orderedApps().map(a => getItem(a.id)).filter(Boolean);
    if (hiddenApps().length) children.push(getVacantItem());
    list.replaceChildren(...children, dropIndicator, activeIndicator);

    // Drop cached items of sites that no longer exist in the list (none expected, but keeps cache tidy)
    applyState();

    if (animate) {
        children.forEach(el => {
            if (!before.has(el)) return;
            const dy = before.get(el) - el.getBoundingClientRect().top;
            if (dy) {
                el.animate(
                    [{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' }],
                    { duration: 220, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }
                );
            }
        });
    }
}

let indicatorVisible = false;
function updateActiveIndicator(instant = false) {
    const activeEl = currentAppId ? itemCache.get(currentAppId) : null;
    if (!activeEl || !list.contains(activeEl)) {
        activeIndicator.classList.remove('visible');
        indicatorVisible = false;
        return;
    }

    const site = sites.find(s => s.id === currentAppId);
    const theme = (site && site.themeColor) || 'rgba(147, 51, 234, 0.9)';
    const indicatorHeight = 28;
    const y = activeEl.offsetTop + (activeEl.offsetHeight - indicatorHeight) / 2;

    activeIndicator.style.setProperty('--theme', theme);

    if (instant || !indicatorVisible) {
        activeIndicator.classList.add('no-transition');
        activeIndicator.style.setProperty('--indicator-y', `${y}px`);
        void activeIndicator.offsetHeight;
        activeIndicator.classList.remove('no-transition');
    } else {
        activeIndicator.style.setProperty('--indicator-y', `${y}px`);
    }

    activeIndicator.classList.add('visible');
    indicatorVisible = true;
}

function applyState() {
    itemCache.forEach((el, id) => {
        el.classList.toggle('open', openApps.has(id));
        el.classList.toggle('active', id === currentAppId);
    });

    // Scrollbar inherits the active app's colour
    const activeSite = sites.find(s => s.id === currentAppId);
    if (activeSite && activeSite.themeColor) sidebar.style.setProperty('--scroll-color', activeSite.themeColor);
    else sidebar.style.removeProperty('--scroll-color');
    updateActiveIndicator();
    updateOverflow();
}

// Only make the list a no-drag region when it actually scrolls, so the scrollbar is usable
// while the rest of the sidebar stays a window-drag handle.
function updateOverflow() {
    const overflowing = list.scrollHeight > list.clientHeight + 1;
    list.classList.toggle('overflowing', overflowing);
    // Fade the edges that have hidden content beyond them
    const atTop = list.scrollTop <= 1;
    const atBottom = list.scrollTop + list.clientHeight >= list.scrollHeight - 1;
    list.style.setProperty('--fade-top', overflowing && !atTop ? '22px' : '0px');
    list.style.setProperty('--fade-bottom', overflowing && !atBottom ? '22px' : '0px');
}
list.addEventListener('scroll', updateOverflow, { passive: true });
new ResizeObserver(updateOverflow).observe(list);

// ---------------------------------------------------------------------------
// App state (main process is the source of truth)
// ---------------------------------------------------------------------------
let stateSeq = 0;
let openedId = null; // last app the main process confirmed as displayed

async function refreshState() {
    const seq = ++stateSeq;
    const state = await window.browserAPI.getOpenApps();
    if (seq !== stateSeq) return; // a newer request superseded this one
    openApps = new Set(state.openApps);
    currentAppId = state.currentAppId;
    openedId = currentAppId;
    applyState();

    if (currentAppId && config.lastApp !== currentAppId) {
        config.lastApp = currentAppId;
        saveConfig();
    }
}

// Last-click-wins app switching (main process cancels any in-flight load/fade immediately)
let openReqSeq = 0;

async function requestOpen(id) {
    if (!id) return;
    const prevId = currentAppId;
    if (id === prevId && id === openedId) return;

    const order = orderedApps().map(a => a.id);
    const prevIdx = order.indexOf(prevId);
    const nextIdx = order.indexOf(id);
    const direction = (prevIdx !== -1 && nextIdx !== -1 && prevIdx !== nextIdx)
        ? (nextIdx > prevIdx ? 1 : -1)
        : 0;

    const seq = ++openReqSeq;
    // Optimistic highlight + immediate slider glide
    currentAppId = id;
    openApps.add(id);
    applyState();

    try {
        await window.browserAPI.openApp(id, direction);
        if (seq === openReqSeq) openedId = id;
    } catch (err) {
        console.error('Failed to open app:', err);
    }
    if (seq === openReqSeq) await refreshState();
}

async function closeApp(id) {
    const wasCurrent = id === currentAppId;
    await window.browserAPI.closeApp(id);
    openApps.delete(id);
    if (openedId === id) openedId = null;
    await refreshState();

    if (wasCurrent && !currentAppId) {
        const remaining = Array.from(openApps);
        if (remaining.length) {
            requestOpen(remaining[remaining.length - 1]);
        } else if (config.lastApp === id) {
            config.lastApp = null;
            saveConfig();
        }
    }
}

async function removeApp(id) {
    await closeApp(id);
    const app = config.apps.find(a => a.id === id);
    if (!app) return;
    app.slot = null;
    normalizeSlots();
    saveConfig();
    render(true);
}

function restoreApp(id) {
    const app = config.apps.find(a => a.id === id);
    if (!app) return;
    app.slot = orderedApps().length;
    saveConfig();
    render(true);
}

window.browserAPI.onWebviewVisibilityChanged(() => refreshState());
window.browserAPI.onSiteChanged(() => refreshState());
window.browserAPI.onAppLoading((appId, isLoading) => {
    if (isLoading) {
        const site = sites.find(s => s.id === appId);
        loadingIndicator.style.setProperty('--theme', (site && site.themeColor) || 'rgba(147, 51, 234, 0.9)');
    }
    loadingIndicator.classList.toggle('hidden', !isLoading);
});
window.browserAPI.onAppFullscreenChange(isFullscreen => {
    document.body.classList.toggle('fullscreen', isFullscreen);
});

// ---------------------------------------------------------------------------
// Drag & drop reordering (insert semantics with a drop indicator)
// ---------------------------------------------------------------------------
let dragId = null;
let dropIndex = null;

function draggableItems() {
    return Array.from(list.querySelectorAll('.sidebar-item:not(.vacant)'));
}

function hideDropIndicator() {
    dropIndicator.classList.remove('visible');
    dropIndex = null;
}

function updateDropIndex(clientY) {
    const items = draggableItems();
    if (!items.length) return hideDropIndicator();

    let index = 0;
    items.forEach(el => {
        const r = el.getBoundingClientRect();
        if (clientY > r.top + r.height / 2) index++;
    });

    const from = items.findIndex(el => el.dataset.id === dragId);
    // Dropping right before or right after itself is a no-op
    if (index === from || index === from + 1) return hideDropIndicator();

    dropIndex = index;
    const listRect = list.getBoundingClientRect();
    const gap = 7; // half of --item-gap
    const y = index < items.length
        ? items[index].getBoundingClientRect().top - gap
        : items[items.length - 1].getBoundingClientRect().bottom + gap;
    dropIndicator.style.top = `${y - listRect.top + list.scrollTop - 1.5}px`;
    dropIndicator.classList.add('visible');
}

function autoScroll(clientY) {
    const r = list.getBoundingClientRect();
    const edge = 36;
    if (clientY < r.top + edge) list.scrollTop -= 8;
    else if (clientY > r.bottom - edge) list.scrollTop += 8;
}

function endDrag() {
    list.querySelectorAll('.dragging').forEach(el => el.classList.remove('dragging'));
    sidebar.classList.remove('reordering');
    hideDropIndicator();
    dragId = null;
}

list.addEventListener('dragstart', e => {
    const item = e.target.closest && e.target.closest('.sidebar-item');
    if (!item || item.classList.contains('vacant')) {
        e.preventDefault();
        return;
    }
    dragId = item.dataset.id;
    sidebar.classList.add('reordering');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', dragId);
    e.dataTransfer.setDragImage(item.querySelector('.sidebar-icon'), 22, 22);
    // Apply after the drag image snapshot is taken
    setTimeout(() => item.classList.add('dragging'), 0);
    closeMenu();
});

list.addEventListener('dragend', endDrag);

// Whole sidebar is a drop surface (avoids the "not allowed" cursor over gaps)
sidebar.addEventListener('dragover', e => {
    if (!dragId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    autoScroll(e.clientY);
    updateDropIndex(e.clientY);
});

sidebar.addEventListener('dragleave', e => {
    if (dragId && !sidebar.contains(e.relatedTarget)) hideDropIndicator();
});

sidebar.addEventListener('drop', e => {
    if (!dragId) return;
    e.preventDefault();

    const to = dropIndex;
    const id = dragId;
    endDrag();
    if (to === null) return;

    const ids = orderedApps().map(a => a.id);
    const from = ids.indexOf(id);
    if (from === -1) return;
    ids.splice(from, 1);
    ids.splice(to > from ? to - 1 : to, 0, id);
    ids.forEach((appId, i) => { config.apps.find(a => a.id === appId).slot = i; });

    saveConfig();
    render(true);
});

// Never let stray drops (files, text) navigate the UI window
document.addEventListener('dragover', e => e.preventDefault());
document.addEventListener('drop', e => e.preventDefault());

// ---------------------------------------------------------------------------
// Restore ("+") menu
// ---------------------------------------------------------------------------
let menuEl = null;
let menuPlus = null;
let dialogEl = null;

// Generic popup menu. rows: [{ label, iconUrl?, danger?, onClick }]
async function showMenu(rect, rows, plusIcon) {
    await closeMenu();

    const menu = document.createElement('div');
    menu.className = 'restore-menu';
    rows.forEach(rowDef => {
        const row = document.createElement('div');
        row.className = 'restore-menu-item' + (rowDef.danger ? ' danger' : '');
        if (rowDef.iconUrl) {
            const img = document.createElement('img');
            img.src = rowDef.iconUrl;
            img.alt = '';
            img.className = 'restore-menu-icon';
            row.appendChild(img);
        }
        const name = document.createElement('span');
        name.className = 'restore-menu-name';
        name.textContent = rowDef.label;
        row.appendChild(name);
        row.addEventListener('click', async () => {
            await closeMenu();
            rowDef.onClick();
        });
        menu.appendChild(row);
    });

    if (config.sidebarSide === 'right') {
        menu.style.right = `${window.innerWidth - rect.left + 10}px`;
    } else {
        menu.style.left = `${rect.right + 10}px`;
    }
    menu.style.top = `${Math.max(8, rect.top)}px`;
    document.body.appendChild(menu);
    menuEl = menu;
    menuPlus = plusIcon || null;
    if (menuPlus) menuPlus.classList.add('rotated');

    // Site views live on a native layer above the DOM, so hide the current one while the menu is open
    await window.browserAPI.setWebviewVisible(false);

    // Keep the menu on screen
    const mr = menu.getBoundingClientRect();
    if (mr.bottom > window.innerHeight - 8) {
        menu.style.top = `${Math.max(8, window.innerHeight - mr.height - 8)}px`;
    }
}

function openMenu(anchor) {
    const hidden = hiddenApps().map(a => sites.find(s => s.id === a.id)).filter(Boolean);
    if (!hidden.length) return;
    showMenu(
        anchor.getBoundingClientRect(),
        hidden.map(site => ({ label: site.name, iconUrl: site.iconUrl, onClick: () => restoreApp(site.id) })),
        anchor.querySelector('.plus-icon')
    );
}

// Right-click menu for an app
function openAppMenu(item, site) {
    const rows = [{ label: 'Edit URL\u2026', onClick: () => editUrlDialog(site) }];
    if (site.url !== site.defaultUrl) {
        rows.push({ label: 'Reset URL to default', onClick: () => applySiteUrl(site, null) });
    }
    if (openApps.has(site.id)) {
        rows.push({ label: 'Close app', onClick: () => closeApp(site.id) });
    }
    rows.push({ label: 'Remove from sidebar', danger: true, onClick: () => removeApp(site.id) });
    showMenu(item.getBoundingClientRect(), rows);
}

// ---------------------------------------------------------------------------
// Edit URL
// ---------------------------------------------------------------------------
async function applySiteUrl(site, url) {
    const wasCurrent = site.id === currentAppId;
    const result = await window.browserAPI.setSiteUrl(site.id, url);
    if (!result || !result.success) return result || { success: false, error: 'Failed' };
    site.url = result.url;
    openApps.delete(site.id);
    if (openedId === site.id) openedId = null;
    await refreshState();
    // The old view was closed so it reloads at the new address; reopen if it was on screen
    if (wasCurrent) requestOpen(site.id);
    return result;
}

function editUrlDialog(site) {
    const backdrop = document.createElement('div');
    backdrop.className = 'dialog-backdrop';

    const card = document.createElement('form');
    card.className = 'dialog-card';

    const title = document.createElement('div');
    title.className = 'dialog-title';
    title.textContent = `${site.name} address`;

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'dialog-input';
    input.value = site.url;
    input.spellcheck = false;
    input.placeholder = site.defaultUrl;

    const hint = document.createElement('div');
    hint.className = 'dialog-hint';
    hint.textContent = `Default: ${site.defaultUrl}`;

    const error = document.createElement('div');
    error.className = 'dialog-error';

    const buttons = document.createElement('div');
    buttons.className = 'dialog-buttons';
    const mk = (text, cls, type = 'button') => {
        const b = document.createElement('button');
        b.type = type;
        b.className = `dialog-btn ${cls}`;
        b.textContent = text;
        return b;
    };
    const resetBtn = mk('Reset', 'secondary');
    const cancelBtn = mk('Cancel', 'secondary');
    const saveBtn = mk('Save', 'primary', 'submit');
    resetBtn.disabled = site.url === site.defaultUrl;
    buttons.append(resetBtn, cancelBtn, saveBtn);

    card.append(title, input, hint, error, buttons);
    backdrop.appendChild(card);
    document.body.appendChild(backdrop);
    dialogEl = backdrop;

    const close = async () => {
        if (dialogEl !== backdrop) return;
        dialogEl = null;
        backdrop.remove();
        await window.browserAPI.setWebviewVisible(true);
    };
    backdrop.close = close;

    const submit = async (url) => {
        saveBtn.disabled = resetBtn.disabled = true;
        const result = await applySiteUrl(site, url);
        if (result.success) {
            await close();
        } else {
            error.textContent = result.error || 'Could not save';
            saveBtn.disabled = false;
            resetBtn.disabled = site.url === site.defaultUrl;
        }
    };

    card.addEventListener('submit', e => { e.preventDefault(); submit(input.value); });
    resetBtn.addEventListener('click', () => submit(null));
    cancelBtn.addEventListener('click', close);
    backdrop.addEventListener('mousedown', e => { if (e.target === backdrop) close(); });

    window.browserAPI.setWebviewVisible(false).then(() => { input.focus(); input.select(); });
}

async function closeMenu() {
    if (!menuEl) return;
    const menu = menuEl;
    menuEl = null;
    menu.remove();
    if (menuPlus) menuPlus.classList.remove('rotated');
    menuPlus = null;
    await window.browserAPI.setWebviewVisible(true);
}

document.addEventListener('mousedown', e => {
    if (!menuEl || menuEl.contains(e.target) || e.target.closest('.sidebar-item.vacant')) return;
    closeMenu();
});
document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (dialogEl) dialogEl.close();
    else closeMenu();
});
window.addEventListener('blur', () => closeMenu());

// ---------------------------------------------------------------------------
// Initialisation
// ---------------------------------------------------------------------------
async function initialize() {
    sites = await window.browserAPI.getSites();
    const saved = await window.browserAPI.getUserConfig();

    let changed = false;
    config = {
        apps: Array.isArray(saved && saved.apps) ? saved.apps.map(a => ({ id: a.id, slot: a.slot })) : [],
        lastApp: (saved && saved.lastApp) || null,
        sidebarSide: (saved && saved.sidebarSide === 'right') ? 'right' : 'left'
    };
    applySidebarSideImmediate(config.sidebarSide);

    // Drop apps that no longer exist in sites.json
    const known = new Set(sites.map(s => s.id));
    const before = config.apps.length;
    config.apps = config.apps.filter(a => known.has(a.id));
    if (config.apps.length !== before) changed = true;

    // New apps default to hidden (available via "+")
    sites.forEach(site => {
        if (!config.apps.some(a => a.id === site.id)) {
            config.apps.push({ id: site.id, slot: null });
            changed = true;
        }
    });

    // Keep slots contiguous 0..n-1
    const slotsBefore = JSON.stringify(config.apps.map(a => a.slot));
    normalizeSlots();
    if (JSON.stringify(config.apps.map(a => a.slot)) !== slotsBefore) changed = true;

    if (changed) saveConfig();

    render();
    await refreshState();

    // Reopen the app that was active last session
    const last = config.apps.find(a => a.id === config.lastApp && a.slot !== null);
    if (!currentAppId && last) requestOpen(last.id);
}

initialize();
window.addEventListener('load', () => window.browserAPI.updateUIHeight());
