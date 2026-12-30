/**
 * Reading what a path is sitting on.
 *
 * Written against a real Windows run at 0.8.14 whose every repair reported
 *
 *     source volume  ? unknown
 *     output volume  ? unknown
 *
 * and which, five times in one session, wrote a film into the scratch folder
 * and then *copied* it — 14.2 seconds for 5.3 GB — to its final name in the
 * same directory. The two were one fault. `chooseScratch` refuses a scratch
 * folder on the destination's volume precisely so that copy never happens,
 * and the refusal is gated on two known device ids. Windows never had one, so
 * the refusal could not fire there and the report had nothing to print.
 *
 * `volumes.ts` says parsing lives here because this is where the tests are.
 * Until this file it was the only half of that true.
 */

import { describe, expect, it } from 'vitest'
import {
  kindOfDriveType,
  kindOfFilesystem,
  parseDf,
  volumeFromFacts
} from '@shared/plex/volumes.js'

describe('what Windows says a drive is', () => {
  it('calls a mapped network drive a network volume', () => {
    // The whole point: Z: and C: are indistinguishable as paths, and the
    // seedbox in the report is reached as a drive letter.
    expect(kindOfDriveType('remote')).toBe('network')
  })

  it('calls every kind of attached disk local', () => {
    for (const type of ['fixed', 'removable', 'ramdisk', 'cdrom']) {
      expect(kindOfDriveType(type)).toBe('local')
    }
  })

  it('says unknown rather than guessing', () => {
    expect(kindOfDriveType(undefined)).toBe('unknown')
    expect(kindOfDriveType('')).toBe('unknown')
    expect(kindOfDriveType('nonsense')).toBe('unknown')
  })
})

describe('parsing df', () => {
  it('takes the device and the mount point off the second line', () => {
    const output =
      'Filesystem 512-blocks      Used Available Capacity Mounted on\n' +
      '/dev/disk3s5 1942700360 103947912 876543210    11%    /System/Volumes/Data\n'
    expect(parseDf(output)).toEqual({
      filesystem: '/dev/disk3s5',
      mount: '/System/Volumes/Data'
    })
  })

  it('keeps a mount point that has spaces in it', () => {
    const output =
      'Filesystem 512-blocks Used Available Capacity Mounted on\n' +
      '//tim@nas/MEDIA 1000 100 900 10% /Volumes/My Big Disk\n'
    expect(parseDf(output).mount).toBe('/Volumes/My Big Disk')
  })

  it('answers nothing for output with no row to read', () => {
    expect(parseDf('')).toEqual({})
    expect(parseDf('Filesystem 512-blocks Used Available Capacity Mounted on\n')).toEqual({})
  })
})

describe('telling a network filesystem from a local one', () => {
  it('reads an SMB or NFS mount as network', () => {
    expect(kindOfFilesystem('//tim@nas/MEDIA')).toBe('network')
    expect(kindOfFilesystem('nas:/export/media')).toBe('network')
    expect(kindOfFilesystem('smbfs')).toBe('network')
  })

  it('reads a device node as local', () => {
    expect(kindOfFilesystem('/dev/disk3s5')).toBe('local')
  })

  it('says unknown when there is nothing to go on', () => {
    expect(kindOfFilesystem(undefined)).toBe('unknown')
    expect(kindOfFilesystem('map auto_home')).toBe('unknown')
  })
})

/*
 * The seam. A `device` the host finally knows is worth nothing until
 * something turns it into the `VolumeInfo` that `chooseScratch` compares —
 * and nothing did, which is why this reads the whole way through rather than
 * checking the parser in isolation.
 */
describe('turning a host’s raw answers into a volume', () => {
  it('reads the Windows answer, so the report stops saying “? unknown”', () => {
    const info = volumeFromFacts({
      device: 0x1234_5678,
      mount: 'C:\\',
      driveType: 'fixed',
      fsType: 'NTFS'
    })
    expect(info).toEqual({
      device: 0x1234_5678,
      filesystem: 'C:\\',
      mount: 'C:\\',
      kind: 'local',
      type: 'NTFS'
    })
  })

  it('knows the seedbox drive from the one the scratch folder is on', () => {
    const seedbox = volumeFromFacts({ device: 11, mount: 'Z:\\', driveType: 'remote', fsType: 'NTFS' })
    const local = volumeFromFacts({ device: 22, mount: 'C:\\', driveType: 'fixed', fsType: 'NTFS' })
    expect(seedbox.kind).toBe('network')
    expect(local.kind).toBe('local')
    // The comparison `chooseScratch` makes, and the one that could not be
    // made on Windows at all before the volume probe existed.
    expect(seedbox.device === local.device).toBe(false)
  })

  it('gives one volume one device id however the question is asked', () => {
    // Two paths on one volume resolve to one root, so they compare equal —
    // which is what turns the 14-second copy back into a rename.
    const a = volumeFromFacts({ device: 99, mount: 'C:\\', driveType: 'fixed' })
    const b = volumeFromFacts({ device: 99, mount: 'C:\\', driveType: 'fixed' })
    expect(a.device).toBe(b.device)
  })

  it('reads a UNC share as the network volume it is', () => {
    const info = volumeFromFacts({ device: 7, mount: '\\\\nas\\MEDIA\\', driveType: 'remote' })
    expect(info.kind).toBe('network')
    expect(info.mount).toBe('\\\\nas\\MEDIA\\')
  })

  it('still parses df where there is a df', () => {
    const info = volumeFromFacts({
      device: 16777232,
      df:
        'Filesystem 512-blocks Used Available Capacity Mounted on\n' +
        '//tim@10.0.0.10/MEDIA 1000 100 900 10% /Volumes/MEDIA\n',
      fsType: 'smbfs'
    })
    expect(info).toEqual({
      device: 16777232,
      filesystem: '//tim@10.0.0.10/MEDIA',
      mount: '/Volumes/MEDIA',
      kind: 'network',
      type: 'smbfs'
    })
  })

  it('answers unknown, not wrong, when the host could say nothing', () => {
    // A probe that fails has to leave `sameVolume` undefined rather than
    // claiming two paths match — the whole reason Windows reported `None`
    // instead of 0 in the first place.
    expect(volumeFromFacts({})).toEqual({
      device: undefined,
      filesystem: undefined,
      mount: undefined,
      kind: 'unknown',
      type: undefined
    })
  })
})
