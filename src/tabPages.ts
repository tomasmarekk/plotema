// Keep each tab on a single page. Spreading a little spare space across
// the row avoids changing the touch target as the tab becomes selected.
export function tabPages(width: number, labels: number[], arrow: number) {
  const full = Math.max(1, Math.floor(width))
  const natural = labels.map((n) => Math.max(1, Math.ceil(n)))
  const overflow = natural.reduce((total, size) => total + size, 0) > full
  const viewport = Math.max(1, full - (overflow ? arrow * 2 : 0))
  const sizes: number[] = []
  const starts: number[] = []
  let gap = 0
  for (let first = 0; first < natural.length;) {
    starts.push(first)
    let room = viewport
    do {
      const size = Math.min(viewport, natural[sizes.length])
      sizes.push(size)
      room -= size
    } while (sizes.length < natural.length && natural[sizes.length] <= room)
    const last = sizes.length === natural.length
    if (!last || (overflow && room < viewport * 0.3)) {
      for (let i = first; i < sizes.length; i++) {
        const extra = Math.floor(room / (sizes.length - i))
        sizes[i] += extra
        room -= extra
      }
    }
    if (last && overflow) gap = room
    first = sizes.length
  }
  return { viewport, sizes, starts, gap }
}
