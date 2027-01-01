/** Far more than any map tile, in pixels. */
const MOST_ACROSS = 4096;

/**
 * A PNG's pixels, exactly as they are in the file.
 *
 * Elevation tiles carry height in their red, green and blue bytes, so a pixel
 * that is one step off in red is a 256 m cliff. Drawing the tile to a canvas and
 * reading it back is the usual way to get at the pixels, and it is not exact:
 * browsers that guard against fingerprinting nudge canvas pixels at random, and
 * colour management can shift them too. So the file is unpacked here instead.
 *
 * Handles what the tiles are: 8 bits a channel, RGB or RGBA, not interlaced.
 */
export async function decodePng(file: ArrayBuffer): Promise<{
  width: number; height: number; channels: number; pixels: Uint8Array;
}> {
  const view = new DataView(file);
  if (file.byteLength < 33 || view.getUint32(0) !== 0x89504e47) throw new Error('not a PNG');

  const width = view.getUint32(16);
  const height = view.getUint32(20);
  const [depth, colour, , , interlaced] = new Uint8Array(file, 24, 5);
  const channels = colour === 2 ? 3 : colour === 6 ? 4 : 0;
  if (depth !== 8 || !channels || interlaced) throw new Error('unsupported PNG');

  const parts: Uint8Array[] = [];
  for (let at = 8; at + 12 <= file.byteLength;) {
    const length = view.getUint32(at);
    if (view.getUint32(at + 4) === 0x49444154 /* IDAT */) parts.push(new Uint8Array(file, at + 8, length));
    at += length + 12;
  }

  if (width === 0 || height === 0 || width > MOST_ACROSS || height > MOST_ACROSS) throw new Error('unsupported PNG');

  const stride = width * channels;
  const rows = await inflate(parts, (stride + 1) * height);
  if (rows.length < (stride + 1) * height) throw new Error('truncated PNG');

  // Each row starts with the filter it was stored with: every byte is a
  // difference from its neighbours to the left (a), above (b) and between (c).
  const pixels = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = rows[y * (stride + 1)];
    for (let i = 0; i < stride; i++) {
      const at = y * stride + i;
      const a = i >= channels ? pixels[at - channels] : 0;
      const b = y > 0 ? pixels[at - stride] : 0;
      const c = i >= channels && y > 0 ? pixels[at - stride - channels] : 0;
      let guess = 0;
      if (filter === 1) guess = a;
      else if (filter === 2) guess = b;
      else if (filter === 3) guess = (a + b) >> 1;
      else if (filter === 4) {
        const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
        guess = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      pixels[at] = rows[y * (stride + 1) + 1 + i] + guess;
    }
  }
  return { width, height, channels, pixels };
}

/** PNG's compression is zlib, which the browser unpacks natively. */
async function inflate(parts: Uint8Array[], most: number): Promise<Uint8Array> {
  const unpack = new DecompressionStream('deflate');
  const writer = unpack.writable.getWriter();
  // Not awaited: the stream only takes more once what came out has been read.
  // A failure here also fails the read below, which is where it is reported.
  void (async () => {
    for (const part of parts) await writer.write(part);
    await writer.close();
  })().catch(() => undefined);

  const out: Uint8Array[] = [];
  const reader = unpack.readable.getReader();
  let size = 0;
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    out.push(chunk.value);
    size += chunk.value.length;
    // A few bytes can unpack to gigabytes.
    if (size > most) {
      void reader.cancel().catch(() => undefined);
      throw new Error('PNG larger than it says');
    }
  }

  const all = new Uint8Array(size);
  let at = 0;
  for (const chunk of out) { all.set(chunk, at); at += chunk.length; }
  return all;
}
