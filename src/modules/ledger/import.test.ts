import { describe, expect, it } from 'vitest'
import type { Account, Category, Currency, Entry } from '../../app/model.ts'
import type { ImportContext } from '../../shared/core/importing.ts'
import {
  accountsImportSpec,
  applyChecks,
  checksImportSpec,
  entriesImportSpec,
  importAccounts,
  importCategories,
  importChecks,
  importCurrencies,
  importEntries,
  importRates,
  ledgerPromptNotes,
  loadedThroughUpdates,
  promptSamples,
  replacedTotals,
  type Check,
  type LedgerImportData,
} from './import.ts'

/**
 * Всё выдумано: банки, описания, суммы. Промпт и примеры уезжают к тому,
 * с кем идёт беседа (CLAUDE.md, «Личные данные»).
 */
const AT = '2026-09-20T10:00:00.000Z'

let counter = 0
function context(): ImportContext {
  counter = 0
  return { newId: () => `id-${++counter}`, now: AT }
}

const RUB: Currency = { id: 'cur-rub', updatedAt: AT, code: 'RUB', name: 'Рубль', decimals: 2, order: 0 }
const BANK: Account = { id: 'acc-1', updatedAt: AT, name: 'Синий банк', currency: 'RUB', kind: 'savings', order: 0 }
const CASH: Account = { id: 'acc-2', updatedAt: AT, name: 'Наличные', currency: 'RUB', kind: 'savings', order: 1 }
const FOOD: Category = { id: 'cat-1', updatedAt: AT, name: 'Продукты', side: 'expense', order: 0 }

function base(over: Partial<LedgerImportData> = {}): LedgerImportData {
  return { currencies: [RUB], accounts: [BANK, CASH], categories: [FOOD], recurring: [], entries: [], rates: [], ...over }
}

describe('валюты', () => {
  it('заводит новую и пропускает уже заведённую', () => {
    const plan = importCurrencies(
      [
        { code: 'RUB', name: 'Рубль', decimals: 2 },
        { code: 'usd', name: 'Доллар', decimals: 2 },
      ],
      base(),
      context(),
    )
    expect(plan.writes.currencies?.map((each) => each.code)).toEqual(['USD'])
    expect(plan.skipped).toBe(1)
  })

  it('единица показа заводится вместе с валютой: биткойн — в mBTC (Р-04, п. 2)', () => {
    const plan = importCurrencies(
      [{ code: 'BTC', name: 'Биткойн', decimals: 8, unit: { name: 'mBTC', factor: 100000 } }],
      base(),
      context(),
    )
    expect(plan.writes.currencies?.[0]?.unit).toEqual({ name: 'mBTC', factor: 100000 })
  })

  it('кривая единица показа — отказ с тем, что пришло', () => {
    const plan = importCurrencies([{ code: 'BTC', name: 'Биткойн', unit: 'mBTC' }], base(), context())
    expect(plan.writes.currencies ?? []).toHaveLength(0)
    expect(plan.issues[0]?.reason).toContain('единица показа «mBTC»')
  })

  it('без кода запись не проходит и называется', () => {
    const plan = importCurrencies([{ name: 'Что-то' }], base(), context())
    expect(plan.writes.currencies ?? []).toHaveLength(0)
    expect(plan.issues[0]?.reason).toContain('нет кода')
  })
})

describe('счета', () => {
  it('без валюты счёт не заводится: выдумать её нельзя', () => {
    const plan = importAccounts([{ name: 'Зелёный банк' }], base(), context())
    expect(plan.writes.accounts ?? []).toHaveLength(0)
    expect(plan.issues[0]?.reason).toContain('выдумать её нельзя')
  })

  it('валюты нет в справочнике — счёт назван, а не заведён наугад', () => {
    const plan = importAccounts([{ name: 'Кошелёк', currency: 'BTC' }], base(), context())
    expect(plan.issues[0]?.reason).toContain('нет в справочнике')
  })

  it('существующий счёт пропускается без учёта регистра', () => {
    const plan = importAccounts([{ name: 'синий банк', currency: 'RUB' }], base(), context())
    expect(plan.skipped).toBe(1)
  })
})

describe('счёт истории (Р-12, п. 6)', () => {
  it('заводится тем же файлом, которым переносится история', () => {
    const plan = importAccounts([{ name: 'Таблица', currency: 'RUB', ledgerOnly: true }], base(), context())
    expect(plan.writes.accounts?.[0]?.ledgerOnly).toBe(true)
  })

  it('обычный счёт пометки не получает', () => {
    const plan = importAccounts([{ name: 'Зелёный банк', currency: 'RUB' }], base(), context())
    expect('ledgerOnly' in (plan.writes.accounts?.[0] ?? {})).toBe(false)
  })
})

describe('«Выписок не будет» из файла (Р-73)', () => {
  const card = { name: 'Карта в поездке', currency: 'RUB', noStatements: true }

  it('новый счёт заводится с пометкой, без признака — без неё', () => {
    const plan = importAccounts([card, { name: 'Зелёный банк', currency: 'RUB' }], base(), context())
    expect(plan.writes.accounts?.map((each) => each.cash)).toEqual([true, undefined])
    expect('cash' in (plan.writes.accounts?.[1] ?? {})).toBe(false)
  })

  it('признак — только true: слово вместо него пометкой не становится', () => {
    const plan = importAccounts([{ ...card, noStatements: 'да' }], base(), context())
    expect('cash' in (plan.writes.accounts?.[0] ?? {})).toBe(false)
  })

  it('у счёта истории признак не берётся', () => {
    const plan = importAccounts([{ ...card, ledgerOnly: true }], base(), context())
    expect(plan.writes.accounts?.[0]?.ledgerOnly).toBe(true)
    expect('cash' in (plan.writes.accounts?.[0] ?? {})).toBe(false)
  })

  it('заведённый счёт файл не меняет', () => {
    const plan = importAccounts([{ ...card, name: 'Синий банк' }], base(), context())
    expect(plan.writes.accounts).toEqual([])
    expect(plan.skipped).toBe(1)
  })

  it('поле есть в тексте для ИИ', () => {
    expect(accountsImportSpec.fields.some((each) => each.startsWith('"noStatements"') && each.includes('Не уверен — не пиши'))).toBe(true)
  })
})

