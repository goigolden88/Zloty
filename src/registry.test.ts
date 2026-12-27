import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { SYNCED_STORES } from './app/model.ts'
import { fetchRates, RATE_SOURCE } from './modules/money/currency-api.ts'
import { importPrompt, planImport, recalledText, receiptPrompt, type Data } from './registry.ts'
import { mergeEntries } from './summary/entry-merge.ts'

/** Всё выдумано: счета, суммы, заметки (CLAUDE.md, «Личные данные»). */
const AT = '2026-09-23T10:00:00.000Z'

function empty(): Data {
  const data = {} as Record<string, unknown[]>
  for (const store of SYNCED_STORES) data[store] = []
  return data as unknown as Data
}

let ids = 0
const ctx = { newId: () => `id-${++ids}`, now: AT }

const file = JSON.stringify({
  format: 'zloty-import',
  version: 1,
  currencies: [
    { code: 'RUB', name: 'Рубль', decimals: 2 },
    { code: 'BTC', name: 'Биткойн', decimals: 8, unit: { name: 'mBTC', factor: 100000 } },
  ],
  accounts: [
    { name: 'Банк', currency: 'RUB', kind: 'savings' },
    { name: 'Кошелёк', currency: 'BTC', kind: 'savings' },
  ],
  rates: [{ date: '2026-09-01', from: 'BTC', to: 'USD', rate: 60000 }],
  balances: [
    { account: 'Банк', date: '2026-09-01', part: 'на счёте', amount: 1000 },
    { account: 'Банк', date: '2026-09-01', part: 'кредитка', amount: 400, deferred: true },
    { account: 'Кошелёк', date: '2026-09-01', amount: 0.0125 },
  ],
  notes: [{ date: '2026-09-01', text: 'рынок просел' }],
})

describe('файл переноса капитала целиком — одним импортом', () => {
  it('валюты, счета, курсы, снимки и заметки: каждый раздел видит заведённое выше', () => {
    const plan = planImport(file, empty(), ctx)
    expect(plan.issues).toEqual([])
    expect(plan.writes.currencies).toHaveLength(2)
    expect(plan.writes.accounts).toHaveLength(2)
    expect(plan.writes.rates).toHaveLength(1)
    expect(plan.writes.balances).toHaveLength(3)
    expect(plan.writes.notes).toHaveLength(1)
  })

  it('снимок ложится на счёт, заведённый этим же файлом', () => {
    const plan = planImport(file, empty(), ctx)
    const wallet = plan.writes.accounts?.find((each) => each.name === 'Кошелёк')
    const snapshot = plan.writes.balances?.find((each) => each.accountId === wallet?.id)
    expect(snapshot?.amount).toBe(1250000)
  })

  it('сводка называет снимки и заметки своими словами', () => {
    const plan = planImport(file, empty(), ctx)
    const forms = plan.added.map((each) => each.forms[0])
    expect(forms).toContain('снимок')
    expect(forms).toContain('заметка')
  })
})

