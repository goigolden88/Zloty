import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { config } from '../../app/config.ts'
import type { Account, Category, Entry, Recurring } from '../../app/model.ts'
import { createDb } from '../../shared/core/db.ts'
import {
  findPriceChanges,
  findSubscriptions,
  hidePrice,
  readFoundMemory,
  refuseSubscription,
  takePrice,
  takeSubscription,
  type FoundData,
  type Taken,
} from './found.ts'
import { dueThisMonth } from './recurring.ts'

/** Названия и суммы выдуманы: код публичный (CLAUDE.md, «Личные данные»). */
const AT = '2026-09-20T10:00:00.000Z'
const TODAY = '2026-12-15'

const BANK: Account = { id: 'acc', updatedAt: AT, name: 'Синий банк', currency: 'RUB', kind: 'savings', order: 0 }
const CARD: Account = { ...BANK, id: 'card', name: 'Зелёный банк', order: 1 }
const FUN: Category = { id: 'fun', updatedAt: AT, name: 'Отдых', side: 'expense', order: 0 }
const LINK: Category = { id: 'link', updatedAt: AT, name: 'Связь', side: 'expense', order: 1 }
const PAY: Category = { id: 'pay', updatedAt: AT, name: 'Зарплата', side: 'income', order: 0 }

let n = 0
function spent(date: string, rubles: number, over: Partial<Entry> = {}): Entry {
  return {
    id: `e${n++}`,
    updatedAt: AT,
    kind: 'expense',
    accountId: BANK.id,
    money: { amount: Math.round(rubles * 100), currency: 'RUB' },
    date,
    categoryId: FUN.id,
    bankText: `ЗВУКОТЕКА ${rubles.toFixed(2)} RUB`,
    ...over,
  }
}

function template(over: Partial<Recurring> = {}): Recurring {
  return {
    id: 'r',
    updatedAt: AT,
    name: 'Связь',
    categoryId: LINK.id,
    accountId: BANK.id,
    expected: { amount: 29900, currency: 'RUB' },
    every: { months: 1 },
    from: '2026-01',
    order: 0,
    ...over,
  }
}

function data(entries: Entry[], over: Partial<FoundData> = {}): FoundData {
  return {
    entries,
    recurring: [],
    categories: [FUN, LINK, PAY],
    accounts: [BANK, CARD],
    specials: [],
    withReceipt: new Set(),
    ...over,
  }
}

const count = (entries: Entry[], over: Partial<FoundData> = {}, today = TODAY) =>
  findSubscriptions(data(entries, over), today).length

const THREE = () => [spent('2026-10-14', 299), spent('2026-11-14', 299), spent('2026-12-14', 299)]

function taken(result: ReturnType<typeof takeSubscription>): Taken {
  if (!result) throw new Error('предложения нет')
  if ('problem' in result) throw new Error(result.problem)
  return result
}

/** База после записи: то же, что сделает экран. */
function after(before: FoundData, { record, entries }: Taken): FoundData {
  const changed = new Map(entries.map((each) => [each.id, each]))
  return {
    ...before,
    recurring: record ? [...before.recurring, record] : before.recurring,
    entries: before.entries.map((each) => changed.get(each.id) ?? each),
  }
}

