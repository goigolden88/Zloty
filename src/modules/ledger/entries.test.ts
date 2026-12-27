import { describe, expect, it } from 'vitest'
import type { Account, Currency, Entry } from '../../app/model.ts'
import { monthPeriod } from '../../shared/core/dates.ts'
import {
  arrivalCurrency,
  arrivedAmount,
  CATEGORY_CHIPS,
  draftOf,
  draftOfFields,
  editEntry,
  emptied,
  entriesOfMonth,
  fieldsOf,
  fieldsOfRecent,
  frequentCategories,
  lastDayOn,
  makeEntry,
  monthRecorded,
  offeredAccountId,
  pausedIn,
  RECENT_MAX,
  recentEntries,
  recordedThrough,
  toAmountAfter,
  type EntryData,
  type EntryDraft,
} from './entries.ts'

/** Суммы, счета и даты примеров выдуманы: код публичный (CLAUDE.md). */
const AT = '2026-09-20T10:00:00.000Z'

const RUB: Currency = { id: 'cur', updatedAt: AT, code: 'RUB', name: 'Рубль', decimals: 2, order: 0 }

const BANK: Account = { id: 'acc-1', updatedAt: AT, name: 'Синий банк', currency: 'RUB', kind: 'savings', order: 0 }
const CASH: Account = { id: 'acc-2', updatedAt: AT, name: 'Наличные', currency: 'RUB', kind: 'savings', order: 1 }

const CATEGORIES = [
  { id: 'cat-food', side: 'expense' as const },
  { id: 'cat-pay', side: 'income' as const },
]

function data(entries: readonly Entry[] = []): EntryData {
  return { accounts: [BANK, CASH], currencies: [RUB], categories: CATEGORIES, entries }
}

function draft(fields: Partial<EntryDraft> = {}): EntryDraft {
  return { kind: 'expense', accountId: BANK.id, amount: '100', date: '2026-09-10', categoryId: 'cat-food', ...fields }
}

/** Запись, которая должна была получиться. Не получилась — тест падает внятно. */
function made(result: ReturnType<typeof makeEntry>): Entry {
  if ('problem' in result) throw new Error(`не записалось: ${result.problem}`)
  return result.entry
}

function problem(result: ReturnType<typeof makeEntry>): string {
  if ('entry' in result) throw new Error('записалось, хотя не должно было')
  return result.problem
}

describe('какой счёт предлагает форма новой записи (Р-73)', () => {
  const byHand = (id: string, accountId: string, over: Partial<Entry> = {}): Entry => ({
    id,
    updatedAt: AT,
    kind: 'expense',
    accountId,
    money: { amount: 100, currency: 'RUB' },
    date: '2026-09-10',
    ...over,
  })
  const receipts = (entry: Entry) => entry.note === 'из чека'
  const offer = (entries: Entry[], offered: Account[] = [BANK, CASH]) => offeredAccountId(offered, entries, receipts)

  it('последней внесённой рукой — по времени внесения, а не по дате покупки', () => {
    expect(offer([byHand('b', CASH.id, { date: '2026-09-01' }), byHand('a', BANK.id, { date: '2026-09-20' })])).toBe(CASH.id)
  })

  it('выписка, регулярная, операция из чека и удалённая — не рука', () => {
    const last = byHand('a', CASH.id)
    for (const over of [{ ext: 'k' }, { recurringId: 'r' }, { note: 'из чека' }, { deleted: true }]) {
      expect(offer([last, byHand('b', BANK.id, over)])).toBe(CASH.id)
      expect(offer([byHand('b', CASH.id, over)])).toBe(BANK.id)
    }
  })

  it('счёт последней в архиве — первый, а не счёт предпоследней', () => {
    const other: Account = { ...CASH, id: 'acc-3', order: 2 }
    expect(offer([byHand('a', CASH.id), byHand('b', 'в архиве')], [BANK, CASH, other])).toBe(BANK.id)
  })

  it('внесённых рукой нет — первый; счетов нет — пусто', () => {
    expect(offer([])).toBe(BANK.id)
    expect(offer([], [])).toBe('')
  })
})

