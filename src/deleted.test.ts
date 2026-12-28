import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { SYNCED_STORES, type Account, type Balance, type Category, type Currency, type Entry, type Note, type Recurring } from './app/model.ts'
import { DELETED_SOFT, deletedRows, MAYBE_MERGED } from './deleted.ts'
import { snapshotRemoval } from './modules/capital/row.ts'
import type { Data } from './registry.ts'
import { deletions } from './shared/core/deleted.ts'
import { MERGE_DAYS, mergeEntries } from './summary/entry-merge.ts'

/** Всё выдумано: счета, суммы, названия (CLAUDE.md, «Личные данные»). */
const AT = '2026-12-01T10:00:00.000Z'
const GONE_AT = '2026-12-19T10:00:00.000Z'
const LATER = '2026-12-21T10:00:00.000Z'

const RUB: Currency = { id: 'c-rub', updatedAt: AT, code: 'RUB', name: 'Рубль', decimals: 2, order: 0 }
const BANK: Account = { id: 'bank', updatedAt: AT, name: 'Синий банк', currency: 'RUB', kind: 'savings', order: 0 }
const FOOD: Category = { id: 'food', updatedAt: AT, name: 'Еда', side: 'expense', order: 0 }

function entry(over: Partial<Entry> = {}): Entry {
  return {
    id: 'e1',
    updatedAt: AT,
    kind: 'expense',
    accountId: BANK.id,
    money: { amount: 54000, currency: 'RUB' },
    date: '2026-12-10',
    categoryId: FOOD.id,
    ...over,
  }
}

const gone = (over: Partial<Entry> = {}) => entry({ id: 'gone', deleted: true, updatedAt: GONE_AT, ...over })

function base(over: Partial<Data> = {}): Data {
  const data = {} as Record<string, unknown[]>
  for (const store of SYNCED_STORES) data[store] = []
  return { ...(data as unknown as Data), currencies: [RUB], accounts: [BANK], categories: [FOOD], ...over }
}

const list = (data: Data) => deletions(data, { stores: SYNCED_STORES, rows: deletedRows, soft: DELETED_SOFT, limit: 20 }).list
const titles = (data: Data) => list(data).flatMap((each) => each.records.map((record) => record.title))
const flat = (text: string | undefined) => (text ?? '').replace(/\s/g, ' ')

describe('удалённая операция', () => {
  it('названа суммой, днём, счётом и категорией', () => {
    const [title] = titles(base({ entries: [gone()] }))
    expect(flat(title)).toBe('540,00 ₽, 10.12.2026 · расход · Синий банк · Еда')
  })

  it('возврат не возвращает удалённую «Регулярную»', () => {
    const rent: Recurring = {
      id: 'rent',
      updatedAt: AT,
      deleted: true,
      name: 'Аренда',
      categoryId: FOOD.id,
      expected: { amount: 54000, currency: 'RUB' },
      every: { months: 1 },
      from: '2026-01',
      order: 0,
    }
    const found = list(base({ entries: [gone({ recurringId: 'rent' })], recurring: [rent] }))
    const operation = found.find((each) => each.records[0]?.store === 'entries')
    expect(operation?.records.map((each) => each.id)).toEqual(['gone'])
    expect(operation?.along).toEqual([])
  })

  it('та же строка выписки уже загружена заново — в списке нет', () => {
    const ext = 'bank:2026-12-10:54000:0'
    expect(titles(base({ entries: [gone({ ext }), entry({ ext, updatedAt: LATER })] }))).toEqual([])
    expect(titles(base({ entries: [gone({ ext })] }))).toHaveLength(1)
  })
})

describe('«Слить с…» — не удаление', () => {
  it('слитая знает, куда перешла, и в списке её нет — и после правки оставшейся', () => {
    const plan = mergeEntries(entry({ id: 'hand' }), entry({ id: 'bank-1', ext: 'x' }), [], GONE_AT)
    if ('problem' in plan) throw new Error(plan.problem)
    expect(plan.gone.movedTo).toBe('bank-1')
    expect(titles(base({ entries: [plan.keep, plan.gone] }))).toEqual([])
    expect(titles(base({ entries: [{ ...plan.keep, updatedAt: LATER }, plan.gone] }))).toEqual([])
  })

  it.each([
    ['тот же день', '2026-12-10'],
    ['край срока', `2026-12-${10 + MERGE_DAYS}`],
  ])('прежнее слияние без movedTo, %s — с пометкой впереди', (_name, date) => {
    const [title] = titles(base({ entries: [gone(), entry({ date, updatedAt: LATER })] }))
    expect(title?.startsWith(MAYBE_MERGED)).toBe(true)
    expect(MAYBE_MERGED).toBe('Такая же есть — станет две: ')
  })

  it.each<[string, Partial<Entry>]>([
    ['другая сумма', { money: { amount: 54100, currency: 'RUB' } }],
    ['другая валюта', { money: { amount: 54000, currency: 'USD' } }],
    ['далёкая дата', { date: `2026-12-${11 + MERGE_DAYS}` }],
    ['другой счёт', { accountId: 'other' }],
    ['другой вид', { kind: 'income' }],
    ['записана раньше удаления', { updatedAt: AT }],
  ])('%s — без пометки', (_name, over) => {
    const [title] = titles(base({ entries: [gone(), entry({ updatedAt: LATER, ...over })] }))
    expect(flat(title)).toMatch(/^540,00 ₽/)
  })
})

