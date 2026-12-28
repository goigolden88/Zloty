import { describe, expect, it } from 'vitest'
import type { Category, Currency, Entry, Money, Rate, Recurring } from '../../app/model.ts'
import { againstUsual, GROWTH_MONTHS, monthReport, observations, overUsual, usualMonth, type MonthData } from './month.ts'
import type { OffMonths } from './month-off.ts'
import { needed } from './need.ts'
import { dueThisMonth } from './recurring.ts'
import { monthReportText, REPORT_PROMPT, type ReportInput } from './report.ts'

/** Суммы, счета и категории выдуманы: код публичный (CLAUDE.md, «Личные данные»). */
const AT = '2026-09-20T10:00:00.000Z'
const RUB: Currency = { id: 'c1', updatedAt: AT, code: 'RUB', name: 'Рубль', decimals: 2, order: 0 }
const USD: Currency = { id: 'c2', updatedAt: AT, code: 'USD', name: 'Доллар', decimals: 2, order: 1 }

let seq = 0
function entry(fields: Partial<Entry> & { kind: Entry['kind']; amount: number }): Entry {
  const { amount, ...rest } = fields
  return {
    id: `e-${++seq}`,
    updatedAt: AT,
    accountId: 'acc',
    money: { amount, currency: 'RUB' },
    ...rest,
  } as Entry
}

function input(entries: Entry[], over: Partial<ReportInput> = {}, off: OffMonths = new Map()): ReportInput {
  const data: MonthData = { entries, currencies: [RUB], rates: [], base: 'RUB', off }
  const seen = observations(data, '2026-09')
  return {
    month: '2026-09',
    base: 'RUB',
    currencies: [RUB],
    report: monthReport(data, '2026-09'),
    usual: usualMonth(seen.list, seen.missing),
    usualMissing: seen.missing,
    usualDropped: seen.dropped,
    usualOff: seen.off,
    growthOff: observations(data, '2026-09', { count: GROWTH_MONTHS }).off,
    offReasons: off,
    need: null,
    growth: null,
    categories: { rows: [], months: 0 },
    over: overUsual(data, '2026-09'),
    recorded: null,
    paused: [],
    excluded: 0,
    due: [],
    names: new Map([['food', 'Еда']]),
    ...over,
  }
}

/** Числа пятнадцатого сентября — так, как их готовит экран. */
function shown(entries: Entry[]) {
  const data: MonthData = { entries, currencies: [RUB], rates: [], base: 'RUB' }
  const report = monthReport(data, '2026-09', '2026-09-15', '2026-09-15')
  const seen = observations(data, '2026-09', { running: report.running })
  return { report, usual: usualMonth(seen.list), over: overUsual(data, '2026-09', { today: '2026-09-15' }) }
}

function running(entries: Entry[]): string {
  return flat(monthReportText(input(entries, shown(entries))))
}

/** Деньги форматируются с неразрывными пробелами — сравниваем без них. */
function flat(text: string): string {
  return text.replace(/\u00a0|\u202f/g, ' ')
}

