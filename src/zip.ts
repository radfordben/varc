export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

export interface ArchiveMember {
  name: string;
  stream(): Promise<ReadableStream<Uint8Array>>;
}

function u16(view: DataView, offset: number): number {
  return view.getUint16(offset, true);
}

function u32(view: DataView, offset: number): number {
  return view.getUint32(offset, true);
}

async function slice(blob: Blob, offset: number, size: number): Promise<DataView> {
  if (offset + size > blob.size) throw new Error("The ZIP archive is incomplete");
  return new DataView(await blob.slice(offset, offset + size).arrayBuffer());
}

export function isZip(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
}

export async function zipMembers(blob: Blob): Promise<ArchiveMember[]> {
  const length = Math.min(65535 + 22, blob.size);
  const tail = await slice(blob, blob.size - length, length);
  let end = length - 22;
  while (end >= 0 && (u32(tail, end) !== 0x06054b50 || end + 22 + u16(tail, end + 20) !== length))
    end--;
  if (end < 0) throw new Error("Zip file is missing the end of central directory");
  const count = u16(tail, end + 10);
  const start = u32(tail, end + 16);
  if (count === 0xffff || start === 0xffffffff) {
    throw new Error("ZIP64 is unsupported. Extract export.xml and import that file instead.");
  }
  const view = await slice(blob, start, u32(tail, end + 12));
  let offset = 0;
  const entries: ArchiveMember[] = [];
  const decoder = new TextDecoder();
  for (let i = 0; i < count; i++) {
    if (offset + 46 > view.byteLength || u32(view, offset) !== 0x02014b50) {
      throw new Error("Zip central directory is invalid");
    }
    const method = u16(view, offset + 10);
    const compressedSize = u32(view, offset + 20);
    const nameLen = u16(view, offset + 28);
    const extraLen = u16(view, offset + 30);
    const commentLen = u16(view, offset + 32);
    const localOffset = u32(view, offset + 42);
    const name = decoder.decode(new Uint8Array(view.buffer, offset + 46, nameLen));
    offset += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith("/")) continue;
    entries.push({
      name,
      async stream() {
        const header = await slice(blob, localOffset, 30);
        if (u32(header, 0) !== 0x04034b50) throw new Error(`Invalid ZIP entry for ${name}`);
        const dataStart = localOffset + 30 + u16(header, 26) + u16(header, 28);
        const dataEnd = dataStart + compressedSize;
        if (dataEnd > start) throw new Error(`Incomplete ZIP entry for ${name}`);
        const stream = blob.slice(dataStart, dataEnd).stream();
        if (method === 0) return stream;
        if (method === 8) return stream.pipeThrough(new DecompressionStream("deflate-raw"));
        throw new Error(`Zip entry ${name} uses unsupported compression`);
      },
    });
  }
  return entries;
}

export async function readZip(bytes: Uint8Array): Promise<ZipEntry[]> {
  const files = await zipMembers(new Blob([new Uint8Array(bytes)]));
  const entries: ZipEntry[] = [];
  for (const file of files) {
    const data = new Uint8Array(await new Response(await file.stream()).arrayBuffer());
    entries.push({ name: file.name, data });
  }
  return entries;
}

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let i = 0; i < 8; i += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function writeStoredZip(files: { name: string; data: Uint8Array }[]): Uint8Array {
  const encoder = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const name = encoder.encode(file.name);
    const crc = crc32(file.data);
    const local = new Uint8Array(30 + name.length + file.data.length);
    const localView = new DataView(local.buffer);
    localView.setUint32(0, 0x04034b50, true);
    localView.setUint16(4, 20, true);
    localView.setUint16(8, 0, true);
    localView.setUint32(14, crc, true);
    localView.setUint32(18, file.data.length, true);
    localView.setUint32(22, file.data.length, true);
    localView.setUint16(26, name.length, true);
    local.set(name, 30);
    local.set(file.data, 30 + name.length);
    locals.push(local);

    const central = new Uint8Array(46 + name.length);
    const centralView = new DataView(central.buffer);
    centralView.setUint32(0, 0x02014b50, true);
    centralView.setUint16(4, 20, true);
    centralView.setUint16(6, 20, true);
    centralView.setUint32(16, crc, true);
    centralView.setUint32(20, file.data.length, true);
    centralView.setUint32(24, file.data.length, true);
    centralView.setUint16(28, name.length, true);
    centralView.setUint32(42, offset, true);
    central.set(name, 46);
    centrals.push(central);
    offset += local.length;
  }

  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true);
  eocdView.setUint16(8, files.length, true);
  eocdView.setUint16(10, files.length, true);
  eocdView.setUint32(12, centralSize, true);
  eocdView.setUint32(16, offset, true);

  const out = new Uint8Array(offset + centralSize + eocd.length);
  let cursor = 0;
  for (const part of locals) {
    out.set(part, cursor);
    cursor += part.length;
  }
  for (const part of centrals) {
    out.set(part, cursor);
    cursor += part.length;
  }
  out.set(eocd, cursor);
  return out;
}
