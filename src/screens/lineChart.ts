/**
 * Геометрия линии (Р-66): масштаб, деления и координаты точек — чистыми
 * числами, без React и без данных модулей. SVG рисует `LineChart.tsx`.
 *
 * Линия цен не идёт от нуля, как столбцы: разница «90 ₽ → 100 ₽» на оси
 * от нуля была бы едва видна. Шкала — от круглого деления ниже наименьшего
 * до круглого деления выше наибольшего; шаг — тот же, что у столбцов ядра
 * (`niceStep`, 1–2–5).
 */

import { niceStep } from '../shared/ui/bars.ts'

/** Поле графика: размеры и отступы под подписи. */
export type LineBox = { width: number; height: number; top: number; bottom: number; left: number; right: number }

/** Точка на входе: `x` — любое число по порядку (день), `value` — значение. */
export type LineInput = { x: number; value: number }

export type LineDot = { index: number; x: number; y: number; value: number }

export type LineTick = { value: number; y: number }

export type LineLayout = {
  dots: LineDot[]
  ticks: LineTick[]
  /** Ломаная через точки: `M…L…`; точек нет — пустая строка. */
  path: string
  /** Индекс наибольшего значения — его подписывают; точек нет — −1. */
  peak: number
}

/** Точка не прижимается к краю поля: кружок и цель касания видны целиком. */
export const DOT_INSET = 10

const round = (value: number) => Math.round(value * 100) / 100

/**
 * Раскладка точек по полю. `ticks` — сколько делений хотя бы, `unit` —
 * шаг кратен ему (копейки на оси рублей не нужны).
 *
 * Одна точка или все в один день — по центру по горизонтали; все значения
 * равны — шкала раздвигается на шаг в обе стороны: деления на ноль нет.
 */
export function lineLayout(
  items: readonly LineInput[],
  box: LineBox,
  options: { ticks?: number; unit?: number } = {},
): LineLayout {
  if (items.length === 0) return { dots: [], ticks: [], path: '', peak: -1 }

  const count = Math.max(1, options.ticks ?? 3)
  const unit = options.unit ?? 1
  const values = items.map((item) => item.value)
  const min = Math.min(...values)
  const max = Math.max(...values)
  const step = niceStep(max - min, count, unit)
  let low = Math.floor(min / step) * step
  let high = Math.ceil(max / step) * step
  if (high === low) {
    high += step
    low = min >= 0 ? Math.max(0, low - step) : low - step
  }

  const baseline = box.height - box.bottom
  const plot = baseline - box.top
  const yOf = (value: number) => baseline - ((value - low) / (high - low)) * plot

  const xs = items.map((item) => item.x)
  const first = Math.min(...xs)
  const last = Math.max(...xs)
  const from = box.left + DOT_INSET
  const span = Math.max(0, box.width - box.right - DOT_INSET - from)
  const xOf = (x: number) => (last === first ? from + span / 2 : from + ((x - first) / (last - first)) * span)

  const dots = items.map((item, index) => ({ index, x: xOf(item.x), y: yOf(item.value), value: item.value }))
  const path = dots.map((dot, index) => `${index === 0 ? 'M' : 'L'}${round(dot.x)},${round(dot.y)}`).join('')

  const ticks: LineTick[] = []
  for (let value = low; value <= high + step / 2; value += step) ticks.push({ value, y: yOf(value) })

  let peak = 0
  values.forEach((value, index) => {
    if (value > (values[peak] ?? -Infinity)) peak = index
  })

  return { dots, ticks, path, peak }
}