describe('чек и счёт одним файлом (Р-63)', () => {
  const receiptFile = JSON.stringify({
    format: 'zloty-import',
    version: 1,
    currencies: [{ code: 'RUB', name: 'Рубль', decimals: 2 }],
    accounts: [{ name: 'Кошелёк', currency: 'RUB', kind: 'savings' }],
    receipts: [
      {
        shop: 'Магазин у дома',
        date: '2026-09-20',
        account: 'Кошелёк',
        total: 150,
        lines: [
          { text: 'МОЛОКО', sum: 100, goods: 'Молочное и яйца' },
          { text: 'БАТОН', sum: 50, goods: 'Хлеб и выпечка' },
        ],
      },
    ],
  })

  it('чек ложится на счёт, заведённый этим же файлом, без привязки к операции', () => {
    const plan = planImport(receiptFile, empty(), ctx)
    expect(plan.issues).toEqual([])
    const wallet = plan.writes.accounts?.find((each) => each.name === 'Кошелёк')
    const receipt = plan.writes.receipts?.[0]
    expect(receipt?.accountId).toBe(wallet?.id)
    expect(receipt?.entryId).toBeUndefined()
    expect(plan.writes.goodsCategories).toHaveLength(2)
    const forms = plan.added.map((each) => each.forms[0])
    expect(forms).toContain('чек')
    expect(forms).toContain('товарная категория')
  })

  it('файл поездки: валюта, счета без выписок и чеки — чеки сразу операции (Р-73)', () => {
    const receipt = (account: string, shop: string, total: number) => ({
      shop,
      date: '2026-09-22',
      account,
      total,
      category: 'Еда',
      lines: [{ text: 'ХУМУС', sum: total }],
    })
    const trip = (noStatements: boolean) =>
      JSON.stringify({
        format: 'zloty-import',
        version: 1,
        currencies: [{ code: 'ILS', name: 'Шекель', decimals: 2 }],
        accounts: ['Наличные ₪', 'Карта ₪'].map((name) => ({ name, currency: 'ILS', noStatements })),
        categories: [{ name: 'Еда', side: 'expense' }],
        receipts: [receipt('Наличные ₪', 'Лавка', 40), receipt('Карта ₪', 'Кафе', 75.5)],
      })
    const plan = planImport(trip(true), empty(), ctx)
    expect(plan.issues).toEqual([])
    expect(plan.writes.accounts?.map((each) => each.cash)).toEqual([true, true])
    expect(plan.writes.entries?.map((each) => [each.accountId, each.money])).toEqual([
      [plan.writes.accounts?.[0]?.id, { amount: 4000, currency: 'ILS' }],
      [plan.writes.accounts?.[1]?.id, { amount: 7550, currency: 'ILS' }],
    ])
    expect(plan.writes.receipts?.map((each) => each.entryId)).toEqual(plan.writes.entries?.map((each) => each.id))

    // Без признака — как было: чеки ждут выписку.
    expect(planImport(trip(false), empty(), ctx).writes.entries ?? []).toEqual([])
  })
})

describe('память о получателе в сводке (Р-81)', () => {
  const data = empty()
  data.currencies = [{ id: 'rub', updatedAt: AT, code: 'RUB', name: 'Рубль', decimals: 2, order: 0 }]
  data.accounts = [{ id: 'bank', updatedAt: AT, name: 'Синий банк', currency: 'RUB', kind: 'savings', order: 0 }]
  data.categories = [{ id: 'beauty', updatedAt: AT, name: 'Красота', side: 'expense', order: 0 }]
  data.entries = ['1', '2'].map((id) => ({
    id,
    updatedAt: AT,
    kind: 'expense',
    accountId: 'bank',
    money: { amount: 100000, currency: 'RUB' },
    date: '2026-08-10',
    categoryId: 'beauty',
    bankText: `ИП Иванов ${id}000.00 RUB`,
  }))
  const line = (bankText: string, day: string) => ({
    kind: 'expense', account: 'Синий банк', amount: 100, date: day, category: 'Прочее', bankText,
  })
  const statement = (entries: unknown[], expense: number) =>
    JSON.stringify({
      format: 'zloty-import',
      version: 1,
      categories: [{ name: 'Прочее', side: 'expense' }],
      entries,
      checks: [{ account: 'Синий банк', from: '2026-09-01', to: '2026-09-30', income: 0, expense }],
    })
  const ours = [line('ИП Иванов 100.00 RUB', '2026-09-10'), line('ИП ИВАНОВ 100.00 RUB', '2026-09-11')]

  it('названо числом; пустое «Прочее», заведённое этим же файлом, не остаётся', () => {
    const plan = planImport(statement(ours, 200), data, ctx)
    expect(plan.issues).toEqual([])
    expect(plan.writes.entries?.map((each) => each.categoryId)).toEqual(['beauty', 'beauty'])
    expect(plan.writes.categories).toEqual([])
    expect(plan.added).toEqual([{ count: 2, forms: ['запись', 'записи', 'записей'] }])
    expect(plan.notes?.map((each) => each.text)).toContain('2 операции разнесены как раньше')
    expect(plan.recalled.map((each) => [each.payee, each.category])).toEqual([
      ['ИП Иванов', 'Красота'],
      ['ИП ИВАНОВ', 'Красота'],
    ])
  })

  it('«Прочее» с настоящей записью остаётся', () => {
    const plan = planImport(statement([...ours, line('КИОСК 100.00 RUB', '2026-09-12')], 300), data, ctx)
    expect(plan.writes.categories?.map((each) => each.name)).toEqual(['Прочее'])
    expect(plan.recalled).toHaveLength(2)
  })

  it('сверка — раньше памяти: не сошлась — разнесённых нет', () => {
    const plan = planImport(statement(ours, 999), data, ctx)
    expect(plan.writes.entries).toEqual([])
    expect(plan.recalled).toEqual([])
    expect(plan.notes ?? []).toEqual([])
  })

  it('«12 операций разнесены», «1 операция разнесена»', () => {
    expect([1, 3, 12].map(recalledText)).toEqual([
      '1 операция разнесена как раньше',
      '3 операции разнесены как раньше',
      '12 операций разнесены как раньше',
    ])
  })
})

