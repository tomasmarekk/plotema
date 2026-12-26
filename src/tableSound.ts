import { localVoices, speechParts } from "./tableRead.ts"
import { releaseAudio } from "./timingSound.ts"

type Finish = (failed?: boolean) => void

// Cancel only our active speech. An old end/error event must never advance
// the next line, including during a rapid jump or after leaving the reader.
export function speakLocal(
  synth: SpeechSynthesis | undefined,
  key: string,
  text: string,
  rate: number,
  finish: Finish,
) {
  let closed = false
  let pending: SpeechSynthesisUtterance | undefined
  let timer: ReturnType<typeof setTimeout>
  const parts = speechParts(text)
  function stop() {
    closed = true
    clearTimeout(timer)
    if (pending) {
      pending.onend = null
      pending.onerror = null
      pending = undefined
      synth?.cancel()
    }
  }
  function failed() {
    if (closed) return
    stop()
    finish(true)
  }
  function next() {
    if (closed) return
    clearTimeout(timer)
    const word = parts.next()
    if (word.done) {
      closed = true
      finish()
      return
    }
    const voice = localVoices(synth).get(key)
    if (!synth || !voice || synth.speaking || synth.pending) {
      failed()
      return
    }
    try {
      const phrase = new SpeechSynthesisUtterance(word.value)
      phrase.voice = voice
      phrase.lang = voice.lang
      phrase.rate = rate
      phrase.onend = () => {
        if (pending !== phrase) return
        pending = undefined
        clearTimeout(timer)
        timer = setTimeout(next, 0)
      }
      phrase.onerror = () => {
        if (pending === phrase) failed()
      }
      timer = setTimeout(failed, 120000)
      pending = phrase
      synth.speak(phrase)
    } catch {
      failed()
    }
  }
  next()
  return stop
}

export function playTake(
  load: () => Promise<string>,
  offset: number,
  ms: number | undefined,
  rate: number,
  finish: Finish,
  create: () => HTMLAudioElement = () => new Audio(),
) {
  let audio: HTMLAudioElement | undefined,
    url: string | undefined,
    closed = false
  let watchdog = setTimeout(() => end(true), 30000)
  let limit: ReturnType<typeof setTimeout>
  function stop() {
    if (closed) return
    closed = true
    clearTimeout(watchdog)
    clearTimeout(limit)
    if (audio) {
      audio.onplaying = audio.onwaiting = audio.ontimeupdate = null
      releaseAudio(audio)
    }
    if (url) URL.revokeObjectURL(url)
  }
  function end(failed = false) {
    if (closed) return
    stop()
    finish(failed)
  }
  function wait() {
    clearTimeout(limit)
    clearTimeout(watchdog)
    watchdog = setTimeout(() => end(true), 30000)
  }
  function running() {
    if (closed || !audio) return
    clearTimeout(limit)
    clearTimeout(watchdog)
    // A translated take is a separate file with no source trim or duration limit.
    if (ms === undefined) return
    const left = offset + ms - audio.currentTime * 1000
    if (left <= 0) end()
    else limit = setTimeout(() => end(), left / rate)
  }
  async function start() {
    try {
      const src = await load()
      if (closed) {
        URL.revokeObjectURL(src)
        return
      }
      url = src
      const clip = (audio = create())
      clip.onerror = () => end(true)
      clip.onended = () => end()
      clip.onwaiting = wait
      clip.onplaying = running
      clip.ontimeupdate = () => {
        if (ms !== undefined && clip.currentTime * 1000 >= offset + ms) end()
      }
      clip.onloadedmetadata = () => {
        if (closed) return
        if (clip.duration * 1000 <= offset) {
          end(true)
          return
        }
        try {
          clip.playbackRate = rate
          clip.currentTime = offset / 1000
          void clip.play().catch(() => end(true))
        } catch {
          end(true)
        }
      }
      clip.src = src
    } catch {
      end(true)
    }
  }
  void start()
  return stop
}
