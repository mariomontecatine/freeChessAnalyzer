/**
 * Builds dist/free-chess-analyzer-<version>.zip containing exactly the files
 * Chrome needs, so dev tooling and repository noise never reach the upload.
 *
 * The ZIP container is written by hand on top of `node:zlib` to keep the
 * project dependency-free and the build portable (no `zip` binary required).
 */
import { deflateRawSync } from "node:zlib";
import {
  readdirSync,
  readFileSync,
  mkdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, posix } from "node:path";

/**
 * Paths, relative to the repository root, that ship with the extension.
 *
 * The README stays out on purpose: it is not read at runtime, and shipping the
 * project's implementation notes inside the uploaded package only gives a store
 * reviewer prose to interpret. LICENSE stays because Apache-2.0 asks for it.
 */
const INCLUDE = ["manifest.json", "src", "icons", "LICENSE"];

/**
 * MS-DOS timestamp for 1980-01-01 00:00, the earliest the format can express.
 *
 * A fixed date keeps builds reproducible, but it has to be a *valid* one:
 * writing zeroes yields day 0 of month 0, which strict readers reject outright
 * (Python's zipfile raises "month must be in 1..12"). Layout is
 * `(year - 1980) << 9 | month << 5 | day`.
 */
const DOS_TIME = 0;
const DOS_DATE = (1 << 5) | 1;

/** Bit 11 of the general-purpose flags: file names are UTF-8. */
const FLAG_UTF8 = 0x0800;

/** "Version made by": 0x03 = UNIX host, so the mode bits below are honoured. */
const VERSION_MADE_BY = (3 << 8) | 20;

function collect(entry) {
  const stats = statSync(entry);
  if (!stats.isDirectory()) return [entry];
  return readdirSync(entry).flatMap((child) => collect(join(entry, child)));
}

const crcTable = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  return value >>> 0;
});

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Minimal ZIP writer: deflated entries, no directory records, no ZIP64. */
function createZip(files) {
  const chunks = [];
  const central = [];
  let offset = 0;

  for (const { name, data } of files) {
    const nameBytes = Buffer.from(name, "utf8");
    const compressed = deflateRawSync(data, { level: 9 });
    const checksum = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); // local file header signature
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(FLAG_UTF8, 6); // flags
    local.writeUInt16LE(8, 8); // method: deflate
    local.writeUInt16LE(DOS_TIME, 10); // fixed, for reproducible builds
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    chunks.push(local, nameBytes, compressed);

    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0); // central directory signature
    header.writeUInt16LE(VERSION_MADE_BY, 4);
    header.writeUInt16LE(20, 6); // version needed
    header.writeUInt16LE(FLAG_UTF8, 8); // flags
    header.writeUInt16LE(8, 10); // method: deflate
    header.writeUInt16LE(DOS_TIME, 12);
    header.writeUInt16LE(DOS_DATE, 14);
    header.writeUInt32LE(checksum, 16);
    header.writeUInt32LE(compressed.length, 20);
    header.writeUInt32LE(data.length, 24);
    header.writeUInt16LE(nameBytes.length, 28);
    header.writeUInt32LE((0o100644 << 16) >>> 0, 38); // external attributes
    header.writeUInt32LE(offset, 42);
    central.push(header, nameBytes);

    offset += local.length + nameBytes.length + compressed.length;
  }

  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); // end of central directory signature
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);

  return Buffer.concat([...chunks, directory, end]);
}

const { version } = JSON.parse(readFileSync("manifest.json", "utf8"));
const output = `dist/free-chess-analyzer-${version}.zip`;

const files = INCLUDE.flatMap(collect).map((path) => ({
  name: path.split(/[\\/]/).join(posix.sep),
  data: readFileSync(path),
}));

rmSync("dist", { recursive: true, force: true });
mkdirSync("dist");
writeFileSync(output, createZip(files));

const kb = (statSync(output).size / 1024).toFixed(1);
console.log(`Created ${output} (${files.length} files, ${kb} KB)`);