describe('недавние и частые категории (Р-106)', () => {
  const [FOOD, CAFE, BUS] = ['cat-food', 'cat-cafe', 'cat-bus'].map((id) => ({ id, side: 'expense' as const }))
  const PAY = { id: 'cat-pay', side: 'income' as const }
  const offered = { accounts: [BANK, CASH], categories: [FOOD!, CAFE!, BUS!, PAY] }
  const receipts = (entry: Entry) => entry.note === 'из чека'
  const spent = (id: string, over: Partial<Entry> = {}): Entry => ({
    id,
    updatedAt: AT,
    kind: 'expense',
    accountId: CASH.id,
    money: { amount: 1800, currency: 'RUB' },
    date: '2026-09-10',
    categoryId: 'cat-cafe',
    note: 'кофе',
    ...over,
  })
  const recent = (entries: Entry[]) => recentEntries(offered, entries, receipts).map((each) => each.id)

  it('последние внесённые — первыми, не больше RECENT_MAX', () => {
    const many = Array.from({ length: RECENT_MAX + 2 }, (_, at) => spent(`e${at}`, { money: { amount: 100 + at, currency: 'RUB' } }))
    expect(recent(many)).toEqual(many.map((each) => each.id).reverse().slice(0, RECENT_MAX))
  })

  it('доход — тоже недавний', () => {
    expect(recent([spent('a', { kind: 'income', categoryId: PAY.id })])).toEqual(['a'])
  })

  it('такая же — одна строка, последняя; другое хоть одно поле — своя', () => {
    expect(recent([spent('a'), spent('b', { date: '2026-09-12' })])).toEqual(['b'])
    for (const over of [
      { accountId: BANK.id },
      { categoryId: 'cat-food' },
      { note: 'чай' },
      { note: undefined },
      { money: { amount: 1900, currency: 'RUB' } },
    ]) {
      expect(recent([spent('a'), spent('b', over)])).toEqual(['b', 'a'])
    }
  })

  it.each<[string, Partial<Entry>]>([
    ['из выписки', { ext: 'k' }],
    ['регулярная', { recurringId: 'r' }],
    ['созданная чеком', { note: 'из чека' }],
    ['удалённая', { deleted: true }],
    ['перевод', { kind: 'transfer', categoryId: undefined }],
    ['итог периода', { date: undefined, period: { from: '2026-08-01', to: '2026-08-31' } }],
    ['с архивным или удалённым счётом', { accountId: 'нет в предложенных' }],
    ['с архивной или удалённой категорией', { categoryId: 'нет в предложенных' }],
    ['без категории', { categoryId: undefined }],
    ['с категорией другого вида', { kind: 'income' }],
    ['в прежней валюте счёта', { money: { amount: 1800, currency: 'USD' } }],
  ])('не идёт %s', (_what, over) => {
    expect(recent([spent('a', { note: 'своя' }), spent('b', over)])).toEqual(['a'])
  })

  it('истории нет — пусто', () => {
    expect(recent([])).toEqual([])
  })

  const offer = { accountId: BANK.id, date: '2026-09-25', from: '2026-09-01', to: '2026-09-30' }

  it('заполняет вид, счёт, сумму, категорию и заметку; дата — предложенная, прочее не копируется', () => {
    const old = spent('a', { special: true, for: '2026-08', refs: ['долг'], time: '10:00', money: { amount: 1850, currency: 'RUB' } })
    const start = { ...fieldsOf(null, offer), special: true, forMonth: '2026-07' }
    expect(draftOfFields(fieldsOfRecent(old, 2, start))).toEqual({
      kind: 'expense', accountId: CASH.id, amount: '18.5', date: offer.date, categoryId: 'cat-cafe', note: 'кофе',
    })
  })

  it('«Записать и ещё» оставляет вид, счёт и дату', () => {
    const typed = { ...fieldsOfRecent(spent('a'), 2, fieldsOf(null, offer)), date: '2026-09-20', special: true, forMonth: '2026-08' }
    expect(emptied(typed)).toEqual({ ...fieldsOf(null, offer), accountId: CASH.id, date: '2026-09-20' })
  })

  const chips = (entries: Entry[], max?: number) =>
    frequentCategories([FOOD!, CAFE!, BUS!], 'expense', entries, receipts, max).map((each) => each.id)

  it('частые — первыми, дальше по порядку справочника', () => {
    expect(chips([spent('a', { categoryId: 'cat-bus' }), spent('b', { categoryId: 'cat-bus' }), spent('c')])).toEqual(['cat-bus', 'cat-cafe', 'cat-food'])
    expect(chips([spent('a', { categoryId: 'cat-bus' })], 1)).toEqual(['cat-bus'])
  })

  it('истории нет — первые по порядку справочника, не больше CATEGORY_CHIPS', () => {
    expect(chips([])).toEqual(['cat-food', 'cat-cafe', 'cat-bus'])
    const many = Array.from({ length: CATEGORY_CHIPS + 3 }, (_, at) => ({ id: `c${at}` }))
    expect(frequentCategories(many, 'expense', [], receipts)).toEqual(many.slice(0, CATEGORY_CHIPS))
  })

  it('выписка, регулярная, чек, удалённая и другой вид частоты не дают; архивной нет', () => {
    for (const over of [{ ext: 'k' }, { recurringId: 'r' }, { note: 'из чека' }, { deleted: true }, { kind: 'income' as const }]) {
      expect(chips([spent('a', { categoryId: 'cat-bus', ...over })])[0]).toBe('cat-food')
    }
    expect(chips([spent('a', { categoryId: 'в архиве' })])).toEqual(['cat-food', 'cat-cafe', 'cat-bus'])
  })
})

