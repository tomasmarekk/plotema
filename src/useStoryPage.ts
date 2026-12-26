import { useEffect, useState } from "react"
import { call } from "./api"
import type { StoryTest } from "./storyTests"

// Refreshing the list must not switch a reading to the outline or to
// another version of the same test. The writer explicitly picks a new one.
export function readingOptions(
  tests: StoryTest[] | undefined,
  selected: StoryTest | undefined,
  outline: string,
  pick: (test?: StoryTest) => void,
) {
  const key = (test: StoryTest) => test.testId + ":" + test.version
  const value = selected ? key(selected) : "outline"
  const options: Record<string, string> = { outline }
  for (const test of tests ?? []) options[key(test)] = test.name
  if (selected && !options[value]) options[value] = selected.name + " · v" + selected.version
  return {
    value,
    options,
    change: (id: string) => {
      if (id === "outline") pick()
      else {
        const test = tests?.find((row) => key(row) === id)
        if (test) pick(test)
      }
    },
  }
}

// Each page belongs to a particular revision, saved test version and visit.
// Discard delayed results on desktop as well as aborting HTTP requests.
export function useStoryPage<T>(request?: object, action = "scriptStoryPacing") {
  const [answer, show] = useState<{ request: object; data?: T; error?: unknown }>()
  const [retry, refresh] = useState(0)
  useEffect(() => {
    if (!request) return
    const controller = new AbortController()
    const { signal } = controller
    call<T>(action, request, signal).then(
      (data) => {
        if (!signal.aborted) show({ request, data })
      },
      (error) => {
        if (!signal.aborted) show({ request, error })
      },
    )
    return () => controller.abort()
  }, [action, request, retry])
  return {
    ...(answer?.request === request ? answer : undefined),
    reload: () => {
      show(undefined)
      refresh(retry + 1)
    },
  }
}
