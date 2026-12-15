import { Emphasized } from "./Emphasized"
import { Fragment, memo, useEffect, useState } from "react"
import { createPortal, flushSync } from "react-dom"
import { useT } from "./i18n"
import { editionColors, type EditionColor } from "./editions"
import type { ProofPage, Layout, Paper } from "./pageProof"
import "./pageProof.css"

export const Sheet = memo(function Sheet({ page, layout }: { page: ProofPage; layout: Layout }) {
  const t = useT()
  const color = page.lines
    .find((l) => l.kind === "revision" && l.y === 36)
    ?.text.split(" ")[0]
    .toLowerCase()
  const fill = color && Object.hasOwn(editionColors, color) ? editionColors[color as EditionColor] : undefined
  return (
    <svg
      className="proof-paper"
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      role="group"
      aria-label={page.number ? t("spPage") + " " + (page.label ?? page.number) : t("spTitlePage")}
    >
      {fill && <rect x={90} y={26} width={10} height={10} fill={fill} stroke="#666" strokeWidth={0.5} />}
      {page.lines.map((l, i) => (
        <Fragment key={i}>
          {l.highlight && l.width ? (
            <rect fill="#FFE082" x={l.x} y={l.y - 9} width={l.width} height={12} />
          ) : null}
          <text
            x={l.x}
            y={l.y}
            textLength={l.width}
            lengthAdjust="spacingAndGlyphs"
            fontWeight={l.bold ? 700 : 400}
            data-kind={l.kind}
            xmlSpace="preserve"
          >
            <Emphasized text={l.text} emphasis={l.emphasis} svg />
          </text>
        </Fragment>
      ))}
    </svg>
  )
})

export function PrintSheets({ layout, pages, paper }: { layout?: Layout; pages: ProofPage[]; paper: Paper }) {
  const [printing, print] = useState(false)
  useEffect(() => {
    function before() {
      flushSync(() => print(true))
    }
    function after() {
      print(false)
    }
    window.addEventListener("beforeprint", before)
    window.addEventListener("afterprint", after)
    return () => {
      window.removeEventListener("beforeprint", before)
      window.removeEventListener("afterprint", after)
    }
  }, [])

  if (!printing || !layout) return null
  return createPortal(
    <div className={"proof-print proof-" + paper}>
      {pages.map((p) => (
        <Sheet key={p.number} page={p} layout={layout} />
      ))}
    </div>,
    document.body,
  )
}