describe('привязка чеков к операциям (Р-63, п. 6)', () => {
  const rub = { id: 'rub', updatedAt: AT, code: 'RUB', name: 'Рубль', decimals: 2, order: 0 }
  const cash = { id: 'cash', updatedAt: AT, name: 'Наличные', currency: 'RUB', kind: 'savings' as const, cash: true, order: 0 }
  const bank = { id: 'bank', updatedAt: AT, name: 'Синий банк', currency: 'RUB', kind: 'savings' as const, order: 1 }
  const food = { id: 'food', updatedAt: AT, name: 'Продукты', side: 'expense' as const, order: 0 }
  const milk = { id: 'goods-молочное-и-яйца', updatedAt: AT, name: 'Молочное и яйца', order: 2 }

  function base(): Data {
    const data = empty()
    data.currencies = [rub]
    data.accounts = [cash, bank]
    data.categories = [food]
    data.goodsCategories = [milk]
    return data
  }

  const check = (account: string, shop = 'Магазин у дома') =>
    JSON.stringify({
      format: 'zloty-import',
      version: 1,
      receipts: [
        {
          shop,
          date: '2026-09-20',
          account,
          total: 150,
          category: 'Продукты',
          lines: [{ text: 'МОЛОКО', sum: 150, goods: 'Молочное и яйца' }],
        },
      ],
    })

  const statement = JSON.stringify({
    format: 'zloty-import',
    version: 1,
    entries: [
      { kind: 'expense', account: 'Синий банк', amount: 150, date: '2026-09-21', category: 'Продукты', bankText: 'МАГАЗИН' },
    ],
    checks: [{ account: 'Синий банк', from: '2026-09-01', to: '2026-09-30', opening: 1000, closing: 850 }],
  })

  it('чек за наличные — сразу операция: «Добавится: 1 чек, 1 запись», мимо сверки выписки', () => {
    const plan = planImport(check('Наличные'), base(), ctx)
    expect(plan.issues).toEqual([])
    expect(plan.added.map((each) => [each.count, each.forms[0]])).toEqual([
      [1, 'чек'],
      [1, 'запись'],
    ])
    const made = plan.writes.entries?.[0]
    expect(made).toMatchObject({ kind: 'expense', accountId: 'cash', date: '2026-09-20', categoryId: 'food' })
    expect(made?.money).toEqual({ amount: 15000, currency: 'RUB' })
    expect(made?.ext).toBeUndefined()
    expect(plan.writes.receipts?.[0]?.entryId).toBe(made?.id)
    expect(plan.writes.accounts ?? []).toEqual([])
  })

  it('чек по карте ждёт выписку; выписка — «Изменится: 1 чек»; та же выписка снова — ничего', () => {
    const first = planImport(check('Синий банк'), base(), ctx)
    expect(first.writes.entries ?? []).toEqual([])
    const waiting = first.writes.receipts?.[0]
    expect(waiting?.entryId).toBeUndefined()

    const data = base()
    data.receipts = waiting ? [waiting] : []
    const loaded = planImport(statement, data, ctx)
    const entry = loaded.writes.entries?.find((each) => !each.deleted)
    expect(loaded.changed).toContainEqual({ count: 1, forms: ['чек', 'чека', 'чеков'] })
    expect(loaded.writes.receipts?.map((each) => [each.id, each.entryId])).toEqual([[waiting?.id, entry?.id]])

    data.receipts = loaded.writes.receipts ?? []
    data.entries = loaded.writes.entries ?? []
    data.accounts = [cash, ...(loaded.writes.accounts ?? [])]
    const again = planImport(statement, data, ctx)
    expect(again.changed ?? []).toEqual([])
    expect(again.writes.receipts ?? []).toEqual([])
  })

  it('за чек платил друг — выписка с такой же суммой его не трогает (Р-71)', () => {
    const waiting = planImport(check('Синий банк'), base(), ctx).writes.receipts?.[0]
    if (!waiting) throw new Error('чек не разобран')
    const data = base()
    data.receipts = [waiting]
    data.people = [
      { id: 'me', updatedAt: AT, name: 'Аня', self: true },
      { id: 'borya', updatedAt: AT, name: 'Боря' },
    ]
    data.rooms = [{ id: 'room', updatedAt: AT, name: 'Лето', currency: 'RUB', personIds: ['me', 'borya'] }]
    data.roomEvents = [{ id: 'event', updatedAt: AT, roomId: 'room', name: 'Ужин', date: '2026-09-20', personIds: ['me', 'borya'] }]
    const spend = { id: waiting.id, updatedAt: AT, eventId: 'event', date: '2026-09-20', title: 'Ужин', payerId: 'borya', amount: 15000, split: [{ personId: 'me' }, { personId: 'borya' }] }
    data.roomSpends = [spend]
    const loaded = planImport(statement, data, ctx)
    expect(loaded.writes.entries).toHaveLength(1)
    expect(loaded.writes.receipts ?? []).toEqual([])
    expect(loaded.changed ?? []).not.toContainEqual({ count: 1, forms: ['чек', 'чека', 'чеков'] })

    // Платил всё-таки я — чек ищет операцию, как обычный.
    data.roomSpends = [{ ...spend, payerId: 'me' }]
    expect(planImport(statement, data, ctx).writes.receipts?.[0]?.entryId).toBeDefined()
  })

  it('новый чек цепляется к операции, которая уже в базе', () => {
    const data = base()
    data.entries = [
      { id: 'e1', updatedAt: AT, kind: 'expense', accountId: 'bank', money: { amount: 15000, currency: 'RUB' }, date: '2026-09-19', categoryId: 'food', ext: 'k' },
    ]
    const plan = planImport(check('Синий банк'), data, ctx)
    expect(plan.writes.receipts?.[0]?.entryId).toBe('e1')
    expect(plan.changed ?? []).toEqual([])
  })

  it('операцию чека удалили — выписка и повторная загрузка чека находят ему новую', () => {
    const own = planImport(check('Синий банк'), base(), ctx).writes.receipts?.[0]
    if (!own) throw new Error('чек не разобран')
    const gone = { id: 'gone', updatedAt: AT, kind: 'expense' as const, accountId: 'bank', money: { amount: 15000, currency: 'RUB' }, date: '2026-09-20', categoryId: 'food', deleted: true }
    const data = base()
    data.receipts = [{ ...own, entryId: 'gone' }]
    data.entries = [gone]
    const loaded = planImport(statement, data, ctx)
    const entry = loaded.writes.entries?.[0]
    expect(loaded.writes.receipts?.map((each) => [each.id, each.entryId])).toEqual([[own.id, entry?.id]])
    expect(loaded.changed).toContainEqual({ count: 1, forms: ['чек', 'чека', 'чеков'] })

    // Операции в базе нет вовсе — могла не доехать: чек не трогается.
    data.entries = []
    expect(planImport(statement, data, ctx).writes.receipts ?? []).toEqual([])

    // Своя операция уже лежит в базе: чек, загруженный снова, — «Уже есть» и привязался.
    data.entries = [gone, { ...gone, id: 'bank-1', deleted: false, ext: 'k' }]
    const again = planImport(check('Синий банк'), data, ctx)
    expect(again.skipped).toBe(1)
    expect(again.added).toEqual([])
    expect(again.writes.receipts?.map((each) => [each.id, each.entryId])).toEqual([[own.id, 'bank-1']])
    expect(again.changed).toContainEqual({ count: 1, forms: ['чек', 'чека', 'чеков'] })
  })

  it('магазин записан иначе — «Уже есть», второй операции нет, а своя операция из базы находится (Р-105)', () => {
    const bought = (account: string, shop: string, time?: string) => {
      const file = JSON.parse(check(account, shop)) as { receipts: Record<string, unknown>[] }
      Object.assign(file.receipts[0] ?? {}, { time })
      return JSON.stringify(file)
    }
    const load = (text: string, data: Data) => {
      const plan = planImport(text, data, ctx)
      return { ...data, receipts: [...data.receipts, ...(plan.writes.receipts ?? [])], entries: [...data.entries, ...(plan.writes.entries ?? [])] }
    }

    const cashed = load(bought('Наличные', 'שופרסל דיל', '18:42'), base())
    expect(cashed.entries).toHaveLength(1)
    const again = planImport(bought('Наличные', 'Shufersal Deal', '18:42'), cashed, ctx)
    expect(again.skipped).toBe(1)
    expect(again.added).toEqual([])
    expect(again.writes.entries ?? []).toEqual([])

    // Времени нет у одного — похож, но решает человек: операция создаётся как обычно.
    const alike = planImport(bought('Наличные', 'Shufersal Deal'), cashed, ctx)
    expect(alike.writes.entries).toHaveLength(1)
    expect(alike.notes?.map((each) => each.text)).toEqual(['похож на уже загруженный: 20.09.2026 18:42, שופרסל דיל'])

    // Чек по карте ждёт, его операция уже в базе: узнанный по времени и итогу ищет её заново.
    const waiting = load(bought('Синий банк', 'שופרסל דיל', '18:42'), base())
    waiting.entries = [
      { id: 'e1', updatedAt: AT, kind: 'expense', accountId: 'bank', money: { amount: 15000, currency: 'RUB' }, date: '2026-09-20', categoryId: 'food', ext: 'k' },
    ]
    const found = planImport(bought('Синий банк', 'Shufersal Deal', '18:42'), waiting, ctx)
    expect(found.writes.receipts?.map((each) => [each.id, each.entryId])).toEqual([[waiting.receipts[0]?.id, 'e1']])
  })

  it('та же выписка удалённую операцию не возвращает, и чек продолжает ждать', () => {
    const data = base()
    const first = planImport(statement, data, ctx)
    const entry = first.writes.entries?.[0]
    const own = planImport(check('Синий банк'), data, ctx).writes.receipts?.[0]
    if (!entry || !own) throw new Error('файлы не разобраны')
    data.entries = [{ ...entry, deleted: true }]
    data.receipts = [{ ...own, entryId: entry.id }]
    const again = planImport(statement, data, ctx)
    expect(again.writes.entries ?? []).toEqual([])
    expect(again.writes.receipts ?? []).toEqual([])
  })

  it('две подходящие операции — заметка, чек без привязки', () => {
    const data = base()
    const one = { id: 'e1', updatedAt: AT, kind: 'expense' as const, accountId: 'bank', money: { amount: 15000, currency: 'RUB' }, date: '2026-09-19', categoryId: 'food' }
    data.entries = [one, { ...one, id: 'e2' }]
    const plan = planImport(check('Синий банк'), data, ctx)
    expect(plan.writes.receipts?.[0]?.entryId).toBeUndefined()
    expect(plan.notes?.map((each) => each.text)).toContain('подходят 2 операции — привяжите на чеке')
  })
})

