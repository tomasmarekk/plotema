// Native textareas expose offsets but no range geometry. Lay out a temporary
// text node with identical metrics, including the rest of the line for
// right-aligned transitions. No text is ever inserted in the real input.
export function caretBox(input: HTMLTextAreaElement, offset: number) {
  const rect = input.getBoundingClientRect()
  const mirror = document.createElement("div")
  const style = getComputedStyle(input)
  for (const prop of [
    "font-family",
    "font-size",
    "font-weight",
    "font-style",
    "font-kerning",
    "font-variant-ligatures",
    "letter-spacing",
    "line-height",
    "text-transform",
    "text-align",
    "word-spacing",
    "word-break",
    "direction",
    "tab-size",
    "padding",
    "white-space",
  ])
    mirror.style.setProperty(prop, style.getPropertyValue(prop))
  Object.assign(mirror.style, {
    position: "fixed",
    left: "0",
    top: "0",
    margin: "0",
    visibility: "hidden",
    whiteSpace: style.whiteSpace === "break-spaces" ? "break-spaces" : "pre-wrap",
    overflowWrap: "break-word",
    width: input.clientWidth + "px",
    boxSizing: "border-box",
    pointerEvents: "none",
    unicodeBidi: "plaintext",
  })
  mirror.setAttribute("aria-hidden", "true")
  const node = document.createTextNode(input.value + "\u200b")
  mirror.appendChild(node)
  document.body.appendChild(mirror)
  try {
    const range = document.createRange()
    range.setStart(node, Math.min(offset, input.value.length))
    range.collapse(true)
    const pos = range.getBoundingClientRect()
    return {
      x: rect.left + pos.left - input.scrollLeft,
      y: rect.top + pos.top - input.scrollTop,
      height: pos.height || parseFloat(style.lineHeight),
    }
  } finally {
    mirror.remove()
  }
}
