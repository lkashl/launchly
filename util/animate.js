// Native compositor-level view glide animation.
// Operates strictly on WebContentsView y-position (keeping width & height constant)
// so it never blocks on the site's JS thread, never triggers layout/reflow, and
// shows the incoming view on the very first VSync.

const GLIDE_DURATION_MS = 110;
const GLIDE_DISTANCE_PX = 14;
const TICK_MS = 8;

// Smoothly glides a view's Y coordinate from a subtle directional offset into targetBounds.
// Returns a cancel() function that stops the animation immediately.
function glideViewIn(view, targetBounds, direction = 0) {
    if (!view || view.webContents.isDestroyed()) return () => {};

    const startOffset = direction === -1 ? -GLIDE_DISTANCE_PX : GLIDE_DISTANCE_PX;
    const startTime = performance.now();

    let stopped = false;
    let timer = null;

    const applyY = (offsetY) => {
        if (stopped || view.webContents.isDestroyed()) return;
        try {
            view.setBounds({
                x: targetBounds.x,
                y: targetBounds.y + offsetY,
                width: targetBounds.width,
                height: targetBounds.height
            });
        } catch (e) {
            stopped = true;
        }
    };

    // Frame 0: move onscreen immediately (already visible on the very next VSync)
    applyY(startOffset);

    let lastOffset = startOffset;
    const step = () => {
        if (stopped || view.webContents.isDestroyed()) return;
        const elapsed = performance.now() - startTime;
        const progress = Math.min(1, elapsed / GLIDE_DURATION_MS);
        // Ease-out cubic: brisk start, soft landing
        const eased = 1 - Math.pow(1 - progress, 3);
        const offset = Math.round(startOffset * (1 - eased));

        if (offset !== lastOffset) {
            lastOffset = offset;
            applyY(offset);
        }

        if (progress < 1) {
            timer = setTimeout(step, TICK_MS);
        } else {
            stopped = true;
            if (lastOffset !== 0) applyY(0);
        }
    };

    timer = setTimeout(step, TICK_MS);

    return () => {
        if (stopped) return;
        stopped = true;
        clearTimeout(timer);
    };
}

module.exports = {
    glideViewIn,
    fadeSwitch: glideViewIn
};
