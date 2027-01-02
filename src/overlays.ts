// React Aria keeps a dismissed popover in the DOM during its exit animation.
// It must no longer own shortcuts or receive commands through the desktop SDK.
function active(selector: string) {
  return `:is(${selector}):not([data-exiting], [data-exiting] *)`
}

export function activeOverlay(selector: string) {
  return document.querySelector<HTMLElement>(active(selector))
}

export function activeOverlays(selector: string) {
  return document.querySelectorAll<HTMLElement>(active(selector))
}
