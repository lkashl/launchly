// electron-builder afterPack hook: flip Electron fuses to harden the packaged binary
const path = require('path');
const { flipFuses, FuseVersion, FuseV1Options } = require('@electron/fuses');

exports.default = async function afterPack(context) {
    const { electronPlatformName, appOutDir, packager } = context;
    const exeName = {
        win32: `${packager.executableName || packager.appInfo.productFilename}.exe`,
        darwin: `${packager.appInfo.productFilename}.app`,
        linux: packager.executableName || packager.appInfo.productFilename
    }[electronPlatformName];

    await flipFuses(path.join(appOutDir, exeName), {
        version: FuseVersion.V1,
        resetAdHocDarwinSignature: electronPlatformName === 'darwin',
        [FuseV1Options.RunAsNode]: false,
        [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
        [FuseV1Options.EnableNodeCliInspectArguments]: false,
        [FuseV1Options.EnableCookieEncryption]: true,
        [FuseV1Options.OnlyLoadAppFromAsar]: true
    });
};
