import { describe, expect, it } from 'vitest'
import type { Account, Balance, Currency } from '../../app/model.ts'
import { capitalDates, capitalOn, latestOf } from './capital.ts'
import {
  DEFERRED_PART,
  draftRow,
  erased,
  MAIN_PART,
  removable,
  rowTotal,
  rowWrites,
  snapshotRemoval,
  unchanged,
  wasShown,
  withDeferred,
  withoutPart,
  type RowDraft,
} from './row.ts'

/** Счета и суммы выдуманы: код публичный (CLAUDE.md, «Личные данные»). */
const AT = '2026-09-20T10:00:00.000Z'

const currencies: Currency[] = [
  { id: 'c1', updatedAt: AT, code: 'RUB', name: 'Рубль', decimals: 2, order: 0 },
  { id: 'c2', updatedAt: AT, code: 'USD', name: 'Доллар', decimals: 2, order: 1 },
  { id: 'c3', updatedAt: AT, code: 'BTC', name: 'Биткойн', decimals: 8, unit: { name: 'mBTC', factor: 100000 }, order: 2 },
]

function account(id: string, order: number, fields: Partial<Account> = {}): Account {
  return { id, updatedAt: AT, name: id, currency: 'RUB', kind: 'savings', order, ...fields }
}

const accounts: Account[] = [
  account('bank', 0),
  account('cash', 1, { currency: 'USD' }),
  account('wallet', 2, { currency: 'BTC' }),
  account('new', 3),
  account('old', 4, { archived: true }),
  account('history', 5, { ledgerOnly: true }),
]

let seq = 0
function balance(accountId: string, date: string, amount: number, part?: string): Balance {
  const made: Balance = { id: `b-${++seq}`, updatedAt: AT, accountId, date, amount }
  if (part !== undefined) made.part = part
  return made
}

const balances: Balance[] = [
  balance('bank', '2026-08-01', 1000000, 'на счёте'),
  balance('bank', '2026-08-01', -300000, 'кредитка'),
  balance('cash', '2026-08-01', 15000),
  balance('wallet', '2026-08-01', 1250000), // 12,5 mBTC
]

let ids = 0
const ctx = { newId: () => `new-${++ids}`, now: '2026-09-23T10:00:00.000Z' }
const data = { accounts, balances, currencies }

function row(id: string, rows: RowDraft[]): RowDraft {
  const found = rows.find((each) => each.accountId === id)
  if (!found) throw new Error(`нет строки ${id}`)
  return found
}

describe('сколько вписано на счёт (Р-79)', () => {
  const RUB = currencies[0]
  const BTC = currencies[2]
  if (!RUB || !BTC) throw new Error('нет валют')
  const part = (value: string, over: Partial<RowDraft['parts'][number]> = {}) => ({ part: '', value, was: '', deferred: false, ...over })

  it('сумма частей, отложенный платёж — с минусом, пустая новая часть не мешает', () => {
    const parts = [part('100', { part: 'карта' }), part('20,5', { part: 'вклад' }), part('30', { part: 'кредитка', deferred: true }), part('')]
    expect(rowTotal({ accountId: 'bank', parts }, RUB)).toBe(9050)
    expect(rowTotal({ accountId: 'wallet', parts: [part('12,5')] }, BTC)).toBe(1250000)
  })

  it('пусто, стёрто без ответа или не сумма — неизвестно, а не ноль', () => {
    for (const parts of [[part('')], [part('', { was: '100' })], [part('5'), part('', { was: '1' })], [part('сто')]]) {
      expect(rowTotal({ accountId: 'bank', parts }, RUB)).toBeNull()
    }
    expect(rowTotal({ accountId: 'bank', parts: [part('0', { was: '100' })] }, RUB)).toBe(0)
  })
})

