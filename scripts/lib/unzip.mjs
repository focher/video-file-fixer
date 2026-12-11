/**
 * Reading a zip without asking the machine for a tool to do it.
 *
 * Extraction used to be `tar -xf`, falling back to `unzip`. Both are somebody
 * else's binary on somebody else's PATH, and on 2026-12-11 the Windows runner
 * stopped having either answer: the `tar` that Git Bash puts first is GNU tar,
 * which cannot read a zip, and `unzip` is not in that image at all. The
 * Windows build failed on `spawn unzip ENOENT` with nothing wrong in the
 * repository.
 *
 * So the zip is read here instead. Node already ships the only hard part —
 * `inflateRawSync` — and the rest is a handful of fixed-width records. No
 * process is spawned, so this behaves the same on every machine, which is the
 * whole point of pinning a checksummed archive in the first place.
 *
 * Deliberately small, and deliberately strict: it handles stored and deflated
 * entries in a single-disk archive under 4 GB, which describes every archive
 * this project pins, and refuses anything else loudly so the caller can fall
 * back rather than write a wrong file. Each entry's CRC is checked — the
 * archive's own checksum proves the download, and this proves the unpacking.
 */

import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { inflateRawSync } from 'node:zlib'

const END_OF_CENTRAL_DIRECTORY = 0x06054b50
const CENTRAL_FILE_HEADER = 0x02014b50
const LOCAL_FILE_HEADER = 0x04034b50

/** The marker that a field needs the zip64 record this does not read. */
const NEEDS_ZIP64 = 0xffffffff

const crcTable = (() => {
  const table = new Int32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c
  }
  return table
})()

function crc32(bytes) {
  let c = -1
  for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ -1) >>> 0
}

/** The end-of-central-directory record, searched for from the back. */
function endRecord(buffer) {
  // The record is 22 bytes plus a comment of at most 65535.
  const earliest = Math.max(0, buffer.length - 22 - 0xffff)
  for (let at = buffer.length - 22; at >= earliest; at--) {
    if (buffer.readUInt32LE(at) === END_OF_CENTRAL_DIRECTORY) return at
  }
  throw new Error('not a zip: no end-of-central-directory record')
}

/**
 * Where one entry's bytes start, which the central directory does not say.
 *
 * The local header repeats the name and the extra field at its own lengths —
 * not always the same lengths as the central one — so the data offset has to
 * be read from the local header rather than worked out from the central.
 */
function dataStart(buffer, localHeaderOffset) {
  if (buffer.readUInt32LE(localHeaderOffset) !== LOCAL_FILE_HEADER) {
    throw new Error('damaged zip: an entry does not begin with a local file header')
  }
  const nameLength = buffer.readUInt16LE(localHeaderOffset + 26)
  const extraLength = buffer.readUInt16LE(localHeaderOffset + 28)
  return localHeaderOffset + 30 + nameLength + extraLength
}

/**
 * A member's path inside `intoDir`, or nothing if it must not be written.
 *
 * An archive can name `../../etc/anything` or `C:\Windows\...` as happily as
 * `bin/ffmpeg.exe`. The pinned archives do not, and this is why that stays
 * true even if one is ever swapped for a tampered build that matches a
 * checksum somebody also changed.
 */
function safeTarget(intoDir, name) {
  const cleaned = name.replace(/\\/g, '/')
  if (cleaned.startsWith('/') || /^[A-Za-z]:/.test(cleaned)) return undefined
  if (cleaned.split('/').includes('..')) return undefined
  const full = resolve(intoDir, ...cleaned.split('/').filter(Boolean))
  const within = resolve(intoDir)
  if (full !== within && !full.startsWith(within + sep)) return undefined
  return full
}

/**
 * Unpack `buffer` into `intoDir`, and say how many files were written.
 *
 * Throws for anything it does not handle, so a caller can try another way.
 */
export async function unzipInto(buffer, intoDir) {
  const end = endRecord(buffer)
  const entries = buffer.readUInt16LE(end + 10)
  const directorySize = buffer.readUInt32LE(end + 12)
  const directoryAt = buffer.readUInt32LE(end + 16)
  if (entries === 0xffff || directoryAt === NEEDS_ZIP64 || directorySize === NEEDS_ZIP64) {
    throw new Error('zip64 archives are not handled here')
  }

  let at = directoryAt
  let written = 0
  for (let index = 0; index < entries; index++) {
    if (buffer.readUInt32LE(at) !== CENTRAL_FILE_HEADER) {
      throw new Error('damaged zip: the central directory does not line up')
    }
    const method = buffer.readUInt16LE(at + 10)
    const crc = buffer.readUInt32LE(at + 16)
    const compressedSize = buffer.readUInt32LE(at + 20)
    const uncompressedSize = buffer.readUInt32LE(at + 24)
    const nameLength = buffer.readUInt16LE(at + 28)
    const extraLength = buffer.readUInt16LE(at + 30)
    const commentLength = buffer.readUInt16LE(at + 32)
    const localHeaderOffset = buffer.readUInt32LE(at + 42)
    const name = buffer.toString('utf8', at + 46, at + 46 + nameLength)
    at += 46 + nameLength + extraLength + commentLength

    if (compressedSize === NEEDS_ZIP64 || uncompressedSize === NEEDS_ZIP64 || localHeaderOffset === NEEDS_ZIP64) {
      throw new Error(`zip64 entry is not handled here: ${name}`)
    }

    const target = safeTarget(intoDir, name)
    if (!target) throw new Error(`refusing to write an entry outside the folder: ${name}`)

    // A directory entry is a name ending in a slash, with nothing in it.
    if (name.endsWith('/')) {
      await mkdir(target, { recursive: true })
      continue
    }

    const start = dataStart(buffer, localHeaderOffset)
    const raw = buffer.subarray(start, start + compressedSize)
    let bytes
    if (method === 0) bytes = raw
    else if (method === 8) bytes = inflateRawSync(raw)
    else throw new Error(`unsupported compression method ${method} for ${name}`)

    if (bytes.length !== uncompressedSize) {
      throw new Error(`damaged zip: ${name} unpacked to the wrong size`)
    }
    if (crc32(bytes) !== crc) {
      throw new Error(`damaged zip: ${name} does not match its checksum`)
    }

    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, bytes)
    written++
  }
  return written
}

/** Only exported so the tests can build an archive and check it reads back. */
export const internals = { crc32, safeTarget, join }