describe('итог периода, заменённый выпиской', () => {
  const total = gone({ id: 'total', date: undefined, period: { from: '2026-11-01', to: '2026-11-30' } })
  const inside = entry({ date: '2026-11-15', updatedAt: GONE_AT })

  it('операции внутри периода живы — в списке нет, и после их правки', () => {
    expect(titles(base({ entries: [total, inside] }))).toEqual([])
    expect(titles(base({ entries: [total, { ...inside, updatedAt: LATER }] }))).toEqual([])
  })

  it.each<[string, Partial<Entry>]>([
    ['другого месяца', { date: '2026-12-15' }],
    ['другого счёта', { accountId: 'other' }],
    ['другого вида', { kind: 'income' }],
    ['другой природы', { special: true }],
    ['записанные раньше удаления', { updatedAt: AT }],
  ])('операции %s — итог виден', (_name, over) => {
    expect(titles(base({ entries: [total, { ...inside, updatedAt: LATER, ...over }] }))).toHaveLength(1)
  })
})

describe('удалённый снимок (Р-99)', () => {
  const part = (id: string, amount: number, over: Partial<Balance> = {}): Balance => ({
    id,
    updatedAt: AT,
    accountId: BANK.id,
    date: '2026-12-10',
    amount,
    ...over,
  })
  const old = part('old', 100000, { deleted: true, updatedAt: GONE_AT })
  const now = [part('card', 200000, { part: 'карта' }), part('credit', -50000, { part: 'кредитка' })]
  const removed = snapshotRemoval([old, ...now], '2026-12-10', LATER)

  it('одна строка со всеми частями; заменённый прежний снимок в списке не появляется', () => {
    expect(list(base({ balances: [old, ...removed] })).map((each) => each.records.map((record) => record.id))).toEqual([['card', 'credit']])
  })

  it('время частей разошлось на долю секунды — ни одна не потерялась', () => {
    const [first, ...rest] = removed
    if (!first) throw new Error('снимок пуст')
    const shifted = { ...first, updatedAt: new Date(Date.parse(LATER) + 1000).toISOString() }
    expect(titles(base({ balances: [shifted, ...rest] }))).toHaveLength(2)
  })

  it('на дату уже записан новый — прежний не предлагается', () => {
    expect(titles(base({ balances: [...removed, part('fresh', 1)] }))).toEqual([])
  })
})

describe('остальные хранилища', () => {
  it('справочник с тем же названием уже есть живым — не показывается', () => {
    const old: Category = { ...FOOD, id: 'old', deleted: true, updatedAt: GONE_AT }
    expect(titles(base({ categories: [FOOD, old] }))).toEqual([])
    expect(titles(base({ categories: [old] }))).toEqual(['Категория: Еда'])
  })

  it('отметка «месяц не учитывается» названа месяцем и причиной, заметка к капиталу — как была', () => {
    const mark: Note = { id: 'off', updatedAt: GONE_AT, deleted: true, about: 'month', date: '2026-11-01', text: 'выписок не будет' }
    expect(titles(base({ notes: [mark] }))).toEqual(['Месяц не учитывается: ноябрь 2026 — выписок не будет'])
    expect(titles(base({ notes: [{ ...mark, text: '' }] }))).toEqual(['Месяц не учитывается: ноябрь 2026'])
    expect(titles(base({ notes: [{ ...mark, about: 'capital', text: 'просадка' }] }))).toEqual(['Заметка к капиталу, 01.11.2026: просадка'])
  })

  it('месяц отмечен и сейчас — прежняя отметка не предлагается; другой месяц ей не мешает', () => {
    const mark: Note = { id: 'off', updatedAt: GONE_AT, deleted: true, about: 'month', date: '2026-11-01', text: 'прежняя' }
    const now: Note = { ...mark, id: 'now', deleted: false, updatedAt: LATER }
    expect(titles(base({ notes: [mark, now] }))).toEqual([])
    expect(titles(base({ notes: [mark, { ...now, date: '2026-12-01' }] }))).toHaveLength(1)
  })

  it('перевод в комнате — с именами и суммой в её валюте', () => {
    const data = base({
      people: [
        { id: 'a', updatedAt: AT, name: 'Аня' },
        { id: 'b', updatedAt: AT, name: 'Боря' },
      ],
      rooms: [{ id: 'room', updatedAt: AT, name: 'Дача', currency: 'RUB', personIds: ['a', 'b'] }],
      roomTransfers: [
        { id: 't', updatedAt: GONE_AT, deleted: true, roomId: 'room', date: '2026-12-10', fromId: 'b', toId: 'a', amount: 100000 },
      ],
    })
    expect(titles(data).map(flat)).toEqual(['Перевод: Боря → Аня, 1 000,00 ₽, 10.12.2026'])
  })
})