describe('черновик строки (Р-39)', () => {
  const rows = draftRow(accounts, balances, currencies, '2026-09-23')

  it('все живые счета капитала — кроме архивных и счёта истории', () => {
    expect(rows.map((each) => each.accountId)).toEqual(['bank', 'cash', 'wallet', 'new'])
  })

  it('поля заполнены прошлыми значениями в единице показа', () => {
    expect(row('cash', rows).parts).toEqual([{ part: '', value: '150', was: '150', deferred: false }])
    expect(row('wallet', rows).parts[0]?.value).toBe('12,5')
  })

  it('части сохраняются, а отложенный платёж стоит суммой к возврату, без минуса', () => {
    expect(row('bank', rows).parts).toEqual([
      { part: 'на счёте', value: '10000', was: '10000', deferred: false },
      { part: 'кредитка', value: '3000', was: '3000', deferred: true },
    ])
  })

  it('счёт без снимков — пустое поле, а не ноль', () => {
    expect(row('new', rows).parts).toEqual([{ part: '', value: '', was: '', deferred: false }])
  })

  it('нетронутая строка видна как прежняя; пустая — нет', () => {
    expect(unchanged(row('cash', rows))).toBe(true)
    expect(unchanged(row('new', rows))).toBe(false)
    const touched = { ...row('cash', rows), parts: [{ part: '', value: '160', was: '150', deferred: false }] }
    expect(unchanged(touched)).toBe(false)
  })

  it('отложенный платёж добавляется частью, а основная сумма получает имя', () => {
    const added = withDeferred(row('cash', rows))
    expect(added.parts.map((each) => [each.part, each.deferred])).toEqual([
      [MAIN_PART, false],
      [DEFERRED_PART, true],
    ])
  })
})

describe('погашенная кредитка остаётся отложенным платежом (Р-83)', () => {
  const day = '2026-10-23'
  const paid = [...balances, balance('bank', '2026-09-01', 1000000, 'на счёте'), balance('bank', '2026-09-01', 0, 'кредитка')]
  /** Кредитка в «Новом снимке» по таким снимкам. */
  const card = (list: Balance[]) => row('bank', draftRow(accounts, list, currencies, day)).parts.find((each) => each.part === 'кредитка')

  it('ноль после долга — поле «к возврату» с нулём, и сколько бы нулей ни было подряд', () => {
    const zero = { part: 'кредитка', value: '0', was: '0', deferred: true }
    expect(card(paid)).toEqual(zero)
    expect(card([...paid, balance('bank', '2026-10-01', 0, 'кредитка')])).toEqual(zero)
  })

  it('новый долг вычитается, нетронутый ноль остаётся нулём без минуса, прежние снимки — как были', () => {
    const bank = row('bank', draftRow(accounts, paid, currencies, day))
    const owed = { ...bank, parts: bank.parts.map((each) => (each.part === 'кредитка' ? { ...each, value: '2500' } : each)) }
    expect(rowTotal(owed, currencies[0]!)).toBe(750000)
    const written = rowWrites([owed], { ...data, balances: paid }, day, ctx)
    expect(written.put.map((each) => each.amount)).toEqual([1000000, -250000])
    expect(written.removed).toEqual([])
    const same = rowWrites([bank], { ...data, balances: paid }, day, ctx).put[1]
    expect(Object.is(same?.amount, 0)).toBe(true)
  })

  it('последняя ненулевая сумма — своя, а не к возврату: часть обычная', () => {
    const list = [...balances, balance('bank', '2026-09-01', 5000, 'кредитка'), balance('bank', '2026-10-01', 0, 'кредитка')]
    expect(card(list)?.deferred).toBe(false)
  })

  it('долга не было никогда, он в другой части, на другом счёте, удалён или позже — часть обычная', () => {
    const zero = balance('bank', '2026-09-01', 0, 'кредитка')
    for (const other of [
      [],
      [balance('bank', '2026-08-01', -300000, 'рассрочка')],
      [balance('new', '2026-08-01', -300000, 'кредитка')],
      [{ ...balance('bank', '2026-08-01', -300000, 'кредитка'), deleted: true as const }],
      [balance('bank', '2026-12-01', -300000, 'кредитка')],
    ]) {
      expect(card([...other, zero])?.deferred).toBe(false)
    }
  })
})

