'use strict';

/**
 * Locates the prebuilt addons that ship inside the published tarball.
 *
 * `npm run prebuilds` (prebuildify) writes one directory per platform and
 * architecture, e.g. `prebuilds/win32-x64/nodeprinting.node`. The file carries
 * no ABI tag because the addon is built against N-API, which is stable across
 * Node versions: one file serves every supported Node release.
 *
 * The only tag a file may carry is the libc one. We publish glibc builds for
 * Linux and none for musl, so an Alpine image has to ignore the prebuild and
 * compile from source: a glibc binary there fails to load with a message about
 * a missing shared library, which is impossible to act on.
 */

const fs = require('fs');
const path = require('path');

/** Directory prebuildify uses for this process. @param {string} root */
function directory(root) {
  return path.join(root, 'prebuilds', process.platform + '-' + process.arch);
}

/**
 * Whether this process runs on musl. Node does not expose the libc, and Alpine
 * is the case that bites: its images have no glibc at all.
 * @returns {boolean}
 */
function isMusl() {
  return process.platform === 'linux' && fs.existsSync('/etc/alpine-release');
}

/**
 * Ranks a file so that the most specific match is tried first: one built for
 * this exact ABI beats an untagged N-API one.
 * @param {string[]} tags
 * @returns {number}
 */
function rank(tags) {
  if (tags.includes('abi' + process.versions.modules)) {
    return 2;
  }
  return tags.some((tag) => tag.startsWith('abi')) ? 0 : 1;
}

/**
 * Prebuilt addons usable by this process, best candidate first. Empty when the
 * package was installed from a checkout that never ran `npm run prebuilds`.
 * @param {string} root package root
 * @returns {string[]} absolute paths
 */
function files(root) {
  let names;
  try {
    names = fs.readdirSync(directory(root));
  } catch (error) {
    return [];
  }

  const musl = isMusl();
  const abi = 'abi' + process.versions.modules;

  return names
    .filter((name) => name.endsWith('.node'))
    .map((name) => ({ name, tags: name.split('.').slice(0, -1) }))
    .filter((file) => {
      const libc = file.tags.find((tag) => tag === 'glibc' || tag === 'musl');
      if (libc !== undefined) {
        return libc === (musl ? 'musl' : 'glibc');
      }
      return !musl;
    })
    // A binary built for another ABI cannot be loaded at all, so it is not a
    // candidate: leaving it in would replace the actionable error below with a
    // loader failure.
    .filter((file) => {
      const abis = file.tags.filter((tag) => tag.startsWith('abi'));
      return abis.length === 0 || abis.includes(abi);
    })
    .sort((a, b) => rank(b.tags) - rank(a.tags))
    .map((file) => path.join(directory(root), file.name));
}

module.exports = { directory, files };
