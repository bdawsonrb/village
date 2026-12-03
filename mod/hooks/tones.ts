const RATE = 8000
const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

// Builds a mono 8-bit WAV from (frequency Hz, seconds) notes as base64, since the module has no Buffer or btoa.
function wav(notes: [number, number][]): string {
  const samples: number[] = []
  for (const [freq, secs] of notes) {
    const n = Math.floor(RATE * secs)
    for (let i = 0; i < n; i++) {
      const fade = Math.min(1, (n - i) / 400)
      samples.push(Math.round(128 + 90 * fade * Math.sin((2 * Math.PI * freq * i) / RATE)))
    }
  }
  const head: number[] = []
  const str = (s: string) => head.push(...[...s].map(c => c.charCodeAt(0)))
  const u32 = (v: number) => head.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >> 24) & 255)
  const u16 = (v: number) => head.push(v & 255, (v >> 8) & 255)
  str('RIFF')
  u32(36 + samples.length)
  str('WAVEfmt ')
  u32(16)
  u16(1)
  u16(1)
  u32(RATE)
  u32(RATE)
  u16(1)
  u16(8)
  str('data')
  u32(samples.length)
  const bytes = [...head, ...samples]
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const [a, b, c] = [bytes[i]!, bytes[i + 1], bytes[i + 2]]
    const v = (a << 16) | ((b ?? 0) << 8) | (c ?? 0)
    out += ABC[v >> 18]! + ABC[(v >> 12) & 63]! + (b === undefined ? '=' : ABC[(v >> 6) & 63]!) + (c === undefined ? '=' : ABC[v & 63]!)
  }

  return out
}

// A low two-beat knock for something that needs you, and a rising three-note chime for a finished batch.
export const NEEDS_YOU = { base64: wav([[330, 0.12], [0, 0.05], [330, 0.12]]), mime: 'audio/wav' }
export const ALL_DONE = { base64: wav([[523, 0.12], [659, 0.12], [784, 0.25]]), mime: 'audio/wav' }
