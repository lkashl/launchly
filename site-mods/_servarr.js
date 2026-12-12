// Shared styling for Servarr apps (Sonarr, Radarr): translucent dark sidebar and top bar.
// Class names are CSS-module hashes (e.g. "PageSidebar-sidebar-3xYz"), so match on the stable prefix.
module.exports = `
    :root {
        --pageBackground: transparent !important;
        --sidebarBackgroundColor: rgba(8, 8, 14, 0.55) !important;
        --pageHeaderBackgroundColor: rgba(8, 8, 14, 0.55) !important;
        --toolbarBackgroundColor: rgba(8, 8, 14, 0.35) !important;
    }

    html, body, #root,
    [class*="Page-page"],
    [class*="PageContentBody-contentBody"],
    [class*="PageContent-content"] {
        background: transparent !important;
        background-color: transparent !important;
    }

    /* Top bar */
    [class*="PageHeader-header"] {
        background: rgba(8, 8, 14, 0.55) !important;
        backdrop-filter: blur(18px) saturate(1.2);
        -webkit-backdrop-filter: blur(18px) saturate(1.2);
        border-bottom: 1px solid rgba(255, 255, 255, 0.06);
        box-shadow: none !important;
    }

    /* Sidebar */
    [class*="PageSidebar-sidebar"],
    [class*="PageSidebar-sidebarContainer"] {
        background: rgba(8, 8, 14, 0.55) !important;
        backdrop-filter: blur(18px) saturate(1.2);
        -webkit-backdrop-filter: blur(18px) saturate(1.2);
        border-right: 1px solid rgba(255, 255, 255, 0.06);
        box-shadow: none !important;
    }

    /* Toolbar under the header */
    [class*="PageToolbar-toolbar"] {
        background: rgba(8, 8, 14, 0.35) !important;
        backdrop-filter: blur(14px);
        -webkit-backdrop-filter: blur(14px);
    }

    /* Sidebar rows keep their own highlight but no opaque fill */
    [class*="PageSidebarItem-item"],
    [class*="PageSidebar-sidebar"] [class*="Link-link"] {
        background-color: transparent;
    }
`;
