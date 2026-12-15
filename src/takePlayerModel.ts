import { releaseAudio } from "./timingSound.ts"

export type TakePreview = { base64: string; peaks?: number[] }

export function decibels(amplitude: number) {
  if (!(amplitude > 0) || !Number.isFinite(amplitude)) return "−∞"
  const level = Math.round(200 * Math.log10(amplitude)) / 10
  return level.toFixed(1).replace("-", "−")
}

// Draw a common, linear full-scale envelope. Independent normalization would
// make a whisper and a shout look equally strong when alternating takes.
export function envelope(peaks?: number[]) {
  if (!peaks?.length) return ""
  const size = Math.min(512, peaks.length)
  let path = ""
  for (let i = 0; i < size; i++) {
    const level = Math.min(255, Math.round(peaks[i]))
    if (level > 0) path += "M" + (i + 0.5) + " " + (255 - level) + "v" + level * 2
  }
  return path
}

// Compare the same elapsed time. When the alternate is shorter, start at
// its beginning rather than seeking into silence beyond the end.
export function switchPosition(clock: number, duration: number) {
  return clock > 0 && clock < duration ? clock : 0
}

export function attachPreview(
  audio: HTMLAudioElement,
  request: Promise<TakePreview>,
  ready: (peaks?: number[]) => void,
  failed: (peaks?: number[]) => void,
) {
  let live = true
  let url = ""
  let waveform: number[] | undefined
  function dispose() {
    if (!live) return
    live = false
    releaseAudio(audio)
    if (url) URL.revokeObjectURL(url)
  }
  function error() {
    if (!live) return
    dispose()
    failed(waveform)
  }
  request
    .then(({ base64, peaks }) => {
      if (!live) return
      waveform = peaks
      const data = atob(base64)
      const buffer = new Uint8Array(data.length)
      for (let i = 0; i < data.length; i++) buffer[i] = data.charCodeAt(i)
      url = URL.createObjectURL(new Blob([buffer], { type: "audio/wav" }))
      audio.onerror = error
      audio.onloadedmetadata = () => {
        if (!live) return
        if (Number.isFinite(audio.duration) && audio.duration > 0) ready(peaks)
        else error()
      }
      audio.src = url
    })
    .catch(error)
  return dispose
}
