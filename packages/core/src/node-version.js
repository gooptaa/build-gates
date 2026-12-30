// No imports, and only syntax older Node releases parse: bin.js loads this to
// explain a failure on a Node that cannot load the rest.

/** The supported Node versions: the packages' `engines.node`, which a core test compares. */
export const supportedNode = '^22.18.0 || ^24.11.0 || ^26.13.0';

/** Whether a Node version satisfies `supportedNode`. */
export function isSupportedNode(version) {
  const [major, minor, patch] = version.replace(/^v/, '').split('.').map(part => parseInt(part, 10));
  return supportedNode.split(' || ').some(range => {
    const [wantedMajor, wantedMinor, wantedPatch] = range.slice(1).split('.').map(Number);
    return major === wantedMajor && (minor > wantedMinor || (minor === wantedMinor && patch >= wantedPatch));
  });
}

/** What to say after a failure when the running Node is not supported, else undefined. */
export function unsupportedNodeHint(version = process.versions.node) {
  if (isSupportedNode(version)) return undefined;
  return `This is Node ${version}, which Build Gates does not support. Use Node ${supportedNode}.`;
}
