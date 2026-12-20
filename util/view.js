const sites = require('../sites');
const path = require('path');
const { WebContentsView, Menu, app, session } = require('electron');
const { isAuthUrl, setupNavigationGuard, setupPermissionHandlers } = require('./csp');
const { setupAuth } = require('./auth');
const { glideViewIn, glideViewX } = require('./animate');

// DevTools only in development builds
const devToolsEnabled = !app.isPackaged;

// Inactive views are parked far offscreen (with identical width/height and visible=true)
// instead of calling setVisible(false). This prevents Chromium from evicting their GPU
// compositor surface or firing visibilitychange storms, making switching instant (<1 frame).
const PARK_X = 20000;
const SIDEBAR_WIDTH = 66; // keep in sync with --sidebar-width (64px) in styles.css plus its 2px edge

let switchSeq = 0;
let cancelActiveGlide = null;
let cancelPendingLoad = null;
let parkedResizeTimer = null;

function getActiveBounds(mainWindow, isFullscreen, sidebarSide = 'left') {
    const bounds = mainWindow.getBounds();
    return {
        x: isFullscreen ? 0 : (sidebarSide === 'right' ? 0 : SIDEBAR_WIDTH),
        y: 0,
        width: isFullscreen ? bounds.width : bounds.width - SIDEBAR_WIDTH,
        height: bounds.height
    };
}

function setBoundsIfChanged(view, rect) {
    if (!view || view.webContents.isDestroyed()) return;
    const cur = view.getBounds();
    if (cur.x === rect.x && cur.y === rect.y && cur.width === rect.width && cur.height === rect.height) {
        return;
    }
    view.setBounds(rect);
}

function parkView(view, activeBounds) {
    if (!view || view.webContents.isDestroyed()) return;
    setBoundsIfChanged(view, {
        x: PARK_X,
        y: 0,
        width: activeBounds.width,
        height: activeBounds.height
    });
}

function stopGlide() {
    if (!cancelActiveGlide) return;
    const cancel = cancelActiveGlide;
    cancelActiveGlide = null;
    cancel();
}

function bringToFront(mainWindow, view) {
    if (!mainWindow || !mainWindow.contentView || !view) return;
    const children = mainWindow.contentView.children;
    if (children[children.length - 1] !== view) {
        mainWindow.contentView.addChildView(view);
    }
}

function syncParkedBounds(mainWindow, webviews, currentWebviewId, isFullscreen, sidebarSide = 'left') {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const activeBounds = getActiveBounds(mainWindow, isFullscreen, sidebarSide);
    webviews.forEach((v, id) => {
        if (id !== currentWebviewId && v && !v.webContents.isDestroyed()) {
            parkView(v, activeBounds);
        }
    });
}

function updateViewBounds(mainWindow, webviews, currentWebviewId, isFullscreen, sidebarSide = 'left') {
    if (!mainWindow || mainWindow.isDestroyed()) return;

    stopGlide();
    const activeBounds = getActiveBounds(mainWindow, isFullscreen, sidebarSide);

    if (currentWebviewId) {
        const view = webviews.get(currentWebviewId);
        if (view && !view.webContents.isDestroyed()) {
            setBoundsIfChanged(view, activeBounds);
        }
    }

    // Keep parked views pre-sized to the new window dimensions once resizing settles
    clearTimeout(parkedResizeTimer);
    parkedResizeTimer = setTimeout(() => {
        syncParkedBounds(mainWindow, webviews, currentWebviewId, isFullscreen, sidebarSide);
    }, 150);
}

function animateSidebarSwitch(mainWindow, webviews, currentWebviewId, isFullscreen, sidebarSide = 'left') {
    if (!mainWindow || mainWindow.isDestroyed()) return;

    stopGlide();
    if (isFullscreen || !currentWebviewId) return;

    const view = webviews.get(currentWebviewId);
    if (!view || view.webContents.isDestroyed()) return;

    // Don't glide if the view is currently parked offscreen (e.g. while a menu/dialog is open)
    const cur = view.getBounds();
    if (cur.x >= PARK_X / 2) return;

    const targetBounds = getActiveBounds(mainWindow, isFullscreen, sidebarSide);
    cancelActiveGlide = glideViewX(view, targetBounds);
}