describe('отчёт месяца (Р-29)', () => {
  const list = [
    entry({ kind: 'income', amount: 10000000, date: '2026-09-05', categoryId: 'pay' }),
    entry({ kind: 'expense', amount: 300000, date: '2026-09-10', categoryId: 'food' }),
    entry({ kind: 'expense', amount: 900000, date: '2026-09-12', categoryId: 'tech', special: true }),
  ]

  it('называет месяц и числа с основанием', () => {
    const text = flat(monthReportText(input(list)))
    expect(text).toContain('# Деньги за сентябрь 2026')
    expect(text).toContain('по 1 операции')
    expect(text).toContain('обычный 3 000,00 ₽')
    expect(text).toContain('особый 9 000,00 ₽')
  })

  it('доход не внесён — сказано словами, а не нулём', () => {
    const text = monthReportText(input(list.filter((each) => each.kind !== 'income')))
    expect(text).toContain('Доход: не внесён')
    expect(text).toContain('Доход за месяц не внесён вовсе')
  })

  // Беседа экрана не видит: без этого раздела она объяснит дыры в данных
  // привычками человека — уверенно и неверно.
  it('расход, записанный итогом за период, назван в «чего приложение не знает»', () => {
    const covered = [entry({ kind: 'expense', amount: 4000000, period: { from: '2026-09-01', to: '2026-09-30' } })]
    const text = flat(monthReportText(input(covered)))
    expect(text).toContain('## Чего приложение не знает')
    expect(text).toContain('30 дней месяца из 30 записаны итогами за период')
    expect(text).toContain('по категориям они не разложены')
    expect(text).toContain('- 40 000,00 ₽ за 01.09.2026 — 30.09.2026')
  })

  // Итогов бывает два на один промежуток — обычный и особый (Р-14).
  // Дни у них одни, и назвать их дважды значило бы сказать беседе,
  // что покрытых дней вдвое больше.
  it('два итога за один промежуток дни месяца не удваивают', () => {
    const both = [
      entry({ kind: 'expense', amount: 4000000, period: { from: '2026-09-01', to: '2026-09-30' } }),
      entry({ kind: 'expense', amount: 500000, period: { from: '2026-09-01', to: '2026-09-30' }, special: true }),
    ]
    const text = flat(monthReportText(input(both)))
    const days = text.split('\n').filter((line) => line.includes('месяца из 30'))
    expect(days).toHaveLength(1)
    expect(text).toContain('- 40 000,00 ₽ за')
    expect(text).toContain('- 5 000,00 ₽ за')
  })

  it('сравнение с обычным месяцем стоит в отчёте, а не только на экране', () => {
    const past = [
      entry({ kind: 'expense', amount: 3000000, date: '2026-07-10', categoryId: 'food' }),
      entry({ kind: 'expense', amount: 3000000, date: '2026-08-10', categoryId: 'food' }),
      entry({ kind: 'expense', amount: 1000000, date: '2026-09-10', categoryId: 'food' }),
    ]
    const text = flat(monthReportText(input(past)))
    expect(text).toContain('В этом месяце — 10 000,00 ₽, то есть меньше обычного на 20 000,00 ₽.')
  })

  it('неучтённые месяцы названы с причиной, и сравнение — без них (Р-109)', () => {
    const past = [
      entry({ kind: 'expense', amount: 3000000, date: '2026-06-10', categoryId: 'food' }),
      entry({ kind: 'expense', amount: 3000000, date: '2026-07-10', categoryId: 'food' }),
      entry({ kind: 'expense', amount: 10000, date: '2026-08-10', categoryId: 'food' }),
      entry({ kind: 'expense', amount: 4000000, date: '2026-09-10', categoryId: 'food' }),
    ]
    const off = new Map([['2025-12', ''], ['2026-08', 'выписок не будет']])
    const text = flat(monthReportText(input(past, {}, off)))
    expect(text).toContain('30 000,00 ₽ — по 2 месяцам, без особых трат; не учитывается: август 2026\n')
    expect(text).toContain('В этом месяце — 40 000,00 ₽, то есть больше обычного на 10 000,00 ₽.')
    expect(text).toContain('В росте не учитываются: декабрь 2025, август 2026.')
    expect(text).toContain('- Среди прошлых месяцев не учитываются: декабрь 2025, август 2026 (выписок не будет): записано там не всё')
    expect(monthReportText(input(past))).not.toContain('не учитыва')

    const all = new Map(['03', '04', '05', '06', '07', '08'].map((month) => [`2026-${month}`, '']))
    expect(monthReportText(input(past, {}, all))).toContain('учитываемых записей нет (не учитываются: март 2026 — август 2026).')
  })

  it('у месяца, который ещё идёт, сравнение урезано до записанного срока', () => {
    const past = ['06', '07', '08'].flatMap((month) => [
      entry({ kind: 'expense', amount: 1000000, date: `2026-${month}-10`, categoryId: 'food' }),
      entry({ kind: 'expense', amount: 2000000, date: `2026-${month}-20`, categoryId: 'tech' }),
    ])
    const text = running([...past, entry({ kind: 'expense', amount: 1200000, date: '2026-09-10', categoryId: 'food' })])
    expect(text).toContain(
      'За 15 дней месяца — 12 000,00 ₽, а обычно за такой же срок — 10 000,00 ₽: больше на 2 000,00 ₽' +
        ' (обычное — по датам прошлых месяцев).',
    )
    expect(text).toContain('- Еда: +2 000,00 ₽ — обычно 10 000,00 ₽ за такой же срок, встречалась в 3 из 3 месяцев')
  })

  // Своя формула отчёта делила обычный месяц по дням и расходилась с экраном.
  it('отчёт и экран берут одно число, а нет отклонения — «ровно как обычно» (Р-76)', () => {
    const rent = ['07', '08', '09'].map((month) => entry({ kind: 'expense', amount: 3500000, date: `2026-${month}-02` }))
    const { report, usual } = shown(rent)
    expect(usual && againstUsual(report, usual)?.usual).toBe(3500000)
    expect(running(rent)).toContain('а обычно за такой же срок — 35 000,00 ₽: ровно как обычно (')
    // Записанный целиком месяц — тем же словом.
    expect(flat(monthReportText(input(rent)))).toContain('В этом месяце — 35 000,00 ₽, то есть ровно как обычно.')
  })

  it('кратность склоняется вместе с числом', () => {
    const thin = [
      entry({ kind: 'income', amount: 100000, date: '2026-09-05', categoryId: 'pay' }),
      entry({ kind: 'expense', amount: 5200000, date: '2026-09-10', categoryId: 'food' }),
    ]
    expect(flat(monthReportText(input(thin)))).toContain('больше дохода в 52 раза')
  })

  it('дни месяца называются в родительном, а не в дательном', () => {
    const data: MonthData = { entries: list, currencies: [RUB], rates: [], base: 'RUB' }
    const text = monthReportText(input(list, { report: monthReport(data, '2026-09', '2026-09-22') }))
    expect(text).toContain('прошло 22 из 30 дней')
    expect(text).not.toContain('из 30 дням')
  })

  // Тридцатого сентября отчёт молчал, что месяц ещё идёт (Журнал 01.10.2026).
  it('в последний день месяца отчёт говорит, что он ещё идёт', () => {
    const data: MonthData = { entries: list, currencies: [RUB], rates: [], base: 'RUB' }
    const last = monthReportText(input(list, { report: monthReport(data, '2026-09', '2026-09-30') }))
    expect(last).toContain('Месяц ещё идёт: прошло 30 из 30 дней, сегодня последний.')
    const after = monthReportText(input(list, { report: monthReport(data, '2026-09', '2026-10-01') }))
    expect(after).not.toContain('Месяц ещё идёт')
  })

  it('незагруженные дни названы отдельно от прожитых', () => {
    const data: MonthData = { entries: list, currencies: [RUB], rates: [], base: 'RUB' }
    const text = monthReportText(
      input(list, {
        report: monthReport(data, '2026-09', '2026-09-22', '2026-09-18'),
        recorded: {
          day: '2026-09-18',
          account: { id: 'a1', updatedAt: AT, name: 'Синий банк', currency: 'RUB', kind: 'savings', order: 0 },
        },
      }),
    )
    expect(text).toContain('Месяц ещё идёт: прошло 22 из 30')
    expect(text).toContain('по счёту «Синий банк»')
    expect(text).toContain('Расход за последние 4 дня неизвестен')
  })

  // Беседа экрана не видит: без строки она объяснит пропавшие траты
  // привычками человека (Р-62).
  it('счёт на паузе назван, а «Отложено» — предварительное', () => {
    const data: MonthData = { entries: list, currencies: [RUB], rates: [], base: 'RUB' }
    const yellow = {
      id: 'a2',
      updatedAt: AT,
      name: 'Жёлтый банк',
      currency: 'RUB',
      kind: 'savings' as const,
      order: 0,
      loadedThrough: '2026-09-15',
      pausedSince: '2026-09-15',
    }
    const text = flat(
      monthReportText(input(list, { report: monthReport(data, '2026-09', '2026-10-12', '2026-10-10'), paused: [yellow] })),
    )
    expect(text).toContain('Счёт «Жёлтый банк» на паузе — банк недоступен: его операций после 15.09.2026 нет')
    expect(text).toContain('Расход и доход по счёту «Жёлтый банк» после 15.09.2026 неизвестны')
    expect(text).toContain('(предварительно: без счёта «Жёлтый банк» — он на паузе с 15.09.2026)')
  })

  it('вопрос стоит в конце, после чисел', () => {
    const text = monthReportText(input(list))
    expect(text).toContain('## Вопрос')
    expect(text.indexOf('## Вопрос')).toBeGreaterThan(text.indexOf('## Итоги месяца'))
    expect(text).toContain(REPORT_PROMPT)
  })

  it('вопрос просит беседу сомневаться в числах, а не только советовать', () => {
    expect(REPORT_PROMPT).toContain('В чём ты сомневаешься')
    expect(REPORT_PROMPT).toContain('Чего приложение не знает')
  })

  it('норма сбережений в отчёте читается так же, как на экране', () => {
    const thin = [
      entry({ kind: 'income', amount: 100000, date: '2026-09-05', categoryId: 'pay' }),
      entry({ kind: 'expense', amount: 1100000, date: '2026-09-10', categoryId: 'food' }),
    ]
    const text = flat(monthReportText(input(thin)))
    expect(text).toContain('расход больше дохода в 11 раз')
    expect(text).not.toContain('−1000%')
  })

  it('регулярные названы вместе с тем, внесены они или нет', () => {
    const text = flat(
      monthReportText(
        input(list, {
          due: [
            {
              recurring: {
                id: 'r1',
                updatedAt: AT,
                name: 'Связь',
                categoryId: 'food',
                expected: { amount: 51500, currency: 'RUB' },
                every: { months: 1 },
                from: '2026-01',
                order: 0,
              },
              entries: [],
              paid: 0, other: [],
            },
          ],
        }),
      ),
    )
    expect(text).toContain('- Связь: ждали 515,00 ₽, не внесено')
  })

  // Регулярный доход 500 $ стоял как «ждали 500,00 ₽».
  it('ожидаемое регулярной — в её валюте, а не в основной', () => {
    const text = flat(
      monthReportText(
        input(list, {
          currencies: [RUB, USD],
          due: [
            {
              recurring: {
                id: 'r2',
                updatedAt: AT,
                name: 'Стипендия',
                categoryId: 'pay',
                expected: { amount: 50000, currency: 'USD' },
                every: { months: 1 },
                from: '2026-01',
                order: 0,
              },
              entries: [],
              paid: 0, other: [],
            },
          ],
        }),
      ),
    )
    expect(text).toContain('- Стипендия: ждали 500,00 $, не внесено')
  })

  // Оплаченные 500 $ стояли как «внесено 500,00 ₽» (Р-89).
  it('внесённое — в той валюте, в какой внесено', () => {
    const stipend: Recurring = {
      id: 'r2',
      updatedAt: AT,
      name: 'Стипендия',
      categoryId: 'pay',
      expected: { amount: 50000, currency: 'USD' },
      every: { months: 1 },
      from: '2026-01',
      order: 0,
    }
    const text = (money: Money) => {
      const paid: Entry = { ...entry({ kind: 'income', amount: 0, date: '2026-09-05', recurringId: 'r2' }), money }
      const due = dueThisMonth({ recurring: [stipend], categories: [], accounts: [], entries: [paid] }, '2026-09')
      return flat(monthReportText(input(list, { currencies: [RUB, USD], due })))
    }
    expect(text({ amount: 50000, currency: 'USD' })).toContain('- Стипендия: ждали 500,00 $, внесено 500,00 $\n')
    expect(text({ amount: 4500000, currency: 'RUB' })).toContain(
      '- Стипендия: ждали 500,00 $, внесено 45 000,00 ₽ — в другой валюте, с ожидаемым не сравнивается\n',
    )
  })

  it('итог периода — в своей валюте; без курса назван и в обычном месяце', () => {
    const dollars = { ...entry({ kind: 'expense', amount: 0, period: { from: '2026-08-10', to: '2026-09-05' } }), money: { amount: 70000, currency: 'USD' } }
    const data: MonthData = { entries: [dollars], currencies: [RUB, USD], rates: [], base: 'RUB' }
    const seen = observations(data, '2026-09')
    const text = flat(
      monthReportText(
        input([], {
          currencies: [RUB, USD],
          report: monthReport(data, '2026-09'),
          usual: usualMonth(seen.list, seen.missing),
          usualMissing: seen.missing,
        }),
      ),
    )
    expect(text).toContain('- 700,00 $ за 10.08.2026 — 05.09.2026')
    expect(text).toContain('- В обычный месяц не вошло 1: нет курса USD на 05.09.2026')
    expect(text).toContain('Считать не по чему: у прошлых записей нет курса к валюте итогов.')
  })

  // «Месяц» предупреждал, а отчёт молчал: нужный доход там просто меньше (Р-101).
  it('редкая регулярная без курса названа в «чего приложение не знает»', () => {
    const past = [
      entry({ kind: 'expense', amount: 3000000, date: '2026-08-10', categoryId: 'food' }),
      { ...entry({ kind: 'expense', amount: 0, date: '2026-08-12', categoryId: 'food' }), money: { amount: 5000, currency: 'USD' } },
    ]
    const yearly = (id: string, currency: string): Recurring => ({
      id, updatedAt: AT, name: id, categoryId: 'food', expected: { amount: 12000, currency }, every: { months: 12 }, from: '2026-01', order: 0,
    })
    const food: Category = { id: 'food', updatedAt: AT, name: 'Еда', side: 'expense', order: 0 }
    const text = (recurring: Recurring[], rates: Rate[] = []) => {
      const base: MonthData = { entries: past, currencies: [RUB, USD], rates, base: 'RUB' }
      const seen = observations(base, '2026-09')
      const usual = usualMonth(seen.list, seen.missing)
      const need = needed(usual, { ...base, recurring, categories: [food] }, '2026-09', null)
      return flat(monthReportText(input(past, { currencies: [RUB, USD], usual, usualMissing: seen.missing, need })))
    }

    const lines = (of: string) => of.split('\n').filter((line) => line.includes('нет курса'))
    // Пропуск обычного месяца — своей строкой и один раз; две регулярные одной валюты — одним числом.
    expect(lines(text([yearly('Полис', 'USD'), yearly('Домен', 'USD')]))).toEqual([
      '- В обычный месяц не вошло 1: нет курса USD на 12.08.2026',
      '- В нужный доход не вошло 2: нет курса USD на 30.09.2026',
    ])
    expect(text([yearly('Полис', 'RUB')])).not.toContain('В нужный доход не вошло')
    const rates = ['2026-08-12', '2026-09-30'].map(
      (date): Rate => ({ id: date, updatedAt: AT, date, from: 'USD', to: 'RUB', rate: 90, source: 'manual' }),
    )
    expect(lines(text([yearly('Полис', 'USD')], rates))).toEqual([])
  })

  it('старые итоги прежней таблицы: рядом с числом — сколько, без числа — причина (Р-92)', () => {
    const old = entry({ kind: 'expense', amount: 3000000, period: { from: '2025-07-01', to: '2025-07-30' } })
    const alone = flat(monthReportText(input([old])))
    expect(alone).toContain('а последний итог прежней таблицы кончился 30.07.2025 — раньше чем за 12 месяцев.')
    expect(alone).toContain('«Какой доход мне нужен» без обычного месяца тоже не посчитать.')

    const august = entry({ kind: 'expense', amount: 3000000, date: '2026-08-10' })
    expect(flat(monthReportText(input([old, august])))).toContain(
      '30 000,00 ₽ — по 1 месяцу, без особых трат; итоги прежней таблицы старше 12 месяцев (1) в расчёт не идут\n',
    )
    expect(flat(monthReportText(input([august])))).toContain('30 000,00 ₽ — по 1 месяцу, без особых трат\n')
  })
})