describe('сумма', () => {
  it('в минимальных единицах валюты счёта, всегда положительная', () => {
    const entry = made(makeEntry(draft({ amount: '1 234,56' }), data()))
    expect(entry.money).toEqual({ amount: 123456, currency: 'RUB' })
  })

  it('со знаком не принимается: направление задаёт вид записи', () => {
    expect(problem(makeEntry(draft({ amount: '-100' }), data()))).toContain('Знак не ставится')
  })

  it('ноль — не сумма', () => {
    expect(problem(makeEntry(draft({ amount: '0' }), data()))).toContain('больше нуля')
  })

  it('валюты счёта нет в справочнике — запись не делается наугад', () => {
    const without: EntryData = { ...data(), currencies: [] }
    expect(problem(makeEntry(draft(), without))).toBe('валюты RUB нет в справочнике')
  })
})

describe('дата или период', () => {
  it('без того и другого записи не бывает', () => {
    expect(problem(makeEntry(draft({ date: undefined }), data()))).toBe('не указана дата')
  })

  it('и то и другое сразу — тоже нет', () => {
    const both = draft({ period: { from: '2026-09-01', to: '2026-09-30' } })
    expect(problem(makeEntry(both, data()))).toContain('или на дату, или за период')
  })

  it('период кончается раньше, чем начинается', () => {
    const back = draft({ date: undefined, period: { from: '2026-09-30', to: '2026-09-01' } })
    expect(problem(makeEntry(back, data()))).toContain('кончается раньше')
  })

  it('итог периода живёт без категории (Р-12)', () => {
    const total = draft({ date: undefined, categoryId: undefined, period: { from: '2026-01-05', to: '2026-02-14' } })
    const entry = made(makeEntry(total, data()))
    expect(entry.period).toEqual({ from: '2026-01-05', to: '2026-02-14' })
    expect('categoryId' in entry).toBe(false)
    expect('date' in entry).toBe(false)
  })

  it('обычная операция без категории не заводится', () => {
    expect(problem(makeEntry(draft({ categoryId: undefined }), data()))).toBe('не выбрана категория')
  })
})

describe('период итога по умолчанию — весь месяц', () => {
  it('с первого по последний день месяца', () => {
    expect(monthPeriod('2026-10')).toEqual({ from: '2026-10-01', to: '2026-10-31' })
    expect(monthPeriod('2026-09')).toEqual({ from: '2026-09-01', to: '2026-09-30' })
  })

  it('февраль — по году: 28-е в обычный, 29-е в високосный', () => {
    expect(monthPeriod('2026-02').to).toBe('2026-02-28')
    expect(monthPeriod('2028-02').to).toBe('2028-02-29')
  })
})

describe('категории', () => {
  it('доходная категория у расхода не принимается', () => {
    expect(problem(makeEntry(draft({ categoryId: 'cat-pay' }), data()))).toContain('доходная категория')
  })

  it('расходная категория у дохода не принимается', () => {
    expect(problem(makeEntry(draft({ kind: 'income', categoryId: 'cat-food' }), data()))).toContain('расходная категория')
  })
})

