import { describe, expect, it } from 'vitest'
import type { Account, Balance, Currency, Entry } from '../app/model.ts'
import { draftRow, rowTotal, unchanged, withoutPart } from '../modules/capital/row.ts'
import { formatMoney } from '../modules/money/money.ts'
import {
  accountNow,
  answerText,
  checkAccount,
  checksHeadline,
  DIFFERENCE_NOTE,
  differenceEntry,
  formText,
  hasStatements,
  lastChecks,
  mismatched,
  nowText,
  recordable,
  type AccountCheck,
} from './account-check.ts'

/** Счета, суммы и даты выдуманы (CLAUDE.md, «Личные данные»). */
const AT = '2026-12-20T10:00:00.000Z'

const currencies: Currency[] = [
  { id: 'c1', updatedAt: AT, code: 'RUB', name: 'Рубль', decimals: 2, order: 0 },
  { id: 'c2', updatedAt: AT, code: 'ILS', name: 'Шекель', decimals: 2, order: 1 },
]

const CASH: Account = { id: 'cash', updatedAt: AT, name: 'Наличные ₪', currency: 'ILS', kind: 'savings', cash: true, order: 0 }
const BANK: Account = {
  id: 'bank',
  updatedAt: AT,
  name: 'Синий банк',
  currency: 'RUB',
  kind: 'savings',
  loadedThrough: '2026-12-20',
  order: 1,
}
const accounts = [CASH, BANK]
const categories = [
  { id: 'food', side: 'expense' as const },
  { id: 'gift', side: 'income' as const },
]

const WAS = '2026-12-10'
const NOW = '2026-12-20'

let seq = 0
function balance(accountId: string, date: string, major: number, over: Partial<Balance> = {}): Balance {
  return { id: `b-${++seq}`, updatedAt: AT, accountId, date, amount: Math.round(major * 100), ...over }
}

function entry(major: number, date: string, over: Partial<Entry> = {}): Entry {
  return {
    id: `e-${++seq}`,
    updatedAt: AT,
    kind: 'expense',
    accountId: CASH.id,
    money: { amount: Math.round(major * 100), currency: 'ILS' },
    date,
    ...over,
  }
}

/** Наличные: было 1 000, сверяются на 20.12 с тем, что вписано. */
function check(entries: Entry[], actual: number | null, over: { balances?: Balance[]; date?: string } = {}): AccountCheck {
  const made = checkAccount(
    { accounts, entries, balances: over.balances ?? [balance(CASH.id, WAS, 1000)] },
    CASH,
    over.date ?? NOW,
    actual === null ? null : Math.round(actual * 100),
  )
  if (!made) throw new Error('счёт не сверяется')
  return made
}

/** Сколько должно быть, в обычных единицах. */
function expected({ answer }: AccountCheck): number {
  if (answer.kind !== 'counted') throw new Error(`ответа нет: ${answer.kind}`)
  return answer.expected / 100
}

const money = (amount: number) => formatMoney({ amount, currency: 'ILS' }, currencies[1] ?? null).replace(/\s/g, ' ')
const text = (each: AccountCheck) => answerText(each, money)

