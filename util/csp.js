const sites = require('../sites');

// Hardening for site views: navigation guard, popup policy and permission policy.
// Each view is bound to exactly one site, and may only navigate within that site's host.

const ALLOWED_PERMISSIONS = new Set([
    'fullscreen',
    'clipboard-sanitized-write',
    'notifications',
    'media',
    'pointerLock',
    'speaker-selection'
]);

function parse(url) {
    try { return new URL(url); } catch (e) { return null; }
}

/**
 * Is `url` within the given site? (same host or a subdomain, with a safe protocol)
 * https is always required, except for sites that are themselves configured as http.
 */
function isUrlAllowedForSite(url, site) {
    if (!url || !site) return false;
    const target = parse(url);
    const base = parse(site.url);
    if (!target || !base) return false;

    if (target.protocol === 'https:') {
        // ok
    } else if (target.protocol === 'http:' && base.protocol === 'http:') {
        if (target.host !== base.host) return false;
    } else {
        return false;
    }

    return target.hostname === base.hostname || target.hostname.endsWith(`.${base.hostname}`);
}

/**
 * Check against any configured site (used for popups' own navigation guards fallback)
 */
function isUrlAllowed(url) {
    return sites.some(site => isUrlAllowedForSite(url, site));
}

function isWebProtocol(url) {
    const u = parse(url);
    return !!u && (u.protocol === 'https:' || u.protocol === 'http:');
}

/**
 * Restrict navigation, redirects and popups of a webContents to a single site
 */
function setupNavigationGuard(webContents, site) {
    const block = (event, url, what) => {
        console.warn(`Blocked ${what} to unauthorized URL: ${url}`);
        event.preventDefault();
    };

    // Top-level navigations and server redirects must stay on the site
    webContents.on('will-navigate', (event, url) => {
        if (!isUrlAllowedForSite(url, site)) block(event, url, 'navigation');
    });
    webContents.on('will-redirect', (event, url, isInPlace, isMainFrame) => {
        if (isMainFrame && !isUrlAllowedForSite(url, site)) block(event, url, 'redirect');
    });

    // Sub-frames (embeds, captchas) may load third-party content, but only over web protocols
    webContents.on('will-frame-navigate', (event) => {
        if (event.isMainFrame) return; // handled above
        if (!isWebProtocol(event.url)) block(event, event.url, 'frame navigation');
    });

    // Popups: same-site only, always sandboxed, no node/preload
    webContents.setWindowOpenHandler(({ url }) => {
        if (!isUrlAllowedForSite(url, site)) {
            console.warn(`Blocked window.open to unauthorized URL: ${url}`);
            return { action: 'deny' };
        }
        return {
            action: 'allow',
            overrideBrowserWindowOptions: {
                webPreferences: {
                    sandbox: true,
                    contextIsolation: true,
                    nodeIntegration: false,
                    webviewTag: false,
                    preload: undefined
                }
            }
        };
    });

    // Apply the same guard to popup windows that were created
    webContents.on('did-create-window', (win) => {
        setupNavigationGuard(win.webContents, site);
    });

    // Block webview tags
    webContents.on('will-attach-webview', (event) => event.preventDefault());
}

/**
 * Deny permissions by default; allow a safe set only for the site's own origin.
 * Applied to the site's session (partition).
 */
function setupPermissionHandlers(session, site) {
    const originOk = (origin) => isUrlAllowedForSite(origin, site);

    session.setPermissionRequestHandler((webContents, permission, callback, details) => {
        const url = details && details.requestingUrl;
        callback(ALLOWED_PERMISSIONS.has(permission) && originOk(url));
    });

    session.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
        return ALLOWED_PERMISSIONS.has(permission) && originOk(requestingOrigin);
    });

    // Screen capture / device pickers are not offered
    session.setDevicePermissionHandler(() => false);
}

module.exports = {
    isUrlAllowed,
    isUrlAllowedForSite,
    setupNavigationGuard,
    setupPermissionHandlers
};