describe('перевод между своими счетами (Р-12)', () => {
  it('категории у него нет', () => {
    const move = draft({ kind: 'transfer', categoryId: 'cat-food' })
    expect(problem(makeEntry(move, data()))).toContain('категории нет')
  })

  it('второй счёт необязателен', () => {
    const entry = made(makeEntry(draft({ kind: 'transfer', categoryId: undefined }), data()))
    expect('toAccountId' in entry).toBe(false)
    expect(entry.kind).toBe('transfer')
  })

  it('движение внутри одного счёта не записывается вовсе', () => {
    const inside = draft({ kind: 'transfer', categoryId: undefined, toAccountId: BANK.id })
    expect(problem(makeEntry(inside, data()))).toContain('внутри одного счёта')
  })

  it('особым бывает расход, а не перевод', () => {
    const odd = draft({ kind: 'transfer', categoryId: undefined, special: true })
    expect(problem(makeEntry(odd, data()))).toContain('особой бывает трата')
  })

  it('второй счёт из справочника записывается', () => {
    const move = draft({ kind: 'transfer', categoryId: undefined, toAccountId: CASH.id })
    expect(made(makeEntry(move, data())).toAccountId).toBe(CASH.id)
  })
})

describe('«сколько пришло» у перевода между валютами (Р-79)', () => {
  const USD: Currency = { ...RUB, id: 'cur-usd', code: 'USD', name: 'Доллар' }
  const COIN: Currency = { ...RUB, id: 'cur-btc', code: 'BTC', name: 'Биткойн', decimals: 8 }
  const dollars: Account = { ...CASH, id: 'acc-usd', name: 'Доллары', currency: 'USD' }
  const wallet: Account = { ...CASH, id: 'acc-btc', name: 'Кошелёк', currency: 'BTC' }
  const all: EntryData = { ...data(), accounts: [BANK, CASH, dollars, wallet], currencies: [RUB, USD, COIN] }
  const move = (over: Partial<EntryDraft> = {}) =>
    draft({ kind: 'transfer', categoryId: undefined, amount: '9000', toAccountId: dollars.id, toAmount: '100', ...over })

  it('пишется в валюте второго счёта и её знаками', () => {
    expect(made(makeEntry(move(), all)).toMoney).toEqual({ amount: 10000, currency: 'USD' })
    expect(made(makeEntry(move({ toAccountId: wallet.id, toAmount: '0,001' }), all)).toMoney).toEqual({ amount: 100000, currency: 'BTC' })
  })

  it('пусто, валюты одинаковые, счёта нет или это не перевод — поля нет', () => {
    const drafts = [
      move({ toAmount: ' ' }),
      move({ toAccountId: CASH.id }),
      move({ toAccountId: undefined }),
      draft({ toAccountId: dollars.id, toAmount: '100' }),
    ]
    for (const each of drafts) expect('toMoney' in made(makeEntry(each, all))).toBe(false)
  })

  it('не число и ноль — отказ словами', () => {
    for (const toAmount of ['сто', '0', '-5']) {
      expect(problem(makeEntry(move({ toAmount }), all))).toContain('«сколько пришло»')
    }
  })

  it('открыть и сохранить без правок — та же сумма, в знаках своей валюты', () => {
    const entry = made(makeEntry(move({ toAccountId: wallet.id, toAmount: '0,00000099' }), all))
    const was = draftOf(entry, 2, 8)
    expect(was.toAmount).toBe('0.00000099')
    const fields = fieldsOf(was, { accountId: BANK.id, date: '2026-09-25', from: '2026-09-01', to: '2026-09-30' })
    expect(made(editEntry(entry, draftOfFields(fields), all)).toMoney).toEqual(entry.toMoney)
    expect('toAmount' in draftOfFields({ ...fields, kind: 'expense' })).toBe(false)
  })

  it('поле видно только между разными валютами; второй счёт сменил валюту — очищается', () => {
    expect(arrivalCurrency(all.accounts, BANK.id, dollars.id)).toBe('USD')
    expect(arrivalCurrency(all.accounts, BANK.id, CASH.id)).toBeNull()
    expect(arrivalCurrency(all.accounts, BANK.id, '')).toBeNull()
    const second: Account = { ...dollars, id: 'acc-usd-2' }
    const accounts = [...all.accounts, second]
    expect(toAmountAfter(accounts, dollars.id, wallet.id, '100')).toBe('')
    expect(toAmountAfter(accounts, dollars.id, second.id, '100')).toBe('100')
  })

  it('сколько пришло: одинаковые валюты — сама сумма, разные — поле, нет его — неизвестно', () => {
    const entry = made(makeEntry(move(), all))
    expect(arrivedAmount(entry, 'USD')).toBe(10000)
    expect(arrivedAmount({ ...entry, toMoney: undefined }, 'USD')).toBeNull()
    expect(arrivedAmount({ ...entry, toMoney: undefined }, 'RUB')).toBe(900000)
  })
})