describe('категории', () => {
  it('сторона обязательна и понимается по-русски тоже', () => {
    const plan = importCategories(
      [
        { name: 'Зарплата', side: 'доход' },
        { name: 'Такси', side: 'непонятно' },
      ],
      base(),
      context(),
    )
    expect(plan.writes.categories?.map((each) => each.side)).toEqual(['income'])
    expect(plan.issues[0]?.reason).toContain('не "expense" и не "income"')
  })

  it('одноимённые в разных сторонах законны', () => {
    const plan = importCategories([{ name: 'Продукты', side: 'income' }], base(), context())
    expect(plan.writes.categories).toHaveLength(1)
    expect(plan.skipped).toBe(0)
  })
})

describe('курсы', () => {
  it('тот же курс на ту же дату второй раз не заводится', () => {
    const was = base({
      rates: [{ id: 'r', updatedAt: AT, date: '2026-09-15', from: 'USD', to: 'RUB', rate: 80, source: 'manual' }],
    })
    const plan = importRates([{ date: '2026-09-15', from: 'USD', to: 'RUB', rate: 81.42 }], was, context())
    expect(plan.skipped).toBe(1)
    expect(plan.writes.rates ?? []).toHaveLength(0)
  })

  it('курс — число больше нуля', () => {
    const plan = importRates([{ date: '2026-09-15', from: 'USD', to: 'RUB', rate: 0 }], base(), context())
    expect(plan.issues[0]?.reason).toContain('больше нуля')
  })
})

describe('записи учёта', () => {
  const line = {
    kind: 'expense',
    account: 'Синий банк',
    amount: 349.9,
    date: '2026-09-14',
    time: '12:05',
    category: 'Продукты',
    bankText: 'МАГАЗИН У ДОМА 349.90',
  }

  it('сумма переводится в минимальные единицы валюты счёта', () => {
    const plan = importEntries([line], base(), context())
    const entry = plan.writes.entries?.[0]
    expect(entry?.money).toEqual({ amount: 34990, currency: 'RUB' })
    expect(entry?.bankText).toBe('МАГАЗИН У ДОМА 349.90')
  })

  it('счёта нет — запись названа, а счёт не выдуман', () => {
    const plan = importEntries([{ ...line, account: 'Чужой банк' }], base(), context())
    expect(plan.writes.entries ?? []).toHaveLength(0)
    expect(plan.issues[0]?.reason).toContain('заведите его или добавьте в раздел')
  })

  it('недостающая категория заводится сама', () => {
    const plan = importEntries([{ ...line, category: 'Аптека' }], base(), context())
    expect(plan.writes.categories?.map((each) => each.name)).toEqual(['Аптека'])
    expect(plan.writes.entries?.[0]?.categoryId).toBe(plan.writes.categories?.[0]?.id)
  })

  it('лишние знаки округляются и это названо заметкой, а не отказом (Я-07 ядра)', () => {
    const plan = importEntries([{ ...line, amount: '349.905' }], base(), context())
    expect(plan.writes.entries?.[0]?.money.amount).toBe(34991)
    expect(plan.notes?.some((each) => each.text.includes('округлена'))).toBe(true)
    expect(plan.issues).toEqual([])
  })

  it('итог за период приходит с границами вместо даты', () => {
    const total = { kind: 'expense', account: 'Синий банк', amount: 1000, periodFrom: '2026-01-05', periodTo: '2026-02-14' }
    const entry = importEntries([total], base(), context()).writes.entries?.[0]
    expect(entry?.period).toEqual({ from: '2026-01-05', to: '2026-02-14' })
    expect(entry?.date).toBeUndefined()
  })

  it('у итога периода категория не обязательна, у операции — обязательна', () => {
    const noCategory = { kind: 'expense', account: 'Синий банк', amount: 100, date: '2026-09-14' }
    expect(importEntries([noCategory], base(), context()).issues[0]?.reason).toContain('нет категории')
  })
})

describe('ключ импорта и повтор (Р-12, п. 4)', () => {
  const file = [
    { kind: 'expense', account: 'Синий банк', amount: 100, date: '2026-09-14', category: 'Продукты', bankText: 'КОФЕ' },
    { kind: 'expense', account: 'Синий банк', amount: 100, date: '2026-09-14', category: 'Продукты', bankText: 'КОФЕ' },
  ]

  it('две одинаковые строки за день получают разные ключи', () => {
    const plan = importEntries(file, base(), context())
    const keys = plan.writes.entries?.map((each) => each.ext)
    expect(keys).toHaveLength(2)
    expect(new Set(keys).size).toBe(2)
  })

  it('та же выписка, загруженная второй раз, не записывает ничего', () => {
    const first = importEntries(file, base(), context())
    const second = importEntries(file, base({ entries: first.writes.entries ?? [] }), context())
    expect(second.writes.entries ?? []).toHaveLength(0)
    expect(second.skipped).toBe(2)
  })

  it('код банка делает ключ сам, и повтор ловится по нему', () => {
    const withId = [{ ...file[0], bankId: 'A-77' }]
    const first = importEntries(withId, base(), context())
    expect(first.writes.entries?.[0]?.ext).toBe('acc-1:A-77')
    const second = importEntries(withId, base({ entries: first.writes.entries ?? [] }), context())
    expect(second.skipped).toBe(1)
  })

  it('дозагрузка с последнего дня включительно не дублирует уже загруженное', () => {
    const first = importEntries(file, base(), context())
    const again = [...file, { kind: 'expense', account: 'Синий банк', amount: 250, date: '2026-09-15', category: 'Продукты', bankText: 'ЧАЙ' }]
    const second = importEntries(again, base({ entries: first.writes.entries ?? [] }), context())
    expect(second.writes.entries?.map((each) => each.bankText)).toEqual(['ЧАЙ'])
    expect(second.skipped).toBe(2)
  })
})

