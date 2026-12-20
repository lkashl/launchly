// The exposed context functions provided as an aggregate list
// This list is then refined down when exposed in preload hooks to provide narrower privilege levels depending on the context of the renderer (main UI vs site view)
// Every handler validates the sender: UI channels only accept the local UI frame, site channels only accept the main frame of the current site view.

const { ipcMain, app } = require('electron');
const { openApp, closeApp, updateViewBounds, animateSidebarSwitch, setActiveViewVisible } = require('./view');
const sites = require('../sites');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const UI_URL = pathToFileURL(path.join(__dirname, '..', 'index.html')).href;

const DEFAULT_CONFIG = { apps: [], lastApp: null, urls: {}, sidebarSide: 'left' };
const MAX_CONFIG_BYTES = 64 * 1024;

// Normalise a user-entered URL. Returns the normalised href or null if unacceptable.
function validateSiteUrl(raw) {
    if (typeof raw !== 'string') return null;
    let text = raw.trim();
    if (!text || text.length > 2048) return null;
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `http://${text}`; // e.g. "192.168.0.46:8989"
    try {
        const u = new URL(text);
        if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
        if (!u.hostname || u.username || u.password) return null;
        return u.href;
    } catch (e) {
        return null;
    }
}

// Validate and normalise config. Lenient by design: unknown apps, duplicates and bad slots are
// dropped/repaired instead of rejecting the whole file, so one bad entry can never wipe the user's layout.
function sanitizeConfig(config) {
    if (!config || typeof config !== 'object' || !Array.isArray(config.apps)) return null;

    const knownIds = new Set(sites.map(s => s.id));
    const seen = new Set();
    const apps = [];
    for (const entry of config.apps) {
        if (!entry || typeof entry !== 'object') continue;
        if (typeof entry.id !== 'string' || !knownIds.has(entry.id) || seen.has(entry.id)) continue;
        const slot = Number.isInteger(entry.slot) && entry.slot >= 0 && entry.slot < 1000 ? entry.slot : null;
        seen.add(entry.id);
        apps.push({ id: entry.id, slot });
    }
    const lastApp = typeof config.lastApp === 'string' && knownIds.has(config.lastApp) ? config.lastApp : null;
    const urls = {};
    if (config.urls && typeof config.urls === 'object') {
        for (const id of Object.keys(config.urls)) {
            const url = knownIds.has(id) ? validateSiteUrl(config.urls[id]) : null;
            if (url) urls[id] = url;
        }
    }
    const sidebarSide = config.sidebarSide === 'right' ? 'right' : 'left';
    return { apps, lastApp, urls, sidebarSide };
}

