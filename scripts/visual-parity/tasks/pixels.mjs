// Strict RGB comparison of two PNG files without native or npm dependencies.
import fs from 'node:fs/promises'
import { crc32, deflateSync, inflateSync } from 'node:zlib'

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

/** Decodes the 8-bit RGB or RGBA PNG files that Chromium writes. */
export async function readPng(file) {
  const data = await fs.readFile(file)
  if (!data.subarray(0, 8).equals(SIGNATURE)) throw new Error(`${file} is not a PNG file`)
  const chunks = []
  let header
  for (let at = 8; at < data.length; ) {
    const length = data.readUInt32BE(at)
    const type = data.toString('latin1', at + 4, at + 8)
    const body = data.subarray(at + 8, at + 8 + length)
    if (type === 'IHDR') header = body
    if (type === 'IDAT') chunks.push(body)
    at += length + 12
  }
  const [width, height] = [header.readUInt32BE(0), header.readUInt32BE(4)]
  const channels = { 2: 3, 6: 4 }[header[9]]
  if (header[8] !== 8 || !channels || header[12] !== 0)
    throw new Error(`${file} has an unsupported PNG format`)
  const raw = inflateSync(Buffer.concat(chunks))
  const stride = width * channels
  const pixels = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    for (let x = 0; x < stride; x++) {
      const at = y * stride + x
      const left = x >= channels ? pixels[at - channels] : 0
      const up = y > 0 ? pixels[at - stride] : 0
      const corner = x >= channels && y > 0 ? pixels[at - stride - channels] : 0
      let guess = 0
      if (filter === 1) guess = left
      else if (filter === 2) guess = up
      else if (filter === 3) guess = (left + up) >> 1
      else if (filter === 4) {
        const [a, b, c] = [
          Math.abs(up - corner),
          Math.abs(left - corner),
          Math.abs(left + up - 2 * corner),
        ]
        guess = a <= b && a <= c ? left : b <= c ? up : corner
      }
      pixels[at] = raw[y * (stride + 1) + 1 + x] + guess
    }
  }
  return { width, height, channels, pixels }
}

function chunk(type, body) {
  const name = Buffer.from(type, 'latin1')
  const out = Buffer.alloc(body.length + 12)
  out.writeUInt32BE(body.length, 0)
  name.copy(out, 4)
  body.copy(out, 8)
  out.writeUInt32BE(crc32(Buffer.concat([name, body])), body.length + 8)
  return out
}

async function writePng(file, width, height, rgb) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8)
  const rows = Buffer.alloc((width * 3 + 1) * height)
  for (let y = 0; y < height; y++)
    rgb.copy(rows, y * (width * 3 + 1) + 1, y * width * 3, (y + 1) * width * 3)
  await fs.writeFile(
    file,
    Buffer.concat([
      SIGNATURE,
      chunk('IHDR', header),
      chunk('IDAT', deflateSync(rows, { level: 4 })),
      chunk('IEND', Buffer.alloc(0)),
    ]),
  )
}

/**
 * Counts pixels with any RGB difference inside `app` and `design` (same-size
 * rectangles of both pictures) and writes app, design and difference side by side.
 */
export async function comparePng(appFile, designFile, app, design, output) {
  const [left, right] = await Promise.all([readPng(appFile), readPng(designFile)])
  const width = Math.max(app.width, design.width)
  const height = Math.max(app.height, design.height)
  const gap = 8
  const sheet = Buffer.alloc((width * 3 + gap * 2) * height * 3, 90)
  const sheetWidth = width * 3 + gap * 2
  const at = (image, region, x, y) => {
    if (x >= region.width || y >= region.height) return null
    const [px, py] = [region.x + x, region.y + y]
    if (px < 0 || py < 0 || px >= image.width || py >= image.height) return null
    const offset = (py * image.width + px) * image.channels
    return image.pixels.subarray(offset, offset + 3)
  }
  let changed = 0
  let largest = 0
  // A difference of 1 or 2 levels cannot be seen; it is counted apart, never dropped.
  const byDelta = { 1: 0, 2: 0, '3-8': 0, 'above 8': 0 }
  let bounds = null
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [a, b] = [at(left, app, x, y), at(right, design, x, y)]
      const delta =
        a && b
          ? Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]))
          : a || b
            ? 255
            : 0
      const target = (y * sheetWidth + x) * 3
      if (a) sheet.set(a, target)
      if (b) sheet.set(b, target + (width + gap) * 3)
      const mark = target + (width + gap) * 6
      if (delta === 0) {
        const grey = a ? (a[0] + a[1] + a[2]) / 9 : 0
        sheet.set([grey, grey, grey], mark)
        continue
      }
      changed++
      largest = Math.max(largest, delta)
      byDelta[delta > 8 ? 'above 8' : delta > 2 ? '3-8' : delta]++
      sheet.set([255, 40, 40], mark)
      bounds = bounds
        ? [
            Math.min(bounds[0], x),
            Math.min(bounds[1], y),
            Math.max(bounds[2], x),
            Math.max(bounds[3], y),
          ]
        : [x, y, x, y]
    }
  }
  await writePng(output, sheetWidth, height, sheet)
  return {
    changedPixels: changed,
    byDelta,
    comparedPixels: width * height,
    largestDelta: largest,
    bounds,
  }
}