function setActiveViewVisible(mainWindow, webviews, currentWebviewId, isFullscreen, visible, sidebarSide = 'left') {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    stopGlide();
    const activeBounds = getActiveBounds(mainWindow, isFullscreen, sidebarSide);

    if (!visible) {
        webviews.forEach((v) => parkView(v, activeBounds));
        return;
    }

    if (!currentWebviewId) return;
    const view = webviews.get(currentWebviewId);
    if (!view || view.webContents.isDestroyed()) return;
    bringToFront(mainWindow, view);
    setBoundsIfChanged(view, activeBounds);
}

const DEV_CHROME_UA_FALLBACK = () => {
    const platform = process.platform === 'darwin'
        ? 'Macintosh; Intel Mac OS X 10_15_7'
        : process.platform === 'linux'
            ? 'X11; Linux x86_64'
            : 'Windows NT 10.0; Win64; x64';
    const chromeMajor = (process.versions.chrome || '').split('.')[0];
    const chromeVersion = chromeMajor ? `${chromeMajor}.0.0.0` : process.versions.chrome;
    return `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion} Safari/537.36`;
};

// Build a reduced Chrome User-Agent matching desktop Chrome (<major>.0.0.0) without app/Electron tokens.
function getChromeUserAgent() {
    const base = app.userAgentFallback || '';
    const chromeMajor = (process.versions.chrome || '').split('.')[0];
    const chromeVersion = chromeMajor ? `${chromeMajor}.0.0.0` : process.versions.chrome;

    if (base && /AppleWebKit\/\S+/.test(base) && /Chrome\/\S+/.test(base)) {
        return base
            .replace(/\s+Electron\/\S+/g, '')
            .replace(/\(KHTML, like Gecko\)\s+.*?\bChrome\/\S+/, `(KHTML, like Gecko) Chrome/${chromeVersion}`)
            .replace(/\s{2,}/g, ' ')
            .trim();
    }

    return DEV_CHROME_UA_FALLBACK();
}