const IPCSubscriptions = (context) => {
    // True only for messages from the top frame of the local UI window
    const isFromUI = (event) => {
        const win = context.mainWindow;
        if (!win || win.isDestroyed()) return false;
        if (event.sender !== win.webContents) return false;
        const frame = event.senderFrame;
        return !!frame && frame === win.webContents.mainFrame && frame.url.toLowerCase() === UI_URL.toLowerCase();
    };

    // True only for messages from the top frame of the currently displayed site view
    const isFromCurrentSite = (event) => {
        const view = context.webviews.get(context.currentWebviewId);
        if (!view || view.webContents.isDestroyed()) return false;
        return event.sender === view.webContents && event.senderFrame === view.webContents.mainFrame;
    };

    const guardHandle = (channel, check, fn) => {
        ipcMain.handle(channel, (event, ...args) => {
            if (!check(event)) {
                console.warn(`Rejected IPC '${channel}' from untrusted sender`);
                return undefined;
            }
            return fn(event, ...args);
        });
    };

    const uiHandle = (channel, fn) => guardHandle(channel, isFromUI, fn);

    // User config lives in the per-user data dir, never inside the app bundle
    const configPath = path.join(app.getPath('userData'), 'user-config.json');
    const legacyConfigPath = path.join(__dirname, '..', 'user-config.json');

    // Expose site list to renderer (sanitized - no mods/functions)

    // ---- Config persistence helpers ----
    const readConfig = () => {
        try {
            // One-time migration: fall back to the legacy in-repo config if no saved one exists yet
            let file = configPath;
            if (!fs.existsSync(file) && fs.existsSync(legacyConfigPath)) file = legacyConfigPath;
            if (!fs.existsSync(file)) return { ...DEFAULT_CONFIG, urls: {} };
            if (fs.statSync(file).size > MAX_CONFIG_BYTES) return { ...DEFAULT_CONFIG, urls: {} };
            return sanitizeConfig(JSON.parse(fs.readFileSync(file, 'utf8'))) || { ...DEFAULT_CONFIG, urls: {} };
        } catch (error) {
            console.error('Error reading user config:', error);
            return { ...DEFAULT_CONFIG, urls: {} };
        }
    };

    let writeChain = Promise.resolve();
    const writeConfig = (clean) => {
        const payload = JSON.stringify(clean, null, 2);
        const tmp = `${configPath}.tmp`;
        writeChain = writeChain
            .catch(() => {})
            .then(async () => {
                await fs.promises.mkdir(path.dirname(configPath), { recursive: true });
                // Atomic write: never leave a truncated config behind if the app dies mid-save
                await fs.promises.writeFile(tmp, payload, 'utf8');
                await fs.promises.rename(tmp, configPath);
            });
        return writeChain;
    };

    // Apply user URL overrides onto the live site list (navigation guard and views read site.url)
    let cachedUrls = {};
    const applyUrlOverrides = (urls) => {
        cachedUrls = { ...(urls || {}) };
        sites.forEach(site => {
            site.url = cachedUrls[site.id] || site.defaultUrl;
        });
    };
    const initialConfig = readConfig();
    applyUrlOverrides(initialConfig.urls);
    context.sidebarSide = initialConfig.sidebarSide;

    uiHandle('get-sites', () => {
        return sites.map(site => ({
            id: site.id,
            name: site.name,
            url: site.url,
            defaultUrl: site.defaultUrl,
            iconUrl: site.iconUrl,
            themeColor: site.themeColor
        }));
    });

    // Change (or reset, with null/empty) a site's URL. Closes the site's view so it reloads at the new address.
    uiHandle('set-site-url', async (event, appId, rawUrl) => {
        const site = typeof appId === 'string' && sites.find(s => s.id === appId);
        if (!site) return { success: false, error: 'Unknown app' };

        const reset = rawUrl === null || (typeof rawUrl === 'string' && rawUrl.trim() === '');
        const url = reset ? null : validateSiteUrl(rawUrl);
        if (!reset && !url) return { success: false, error: 'Enter a valid http:// or https:// address' };

        try {
            const current = readConfig();
            if (url && url !== site.defaultUrl) current.urls[site.id] = url;
            else delete current.urls[site.id];
            await writeConfig(current);
            applyUrlOverrides(current.urls);
        } catch (error) {
            console.error('Error saving URL:', error);
            return { success: false, error: error.message };
        }

        if (context.webviews.has(site.id)) closeApp(site.id, context);
        return { success: true, url: site.url, defaultUrl: site.defaultUrl };
    });

    uiHandle('get-open-apps', () => ({
        openApps: Array.from(context.webviews.keys()),
        currentAppId: context.currentWebviewId
    }));

    uiHandle('webview-show', (event, appId, direction) => {
        if (typeof appId !== 'string') return;
        const site = sites.find(s => s.id === appId);
        if (!site) return;
        const dir = direction === 1 ? 1 : direction === -1 ? -1 : 0;
        // The URL always comes from the trusted site list, never from the renderer.
        // openApp cancels any in-flight switch/load wait internally so switching is instant.
        return openApp(site.id, site.url, context, dir)
            .catch(err => console.error('openApp failed:', err));
    });

    uiHandle('webview-close', (event, appId) => {
        if (typeof appId !== 'string') return;
        closeApp(appId, context);
    });

    // Fullscreen requests come from site views, only the visible one may change layout
    ipcMain.on('browserview-fullscreen-change', (event, fullscreenState) => {
        if (!isFromCurrentSite(event) || typeof fullscreenState !== 'boolean') return;
        context.isFullscreen = fullscreenState;

        updateViewBounds(context.mainWindow, context.webviews, context.currentWebviewId, context.isFullscreen, context.sidebarSide);

        if (context.mainWindow && !context.mainWindow.isDestroyed()) {
            context.mainWindow.webContents.send('app-fullscreen-change', fullscreenState);
        }
    });

    uiHandle('window-minimize', () => {
        if (context.mainWindow) context.mainWindow.minimize();
    });

    uiHandle('window-toggle-maximize', () => {
        const win = context.mainWindow;
        if (!win) return;
        if (win.isMaximized()) win.unmaximize(); else win.maximize();
    });

    uiHandle('window-close', () => {
        if (context.mainWindow) context.mainWindow.close();
    });

    uiHandle('ui-height', () => {
        updateViewBounds(context.mainWindow, context.webviews, context.currentWebviewId, context.isFullscreen, context.sidebarSide);
    });

    uiHandle('sidebar-side-change', (event, side) => {
        const nextSide = side === 'right' ? 'right' : 'left';
        if (context.sidebarSide === nextSide) return { side: nextSide };
        context.sidebarSide = nextSide;
        animateSidebarSwitch(
            context.mainWindow,
            context.webviews,
            context.currentWebviewId,
            context.isFullscreen,
            context.sidebarSide
        );
        return { side: nextSide };
    });

    uiHandle('get-user-config', () => readConfig());

    uiHandle('save-user-config', async (event, config) => {
        const clean = sanitizeConfig(config);
        if (!clean) return { success: false, error: 'Invalid config' };
        try {
            // URL overrides are only changed through 'set-site-url'; keep the in-memory map
            // so switching apps never blocks the main process with synchronous disk I/O
            clean.urls = { ...cachedUrls };
            await writeConfig(clean);
            return { success: true };
        } catch (error) {
            console.error('Error saving user config:', error);
            return { success: false, error: error.message };
        }
    });

    // Park/unpark WebContentsView so DOM menus can receive mouse events without evicting GPU surfaces
    uiHandle('webview-set-visible', (event, visible) => {
        setActiveViewVisible(
            context.mainWindow,
            context.webviews,
            context.currentWebviewId,
            context.isFullscreen,
            !!visible,
            context.sidebarSide
        );
    });
};

module.exports = {
    IPCSubscriptions
}