describe('сколько должно быть (Р-79)', () => {
  it('было 1 000, ушло 640 — должно быть 360, а в кошельке 310: мимо прошло 50', () => {
    const made = check([entry(600, '2026-12-12'), entry(40, '2026-12-15')], 310)
    expect(made.answer).toEqual({ kind: 'counted', came: 0, left: 64000, expected: 36000, count: 2, difference: -5000 })
    expect(made.previous).toEqual({ date: WAS, amount: 100000 })
    expect(text(made)).toBe(`разница ${money(5000)}: прошло мимо записей`)
    expect(formText(made, money, false)).toBe(`по записям должно быть ${money(36000)} · разница ${money(5000)}: прошло мимо записей`)
    expect(mismatched(made)).toBe(true)
  })

  it('больше записанного — доход или перевод не внесён; ровно — сходится; не вписано — только ожидаемое', () => {
    const entries = [entry(640, '2026-12-12')]
    expect(text(check(entries, 410))).toBe(`больше записанного на ${money(5000)}: доход или перевод не внесён`)
    expect(text(check(entries, 360))).toBe('сходится с записями')
    expect(formText(check(entries, null), money, false)).toBe(`по записям должно быть ${money(36000)}`)
  })

  it('снимок — конец своего дня: день прошлого не входит, день нового входит', () => {
    const made = check([entry(1, WAS), entry(20, NOW), entry(300, '2026-12-21')], null)
    expect(expected(made)).toBe(980)
  })

  it('доход прибавляется, перевод отсюда уходит, сюда — приходит', () => {
    const other = 'card'
    const made = check(
      [
        entry(100, '2026-12-11', { kind: 'income' }),
        entry(30, '2026-12-12', { kind: 'transfer', toAccountId: other }),
        entry(7, '2026-12-13', { kind: 'transfer', accountId: other, toAccountId: CASH.id }),
        entry(500, '2026-12-13', { accountId: other }),
      ],
      null,
    )
    expect(made.answer).toMatchObject({ came: 10700, left: 3000, count: 3 })
    expect(expected(made)).toBe(1077)
  })

  it('остаток — сумма частей, отложенный платёж — с минусом', () => {
    const balances = [
      balance(CASH.id, WAS, 900, { part: 'на счёте' }),
      balance(CASH.id, WAS, 150, { part: 'копилка' }),
      balance(CASH.id, WAS, -50, { part: 'кредитка' }),
      // Снимок целиком рядом с частями той же даты в счёт не идёт (Р-12).
      balance(CASH.id, WAS, 5000),
    ]
    expect(expected(check([], null, { balances }))).toBe(1000)
  })

  it('удалённые операции и снимки не считаются', () => {
    const balances = [balance(CASH.id, WAS, 1000), balance(CASH.id, '2026-12-15', 777, { deleted: true })]
    const made = check([entry(640, '2026-12-12'), entry(99, '2026-12-12', { deleted: true })], null, { balances })
    expect(expected(made)).toBe(360)
  })

  it('снимок правят той же датой: сверяется с прошлым, а не с самим собой', () => {
    const balances = [balance(CASH.id, WAS, 1000), balance(CASH.id, NOW, 310)]
    expect(expected(check([entry(640, '2026-12-12')], 360, { balances }))).toBe(360)
  })

  it('меняется дата — меняется и ответ', () => {
    const entries = [entry(600, '2026-12-12'), entry(40, '2026-12-15')]
    expect(expected(check(entries, null, { date: '2026-12-14' }))).toBe(400)
    expect(expected(check(entries, null))).toBe(360)
  })
})

describe('перевод из другой валюты', () => {
  const exchange = (over: Partial<Entry> = {}) =>
    entry(9000, '2026-12-12', {
      kind: 'transfer',
      accountId: BANK.id,
      toAccountId: CASH.id,
      money: { amount: 900000, currency: 'RUB' },
      ...over,
    })

  it('«сколько пришло» есть — приход им, а не рублями', () => {
    const made = check([exchange({ toMoney: { amount: 35000, currency: 'ILS' } })], null)
    expect(expected(made)).toBe(1350)
  })

  it('нет — сверить нельзя, и операция названа', () => {
    const lost = exchange()
    const made = check([lost, entry(10, '2026-12-13')], 990)
    expect(made.answer).toEqual({ kind: 'unknown', entries: [lost] })
    expect(text(made)).toBe('сверить нельзя: у 1 перевода не указано, сколько пришло')
    expect(text(check([exchange(), exchange()], 990))).toContain('у 2 переводов')
    expect(recordable(made)).toBe(false)
  })

  it('сумма в чужой валюте пришедшим не считается: счёту сменили валюту', () => {
    expect(check([exchange({ toMoney: { amount: 100, currency: 'USD' } })], 0).answer.kind).toBe('unknown')
  })

  it('со стороны отправителя поле не нужно: ушло столько, сколько записано', () => {
    const made = checkAccount({ accounts, entries: [exchange()], balances: [balance(BANK.id, WAS, 10000)] }, BANK, NOW, 100000)
    expect(made?.answer).toMatchObject({ kind: 'counted', left: 900000, difference: 0 })
  })
})

