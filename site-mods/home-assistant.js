// Home Assistant mod — makes backgrounds transparent via theme CSS variables
// and a single shared stylesheet attached to every open ShadowRoot (O(1) per element, no observers).
module.exports = {
    id: 'home-assistant',

    css: `
        /* Theme variables pierce into every Shadow DOM root automatically (zero runtime cost) */
        :root,
        html,
        body,
        home-assistant {
            --primary-background-color: transparent !important;
            --secondary-background-color: transparent !important;
            --lovelace-background: transparent !important;
            --material-background-color: transparent !important;
            --clear-background-color: transparent !important;
            --mdc-theme-background: transparent !important;
            --app-header-background-color: transparent !important;
            --app-header-edit-background-color: rgba(0, 0, 0, 0.35) !important;
            --sidebar-background-color: transparent !important;
            --ha-view-sections-background: transparent !important;
            --wa-color-surface-lowered: transparent !important;
            --ha-color-surface-lowered: transparent !important;
            --ha-card-background: rgba(18, 18, 24, 0.45) !important;
            --card-background-color: rgba(18, 18, 24, 0.45) !important;
            --ha-card-box-shadow: none !important;
            --ha-dialog-surface-background: rgba(24, 24, 30, 0.92) !important;
            --mdc-dialog-scrim-color: rgba(0, 0, 0, 0.55) !important;
        }

        html,
        body,
        home-assistant {
            background: transparent !important;
            background-color: transparent !important;
            background-image: none !important;
        }
    `,

    getScript: (css) => {
        if (window.__appPadHATransparent) return;
        window.__appPadHATransparent = true;

        const SHELL_SELECTORS = [
            'home-assistant',
            'home-assistant-main',
            'ha-drawer',
            'partial-panel-resolver',
            'ha-sidebar',
            'ha-panel-lovelace',
            'hui-root',
            'hui-view-container',
            'hui-view-background',
            'hui-view',
            'hui-sections-view',
            'hui-masonry-view',
            'hui-panel-view',
            'hui-sidebar-view',
            'app-header',
            'app-toolbar',
            'ha-top-app-bar-fixed',
            'ha-panel-config',
            'ha-panel-history',
            'ha-panel-logbook',
            'ha-panel-energy',
            'ha-panel-media-browser',
            'ha-panel-developer-tools',
            'ha-panel-calendar',
            'ha-panel-todo',
            'ha-panel-profile',
            'ha-panel-map',
            'ha-panel-custom',
            'ha-config-dashboard',
            'ha-config-section',
            'ha-config-core',
            'ha-tabs-subpage',
            'ha-tabs-subpage-data-table',
            'hass-subpage',
            'hass-tabs-subpage',
            'ha-authorize',
            'hass-authorize',
            '.mdc-drawer',
            '.mdc-drawer-app-content',
            '.mdc-top-app-bar',
            '.header',
            '.toolbar',
            '#view',
            '.view',
            '.view-container',
            'main',
        ].join(', ');

        const SHADOW_CSS = `
            ${SHELL_SELECTORS} {
                background: transparent !important;
                background-color: transparent !important;
                background-image: none !important;
            }
            ha-dialog,
            ha-more-info-dialog,
            mwc-dialog,
            wa-dialog {
                --mdc-theme-surface: rgba(24, 24, 30, 0.92);
                --ha-card-background: rgba(24, 24, 30, 0.92);
                --card-background-color: rgba(24, 24, 30, 0.92);
            }
        `;

        let shadowSheet = null;
        try {
            shadowSheet = new CSSStyleSheet();
            shadowSheet.replaceSync(SHADOW_CSS);
        } catch (_) {
            shadowSheet = null;
        }

        const styledRoots = new WeakSet();

        function applyShadowStyle(root) {
            if (!root || styledRoots.has(root)) return;
            styledRoots.add(root);
            if (shadowSheet && root.adoptedStyleSheets) {
                try {
                    if (!root.adoptedStyleSheets.includes(shadowSheet)) {
                        root.adoptedStyleSheets = [...root.adoptedStyleSheets, shadowSheet];
                    }
                    return;
                } catch (_) {
                    // Fall through to <style> fallback
                }
            }
            try {
                const style = document.createElement('style');
                style.setAttribute('data-app-pad-ha', '1');
                style.textContent = SHADOW_CSS;
                root.appendChild(style);
            } catch (_) {
                // Ignore immutable roots
            }
        }

        // Hook attachShadow first so every newly created open shadow root gets the shared sheet
        // on the next microtask (after Lit sets adoptedStyleSheets synchronously, before paint).
        const origAttachShadow = Element.prototype.attachShadow;
        Element.prototype.attachShadow = function (init) {
            const root = origAttachShadow.call(this, init);
            if (root && root.mode === 'open') {
                queueMicrotask(() => applyShadowStyle(root));
            }
            return root;
        };

        // Single pass to catch any shadow roots created before this script ran.
        function walkExisting(root) {
            if (root instanceof ShadowRoot) {
                applyShadowStyle(root);
            }
            let all;
            try {
                all = root.querySelectorAll('*');
            } catch (_) {
                return;
            }
            for (let i = 0; i < all.length; i++) {
                const sr = all[i].shadowRoot;
                if (sr) walkExisting(sr);
            }
        }

        walkExisting(document);
    },
};