import { execFileSync } from 'node:child_process'

const OEM_ENCODINGS: Record<number, string> = {
  932: 'shift_jis', 936: 'gbk', 949: 'euc-kr', 950: 'big5', 65001: 'utf-8',
  1250: 'windows-1250', 1251: 'windows-1251', 1252: 'windows-1252', 1253: 'windows-1253',
  1254: 'windows-1254', 1255: 'windows-1255', 1256: 'windows-1256', 1257: 'windows-1257', 1258: 'windows-1258',
}
let consoleEncoding: string | null = null

export function consoleOutputEncoding(platform: string = process.platform): string {
  if (platform !== 'win32') return 'utf-8'
  if (consoleEncoding !== null) return consoleEncoding
  consoleEncoding = 'utf-8'
  try {
    const out = execFileSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', 'chcp'], { encoding: 'utf8', windowsHide: true, timeout: 5_000 })
    const mapped = OEM_ENCODINGS[Number(/([0-9]{3,5})/.exec(out)?.[1])]
    if (mapped !== undefined) consoleEncoding = mapped
  } catch {}
  return consoleEncoding
}

export function decodeConsoleLine(bytes: Buffer, encoding: string = consoleOutputEncoding()): string {
  const text = bytes.toString('utf8')
  if (encoding === 'utf-8' || !text.includes('\uFFFD')) return text
  try {
    const alt = new TextDecoder(encoding).decode(bytes)
    return alt.includes('\uFFFD') ? text : alt
  } catch { return text }
}

export function makeLineDecoder(encoding: string): { push: (chunk: Buffer) => string; flush: () => string } {
  let rest: Buffer = Buffer.alloc(0)
  return {
    push(chunk: Buffer): string {
      rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk])
      if (encoding === 'utf-8') {
        const lastNl = rest.lastIndexOf(0x0a)
        if (lastNl < 0) return ''
        const out = rest.toString('utf8', 0, lastNl + 1)
        rest = rest.subarray(lastNl + 1)
        return out
      }
      let out = ''
      let start = 0
      for (let nl = rest.indexOf(0x0a, start); nl >= 0; nl = rest.indexOf(0x0a, start)) {
        out += decodeConsoleLine(rest.subarray(start, nl + 1), encoding)
        start = nl + 1
      }
      if (start > 0) rest = rest.subarray(start)
      return out
    },
    flush(): string {
      if (rest.length === 0) return ''
      const out = decodeConsoleLine(rest, encoding)
      rest = Buffer.alloc(0)
      return out
    },
  }
}
