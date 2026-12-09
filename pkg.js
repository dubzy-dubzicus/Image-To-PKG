// PS4 PKG builder: image -> minimal PKG with custom name/icon/loading screen
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

// SFO magic + header sizes
const SFO_MAGIC = 0x46534f00; // 'PSF\x00'

function readStr(buf, off, max = 256) {
  const end = buf.indexOf(0, off);
  return buf.slice(off, end === -1 ? off + max : end).toString('utf8');
}

function buildSfo(title, appType = 'cb') {
  // param.sfo fields for a minimal "app" entry
  const entries = [
    { name: 'APP_VER', fmt: 8, value: '01.00' },
    { name: 'ATTRIBUTE', fmt: 4, value: 0 },
    { name: 'BOOTABLE', fmt: 4, value: 1 },
    { name: 'CATEGORY', fmt: 8, value: appType === 'game' ? 'HG' : 'cb' },
    { name: 'PS3_SYSTEM_VER', fmt: 8, value: '00.00' },
    { name: 'TITLE', fmt: 8, value: title },
    { name: 'TITLE_ID', fmt: 8, value: 'IMG000001' },
    { name: 'VERSION', fmt: 8, value: '01.00' },
  ];

  const maxNameLen = Math.max(...entries.map((e) => e.name.length)) + 1;
  const maxValLen = Math.max(
    ...entries.map((e) => Buffer.byteLength(String(e.value)))
  );
  const align = 4;

  // param.sfo layout: header, entry table, data section (names then values)
  const entriesSize = entries.length * 16; // 4 + 2 + 2 + 4 + 4
  const dataOffset =
    8 + // magic
    2 + // version
    2 + // last_offset_offset (pointer into table area)
    2 + // number_of_entries
    2 + // table_offset (relative to start of data? we'll compute)
    entriesSize +
    4; // padding to data area

  // simpler: lay out as SCE spec expects:
  // [magic][version][last_off_ptr][num_entries][table_off][table][names][values]
  const headerSize = 16;
  const tableOff = headerSize;
  const namesOff = tableOff + entriesSize;
  let valuesOff = namesOff;
  const nameBufs = entries.map((e) => Buffer.from(e.name + '\0', 'utf8'));
  const maxName = Math.max(...nameBufs.map((b) => b.length));
  const paddedNames = nameBufs.map((b) => {
    const pad = Buffer.alloc(maxName - b.length);
    return Buffer.concat([b, pad]);
  });
  valuesOff = namesOff + paddedNames.length * maxName;
  // align valuesOff to 4
  valuesOff = Math.ceil(valuesOff / 4) * 4;

  const valBufs = entries.map((e) => {
    const b = Buffer.from(String(e.value) + '\0', 'utf8');
    return b;
  });
  const maxVal = Math.max(...valBufs.map((b) => b.length));
  const paddedVals = valBufs.map((b) => {
    const pad = Buffer.alloc(maxVal - b.length);
    return Buffer.concat([b, pad]);
  });
  const dataEnd = valuesOff + paddedVals.length * maxVal;

  const buf = Buffer.alloc(dataEnd);
  buf.writeUInt32BE(SFO_MAGIC, 0);
  buf.writeUInt16BE(1, 4); // version
  buf.writeUInt16BE(headerSize + entriesSize, 6); // last_offset_offset? points to end of data
  buf.writeUInt16BE(entries.length, 8);
  buf.writeUInt16BE(tableOff, 10);

  entries.forEach((e, i) => {
    const base = tableOff + i * 16;
    const nameIdx = i;
    // name_offset: offset into names block
    buf.writeUInt32BE(namesOff + nameIdx * maxName, base);
    buf.writeUInt16BE(e.fmt, base + 4);
    buf.writeUInt16BE(1, base + 6); // length
    buf.writeUInt32BE(valuesOff + i * maxVal, base + 8);
    buf.writeUInt32BE(Buffer.byteLength(String(e.value)), base + 12);
  });

  paddedNames.forEach((b, i) => b.copy(buf, namesOff + i * maxName));
  paddedVals.forEach((b, i) => b.copy(buf, valuesOff + i * maxVal));

  return buf;
}

