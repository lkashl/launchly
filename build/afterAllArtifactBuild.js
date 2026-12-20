// electron-builder afterAllArtifactBuild hook: move dist/win-unpacked to dist/app-pad
const fs = require('fs');
const path = require('path');

exports.default = async function afterAllArtifactBuild(buildResult) {
    const winUnpackedDir = path.join(buildResult.outDir, 'win-unpacked');
    const targetDir = path.join(buildResult.outDir, 'app-pad');

    if (fs.existsSync(winUnpackedDir)) {
        fs.rmSync(targetDir, { recursive: true, force: true });
        fs.renameSync(winUnpackedDir, targetDir);
    }

    return [];
};