// Create the site view
function createView(url, siteId, mainWindow) {
    const thisSite = sites.find(site => site.id === siteId);

    const webPreferences = {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
        devTools: devToolsEnabled,
        partition: `persist:${siteId}`,
        preload: path.join(__dirname, 'sitePreload.js'),
        offscreen: false
    };

    if (!thisSite) throw new Error('Site is not permitted')
    // Always load the configured URL, never a caller-supplied one
    url = thisSite.url;

    const chromeUserAgent = getChromeUserAgent();
    const siteSession = session.fromPartition(webPreferences.partition);
    siteSession.setUserAgent(chromeUserAgent);
    setupPermissionHandlers(siteSession, thisSite);

    const view = new WebContentsView({
        webPreferences: webPreferences,
    });

    // Set transparent background color on the view itself
    view.setBackgroundColor('rgba(0, 0, 0, 0)');

    // Disable background throttling to ensure transparency works properly
    view.webContents.setBackgroundThrottling(false);

    // Match the real embedded Chromium major version without app/Electron tokens
    view.webContents.setUserAgent(chromeUserAgent);

    // Set up navigation guards to restrict to allowed sites only
    setupNavigationGuard(view.webContents, thisSite);
    setupAuth(view.webContents, thisSite, () => mainWindow);

    // Inject base transparent CSS immediately to prevent white flash
    const baseTransparentCSS = `
        html, body {
            background: transparent !important;
            background-color: transparent !important;
        }
    `;

    // Early injection as soon as DOM starts loading
    view.webContents.on('did-start-loading', () => {
        if (!view.webContents.isDestroyed() && !isAuthUrl(view.webContents.getURL())) {
            view.webContents.insertCSS(baseTransparentCSS);
        }
    });

    const injectMods = () => {
        if (view.webContents.isDestroyed() || isAuthUrl(view.webContents.getURL())) return;
        const { mods } = thisSite

        // Inject base transparent CSS first
        view.webContents.insertCSS(baseTransparentCSS);

        // Inject CSS if present
        if (mods.css) view.webContents.insertCSS(mods.css);

        // Inject script if present
        if (mods.getScript) {
            let script = mods.getScript.toString();
            if (!script.startsWith('(css) =>')) return console.error('script signature incorrect ' + mods.id)
            script = `(${script})(${JSON.stringify(mods.css)})`;

            view.webContents.executeJavaScript(script, true);
        }
    };

    view.webContents.loadURL(url);
    view.webContents.on('did-finish-load', injectMods);
    view.webContents.on('did-frame-finish-load', injectMods);
    view.webContents.on('dom-ready', injectMods);
    view.webContents.on('did-navigate', injectMods);

    // Keyboard shortcuts for this site's DevTools (only active when this view has focus, not global)
    view.webContents.on('before-input-event', (event, input) => {
        if (input.type !== 'keyDown') return;

        const isDevToolsKey = input.key === 'F12' ||
            ((input.control || input.meta) && input.shift && input.key === 'I');

        if (devToolsEnabled && isDevToolsKey && !view.webContents.isDestroyed()) {
            view.webContents.toggleDevTools();
            event.preventDefault();
        }
    });

    view.webContents.on('context-menu', (event, params) => {
        if (!devToolsEnabled) return;
        const menu = Menu.buildFromTemplate([
            {
                label: 'Inspect Element',
                click: () => view.webContents.inspectElement(params.x, params.y),
            },
            {
                label: 'Reload',
                click: () => view.webContents.reload(),
            }
        ]);
        menu.popup({ window: mainWindow });
    });

    return { view };
}

async function openApp(appId, url, context, direction = 0) {
    const { mainWindow, webviews, isFullscreen } = context;

    if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.contentView) return;

    const isNew = !webviews.has(appId);
    const previousId = context.currentWebviewId;
    const previousView = previousId ? webviews.get(previousId) : null;
    const activeBounds = getActiveBounds(mainWindow, isFullscreen, context.sidebarSide);

    // Clicking the already-active open app is a no-op (just ensure positioned & focused)
    if (!isNew && previousId === appId && previousView && !previousView.webContents.isDestroyed()) {
        stopGlide();
        bringToFront(mainWindow, previousView);
        setBoundsIfChanged(previousView, activeBounds);
        previousView.webContents.focus();
        return;
    }

    const seq = ++switchSeq;

    // Abort any earlier new-app load wait so switching away from a loading app is instant
    if (cancelPendingLoad) {
        const abort = cancelPendingLoad;
        cancelPendingLoad = null;
        abort();
    }

    stopGlide();

    // Create webview if it doesn't exist; attach it parked offscreen with visible=true
    // so Chromium paints & rasterizes initial frames behind the loading spinner
    if (isNew) {
        const viewData = createView(url, appId, mainWindow);
        webviews.set(appId, viewData.view);
        mainWindow.contentView.addChildView(viewData.view);
        parkView(viewData.view, activeBounds);
    }

    const view = webviews.get(appId);
    context.currentWebviewId = appId;

    // Park the previous view offscreen immediately (keeps its GPU surface warm & opacity=1)
    if (previousView && previousView !== view && !previousView.webContents.isDestroyed()) {
        parkView(previousView, activeBounds);
    }

    if (isNew) {
        if (mainWindow?.webContents && !mainWindow.webContents.isDestroyed()) {
            mainWindow.webContents.send('app-loading', appId, true);
        }

        await waitForViewReady(view, 10000, (abortFn) => { cancelPendingLoad = abortFn; });
        cancelPendingLoad = null;

        // If user switched to another app while this one was loading, leave it parked warm in background
        if (seq !== switchSeq || context.currentWebviewId !== appId || !mainWindow || mainWindow.isDestroyed()) {
            return;
        }

        if (mainWindow?.webContents && !mainWindow.webContents.isDestroyed()) {
            mainWindow.webContents.send('app-loading', appId, false);
        }

        if (!view.webContents.isDestroyed()) {
            const latestBounds = getActiveBounds(mainWindow, context.isFullscreen, context.sidebarSide);
            bringToFront(mainWindow, view);
            cancelActiveGlide = glideViewIn(view, latestBounds, direction);
            view.webContents.focus();
        }
    } else {
        // Already open: surface is already GPU-warm & rasterized -> appears on the next VSync
        if (mainWindow?.webContents && !mainWindow.webContents.isDestroyed()) {
            mainWindow.webContents.send('app-loading', appId, false);
        }

        if (!view.webContents.isDestroyed()) {
            bringToFront(mainWindow, view);
            cancelActiveGlide = glideViewIn(view, activeBounds, direction);
            view.webContents.focus();
        }
    }

    // Notify main window about state change
    if (mainWindow?.webContents && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send('site-changed', appId);
    }
}