describe('либо итог, либо операции (Р-02)', () => {
  const operation: Entry = {
    id: 'e-1',
    updatedAt: AT,
    kind: 'expense',
    accountId: BANK.id,
    money: { amount: 5000, currency: 'RUB' },
    date: '2026-09-10',
  }

  const total: Entry = {
    id: 'e-2',
    updatedAt: AT,
    kind: 'expense',
    accountId: BANK.id,
    money: { amount: 900000, currency: 'RUB' },
    period: { from: '2026-09-01', to: '2026-09-30' },
  }

  it('итог не ложится на период, где уже есть операции', () => {
    const wants = draft({ date: undefined, categoryId: undefined, period: { from: '2026-09-01', to: '2026-09-30' } })
    expect(problem(makeEntry(wants, data([operation])))).toContain('уже есть операции')
  })

  it('операция не ложится в день, покрытый итогом', () => {
    expect(problem(makeEntry(draft({ date: '2026-09-15' }), data([total])))).toContain('покрыт итогом')
  })

  it('два итога с пересекающимися периодами не уживаются', () => {
    const wants = draft({ date: undefined, categoryId: undefined, period: { from: '2026-09-25', to: '2026-10-20' } })
    expect(problem(makeEntry(wants, data([total])))).toContain('периоды пересекаются')
  })

  it('на другом счёте то же самое законно: правило про счёт, а не про месяц', () => {
    const elsewhere = draft({ accountId: CASH.id, date: '2026-09-15' })
    expect(made(makeEntry(elsewhere, data([total]))).accountId).toBe(CASH.id)
  })

  it('перевод итогу не мешает: он не расход и не доход', () => {
    const move: Entry = { ...operation, id: 'e-3', kind: 'transfer', date: '2026-09-12' }
    const wants = draft({ date: undefined, categoryId: undefined, period: { from: '2026-09-01', to: '2026-09-30' } })
    expect(made(makeEntry(wants, data([move]))).period?.to).toBe('2026-09-30')
  })

  it('обычный и особый итоги за один период уживаются (Р-14)', () => {
    const usual: Entry = { ...total, id: 'e-4' }
    const special = draft({
      date: undefined,
      categoryId: undefined,
      special: true,
      period: { from: '2026-09-01', to: '2026-09-30' },
    })
    expect(made(makeEntry(special, data([usual]))).special).toBe(true)
  })

  it('два особых итога на тот же период всё же не уживаются', () => {
    const special: Entry = { ...total, id: 'e-5', special: true }
    const another = draft({
      date: undefined,
      categoryId: undefined,
      special: true,
      period: { from: '2026-09-10', to: '2026-10-05' },
    })
    expect(problem(makeEntry(another, data([special])))).toContain('периоды пересекаются')
  })

  it('доход в период, покрытый итогом расхода, вносится: это разные величины', () => {
    const income = draft({ kind: 'income', date: '2026-09-15', categoryId: 'cat-pay' })
    expect(made(makeEntry(income, data([total]))).kind).toBe('income')
  })

  it('особая операция не спорит с обычным итогом того же периода', () => {
    const odd = draft({ date: '2026-09-15', special: true })
    expect(made(makeEntry(odd, data([total]))).special).toBe(true)
  })

  it('удалённая запись не мешает: надгробие — не операция', () => {
    const gone: Entry = { ...operation, deleted: true }
    const wants = draft({ date: undefined, categoryId: undefined, period: { from: '2026-09-01', to: '2026-09-30' } })
    expect(made(makeEntry(wants, data([gone]))).period?.from).toBe('2026-09-01')
  })
})

describe('пустые поля не пишутся', () => {
  it('запись держит только то, что сказано', () => {
    const entry = made(makeEntry(draft({ note: '   ' }), data()))
    expect(Object.keys(entry).sort()).toEqual(['accountId', 'categoryId', 'date', 'id', 'kind', 'money', 'updatedAt'])
  })

  it('внесённая руками запись ключа импорта не получает (Р-12)', () => {
    expect('ext' in made(makeEntry(draft(), data()))).toBe(false)
  })
})