describe('запись строки', () => {
  const rows = draftRow(accounts, balances, currencies, '2026-09-23')

  it('пишет заполненные счета на одну дату; счёт без снимков и суммы — пропуск, а не ноль', () => {
    const result = rowWrites(rows, data, '2026-09-23', ctx)
    expect(result.problems).toEqual([])
    expect(new Set(result.put.map((each) => each.date))).toEqual(new Set(['2026-09-23']))
    expect(result.put.map((each) => each.accountId)).not.toContain('new')
  })

  it('отложенный платёж записан со знаком минус (Р-35)', () => {
    const result = rowWrites(rows, data, '2026-09-23', ctx)
    const card = result.put.find((each) => each.part === 'кредитка')
    expect(card?.amount).toBe(-300000)
  })

  it('mBTC — ровно в сатоши, без потери знаков', () => {
    const wallet = { accountId: 'wallet', parts: [{ part: '', value: '21,63', was: '', deferred: false }] }
    const result = rowWrites([wallet], data, '2026-09-23', ctx)
    expect(result.put).toMatchObject([{ accountId: 'wallet', amount: 2163000 }])
    expect(result.put[0]?.part).toBeUndefined()
  })

  it('снимок на ту же дату правится: прежние записи уходят в надгробия, а не складываются', () => {
    const first = rowWrites(rows, data, '2026-09-23', ctx)
    const again = rowWrites(rows, { ...data, balances: [...balances, ...first.put] }, '2026-09-23', ctx)
    expect(again.removed.map((each) => each.id).sort()).toEqual(first.put.map((each) => each.id).sort())
    expect(again.removed.every((each) => each.deleted)).toBe(true)
  })

  it('несколько сумм без имён — отказ, и не пишется ничего', () => {
    const bad = { accountId: 'bank', parts: [
      { part: '', value: '100', was: '', deferred: false },
      { part: '', value: '200', was: '', deferred: false },
    ] }
    const result = rowWrites([...rows, bad], data, '2026-09-23', ctx)
    expect(result.put).toEqual([])
    expect(result.problems).toEqual([{ accountId: 'bank', reason: 'у счёта несколько сумм — назовите каждую часть' }])
  })

  it('не сумма и сумма со знаком — отказ с тем, что вписано', () => {
    for (const value of ['сто', '-100']) {
      const bad = { accountId: 'cash', parts: [{ part: '', value, was: '', deferred: false }] }
      expect(rowWrites([bad], data, '2026-09-23', ctx).problems).toEqual([{ accountId: 'cash', reason: `«${value}» — не сумма` }])
    }
  })

  it('дата не ГГГГ-ММ-ДД — отказ', () => {
    expect(rowWrites(rows, data, '23.09.2026', ctx).problems[0]?.reason).toContain('ГГГГ-ММ-ДД')
  })
})

