// Gemini mod - makes backgrounds transparent
module.exports = {
    id: 'gemini',
    css: `
        /* Universal Gemini transparency - makes all backgrounds transparent */
        html, body {
            background: transparent !important;
            background-color: transparent !important;
            background-image: none !important;
        }

        /* All major containers, Angular Material wrappers, and Gemini layout elements */
        div, main, aside, section, nav, header, footer, article,
        mat-sidenav-container, mat-sidenav, mat-sidenav-content,
        bard-sidenav-container, bard-sidenav, bard-sidenav-content,
        chat-window, chat-window-content, input-container, input-area-v2 {
            background-color: transparent !important;
            background-image: none !important;
        }

        /* Target common Gemini / Material class patterns */
        [class*="bg-"], [class*="background"], [class*="container"],
        [class*="wrapper"], [class*="main"], [class*="sidebar"],
        [class*="sidenav"], [class*="chat"], [class*="conversation"],
        [class*="thread"], [class*="app"], [class*="layout"] {
            background: transparent !important;
            background-color: transparent !important;
            background-image: none !important;
        }

        /* Remove all box shadows for cleaner look */
        * {
            box-shadow: none !important;
        }

        /* Keep modals, menus, and popups semi-transparent for readability */
        [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"],
        .cdk-overlay-pane [class*="menu"], .mat-mdc-menu-panel, .mat-mdc-dialog-surface,
        [class*="modal"], [class*="Modal"], [class*="popover"], [class*="dropdown"] {
            background: rgba(30, 30, 30, 0.90) !important;
            backdrop-filter: blur(10px) !important;
        }

        /* Keep message bubbles slightly visible for better readability */
        [class*="message"], [class*="Message"], user-query, model-response {
            background: rgba(0, 0, 0, 0.15) !important;
        }

        /* Remove pseudo-element backgrounds */
        *::before, *::after {
            background: transparent !important;
            background-color: transparent !important;
            background-image: none !important;
        }
    `,
};