describe('правка записи (Р-12, п. 4)', () => {
  const loaded: Entry = {
    id: 'e-1',
    updatedAt: AT,
    kind: 'expense',
    accountId: BANK.id,
    money: { amount: 34990, currency: 'RUB' },
    date: '2026-09-14',
    categoryId: 'cat-food',
    ext: 'acc-1:A-77',
    bankText: 'МАГАЗИН У ДОМА 349.90',
  }

  it('ключ импорта и строка выписки переживают правку', () => {
    const next = made(editEntry(loaded, { ...draftOf(loaded, 2), special: true }, data([loaded])))
    expect(next.id).toBe('e-1')
    expect(next.ext).toBe('acc-1:A-77')
    expect(next.bankText).toBe('МАГАЗИН У ДОМА 349.90')
    expect(next.special).toBe(true)
  })

  it('поправленная сумма ключ не ломает: он хранимый, а не вычисляемый', () => {
    const next = made(editEntry(loaded, { ...draftOf(loaded, 2), amount: '400' }, data([loaded])))
    expect(next.money.amount).toBe(40000)
    expect(next.ext).toBe('acc-1:A-77')
  })

  it('запись не спорит сама с собой по правилу «либо итог, либо операции»', () => {
    const total: Entry = {
      id: 'e-2',
      updatedAt: AT,
      kind: 'expense',
      accountId: BANK.id,
      money: { amount: 900000, currency: 'RUB' },
      period: { from: '2026-09-01', to: '2026-09-30' },
    }
    const next = made(editEntry(total, { ...draftOf(total, 2), note: 'поправил' }, data([total])))
    expect(next.note).toBe('поправил')
  })

  it('правка проверяется теми же правилами: доходная категория расходу не годится', () => {
    const wrong = { ...draftOf(loaded, 2), categoryId: 'cat-pay' }
    expect(problem(editEntry(loaded, wrong, data([loaded])))).toContain('доходная категория')
  })

  it('черновик из записи возвращает сумму в обычных единицах', () => {
    expect(draftOf(loaded, 2).amount).toBe('349.9')
  })

  it('крошечная сумма — обычным числом, а не «9.9e-7», и сохраняется той же', () => {
    const coin: Currency = { ...RUB, id: 'cur-2', code: 'BTC', name: 'Биткойн', decimals: 8 }
    const wallet: Account = { ...CASH, id: 'acc-9', name: 'Кошелёк', currency: 'BTC' }
    const tiny: Entry = { ...loaded, id: 'e-9', accountId: wallet.id, money: { amount: 99, currency: 'BTC' } }
    const was = draftOf(tiny, coin.decimals)
    expect(was.amount).toBe('0.00000099')
    const all: EntryData = { ...data([tiny]), accounts: [wallet], currencies: [coin] }
    expect(made(editEntry(tiny, was, all)).money).toEqual({ amount: 99, currency: 'BTC' })
  })
})