describe('склейки встречных сторон нет (Р-19, отменяет Р-12, п. 3)', () => {
  const out = { kind: 'transfer', account: 'Синий банк', toAccount: 'Наличные', amount: 5000, date: '2026-09-15', bankText: 'Туда' }
  const backDay = { kind: 'transfer', account: 'Наличные', toAccount: 'Синий банк', amount: 5000, date: '2026-09-16', bankText: 'Обратно' }

  it('деньги сходили туда и обратно — это два движения, а не одно', () => {
    const plan = importEntries([out, backDay], base(), context())
    expect(plan.writes.entries).toHaveLength(2)
  })

  it('и в тот же день — тоже два: догадываться приложение не берётся', () => {
    const sameDay = { ...backDay, date: '2026-09-15' }
    expect(importEntries([out, sameDay], base(), context()).writes.entries).toHaveLength(2)
  })

  it('сводка о склейке больше ничего не сообщает', () => {
    const plan = importEntries([out, backDay], base(), context())
    expect(plan.issues.some((each) => each.reason.includes('склеено'))).toBe(false)
  })

  it('и промпт её не обещает: записать перевод один раз — дело беседы', () => {
    const notes = ledgerPromptNotes(base(), new Map())
    expect(notes).toContain(
      'перевод между моими счетами, видный в двух выписках, запиши один раз, с обоими счетами; ' +
        'порознь он приедет дважды, и сверка второго счёта не сойдётся',
    )
    expect(notes).not.toContain('склеится')
  })
})

describe('итог импортом не ложится на операции (Р-02, Р-14)', () => {
  const operation: Entry = {
    id: 'e-1',
    updatedAt: AT,
    kind: 'expense',
    accountId: BANK.id,
    money: { amount: 5000, currency: 'RUB' },
    date: '2026-09-10',
  }

  const total = { kind: 'expense', account: 'Синий банк', amount: 9000, periodFrom: '2026-09-01', periodTo: '2026-09-30' }

  it('называется с причиной, а не записывается молча', () => {
    const plan = importEntries([total], base({ entries: [operation] }), context())
    expect(plan.writes.entries ?? []).toHaveLength(0)
    expect(plan.issues[0]?.reason).toContain('уже есть операции')
  })

  it('особый итог не спорит с обычными операциями того же периода', () => {
    const plan = importEntries([{ ...total, special: true }], base({ entries: [operation] }), context())
    expect(plan.writes.entries).toHaveLength(1)
  })

  it('на другом счёте итог ложится свободно', () => {
    const elsewhere = { ...total, account: 'Наличные' }
    expect(importEntries([elsewhere], base({ entries: [operation] }), context()).writes.entries).toHaveLength(1)
  })
})

describe('итог заменяется операциями (Р-02)', () => {
  const total: Entry = {
    id: 'total',
    updatedAt: AT,
    kind: 'expense',
    accountId: BANK.id,
    money: { amount: 100000, currency: 'RUB' },
    period: { from: '2026-09-01', to: '2026-09-30' },
  }

  const coming: Entry[] = [
    { id: 'a', updatedAt: AT, kind: 'expense', accountId: BANK.id, money: { amount: 60000, currency: 'RUB' }, date: '2026-09-10' },
    { id: 'b', updatedAt: AT, kind: 'expense', accountId: BANK.id, money: { amount: 50000, currency: 'RUB' }, date: '2026-09-20' },
  ]

  it('итог уходит надгробием, а разница называется словами', () => {
    const { tombstones, notes } = replacedTotals(base({ entries: [total] }), coming, AT)
    expect(tombstones.map((each) => each.id)).toEqual(['total'])
    expect(tombstones[0]?.deleted).toBe(true)
    expect(notes[0]).toContain('больше итога на')
    expect(notes[0]).toContain('100,00')
  })

  it('операции другого счёта итога не трогают', () => {
    const elsewhere = coming.map((each) => ({ ...each, accountId: CASH.id }))
    expect(replacedTotals(base({ entries: [total] }), elsewhere, AT).tombstones).toHaveLength(0)
  })

  it('операции вне периода итога его не заменяют', () => {
    const later = coming.map((each) => ({ ...each, date: '2026-10-10' }))
    expect(replacedTotals(base({ entries: [total] }), later, AT).tombstones).toHaveLength(0)
  })
})

describe('файл переноса ложится в пустую базу', () => {
  /** Пустая база: ни валют, ни счетов, ни категорий. */
  function nothing(): LedgerImportData {
    return { currencies: [], accounts: [], categories: [], recurring: [], entries: [], rates: [] }
  }

  /**
   * Форма файла, который собирает `scripts/check-history.mjs`. Данные
   * выдуманы: настоящие лежат в seed/ и в тесты не попадают.
   *
   * Разделы разбираются по порядку, и каждый видит заведённое предыдущими —
   * ровно так их зовёт `registry.ts`.
   */
  function loadAll(file: {
    currencies?: unknown
    accounts?: unknown
    entries?: unknown
  }): { data: LedgerImportData; issues: string[] } {
    let data = nothing()
    const issues: string[] = []

    const currencies = importCurrencies(file.currencies ?? [], data, context())
    issues.push(...currencies.issues.map((each) => each.reason))
    data = { ...data, currencies: currencies.writes.currencies ?? [] }

    const accounts = importAccounts(file.accounts ?? [], data, context())
    issues.push(...accounts.issues.map((each) => each.reason))
    data = { ...data, accounts: accounts.writes.accounts ?? [] }

    const entries = importEntries(file.entries ?? [], data, context())
    issues.push(...entries.issues.map((each) => each.reason))
    data = {
      ...data,
      categories: entries.writes.categories ?? [],
      entries: entries.writes.entries ?? [],
    }

    return { data, issues }
  }

  const FILE = {
    currencies: [{ code: 'RUB', name: 'Рубль', decimals: 2 }],
    accounts: [{ name: 'Таблица (история)', currency: 'RUB', kind: 'savings', ledgerOnly: true }],
    entries: [
      { kind: 'expense', account: 'Таблица (история)', amount: 1000, periodFrom: '2026-01-05', periodTo: '2026-02-14' },
      {
        kind: 'expense',
        account: 'Таблица (история)',
        amount: 300,
        periodFrom: '2026-01-05',
        periodTo: '2026-02-14',
        special: true,
      },
    ],
  }

  it('самодостаточный файл проходит целиком, без единой жалобы', () => {
    const { data, issues } = loadAll(FILE)
    expect(issues).toEqual([])
    expect(data.currencies.map((each) => each.code)).toEqual(['RUB'])
    expect(data.accounts[0]?.ledgerOnly).toBe(true)
    expect(data.entries).toHaveLength(2)
    expect(data.entries.filter((each) => each.special)).toHaveLength(1)
  })

  it('без раздела валют не проходит ничего — и это названо', () => {
    const { data, issues } = loadAll({ ...FILE, currencies: [] })
    expect(data.entries).toHaveLength(0)
    expect(issues.some((each) => each.includes('нет в справочнике'))).toBe(true)
  })

  it('без раздела счетов записи не ложатся — счёт наугад не заводится (Р-13)', () => {
    const { data, issues } = loadAll({ ...FILE, accounts: [] })
    expect(data.entries).toHaveLength(0)
    expect(issues.some((each) => each.includes('заведите его или добавьте в раздел'))).toBe(true)
  })
})

