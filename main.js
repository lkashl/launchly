const { app, BrowserWindow, ipcMain, session, screen } = require('electron');
const { fadeSwitch } = require('./util/animate');
const { IPCSubscriptions } = require('./util/ipcHandler');
const { createView, updateViewBounds, getChromeUserAgent } = require('./util/view');
const sites = require('./sites');

const path = require('path');
const fs = require('fs');

app.setName('App pad');
if (process.platform === 'win32') {
    app.setAppUserModelId('com.kash.apppad');
}

const APP_ICON_PATH = path.join(__dirname, 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png');

// ---- Window state persistence (size, position, maximized) ----
const DEFAULT_BOUNDS = { width: 1768, height: 820 };
let saveStateTimer = null;

function windowStatePath() {
    return path.join(app.getPath('userData'), 'window-state.json');
}

function loadWindowState() {
    try {
        const s = JSON.parse(fs.readFileSync(windowStatePath(), 'utf8'));
        const bounds = { width: DEFAULT_BOUNDS.width, height: DEFAULT_BOUNDS.height };
        if (Number.isInteger(s.width) && Number.isInteger(s.height)) {
            bounds.width = Math.max(400, s.width);
            bounds.height = Math.max(400, s.height);
        }
        // Only restore position if it is still on a connected display
        if (Number.isInteger(s.x) && Number.isInteger(s.y)) {
            const visible = screen.getAllDisplays().some(d => {
                const a = d.workArea;
                return s.x + 100 > a.x && s.x < a.x + a.width - 100 && s.y >= a.y - 10 && s.y < a.y + a.height - 100;
            });
            if (visible) { bounds.x = s.x; bounds.y = s.y; }
        }
        return { bounds, maximized: !!s.maximized };
    } catch (e) {
        return { bounds: { ...DEFAULT_BOUNDS }, maximized: false };
    }
}

function saveWindowState() {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    try {
        const maximized = mainWindow.isMaximized();
        // getNormalBounds keeps the un-maximized size so it survives restarts
        const b = mainWindow.getNormalBounds();
        fs.writeFileSync(windowStatePath(), JSON.stringify({ ...b, maximized }), 'utf8');
    } catch (e) {
        console.error('Failed to save window state:', e);
    }
}

function scheduleSaveWindowState() {
    clearTimeout(saveStateTimer);
    saveStateTimer = setTimeout(saveWindowState, 400);
}

// Stores to be shared between render and main process
let mainWindow = null;
let overlayWindow = null;
let webviews = new Map();
let currentWebviewId = null;
let isFullscreen = false;
let sidebarSide = 'left';
let isQuitting = false;

// Create context object to share state and functions across modules, latest passed to IPC handler and view functions
const context = {
    get mainWindow() { return mainWindow; },
    set mainWindow(value) { mainWindow = value; },
    get webviews() { return webviews; },
    get currentWebviewId() { return currentWebviewId; },
    set currentWebviewId(value) { currentWebviewId = value; },
    get isFullscreen() { return isFullscreen; },
    set isFullscreen(value) { isFullscreen = value; },
    get sidebarSide() { return sidebarSide; },
    set sidebarSide(value) { sidebarSide = value === 'right' ? 'right' : 'left'; },
    createView: (url, siteId) => createView(url, siteId, mainWindow),
    animateAppSwitch: fadeSwitch
};

// Create the main electron window
function createWindow() {
    const saved = loadWindowState();
    const windowOptions = {
        ...saved.bounds,
        icon: APP_ICON_PATH,
        resizable: true,
        maximizable: true,
        fullscreenable: true,
        minimizable: true,
        movable: true,
        minWidth: 400,
        minHeight: 400,
        frame: false,
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            webSecurity: true,
            allowRunningInsecureContent: false,
            webviewTag: false,
            devTools: !app.isPackaged
        },
    };

    // Add platform-specific vibrancy/blur effects
    if (process.platform === 'win32') {
        windowOptions.transparent = false;
        windowOptions.backgroundMaterial = 'acrylic';
        windowOptions.backgroundColor = '#00000000';
    } else if (process.platform === 'darwin') {
        windowOptions.transparent = true;
        windowOptions.vibrancy = 'under-window';
        windowOptions.backgroundColor = '#00000000';
    } else {
        windowOptions.transparent = true;
        windowOptions.backgroundColor = '#00000000';
    }

    mainWindow = new BrowserWindow(windowOptions);
    if (saved.maximized) mainWindow.maximize();

    mainWindow.on('resize', scheduleSaveWindowState);
    mainWindow.on('move', scheduleSaveWindowState);
    mainWindow.on('close', () => { clearTimeout(saveStateTimer); saveWindowState(); });

    mainWindow.loadFile(path.join(__dirname, 'index.html'));

    // Log console messages from main window (development only)
    if (!app.isPackaged) {
        mainWindow.webContents.on('console-message', (event, level, message) => {
            console.log(`[Main Window] ${message}`);
        });
    }

    // Update view boundaries
    mainWindow.on('resize', () => updateViewBounds(mainWindow, webviews, currentWebviewId, isFullscreen, sidebarSide));

    mainWindow.on('maximize', () => updateViewBounds(mainWindow, webviews, currentWebviewId, isFullscreen, sidebarSide));

    mainWindow.on('unmaximize', () => updateViewBounds(mainWindow, webviews, currentWebviewId, isFullscreen, sidebarSide));

    // Keyboard shortcuts for main window DevTools (only active when app window is focused)
    mainWindow.webContents.on('before-input-event', (event, input) => {
        if (input.type !== 'keyDown') return;

        const isDevToolsKey = input.key === 'F12' ||
            ((input.control || input.meta) && input.shift && input.key === 'I');

        if (isDevToolsKey && !app.isPackaged) {
            mainWindow.webContents.toggleDevTools();
            event.preventDefault();
        }
    });

    // Clean up when window is closed
    mainWindow.on('closed', () => {
        // Remove all child views
        webviews.forEach((view, appId) => {
            try {
                if (mainWindow && mainWindow.contentView) {
                    mainWindow.contentView.removeChildView(view);
                }
                if (view && !view.webContents.isDestroyed()) {
                    view.webContents.destroy();
                }
            } catch (e) {
                console.error(`Error cleaning up view ${appId}:`, e);
            }
        });
        webviews.clear();
        mainWindow = null;
    });
}

