/**
 * 极简零依赖 ISO/IEC 18004 QR Code 编码器（Byte 模式，容错等级 M，支持 Version 1-20，最高 666 字节）。
 * 专用于手机扫码配对链接（如 http://192.168.1.8:8787/pair?code=...）。
 */

interface VersionSpec {
  version: number
  size: number
  dataBytes: number
  ecPerBlock: number
  blocks: Array<{ count: number; dataBytes: number }>
  align: number[]
}

// ISO/IEC 18004 Table 9 (EC Level M, Versions 1..10)
const SPECS: VersionSpec[] = [
  { version: 1, size: 21, dataBytes: 16, ecPerBlock: 10, blocks: [{ count: 1, dataBytes: 16 }], align: [] },
  { version: 2, size: 25, dataBytes: 28, ecPerBlock: 16, blocks: [{ count: 1, dataBytes: 28 }], align: [6, 18] },
  { version: 3, size: 29, dataBytes: 44, ecPerBlock: 26, blocks: [{ count: 1, dataBytes: 44 }], align: [6, 22] },
  { version: 4, size: 33, dataBytes: 64, ecPerBlock: 18, blocks: [{ count: 2, dataBytes: 32 }], align: [6, 26] },
  { version: 5, size: 37, dataBytes: 86, ecPerBlock: 24, blocks: [{ count: 2, dataBytes: 43 }], align: [6, 30] },
  { version: 6, size: 41, dataBytes: 108, ecPerBlock: 16, blocks: [{ count: 4, dataBytes: 27 }], align: [6, 34] },
  { version: 7, size: 45, dataBytes: 124, ecPerBlock: 18, blocks: [{ count: 4, dataBytes: 31 }], align: [6, 22, 38] },
  { version: 8, size: 49, dataBytes: 154, ecPerBlock: 22, blocks: [{ count: 2, dataBytes: 38 }, { count: 2, dataBytes: 39 }], align: [6, 24, 42] },
  { version: 9, size: 53, dataBytes: 182, ecPerBlock: 22, blocks: [{ count: 3, dataBytes: 36 }, { count: 2, dataBytes: 37 }], align: [6, 26, 46] },
  { version: 10, size: 57, dataBytes: 216, ecPerBlock: 26, blocks: [{ count: 4, dataBytes: 43 }, { count: 1, dataBytes: 44 }], align: [6, 28, 50] },
  { version: 11, size: 61, dataBytes: 254, ecPerBlock: 30, blocks: [{ count: 1, dataBytes: 50 }, { count: 4, dataBytes: 51 }], align: [6, 30, 54] },
  { version: 12, size: 65, dataBytes: 290, ecPerBlock: 22, blocks: [{ count: 6, dataBytes: 36 }, { count: 2, dataBytes: 37 }], align: [6, 32, 58] },
  { version: 13, size: 69, dataBytes: 334, ecPerBlock: 22, blocks: [{ count: 8, dataBytes: 37 }, { count: 1, dataBytes: 38 }], align: [6, 34, 62] },
  { version: 14, size: 73, dataBytes: 365, ecPerBlock: 24, blocks: [{ count: 4, dataBytes: 40 }, { count: 5, dataBytes: 41 }], align: [6, 26, 46, 66] },
  { version: 15, size: 77, dataBytes: 415, ecPerBlock: 24, blocks: [{ count: 5, dataBytes: 41 }, { count: 5, dataBytes: 42 }], align: [6, 26, 48, 70] },
  { version: 16, size: 81, dataBytes: 453, ecPerBlock: 28, blocks: [{ count: 7, dataBytes: 45 }, { count: 3, dataBytes: 46 }], align: [6, 26, 50, 74] },
  { version: 17, size: 85, dataBytes: 507, ecPerBlock: 28, blocks: [{ count: 10, dataBytes: 46 }, { count: 1, dataBytes: 47 }], align: [6, 30, 54, 78] },
  { version: 18, size: 89, dataBytes: 563, ecPerBlock: 26, blocks: [{ count: 9, dataBytes: 43 }, { count: 4, dataBytes: 44 }], align: [6, 30, 56, 82] },
  { version: 19, size: 93, dataBytes: 627, ecPerBlock: 26, blocks: [{ count: 3, dataBytes: 44 }, { count: 11, dataBytes: 45 }], align: [6, 30, 58, 86] },
  { version: 20, size: 97, dataBytes: 669, ecPerBlock: 26, blocks: [{ count: 3, dataBytes: 41 }, { count: 13, dataBytes: 42 }], align: [6, 34, 62, 90] },
]

// GF(256) with primitive polynomial 0x11d
const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
{
  let x = 1
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x
    GF_LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]!
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!
}

function rsGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1])
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1)
    const root = GF_EXP[i]!
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]!
      next[j + 1] ^= gfMul(poly[j]!, root)
    }
    poly = next
  }
  return poly
}