describe('промпт знает справочники и загруженное (Р-12, пп. 5, 8)', () => {
  const loaded: Entry[] = [
    { id: 'a', updatedAt: AT, kind: 'expense', accountId: BANK.id, money: { amount: 100, currency: 'RUB' }, date: '2026-09-14', categoryId: FOOD.id, bankText: 'МАГАЗИН У ДОМА' },
    { id: 'b', updatedAt: AT, kind: 'expense', accountId: BANK.id, money: { amount: 200, currency: 'RUB' }, date: '2026-09-15', categoryId: FOOD.id, bankText: 'МАГАЗИН У ДОМА' },
    { id: 'c', updatedAt: AT, kind: 'expense', accountId: BANK.id, money: { amount: 300, currency: 'RUB' }, date: '2026-09-16', categoryId: FOOD.id, bankText: 'АПТЕКА' },
  ]

  it('самые частые описания идут первыми и вместе со своей категорией', () => {
    const samples = promptSamples(base({ entries: loaded }))
    expect(samples[0]).toEqual({ text: 'МАГАЗИН У ДОМА', category: 'Продукты', special: false })
    expect(samples).toHaveLength(2)
  })

  it('описание без категории в образцы не идёт: показывать нечего', () => {
    const noCategory = loaded.map(({ categoryId: _, ...rest }) => rest)
    expect(promptSamples(base({ entries: noCategory }))).toHaveLength(0)
  })

  it('по каждому счёту сказано, с какого дня брать выписку', () => {
    const notes = ledgerPromptNotes(base({ entries: loaded }), new Map([[BANK.id, '2026-09-16'], [CASH.id, null]]))
    expect(notes).toContain('«Синий банк» (RUB): операции загружены по 2026-09-16 включительно')
    expect(notes).toContain('«Наличные» (RUB): операций ещё нет')
    expect(notes).toContain('Расходные категории: Продукты.')
  })

  it('счёт истории не идёт в список для выписок', () => {
    const ledgerOnly: Account = { ...BANK, id: 'acc-3', name: 'Таблица', ledgerOnly: true }
    const notes = ledgerPromptNotes(base({ accounts: [BANK, ledgerOnly] }), new Map())
    const forStatements = notes.slice(0, notes.indexOf('Счёт истории'))
    expect(forStatements).not.toContain('Таблица')
  })

  it('но назван отдельно: переносят на него беседой, и класть итоги некуда без него', () => {
    const ledgerOnly: Account = { ...BANK, id: 'acc-3', name: 'Таблица', ledgerOnly: true }
    const notes = ledgerPromptNotes(base({ accounts: [BANK, ledgerOnly] }), new Map())
    expect(notes).toContain('Счёт истории')
    expect(notes).toContain('«Таблица» (RUB)')
    expect(notes).toContain('periodFrom')
    expect(notes).toContain('"special": true')
  })

  it('и говорит, как читать таблицу: столбцы обычных трат складываются, итог строки не переносится', () => {
    const ledgerOnly: Account = { ...BANK, id: 'acc-3', name: 'Таблица', ledgerOnly: true }
    const notes = ledgerPromptNotes(base({ accounts: [BANK, ledgerOnly] }), new Map())
    expect(notes).toContain('сложи в одну запись')
    expect(notes).toContain('Столбец «сумма» не переноси')
    expect(notes).toContain('начало и конец совпадают')
  })

  it('счёта истории нет — и строки о нём нет', () => {
    expect(ledgerPromptNotes(base({ accounts: [BANK] }), new Map())).not.toContain('Счёт истории')
  })
})

