import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ICONS_DIR = path.resolve(process.cwd(), 'public/icons');
fs.mkdirSync(ICONS_DIR, { recursive: true });
fs.rmSync(path.resolve(process.cwd(), 'bun.lock'), { force: true });


// 1. 生成 /public/icons/icon.svg（深海军蓝 #1E3A8A 圆角底 + 白色清单与文件夹核对图案，严禁使用法槌/天平）
const svgContent = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <rect width="512" height="512" rx="96" fill="#1E3A8A" />
  <rect x="36" y="36" width="440" height="440" rx="72" fill="#0F2942" stroke="#3B82F6" stroke-width="6" stroke-opacity="0.45" />
  <!-- 白色卷宗文件夹底座 -->
  <path d="M112 148C112 134.745 122.745 124 136 124H216L244 156H376C389.255 156 400 166.745 400 180V364C400 377.255 389.255 388 376 388H136C122.745 388 112 377.255 112 364V148Z" fill="#EFF6FF" />
  <!-- 内部清单卡片 -->
  <rect x="144" y="184" width="224" height="176" rx="14" fill="#FFFFFF" stroke="#93C5FD" stroke-width="4" />
  <!-- 清单核对横线与勾号 -->
  <path d="M168 228L182 242L206 216" stroke="#1D4ED8" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="none" />
  <rect x="224" y="222" width="116" height="12" rx="6" fill="#1E3A8A" />
  <path d="M168 278L182 292L206 266" stroke="#1D4ED8" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="none" />
  <rect x="224" y="272" width="116" height="12" rx="6" fill="#1E3A8A" />
  <path d="M168 328L182 342L206 316" stroke="#059669" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" fill="none" />
  <rect x="224" y="322" width="88" height="12" rx="6" fill="#059669" />