function rsRemainder(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGenerator(ecLen)
  const rem = new Uint8Array(ecLen)
  for (const byte of data) {
    const factor = byte ^ rem[0]!
    rem.copyWithin(0, 1)
    rem[ecLen - 1] = 0
    if (factor !== 0) {
      for (let i = 0; i < ecLen; i++) {
        rem[i] ^= gfMul(gen[i + 1]!, factor)
      }
    }
  }
  return rem
}

function pickSpec(byteLen: number): VersionSpec {
  for (const spec of SPECS) {
    const countBits = spec.version <= 9 ? 8 : 16
    const overheadBits = 4 + countBits
    const capBytes = Math.floor((spec.dataBytes * 8 - overheadBits) / 8)
    if (byteLen <= capBytes) return spec
  }
  throw new Error('QR payload too long (max 666 bytes)')
}

function encodeCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const bits: number[] = []
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1)
  }
  // Mode 0100 (Byte)
  pushBits(0b0100, 4)
  pushBits(bytes.length, spec.version <= 9 ? 8 : 16)
  for (const b of bytes) pushBits(b, 8)

  const totalDataBits = spec.dataBytes * 8
  const terminator = Math.min(4, totalDataBits - bits.length)
  for (let i = 0; i < terminator; i++) bits.push(0)
  while (bits.length % 8 !== 0) bits.push(0)

  const data = new Uint8Array(spec.dataBytes)
  for (let i = 0; i < bits.length / 8; i++) {
    let v = 0
    for (let b = 0; b < 8; b++) v = (v << 1) | bits[i * 8 + b]!
    data[i] = v
  }
  const padBytes = [0xec, 0x11]
  for (let i = bits.length / 8, p = 0; i < spec.dataBytes; i++, p = 1 - p) {
    data[i] = padBytes[p]!
  }

  // Split into RS blocks & interleave
  const dataBlocks: Uint8Array[] = []
  const ecBlocks: Uint8Array[] = []
  let offset = 0
  for (const grp of spec.blocks) {
    for (let i = 0; i < grp.count; i++) {
      const blk = data.subarray(offset, offset + grp.dataBytes)
      offset += grp.dataBytes
      dataBlocks.push(blk)
      ecBlocks.push(rsRemainder(blk, spec.ecPerBlock))
    }
  }

  const out: number[] = []
  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length))
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) if (i < blk.length) out.push(blk[i]!)
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const ec of ecBlocks) out.push(ec[i]!)
  }
  return new Uint8Array(out)
}

function formatBits(mask: number): number {
  // EC Level M = 00
  const data = (0b00 << 3) | mask
  let rem = data << 10
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10)
  }
  return ((data << 10) | rem) ^ 0x5412
}

function versionBits(version: number): number {
  let rem = version << 12
  for (let i = 17; i >= 12; i--) {
    if ((rem >>> i) & 1) rem ^= 0x1f25 << (i - 12)
  }
  return (version << 12) | rem
}

function maskCond(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0: return (r + c) % 2 === 0
    case 1: return r % 2 === 0
    case 2: return c % 3 === 0
    case 3: return (r + c) % 3 === 0
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0
    default: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
  }
}

function penalty(grid: boolean[][]): number {
  const n = grid.length
  let score = 0
  for (let r = 0; r < n; r++) {
    let run = 1
    for (let c = 1; c < n; c++) {
      if (grid[r]![c] === grid[r]![c - 1]) {
        run++
        if (run === 5) score += 3
        else if (run > 5) score += 1
      } else run = 1
    }
  }
  for (let c = 0; c < n; c++) {
    let run = 1
    for (let r = 1; r < n; r++) {
      if (grid[r]![c] === grid[r - 1]![c]) {
        run++
        if (run === 5) score += 3
        else if (run > 5) score += 1
      } else run = 1
    }
  }
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = grid[r]![c]
      if (v === grid[r]![c + 1] && v === grid[r + 1]![c] && v === grid[r + 1]![c + 1]) score += 3
    }
  }
  // N3: Finder-like 1:1:3:1:1 with 4 light modules on either side, including quiet zone (+40)
  const at = (line: boolean[], idx: number) => (idx >= 0 && idx < n ? line[idx]! : false)
  const isFinderLike = (line: boolean[], i: number) =>
    (at(line, i) && !at(line, i + 1) && at(line, i + 2) && at(line, i + 3) && at(line, i + 4) && !at(line, i + 5) && at(line, i + 6) &&
      !at(line, i + 7) && !at(line, i + 8) && !at(line, i + 9) && !at(line, i + 10)) ||
    (!at(line, i) && !at(line, i + 1) && !at(line, i + 2) && !at(line, i + 3) &&
      at(line, i + 4) && !at(line, i + 5) && at(line, i + 6) && at(line, i + 7) && at(line, i + 8) && !at(line, i + 9) && at(line, i + 10))
  for (let r = 0; r < n; r++) {
    const row = grid[r]!
    for (let c = -4; c <= n - 7; c++) if (isFinderLike(row, c)) score += 40
  }
  for (let c = 0; c < n; c++) {
    const col = grid.map((row) => row[c]!)
    for (let r = -4; r <= n - 7; r++) if (isFinderLike(col, r)) score += 40
  }
  // N4: Dark module balance (+10 per 5% deviation from 50%)
  let darkCount = 0
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (grid[r]![c]) darkCount++
  score += Math.floor(Math.abs((darkCount * 100) / (n * n) - 50) / 5) * 10
  return score
}