describe('сверка выписки (Р-16)', () => {
  const check = { account: 'Синий банк', from: '2026-09-01', to: '2026-09-30', opening: 1000, closing: 650.1 }

  function entry(over: Partial<Entry> = {}): Entry {
    return {
      id: `e-${++counter}`,
      updatedAt: AT,
      kind: 'expense',
      accountId: BANK.id,
      money: { amount: 34990, currency: 'RUB' },
      date: '2026-09-14',
      categoryId: FOOD.id,
      ...over,
    }
  }

  it('остатки сошлись — записи проходят', () => {
    const { checks, issues } = importChecks([check], base())
    expect(issues).toHaveLength(0)

    const incoming = [entry()]
    const plan = applyChecks(checks, incoming, base())
    expect(plan.kept).toHaveLength(1)
    expect(plan.issues).toHaveLength(0)
  })

  it('не хватает операций — ни одна запись счёта не загружена, разница названа', () => {
    const { checks } = importChecks([check], base())
    // Выписка говорит: ушло 349,90. Беседа принесла только половину.
    const plan = applyChecks(checks, [entry({ money: { amount: 17495, currency: 'RUB' } })], base())

    expect(plan.kept).toHaveLength(0)
    expect(plan.issues[0]?.reason).toContain('не сошлась')
    expect(plan.issues[0]?.reason).toContain('174,95')
    expect(plan.issues[0]?.title).toBe('Синий банк')
  })

  it('сверки по счёту нет — записи не загружаются, и это сказано отдельно', () => {
    const plan = applyChecks([], [entry(), entry()], base())
    expect(plan.kept).toHaveLength(0)
    expect(plan.issues[0]?.reason).toContain('сверки по этому счёту нет')
    expect(plan.issues[0]?.reason).toContain('2 записи')
  })

  it('обороты сверяются отдельно от остатков', () => {
    const { checks } = importChecks(
      [{ account: 'Синий банк', from: '2026-09-01', to: '2026-09-30', income: 0, expense: 349.9 }],
      base(),
    )
    expect(applyChecks(checks, [entry()], base()).kept).toHaveLength(1)

    const { checks: wrong } = importChecks(
      [{ account: 'Синий банк', from: '2026-09-01', to: '2026-09-30', income: 0, expense: 500 }],
      base(),
    )
    expect(applyChecks(wrong, [entry()], base()).issues[0]?.reason).toContain('ушло по записям')
  })

  it('уже лежащие в базе записи считаются вместе с новыми: повторная загрузка сходится', () => {
    const was = entry()
    const { checks } = importChecks([check], base())
    // Вся выписка уже в базе, нового не пришло ничего, кроме одной записи
    // с другого счёта, — сверка счёта всё равно должна сойтись.
    const plan = applyChecks(checks, [], base({ entries: [was] }))
    expect(plan.issues).toHaveLength(0)
  })

  it('перевод проходит, если сошлась сверка хотя бы одной стороны', () => {
    const { checks } = importChecks(
      [{ account: 'Синий банк', from: '2026-09-01', to: '2026-09-30', income: 349.9, expense: 0 }],
      base(),
    )
    // Внесение наличных: со стороны «Наличных» выписки нет и не будет.
    const cash = entry({ kind: 'transfer', accountId: CASH.id, toAccountId: BANK.id, categoryId: undefined })
    const plan = applyChecks(checks, [cash], base())
    expect(plan.kept).toHaveLength(1)
  })

  it('итог за период сверка не трогает: у него нет даты', () => {
    const total = entry({ date: undefined, period: { from: '2026-08-01', to: '2026-09-01' } })
    expect(applyChecks([], [total], base()).kept).toHaveLength(1)
  })

  it('строка без пары чисел — не сверка, и счёт остаётся непроверенным', () => {
    const { checks, issues } = importChecks(
      [{ account: 'Синий банк', from: '2026-09-01', to: '2026-09-30', closing: 650.1 }],
      base(),
    )
    expect(checks).toHaveLength(0)
    expect(issues[0]?.reason).toContain('нечем сверять')
  })

  it('счёт сверки наугад не заводится (Р-13)', () => {
    const { checks, issues } = importChecks([{ ...check, account: 'Чужой банк' }], base())
    expect(checks).toHaveLength(0)
    expect(issues[0]?.reason).toContain('заведите его или добавьте в раздел')
  })

  it('отрицательный остаток — законное число', () => {
    const { checks } = importChecks(
      [{ account: 'Синий банк', from: '2026-09-01', to: '2026-09-30', opening: -100, closing: -449.9 }],
      base(),
    )
    expect(applyChecks(checks, [entry()], base()).kept).toHaveLength(1)
  })

  it('операции вне периода выписки в сверку не входят', () => {
    const { checks } = importChecks([check], base())
    const outside = entry({ date: '2026-08-31' })
    const inside = entry()
    const plan = applyChecks(checks, [outside, inside], base())
    expect(plan.issues).toHaveLength(0)
    expect(plan.kept).toHaveLength(2)
  })
})

describe('перевод между валютами: «сколько пришло» (Р-79)', () => {
  const USD: Currency = { ...RUB, id: 'cur-usd', code: 'USD', name: 'Доллар' }
  const DOLLARS: Account = { ...BANK, id: 'acc-usd', name: 'Доллары', currency: 'USD', order: 2 }
  const data = (entries: Entry[] = []) => base({ currencies: [RUB, USD], accounts: [BANK, CASH, DOLLARS], entries })
  const line = { kind: 'transfer', account: 'Синий банк', toAccount: 'Доллары', amount: 9000, date: '2026-09-14', bankText: 'Обмен' }
  const statement = { account: 'Доллары', from: '2026-09-01', to: '2026-09-30', opening: 0, closing: 100 }
  const load = (record: object, all = data()) => importEntries([record], all, context())
  const verify = (entries: Entry[], stated: object = statement, all = data()) =>
    applyChecks(importChecks([stated], all).checks, entries, all)

  it('файл приносит его в валюте второго счёта', () => {
    const plan = load({ ...line, toAmount: 100 })
    expect(plan.writes.entries?.[0]).toMatchObject({
      money: { amount: 900000, currency: 'RUB' },
      toMoney: { amount: 10000, currency: 'USD' },
    })
    expect(plan.issues).toEqual([])
  })

  it('валюты одинаковые — названное не берётся; лишние знаки названы, кривое — отказ', () => {
    expect(load({ ...line, toAccount: 'Наличные', toAmount: 9000 }).writes.entries?.[0]).not.toHaveProperty('toMoney')
    expect(load({ ...line, toAmount: '100.005' }).notes?.[0]?.text).toContain('сумма округлена')
    const bad = load({ ...line, toAmount: 'сто' })
    expect(bad.writes.entries ?? []).toHaveLength(0)
    expect(bad.issues[0]?.reason).toContain('toAmount')
  })

  it('9 000 ₽ → 100 $: с полем выписка второго счёта сходится', () => {
    const made = load({ ...line, toAmount: 100 }).writes.entries ?? []
    const result = verify(made)
    expect(result.issues).toEqual([])
    expect(result.kept).toHaveLength(1)
    expect(result.loaded).toEqual([{ accountId: DOLLARS.id, through: '2026-09-30' }])
  })

  it('без поля — отказ, и сказано про перевод, а не про пропущенные строки', () => {
    const made = load(line).writes.entries ?? []
    const result = verify(made)
    expect(result.kept).toHaveLength(0)
    const reason = result.issues.find((each) => each.title === 'Доллары')?.reason ?? ''
    expect(reason).toContain('у 1 перевода из другой валюты не указано, сколько пришло')
    expect(reason).toContain('не хватает 100,00')
    expect(reason).not.toContain('skippedIn')
    expect(reason).not.toContain('не все строки')
  })

  it('остальное сошлось без него — всё равно отказ: допуск не слабее прежнего', () => {
    const result = verify(load(line).writes.entries ?? [], { ...statement, closing: 0 })
    expect(result.loaded).toEqual([])
    expect(result.issues[0]?.reason).toContain('сколько пришло')
  })

  it('промпт просит это поле', () => {
    expect(entriesImportSpec.fields.some((each) => each.startsWith('"toAmount"'))).toBe(true)
  })
})