describe('когда ответа нет — почему', () => {
  it('прошлого снимка нет', () => {
    expect(text(check([entry(10, '2026-12-12')], 5, { balances: [balance(CASH.id, NOW, 5)] }))).toBe(
      'сверять не с чем: это первый снимок',
    )
  })

  it('записей нет, а остаток изменился — без слов о пропаже, но записать разницу можно', () => {
    const made = check([], 900)
    expect(text(made)).toBe('записей за это время нет')
    expect(formText(made, money, false)).toBe('записей за это время нет')
    expect(mismatched(made)).toBe(false)
    expect(recordable(made)).toBe(true)
  })

  it('записей нет и остаток прежний — сходится', () => {
    expect(text(check([], 1000))).toBe('сходится с записями')
  })

  it('итог за период пересекает дату снимка — любого из двух', () => {
    const total = (from: string, to: string) => entry(100, '', { date: undefined, period: { from, to } })
    const cross = ['2026-12-05|2026-12-12', '2026-12-18|2026-12-25', '2026-12-01|2026-12-31', `${WAS}|2026-12-12`]
    for (const each of cross) {
      const [from = '', to = ''] = each.split('|')
      expect(text(check([total(from, to)], 900)), each).toBe('сверить нельзя: итог за период заходит за дату снимка')
    }
    // Внутри срока — считается целиком, до и после — не при чём.
    expect(expected(check([total('2026-12-11', NOW)], null))).toBe(900)
    expect(expected(check([total('2026-12-01', WAS), total('2026-12-21', '2026-12-25')], null))).toBe(1000)
  })

  it('выписка доведена не до даты снимка', () => {
    const behind = { ...BANK, loadedThrough: '2026-12-12' }
    const made = checkAccount({ accounts, entries: [], balances: [balance(BANK.id, WAS, 10)] }, behind, NOW, 0)
    expect(made && text(made)).toBe('выписка по 12.12 — сверится, когда догрузите')
    const later = checkAccount({ accounts, entries: [], balances: [balance(BANK.id, WAS, 10)] }, behind, '2027-01-05', 0)
    expect(later && text(later)).toBe('выписка по 12.12.2026 — сверится, когда догрузите')
  })

  it('счёт истории, архивный и на паузе не сверяются; даты нет — тоже', () => {
    const data = { accounts, entries: [], balances: [balance(BANK.id, WAS, 10)] }
    for (const over of [{ ledgerOnly: true }, { archived: true }, { pausedSince: NOW }, { deleted: true }]) {
      expect(checkAccount(data, { ...BANK, ...over }, NOW, 0)).toBeNull()
    }
    expect(checkAccount(data, BANK, '', 0)).toBeNull()
  })
})

describe('строка в «Новом снимке»: прежняя сумма — ещё не пересчитано (Р-88)', () => {
  const ILS = currencies[1]
  if (!ILS) throw new Error('нет валюты')
  const spent = [entry(640, '2026-12-12')]
  const whole = [balance(CASH.id, WAS, 1000)]
  const should = `по записям должно быть ${money(36000)}`

  /** Что под суммой наличных, когда в поля вписано `typed`; null — поле не тронуто. */
  function line(entries: Entry[], balances: Balance[], typed: (string | null)[] = [], date = NOW): string {
    const row = draftRow([CASH], balances, currencies, NOW)[0]
    if (!row || !ILS) throw new Error('нет строки')
    const parts = row.parts.map((each, at) => ({ ...each, value: typed[at] ?? each.value }))
    const now = { ...row, parts }
    const made = checkAccount({ accounts, entries, balances }, CASH, date, rowTotal(now, ILS))
    if (!made) throw new Error('счёт не сверяется')
    return formText(made, money, unchanged(now))
  }

  it('ничего не вписано, а записи говорят другое — только сколько должно быть', () => {
    expect(line(spent, whole)).toBe(should)
    // Вписал другое и вернул прошлую сумму — снова «ещё не вписано».
    expect(line(spent, whole, ['1000'])).toBe(should)
  })

  it('вписано — ответ: сходится или разница', () => {
    expect(line(spent, whole, ['360'])).toBe(`${should} · сходится с записями`)
    expect(line(spent, whole, ['300'])).toBe(`${should} · разница ${money(6000)}: прошло мимо записей`)
    expect(line(spent, whole, ['400'])).toBe(`${should} · больше записанного на ${money(4000)}: доход или перевод не внесён`)
  })

  it('прежнее и с записями сходится — так и сказано', () => {
    const even = [entry(100, '2026-12-12'), entry(100, '2026-12-13', { kind: 'income' })]
    expect(line(even, whole)).toBe(`по записям должно быть ${money(100000)} · сходится с записями`)
  })

  it('счёт с частями: изменена одна — счёт пересчитан, ответ с разницей', () => {
    const parts = [balance(CASH.id, WAS, 700, { part: 'кошелёк' }), balance(CASH.id, WAS, 300, { part: 'копилка' })]
    expect(line(spent, parts)).toBe(should)
    expect(line(spent, parts, ['50'])).toBe(`${should} · разница ${money(1000)}: прошло мимо записей`)
  })

  it('часть обнулили и убрали — счёт пересчитан, разница названа, как и с нулём (Р-94)', () => {
    const parts = [balance(CASH.id, WAS, 500, { part: 'кошелёк' }), balance(CASH.id, WAS, 500, { part: 'копилка' })]
    const drafted = draftRow([CASH], parts, currencies, NOW)[0]
    if (!drafted) throw new Error('нет строки')
    const zeroed = { ...drafted, parts: drafted.parts.map((each, at) => (at === 1 ? { ...each, value: '0' } : each)) }
    const texts = [zeroed, withoutPart(zeroed, 1, ILS)].map((row) => {
      const made = checkAccount({ accounts, entries: [entry(400, '2026-12-12')], balances: parts }, CASH, NOW, rowTotal(row, ILS))
      return made && formText(made, money, unchanged(row))
    })
    expect(texts[1]).toBe(`по записям должно быть ${money(60000)} · разница ${money(10000)}: прошло мимо записей`)
    expect(texts[1]).toBe(texts[0])
  })

  it('отложенный платёж без изменений — тоже ещё не вписано', () => {
    const card = [balance(CASH.id, WAS, 1200, { part: 'на счёте' }), balance(CASH.id, WAS, -200, { part: 'кредитка' })]
    expect(line(spent, card)).toBe(should)
    expect(line(spent, card, ['560'])).toBe(`${should} · сходится с записями`)
  })

  it('ответа нет — прежние слова и у нетронутой суммы', () => {
    expect(line(spent, [balance(CASH.id, NOW, 1000)])).toBe('сверять не с чем: это первый снимок')
    // Дату увели к старому снимку: в поле — сумма позднего, а записей за срок нет.
    const two = [balance(CASH.id, '2026-12-01', 900), ...whole]
    expect(line([], two, [], '2026-12-05')).toBe('записей за это время нет')
  })
})

