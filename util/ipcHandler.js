// The exposed context functions provided as an aggregate list
// This list is then refined down when exposed in preload hooks to provide narrower privilege levels depending on the context of the renderer (main UI vs site view)
// Every handler validates the sender: UI channels only accept the local UI frame, site channels only accept the main frame of the current site view.

const { ipcMain, app } = require('electron');
const { openApp, closeApp, updateViewBounds } = require('./view');
const sites = require('../sites');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const UI_URL = pathToFileURL(path.join(__dirname, '..', 'index.html')).href;

const DEFAULT_CONFIG = { apps: [] };
const MAX_CONFIG_BYTES = 64 * 1024;

// Validate and normalise config received from the renderer. Returns null if invalid.
function sanitizeConfig(config) {
    if (!config || typeof config !== 'object' || !Array.isArray(config.apps)) return null;
    if (config.apps.length > sites.length) return null;

    const knownIds = new Set(sites.map(s => s.id));
    const seen = new Set();
    const apps = [];
    for (const entry of config.apps) {
        if (!entry || typeof entry !== 'object') return null;
        if (typeof entry.id !== 'string' || !knownIds.has(entry.id) || seen.has(entry.id)) return null;
        const slot = entry.slot;
        if (slot !== null && !(Number.isInteger(slot) && slot >= 0 && slot < 1000)) return null;
        seen.add(entry.id);
        apps.push({ id: entry.id, slot });
    }
    return { apps };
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
    uiHandle('get-sites', () => {
        return sites.map(site => ({
            id: site.id,
            name: site.name,
            url: site.url,
            iconUrl: site.iconUrl,
            themeColor: site.themeColor
        }));
    });

    uiHandle('get-open-apps', () => ({
        openApps: Array.from(context.webviews.keys()),
        currentAppId: context.currentWebviewId
    }));

    uiHandle('webview-show', (event, appId) => {
        if (typeof appId !== 'string') return;
        const site = sites.find(s => s.id === appId);
        if (!site) return;
        // The URL always comes from the trusted site list, never from the renderer
        return openApp(site.id, site.url, context);
    });

    uiHandle('webview-close', (event, appId) => {
        if (typeof appId !== 'string') return;
        closeApp(appId, context);
    });

    // Fullscreen requests come from site views, only the visible one may change layout
    ipcMain.on('browserview-fullscreen-change', (event, fullscreenState) => {
        if (!isFromCurrentSite(event) || typeof fullscreenState !== 'boolean') return;
        context.isFullscreen = fullscreenState;

        updateViewBounds(context.mainWindow, context.webviews, context.currentWebviewId, context.isFullscreen);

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
        updateViewBounds(context.mainWindow, context.webviews, context.currentWebviewId, context.isFullscreen);
    });

    uiHandle('get-user-config', () => {
        try {
            let file = configPath;
            if (!fs.existsSync(file) && !app.isPackaged && fs.existsSync(legacyConfigPath)) file = legacyConfigPath;
            if (!fs.existsSync(file)) return DEFAULT_CONFIG;
            if (fs.statSync(file).size > MAX_CONFIG_BYTES) return DEFAULT_CONFIG;
            return sanitizeConfig(JSON.parse(fs.readFileSync(file, 'utf8'))) || DEFAULT_CONFIG;
        } catch (error) {
            console.error('Error reading user config:', error);
            return DEFAULT_CONFIG;
        }
    });

    uiHandle('save-user-config', (event, config) => {
        const clean = sanitizeConfig(config);
        if (!clean) return { success: false, error: 'Invalid config' };
        try {
            fs.mkdirSync(path.dirname(configPath), { recursive: true });
            fs.writeFileSync(configPath, JSON.stringify(clean, null, 2), 'utf8');
            return { success: true };
        } catch (error) {
            console.error('Error saving user config:', error);
            return { success: false, error: error.message };
        }
    });

    // Toggle BrowserView visibility so DOM menus can receive mouse events
    uiHandle('webview-set-visible', (event, visible) => {
        if (!context.mainWindow || !context.currentWebviewId) return;

        const view = context.webviews.get(context.currentWebviewId);
        if (!view || view.webContents.isDestroyed() || !context.mainWindow.contentView) return;

        try {
            if (visible) context.mainWindow.contentView.addChildView(view);
            else context.mainWindow.contentView.removeChildView(view);
        } catch (e) {
            // View might already be in the requested state
        }
    });
};

module.exports = {
    IPCSubscriptions
}