describe('промпт сам говорит, как разбирать несколько выписок (Р-16)', () => {
  it('велит разбирать по одной и класть в один файл', () => {
    const notes = ledgerPromptNotes(base(), new Map())
    expect(notes).toContain('Разбирай выписки по одной')
    expect(notes).toContain('клади их в один файл')
  })

  it('счёт один — про несколько выписок молчит', () => {
    const notes = ledgerPromptNotes(base({ accounts: [BANK] }), new Map())
    expect(notes).not.toContain('Разбирай выписки по одной')
  })
})

describe('промпт объясняет направление перевода (Р-16)', () => {
  it('говорит, что «account» — откуда, а «toAccount» — куда', () => {
    const about = entriesImportSpec.about
    expect(about).toContain('"account" — это счёт, ОТКУДА деньги ушли')
    expect(about).toContain('он идёт в "toAccount"')
  })

  it('среди примеров есть входящий перевод — тот случай, где ошибаются', () => {
    const incoming = entriesImportSpec.example.find(
      (each) => (each as { toAccount?: string }).toAccount === 'Синий банк',
    )
    expect(incoming).toBeDefined()
    expect((incoming as { account?: string }).account).not.toBe('Синий банк')
  })
})

describe('движения внутри счёта объявляются суммой (Р-17)', () => {
  function spend(amount: number): Entry {
    return {
      id: `e-${++counter}`,
      updatedAt: AT,
      kind: 'expense',
      accountId: BANK.id,
      money: { amount, currency: 'RUB' },
      date: '2026-09-14',
      categoryId: FOOD.id,
    }
  }

  it('объявленное пропущенное встаёт в остаток, и сверка сходится', () => {
    // Ушло 349,90 записями и ещё 5 000 переводом на свой же договор.
    const { checks } = importChecks(
      [{ account: 'Синий банк', from: '2026-09-01', to: '2026-09-30', opening: 6000, closing: 650.1, skippedOut: 5000 }],
      base(),
    )
    expect(applyChecks(checks, [spend(34990)], base()).kept).toHaveLength(1)
  })

  it('не сошлось, а пропущенное не объявлено — в причине сказано, чего ждут', () => {
    const { checks } = importChecks(
      [{ account: 'Синий банк', from: '2026-09-01', to: '2026-09-30', opening: 6000, closing: 650.1 }],
      base(),
    )
    const reason = applyChecks(checks, [spend(34990)], base()).issues[0]?.reason ?? ''
    expect(reason).toContain('не объявила ничего')
    expect(reason).toContain('skippedIn')
  })

  it('есть остатки — обороты не проверяются: банки считают их по-разному', () => {
    // Остатки сходятся, а оборот прихода выписка называет меньше на кэшбэк.
    const { checks } = importChecks(
      [{ account: 'Синий банк', from: '2026-09-01', to: '2026-09-30', opening: 1000, closing: 650.1, income: 0, expense: 349.9 }],
      base(),
    )
    const cashback: Entry = { ...spend(0), kind: 'income', money: { amount: 0, currency: 'RUB' } }
    expect(applyChecks(checks, [spend(34990), cashback], base()).issues).toHaveLength(0)
  })

  it('перевод без сошедшихся сторон назван переводом, а не «сверки нет»', () => {
    const cash: Entry = {
      id: 'e-t',
      updatedAt: AT,
      kind: 'transfer',
      accountId: CASH.id,
      toAccountId: BANK.id,
      money: { amount: 500000, currency: 'RUB' },
      date: '2026-09-14',
    }
    // Сверка «Синего банка» не сойдётся, у «Наличных» её нет и не будет.
    const { checks } = importChecks(
      [{ account: 'Синий банк', from: '2026-09-01', to: '2026-09-30', opening: 0, closing: 999 }],
      base(),
    )
    const plan = applyChecks(checks, [cash], base())
    expect(plan.kept).toHaveLength(0)
    const transfers = plan.issues.find((each) => each.title === 'переводы')
    expect(transfers?.reason).toContain('ни по одной из сторон')
    expect(transfers?.reason).toContain('Наличные')
    expect(plan.issues.some((each) => each.title === 'Наличные')).toBe(false)
  })
})

describe('промпт помнит, что я считаю особым', () => {
  it('отмеченная особой трата приходит в промпт вместе с пометкой', () => {
    const entries: Entry[] = [
      { id: 'a', updatedAt: AT, kind: 'expense', accountId: BANK.id, money: { amount: 100, currency: 'RUB' }, date: '2026-09-14', categoryId: FOOD.id, bankText: 'БОЛЬШАЯ ПОКУПКА', special: true },
    ]
    expect(promptSamples(base({ entries }))[0]).toEqual({
      text: 'БОЛЬШАЯ ПОКУПКА',
      category: 'Продукты',
      special: true,
    })
    expect(ledgerPromptNotes(base({ entries }), new Map())).toContain('и это особая трата')
  })

  it('обычная трата пометки не получает', () => {
    const entries: Entry[] = [
      { id: 'a', updatedAt: AT, kind: 'expense', accountId: BANK.id, money: { amount: 100, currency: 'RUB' }, date: '2026-09-14', categoryId: FOOD.id, bankText: 'ХЛЕБ' },
    ]
    expect(ledgerPromptNotes(base({ entries }), new Map())).not.toContain('особая трата')
  })
})

describe('пометка «особая» в промпте — голосованием, а не двумя строками', () => {
  function bought(id: string, special?: boolean): Entry {
    return {
      id,
      updatedAt: AT,
      kind: 'expense',
      accountId: BANK.id,
      money: { amount: 100, currency: 'RUB' },
      date: '2026-09-14',
      categoryId: FOOD.id,
      bankText: 'ОЗОН',
      ...(special ? { special: true } : {}),
    }
  }

  it('одно описание даёт одну строку, даже если помечено по-разному', () => {
    const samples = promptSamples(base({ entries: [bought('1', true), bought('2')] }))
    expect(samples).toHaveLength(1)
  })

  it('большинство особых — пометка есть', () => {
    const entries = [bought('1', true), bought('2', true), bought('3')]
    expect(promptSamples(base({ entries }))[0]?.special).toBe(true)
  })

  it('большинство обычных — пометки нет', () => {
    const entries = [bought('1', true), bought('2'), bought('3')]
    expect(promptSamples(base({ entries }))[0]?.special).toBe(false)
  })
})