describe('похоже на подписку', () => {
  it('три месяца подряд — да: кто, сколько, с какого месяца', () => {
    const [found, ...rest] = findSubscriptions(data(THREE()), TODAY)
    expect(rest).toEqual([])
    expect(found).toMatchObject({
      name: 'ЗВУКОТЕКА',
      money: { amount: 29900, currency: 'RUB' },
      accountId: BANK.id,
      categoryId: FUN.id,
      twin: null,
    })
    expect(found?.charges.map((each) => each.month)).toEqual(['2026-10', '2026-11', '2026-12'])
  })

  it('два месяца — нет; пропуск месяца — нет', () => {
    expect(count(THREE().slice(1))).toBe(0)
    expect(count([spent('2026-08-14', 299), spent('2026-09-14', 299), spent('2026-11-14', 299), spent('2026-12-14', 299)])).toBe(0)
  })

  it('два списания в одном месяце — нет, даже если второе с чеком или особое', () => {
    const second = spent('2026-11-15', 299)
    expect(count([...THREE(), second])).toBe(0)
    expect(count([...THREE(), second], { withReceipt: new Set([second.id]) })).toBe(0)
    expect(count([...THREE(), { ...second, special: true }])).toBe(0)
  })

  it('последнее списание — в этом или прошлом месяце, старше — уже отписались', () => {
    expect(count(THREE(), {}, '2027-01-31')).toBe(1)
    expect(count(THREE(), {}, '2027-02-01')).toBe(0)
    expect(count(THREE(), {}, '2027-06-15')).toBe(0)
  })

  it('дни 30, 1, 30 — рядом', () => {
    expect(count([spent('2026-09-30', 299), spent('2026-10-01', 299), spent('2026-11-30', 299)])).toBe(1)
  })

  it('платёж тридцатого пришёл первого числа — месяц его, и регулярная закрыта', () => {
    const before = data([spent('2026-01-30', 299), spent('2026-03-01', 299), spent('2026-03-30', 299)])
    const next = after(before, taken(takeSubscription(before, '2026-04-02', 'звукотека', 'Музыка')))
    expect(next.recurring[0]?.from).toBe('2026-01')
    expect(next.entries.map((each) => each.for)).toEqual([undefined, '2026-02', undefined])
    for (const month of ['2026-01', '2026-02', '2026-03']) {
      expect(dueThisMonth(next, month).map((each) => each.entries.length), month).toEqual([1])
    }
  })

  it('разброс дней: пять — да, шесть — нет', () => {
    expect(count([spent('2026-10-10', 299), spent('2026-11-15', 299), spent('2026-12-12', 299)])).toBe(1)
    expect(count([spent('2026-10-09', 299), spent('2026-11-15', 299), spent('2026-12-12', 299)])).toBe(0)
  })

  it('299 → 299 → 349 — подписка, сумма последняя', () => {
    const [found] = findSubscriptions(data([spent('2026-10-14', 299), spent('2026-11-14', 299), spent('2026-12-14', 349)]), TODAY)
    expect(found?.money.amount).toBe(34900)
  })

  it('магазин раз в месяц с разными суммами — нет; шаг ровно в четверть — да', () => {
    expect(count([spent('2026-10-14', 1200), spent('2026-11-14', 3400), spent('2026-12-14', 800)])).toBe(0)
    expect(count([spent('2026-10-14', 400), spent('2026-11-14', 500), spent('2026-12-14', 375)])).toBe(1)
    expect(count([spent('2026-10-14', 400), spent('2026-11-14', 501), spent('2026-12-14', 501)])).toBe(0)
  })

  it('разные счета или валюты — нет', () => {
    const [one, two, three] = THREE()
    if (!one || !two || !three) throw new Error('нет операций')
    expect(count([one, two, { ...three, accountId: CARD.id }])).toBe(0)
    expect(count([one, two, { ...three, money: { amount: 29900, currency: 'USD' } }])).toBe(0)
  })

  it('возврат от получателя и удалённая операция не мешают', () => {
    const refund = spent('2026-11-20', 299, { kind: 'income', categoryId: PAY.id })
    expect(count([...THREE(), refund, spent('2026-11-21', 299, { deleted: true })])).toBe(1)
  })

  it('особая, с чеком, связанная с тратой комнаты, внутри особого периода — нет', () => {
    const [one, two, three] = THREE()
    if (!one || !two || !three) throw new Error('нет операций')
    expect(count([one, two, { ...three, special: true }])).toBe(0)
    expect(count([one, two, { ...three, refs: ['spend'] }])).toBe(0)
    expect(count([one, two, three], { withReceipt: new Set([two.id]) })).toBe(0)
    expect(count([one, two, three], { specials: [{ id: 's', updatedAt: AT, from: '2026-11-10', to: '2026-11-20' }] })).toBe(0)
  })

  it('без строки выписки и со слишком общей — нет: получателя нет', () => {
    expect(count(THREE().map(({ bankText: _, ...each }) => each))).toBe(0)
    expect(count(THREE().map((each) => ({ ...each, bankText: 'Перевод 299.00 RUB' })))).toBe(0)
  })

  it('категория — самая частая из живых', () => {
    const [one, two, three] = THREE()
    if (!one || !two || !three) throw new Error('нет операций')
    const mixed = [{ ...one, categoryId: LINK.id }, { ...two, categoryId: LINK.id }, three]
    expect(findSubscriptions(data(mixed), TODAY)[0]?.categoryId).toBe(LINK.id)
    const gone = data(mixed, { categories: [FUN, { ...LINK, deleted: true }] })
    expect(findSubscriptions(gone, TODAY)[0]?.categoryId).toBe(FUN.id)
  })
})

