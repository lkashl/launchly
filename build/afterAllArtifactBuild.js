// electron-builder afterAllArtifactBuild hook: move dist/win-unpacked to dist/launchly
const fs = require('fs');
const path = require('path');

exports.default = async function afterAllArtifactBuild(buildResult) {
    const winUnpackedDir = path.join(buildResult.outDir, 'win-unpacked');
    const targetDir = path.join(buildResult.outDir, 'launchly');

    if (fs.existsSync(winUnpackedDir)) {
        fs.rmSync(targetDir, { recursive: true, force: true });
        fs.renameSync(winUnpackedDir, targetDir);
    }

    return [];
};