describe('память о получателе при импорте (Р-81)', () => {
  const BEAUTY: Category = { id: 'cat-2', updatedAt: AT, name: 'Красота', side: 'expense', order: 1 }
  const OTHER: Category = { id: 'cat-3', updatedAt: AT, name: 'Прочее', side: 'expense', order: 2 }
  const REFUND: Category = { id: 'cat-4', updatedAt: AT, name: 'Возвраты', side: 'income', order: 0 }

  const was = (id: string, bankText: string, categoryId: string, over: Partial<Entry> = {}): Entry => ({
    id,
    updatedAt: AT,
    kind: 'expense',
    accountId: BANK.id,
    money: { amount: 100000, currency: 'RUB' },
    date: '2026-08-14',
    categoryId,
    bankText,
    ...over,
  })
  const known = [was('a', 'ИП Иванов 1000.00 RUB', BEAUTY.id), was('b', 'ИП ИВАНОВ 1200.00 RUB', BEAUTY.id)]
  const line = {
    kind: 'expense',
    account: 'Синий банк',
    amount: 1300,
    date: '2026-09-14',
    category: 'Прочее',
    bankText: 'ИП Иванов 1300.00 RUB',
  }
  const all = [FOOD, BEAUTY, OTHER, REFUND]

  it('вместо «Прочего» — категория известного получателя, и об этом сказано', () => {
    const plan = importEntries([line], base({ categories: all, entries: known }), context())
    expect(plan.writes.entries?.[0]?.categoryId).toBe(BEAUTY.id)
    expect(plan.recalled).toEqual([{ entryId: plan.writes.entries?.[0]?.id, payee: 'ИП Иванов', category: 'Красота' }])
  })

  it('«Неразобранные поступления» — тоже, по своей стороне', () => {
    const income = [
      was('a', 'ООО Василёк 10.00 RUB', REFUND.id, { kind: 'income' }),
      was('b', 'ООО Василек 20.00 RUB', REFUND.id, { kind: 'income' }),
    ]
    const came = { ...line, kind: 'income', category: 'неразобранные поступления', bankText: 'ООО ВАСИЛЁК 30.00 RUB' }
    const plan = importEntries([came], base({ categories: all, entries: income }), context())
    expect(plan.writes.entries?.[0]).toMatchObject({ kind: 'income', categoryId: REFUND.id })
    expect(plan.writes.categories).toEqual([])
  })

  it('«Прочего» ещё нет — подстановка не заводит его пустым', () => {
    const plan = importEntries([line], base({ categories: [FOOD, BEAUTY], entries: known }), context())
    expect(plan.writes.categories).toEqual([])
    expect(plan.added.map((each) => each.forms[0])).toEqual(['запись'])
  })

  it('конкретную категорию файла память не трогает', () => {
    const plan = importEntries([{ ...line, category: 'Продукты' }], base({ categories: all, entries: known }), context())
    expect(plan.writes.entries?.[0]?.categoryId).toBe(FOOD.id)
    expect(plan.recalled).toEqual([])
  })

  it('спорный, встретившийся раз и с архивной категорией остаются в «Прочем»', () => {
    const archived = all.map((each) => (each.id === BEAUTY.id ? { ...each, archived: true } : each))
    const cases = [
      base({ categories: all, entries: [...known, was('c', 'ИП Иванов 5.00 RUB', FOOD.id)] }),
      base({ categories: all, entries: known.slice(1) }),
      base({ categories: archived, entries: known }),
    ]
    for (const data of cases) {
      expect(importEntries([line], data, context()).writes.entries?.[0]?.categoryId).toBe(OTHER.id)
    }
  })

  it('перевод память не меняет: вид движения решает человек (Р-19)', () => {
    const { category: _, ...rest } = line
    const plan = importEntries([{ ...rest, kind: 'transfer' }], base({ categories: all, entries: known }), context())
    expect(plan.writes.entries?.[0]).toMatchObject({ kind: 'transfer' })
    expect(plan.writes.entries?.[0]?.categoryId).toBeUndefined()
  })

  it('та же выписка дважды: ключ — от строки, дублей нет, даже если память с тех пор изменилась', () => {
    const data = base({ categories: [FOOD, BEAUTY], entries: known })
    const first = importEntries([line], data, context()).writes.entries ?? []
    expect(first[0]?.ext).toBe('acc-1:2026-09-14::130000:ип иванов 1300.00 rub:0')

    const again = importEntries([line], { ...data, entries: [...known, ...first] }, context())
    expect([again.writes.entries, again.skipped, again.recalled]).toEqual([[], 1, []])

    // Получатель стал спорным: повтор всё равно отсечён, и пустого «Прочего» нет.
    const disputed = [...known, ...first.map((each) => ({ ...each, categoryId: FOOD.id }))]
    const later = importEntries([line], { ...data, entries: disputed }, context())
    expect([later.writes.entries, later.writes.categories, later.skipped]).toEqual([[], [], 1])
  })

  it('образцы для ИИ — по одному на получателя; «Прочего» и спорных среди них нет', () => {
    const entries = [
      was('1', 'ПЯТЁРОЧКА 120.00 RUB', FOOD.id),
      was('2', 'ПЯТЁРОЧКА 349.90 RUB', FOOD.id),
      was('3', 'ПЯТЁРОЧКА 77 RUB', FOOD.id),
      was('4', 'ООО Ромашка 10.00 RUB', OTHER.id),
      was('5', 'ОЗЕРО 10.00 RUB', FOOD.id),
      was('6', 'ОЗЕРО 20.00 RUB', BEAUTY.id),
    ]
    expect(promptSamples(base({ categories: all, entries }))).toEqual([
      { text: 'ПЯТЁРОЧКА', category: 'Продукты', special: false },
    ])
    const notes = ledgerPromptNotes(base({ categories: all, entries }), new Map())
    expect(notes).toContain('«ПЯТЁРОЧКА» → Продукты')
    expect(notes).not.toContain('→ Прочее')
  })

  it('5 000 операций — не квадратичный проход', () => {
    const entries = Array.from({ length: 5000 }, (_, at) =>
      was(`e-${at}`, `ПОЛУЧАТЕЛЬ ${String.fromCharCode(1072 + (at % 32))}${String.fromCharCode(1072 + (at % 31))} ${at}.00 RUB`, BEAUTY.id),
    )
    // Считаются обращения к операциям базы, а не время: оно зависит от машины.
    let reads = 0
    const counted = new Proxy(entries, {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) reads += 1
        return Reflect.get(target, key, receiver) as unknown
      },
    })
    const file = Array.from({ length: 200 }, (_, at) => ({ ...line, amount: at + 1, bankText: `ПОЛУЧАТЕЛЬ аа ${at + 1}.00 RUB` }))
    const plan = importEntries(file, base({ categories: all, entries: counted }), context())
    expect(plan.recalled).toHaveLength(200)
    expect(reads).toBeLessThan(entries.length * 10)
  })
})

