import { describe, expect, it } from 'vitest'
import type { Account, Category, Currency, Entry, Rate, Receipt } from '../app/model.ts'
import { payeeMemory } from '../modules/ledger/payee.ts'
import { currencyNote, sortBack, sortInto, sortOut } from './sort-out.ts'

/** Всё выдумано: получатели, счета, суммы (CLAUDE.md, «Личные данные»). */
const AT = '2026-09-20T10:00:00.000Z'
const NOW = '2026-09-25T10:00:00.000Z'
const LATER = '2026-09-25T11:00:00.000Z'

const RUB: Currency = { id: 'rub', updatedAt: AT, code: 'RUB', name: 'Рубль', decimals: 2, order: 0 }
const USD: Currency = { id: 'usd', updatedAt: AT, code: 'USD', name: 'Доллар', decimals: 2, order: 1 }
const account = (id: string, name: string, currency = 'RUB'): Account => ({ id, updatedAt: AT, name, currency, kind: 'savings', order: 0 })
const BANK = account('bank', 'Синий банк')
const GREEN = account('green', 'Зелёный банк')
const DOLLAR = account('dollar', 'Долларовый', 'USD')
const category = (id: string, name: string, side: Category['side'] = 'expense'): Category => ({ id, updatedAt: AT, name, side, order: 0 })
const OTHER = category('other', 'Прочее')
const UNSORTED = category('unsorted', 'Неразобранные поступления', 'income')
const BEAUTY = category('beauty', 'Красота')
const SALARY = category('salary', 'Зарплата', 'income')
const CATEGORIES = [OTHER, UNSORTED, BEAUTY, SALARY]

const op = (id: string, over: Partial<Entry> = {}): Entry => ({
  id,
  updatedAt: AT,
  kind: 'expense',
  accountId: BANK.id,
  money: { amount: 10000, currency: 'RUB' },
  date: '2026-09-14',
  time: '12:05',
  categoryId: OTHER.id,
  bankText: `ИП Иванов ${id} 100.00 RUB`,
  ext: `bank:${id}`,
  ...over,
})
const without = <K extends keyof Entry>(entry: Entry, ...keys: K[]): Entry => {
  const next = { ...entry }
  for (const key of keys) delete next[key]
  return next
}

const show = (entries: readonly Entry[], rates: readonly Rate[] = []) =>
  sortOut({ entries, categories: CATEGORIES, currencies: [RUB, USD], rates, base: 'RUB', day: '2026-09-25' })

const fresh = (entries: readonly Entry[], receipts: readonly Receipt[] = []) => ({
  entries,
  receipts,
  accounts: [BANK, GREEN, DOLLAR],
  categories: CATEGORIES,
  currencies: [RUB, USD],
})

