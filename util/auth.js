// HTTP authentication (Basic/Digest/NTLM) for site views.
// Electron cancels auth challenges unless a 'login' handler answers them, which showed up as a bare
// "Unauthorized" page (e.g. Transmission). This shows a native-looking credentials prompt and can
// remember credentials, encrypted with the OS keychain via safeStorage.

const { BrowserWindow, ipcMain, safeStorage, app } = require('electron');
const path = require('path');
const fs = require('fs');
const { isUrlAllowedForSite } = require('./csp');

const dialogs = new Map();   // dialog webContents.id -> { info, resolve }
const pending = new Map();   // credential key -> Promise (collapses concurrent challenges into one prompt)

const credsPath = () => path.join(app.getPath('userData'), 'credentials.json');

function loadCreds() {
    try { return JSON.parse(fs.readFileSync(credsPath(), 'utf8')); } catch (e) { return {}; }
}

function writeCreds(all) {
    const tmp = `${credsPath()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(all), 'utf8');
    fs.renameSync(tmp, credsPath());
}

function getCred(key) {
    try {
        const enc = loadCreds()[key];
        if (!enc || !safeStorage.isEncryptionAvailable()) return null;
        return JSON.parse(safeStorage.decryptString(Buffer.from(enc, 'base64')));
    } catch (e) {
        return null;
    }
}

function saveCred(key, user, pass) {
    try {
        if (!safeStorage.isEncryptionAvailable()) return;
        const all = loadCreds();
        all[key] = safeStorage.encryptString(JSON.stringify({ user, pass })).toString('base64');
        writeCreds(all);
    } catch (e) {
        console.error('Failed to save credentials:', e);
    }
}

function forgetCred(key) {
    try {
        const all = loadCreds();
        if (key in all) { delete all[key]; writeCreds(all); }
    } catch (e) { /* ignore */ }
}

function promptCredentials(parent, info) {
    return new Promise(resolve => {
        const win = new BrowserWindow({
            parent: parent && !parent.isDestroyed() ? parent : undefined,
            modal: !!parent,
            width: 400,
            height: 330,
            resizable: false,
            minimizable: false,
            maximizable: false,
            fullscreenable: false,
            show: false,
            autoHideMenuBar: true,
            title: 'Sign in',
            icon: path.join(__dirname, '..', 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
            backgroundColor: '#14141f',
            webPreferences: {
                preload: path.join(__dirname, 'authPreload.js'),
                sandbox: true,
                contextIsolation: true,
                nodeIntegration: false,
                webviewTag: false,
                devTools: !app.isPackaged
            }
        });
        win.removeMenu();

        const id = win.webContents.id;
        dialogs.set(id, { info, resolve });
        win.on('closed', () => {
            const d = dialogs.get(id);
            if (d) { dialogs.delete(id); d.resolve(null); }
        });
        win.webContents.on('will-navigate', e => e.preventDefault());
        win.once('ready-to-show', () => win.show());
        win.loadFile(path.join(__dirname, '..', 'auth.html'));
    });
}

// Dialog IPC: only the dialog window that owns the request may answer it
ipcMain.handle('auth-init', e => {
    const d = dialogs.get(e.sender.id);
    return d ? d.info : null;
});

function finish(e, result) {
    const d = dialogs.get(e.sender.id);
    if (!d) return;
    dialogs.delete(e.sender.id);
    d.resolve(result);
    const win = BrowserWindow.fromWebContents(e.sender);
    if (win && !win.isDestroyed()) win.close();
}

ipcMain.on('auth-submit', (e, user, pass, remember) => {
    if (typeof user !== 'string' || typeof pass !== 'string') return;
    finish(e, { user, pass, remember: !!remember });
});
ipcMain.on('auth-cancel', e => finish(e, null));

/**
 * Answer HTTP auth challenges for a site's view.
 * @param webContents the site view's webContents
 * @param site        the site it belongs to (challenges from other hosts are refused)
 * @param getParent   () => parent BrowserWindow for the modal
 */
function setupAuth(webContents, site, getParent) {
    const tried = new Set();

    webContents.on('login', (event, details, authInfo, callback) => {
        event.preventDefault();

        // Only answer challenges from the site's own host
        if (!isUrlAllowedForSite(details.url, site)) return callback();

        const key = `${site.id}|${authInfo.host}:${authInfo.port}|${authInfo.realm}`;

        if (pending.has(key)) {
            pending.get(key).then(r => (r ? callback(r.user, r.pass) : callback()));
            return;
        }

        const task = (async () => {
            if (!tried.has(key)) {
                tried.add(key);
                const saved = getCred(key);
                if (saved) return saved;
            } else {
                forgetCred(key); // credentials we already sent were rejected
            }
            const result = await promptCredentials(getParent(), {
                site: site.name,
                host: `${authInfo.host}:${authInfo.port}`,
                realm: authInfo.realm || '',
                canRemember: safeStorage.isEncryptionAvailable()
            });
            if (result && result.remember) saveCred(key, result.user, result.pass);
            return result;
        })();

        pending.set(key, task);
        task.finally(() => pending.delete(key));
        task.then(r => (r ? callback(r.user, r.pass) : callback()), () => callback());
    });
}

module.exports = { setupAuth };