describe('открыть и сохранить без правок — та же запись', () => {
  const PERIOD = { from: '2026-08-01', to: '2026-08-31' }
  const OFFER = { accountId: CASH.id, date: '2026-09-25', from: '2026-09-01', to: '2026-09-30' }
  const common = { updatedAt: AT, money: { amount: 34990, currency: 'RUB' }, accountId: 'acc-old' }

  const expense: Entry = {
    ...common,
    id: 'k-1',
    kind: 'expense',
    date: '2026-09-14',
    time: '12:05',
    categoryId: 'cat-old',
    special: true,
    for: '2026-08',
    note: 'на двоих',
    ext: 'acc-old:A-77',
    bankText: 'МАГАЗИН У ДОМА 349.90',
    recurringId: 'rec-1',
    refs: ['spend-1'],
  }
  const income: Entry = { ...common, id: 'k-2', kind: 'income', date: '2026-09-15', categoryId: 'cat-pay', ext: 'acc-old:A-78' }
  const transfer: Entry = { ...common, id: 'k-3', kind: 'transfer', accountId: CASH.id, toAccountId: 'acc-old', date: '2026-09-16', time: '09:00' }
  const totalExpense: Entry = { ...common, id: 'k-4', kind: 'expense', period: PERIOD, special: true }
  const totalIncome: Entry = { ...common, id: 'k-5', kind: 'income', period: PERIOD, categoryId: 'cat-pay' }
  const list = [expense, income, transfer, totalExpense, totalIncome]

  // Счёт и расходная категория — архивные: у старых записей так и бывает.
  const all: EntryData = {
    accounts: [BANK, CASH, { ...BANK, id: 'acc-old', name: 'Старая карта', archived: true }],
    currencies: [RUB],
    categories: [...CATEGORIES, { id: 'cat-old', side: 'expense' }],
    entries: list,
  }

  const cases: [string, Entry][] = [
    ['расход', expense],
    ['доход', income],
    ['перевод', transfer],
    ['итог расхода', totalExpense],
    ['итог дохода', totalIncome],
  ]

  it.each(cases)('%s: черновик записи', (_name, entry) => {
    const next = made(editEntry(entry, draftOf(entry, 2), all))
    expect({ ...next, updatedAt: AT }).toEqual(entry)
  })

  it.each(cases)('%s: через поля формы', (_name, entry) => {
    const next = made(editEntry(entry, draftOfFields(fieldsOf(draftOf(entry, 2), OFFER)), all))
    expect({ ...next, updatedAt: AT }).toEqual(entry)
  })

  it('новая запись начинается с расхода на предложенном счёте, а не с итога', () => {
    const start = fieldsOf(null, OFFER)
    expect(start).toMatchObject({ kind: 'expense', total: false, accountId: CASH.id, date: '2026-09-25', from: '2026-09-01' })
  })

  it('«особая» — только у расхода: у итога дохода отметка в запись не идёт', () => {
    const fields = { ...fieldsOf(draftOf(totalIncome, 2), OFFER), special: true }
    expect('special' in draftOfFields(fields)).toBe(false)
    expect(draftOfFields({ ...fields, kind: 'expense' }).special).toBe(true)
  })
})

describe('чтение месяца', () => {
  const list: Entry[] = [
    { id: 'a', updatedAt: AT, kind: 'expense', accountId: BANK.id, money: { amount: 1, currency: 'RUB' }, date: '2026-09-10', time: '09:00' },
    { id: 'b', updatedAt: AT, kind: 'expense', accountId: BANK.id, money: { amount: 2, currency: 'RUB' }, date: '2026-09-10', time: '19:00' },
    { id: 'c', updatedAt: AT, kind: 'expense', accountId: BANK.id, money: { amount: 3, currency: 'RUB' }, date: '2026-08-31' },
    { id: 'd', updatedAt: AT, kind: 'expense', accountId: CASH.id, money: { amount: 4, currency: 'RUB' }, period: { from: '2026-08-20', to: '2026-09-05' } },
  ]

  it('позже — выше; запись без времени не теряется', () => {
    expect(entriesOfMonth(list, '2026-09').operations.map((each) => each.id)).toEqual(['b', 'a'])
  })

  it('итог, задевающий месяц, назван отдельно: по месяцам он не дробится', () => {
    const month = entriesOfMonth(list, '2026-09')
    expect(month.periods.map((each) => each.id)).toEqual(['d'])
    expect(entriesOfMonth(list, '2026-08').periods.map((each) => each.id)).toEqual(['d'])
  })

  it('последний загруженный день счёта — для промпта импорта', () => {
    expect(lastDayOn(list, BANK.id)).toBe('2026-09-10')
    expect(lastDayOn(list, CASH.id)).toBe('2026-09-05')
    expect(lastDayOn(list, 'нет такого')).toBeNull()
  })
})

describe('с какого дня брать следующую выписку (Р-12, п. 5; Р-19)', () => {
  const AT2 = '2026-09-20T10:00:00.000Z'
  const spend = (accountId: string, date: string): Entry => ({
    id: `s-${date}-${accountId}`,
    updatedAt: AT2,
    kind: 'expense',
    accountId,
    money: { amount: 100, currency: 'RUB' },
    date,
    categoryId: 'cat',
  })
  const move = (from: string, to: string, date: string): Entry => ({
    id: `t-${date}`,
    updatedAt: AT2,
    kind: 'transfer',
    accountId: from,
    toAccountId: to,
    money: { amount: 2000, currency: 'RUB' },
    date,
  })

  it('перевод со счёта не сдвигает день: он мог приехать из чужой выписки', () => {
    // Выписка счёта «a» кончилась первого, но перевод с него на «b»
    // пришёл из выписки «b» и датирован восемнадцатым.
    const entries = [spend('a', '2026-09-01'), move('a', 'b', '2026-09-18')]
    expect(lastDayOn(entries, 'a')).toBe('2026-09-01')
  })

  it('свои расход и доход день двигают', () => {
    const entries = [spend('a', '2026-09-01'), spend('a', '2026-09-14')]
    expect(lastDayOn(entries, 'a')).toBe('2026-09-14')
  })

  it('на счёте одни переводы — операций ещё нет', () => {
    expect(lastDayOn([move('a', 'b', '2026-09-18')], 'a')).toBeNull()
  })
})