describe('«Завести»', () => {
  it('регулярная с месяца первого списания, операции отмечены, `for` не затёрт, прошлые месяцы закрыты', () => {
    const entries = [spent('2026-10-14', 299, { for: '2026-10' }), spent('2026-11-14', 299), spent('2026-12-14', 349)]
    const before = data(entries)
    const made = taken(takeSubscription(before, TODAY, 'звукотека', ' Музыка '))
    expect(made.record).toMatchObject({
      name: 'Музыка',
      categoryId: FUN.id,
      accountId: BANK.id,
      expected: { amount: 34900, currency: 'RUB' },
      every: { months: 1 },
      from: '2026-10',
    })
    expect(made.entries).toEqual(entries.map((each) => ({ ...each, recurringId: made.record?.id })))
    const next = after(before, made)
    for (const month of ['2026-10', '2026-11', '2026-12']) expect(dueThisMonth(next, month)[0]?.entries).toHaveLength(1)
  })

  it('дважды быстро — один шаблон: по свежей базе предлагать уже нечего', () => {
    const before = data(THREE())
    const next = after(before, taken(takeSubscription(before, TODAY, 'звукотека', 'Музыка')))
    expect(takeSubscription(next, TODAY, 'звукотека', 'Музыка')).toBeNull()
    expect(findSubscriptions(next, TODAY)).toEqual([])
  })

  it('имя занято или пусто — отказ словами, ничего не пишется', () => {
    const busy = data(THREE(), { recurring: [template()] })
    expect(takeSubscription(busy, TODAY, 'звукотека', 'связь')).toEqual({ problem: 'регулярная «связь» уже есть' })
    expect(takeSubscription(busy, TODAY, 'звукотека', ' ')).toEqual({ problem: 'у регулярной нет названия' })
  })
})

describe('«Отметить» — регулярная уже есть', () => {
  it('имя шаблона совпало с получателем: второй не заводится, отмечаются незакрытые месяцы', () => {
    const before = data(THREE(), { recurring: [template({ name: 'Звукотека', from: '2026-11' })] })
    const [found] = findSubscriptions(before, TODAY)
    expect(found?.twin?.id).toBe('r')
    const made = taken(takeSubscription(before, TODAY, 'звукотека', 'что угодно'))
    expect(made.record).toBeNull()
    expect(made.entries.map((each) => [each.date, each.recurringId])).toEqual([['2026-11-14', 'r'], ['2026-12-14', 'r']])
    // Октябрь шаблон не ждёт — предлагать больше нечего.
    expect(findSubscriptions(after(before, made), TODAY)).toEqual([])
    expect(findSubscriptions(after(before, made), '2026-11-15')).toEqual([])
  })

  it('шаблон назвали иначе, но его операции — этого получателя: тоже «Отметить»', () => {
    const old = spent('2026-09-14', 299, { recurringId: 'r' })
    const [found] = findSubscriptions(data([old, ...THREE()], { recurring: [template({ name: 'Музыка' })] }), TODAY)
    expect(found?.twin?.id).toBe('r')
    expect(found?.toMark).toHaveLength(3)
  })

  it('те же месяцы шаблон закрыл другими списаниями — это вторая подписка', () => {
    const first = ['2026-10-02', '2026-11-02', '2026-12-02'].map((day) => spent(day, 150, { recurringId: 'r' }))
    const [found] = findSubscriptions(data([...first, ...THREE()], { recurring: [template({ name: 'Музыка' })] }), TODAY)
    expect(found).toMatchObject({ twin: null })
  })

  it('удалённая и закончившаяся — не помеха новой', () => {
    for (const over of [{ deleted: true as const }, { to: '2026-08' }]) {
      const [found] = findSubscriptions(data(THREE(), { recurring: [template({ name: 'Звукотека', ...over })] }), TODAY)
      expect(found).toMatchObject({ twin: null })
    }
  })
})

