import { describe, expect, it } from 'vitest'
import type { Currency, LineMark, Person, Receipt, ReceiptLine, Room, RoomEvent, RoomSpend } from '../app/model.ts'
import { sharesOf } from '../modules/debts/split.ts'
import { receiptShares, splitOf, type SplitDebts } from './receipt-split.ts'
import { receiptText } from './receipt-text.ts'

/** Всё выдумано: кафе, люди, суммы (CLAUDE.md, «Личные данные»). */
const NOW = '2026-12-22T10:00:00.000Z'
const RUB: Currency = { id: 'c', updatedAt: NOW, code: 'RUB', name: 'Рубль', decimals: 2, order: 0 }
const people: Person[] = [
  { id: 'me', updatedAt: NOW, name: 'Аня', self: true },
  { id: 'borya', updatedAt: NOW, name: 'Боря' },
  { id: 'vera', updatedAt: NOW, name: 'Вера' },
]
const ALL = people.map((each) => each.id)
const room: Room = { id: 'room', updatedAt: NOW, name: 'Пятничные', currency: 'RUB', personIds: ALL }
const event: RoomEvent = { id: 'event', updatedAt: NOW, roomId: 'room', name: 'Ужин', date: '2026-12-20', personIds: ALL }

const line = (product: string, sum: number, who: LineMark[] = [], over: Partial<ReceiptLine> = {}): ReceiptLine => ({
  text: product.toUpperCase(),
  product,
  qty: 1,
  unit: 'pcs',
  sum,
  ...(who.length > 0 ? { who } : {}),
  ...over,
})
const by = (...ids: string[]): LineMark[] => ids.map((personId) => ({ personId }))

/** Разделённый чек и его текст — строками, с обычными пробелами вместо неразрывных. */
function made(lines: ReceiptLine[], over: { total?: number; payerId?: string; spend?: Partial<RoomSpend> } = {}) {
  const sum = lines.reduce((all, each) => all + (each.discount ? -each.sum : each.sum), 0)
  const receipt: Receipt = {
    id: 'r1',
    updatedAt: NOW,
    date: '2026-12-20',
    shop: 'Кафе «Ромашка»',
    accountId: 'Синий банк',
    categoryId: 'Развлечения',
    total: { amount: over.total ?? sum, currency: 'RUB' },
    lines,
    ext: 'x1',
  }
  const payerId = over.payerId ?? 'me'
  const spend: RoomSpend = {
    id: 'r1',
    updatedAt: NOW,
    eventId: 'event',
    date: receipt.date,
    title: receipt.shop,
    payerId,
    amount: receipt.total.amount,
    split: [...receiptShares(receipt, ALL, payerId)].map(([personId, share]) => ({ personId, share })),
    ...over.spend,
  }
  const debts: SplitDebts = { people, rooms: [room], roomEvents: [event], roomSpends: [spend] }
  const split = splitOf(receipt, debts)
  if (!split) throw new Error('чек не разделён')
  const text = receiptText({ receipt, split, people, currency: RUB }).replace(/[  ]/g, ' ')
  return { spend, text, rows: text.trimEnd().split('\n') }
}

describe('разделённый чек текстом друзьям (Р-71)', () => {
  it('целиком: магазин, дата, итог, кто платил, люди со строками, «на всех», кто кому', () => {
    const { text } = made(
      [
        line('Пиво', 90000, [{ personId: 'borya', parts: 2 }, { personId: 'vera' }], { qty: 3 }),
        line('Стейк', 60000, by('borya')),
        line('Закуски', 30000, by('me', 'borya', 'vera')),
        line('Пицца', 45000),
      ],
      { payerId: 'borya' },
    )
    expect(text).toBe(
      [
        'Кафе «Ромашка», 20.12.2026 — 2 250,00 ₽',
        'Кто платил: Боря',
        '',
        'Аня — 250,00 ₽: 1/3 от «Закуски»',
        'Боря — 1 450,00 ₽: Пиво ×2, Стейк, 1/3 от «Закуски»',
        'Вера — 550,00 ₽: Пиво, 1/3 от «Закуски»',
        'На всех поровну: Пицца',
        '',
        'За этот чек:',
        'Аня → Боря: 250,00 ₽',
        'Вера → Боря: 550,00 ₽',
        '',
      ].join('\n'),
    )
  })

  it('части: целые штуки — штуками, иначе долей; весовое — без количества', () => {
    const { rows } = made([
      line('Роллы', 80000, by('me', 'borya'), { qty: 4 }),
      line('Чай', 30000, by('me', 'borya'), { qty: 3 }),
      line('Сок', 20000, [{ personId: 'vera', parts: 1 }], { qty: 2 }),
      line('Рыба', 50000, by('vera'), { qty: 0.45, unit: 'kg' }),
      line('Вода', 6000, [], { qty: 2 }),
    ])
    expect(rows).toContain('Аня — 570,00 ₽: Роллы ×2, 1/2 от «Чай ×3»')
    expect(rows).toContain('Вера — 720,00 ₽: Сок ×2, Рыба')
    expect(rows).toContain('На всех поровну: Вода ×2')
  })

  it('скидка и обслуживание — одной строкой; нет их — нет и строки', () => {
    const dishes = [line('Суп', 30000, by('me')), line('Торт', 10000, by('vera'))]
    const both = made([...dishes, line('Скидка', 4000, [], { discount: true })], { total: 42000 })
    expect(both.rows).toContain('По доле съеденного: скидка −40,00 ₽, обслуживание +60,00 ₽')
    expect(made(dishes, { total: 39000 }).rows).toContain('По доле съеденного: разница с итогом −10,00 ₽')
    expect(made(dishes).text).not.toContain('По доле')
  })

  it('взявший ноль назван с нулём, но никому не должен', () => {
    const { rows } = made([line('Торт', 10000, by('me'))])
    expect(rows).toContain('Боря — 0,00 ₽')
    expect(rows.at(-1)).toBe('За этот чек никто никому не должен.')
  })

  it('доли поправлены в комнате — только суммы: ни строк, ни «на всех»', () => {
    const { rows } = made([line('Суп', 30000, by('me')), line('Пицца', 30000)], {
      spend: { split: [{ personId: 'me', share: 20000 }, { personId: 'borya', share: 40000 }] },
    })
    expect(rows).toEqual([
      'Кафе «Ромашка», 20.12.2026 — 600,00 ₽',
      'Кто платил: Аня',
      '',
      'Аня — 200,00 ₽',
      'Боря — 400,00 ₽',
      '',
      'За этот чек:',
      'Боря → Аня: 400,00 ₽',
    ])
  })

  it('суммы текста равны долям траты, вместе — итогу; счёта, категории и комнаты нет', () => {
    const { spend, text, rows } = made(
      [line('Чай', 10001, by('borya', 'vera')), line('Пицца', 50000), line('Скидка', 777, [], { discount: true })],
      { payerId: 'vera', total: 61111 },
    )
    const kopecks = (row: string) => Number((/ — ([\d ]+,\d\d) ₽/.exec(row)?.[1] ?? '').replace(/ /g, '').replace(',', ''))
    const shown = people.map((each) => kopecks(rows.find((row) => row.startsWith(`${each.name} — `)) ?? ''))
    expect(shown).toEqual([...sharesOf(spend).values()])
    expect(shown.reduce((sum, each) => sum + each, 0)).toBe(61111)
    for (const secret of ['Синий банк', 'Развлечения', 'Пятничные', 'Ужин']) expect(text).not.toContain(secret)
  })
})
