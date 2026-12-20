import { useEffect, useRef, useState } from 'react'
import { lineLayout, type LineBox } from './lineChart.ts'

/**
 * График линией — свой SVG, без библиотек (CLAUDE.md; Р-57 «Делу Время»),
 * рядом с `BarChart` ядра по виду: те же классы осей и подписей, ширина
 * по контейнеру. Про данные ничего не знает: точки, подписи и тексты
 * ему дают готовыми. Раскладка — `lineChart.ts`, чистой функцией с тестом.
 *
 * Подписано только наибольшее значение; остальные — деления оси и касание:
 * тап по точке называет её дату и значение строкой под графиком. У каждой
 * точки есть `title` — его читает экранный диктор.
 */

export type LineItem = {
  /** Положение по горизонтали — по порядку: день. */
  x: number
  value: number
  /** Что сказать о точке: «03.09.2026 — 100,00 ₽ за кг или л». */
  title: string
}

const MARGIN = { top: 20, bottom: 8, right: 6 }
/** Ширина знака подписи деления при шрифте оси 11 px — с запасом. */
const CHAR_WIDTH = 7

/** Ширина контейнера: SVG рисуется в пикселях, чтобы шрифт не рос с экраном. */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const node = ref.current
    if (!node) return
    const measure = () => setWidth(Math.floor(node.getBoundingClientRect().width))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  return { ref, width }
}

export function LineChart({
  items,
  label,
  tickText,
  peakText,
  height = 160,
  ticks = 3,
  unit = 1,
}: {
  items: readonly LineItem[]
  /** Что на графике — для чтения с экрана. */
  label: string
  tickText: (value: number) => string
  peakText: (value: number) => string
  height?: number
  ticks?: number
  /** Единица делений: шаг кратен ей. */
  unit?: number
}) {
  const { ref, width } = useWidth()
  const [picked, setPicked] = useState<number | null>(null)

  // Поле слева — под самую длинную подпись деления: сначала деления без
  // поля, затем раскладка с ним. Подписи не вылезают за край экрана.
  const probe = lineLayout(items, { width: Math.max(width, 1), height, left: 0, ...MARGIN }, { ticks, unit })
  const longest = Math.max(0, ...probe.ticks.map((tick) => tickText(tick.value).length))
  const left = longest * CHAR_WIDTH + 8
  const box: LineBox = { width, height, left, ...MARGIN }
  const layout = width > 0 ? lineLayout(items, box, { ticks, unit }) : null
  const shown = picked === null ? null : items[picked]

  return (
    <div ref={ref} className="chart">
      {layout && (
        <svg className="chart__svg" width={width} height={height} role="img" aria-label={label}>
          {layout.ticks.map((tick) => (
            <g key={tick.value} className="chart__grid">
              <line x1={left} x2={width - MARGIN.right} y1={tick.y} y2={tick.y} />
              <text x={left - 6} y={tick.y} textAnchor="end" dominantBaseline="middle">
                {tickText(tick.value)}
              </text>
            </g>
          ))}
          <path className="line-chart__path" d={layout.path} />
          {layout.dots.map((dot) => {
            const item = items[dot.index]
            if (!item) return null
            // Подпись наибольшего не вылезает за край: у краёв прижимается к точке.
            const edge = dot.x < width / 4 ? 'start' : dot.x > (width * 3) / 4 ? 'end' : 'middle'
            return (
              <g
                key={dot.index}
                className="line-chart__dot"
                role="button"
                tabIndex={0}
                aria-label={item.title}
                onClick={() => setPicked(dot.index)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') setPicked(dot.index)
                }}
              >
                <circle className="line-chart__hit" cx={dot.x} cy={dot.y} r={16} />
                <circle
                  className={picked === dot.index ? 'line-chart__mark line-chart__mark--picked' : 'line-chart__mark'}
                  cx={dot.x}
                  cy={dot.y}
                  r={picked === dot.index ? 6 : 4}
                />
                {dot.index === layout.peak && (
                  <text className="chart__value" x={dot.x} y={dot.y - 10} textAnchor={edge}>
                    {peakText(item.value)}
                  </text>
                )}
                <title>{item.title}</title>
              </g>
            )
          })}
        </svg>
      )}
      <p className="basis" aria-live="polite">
        {shown ? shown.title : 'коснитесь точки — дата и цена'}
      </p>
    </div>
  )
}