</svg>
`;

fs.writeFileSync(path.join(ICONS_DIR, 'icon.svg'), svgContent, 'utf8');

// 2. 纯 Buffer + zlib.deflateSync + CRC32 构造标准合法的 192x192 与 512x512 RGBA PNG 文件
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  crcTable[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(typeStr, dataBuf) {
  const typeBuf = Buffer.from(typeStr, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(dataBuf.length, 0);

  const crcInput = Buffer.concat([typeBuf, dataBuf]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);

  return Buffer.concat([lenBuf, typeBuf, dataBuf, crcBuf]);
}

function createIconPngBuffer(size) {
  // 每一行前加 1 字节 Filter Type (0 = None)，每像素 4 字节 RGBA
  const stride = size * 4 + 1;
  const rawData = Buffer.alloc(stride * size);

  const setPixel = (x, y, r, g, b, a = 255) => {
    if (x < 0 || x >= size || y < 0 || y >= size) return;
    const offset = y * stride + 1 + x * 4;
    rawData[offset] = r;
    rawData[offset + 1] = g;
    rawData[offset + 2] = b;
    rawData[offset + 3] = a;
  };

  // 绘制深海军蓝底色 (#1E3A8A = 30, 58, 138) + 内部安全区白色文件夹清单图案
  for (let y = 0; y < size; y++) {
    rawData[y * stride] = 0; // Filter: None
    for (let x = 0; x < size; x++) {
      const nx = x / size;
      const ny = y / size;

      // 外层深海军蓝背景 (#1E3A8A)
      let r = 30;
      let g = 58;
      let b = 138;

      // 中心内嵌深蓝面板 (0.12 ~ 0.88) (#0F2942 = 15, 41, 66)
      if (nx >= 0.12 && nx <= 0.88 && ny >= 0.12 && ny <= 0.88) {
        r = 15;
        g = 41;
        b = 66;
      }

      // 白色卷宗夹主体 (0.22 ~ 0.78, 0.28 ~ 0.76) (#F8FAFC = 248, 250, 252)
      const inFolderBody =
        nx >= 0.22 && nx <= 0.78 && ny >= 0.30 && ny <= 0.76;
      const inFolderTab =
        nx >= 0.22 && nx <= 0.46 && ny >= 0.24 && ny <= 0.30;
      if (inFolderBody || inFolderTab) {
        r = 248;
        g = 250;
        b = 252;
      }

      // 三条清单核对行（左方深蓝/翠绿方块标记 + 右侧深蓝条纹）
      const rows = [
        { yMin: 0.39, yMax: 0.44, isGreen: false },
        { yMin: 0.51, yMax: 0.56, isGreen: false },
        { yMin: 0.63, yMax: 0.68, isGreen: true },
      ];
      for (const row of rows) {
        if (ny >= row.yMin && ny <= row.yMax) {
          // 左侧核对标记框 (0.28 ~ 0.35)
          if (nx >= 0.28 && nx <= 0.35) {
            if (row.isGreen) {
              r = 5;
              g = 150;
              b = 105; // #059669
            } else {
              r = 29;
              g = 78;
              b = 216; // #1D4ED8
            }
          }
          // 右侧清单文字横条 (0.40 ~ 0.71)
          if (nx >= 0.40 && nx <= (row.isGreen ? 0.64 : 0.71)) {
            r = 30;
            g = 58;
            b = 138; // #1E3A8A
          }
        }
      }

      setPixel(x, y, r, g, b, 255);
    }
  }

  const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); // width
  ihdr.writeUInt32BE(size, 4); // height
  ihdr[8] = 8; // bit depth: 8
  ihdr[9] = 6; // color type: 6 (RGBA)
  ihdr[10] = 0; // compression: 0
  ihdr[11] = 0; // filter: 0
  ihdr[12] = 0; // interlace: 0

  const compressedData = zlib.deflateSync(rawData, { level: 9 });

  const ihdrChunk = makePngChunk('IHDR', ihdr);
  const idatChunk = makePngChunk('IDAT', compressedData);
  const iendChunk = makePngChunk('IEND', Buffer.alloc(0));

  return Buffer.concat([pngSignature, ihdrChunk, idatChunk, iendChunk]);
}

function createWindowsIcoFromPng256(png256Buffer) {
  // 标准 Windows ICO 头部 (ICONDIR: 6 bytes) + 单图标目录项 (ICONDIRENTRY: 16 bytes)
  // Reserved: 00 00 | Type: 01 00 (1 = ICO) | Count: 01 00 (1 image)
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // Reserved = 0
  header.writeUInt16LE(1, 2); // Type = 1 (Icon)
  header.writeUInt16LE(1, 4); // Image Count = 1

  const entry = Buffer.alloc(16);
  entry.writeUInt8(0, 0); // Width: 0 表示 256px
  entry.writeUInt8(0, 1); // Height: 0 表示 256px
  entry.writeUInt8(0, 2); // ColorCount: 0 (TrueColor)
  entry.writeUInt8(0, 3); // Reserved: 0
  entry.writeUInt16LE(1, 4); // Color Planes: 1
  entry.writeUInt16LE(32, 6); // BitsPerPixel: 32 (RGBA)
  entry.writeUInt32LE(png256Buffer.length, 8); // BytesInRes
  entry.writeUInt32LE(22, 12); // ImageOffset = 6 + 16 = 22

  return Buffer.concat([header, entry, png256Buffer]);
}

fs.writeFileSync(path.join(ICONS_DIR, 'icon-192.png'), createIconPngBuffer(192));
fs.writeFileSync(path.join(ICONS_DIR, 'icon-512.png'), createIconPngBuffer(512));

// 3. 生成 Tauri v2 桌面端与 Windows NSIS 安装包所需的全套图标资源 (/src-tauri/icons/*)
const TAURI_ICONS_DIR = path.resolve(process.cwd(), 'src-tauri/icons');
fs.mkdirSync(TAURI_ICONS_DIR, { recursive: true });

const png32 = createIconPngBuffer(32);
const png128 = createIconPngBuffer(128);
const png256 = createIconPngBuffer(256);
const winIco = createWindowsIcoFromPng256(png256);

fs.writeFileSync(path.join(TAURI_ICONS_DIR, '32x32.png'), png32);
fs.writeFileSync(path.join(TAURI_ICONS_DIR, '128x128.png'), png128);
fs.writeFileSync(path.join(TAURI_ICONS_DIR, '128x128@2x.png'), png256);
fs.writeFileSync(path.join(TAURI_ICONS_DIR, 'icon.ico'), winIco);

console.log(
  'Generated /public/icons/{icon.svg,icon-192.png,icon-512.png} and /src-tauri/icons/{32x32.png,128x128.png,128x128@2x.png,icon.ico} successfully.'
);

