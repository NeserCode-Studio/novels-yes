#!/usr/bin/env node

import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";

const rootDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);
const tauriDir = path.join(rootDir, "src-tauri");
const config = JSON.parse(
  readFileSync(path.join(tauriDir, "tauri.conf.json"), "utf8")
);
const productName = config.productName ?? "novels-yes";
const version = config.version;
const executableName =
  process.platform === "win32" ? `${productName}.exe` : productName;
const targetDir = path.resolve(
  process.env.CARGO_TARGET_DIR ?? path.join(tauriDir, "target")
);
const executableCandidates = [
  process.env.TAURI_ENV_TARGET_TRIPLE
    ? path.join(targetDir, process.env.TAURI_ENV_TARGET_TRIPLE, "release")
    : null,
  path.join(tauriDir, "target", "release"),
  path.join(targetDir, "release"),
].filter(Boolean);
const releaseDir = executableCandidates.find((dir) =>
  existsSync(path.join(dir, executableName))
);
const executablePath = releaseDir
  ? path.join(releaseDir, executableName)
  : path.join(executableCandidates[0], executableName);

if (!existsSync(executablePath)) {
  console.error(
    `portable package failed: executable not found at ${executablePath}`
  );
  process.exit(1);
}

const arch =
  { x64: "x64", arm64: "arm64", ia32: "x86" }[process.arch] ?? process.arch;
const outputDir = path.join(releaseDir, "bundle", "portable");
const outputPath = path.join(
  outputDir,
  `${productName}_${version}_${arch}-portable.zip`
);

const readme = [
  `# ${productName} ${version}`,
  "",
  "便携版说明：",
  "1. 将压缩包完整解压到一个有写入权限的文件夹后再运行。",
  "2. 所有应用数据默认保存在可执行文件同级的 app-data 目录：",
  "   - app-data/ 配置、MCP 凭据与 WebView 用户数据",
  "   - app-data/caches/ 缓存",
  "   - app-data/logs/ 日志",
  "3. 移动或备份便携版时，请连同 app-data 目录一起移动或备份。",
  "4. 小说工作区仍由你在应用内选择的位置保存，不随 app-data 移动。",
  "",
].join("\r\n");

const entries = [
  {
    name: executableName,
    data: readFileSync(executablePath),
    mtimeMs: statSync(executablePath).mtimeMs,
  },
  {
    name: "README.txt",
    data: Buffer.from(readme, "utf8"),
    mtimeMs: Date.now(),
  },
  {
    name: "LICENSE",
    data: readFileSync(path.join(rootDir, "LICENSE")),
    mtimeMs: Date.now(),
  },
  { name: "app-data/", directory: true, mtimeMs: Date.now() },
];

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(timestamp) {
  const date = new Date(timestamp);
  const year = Math.max(1980, date.getFullYear());
  return {
    time:
      (date.getHours() << 11) |
      (date.getMinutes() << 5) |
      Math.floor(date.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

function buildZip(files) {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, "utf8");
    const raw = file.directory ? Buffer.alloc(0) : file.data;
    const compressed = file.directory ? raw : deflateRawSync(raw, { level: 9 });
    const method = file.directory ? 0 : 8;
    const checksum = crc32(raw);
    const { time, date } = dosDateTime(file.mtimeMs);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localChunks.push(local, name, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(file.directory ? 0x10 : 0, 38);
    central.writeUInt32LE(offset, 42);
    centralChunks.push(central, name);

    offset += local.length + name.length + compressed.length;
  }

  const centralSize = centralChunks.reduce(
    (sum, chunk) => sum + chunk.length,
    0
  );
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, ...centralChunks, end]);
}

mkdirSync(outputDir, { recursive: true });
const archive = buildZip(entries);
writeFileSync(outputPath, archive);
const digest = createHash("sha256").update(archive).digest("hex");
console.log(
  JSON.stringify(
    {
      output: outputPath,
      bytes: archive.length,
      entries: entries.map((entry) => entry.name),
      sha256: digest,
    },
    null,
    2
  )
);