describe('изменилась цена', () => {
  const paid = (date: string, rubles: number, over: Partial<Entry> = {}) => spent(date, rubles, { recurringId: 'r', ...over })
  const changes = (entries: Entry[], recurring = template(), seen = {}) =>
    findPriceChanges(data(entries, { recurring: [recurring] }), TODAY, seen)

  it('подорожала: было, стало и на сколько в год', () => {
    const [found] = changes([paid('2026-10-14', 299), paid('2026-11-14', 299), paid('2026-12-14', 349)])
    expect(found).toMatchObject({ was: { amount: 29900 }, now: { amount: 34900 }, month: '2026-12', perYear: { amount: 60000 } })
  })

  it('раз в год: разница — одна на год', () => {
    const yearly = template({ every: { months: 12 }, expected: { amount: 500000, currency: 'RUB' }, from: '2025-11' })
    expect(changes([paid('2025-11-14', 5000), paid('2026-11-14', 6000)], yearly)[0]?.perYear.amount).toBe(100000)
  })

  it('подешевела — такая же строка', () => {
    const [found] = changes([paid('2026-11-14', 299), paid('2026-12-14', 199)])
    expect(found).toMatchObject({ now: { amount: 19900 }, perYear: { amount: 120000 } })
  })

  it('4% — нет, 5% — да; не больше предыдущего — нет; сравнить не с чем — нет', () => {
    const hundred = template({ expected: { amount: 10000, currency: 'RUB' } })
    expect(changes([paid('2026-11-14', 100), paid('2026-12-14', 104)], hundred)).toEqual([])
    expect(changes([paid('2026-11-14', 100), paid('2026-12-14', 105)], hundred)).toHaveLength(1)
    expect(changes([paid('2026-11-14', 349), paid('2026-12-14', 349)])).toEqual([])
    expect(changes([paid('2026-12-14', 349)])).toEqual([])
  })

  it('частями — сравнивается сумма месяца; неполный текущий — не «подешевела»', () => {
    const halves = (month: string, one: number, two: number) => [paid(`${month}-05`, one), paid(`${month}-20`, two)]
    expect(changes([...halves('2026-10', 150, 149), ...halves('2026-11', 150, 149)])).toEqual([])
    expect(changes([...halves('2026-10', 150, 149), ...halves('2026-11', 200, 149)])[0]?.now.amount).toBe(34900)
    expect(changes([...halves('2026-11', 150, 149), paid('2026-12-05', 150)])).toEqual([])
  })

  it('платёж за другой месяц — в своём месяце', () => {
    const [found] = changes([paid('2026-12-01', 299, { for: '2026-11' }), paid('2026-12-14', 349)])
    expect(found?.month).toBe('2026-12')
  })

  it('другая валюта, доходная, удалённая и закончившаяся — нет', () => {
    const grown = [paid('2026-11-14', 299), paid('2026-12-14', 349)]
    expect(changes([grown[0]!, paid('2026-12-14', 349, { money: { amount: 34900, currency: 'USD' } })])).toEqual([])
    expect(changes(grown, template({ categoryId: PAY.id }))).toEqual([])
    expect(changes(grown, template({ deleted: true }))).toEqual([])
    expect(changes(grown, template({ to: '2026-11' }))).toEqual([])
    expect(changes(grown, template({ to: '2026-12' }))).toHaveLength(1)
  })

  it('«Обновить сумму» меняет ожидаемую, и строки нет; второй тап и чужая правка — ничего', () => {
    const entries = [paid('2026-11-14', 299), paid('2026-12-14', 349)]
    const [shown] = changes(entries)
    if (!shown) throw new Error('строки нет')
    const next = takePrice(data(entries, { recurring: [template()] }), TODAY, shown)
    expect(next).toEqual({ ...template(), expected: { amount: 34900, currency: 'RUB' }, updatedAt: next?.updatedAt })
    if (!next) throw new Error('не обновилось')
    expect(changes(entries, next)).toEqual([])
    expect(takePrice(data(entries, { recurring: [next] }), TODAY, shown)).toBeNull()
    const grown = [...entries, paid('2026-12-15', 100)]
    expect(takePrice(data(grown, { recurring: [template()] }), TODAY, shown)).toBeNull()
  })

  describe('новая цена держится (Р-95)', () => {
    const autumn = [paid('2026-09-14', 299), paid('2026-10-14', 349), paid('2026-11-14', 349)]
    const HELD = { was: { amount: 29900 }, now: { amount: 34900 }, before: { amount: 29900 }, month: '2026-10', perYear: { amount: 60000 } }

    it('второй и третий такой же платёж строку не убирают; месяц — первый с новой ценой', () => {
      const at = (entries: Entry[], day: string) => findPriceChanges(data(entries, { recurring: [template()] }), day)
      expect(at(autumn.slice(0, 2), '2026-10-20')).toMatchObject([HELD])
      expect(at(autumn, '2026-11-20')).toMatchObject([HELD])
      expect(changes([...autumn, paid('2026-12-14', 349)])).toMatchObject([HELD])
    })

    it('«Обновить сумму» через месяц: ожидаемая новая, строки нет', () => {
      const [shown] = changes(autumn)
      if (!shown) throw new Error('строки нет')
      const next = takePrice(data(autumn, { recurring: [template()] }), TODAY, shown)
      expect(next?.expected).toEqual({ amount: 34900, currency: 'RUB' })
      if (!next) throw new Error('не обновилось')
      expect(changes(autumn, next)).toEqual([])
    })

    it('«Понятно» — в том числе старая метка — действует, пока цена держится; новая цена — новая строка', () => {
      const seen = { r: '2026-10:34900' }
      expect(changes([...autumn, paid('2026-12-14', 349)], template(), seen)).toEqual([])
      expect(changes([...autumn, paid('2026-12-14', 399)], template(), seen)).toMatchObject([{ month: '2026-12' }])
      // Догрузили сентябрь, и он тоже по новой цене: перемена та же.
      const earlier = [paid('2026-08-14', 299), paid('2026-09-14', 349), ...autumn.slice(1)]
      expect(changes(earlier, template(), seen)).toEqual([])
      expect(changes(earlier)).toMatchObject([{ month: '2026-09' }])
    })

    it('299 → 349 → 399: одна строка, до новой цены — 349, разница — от ожидаемой', () => {
      const twice = [paid('2026-09-14', 299), paid('2026-10-14', 349), paid('2026-11-14', 399), paid('2026-12-14', 399)]
      expect(changes(twice)).toMatchObject([{ month: '2026-11', before: { amount: 34900 }, now: { amount: 39900 }, perYear: { amount: 120000 } }])
    })

    it('каждый месяц разная сумма: строка только после роста', () => {
      const light = [paid('2026-09-14', 310), paid('2026-10-14', 420), paid('2026-11-14', 390)]
      expect(changes(light.slice(0, 2))).toMatchObject([{ month: '2026-10' }])
      expect(changes(light)).toEqual([])
      expect(changes([...light, paid('2026-12-14', 450)])).toMatchObject([{ month: '2026-12' }])
    })

    it('текущий месяц оплачен первой частью — строка о прошлых на месте', () => {
      const halves = (month: string) => [paid(`${month}-05`, 150), paid(`${month}-10`, 199)]
      const parts = [paid('2026-09-05', 150), paid('2026-09-10', 149), ...halves('2026-10'), ...halves('2026-11')]
      expect(changes([...parts, paid('2026-12-05', 150)])).toMatchObject([HELD])
      expect(changes([...parts, ...halves('2026-12')])).toMatchObject([HELD])
      // Первая часть уже больше ожидаемой — месяц всё равно не доплачен.
      expect(changes([...parts, paid('2026-12-05', 320)])).toMatchObject([HELD])
      // Декабрь прошёл, а второй части нет: он и есть последняя цена.
      const later = findPriceChanges(data([...parts, paid('2026-12-05', 150)], { recurring: [template()] }), '2027-01-10')
      expect(later).toMatchObject([{ month: '2026-12', now: { amount: 15000 } }])
    })

    it('подешевела и держится', () => {
      const [found] = changes([paid('2026-10-14', 299), paid('2026-11-14', 199), paid('2026-12-14', 199)])
      expect(found).toMatchObject({ month: '2026-11', now: { amount: 19900 }, before: { amount: 29900 }, perYear: { amount: 120000 } })
    })

    it('раз в год: второй платёж по новой цене', () => {
      const yearly = template({ every: { months: 12 }, expected: { amount: 500000, currency: 'RUB' }, from: '2024-11' })
      const years = [paid('2024-11-14', 5000), paid('2025-11-14', 6000), paid('2026-11-14', 6000)]
      expect(changes(years, yearly)).toMatchObject([{ month: '2025-11', perYear: { amount: 100000 } }])
    })

    it('одинаковые с самого начала — нет: перемены не видели; месяц в другой валюте не сравнивается', () => {
      expect(changes(autumn.slice(1))).toEqual([])
      const dollars = paid('2026-09-14', 3, { money: { amount: 300, currency: 'USD' } })
      expect(changes([dollars, ...autumn.slice(1)])).toEqual([])
    })
  })
})