describe('счёт с выписками', () => {
  it('слова другие, и записать разницу нельзя: выписка принесёт её сама', () => {
    const spent = entry(10, '2026-12-12', { accountId: BANK.id, money: { amount: 1000, currency: 'RUB' } })
    const data = { accounts, entries: [spent], balances: [balance(BANK.id, WAS, 100)] }
    const less = checkAccount(data, BANK, NOW, 8000)
    const more = checkAccount(data, BANK, NOW, 9500)
    expect(less && text(less)).toBe(`разница ${money(1000)}: мимо записей или пропуск в выписке`)
    expect(more && text(more)).toBe(`больше записанного на ${money(500)}: мимо записей или пропуск в выписке`)
    expect(less && recordable(less)).toBe(false)
  })

  it('без выписок — помеченный или без отметки «доведена по»', () => {
    expect(hasStatements(BANK)).toBe(true)
    expect(hasStatements({ ...BANK, cash: true })).toBe(false)
    expect(hasStatements({ ...BANK, loadedThrough: undefined })).toBe(false)
  })
})

describe('блок «Сверка с записями»', () => {
  const first = [balance(BANK.id, NOW, 50)]
  const pair = [balance(CASH.id, WAS, 1000), balance(CASH.id, NOW, 310)]

  it('последний снимок каждого счёта, по порядку счетов', () => {
    const list = lastChecks({ accounts: [BANK, CASH], entries: [entry(640, '2026-12-12')], balances: [...first, ...pair] })
    expect(list.map((each) => [each.account.id, each.answer.kind, each.date])).toEqual([
      ['cash', 'counted', NOW],
      ['bank', 'first', NOW],
    ])
    expect(checksHeadline(list)).toBe('не сошлось: 1')
  })

  it('у всех снимок первый или снимков нет — блока нет', () => {
    expect(lastChecks({ accounts, entries: [], balances: first })).toEqual([])
    expect(lastChecks({ accounts, entries: [], balances: [] })).toEqual([])
  })

  it('заголовок не говорит «сходится» за тех, кого сверить нельзя', () => {
    const entries = [entry(690, '2026-12-12')]
    expect(checksHeadline(lastChecks({ accounts, entries, balances: [...pair, ...first] }))).toBe('сходится')
    const behind = [CASH, { ...BANK, loadedThrough: WAS }]
    const both = [...pair, balance(BANK.id, WAS, 40), ...first]
    expect(checksHeadline(lastChecks({ accounts: behind, entries, balances: both }))).toBe('сходится: 1, без ответа: 1')
    expect(checksHeadline(lastChecks({ accounts: behind, entries: [], balances: both }))).toBe('без ответа: 2')
  })
})