describe('по какое число доведены выписки (Р-26)', () => {
  const blue: Account = {
    id: 'a1',
    updatedAt: AT,
    name: 'Синий банк',
    currency: 'RUB',
    kind: 'savings',
    loadedThrough: '2026-09-18',
    order: 0,
  }
  const green: Account = { ...blue, id: 'a2', name: 'Зелёный банк', loadedThrough: '2026-09-16' }
  /** Наличные: выписки нет и не будет, срока не задают. */
  const cash: Account = { ...blue, id: 'a3', name: 'Наличные', loadedThrough: undefined }
  const old: Account = { ...blue, id: 'a4', name: 'Таблица', ledgerOnly: true, loadedThrough: '2025-01-01' }

  // Пока отстала хотя бы одна выписка, расход этих дней неизвестен. Счёт
  // называется: без имени «доведено по шестнадцатое» — загадка.
  it('берётся выписка, отставшая сильнее всех, и счёт назван', () => {
    const found = recordedThrough([blue, green])
    expect(found?.day).toBe('2026-09-16')
    expect(found?.account.name).toBe('Зелёный банк')
  })

  it('счёт без выписок срока не задаёт', () => {
    expect(recordedThrough([blue, cash])?.day).toBe('2026-09-18')
  })

  it('счёт истории не тянет срок на год назад', () => {
    expect(recordedThrough([blue, old])?.day).toBe('2026-09-18')
  })

  it('архивный счёт молчит', () => {
    expect(recordedThrough([blue, { ...green, archived: true }])?.day).toBe('2026-09-18')
  })

  it('выписок не грузили вовсе — срока нет, и месяц считается по календарю', () => {
    expect(recordedThrough([cash])).toBeNull()
  })
})

describe('счёт на паузе (Р-62)', () => {
  const blue: Account = {
    id: 'a1',
    updatedAt: AT,
    name: 'Синий банк',
    currency: 'RUB',
    kind: 'savings',
    loadedThrough: '2026-10-10',
    order: 0,
  }
  /** Банк недоступен: выписка застряла на третьем числе. */
  const yellow: Account = { ...blue, id: 'a2', name: 'Жёлтый банк', loadedThrough: '2026-10-03', pausedSince: '2026-10-03' }
  const cash: Account = { ...blue, id: 'a3', name: 'Наличные', loadedThrough: undefined }

  it('счёт на паузе срок не задаёт, но возвращается списком', () => {
    const found = monthRecorded([blue, yellow, cash])
    expect(found.recorded?.day).toBe('2026-10-10')
    expect(found.recorded?.account.name).toBe('Синий банк')
    expect(found.paused.map((each) => each.name)).toEqual(['Жёлтый банк'])
  })

  // Срез итогов по-прежнему держится за самый отставший счёт.
  it('прежний срок паузы не знает', () => {
    expect(recordedThrough([blue, yellow])?.day).toBe('2026-10-03')
  })

  it('все счета с выписками на паузе — срока нет, а не «записей нет»', () => {
    const found = monthRecorded([yellow, cash])
    expect(found.recorded).toBeNull()
    expect(found.paused).toHaveLength(1)
  })

  it('архивный счёт и счёт истории на паузе не называются', () => {
    const found = monthRecorded([blue, { ...yellow, archived: true }, { ...yellow, id: 'a4', ledgerOnly: true }])
    expect(found.paused).toEqual([])
  })

  it('месяц, загруженный целиком до паузы, о ней не говорит', () => {
    expect(pausedIn([yellow], '2026-09')).toEqual([])
    expect(pausedIn([yellow], '2026-10').map((each) => each.id)).toEqual(['a2'])
    expect(pausedIn([{ ...yellow, pausedSince: '2026-09-30' }], '2026-09')).toEqual([])
    expect(pausedIn([{ ...yellow, pausedSince: '2026-09-29' }], '2026-09')).toHaveLength(1)
  })
})