describe('«Разобрать»: что показать (Р-81)', () => {
  it('группы — по получателю, за всё время, крупные по сумме сверху', () => {
    const list = show([
      op('1', { date: '2026-01-02' }),
      op('2'),
      op('3', { bankText: 'САЛОН «ВАСИЛЁК» 900.00 RUB', money: { amount: 90000, currency: 'RUB' } }),
      op('4', { categoryId: BEAUTY.id }),
    ])
    expect(list.groups.map((each) => [each.name, each.entries.map((one) => one.id), each.totals])).toEqual([
      ['САЛОН ВАСИЛЁК', ['3'], [{ amount: 90000, currency: 'RUB' }]],
      ['ИП Иванов', ['2', '1'], [{ amount: 20000, currency: 'RUB' }]],
    ])
    expect(list.count).toBe(3)
  })

  it('расход и доход одного получателя — разные группы: категории у них разные', () => {
    const list = show([op('1'), op('2', { kind: 'income', categoryId: UNSORTED.id })])
    expect(list.groups.map((each) => each.side).sort()).toEqual(['expense', 'income'])
  })

  it('без ключа и внесённые руками — отдельно, по одной; переводы без второго счёта — своим списком', () => {
    const list = show([
      op('1', { bankText: 'ОПЛАТА 100.00 RUB' }),
      without(op('2'), 'bankText', 'ext'),
      without(op('3', { kind: 'transfer' }), 'categoryId'),
      without(op('4', { kind: 'transfer', toAccountId: GREEN.id }), 'categoryId'),
    ])
    expect(list.groups).toEqual([])
    expect(list.loose.map((each) => each.id)).toEqual(['2', '1'])
    expect(list.transfers.map((each) => each.id)).toEqual(['3'])
    expect(list.count).toBe(3)
  })

  it('итог периода и удалённое не показываются', () => {
    const total = without(op('1', { period: { from: '2026-09-01', to: '2026-09-30' } }), 'date')
    expect(show([total, op('2', { deleted: true })]).count).toBe(0)
  })

  it('у известного получателя категория уже названа', () => {
    const list = show([op('1'), op('2', { categoryId: BEAUTY.id }), op('3', { categoryId: BEAUTY.id })])
    expect(list.groups[0]?.known?.name).toBe('Красота')
  })

  it('разные валюты не складываются, а порядок — по курсу', () => {
    const rate: Rate = { id: 'r', updatedAt: AT, date: '2026-09-01', from: 'USD', to: 'RUB', rate: 80, source: 'manual' }
    const list = show(
      [
        op('1', { money: { amount: 50000, currency: 'RUB' } }),
        op('2', { bankText: 'OBLAKO 10.00 USD', accountId: DOLLAR.id, money: { amount: 1000, currency: 'USD' } }),
        op('3', { bankText: 'OBLAKO 1.00 RUB', money: { amount: 100, currency: 'RUB' } }),
      ],
      [rate],
    )
    expect(list.groups.map((each) => each.name)).toEqual(['OBLAKO', 'ИП Иванов'])
    expect(list.groups[0]?.totals).toHaveLength(2)
  })
})

describe('«Отнести все»: категория (Р-81)', () => {
  it('меняется одна категория: ключ, строка выписки, связи и пометки — как были', () => {
    const entry = op('1', { special: true, note: 'помню', refs: ['spend'], recurringId: 'rec', for: '2026-08' })
    const { changes, skipped } = sortInto(['1'], { categoryId: BEAUTY.id }, fresh([entry]), NOW)
    expect(changes).toEqual([{ before: entry, after: { ...entry, categoryId: BEAUTY.id, updatedAt: NOW } }])
    expect(skipped).toEqual([])
  })

  it('после разбора получатель известен памяти', () => {
    const { changes } = sortInto(['1', '2'], { categoryId: BEAUTY.id }, fresh([op('1'), op('2')]), NOW)
    const memory = payeeMemory(changes.map((each) => each.after), CATEGORIES)
    expect(memory.recall('expense', 'ИП ИВАНОВ 5.00 RUB')?.name).toBe('Красота')
  })

  it('разобранное и удалённое на другом устройстве не трогается, и это названо', () => {
    const entries = [op('1'), op('2', { categoryId: BEAUTY.id }), op('3', { deleted: true })]
    const made = sortInto(['1', '2', '3', '4'], { categoryId: BEAUTY.id }, fresh(entries), NOW)
    expect(made.changes.map((each) => each.after.id)).toEqual(['1'])
    expect(made.skipped).toEqual([
      { reason: 'уже разобрана', count: 1 },
      { reason: 'операции больше нет', count: 2 },
    ])
  })

  it('доходная категория на расход не ложится', () => {
    expect(sortInto(['1'], { categoryId: SALARY.id }, fresh([op('1')]), NOW).changes).toEqual([])
  })
})

