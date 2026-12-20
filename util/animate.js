// Native compositor-level view glide animation.
// Operates strictly on WebContentsView y-position (keeping width & height constant)
// so it never blocks on the site's JS thread, never triggers layout/reflow, and
// shows the incoming view on the very first VSync.

const GLIDE_DURATION_MS = 110;
const GLIDE_DISTANCE_PX = 14;
const SIDEBAR_GLIDE_DURATION_MS = 240;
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

// Smoothly glides a view's X coordinate from its current X into targetBounds.x
// while keeping width & height constant (zero layout/reflow on the web contents).
function glideViewX(view, targetBounds, durationMs = SIDEBAR_GLIDE_DURATION_MS) {
    if (!view || view.webContents.isDestroyed()) return () => {};

    const cur = view.getBounds();
    const startX = cur.x;
    const endX = targetBounds.x;
    const deltaX = endX - startX;

    if (deltaX === 0) {
        if (cur.y !== targetBounds.y || cur.width !== targetBounds.width || cur.height !== targetBounds.height) {
            view.setBounds(targetBounds);
        }
        return () => {};
    }

    const startTime = performance.now();
    let stopped = false;
    let timer = null;
    let lastX = startX;

    const applyX = (x) => {
        if (stopped || view.webContents.isDestroyed()) return;
        try {
            view.setBounds({
                x,
                y: targetBounds.y,
                width: targetBounds.width,
                height: targetBounds.height
            });
        } catch (e) {
            stopped = true;
        }
    };

    const step = () => {
        if (stopped || view.webContents.isDestroyed()) return;
        const elapsed = performance.now() - startTime;
        const progress = Math.min(1, elapsed / durationMs);
        // Ease-in-out cubic: matches CSS cubic-bezier(0.65, 0, 0.35, 1)
        const eased = progress < 0.5
            ? 4 * progress * progress * progress
            : 1 - Math.pow(-2 * progress + 2, 3) / 2;
        const nextX = Math.round(startX + deltaX * eased);

        if (nextX !== lastX) {
            lastX = nextX;
            applyX(nextX);
        }

        if (progress < 1) {
            timer = setTimeout(step, TICK_MS);
        } else {
            stopped = true;
            if (lastX !== endX) applyX(endX);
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
    glideViewX,
    fadeSwitch: glideViewIn
};
