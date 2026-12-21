import type { Page } from "@playwright/test"

export function wave() {
  const rate = 8000
  const wav = Buffer.alloc(44 + rate * 2 * 3)
  wav.write("RIFF", 0)
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write("WAVEfmt ", 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(rate, 24)
  wav.writeUInt32LE(rate * 2, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write("data", 36)
  wav.writeUInt32LE(wav.length - 44, 40)
  for (let i = 0; i < 3 * rate; i++) {
    const t = i / rate
    wav.writeInt16LE(
      Math.round(600 * Math.sin(440 * Math.PI * t) * Math.sin(4 * Math.PI * t) * Math.exp(-t)),
      44 + i * 2,
    )
  }
  return wav.toString("base64")
}

export async function probeWave(page: Page, encoded: string) {
  // Probe the same PCM independently. Some ports report "probably" from
  // canPlayType but return MEDIA_ERR_SRC_NOT_SUPPORTED on a valid WAV.
  return page.evaluate(async (base64) => {
    const url = URL.createObjectURL(
      new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type: "audio/wav" }),
    )
    const result = await new Promise<number>((resolve) => {
      const probe = new Audio()
      probe.preload = "metadata"
      probe.onloadedmetadata = () => resolve(0)
      probe.onerror = () => resolve(probe.error?.code ?? -1)
      probe.src = url
    })
    URL.revokeObjectURL(url)
    return result
  }, encoded)
}
