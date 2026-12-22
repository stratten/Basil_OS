const fs = require('node:fs');
const path = require('node:path');

/**
 * electron-builder runs this once per architecture after it lays the app out and before it builds the packages.
 *
 * For the AppImage only (`package:linux:appimage` sets BASIL_LINUX_APPIMAGE_LAUNCHER), the Electron program is renamed `basil.bin` and `appimage-launcher.sh` takes the name `basil`. The Debian package is built in a separate run without the variable, so its `/opt/Basil/basil` stays the real program that its AppArmor profile names.
 */
module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== 'linux') return;
  if (process.env.BASIL_LINUX_APPIMAGE_LAUNCHER !== '1') return;

  const program = path.join(context.appOutDir, 'basil');
  const renamed = path.join(context.appOutDir, 'basil.bin');
  if (!fs.existsSync(program)) throw new Error(`afterPack: ${program} does not exist, so the launcher cannot be installed.`);
  if (fs.existsSync(renamed)) throw new Error(`afterPack: ${renamed} already exists; the output folder was not clean.`);

  fs.renameSync(program, renamed);
  fs.copyFileSync(path.join(__dirname, 'appimage-launcher.sh'), program);
  fs.chmodSync(program, 0o755);
};