describe('«Слить с…» и повтор выписки (Р-64)', () => {
  const rub = { id: 'rub', updatedAt: AT, code: 'RUB', name: 'Рубль', decimals: 2, order: 0 }
  const bank = { id: 'bank', updatedAt: AT, name: 'Синий банк', currency: 'RUB', kind: 'savings' as const, order: 0 }
  const food = { id: 'food', updatedAt: AT, name: 'Продукты', side: 'expense' as const, order: 0 }
  const gifts = { id: 'gifts', updatedAt: AT, name: 'Подарки', side: 'expense' as const, order: 1 }
  const hand = {
    id: 'hand',
    updatedAt: AT,
    kind: 'expense' as const,
    accountId: 'bank',
    money: { amount: 15000, currency: 'RUB' },
    date: '2026-09-20',
    categoryId: 'gifts',
    note: 'подарок',
  }
  const statement = JSON.stringify({
    format: 'zloty-import',
    version: 1,
    entries: [
      { kind: 'expense', account: 'Синий банк', amount: 150, date: '2026-09-21', category: 'Продукты', bankText: 'МАГАЗИН' },
    ],
    checks: [{ account: 'Синий банк', from: '2026-09-01', to: '2026-09-30', opening: 1000, closing: 850 }],
  })

  it('слитая запись выписки не возвращается: та же выписка снова — «Уже есть», ничего не добавится', () => {
    const data = empty()
    data.currencies = [rub]
    data.accounts = [bank]
    data.categories = [food, gifts]

    // Выписка загружена, потом та же покупка внесена руками — две записи.
    const first = planImport(statement, data, ctx)
    expect(first.issues).toEqual([])
    const loaded = first.writes.entries?.[0]
    expect(loaded?.ext).toBeDefined()
    data.accounts = first.writes.accounts ?? [bank]
    data.entries = [...(first.writes.entries ?? []), hand]

    const merged = mergeEntries(hand, loaded, [], AT)
    if ('problem' in merged) throw new Error(merged.problem)
    expect(merged.keep).toMatchObject({ id: loaded?.id, categoryId: 'gifts', bankText: 'МАГАЗИН' })
    expect(merged.gone).toMatchObject({ id: 'hand', deleted: true })
    data.entries = [merged.keep, merged.gone]

    // Сверка сходится — надгробие в обороты не входит; запись не вернулась.
    const again = planImport(statement, data, ctx)
    expect(again.issues).toEqual([])
    expect(again.writes.entries ?? []).toEqual([])
    expect(again.skipped).toBe(1)
  })

  it('надгробием ушла запись выписки (две из выписки) — её ключ всё равно держит повтор', () => {
    const data = empty()
    data.currencies = [rub]
    data.accounts = [bank]
    data.categories = [food, gifts]
    const first = planImport(statement, data, ctx)
    const loaded = first.writes.entries?.[0]
    const twin = loaded && { ...loaded, id: 'twin', ext: 'другой-ключ' }
    const merged = mergeEntries(twin, loaded, [], AT)
    if ('problem' in merged) throw new Error(merged.problem)
    expect(merged.gone.id).toBe(loaded?.id)
    data.accounts = first.writes.accounts ?? [bank]
    data.entries = [merged.keep, merged.gone]

    const again = planImport(statement, data, ctx)
    expect(again.issues).toEqual([])
    expect(again.writes.entries ?? []).toEqual([])
  })
})