export function encodeQrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text)
  const spec = pickSpec(bytes.length)
  const n = spec.size
  const codewords = encodeCodewords(bytes, spec)

  const base: boolean[][] = Array.from({ length: n }, () => Array<boolean>(n).fill(false))
  const isFunc: boolean[][] = Array.from({ length: n }, () => Array<boolean>(n).fill(false))

  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r < 0 || c < 0 || r >= n || c >= n) return
    base[r]![c] = dark
    isFunc[r]![c] = true
  }

  // Finder patterns + separators
  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr
        const c = left + dc
        if (r < 0 || c < 0 || r >= n || c >= n) continue
        const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
        const dark =
          inBox &&
          (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4))
        setFunc(r, c, dark)
      }
    }
  }
  drawFinder(0, 0)
  drawFinder(0, n - 7)
  drawFinder(n - 7, 0)

  // Timing patterns
  for (let i = 8; i < n - 8; i++) {
    setFunc(6, i, i % 2 === 0)
    setFunc(i, 6, i % 2 === 0)
  }

  // Alignment patterns (skip only the 3 finder-overlapping corners)
  for (let ri = 0; ri < spec.align.length; ri++) {
    for (let ci = 0; ci < spec.align.length; ci++) {
      const last = spec.align.length - 1
      if ((ri === 0 && ci === 0) || (ri === 0 && ci === last) || (ri === last && ci === 0)) continue
      const r = spec.align[ri]!
      const c = spec.align[ci]!
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1
          setFunc(r + dr, c + dc, dark)
        }
      }
    }
  }

  // Reserve format info + dark module
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      isFunc[8]![i] = true
      isFunc[i]![8] = true
    }
  }
  for (let i = 0; i < 8; i++) {
    isFunc[8]![n - 1 - i] = true
    isFunc[n - 1 - i]![8] = true
  }
  setFunc(n - 8, 8, true)

  // Version info (v >= 7)
  if (spec.version >= 7) {
    const vb = versionBits(spec.version)
    for (let i = 0; i < 18; i++) {
      const bit = ((vb >>> i) & 1) === 1
      const a = Math.floor(i / 3)
      const b = n - 11 + (i % 3)
      setFunc(a, b, bit)
      setFunc(b, a, bit)
    }
  }

  // Place data bits in zigzag columns
  let bitIdx = 0
  const totalBits = codewords.length * 8
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    const upward = ((right + 1) & 2) === 0
    for (let step = 0; step < n; step++) {
      const r = upward ? n - 1 - step : step
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx
        if (isFunc[r]![c]) continue
        let dark = false
        if (bitIdx < totalBits) {
          dark = ((codewords[bitIdx >>> 3]! >>> (7 - (bitIdx & 7))) & 1) === 1
          bitIdx++
        }
        base[r]![c] = dark
      }
    }
  }

  // Evaluate all 8 masks & pick lowest penalty
  let bestGrid = base
  let bestScore = Infinity
  for (let mask = 0; mask < 8; mask++) {
    const grid = base.map((row, r) => row.map((v, c) => (isFunc[r]![c] ? v : maskCond(mask, r, c) ? !v : v)))
    const fb = formatBits(mask)
    // Top-left & split format bits
    for (let i = 0; i <= 5; i++) grid[8]![i] = ((fb >>> (14 - i)) & 1) === 1
    grid[8]![7] = ((fb >>> 8) & 1) === 1
    grid[8]![8] = ((fb >>> 7) & 1) === 1
    grid[7]![8] = ((fb >>> 6) & 1) === 1
    for (let i = 9; i < 15; i++) grid[14 - i]![8] = ((fb >>> (14 - i)) & 1) === 1

    for (let i = 0; i < 8; i++) grid[8]![n - 1 - i] = ((fb >>> i) & 1) === 1
    for (let i = 0; i < 7; i++) grid[n - 7 + i]![8] = ((fb >>> (8 + i)) & 1) === 1

    const s = penalty(grid)
    if (s < bestScore) {
      bestScore = s
      bestGrid = grid
    }
  }

  return bestGrid
}