describe('память устройства', () => {
  it('«Не подписка» и «Понятно» переживают перезапуск; следующее изменение цены видно снова', async () => {
    const own = { ...config, dbName: 'found-test' }
    const first = createDb(own)
    const entries = [spent('2026-11-14', 299, { recurringId: 'r' }), spent('2026-12-14', 349, { recurringId: 'r' })]
    const priced = data(entries, { recurring: [template()] })
    const [change] = findPriceChanges(priced, TODAY)
    if (!change) throw new Error('строки нет')
    await refuseSubscription(first.settings, 'звукотека')
    await refuseSubscription(first.settings, 'спортзал')
    await hidePrice(first.settings, change)
    await first.close()

    const { refused, seen } = await readFoundMemory(createDb(own).settings)
    expect([...refused]).toEqual(['звукотека', 'спортзал'])
    expect(findSubscriptions(data(THREE()), TODAY, refused)).toEqual([])
    expect(findPriceChanges(priced, TODAY, seen)).toEqual([])
    const dearer = { ...priced, entries: [...entries, spent('2027-01-14', 399, { recurringId: 'r' })] }
    expect(findPriceChanges(dearer, '2027-01-20', seen)).toHaveLength(1)
  })
})

describe('5 000 операций', () => {
  it('один проход: операция читается считаное число раз, сколько бы их ни было', () => {
    let reads = 0
    const months = Array.from({ length: 20 }, (_, at) => `${at < 8 ? 2025 : 2026}-${String(at < 8 ? at + 5 : at - 7).padStart(2, '0')}`)
    const words = (at: number) => [...String(at)].map((digit) => 'абвгдежзик'[Number(digit)]).join('')
    const entries = Array.from({ length: 5000 }, (_, at) => {
      const { money, ...rest } = spent(`${months[at % 20]}-14`, 299, { bankText: `ПОДПИСКА ${words(Math.floor(at / 20))}` })
      return {
        ...rest,
        get money() {
          reads += 1
          return money
        },
      }
    })
    expect(findSubscriptions(data(entries), TODAY)).toHaveLength(250)
    expect(reads).toBeLessThan(entries.length * 10)

    reads = 0
    const recurring = Array.from({ length: 250 }, (_, at) => template({ id: `r${at}`, name: `Р ${words(at)}` }))
    const linked = entries.map((each, at) => {
      const own = Object.create(each) as Entry
      own.recurringId = `r${Math.floor(at / 20)}`
      return own
    })
    expect(findPriceChanges(data(linked, { recurring }), TODAY)).toEqual([])
    expect(reads).toBeLessThan(entries.length * 10)
  })
})
