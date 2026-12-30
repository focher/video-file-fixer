/**
 * Reading what a path is sitting on.
 *
 * Both shells get the same raw answers — a device id and the output of `df` —
 * and parse them here, where the parsing is tested. Only how those answers are
 * obtained differs between them.
 */

import type { VolumeInfo } from '../types.js'

/**
 * A filesystem that is not a local device.
 *
 * SMB mounts appear as `//user@host/share`, NFS as `host:/export`, and macOS
 * reports some as `afpfs`/`smbfs`. Anything that names a host is remote; a
 * device node under /dev is not.
 */
export function kindOfFilesystem(filesystem: string | undefined): VolumeInfo['kind'] {
  if (!filesystem) return 'unknown'
  if (filesystem.startsWith('//') || filesystem.startsWith('\\\\')) return 'network'
  if (/^[A-Za-z][\w.-]*:\//.test(filesystem)) return 'network'
  if (/^(smbfs|afpfs|nfs|cifs|webdav|ftp)/i.test(filesystem)) return 'network'
  if (filesystem.startsWith('/dev/')) return 'local'
  return 'unknown'
}

/**
 * Parse `df -P`, whose output is two lines: a header and the filesystem the
 * path is on. The mount point is the last field and the device the first;
 * everything between is sizes, which vary by platform and are not wanted here.
 */
export function parseDf(output: string): { filesystem?: string; mount?: string } {
  const lines = output.trim().split('\n')
  const row = lines[lines.length - 1]
  if (!row || lines.length < 2) return {}
  const fields = row.trim().split(/\s+/)
  if (fields.length < 2) return {}
  // The mount point may contain spaces ("/Volumes/My Disk"), so it is
  // everything after the five numeric columns rather than the last field.
  const mount = fields.slice(5).join(' ') || fields[fields.length - 1]
  return { filesystem: fields[0], mount }
}

/**
 * What Windows says a drive is, as a volume kind.
 *
 * `GetDriveTypeW` is the only thing on Windows that separates a mapped
 * network drive from a local disk: `Z:\\` and `C:\\` look identical as paths,
 * and the seedbox share this was written for is reached as a drive letter.
 * Guessing from the letter would be guessing.
 *
 * A removable drive is local in the sense this kind is asked about — whether
 * a move across it is a rename or a copy over a wire — so it is not given a
 * third answer it would have no use for.
 */
export function kindOfDriveType(driveType: string | undefined): VolumeInfo['kind'] {
  switch (driveType) {
    case 'remote':
      return 'network'
    case 'fixed':
    case 'removable':
    case 'ramdisk':
    case 'cdrom':
      return 'local'
    default:
      return 'unknown'
  }
}

/**
 * The raw answers a host gives about a volume, before they mean anything.
 *
 * Two shapes, one per platform, because the two platforms can answer at all
 * in different ways: everywhere with a `df` sends its output; Windows, which
 * has neither `df` nor a device number in file metadata, sends what
 * `GetVolumePathNameW` and its neighbours returned.
 */
export interface VolumeFacts {
  device?: number
  /** Raw `df -P` output. */
  df?: string
  /** macOS: the filesystem type from `diskutil`. Windows: from the volume. */
  fsType?: string
  /** Windows: the volume's root, in place of a `df` mount point. */
  mount?: string
  /** Windows: `fixed`, `remote`, `removable`, `cdrom` or `ramdisk`. */
  driveType?: string
}

/**
 * What a path is sitting on, from whichever answer the host could give.
 *
 * Here rather than in the bridge because this is parsing, and parsing lives
 * where the tests are. It is also the seam the Windows work had to reach: a
 * `device` the host finally knows is worth nothing until something turns it
 * into the `VolumeInfo` that `chooseScratch` compares.
 */
export function volumeFromFacts(facts: VolumeFacts): VolumeInfo {
  if (facts.mount) {
    return {
      device: facts.device,
      // The root stands in for the device node: it is what names the volume
      // on Windows, and what the report should print.
      filesystem: facts.mount,
      mount: facts.mount,
      kind: kindOfDriveType(facts.driveType),
      type: facts.fsType
    }
  }
  const { filesystem, mount } = facts.df ? parseDf(facts.df) : {}
  return {
    device: facts.device,
    filesystem,
    mount,
    kind: kindOfFilesystem(filesystem),
    type: facts.fsType
  }
}

