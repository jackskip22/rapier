// SPDX-License-Identifier: AGPL-3.0-only
export const PROJECT_PARTS = {
  android: ['app/src/main/assets/encoder.html', 'app/src/main/assets/encoder.mjs', 'prepare-assets.mjs', 'app/build.gradle.kts',
    'app/src/main/java/app/rapier/jxlexample/MainActivity.kt'],
  capacitor: ['save.mjs', 'prepare-assets.mjs'],
};

export function partitionPackageFiles(files, packedPaths, declared) {
  const packed = new Set(packedPaths), packageFiles = [], repositoryFiles = [];
  for (const file of files) {
    const project = Object.keys(PROJECT_PARTS).some(name => file.path.startsWith('examples/' + name + '/'));
    const named = declared.some(path => file.path === path || file.path.startsWith(path + '/'));
    const repositoryOnly = /^(?:\.github|integrations|jobs|bench|photos)\//.test(file.path) ||
      (project && !named && !packed.has(file.path));
    (repositoryOnly ? repositoryFiles : packageFiles).push(file);
  }
  return {packageFiles, repositoryFiles};
}