function toggleCurrentWebviewDevTools(mainWindow, currentWebviewId, webviews) {
    if (!mainWindow) {
        return;
    }

    // If no webview is open, toggle DevTools for the main window
    if (!app.isPackaged) {
        if (!currentWebviewId) {
            mainWindow.webContents.toggleDevTools();
            return;
        }
    } else {
        return;
    }

    const view = webviews.get(currentWebviewId);
    if (view && !view.webContents.isDestroyed()) {
        view.webContents.toggleDevTools();
    }
}

function closeApp(appId, context) {
    const { mainWindow, webviews } = context;

    if (!mainWindow) return;

    const view = webviews.get(appId);
    if (!view) return;

    if (context.currentWebviewId === appId) {
        stopGlide();
        context.currentWebviewId = null;
        if (cancelPendingLoad) {
            const abort = cancelPendingLoad;
            cancelPendingLoad = null;
            abort();
        }
    }

    // Always detach from contentView (all open views remain attached while parked)
    if (view && mainWindow.contentView) {
        try {
            mainWindow.contentView.removeChildView(view);
        } catch (e) {
            // View might already be removed
        }
    }

    // Remove all event listeners before destroying
    if (view && !view.webContents.isDestroyed()) {
        try {
            view.webContents.removeAllListeners();
            view.webContents.destroy();
        } catch (e) {
            console.error(`Error destroying view ${appId}:`, e);
        }
    }

    webviews.delete(appId);

    if (mainWindow?.webContents && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send('webview-visibility-changed', false, appId);
    }
}

// Wait for a view to be fully loaded and ready (cancellable if user switches away)
async function waitForViewReady(view, timeoutMs = 10000, registerCancel) {
    if (!view || view.webContents.isDestroyed()) return;

    // If already loaded, return immediately
    if (!view.webContents.isLoading()) {
        await new Promise(resolve => setTimeout(resolve, 60));
        return;
    }

    return new Promise((resolve) => {
        let done = false;
        let settleTimer = null;

        const finish = () => {
            if (done) return;
            done = true;
            clearTimeout(timeout);
            clearTimeout(settleTimer);
            if (!view.webContents.isDestroyed()) {
                view.webContents.removeListener('did-finish-load', onLoad);
            }
            resolve();
        };

        const timeout = setTimeout(finish, timeoutMs);

        const onLoad = () => {
            clearTimeout(timeout);
            // Give it a tiny moment to finish initial paint
            settleTimer = setTimeout(finish, 60);
        };

        if (registerCancel) registerCancel(finish);
        view.webContents.once('did-finish-load', onLoad);
    });
}

module.exports = {
    openApp,
    closeApp,
    toggleCurrentWebviewDevTools,
    waitForViewReady,
    createView,
    updateViewBounds,
    animateSidebarSwitch,
    setActiveViewVisible,
    getChromeUserAgent
}
