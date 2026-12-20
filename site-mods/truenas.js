// TrueNAS mod — makes backgrounds transparent via theme CSS variables and Angular Material shell selectors (pure CSS, zero JS)
module.exports = {
    id: 'truenas',

    css: `
        :root,
        html,
        body {
            --bg1: transparent !important;
            --bg2: rgba(18, 18, 24, 0.45) !important;
            --alt-bg1: transparent !important;
            --alt-bg2: rgba(18, 18, 24, 0.35) !important;
            --topbar-bg: transparent !important;
            --sidenav-bg: transparent !important;
            --tn-bg1: transparent !important;
            --tn-bg2: rgba(18, 18, 24, 0.45) !important;
            --tn-alt-bg1: transparent !important;
            --tn-alt-bg2: rgba(18, 18, 24, 0.35) !important;
            --mat-sidenav-container-background-color: transparent !important;
            --mat-sidenav-content-background-color: transparent !important;
            --mat-toolbar-container-background-color: transparent !important;
            --mat-card-elevated-container-color: rgba(18, 18, 24, 0.45) !important;
            --mat-card-outlined-container-color: rgba(18, 18, 24, 0.45) !important;
        }

        html,
        body,
        app-root,
        ix-root,
        ix-admin-layout,
        ix-auth-layout,
        ix-layout,
        ix-navigation,
        ix-topbar,
        .app-admin-container,
        mat-sidenav-container,
        .mat-drawer-container,
        mat-sidenav-content,
        .mat-drawer-content,
        mat-sidenav,
        .mat-drawer,
        .sidenav-container,
        .sidebar-panel,
        .rightside-content-hold,
        .fn-maincontent,
        mat-toolbar,
        .topbar,
        .topbar-container {
            background: transparent !important;
            background-color: transparent !important;
            background-image: none !important;
        }

        /* Keep cards slightly translucent without stacking blur layers */
        mat-card,
        .mat-mdc-card,
        ix-widget {
            background-color: rgba(18, 18, 24, 0.45) !important;
            box-shadow: none !important;
        }

        /* Keep dialogs, slide-in panels, menus, and popovers readable */
        .mat-mdc-dialog-surface,
        .mat-mdc-menu-panel,
        .mat-mdc-select-panel,
        .mat-mdc-autocomplete-panel,
        .mat-mdc-snack-bar-container,
        .cdk-overlay-pane .mat-drawer,
        ix-chained-slidein,
        ix-slide-in-panel,
        .ix-modal {
            background: rgba(24, 24, 30, 0.92) !important;
        }
    `,
};
