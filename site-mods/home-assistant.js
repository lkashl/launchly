// Home Assistant mod — makes backgrounds transparent, including inside Shadow DOM
module.exports = {
    id: 'home-assistant',

    css: `
        /* Light DOM fallback — still useful for any non-shadow elements */
        hui-view-container,
        hui-view-background,
        #view {
            background: transparent !important;
            background-color: transparent !important;
        }
    `,

    getScript: (css) => {
        const SELECTORS = 'hui-view-container, hui-view-background, #view';

        /**
         * Apply transparent background to a single element.
         */
        function makeTransparent(el) {
            if (!el || el.nodeType !== 1) return;
            el.style.setProperty('background', 'transparent', 'important');
            el.style.setProperty('background-color', 'transparent', 'important');
        }

        /**
         * Recursively walk a root node (document or shadow root), applying
         * makeTransparent to any element matching our selectors.
         * Then descend into any child element that has its own shadow root.
         */
        function walkShadowRoot(root) {
            // 1) Query the current root for matches
            try {
                const matches = root.querySelectorAll(SELECTORS);
                matches.forEach(makeTransparent);
            } catch (_) {
                // Some nodes (e.g. text, comments in older browsers) throw on querySelectorAll
            }

            // 2) Walk all elements in this root looking for nested shadow roots
            const all = root.querySelectorAll('*');
            for (let i = 0; i < all.length; i++) {
                const el = all[i];
                if (el.shadowRoot) {
                    walkShadowRoot(el.shadowRoot);
                }
            }
        }

        /**
         * On DOM mutations we re-walk affected subtrees.  Walking the
         * full document is fast enough; worst-case we just walk it once
         * on every mutation batch, which is still far lighter than a
         * setInterval hammering every second.
         */
        function onMutation() {
            walkShadowRoot(document);
        }

        // --- Initial pass ---
        // Run after a microtask so Home Assistant's framework has time to
        // bootstrap its first shadow tree.
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', () => {
                queueMicrotask(onMutation);
            });
        } else {
            queueMicrotask(onMutation);
        }

        // --- Continuous watch ---
        const observer = new MutationObserver(onMutation);
        observer.observe(document.documentElement, {
            childList: true,
            subtree: true,
        });

        // Safety net: a few early passes within the first seconds to catch
        // any timing quirks where the shadow tree is built after initial load.
        [500, 1500, 3000, 6000].forEach((delay) => {
            setTimeout(() => walkShadowRoot(document), delay);
        });
    },
};