describe('промпт', () => {
  it('знает разделы капитала', () => {
    const prompt = importPrompt(empty(), '2026-09-23')
    expect(prompt).toContain('"balances"')
    expect(prompt).toContain('"notes"')
    expect(prompt).toContain('"deferred"')
  })

  it('знает раздел чеков и стартовые товарные категории', () => {
    const prompt = importPrompt(empty(), '2026-09-23')
    expect(prompt).toContain('"receipts"')
    expect(prompt).toContain('«Молочное и яйца»')
    expect(prompt).toContain('«Прочее»')
  })
})

describe('короткий промпт экрана «Чек» (Р-104)', () => {
  const address = 'https://example.org/Zloty/'
  const books = (): Data => {
    const base = { updatedAt: AT }
    const account = { ...base, currency: 'RUB', kind: 'savings' as const }
    return {
      ...empty(),
      currencies: [{ ...base, id: 'rub', code: 'RUB', name: 'Рубль', decimals: 2, order: 0 }],
      accounts: [
        { ...account, id: 'a1', name: 'Наличные', cash: true, order: 0 },
        { ...account, id: 'a2', name: 'Синий банк', order: 1 },
        { ...account, id: 'a3', name: 'Закрытый банк', archived: true, order: 2 },
        { ...account, id: 'a4', name: 'Старая таблица', ledgerOnly: true, order: 3 },
        { ...account, id: 'a5', name: 'Удалённый банк', deleted: true, order: 4 },
      ],
      categories: [
        { ...base, id: 'k1', name: 'Продукты', side: 'expense', order: 0 },
        { ...base, id: 'k2', name: 'Старьё', side: 'expense', archived: true, order: 1 },
        { ...base, id: 'k3', name: 'Зарплата', side: 'income', order: 0 },
      ],
    }
  }
  const prompt = receiptPrompt(books(), '2026-09-23', address)

  it('есть чеки, живые счета с валютой, категории и рецепт ссылки', () => {
    expect(prompt).toContain('"receipts" — ')
    expect(prompt).toContain('  - «Наличные» (RUB) — выписок не будет\n')
    expect(prompt).toContain('  - «Синий банк» (RUB)\n')
    expect(prompt).toContain('Расходные категории: Продукты.')
    expect(prompt).toContain('«Молочное и яйца»')
    expect(prompt).toContain(`'${address}#/receipt/'`)
  })

  it('архивного, удалённого и счёта истории нет, как и архивных и доходных категорий', () => {
    for (const name of ['Закрытый банк', 'Удалённый банк', 'Старая таблица', 'Старьё', 'Зарплата']) {
      expect(prompt).not.toContain(name)
    }
  })

  it('других разделов нет ни описанием, ни словом', () => {
    for (const name of ['entries', 'checks', 'balances', 'notes', 'rates', 'accounts']) {
      expect(prompt).not.toContain(name)
    }
    expect(prompt.length).toBeLessThan(importPrompt(books(), '2026-09-23', address).length)
  })

  it('годится и через месяц: дата — только с чека, без неё чек назван, а не датирован сегодняшним', () => {
    expect(prompt).toContain('только те, что напечатаны на самом чеке')
    expect(prompt).toContain('назови его в списке после JSON; сегодняшнюю дату не ставь')
  })

  it('свой пример проходит разбор: чек и операция, без отказов и заметок', () => {
    const example = /Пример файла:\n\n([\s\S]*?)\n\nМои данные:/.exec(prompt)?.[1] ?? ''
    const plan = planImport(example, books(), ctx)
    expect(plan.issues).toEqual([])
    expect(plan.notes ?? []).toEqual([])
    expect(plan.writes.receipts).toHaveLength(1)
    expect(plan.writes.entries).toHaveLength(1)
  })
})