describe('стёртая сумма — вопрос: как было или ноль (Р-78)', () => {
  const day = '2026-09-23'
  const rows = draftRow(accounts, balances, currencies, day)
  const ASK = 'пусто — как было или ноль?'

  /** Строка счёта, где в поле под номером `index` вписано `value`. */
  function typed(from: RowDraft, index: number, value: string): RowDraft {
    return { ...from, parts: from.parts.map((each, at) => (at === index ? { ...each, value } : each)) }
  }
  const instead = (next: RowDraft) => rows.map((each) => (each.accountId === next.accountId ? next : each))

  it('стёрто всё у счёта — не пишется ничего, счёт назван', () => {
    const result = rowWrites(instead(typed(row('cash', rows), 0, '')), data, day, ctx)
    expect(result).toEqual({ put: [], removed: [], problems: [{ accountId: 'cash', reason: ASK }] })
  })

  it('стёрта одна часть из двух — названа она, вторая одна не пишется', () => {
    const result = rowWrites([typed(row('bank', rows), 0, '')], data, day, ctx)
    expect(result).toEqual({ put: [], removed: [], problems: [{ accountId: 'bank', part: 'на счёте', reason: ASK }] })
  })

  it('стёрт отложенный платёж — вопрос тот же', () => {
    const result = rowWrites([typed(row('bank', rows), 1, '')], data, day, ctx)
    expect(result).toEqual({ put: [], removed: [], problems: [{ accountId: 'bank', part: 'кредитка', reason: ASK }] })
  })

  it('стёрты обе части — названы обе; имя стёрто тоже — часть названа по месту', () => {
    const bank = row('bank', rows)
    const both = typed(typed(bank, 0, ''), 1, '')
    expect(rowWrites([both], data, day, ctx).problems.map((each) => each.part)).toEqual(['на счёте', 'кредитка'])
    const nameless = { ...both, parts: both.parts.map((each) => ({ ...each, part: '' })) }
    expect(rowWrites([nameless], data, day, ctx).problems.map((each) => each.part)).toEqual(['часть 1', 'отложенный платёж'])
  })

  it('пробелы — это пусто; «0» и «0,00» — ноль', () => {
    const cash = row('cash', rows)
    expect(erased(typed(cash, 0, '   ').parts[0]!)).toBe(true)
    expect(rowWrites([typed(cash, 0, '  ')], data, day, ctx).problems).toEqual([{ accountId: 'cash', reason: ASK }])
    for (const zero of ['0', '0,00']) {
      const result = rowWrites([typed(cash, 0, zero)], data, day, ctx)
      expect(result.problems).toEqual([])
      expect(result.put).toMatchObject([{ accountId: 'cash', date: day, amount: 0 }])
    }
  })

  it('суммы не было никогда — вопроса нет, и пустое не мешает записать другие', () => {
    expect(erased(row('new', rows).parts[0]!)).toBe(false)
    const result = rowWrites([row('new', rows), row('cash', rows)], data, day, ctx)
    expect(result.problems).toEqual([])
    expect(result.put.map((each) => each.accountId)).toEqual(['cash'])
  })

  it('добавленный и незаполненный отложенный платёж просто не пишется', () => {
    const result = rowWrites([withDeferred(row('cash', rows))], data, day, ctx)
    expect(result.problems).toEqual([])
    expect(result.put).toMatchObject([{ accountId: 'cash', part: MAIN_PART, amount: 15000 }])
  })

  it('стёрли, потом добавили отложенный платёж — вопрос о прежней сумме остался', () => {
    const result = rowWrites([withDeferred(typed(row('cash', rows), 0, ''))], data, day, ctx)
    expect(result.problems).toEqual([{ accountId: 'cash', part: MAIN_PART, reason: ASK }])
  })

  it('«как было» пишет прошлую сумму, у отложенного платежа — с минусом; «ноль» — ноль без минуса', () => {
    const bank = row('bank', rows)
    const back = typed(typed(bank, 0, ''), 0, bank.parts[0]!.was)
    expect(rowWrites([back], data, day, ctx).put.map((each) => each.amount)).toEqual([1000000, -300000])
    const zero = rowWrites([typed(bank, 1, '0')], data, day, ctx).put[1]
    expect(Object.is(zero?.amount, 0)).toBe(true)
  })

  it('прошлая сумма — ноль: вопрос тот же', () => {
    const zeroed = draftRow(accounts, [balance('cash', '2026-08-01', 0)], currencies, day)
    const cash = typed(row('cash', zeroed), 0, '')
    expect(wasShown(cash.parts[0]!)).toBe('0')
    expect(rowWrites([cash], data, day, ctx).problems).toEqual([{ accountId: 'cash', reason: ASK }])
  })

  it('снимок на дату, где он уже есть: стёртое не убирает прежний', () => {
    const today = [...balances, balance('cash', day, 20000)]
    const cash = typed(row('cash', draftRow(accounts, today, currencies, day)), 0, '')
    const result = rowWrites([cash], { ...data, balances: today }, day, ctx)
    expect(result).toEqual({ put: [], removed: [], problems: [{ accountId: 'cash', reason: ASK }] })
  })

  it('прошлая сумма на кнопке — с пробелами между тысячами и словом о возврате', () => {
    const shown = (was: string, deferred = false) => wasShown({ part: '', value: '', was, deferred }).replace(/ /g, ' ')
    expect(shown('6000')).toBe('6 000')
    expect(shown('1234567,89')).toBe('1 234 567,89')
    expect(shown('150')).toBe('150')
    expect(shown('0,00012345')).toBe('0,00012345')
    expect(shown('12000', true)).toBe('12 000 к возврату')
  })
})

