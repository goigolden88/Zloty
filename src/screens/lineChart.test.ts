import { describe, expect, it } from 'vitest'
import { DOT_INSET, lineLayout, type LineBox } from './lineChart.ts'

const BOX: LineBox = { width: 320, height: 160, top: 20, bottom: 10, left: 40, right: 10 }
const finite = (numbers: number[]) => numbers.every((value) => Number.isFinite(value))

describe('lineLayout — раскладка линии', () => {
  it('точки по порядку слева направо, крайние — у краёв поля с отступом', () => {
    const layout = lineLayout(
      [
        { x: 0, value: 9000 },
        { x: 10, value: 9500 },
        { x: 30, value: 10000 },
      ],
      BOX,
      { unit: 100 },
    )
    expect(layout.dots.map((dot) => dot.x)).toEqual([BOX.left + DOT_INSET, expect.any(Number), BOX.width - BOX.right - DOT_INSET])
    expect(layout.dots[1]?.x).toBeCloseTo(BOX.left + DOT_INSET + (1 / 3) * (BOX.width - BOX.right - BOX.left - 2 * DOT_INSET))
    // Дороже — выше: y меньше.
    expect(layout.dots[2]?.y).toBeLessThan(layout.dots[0]?.y ?? 0)
    expect(layout.path.startsWith('M')).toBe(true)
    expect(layout.path.split('L')).toHaveLength(3)
    expect(layout.peak).toBe(2)
  })

  it('деления круглые и охватывают все значения', () => {
    const layout = lineLayout(
      [
        { x: 0, value: 9040 },
        { x: 1, value: 10120 },
      ],
      BOX,
      { unit: 100 },
    )
    const values = layout.ticks.map((tick) => tick.value)
    expect(values.length).toBeGreaterThanOrEqual(2)
    expect(values[0]).toBeLessThanOrEqual(9040)
    expect(values[values.length - 1]).toBeGreaterThanOrEqual(10120)
    for (const value of values) expect(value % 100).toBe(0)
    // Деления — в поле графика.
    for (const tick of layout.ticks) {
      expect(tick.y).toBeGreaterThanOrEqual(BOX.top - 0.01)
      expect(tick.y).toBeLessThanOrEqual(BOX.height - BOX.bottom + 0.01)
    }
  })

  it('одна точка — по центру, без деления на ноль', () => {
    const layout = lineLayout([{ x: 5, value: 4750 }], BOX, { unit: 100 })
    const dot = layout.dots[0]
    expect(dot?.x).toBeCloseTo(BOX.left + DOT_INSET + (BOX.width - BOX.right - BOX.left - 2 * DOT_INSET) / 2)
    expect(finite([dot?.x ?? NaN, dot?.y ?? NaN])).toBe(true)
    expect(layout.ticks.length).toBeGreaterThanOrEqual(2)
    expect(layout.peak).toBe(0)
  })

  it('равные значения — шкала раздвинута, точки посередине по высоте', () => {
    const layout = lineLayout(
      [
        { x: 0, value: 10000 },
        { x: 7, value: 10000 },
      ],
      BOX,
      { unit: 100 },
    )
    expect(finite(layout.dots.flatMap((dot) => [dot.x, dot.y]))).toBe(true)
    expect(finite(layout.ticks.map((tick) => tick.y))).toBe(true)
    expect(layout.dots[0]?.y).toBeCloseTo((BOX.top + BOX.height - BOX.bottom) / 2)
  })

  it('равные значения у нуля — шкала не уходит ниже нуля', () => {
    const layout = lineLayout([{ x: 0, value: 0 }], BOX)
    expect(layout.ticks[0]?.value).toBe(0)
    expect(finite(layout.dots.map((dot) => dot.y))).toBe(true)
  })

  it('точки в один день — одна вертикаль, без деления на ноль', () => {
    const layout = lineLayout(
      [
        { x: 3, value: 100 },
        { x: 3, value: 200 },
      ],
      BOX,
    )
    expect(layout.dots[0]?.x).toBe(layout.dots[1]?.x)
    expect(finite(layout.dots.flatMap((dot) => [dot.x, dot.y]))).toBe(true)
  })

  it('точек нет — пусто', () => {
    expect(lineLayout([], BOX)).toEqual({ dots: [], ticks: [], path: '', peak: -1 })
  })
})
