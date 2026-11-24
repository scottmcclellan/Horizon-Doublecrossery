/**
 * DcCoreProbe: a tiny pure module (no 'meta/worlds' import) added through git.
 * Day-one check that Studio registers a git-added script in scripts/core/ and
 * returns its .assetmeta. Nothing imports this file yet; a later change will.
 */
export const DC_CORE_PROBE_VERSION = 1;

export function dcCoreProbeMessage(): string {
  return `core module loaded, version ${DC_CORE_PROBE_VERSION}`;
}