describe('часть с нулём можно убрать (Р-94)', () => {
  const day = '2026-09-23'
  const RUB = currencies[0]!
  const part = (name: string, value: string, was = value, deferred = false) => ({ part: name, value, was, deferred })
  const bank = (...parts: RowDraft['parts']): RowDraft => ({ accountId: 'bank', parts })
  const written = (from: RowDraft, list = balances) => rowWrites([from], { ...data, balances: list }, day, ctx)
  const two = bank(part('карта', '100'), part('копилка', '0'))

  it('ноль из двух частей — в записи одна, имя её прежнее; и в следующем снимке одна', () => {
    const result = written(withoutPart(two, 1, RUB))
    expect(result.problems).toEqual([])
    expect(result.put.map((each) => [each.part, each.amount])).toEqual([['карта', 10000]])
    const next = row('bank', draftRow(accounts, [...balances, ...result.put], currencies, '2026-10-23'))
    expect(next.parts).toEqual([part('карта', '100')])
  })

  it('не ноль, пусто, не сумма и округлённое до нуля — убрать нельзя', () => {
    for (const value of ['5', '', '  ', 'сто', '-0', '0,001']) {
      const other = bank(part('карта', '100'), part('копилка', value, '0'))
      expect(removable(other, 1, RUB), value).toBe(false)
      expect(withoutPart(other, 1, RUB)).toBe(other)
    }
    for (const value of ['0', '0,00', ' 0 ']) {
      expect(removable(bank(part('карта', '100'), part('копилка', value, '5')), 1, RUB), value).toBe(true)
    }
  })

  it('последняя часть и часть, рядом с которой сумм нет, остаются; ноль рядом — тоже сумма', () => {
    expect(removable(bank(part('карта', '0')), 0, RUB)).toBe(false)
    for (const value of ['', 'сто']) {
      expect(removable(bank(part('карта', '0'), part('кредитка', value, '', true)), 0, RUB)).toBe(false)
    }
    const zeros = bank(part('карта', '0'), part('копилка', '0'))
    const left = withoutPart(zeros, 0, RUB)
    expect(left.parts).toEqual([part('копилка', '0')])
    expect(removable(left, 0, RUB)).toBe(false)
  })

  it('убрали, а потом стёрли сумму рядом — отказ: иначе в капитале осталась бы прежняя', () => {
    const left = withoutPart(bank(part('карта', '0', '500'), part('кредитка', '300', '', true)), 0, RUB)
    const emptied = { ...left, parts: left.parts.map((each) => ({ ...each, value: '' })) }
    expect(written(emptied)).toEqual({
      put: [],
      removed: [],
      problems: [{ accountId: 'bank', reason: 'часть убрана, а другой суммы нет — впишите сумму или ноль' }],
    })
  })

  it('строка изменена, если у убранной была сумма; прежний ноль и только что добавленное — нет', () => {
    expect(unchanged(withoutPart(bank(part('карта', '100'), part('копилка', '0', '500')), 1, RUB))).toBe(false)
    expect(unchanged(withoutPart(two, 1, RUB))).toBe(true)
    expect(unchanged(withoutPart(bank(part('карта', '100'), part('кредитка', '0', '', true)), 1, RUB))).toBe(true)
  })

  it('погашенную кредитку убрали и завели снова — долг вычитается, имён-двойников нет', () => {
    const paid = [...balances, balance('bank', '2026-09-01', 1000000, 'на счёте'), balance('bank', '2026-09-01', 0, 'кредитка')]
    const owe = (from: RowDraft) => {
      const added = withDeferred(from)
      return { ...added, parts: added.parts.map((each) => (each.deferred ? { ...each, value: '2500' } : each)) }
    }
    const gone = withoutPart(row('bank', draftRow(accounts, paid, currencies, day)), 1, RUB)
    // В той же форме и в следующем снимке.
    const later = row('bank', draftRow(accounts, [...paid, ...written(gone, paid).put], currencies, day))
    for (const from of [gone, later]) {
      const result = written(owe(from), paid)
      expect(result.problems).toEqual([])
      expect(result.put.map((each) => [each.part, each.amount])).toEqual([['на счёте', 1000000], ['кредитка', -250000]])
    }
  })

  it('капитал — тот же, что с нулевой частью', () => {
    const base = { accounts: accounts.filter((each) => each.id === 'bank'), currencies, rates: [], base: 'RUB' }
    const total = (from: RowDraft) => {
      const { holdings, ...rest } = capitalOn({ ...base, balances: [...balances, ...written(from).put] }, day)
      return { ...rest, held: holdings.map((each) => [each.held, each.deferred]) }
    }
    const zeroed = bank(part('на счёте', '10000'), part('кредитка', '0', '3000', true))
    expect(total(withoutPart(zeroed, 1, RUB))).toEqual(total(zeroed))
    expect(rowTotal(withoutPart(zeroed, 1, RUB), RUB)).toBe(rowTotal(zeroed, RUB))
  })

  it('снимок на дату, где он уже есть: прежняя часть уходит вместе с заменённым', () => {
    const today = [...balances, balance('bank', day, 1000000, 'на счёте'), balance('bank', day, 0, 'кредитка')]
    const result = written(withoutPart(row('bank', draftRow(accounts, today, currencies, day)), 1, RUB), today)
    expect(result.put.map((each) => each.part)).toEqual(['на счёте'])
    expect(result.removed.map((each) => [each.date, each.part, each.deleted])).toEqual([
      [day, 'на счёте', true],
      [day, 'кредитка', true],
    ])
  })
})