describe('«Это мой счёт»: перевод (Р-19, Р-81)', () => {
  it('расход — перевод со своего счёта на выбранный, одной записью', () => {
    const entry = op('1', { special: true })
    const { changes } = sortInto(['1'], { accountId: GREEN.id }, fresh([entry]), NOW)
    expect(changes.map((each) => each.after)).toEqual([
      { ...without(entry, 'categoryId', 'special'), kind: 'transfer', toAccountId: GREEN.id, updatedAt: NOW },
    ])
  })

  it('поступление — перевод с выбранного счёта на свой', () => {
    const came = op('1', { kind: 'income', categoryId: UNSORTED.id })
    const { changes } = sortInto(['1'], { accountId: GREEN.id }, fresh([came]), NOW)
    expect(changes[0]?.after).toMatchObject({ kind: 'transfer', accountId: GREEN.id, toAccountId: BANK.id, ext: came.ext, money: came.money })
  })

  it('поступление с валютного счёта — нет: сколько ушло, неизвестно', () => {
    const came = op('1', { kind: 'income', categoryId: UNSORTED.id })
    const made = sortInto(['1'], { accountId: DOLLAR.id }, fresh([came]), NOW)
    expect(made.changes).toEqual([])
    expect(made.skipped[0]?.reason).toContain('в разных валютах')
  })

  it('связанная с чеком, тратой или регулярной переводом не станет, остальные — станут', () => {
    const receipt: Receipt = {
      id: 'r', updatedAt: AT, date: '2026-09-14', shop: 'Лавка', accountId: BANK.id, total: { amount: 10000, currency: 'RUB' },
      lines: [], entryId: '1', ext: 'fiscal:1',
    }
    const entries = [op('1'), op('2', { refs: ['loan'] }), op('3', { recurringId: 'rec' }), op('4')]
    const made = sortInto(['1', '2', '3', '4'], { accountId: GREEN.id }, fresh(entries, [receipt]), NOW)
    expect(made.changes.map((each) => each.after.id)).toEqual(['4'])
    expect(made.skipped.map((each) => each.reason)).toEqual([
      'к ней привязан чек',
      'связана с тратой комнаты или долгом',
      'внесена по регулярной',
    ])
    // А категорию — меняет.
    expect(sortInto(['1', '2', '3'], { categoryId: BEAUTY.id }, fresh(entries, [receipt]), NOW).changes).toHaveLength(3)
  })

  it('счёт самой операции вторым не бывает', () => {
    expect(sortInto(['1'], { accountId: BANK.id }, fresh([op('1')]), NOW).skipped[0]?.reason).toBe('она на этом же счёте')
  })
})

describe('перевод без второго счёта', () => {
  const transfer = without(op('1', { kind: 'transfer' }), 'categoryId')

  it('счёт указан — вид и сумма прежние', () => {
    const { changes } = sortInto(['1'], { accountId: GREEN.id }, fresh([transfer]), NOW)
    expect(changes[0]?.after).toEqual({ ...transfer, toAccountId: GREEN.id, updatedAt: NOW })
  })

  it('«Это расход» — с категорией', () => {
    const { changes } = sortInto(['1'], { categoryId: BEAUTY.id }, fresh([transfer]), NOW)
    expect(changes[0]?.after).toEqual({ ...transfer, kind: 'expense', categoryId: BEAUTY.id, updatedAt: NOW })
  })

  it('внутри итога периода расходом не станет: вышло бы дважды (Р-02)', () => {
    const total = without(op('t', { period: { from: '2026-09-01', to: '2026-09-30' } }), 'date', 'time')
    const made = sortInto(['1'], { categoryId: BEAUTY.id }, fresh([transfer, total]), NOW)
    expect(made.changes).toEqual([])
    expect(made.skipped[0]?.reason).toContain('покрыт итогом')
  })
})

