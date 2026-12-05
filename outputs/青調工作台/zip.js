"use strict";

const zipEncoder = new TextEncoder();
const crcTable = Uint32Array.from({ length: 256 }, (_, byte) => {
  let crc = byte;
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  return crc;
});

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff];
  return (crc ^ 0xffffffff) >>> 0;
}

function zipTimestamp(time) {
  const year = Math.max(1980, Math.min(2107, time.getFullYear()));
  return [time.getHours() * 2048 + time.getMinutes() * 32 + Math.floor(time.getSeconds() / 2),
    (year - 1980) * 512 + (time.getMonth() + 1) * 32 + time.getDate()];
}

async function makePhotoZip(files) {
  const body = [];
  const central = [];
  const [time, date] = zipTimestamp(new Date());
  let offset = 0;
  let centralLength = 0;
  if (files.length > 0xffff) throw new Error("ZIP 內的照片太多，請分成數批匯出。");
  for (const { filename, blob } of files) {
    const name = zipEncoder.encode(filename);
    const crc = crc32(new Uint8Array(await blob.arrayBuffer()));
    if (blob.size + offset + centralLength >= 0xffff0000) {
      throw new Error("ZIP 超過 4 GB，請減少選取張數後分批匯出。");
    }
    const header = new DataView(new ArrayBuffer(30));
    header.setUint32(0, 0x04034b50, true);
    header.setUint16(4, 20, true);
    header.setUint16(6, 0x0800, true);
    header.setUint16(10, time, true);
    header.setUint16(12, date, true);
    header.setUint32(14, crc, true);
    header.setUint32(18, blob.size, true);
    header.setUint32(22, blob.size, true);
    header.setUint16(26, name.length, true);
    body.push(header.buffer, name, blob);

    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true);
    entry.setUint16(6, 20, true);
    entry.setUint16(8, 0x0800, true);
    entry.setUint16(12, time, true);
    entry.setUint16(14, date, true);
    entry.setUint32(16, crc, true);
    entry.setUint32(20, blob.size, true);
    entry.setUint32(24, blob.size, true);
    entry.setUint16(28, name.length, true);
    entry.setUint32(42, offset, true);
    central.push(entry.buffer, name);
    centralLength += entry.byteLength + name.length;
    offset += header.byteLength + name.length + blob.size;
  }
  const footer = new DataView(new ArrayBuffer(22));
  footer.setUint32(0, 0x06054b50, true);
  footer.setUint16(8, files.length, true);
  footer.setUint16(10, files.length, true);
  footer.setUint32(12, centralLength, true);
  footer.setUint32(16, offset, true);
  return new Blob([...body, ...central, footer.buffer], { type: "application/zip" });
}
