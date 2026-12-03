'use strict';

/**
 * Runs on `npm install`.
 *
 * The published tarball carries prebuilt addons for the common platforms, so
 * installing there must not need a C++ toolchain or the CUPS headers. Compiling
 * is the fallback: no prebuild for this platform (an architecture we do not
 * publish, Alpine, or a checkout where `npm run prebuilds` never ran).
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const prebuilds = require('./prebuilds.cjs');

const root = path.resolve(__dirname, '..');

if (process.env.npm_config_build_from_source !== 'true' && prebuilds.files(root).length > 0) {
  process.exit(0);
}

/**
 * node-gyp is reachable in two ways and the order matters:
 *
 *  - a checkout resolves the devDependency, and that is the copy that knows the
 *    toolchain actually installed on the machine,
 *  - npm points npm_config_node_gyp at its own bundled copy while running
 *    lifecycle scripts, which is how a consumer without a devDependency gets
 *    one. That bundled copy is older than the devDependency, so it is only the
 *    fallback: node-gyp 11 cannot see Visual Studio 2026 and aborts with
 *    "unknown version \"undefined\" found at ... Visual Studio\\18\\Enterprise".
 * @returns {{command: string, args: string[], shell: boolean}}
 */
function nodeGyp() {
  try {
    return {
      command: process.execPath,
      args: [require.resolve('node-gyp/bin/node-gyp.js'), 'rebuild'],
      shell: false,
    };
  } catch (error) {
    // Not a checkout: fall through to whatever npm provides.
  }

  const bundled = process.env.npm_config_node_gyp;
  if (bundled && fs.existsSync(bundled)) {
    return { command: process.execPath, args: [bundled, 'rebuild'], shell: false };
  }
  return { command: 'node-gyp', args: ['rebuild'], shell: process.platform === 'win32' };
}

const gyp = nodeGyp();
const result = spawnSync(gyp.command, gyp.args, {
  cwd: root,
  stdio: 'inherit',
  shell: gyp.shell,
});

if (result.error) {
  throw result.error;
}
process.exit(result.status === null ? 1 : result.status);