describe('удалить снимок (Р-99)', () => {
  const day = '2062-12-24'
  const typo: Balance[] = [
    balance('bank', day, 2000000, 'на счёте'),
    balance('bank', day, -100000, 'кредитка'),
    balance('new', day, 700),
    balance('old', day, 500),
    balance('history', day, 1),
  ]
  const replaced: Balance = { ...balance('new', day, 5), deleted: true }
  const store = [...balances, ...typo, replaced]
  const removal = snapshotRemoval(store, day, ctx.now)
  const apply = (from: readonly Balance[], writes: readonly Balance[]) =>
    from.map((each) => writes.find((write) => write.id === each.id) ?? each)
  const capital = (from: readonly Balance[]) => {
    const all = { accounts, balances: from, currencies, rates: [], base: 'RUB' }
    const dates = capitalDates(all)
    return { dates, on: capitalOn(all, dates.at(-1) ?? '') }
  }

  it('уходят все части всех счетов даты — и архивного, и счёта истории', () => {
    expect(removal.map((each) => each.id)).toEqual(typo.map((each) => each.id))
    expect(removal.every((each) => each.deleted === true && each.updatedAt === ctx.now)).toBe(true)
  })

  it('чужие даты и прежние надгробия не тронуты', () => {
    const ids = removal.map((each) => each.id)
    expect([...balances, replaced].filter((each) => ids.includes(each.id))).toEqual([])
  })

  it('капитал открывается на последней из оставшихся дат и равен прежнему', () => {
    expect(capital(store).dates).toEqual(['2026-08-01', day])
    expect(capital(apply(store, removal))).toEqual(capital(balances))
  })

  it('вернули — капитал тот же, что до удаления', () => {
    const back = removal.map(({ deleted: _deleted, ...rest }) => rest)
    expect(capital(apply(apply(store, removal), back))).toEqual(capital(store))
  })

  it('удалён единственный — дат не осталось', () => {
    expect(capital(apply(balances, snapshotRemoval(balances, '2026-08-01', ctx.now))).dates).toEqual([])
  })
})

