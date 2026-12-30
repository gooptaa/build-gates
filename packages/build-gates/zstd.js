// build-gates scan --forbid: reading .zst files (issue #132).
import { zstdDecompressSync } from 'node:zlib';

const FRAME = 0xFD2FB528;
const SKIPPABLE = 0x184D2A50;

/**
 * Where the frame at `start` ends, from its header and block sizes (RFC 8878,
 * section 3.1), and whether it holds data. Throws a RangeError if the bytes
 * end first.
 */
function readFrame(bytes, start) {
  const magic = bytes.readUInt32LE(start);
  let at = start + 4;
  if ((magic & 0xFFFFFFF0) >>> 0 === SKIPPABLE) return { end: at + 4 + bytes.readUInt32LE(at), data: false };
  if (magic !== FRAME) throw new RangeError('not a Zstandard frame');
  const descriptor = bytes.readUInt8(at);
  const singleSegment = (descriptor & 0x20) !== 0;
  const contentSize = [singleSegment ? 1 : 0, 2, 4, 8][descriptor >> 6];
  const dictionaryId = [0, 1, 2, 4][descriptor & 3];
  at += 1 + (singleSegment ? 0 : 1) + dictionaryId + contentSize;
  for (let last = false; !last;) {
    const header = bytes.readUIntLE(at, 3);
    last = (header & 1) === 1;
    // A run-length block (type 1) stores one byte, whatever size it expands to.
    at += 3 + (((header >> 1) & 3) === 1 ? 1 : header >> 3);
  }
  return { end: at + ((descriptor & 4) !== 0 ? 4 : 0), data: true };
}

/**
 * The content of every frame in `bytes`. Throws if any of it cannot be read:
 * on Node 22.18, `zstdDecompressSync` returns only the first frame of several
 * and what it has of a truncated one, without an error.
 */
export function decompressZstd(bytes) {
  const contents = [];
  let at = 0;
  do {
    const { end, data } = readFrame(bytes, at);
    if (end > bytes.length) throw new RangeError('truncated Zstandard frame');
    if (data) contents.push(zstdDecompressSync(bytes.subarray(at, end)));
    at = end;
  } while (at < bytes.length);
  return Buffer.concat(contents);
}
