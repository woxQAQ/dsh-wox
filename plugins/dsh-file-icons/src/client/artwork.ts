/**
 * Embedded 20x20 square file-icon artwork matching `@deepseek-ai/dsh-client-ui-primitives`
 * `CodeFileIcon` visual proportions (`rx="4"` tile inside `viewBox="0 0 20 20"`).
 */

import type { FileIconRule } from './registry.ts'

/** Placeholder replaced with one React-instance id before SVG insertion. */
export const ICON_INSTANCE_ID_TOKEN = '__DSH_FILE_ICON_INSTANCE__'

/**
 * Nix snowflake: six rotationally symmetric interlocking lambda arms in
 * NixOS blue (`#5277C3`) and sky blue (`#7EBAE4`) on an icy-blue tile.
 */
export const NIX_ICON_ARTWORK =
  '<rect x="1" y="1" width="18" height="18" rx="4" fill="#EEF4FB" stroke="#D5E3F3" stroke-width=".5"/>'
  + '<svg x="2.2" y="2.2" width="15.6" height="15.6" viewBox="0 0 128 128" preserveAspectRatio="xMidYMid meet">'
  + '<path fill="#5277C3" d="M58.3,47.5L103.5,47.5L111.0,34.6L91.3,34.6L101.1,17.6L86.2,17.6L76.3,34.6L65.7,34.6Z"/>'
  + '<path fill="#7EBAE4" d="M75.5,50.8L98.0,89.9L113.0,89.9L103.2,72.9L122.8,72.9L115.3,59.9L95.7,59.9L90.4,50.8Z"/>'
  + '<path fill="#5277C3" d="M81.2,67.3L58.6,106.4L66.1,119.3L75.9,102.3L85.7,119.3L93.2,106.4L83.4,89.3L88.7,80.2Z"/>'
  + '<path fill="#7EBAE4" d="M69.7,80.5L24.5,80.5L17.0,93.4L36.7,93.4L26.9,110.4L41.8,110.4L51.7,93.4L62.3,93.4Z"/>'
  + '<path fill="#5277C3" d="M52.5,77.2L30.0,38.1L15.0,38.1L24.8,55.1L5.2,55.1L12.7,68.1L32.3,68.1L37.6,77.2Z"/>'
  + '<path fill="#7EBAE4" d="M46.8,60.7L69.4,21.6L61.9,8.7L52.1,25.7L42.3,8.7L34.8,21.6L44.6,38.7L39.3,47.8Z"/>'
  + '</svg>'

/**
 * Justfile emblem: geometric robot head (the `just` command-runner mascot)
 * in warm terracotta (`#D95F1E`) on a soft sand-tinted tile.
 */
export const JUSTFILE_ICON_ARTWORK =
  '<rect x="1" y="1" width="18" height="18" rx="4" fill="#FEF3EC" stroke="#EED6C7" stroke-width=".5"/>'
  + '<g fill="#D95F1E" transform="translate(0 -.15)">'
  + '<circle cx="10" cy="4.2" r="1.15"/>'
  + '<rect x="9.35" y="4.9" width="1.3" height="2"/>'
  + '<rect x="3.4" y="9.1" width="1.35" height="3.2" rx=".65"/>'
  + '<rect x="15.25" y="9.1" width="1.35" height="3.2" rx=".65"/>'
  + '<path fill-rule="evenodd" d="M6.8 6.5h6.4a2.1 2.1 0 0 1 2.1 2.1v4.7a2.1 2.1 0 0 1-2.1 2.1H6.8a2.1 2.1 0 0 1-2.1-2.1V8.6a2.1 2.1 0 0 1 2.1-2.1Zm1.15 4.05a1.05 1.05 0 1 0 0-2.1 1.05 1.05 0 0 0 0 2.1Zm4.1 0a1.05 1.05 0 1 0 0-2.1 1.05 1.05 0 0 0 0 2.1ZM7.25 12.6a.65.65 0 0 0 0 1.3h5.5a.65.65 0 1 0 0-1.3h-5.5Z"/>'
  + '</g>'

export function createNixIconRule(matchFlakeLock: boolean): FileIconRule {
  return {
    id: 'nix',
    fileNames: matchFlakeLock ? ['flake.lock'] : [],
    extensions: ['nix'],
    linkKind: 'code',
    artwork: NIX_ICON_ARTWORK,
  }
}

export const JUSTFILE_ICON_RULE: FileIconRule = {
  id: 'just',
  fileNames: ['justfile', '.justfile'],
  suffixes: ['.justfile'],
  extensions: ['just'],
  linkKind: 'code',
  artwork: JUSTFILE_ICON_ARTWORK,
}