// Only one instance, so persistent partitions are never opened concurrently
if (!app.requestSingleInstanceLock()) {
    app.quit();
} else {
    app.on('second-instance', () => {
        if (mainWindow) {
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.focus();
        }
    });
}

// Global hardening applied to every webContents ever created
app.on('web-contents-created', (event, contents) => {
    contents.on('will-attach-webview', (e) => e.preventDefault());
    // Safe default; site views replace this with their own same-site policy
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    // The local UI window must never navigate away from index.html
    contents.on('will-navigate', (e, url) => {
        if (mainWindow && contents === mainWindow.webContents && !url.startsWith('file://')) e.preventDefault();
    });
});

IPCSubscriptions(context)

app.whenReady()
    .then(() => {
        // Strip app/Electron tokens and reduce Chrome version globally before any views or popups open
        app.userAgentFallback = getChromeUserAgent();
        // Deny all permission requests on the default session (used by the local UI)
        session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => callback(false));
        session.defaultSession.setPermissionCheckHandler(() => false);
        createWindow();
    });

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', async (event) => {
    // Let the second quit attempt proceed after persistent storage has flushed.
    if (isQuitting) return;

    event.preventDefault();
    isQuitting = true;

    // Clean up all webviews before quitting
    webviews.forEach((view, appId) => {
        try {
            if (view && !view.webContents.isDestroyed()) {
                view.webContents.destroy();
            }
        } catch (e) {
            console.error(`Error destroying view ${appId}:`, e);
        }
    });
    webviews.clear();

    // Remove all IPC handlers
    ipcMain.removeAllListeners();

    // Persist cookies and web storage for every site's persistent partition.
    // Promise.allSettled ensures one failed partition cannot prevent shutdown.
    await Promise.allSettled(sites.map(async ({ id }) => {
        const siteSession = session.fromPartition(`persist:${id}`);
        siteSession.flushStorageData();
        await siteSession.cookies.flushStore();
    }));

    app.quit();
});

app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