describe('долги в отчёте (Р-31)', () => {
  const spent = [entry({ kind: 'expense', amount: 300000, date: '2026-09-12', categoryId: 'food' })]
  const none = { amount: 0, entries: 0, missing: [] }
  const moved = { came: none, went: none }

  it('возвраты и долги — своей строкой, нулевая сторона не пишется', () => {
    const debts = { cut: { amount: 0, entries: 0 }, owedToMe: 0, owedByMe: 0, broken: 0, mixed: 0, noSelf: false, missing: [] }
    const came = { amount: 100000, entries: 1, missing: [] }
    const one = flat(monthReportText(input(spent, { debts: { ...debts, moved: { came, went: none } } })))
    expect(one).toContain('- Возвраты и долги, не расход и не доход: пришло 1 000,00 ₽ по 1 операции\n')

    const went = { amount: 500000, entries: 2, missing: [{ currency: 'USD', date: '2026-09-03', count: 1 }] }
    const both = flat(monthReportText(input(spent, { debts: { ...debts, moved: { came, went } } })))
    expect(both).toContain('пришло 1 000,00 ₽ по 1 операции, ушло 5 000,00 ₽ по 2 операциям\n')
    expect(both).toContain('- В возвраты и долги не вошло 1: нет курса USD на 03.09.2026')
  })

  it('чужая доля названа суммой и числом операций', () => {
    const text = flat(
      monthReportText(
        input(spent, {
          debts: { cut: { amount: 200000, entries: 1 }, moved, owedToMe: 0, owedByMe: 0, broken: 0, mixed: 0, noSelf: false, missing: [] },
        }),
      ),
    )
    expect(text).toContain('- За компанию в расход не вошло: 2 000,00 ₽ по 1 операции')
  })

  it('за что платили другие — в основании расхода и своей строкой (Р-74)', () => {
    const data: MonthData = {
      entries: spent,
      currencies: [RUB],
      rates: [],
      base: 'RUB',
      friendShares: ['2026-09-12', '2026-09-13'].map((date) => ({
        id: date,
        kind: 'expense',
        paidByOther: true,
        date,
        money: { amount: 100000, currency: 'RUB' },
      })),
    }
    const text = flat(monthReportText(input(spent, { report: monthReport(data, '2026-09') })))
    expect(text).toContain('- Расход: 5 000,00 ₽ по 1 операции и 2 тратам, за которые платил другой — обычный 5 000,00 ₽')
    expect(text).toContain('- За вас платили другие: 2 000,00 ₽ по 2 тратам — в расходе, долг за них в «Долгах»\n')
    expect(flat(monthReportText(input(spent)))).not.toContain('За вас платили другие')
  })

  it('месяц записан итогом — доля не выдаётся за его расход (Р-90)', () => {
    const total = entry({ kind: 'expense', amount: 4500000, period: { from: '2026-09-01', to: '2026-09-30' } })
    const text = (entries: Entry[], shares: number) => {
      const data: MonthData = {
        entries,
        currencies: [RUB],
        rates: [],
        base: 'RUB',
        friendShares: Array.from({ length: shares }, (_, n) => ({
          id: `f-${n}`,
          kind: 'expense',
          paidByOther: true,
          date: '2026-09-12',
          money: { amount: 100000, currency: 'RUB' },
        })),
      }
      return flat(monthReportText(input(entries, { report: monthReport(data, '2026-09') })))
    }
    const one = text([total], 1)
    expect(one).toContain(
      '- Расход этого месяца записан периодом, а не операциями; ваша доля в 1 трате, за которую платил другой, — 1 000,00 ₽, она в «Долгах»\n',
    )
    expect(one).toContain('- За вас платили другие: 1 000,00 ₽ по 1 трате — долг за них в «Долгах»\n')
    expect(one).not.toContain('- Расход:')

    const none = text([total], 0)
    expect(none).toContain('- Расход этого месяца записан периодом, а не операциями\n')
    expect(none).not.toContain('по 0 операциям')

    const own = text([total, ...spent], 1)
    expect(own).toContain('- Расход: 4 000,00 ₽ по 1 операции и 1 трате, за которую платил другой')
    expect(own).toContain('— в расходе, долг за них в «Долгах»')
  })

  it('долг на конец месяца назван обеими сторонами', () => {
    const text = flat(
      monthReportText(
        input(spent, {
          debts: { cut: { amount: 0, entries: 0 }, moved, owedToMe: 700000, owedByMe: 100000, broken: 0, mixed: 0, noSelf: false, missing: [] },
        }),
      ),
    )
    expect(text).toContain('- Долги на конец месяца: вам должны 7 000,00 ₽, вы должны 1 000,00 ₽')
  })

  it('долгов нет — отчёт о них молчит, а не пишет нули', () => {
    const text = flat(
      monthReportText(
        input(spent, {
          debts: { cut: { amount: 0, entries: 0 }, moved, owedToMe: 0, owedByMe: 0, broken: 0, mixed: 0, noSelf: false, missing: [] },
        }),
      ),
    )
    expect(text).not.toContain('За компанию')
    expect(text).not.toContain('Возвраты и долги')
    expect(text).not.toContain('Долги на конец месяца')
  })

  it('долгам и чужим долям не хватило курса — строка на валюту и дату; всё с курсом — строки нет', () => {
    const debts = { cut: { amount: 0, entries: 0 }, moved, owedToMe: 0, owedByMe: 0, broken: 0, mixed: 0, noSelf: false }
    const missing = [
      { currency: 'USD', date: '2026-09-30', count: 2 },
      { currency: 'EUR', date: '2026-09-12', count: 1 },
    ]
    const text = monthReportText(input(spent, { debts: { ...debts, missing } }))
    const unknown = text.slice(text.indexOf('## Чего приложение не знает'))
    expect(unknown).toContain('- В «за компанию» и долги на конец месяца не вошло 2: нет курса USD на 30.09.2026\n')
    expect(unknown).toContain('- В «за компанию» и долги на конец месяца не вошло 1: нет курса EUR на 12.09.2026\n')
    expect(monthReportText(input(spent, { debts: { ...debts, missing: [] } }))).not.toContain('В «за компанию»')
  })

  it('связь, ведущая в никуда, попадает в «чего приложение не знает»', () => {
    const text = flat(
      monthReportText(
        input(spent, {
          debts: { cut: { amount: 0, entries: 0 }, moved, owedToMe: 0, owedByMe: 0, broken: 2, mixed: 0, noSelf: false, missing: [] },
        }),
      ),
    )
    expect(text).toContain('## Чего приложение не знает')
    expect(text).toContain('- 2 операции связаны с тратой или долгом, которых больше нет')
  })

  it('без пометки «это я» отчёт говорит, что доли не считались', () => {
    const text = flat(
      monthReportText(
        input(spent, {
          debts: { cut: { amount: 0, entries: 0 }, moved, owedToMe: 0, owedByMe: 0, broken: 0, mixed: 0, noSelf: true, missing: [] },
        }),
      ),
    )
    expect(text).toContain('- Доли за компанию не посчитаны: среди людей нет пометки «это я»')
  })
})