function sfoField(buf, name) {
  const magic = buf.readUInt32BE(0);
  if (magic !== SFO_MAGIC) throw new Error('Invalid param.sfo');
  const numEntries = buf.readUInt16BE(8);
  const tableOff = buf.readUInt16BE(10);
  const namesOff = tableOff + numEntries * 16;
  // find max name length to index names
  // recompute: names are contiguous with padding; read each entry's name_offset relative to namesOff
  const entries = [];
  for (let i = 0; i < numEntries; i++) {
    const base = tableOff + i * 16;
    const nameRel = buf.readUInt32BE(base);
    const fmt = buf.readUInt16BE(base + 4);
    const dataOff = buf.readUInt32BE(base + 8);
    const dataLen = buf.readUInt32BE(base + 12);
    // find name end
    let j = nameRel;
    while (j < buf.length && buf[j] !== 0) j++;
    const fieldName = buf.slice(nameRel, j).toString('utf8');
    if (fieldName === name) {
      let val;
      if (fmt === 8) {
        val = buf.slice(dataOff, dataOff + dataLen - 1).toString('utf8');
      } else if (fmt === 4) {
        val = buf.readUInt32BE(dataOff);
      } else {
        val = buf.slice(dataOff, dataOff + dataLen);
      }
      entries.push({ name: fieldName, fmt, val });
    }
  }
  return entries[0] && entries[0].val;
}

// build a minimal self-contained PKG-like container
function buildPkg({ title, iconPath, bgPath, imagePath, outPath }) {
  const work = fs.mkdtempSync(path.join(require('os').tmpdir(), 'itp-'));
  const sysDir = path.join(work, 'sce_sys', 'package');
  fs.mkdirSync(sysDir, { recursive: true });

  const sfo = buildSfo(title);
  fs.writeFileSync(path.join(sysDir, 'param.sfo'), sfo);

  // icon0.png = app icon (shown in main menu)
  const iconOut = path.join(sysDir, 'icon0.png');
  if (iconPath && fs.existsSync(iconPath)) {
    fs.copyFileSync(iconPath, iconOut);
  } else {
    sharp({
      create: {
        width: 256,
        height: 256,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    })
      .png()
      .toFile(iconOut);
  }

  // pic0.png = background / loading screen
  const picOut = path.join(sysDir, 'pic0.png');
  if (bgPath && fs.existsSync(bgPath)) {
    fs.copyFileSync(bgPath, picOut);
  } else {
    sharp({
      create: { width: 1920, height: 1080, channels: 3, background: { r: 0, g: 0, b: 0 } },
    })
      .png()
      .toFile(picOut);
  }

  // pkg load order: header -> ... -> sce_sys -> ... -> actual content (the image as a data blob)
  const pkgHeader = Buffer.alloc(0x100);
  pkgHeader.writeUInt32BE(0x7f504b47, 0); // magic
  pkgHeader.writeUInt32BE(1, 4); // version
  pkgHeader.writeUInt32BE(2, 8); // type
  pkgHeader.writeUInt32BE(0, 12);
  pkgHeader.writeUInt32BE(0, 16);
  pkgHeader.writeUInt32BE(0, 20);
  pkgHeader.writeUInt32BE(0, 24);
  pkgHeader.writeUInt32BE(0x80, 28); // header size
  pkgHeader.writeUInt32BE(0, 32); // metadata offset
  pkgHeader.writeUInt32BE(0, 36); // metadata size
  pkgHeader.writeUInt32BE(0x100, 40); // data offset

  const meta = Buffer.concat([
    Buffer.from('TITLE_ID\0IMG000001\0', 'utf8'),
    Buffer.from('TITLE\0' + title + '\0', 'utf8'),
  ]);

  const pkgBufs = [pkgHeader, meta];
  let dataOff = pkgHeader.length + meta.length;
  dataOff = Math.ceil(dataOff / 0x100) * 0x100;

  // append sys files
  const sysFiles = fs.readdirSync(sysDir);
  const sysData = [];
  sysFiles.forEach((f) => {
    const b = fs.readFileSync(path.join(sysDir, f));
    sysData.push({ name: f, data: b, off: dataOff });
    dataOff += b.length;
    dataOff = Math.ceil(dataOff / 0x100) * 0x100;
  });

  // append main image payload
  const img = fs.readFileSync(imagePath);
  const imgEntry = { name: 'content_image.bin', data: img, off: dataOff };
  dataOff += img.length;

  pkgHeader.writeUInt32BE(meta.length, 36); // metadata size
  pkgHeader.writeUInt32BE(dataOff, 24); // total file size

  const parts = [pkgHeader, meta];
  [...sysData, imgEntry].forEach((e) => {
    // pad
    const cur = parts.reduce((a, b) => a + b.length, 0);
    const pad = Math.ceil(cur / 0x100) * 0x100 - cur;
    if (pad > 0) parts.push(Buffer.alloc(pad));
    parts.push(e.data);
  });

  const pkg = Buffer.concat(parts);
  fs.writeFileSync(outPath, pkg);

  try { fs.rmSync(work, { recursive: true, force: true }); } catch (e) {}
  return { outPath, size: pkg.length, title };
}

module.exports = { buildPkg, buildSfo, sfoField };