describe('сколько на счёте без выписок сейчас (Р-110)', () => {
  /** Строка под «Наличными»: снимок 10.12 — 1 000, сегодня 20.12. */
  function line(entries: Entry[], over: { account?: Partial<Account>; balances?: Balance[]; today?: string } = {}): string | null {
    const account = { ...CASH, ...over.account }
    const balances = over.balances ?? [balance(CASH.id, WAS, 1000)]
    const now = accountNow({ accounts: [account, BANK], entries, balances }, account, over.today ?? NOW)
    return now && nowText(now, money).replace(/\s/g, ' ')
  }
  const spent = entry(60, '2026-12-12')
  const total = (from: string, to: string) => entry(100, '', { date: undefined, period: { from, to } })
  const PERIOD = 'по записям не посчитать: итог за период заходит за дату снимка'

  it('снимок и всё записанное после него; то же число, что «должно быть» в форме на сегодня', () => {
    const entries = [
      entry(300, '2026-12-11', { kind: 'income' }),
      spent,
      entry(30, '2026-12-13', { kind: 'transfer', toAccountId: BANK.id }),
      entry(7, '2026-12-14', { kind: 'transfer', accountId: 'card', toAccountId: CASH.id }),
      total('2026-12-15', NOW),
      entry(500, '2026-12-13', { accountId: 'card' }),
    ]
    expect(line(entries)).toBe(`по записям сейчас ≈ ${money(111700)}, снимок от 10.12`)
    expect(expected(check(entries, null))).toBe(1117)
  })

  it('общая трата — целой суммой, а не своей долей', () => {
    expect(line([entry(400, '2026-12-12', { refs: ['spend'] })])).toContain(`≈ ${money(60000)},`)
  })

  it('запись в день снимка не входит, сегодняшняя входит, завтрашняя — нет', () => {
    expect(line([entry(1, WAS), entry(20, NOW), entry(300, '2026-12-21')])).toContain(`≈ ${money(98000)},`)
    expect(line([entry(1, WAS), entry(300, '2026-12-21')])).toBeNull()
  })

  it('снимок другого года — с годом', () => {
    expect(line([spent], { today: '2027-01-05' })).toBe(`по записям сейчас ≈ ${money(94000)}, снимок от 10.12.2026`)
  })

  it('счёт по частям — одно число на весь счёт', () => {
    const balances = [balance(CASH.id, WAS, 700, { part: 'карта' }), balance(CASH.id, WAS, 300, { part: 'накопительный' })]
    expect(line([spent], { balances })).toBe(`по записям сейчас ≈ ${money(94000)}, снимок от 10.12`)
  })

  it('отложенный платёж вычтен, и это сказано; погашенный — ни слова', () => {
    const card = (owed: number) => [balance(CASH.id, WAS, 1000, { part: 'на счёте' }), balance(CASH.id, WAS, -owed, { part: 'кредитка' })]
    expect(line([spent], { balances: card(200) })).toBe(
      `по записям сейчас ≈ ${money(74000)} за вычетом отложенного платежа, снимок от 10.12`,
    )
    expect(line([spent], { balances: card(0) })).toBe(`по записям сейчас ≈ ${money(94000)}, снимок от 10.12`)
  })

  it('меньше нуля — как есть, с минусом', () => {
    const text = line([entry(1200, '2026-12-12')])
    expect(text).toContain(`≈ ${money(-20000)},`)
    expect(text).toMatch(/≈ [-−]200,00/)
  })

  it('снимка нет, или после него ничего не записано — строки нет', () => {
    expect(line([spent], { balances: [] })).toBeNull()
    expect(line([])).toBeNull()
    expect(line([entry(60, '2026-12-12', { deleted: true })])).toBeNull()
  })

  it('снимок от сегодня — последнее известное: строки нет, прошлый снимок не берётся', () => {
    const balances = [balance(CASH.id, WAS, 1000), balance(CASH.id, NOW, 310)]
    expect(line([spent, entry(5, NOW)], { balances })).toBeNull()
    expect(line([spent, total('2026-12-01', '2026-12-31')], { balances })).toBeNull()
  })

  it('снимок с датой позже сегодня не берётся: считается от последнего наступившего', () => {
    const ahead = balance(CASH.id, '2026-12-25', 5)
    expect(line([spent], { balances: [balance(CASH.id, WAS, 1000), ahead] })).toBe(
      `по записям сейчас ≈ ${money(94000)}, снимок от 10.12`,
    )
    expect(line([spent], { balances: [ahead] })).toBeNull()
  })

  it('перевод из другой валюты без «сколько пришло» — причина вместо числа', () => {
    const exchange = (over: Partial<Entry> = {}) =>
      entry(0, '2026-12-12', { kind: 'transfer', accountId: BANK.id, toAccountId: CASH.id, money: { amount: 900000, currency: 'RUB' }, ...over })
    expect(line([exchange(), spent])).toBe('по записям не посчитать: у 1 перевода не указано, сколько пришло')
    expect(line([exchange(), exchange()])).toBe('по записям не посчитать: у 2 переводов не указано, сколько пришло')
    expect(line([exchange({ toMoney: { amount: 35000, currency: 'ILS' } })])).toContain(`≈ ${money(135000)},`)
  })

  it('итог за период начался до снимка или кончается позже сегодня — причина вместо числа', () => {
    expect(line([total('2026-12-05', '2026-12-12'), spent])).toBe(PERIOD)
    expect(line([total(WAS, '2026-12-12')])).toBe(PERIOD)
    expect(line([total('2026-12-15', '2026-12-31')])).toBe(PERIOD)
    // Кончился до снимка или ещё не начался — ни при чём.
    expect(line([total('2026-12-01', WAS), total('2026-12-21', '2026-12-31')])).toBeNull()
  })

  it('счёт с выписками, без пометки, архивный, на паузе, счёт истории — строки нет', () => {
    const not: Partial<Account>[] = [
      { cash: undefined, loadedThrough: NOW },
      { cash: undefined },
      { archived: true },
      { pausedSince: WAS },
      { ledgerOnly: true },
      { deleted: true },
    ]
    for (const account of not) expect(line([spent], { account }), JSON.stringify(account)).toBeNull()
  })
})