describe('снимок появился, пока форма была открыта (Р-100)', () => {
  const day = '2026-09-23'
  const rows = draftRow(accounts, balances, currencies, day)
  const seen = { rows, balances }
  const came = [
    balance('bank', day, 1100000, 'на счёте'),
    balance('bank', day, -200000, 'кредитка'),
    balance('cash', day, 17000),
  ]
  const fresh = [...balances, ...came]
  const save = (list: readonly RowDraft[], base = fresh, known = seen) => rowWrites(list, { ...data, balances: base }, day, ctx, known)
  const typed = (id: string, value: string) =>
    rows.map((each) => (each.accountId === id ? { ...each, parts: each.parts.map((part, at) => (at === 0 ? { ...part, value } : part)) } : each))

  it('нетронутые строки его не переписывают и названы; остальные счета записаны', () => {
    const result = save(rows)
    expect(result.kept).toEqual(['bank', 'cash'])
    expect(result.put.map((each) => each.accountId)).toEqual(['wallet'])
    expect(result.removed).toEqual([])
    expect(result.problems).toEqual([])
  })

  it('тронутая пишется, как раньше: появившийся уходит в надгробие', () => {
    const result = save(typed('cash', '160'))
    expect(result.kept).toEqual(['bank'])
    expect(result.put.filter((each) => each.accountId === 'cash').map((each) => each.amount)).toEqual([16000])
    expect(result.removed.map((each) => each.id)).toEqual([came[2]?.id])
  })

  it('часть переименована, добавлена или убрана — строка тронута', () => {
    const bank = row('bank', rows)
    const renamed = { ...bank, parts: bank.parts.map((each, at) => (at === 0 ? { ...each, part: 'вклад' } : each)) }
    const zero = { ...bank, parts: bank.parts.map((each, at) => (at === 1 ? { ...each, value: '0' } : each)) }
    const RUB = currencies[0]
    if (!RUB) throw new Error('нет валюты')
    for (const each of [renamed, withDeferred(row('cash', rows)), withoutPart(zero, 1, RUB)]) {
      const result = save([each])
      expect(result.kept).toBeUndefined()
      expect(result.put.length).toBeGreaterThan(0)
    }
  })

  it('снимок этой даты форма уже видела — нетронутая строка заменяет его, как раньше', () => {
    const result = save(rows, fresh, { rows, balances: fresh })
    expect(result.kept).toBeUndefined()
    expect(result.removed.map((each) => each.id)).toEqual(came.map((each) => each.id))
  })

  it('тот же снимок с тех пор исправили — он тоже новый для формы', () => {
    const edited = fresh.map((each) => (each.id === came[2]?.id ? { ...each, amount: 18000, updatedAt: ctx.now } : each))
    expect(save(rows, edited, { rows, balances: fresh }).kept).toEqual(['cash'])
  })

  it('появившийся удалён, на другую дату или у другого счёта — не помеха', () => {
    const other = [...balances, balance('cash', '2026-09-22', 17000), { ...balance('cash', day, 17000), deleted: true as const }]
    expect(save(rows, other).kept).toBeUndefined()
  })
})

describe('двойной тап «Записать снимок» — один снимок на дату (Р-60)', () => {
  const rows = draftRow(accounts, balances, currencies, '2026-09-23')
  const day = '2026-09-23'

  /** Как `db.putMany`: надгробия и новые записи ложатся по `id`. */
  function stored(store: readonly Balance[], writes: { put: Balance[]; removed: Balance[] }): Balance[] {
    const byId = new Map(store.map((each) => [each.id, each]))
    for (const each of [...writes.removed, ...writes.put]) byId.set(each.id, each)
    return [...byId.values()]
  }

  const cashOn = (store: readonly Balance[]) =>
    latestOf(store, 'cash', day).reduce((sum, each) => sum + each.amount, 0)

  it('два набора по одному экрану на одну дату — удвоение: его и не даёт защита', () => {
    const first = rowWrites(rows, data, day, ctx)
    const second = rowWrites(rows, data, day, ctx)
    const after = stored(stored(balances, first), second)
    expect(latestOf(after, 'cash', day)).toHaveLength(2)
    expect(cashOn(after)).toBe(2 * 15000)
  })

  it('второй по снимкам из базы заменяет первый — капитал как после одного тапа', () => {
    const once = stored(balances, rowWrites(rows, data, day, ctx))
    const twice = stored(once, rowWrites(rows, { ...data, balances: once }, day, ctx))
    expect(latestOf(twice, 'cash', day)).toHaveLength(1)
    expect(cashOn(twice)).toBe(cashOn(once))
    expect(cashOn(twice)).toBe(15000)
  })
})
