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

// Shared OAuth / sign-in hosts permitted for navigation and popups from any site
const ALLOWED_AUTH_HOSTS = new Set([
    'accounts.google.com',
    'accounts.youtube.com',
    'myaccount.google.com',
    'consent.google.com',
    'gds.google.com',
    'oauth2.googleapis.com'
]);

function parse(url) {
    try { return new URL(url); } catch (e) { return null; }
}

/**
 * Is `url` an allowed third-party sign-in / OAuth page (HTTPS only)?
 */
function isAuthUrl(url) {
    const target = parse(url);
    if (!target || target.protocol !== 'https:') return false;
    return ALLOWED_AUTH_HOSTS.has(target.hostname);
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
    const isNavAllowed = (url) => isUrlAllowedForSite(url, site) || isAuthUrl(url);
    const block = (event, url, what) => {
        console.warn(`Blocked ${what} to unauthorized URL: ${url}`);
        event.preventDefault();
    };

    // Top-level navigations and server redirects must stay on the site or an allowed sign-in host
    webContents.on('will-navigate', (event, url) => {
        if (!isNavAllowed(url)) block(event, url, 'navigation');
    });
    webContents.on('will-redirect', (event, url, isInPlace, isMainFrame) => {
        if (isMainFrame && !isNavAllowed(url)) block(event, url, 'redirect');
    });

    // Sub-frames (embeds, captchas) may load third-party content, but only over web protocols
    webContents.on('will-frame-navigate', (event) => {
        if (event.isMainFrame) return; // handled above
        if (!isWebProtocol(event.url)) block(event, event.url, 'frame navigation');
    });

    // Popups: same-site or allowed sign-in hosts only, always sandboxed, no node/preload
    webContents.setWindowOpenHandler(({ url }) => {
        if (url !== 'about:blank' && !isNavAllowed(url)) {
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

    // Apply the same guard and Chrome user-agent to popup windows that were created
    webContents.on('did-create-window', (win) => {
        win.webContents.setUserAgent(webContents.getUserAgent());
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
    isAuthUrl,
    isUrlAllowed,
    isUrlAllowedForSite,
    setupNavigationGuard,
    setupPermissionHandlers
};