describe('«Записать разницу»', () => {
  const data = (entries: Entry[], actual = 310) => ({
    accounts,
    currencies,
    categories,
    entries,
    balances: [balance(CASH.id, WAS, 1000), balance(CASH.id, NOW, actual)],
  })
  const seenIn = (all: ReturnType<typeof data>) => {
    const [seen] = lastChecks(all)
    if (!seen) throw new Error('сверки нет')
    return seen
  }

  it('меньше — расходом, днём снимка; после записи разницы нет', () => {
    const all = data([entry(640, '2026-12-12')])
    const made = differenceEntry(all, seenIn(all), 'food')
    if (!made || !('entry' in made)) throw new Error('не записалось')
    expect(made.entry).toMatchObject({
      kind: 'expense',
      accountId: CASH.id,
      money: { amount: 5000, currency: 'ILS' },
      date: NOW,
      categoryId: 'food',
      note: DIFFERENCE_NOTE,
    })
    const after = { ...all, entries: [...all.entries, made.entry] }
    expect(text(seenIn(after))).toBe('сходится с записями')
    // Второй тап по той же кнопке: разницы уже нет, писать нечего (Р-60).
    expect(differenceEntry(after, seenIn(all), 'food')).toBeNull()
  })

  it('больше — доходом, и без единой записи тоже', () => {
    const all = data([], 1200)
    const made = differenceEntry(all, seenIn(all), 'gift')
    if (!made || !('entry' in made)) throw new Error('не записалось')
    expect(made.entry).toMatchObject({ kind: 'income', money: { amount: 20000, currency: 'ILS' } })
    expect(text(seenIn({ ...all, entries: [made.entry] }))).toBe('сходится с записями')
  })

  it('категории нет — отказ словами; числа изменились — вопрос, а не запись', () => {
    const all = data([entry(640, '2026-12-12')])
    expect(differenceEntry(all, seenIn(all), '')).toEqual({ problem: 'не выбрана категория' })
    const moved = { ...all, entries: [...all.entries, entry(20, '2026-12-13')] }
    expect(differenceEntry(moved, seenIn(all), 'food')).toEqual({ problem: 'числа изменились — посмотрите сверку ещё раз' })
  })
})