describe('выбран счёт в другой валюте — сказано до записи (Р-79)', () => {
  const NONE = new Set<string>()
  const transfer = without(op('1', { kind: 'transfer' }), 'categoryId')

  it('расход и перевод без второго счёта: пришедшее неизвестно, где вписать — названо', () => {
    for (const entry of [op('1'), transfer]) {
      const note = currencyNote([entry], DOLLAR, NONE)
      expect(note).toBe(
        'Счёт в другой валюте (USD): сколько на него пришло, неизвестно. Впишите «Сколько пришло» через «Изменить» у операции.',
      )
      // Запись при этом не запрещена, и пришедшего в ней правда нет.
      const after = sortInto(['1'], { accountId: DOLLAR.id }, fresh([entry]), NOW).changes[0]?.after
      expect(after).toMatchObject({ kind: 'transfer', toAccountId: DOLLAR.id })
      expect(after).not.toHaveProperty('toMoney')
    }
  })

  it('поступление: неизвестно ушедшее, и переводом оно не станет — как и ответит запись', () => {
    const came = op('1', { kind: 'income', categoryId: UNSORTED.id })
    expect(currencyNote([came], DOLLAR, NONE)).toContain('сколько с него ушло, неизвестно, и переводом поступление не станет')
    expect(sortInto(['1'], { accountId: DOLLAR.id }, fresh([came]), NOW).changes).toEqual([])
  })

  it('валюта та же или счёт не выбран — строки нет', () => {
    expect(currencyNote([op('1')], GREEN, NONE)).toBeNull()
    expect(currencyNote([op('1')], undefined, NONE)).toBeNull()
  })

  it('в группе — только те, что станут переводом в другой валюте, числом', () => {
    const dollars = op('2', { accountId: DOLLAR.id, money: { amount: 1000, currency: 'USD' } })
    expect(currencyNote([op('1'), dollars, op('3')], DOLLAR, NONE)).toContain('пришло у 2 операций из 3, неизвестно')
    expect(currencyNote([op('1'), dollars], DOLLAR, new Set(['1']))).toBeNull()
  })
})

describe('«Вернуть» (Р-81)', () => {
  const before = [op('1'), op('2', { note: 'помню' })]
  const { changes } = sortInto(['1', '2'], { accountId: GREEN.id }, fresh(before), NOW)
  const stored = changes.map((each) => each.after)

  it('возвращает ровно как было — новой правкой, чтобы она дошла до других устройств', () => {
    const back = sortBack(changes, stored, LATER)
    expect(back).toEqual({ entries: before.map((each) => ({ ...each, updatedAt: LATER })), touched: 0 })
  })

  it('тронутую на другом устройстве и удалённую не трогает и считает', () => {
    const [first, second] = stored
    if (!first || !second) throw new Error('пачка пуста')
    const edited = { ...first, note: 'поправил', updatedAt: '2026-09-25T10:30:00.000Z' }
    const back = sortBack(changes, [edited, second], LATER)
    expect(back.entries.map((each) => each.id)).toEqual(['2'])
    expect(back.touched).toBe(1)
    expect(sortBack(changes, [{ ...first, deleted: true }], LATER)).toEqual({ entries: [], touched: 2 })
  })
})

describe('5 000 операций — не квадратичный проход', () => {
  const many = Array.from({ length: 5000 }, (_, at) => op(String(at), { bankText: `ПОЛУЧАТЕЛЬ ${at % 7 === 0 ? 'ОДИН' : 'ДРУГОЙ'} ${at}.00 RUB` }))

  /** Считаются обращения к операциям, а не время: оно зависит от машины. */
  function counted(list: readonly Entry[]) {
    const seen = { reads: 0 }
    const entries = new Proxy(list, {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) seen.reads += 1
        return Reflect.get(target, key, receiver) as unknown
      },
    })
    return { entries, seen }
  }

  it('показать, отнести, сделать переводами, вернуть', () => {
    const ids = many.map((each) => each.id)
    const shown = counted(many)
    expect(show(shown.entries).groups).toHaveLength(2)
    const put = counted(many)
    const { changes } = sortInto(ids, { categoryId: BEAUTY.id }, fresh(put.entries), NOW)
    const own = counted(many)
    expect(sortInto(ids, { accountId: GREEN.id }, fresh(own.entries), NOW).changes).toHaveLength(5000)
    const back = counted(changes.map((each) => each.after))
    expect(sortBack(changes, back.entries, LATER).entries).toHaveLength(5000)
    for (const { seen } of [shown, put, own, back]) expect(seen.reads).toBeLessThanOrEqual(many.length * 4)
  })
})