describe('курсы из публичного источника (Р-38)', () => {
  it('ответ источника становится файлом, который проходит тот же импорт, и помнит источник', async () => {
    const sample = { date: '2026-09-01', rub: { usd: 0.0115849, btc: 0.000000147 } }
    const fetcher = async () => ({ ok: true, status: 200, json: async () => sample })
    const result = await fetchRates(['2026-09-01'], 'RUB', ['USD', 'BTC'], fetcher)
    const plan = planImport(result.file, empty(), ctx)
    expect(plan.issues).toEqual([])
    expect(plan.writes.rates?.map((each) => each.source)).toEqual([RATE_SOURCE, RATE_SOURCE])
  })
})

describe('исходы импорта своими словами (Я-07 ядра)', () => {
  const rub = { id: 'rub', updatedAt: AT, code: 'RUB', name: 'Рубль', decimals: 2, order: 0 }
  const bank = { id: 'bank', updatedAt: AT, name: 'Банк', currency: 'RUB', kind: 'savings' as const, order: 0 }
  const food = { id: 'food', updatedAt: AT, name: 'Еда', side: 'expense' as const, order: 0 }
  const total = {
    id: 'total',
    updatedAt: AT,
    kind: 'expense' as const,
    accountId: 'bank',
    money: { amount: 100000, currency: 'RUB' },
    period: { from: '2026-09-01', to: '2026-09-30' },
  }

  function base(): Data {
    const data = empty()
    data.currencies = [rub]
    data.accounts = [bank]
    data.categories = [food]
    data.entries = [total]
    return data
  }

  /** Выписка «Банка» за сентябрь: две траты, сверка сходится, одна сумма с лишним знаком. */
  const statement = (extra: Record<string, unknown> = {}) =>
    JSON.stringify({
      format: 'zloty-import',
      version: 1,
      entries: [
        { kind: 'expense', account: 'Банк', amount: 600.004, date: '2026-09-10', category: 'Еда', bankText: 'ОДНА' },
        { kind: 'expense', account: 'Банк', amount: 500, date: '2026-09-20', category: 'Еда', bankText: 'ДВЕ' },
      ],
      checks: [{ account: 'Банк', from: '2026-09-01', to: '2026-09-30', opening: 2000, closing: 900 }],
      ...extra,
    })

  it('округление и замена итога — заметки: в отказы не попадают', () => {
    const plan = planImport(statement(), base(), ctx)
    expect(plan.issues).toEqual([])
    expect(plan.notes?.map((each) => each.title).sort()).toEqual(['итог периода', 'округление'])
  })

  it('«Удалится» сходится с надгробиями в записях', () => {
    const plan = planImport(statement(), base(), ctx)
    const tombstones = (plan.writes.entries ?? []).filter((each) => each.deleted)
    expect(tombstones.map((each) => each.id)).toEqual(['total'])
    expect(plan.removed).toEqual([{ count: 1, forms: ['итог периода', 'итога периода', 'итогов периода'] }])
  })

  it('отметка сверки на счёте из базы — «Изменится», и он же лежит в записях', () => {
    const plan = planImport(statement(), base(), ctx)
    expect(plan.writes.accounts?.map((each) => [each.id, each.loadedThrough])).toEqual([['bank', '2026-09-30']])
    expect(plan.changed).toEqual([{ count: 1, forms: ['счёт', 'счёта', 'счетов'] }])
    expect(plan.added.some((each) => each.forms[0] === 'счёт')).toBe(false)
  })

  it('счёт, заведённый этим же файлом, — новый, а не правка', () => {
    const data = base()
    data.accounts = []
    data.entries = []
    const plan = planImport(statement({ accounts: [{ name: 'Банк', currency: 'RUB', kind: 'savings' }] }), data, ctx)
    expect(plan.writes.accounts).toHaveLength(1)
    expect(plan.writes.accounts?.[0]?.loadedThrough).toBe('2026-09-30')
    expect(plan.added.find((each) => each.forms[0] === 'счёт')?.count).toBe(1)
    expect(plan.changed ?? []).toEqual([])
  })

  it('та же выписка второй раз ничего не меняет и не удаляет', () => {
    const first = planImport(statement(), base(), ctx)
    const data = base()
    data.accounts = first.writes.accounts ?? []
    data.entries = first.writes.entries ?? []
    const again = planImport(statement(), data, ctx)
    expect(again.changed ?? []).toEqual([])
    expect(again.removed ?? []).toEqual([])
    expect(again.skipped).toBe(2)
  })
})
