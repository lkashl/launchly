// The exposed context functions provided as an aggregate list
// This list is then refined down when exposed in preload hooks to provide narrower privilege levels depending on the context of the renderer (main UI vs site view)

const { ipcMain } = require('electron');
const { openApp, closeApp, updateViewBounds } = require('./view');
const sites = require('../sites');
const fs = require('fs');
const path = require('path');

const IPCSubscriptions = (context) => {
    const { mainWindow, webviews, createView, animateAppSwitch, currentWebviewId, isFullscreen } = context;

    // Expose site list to renderer (sanitized - no mods/functions)
    ipcMain.handle('get-sites', () => {
        // Return only safe data (no functions or module references)
        return sites.map(site => ({
            id: site.id,
            name: site.name,
            url: site.url,
            iconUrl: site.iconUrl,
            themeColor: site.themeColor
        }));
    });

    // Expose open apps state to renderer
    ipcMain.handle('get-open-apps', () => {
        return {
            openApps: Array.from(context.webviews.keys()),
            currentAppId: context.currentWebviewId
        };
    });

    ipcMain.handle('webview-show', (event, appId, url) => {
        openApp(appId, url, context);
    });

    ipcMain.handle('webview-close', (event, appId) => {
        closeApp(appId, context);
    });

    // Listen for fullscreen changes from BrowserViews and relay to main window
    ipcMain.on('browserview-fullscreen-change', (event, fullscreenState) => {
        context.isFullscreen = fullscreenState;

        // Update view bounds to expand when fullscreen
        updateViewBounds(context.mainWindow, context.webviews, context.currentWebviewId, context.isFullscreen);

        // Relay to main window for sidebar hiding
        if (context.mainWindow && context.mainWindow.webContents) context.mainWindow.webContents.send('app-fullscreen-change', fullscreenState);

    });

    ipcMain.handle('window-minimize', () => {
        if (context.mainWindow) context.mainWindow.minimize();
    });

    ipcMain.handle('window-toggle-maximize', () => {
        if (context.mainWindow) {
            if (context.mainWindow.isMaximized()) {
                context.mainWindow.unmaximize();
            } else {
                context.mainWindow.maximize();
            }
        }
    });

    ipcMain.handle('window-close', () => {
        if (context.mainWindow) context.mainWindow.close();
    });

    ipcMain.handle('ui-height', (event, height) => {
        updateViewBounds(context.mainWindow, context.webviews, context.currentWebviewId, context.isFullscreen);
    });

    // User configuration management
    const configPath = path.join(__dirname, '..', 'user-config.json');

    ipcMain.handle('get-user-config', () => {
        try {
            if (fs.existsSync(configPath)) {
                const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
                return config;
            }
            return { removedApps: [], appOrder: [] };
        } catch (error) {
            console.error('Error reading user config:', error);
            return { removedApps: [], appOrder: [] };
        }
    });

    ipcMain.handle('save-user-config', (event, config) => {
        try {
            fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
            return { success: true };
        } catch (error) {
            console.error('Error saving user config:', error);
            return { success: false, error: error.message };
        }
    });

    // Toggle BrowserView visibility so DOM menus can receive mouse events
    ipcMain.handle('webview-set-visible', (event, visible) => {
        if (!context.mainWindow || !context.currentWebviewId) return;

        const view = context.webviews.get(context.currentWebviewId);
        if (!view || view.webContents.isDestroyed()) return;

        if (visible) {
            // Restore the BrowserView
            if (context.mainWindow.contentView) {
                try {
                    context.mainWindow.contentView.addChildView(view);
                } catch (e) {
                    // View might already be added
                }
            }
        } else {
            // Temporarily remove the BrowserView so DOM elements can receive clicks
            if (context.mainWindow.contentView) {
                try {
                    context.mainWindow.contentView.removeChildView(view);
                } catch (e) {
                    // View might already be removed
                }
            }
        }
    });

}

module.exports = {
    IPCSubscriptions
}