describe('операция вне периода выписки объявляется тем же полем (Р-18)', () => {
  it('покупка до начала периода, проведённая внутри него, сводит сверку через skippedOut', () => {
    const early: Entry = {
      id: 'e-early',
      updatedAt: AT,
      kind: 'expense',
      accountId: BANK.id,
      money: { amount: 24499, currency: 'RUB' },
      date: '2026-08-18',
      categoryId: FOOD.id,
    }
    const inside: Entry = { ...early, id: 'e-in', money: { amount: 34990, currency: 'RUB' }, date: '2026-09-14' }

    // Выписка за сентябрь считает обе, а по дате операции внутрь окна
    // попадает только вторая — первая объявлена суммой.
    const { checks } = importChecks(
      [{ account: 'Синий банк', from: '2026-09-01', to: '2026-09-30', opening: 1000, closing: 405.11, skippedOut: 244.99 }],
      base(),
    )
    const plan = applyChecks(checks, [early, inside], base())
    expect(plan.issues).toHaveLength(0)
    expect(plan.kept).toHaveLength(2)
  })

  it('промпт объясняет обе породы пропущенного', () => {
    const fields = checksImportSpec.fields.join('\n')
    expect(fields).toContain('внутри этого же банка')
    expect(fields).toContain('раньше «from» или позже «to»')
  })
})

describe('отметка «выписка доведена по» (Р-26)', () => {
  const bank: Account = {
    id: 'acc-mark',
    updatedAt: AT,
    name: 'Синий банк',
    currency: 'RUB',
    kind: 'savings',
    order: 0,
  }

  function data(accounts: Account[]): LedgerImportData {
    return { ...base(), accounts }
  }

  it('сошедшаяся сверка помечает счёт концом своего периода', () => {
    const marks = loadedThroughUpdates([{ accountId: bank.id, through: '2026-09-18' }], data([bank]))
    expect(marks).toHaveLength(1)
    expect(marks[0]?.loadedThrough).toBe('2026-09-18')
  })

  // Загрузили старую выписку поверх свежей — счёт не должен «разучиться»
  // тому, что уже знает.
  it('назад отметка не откатывается', () => {
    const known: Account = { ...bank, loadedThrough: '2026-09-18' }
    expect(loadedThroughUpdates([{ accountId: bank.id, through: '2026-08-31' }], data([known]))).toEqual([])
  })

  it('вперёд — двигается', () => {
    const known: Account = { ...bank, loadedThrough: '2026-09-18' }
    const marks = loadedThroughUpdates([{ accountId: bank.id, through: '2026-09-22' }], data([known]))
    expect(marks[0]?.loadedThrough).toBe('2026-09-22')
  })

  // Банк ожил, выписка пришла — счёт снова задаёт срок месяца (Р-62).
  it('сдвинутая отметка снимает паузу', () => {
    const paused: Account = { ...bank, loadedThrough: '2026-10-03', pausedSince: '2026-10-03' }
    const marks = loadedThroughUpdates([{ accountId: bank.id, through: '2026-10-11' }], data([paused]))
    expect(marks[0]?.loadedThrough).toBe('2026-10-11')
    expect(marks[0] && 'pausedSince' in marks[0]).toBe(false)
  })

  it('старая выписка поверх свежей паузу не снимает: отметка не сдвинулась', () => {
    const paused: Account = { ...bank, loadedThrough: '2026-10-03', pausedSince: '2026-10-03' }
    expect(loadedThroughUpdates([{ accountId: bank.id, through: '2026-10-03' }], data([paused]))).toEqual([])
  })

  it('счёт истории отметки не получает: выписок на него не грузят', () => {
    const table: Account = { ...bank, ledgerOnly: true }
    expect(loadedThroughUpdates([{ accountId: bank.id, through: '2026-09-18' }], data([table]))).toEqual([])
  })

  // Счёт, заведённый этим же файлом, ещё не в базе: отметка обязана лечь
  // на него, иначе одна из двух записей потеряется.
  it('отметка ложится на счёт, заведённый этим же файлом', () => {
    const marks = loadedThroughUpdates([{ accountId: bank.id, through: '2026-09-18' }], data([]), [bank])
    expect(marks).toHaveLength(1)
    expect(marks[0]?.id).toBe(bank.id)
  })

  function check(over: Partial<Check> = {}): Check {
    return {
      accountId: bank.id,
      accountName: bank.name,
      currency: 'RUB',
      from: '2026-09-01',
      to: '2026-09-18',
      opening: 0,
      closing: 0,
      income: null,
      expense: null,
      skippedIn: 0,
      skippedOut: 0,
      ...over,
    }
  }

  it('сошедшаяся сверка отдаёт конец своего периода', () => {
    const { loaded } = applyChecks([check()], [], data([bank]))
    expect(loaded).toEqual([{ accountId: bank.id, through: '2026-09-18' }])
  })

  it('несошедшаяся сверка отметки не даёт', () => {
    const { loaded } = applyChecks([check({ opening: 100000 })], [], data([bank]))
    expect(loaded).toEqual([])
  })
})
