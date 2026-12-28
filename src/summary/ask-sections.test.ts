import { describe, expect, it } from 'vitest'
import {
  SYNCED_STORES,
  type Account,
  type Balance,
  type Currency,
  type Entry,
  type Note,
  type Person,
  type Rate,
} from '../app/model.ts'
import { monthReport, observations, usualMonth } from '../modules/ledger/month.ts'
import { monthRecorded } from '../modules/ledger/entries.ts'
import { demo } from '../screens/demo.ts'
import { addMonths, monthOf } from '../shared/core/dates.ts'
import { askSections, CAPITAL_POINTS, DYNAMICS_MONTHS, dynamicsOf, type AskRecords } from './ask-sections.ts'
import { monthData } from './month-data.ts'

/** Счета, люди и суммы выдуманы (CLAUDE.md, «Личные данные»). */
const AT = '2026-12-15T10:00:00.000Z'
const DAY = '2026-12-15'
const PERIOD = { from: '2026-12-09', to: DAY }

const RUB: Currency = { id: 'c1', updatedAt: AT, code: 'RUB', name: 'Рубль', decimals: 2, order: 0 }
const USD: Currency = { id: 'c2', updatedAt: AT, code: 'USD', name: 'Доллар', decimals: 2, order: 1 }
const BANK: Account = { id: 'bank', updatedAt: AT, name: 'Синий банк', currency: 'RUB', kind: 'savings', order: 0 }
const DOLLARS: Account = { id: 'usd', updatedAt: AT, name: 'Доллары', currency: 'USD', kind: 'savings', order: 1 }

let seq = 0
const entry = (kind: Entry['kind'], major: number, date: string, over: Partial<Entry> = {}): Entry => ({
  id: `e-${++seq}`,
  updatedAt: AT,
  kind,
  accountId: BANK.id,
  money: { amount: major * 100, currency: 'RUB' },
  date,
  ...over,
})
const dollars = (kind: Entry['kind'], major: number, date: string) =>
  entry(kind, major, date, { accountId: DOLLARS.id, money: { amount: major * 100, currency: 'USD' } })
const balance = (of: Account, date: string, major: number): Balance => ({
  id: `b-${++seq}`,
  updatedAt: AT,
  accountId: of.id,
  date,
  amount: major * 100,
})
const rate = (date: string, value: number): Rate => ({
  id: `r-${++seq}`,
  updatedAt: AT,
  date,
  from: 'USD',
  to: 'RUB',
  rate: value,
  source: 'manual',
})

function records(over: Partial<AskRecords> = {}): AskRecords {
  const all = Object.fromEntries(SYNCED_STORES.map((store) => [store, []])) as unknown as AskRecords
  return { ...all, currencies: [RUB, USD], accounts: [BANK, DOLLARS], ...over }
}

/** Текст разделов с обычными пробелами. */
const text = (over: Partial<AskRecords> = {}, period = PERIOD, day = DAY) =>
  askSections(records(over), day, period).replace(/[  ]/g, ' ')
const lineOf = (whole: string, start: string) => whole.split('\n').find((each) => each.startsWith(start)) ?? ''

describe('«Динамика по месяцам»', () => {
  it('доход, расход, особый и отложено; идущий месяц подписан днём', () => {
    const whole = text({
      entries: [
        entry('income', 1000, '2026-11-05'),
        entry('expense', 600, '2026-11-06'),
        entry('expense', 100, '2026-11-07', { special: true }),
        entry('income', 500, '2026-12-05'),
        entry('expense', 200, '2026-12-06'),
      ],
    })
    expect(lineOf(whole, '| ноябрь 2026')).toContain('| 1 000,00 ₽ | 700,00 ₽ | 100,00 ₽ | 300,00 ₽ (30% дохода) |')
    expect(lineOf(whole, '| декабрь 2026')).toContain('| 500,00 ₽ | 200,00 ₽ | 0,00 ₽ | 300,00 ₽ (60% дохода) | ещё идёт, по 15.12;')
    expect(whole).toContain('Обычный месяц: расход 600,00 ₽ — по 1 месяцу, без особых трат.')
  })

  it('выписка отстала — идущий месяц подписан её днём', () => {
    const whole = text({
      accounts: [{ ...BANK, loadedThrough: '2026-12-10' }, DOLLARS],
      entries: [entry('expense', 200, '2026-12-06')],
    })
    expect(lineOf(whole, '| декабрь 2026')).toContain('ещё идёт, по 10.12')
  })

  it('дохода нет — «доход не внесён», а не ноль, и отложенного тоже нет', () => {
    const line = lineOf(text({ entries: [entry('expense', 700, '2026-11-06')] }), '| ноябрь 2026')
    expect(line).toContain('| доход не внесён | 700,00 ₽ | 0,00 ₽ | не посчитано |')
  })

  it('чему не хватило курса — названо; доход без курса не «не внесён»', () => {
    const line = lineOf(
      text({ entries: [dollars('income', 50, '2026-11-05'), dollars('expense', 5, '2026-11-06')] }),
      '| ноябрь 2026',
    )
    expect(line).toContain('доход не посчитан: нет курса')
    expect(line).toContain('не вошло без курса: USD — 2')
  })

  it('месяц записан итогом за период — так и сказано', () => {
    const total = entry('expense', 900, '', { date: undefined, period: { from: '2026-11-01', to: '2026-11-30' } })
    const line = lineOf(text({ entries: [total, entry('income', 1000, '2026-11-05')] }), '| ноябрь 2026')
    expect(line).toContain('| 1 000,00 ₽ | записан итогом за период |')
    expect(line).toContain('| не посчитано |')
  })

  it('записан итогом, а платил друг — доля в примечании, а не вместо расхода (Р-90)', () => {
    const base = { updatedAt: AT }
    const people: Person[] = [
      { ...base, id: 'me', name: 'Я', self: true },
      { ...base, id: 'friend', name: 'Боря' },
    ]
    const personIds = ['me', 'friend']
    const total = entry('expense', 45000, '', { date: undefined, period: { from: '2026-11-01', to: '2026-11-30' } })
    const november = (...own: Entry[]) =>
      lineOf(
        text({
          entries: [total, ...own],
          people,
          rooms: [{ ...base, id: 'room', name: 'Ужины', currency: 'RUB', personIds }],
          roomEvents: [{ ...base, id: 'event', roomId: 'room', name: 'Ужин', date: '2026-11-12', personIds }],
          roomSpends: [
            {
              ...base,
              id: 'dinner',
              eventId: 'event',
              date: '2026-11-12',
              title: 'Ужин',
              payerId: 'friend',
              amount: 200000,
              split: personIds.map((personId) => ({ personId })),
            },
          ],
        }),
        '| ноябрь 2026',
      )
    const line = november()
    expect(line).toContain('| записан итогом за период | записан итогом за период | не посчитано |')
    expect(line).toContain('ваша доля в 1 трате, за которую платил другой, — 1 000,00 ₽, она в «Долгах»')
    expect(line).not.toContain('расход — по')

    const own = november(entry('expense', 500, '2026-11-06'))
    expect(own).toContain('| 1 500,00 ₽ | 0,00 ₽ | не посчитано |')
    expect(own).toContain('расход — по 1 операции и 1 трате, за которую платил другой')

    const abroad = november(dollars('expense', 5, '2026-11-06'))
    expect(abroad).toContain('| 1 000,00 ₽ | 0,00 ₽ | не посчитано |')
    expect(abroad).toContain('не вошло без курса: USD — 1')
  })

  it('месяцы без записей пропущены, показаны последние — не больше предела', () => {
    const months = Array.from({ length: DYNAMICS_MONTHS + 4 }, (_, back) => addMonths('2026-12', -back)).filter(
      (each) => each !== '2026-08',
    )
    const { months: shown } = dynamicsOf(records({ entries: months.map((each) => entry('expense', 10, `${each}-03`)) }), DAY, 'RUB')
    expect(shown).toHaveLength(DYNAMICS_MONTHS)
    expect(shown.at(-1)?.report.month).toBe('2026-12')
    expect(shown.some((each) => each.report.month === '2026-08')).toBe(false)
    expect(shown[0]?.report.month).toBe('2025-12')
  })

  it('старые итоги прежней таблицы: рядом с числом — сколько, без числа — причина (Р-92)', () => {
    const old = entry('expense', 900, '', { date: undefined, period: { from: '2025-10-01', to: '2025-10-30' } })
    const alone = lineOf(text({ entries: [old] }), 'Обычного месяца нет.')
    expect(alone).toContain('последний итог прежней таблицы кончился 30.10.2025 — раньше чем за 12 месяцев.')

    const usual = lineOf(text({ entries: [old, entry('expense', 600, '2026-11-06')] }), 'Обычный месяц:')
    expect(usual).toBe(
      'Обычный месяц: расход 600,00 ₽ — по 1 месяцу, без особых трат; итоги прежней таблицы старше 12 месяцев (1) в расчёт не идут.',
    )
  })

  describe('месяц «не учитываю» (Р-109)', () => {
    const off = (month: string, reason = 'выписок не будет'): Note => ({
      id: `off-${month}`,
      updatedAt: AT,
      about: 'month',
      date: `${month}-01`,
      text: reason,
    })
    const entries = [entry('expense', 600, '2026-09-06'), entry('income', 50, '2026-11-05'), entry('expense', 10, '2026-11-06')]

    it('строка — «не учитывается» с причиной и записанным, чисел в колонках нет; в обычный не идёт', () => {
      const whole = text({ entries, notes: [off('2026-11', 'банк | закрыт'), off('2026-10')] })
      expect(lineOf(whole, '| ноябрь 2026')).toBe(
        '| ноябрь 2026 | не учитывается | не учитывается | не учитывается | не учитывается | ' +
          'банк / закрыт; записано дохода 50,00 ₽ — по 1 операции; записано расхода 10,00 ₽ — по 1 операции |',
      )
      // Октябрь пуст: без отметки его строки нет, с отметкой он назван — и без нулей.
      expect(lineOf(whole, '| октябрь 2026')).toContain('| не учитывается | выписок не будет |')
      expect(lineOf(whole, '| октябрь 2026')).not.toContain('0,00')
      expect(lineOf(whole, 'Обычный месяц:')).toBe(
        'Обычный месяц: расход 600,00 ₽ — по 1 месяцу, без особых трат; ' +
          'не учитываются: октябрь 2026 (выписок не будет), ноябрь 2026 (банк | закрыт).',
      )
    })

    it('других месяцев нет — причина словами; без отметок о них ни слова', () => {
      const whole = text({ entries: entries.slice(1), notes: [off('2026-11')] })
      expect(lineOf(whole, 'Обычного месяца нет.')).toContain('учитываемых записей нет (не учитывается: ноябрь 2026)')
      expect(text({ entries })).not.toContain('не учитыва')
    })

    it('раздел «Капитал» с отметкой и без — слово в слово', () => {
      const balances = [balance(BANK, '2026-10-31', 1000), balance(BANK, '2026-12-14', 750)]
      const capital = (notes: Note[]) => text({ balances, entries, notes }).split('## Капитал')[1]
      expect(capital([off('2026-11')])).toBe(capital([]))
    })
  })

  it('обычного месяца нет из-за курса — так и сказано', () => {
    expect(lineOf(text({ entries: [dollars('expense', 5, '2026-11-06')] }), 'Обычного месяца нет.')).toBe(
      'Обычного месяца нет. Считать не по чему: у прошлых записей нет курса к валюте итогов.',
    )
  })

  it('числа — те же, что у «Месяца» на тех же данных: доли, особые, курсы', () => {
    for (const day of ['2026-10-12', '2026-12-01']) {
      const data = demo(day)
      const screen = monthData({ ...data, base: 'RUB', debts: data })
      const through = monthRecorded(data.accounts).recorded?.day ?? null
      const { months, usual } = dynamicsOf(data, day, 'RUB')
      expect(months).toHaveLength(4)
      for (const { report } of months) expect(report).toEqual(monthReport(screen, report.month, day, through))
      const seen = observations(screen, monthOf(day))
      expect(usual).toEqual(usualMonth(seen.list, seen.missing))
      expect(usual?.months).toBe(3)
    }
  })
})

describe('«Капитал»', () => {
  const balances = [
    balance(BANK, '2026-11-30', 1000),
    balance(BANK, '2026-12-14', 750),
    balance(DOLLARS, '2026-11-30', 10),
    balance(DOLLARS, '2026-12-14', 10),
  ]
  const rates = [rate('2026-11-30', 90), rate('2026-12-14', 100)]
  const entries = [entry('income', 100, '2026-12-05'), entry('expense', 300, '2026-12-06')]

  it('раскладка: даты снимков, изменение, строки с основанием и сумма', () => {
    const whole = text({ balances, rates, entries })
    expect(whole).toContain('- 30.11.2026: 1 900,00 ₽')
    expect(whole).toContain('- 14.12.2026: 1 750,00 ₽')
    expect(whole).toContain('С 30.11.2026 по 14.12.2026: было 1 900,00 ₽, стало 1 750,00 ₽, изменение −150,00 ₽.')
    expect(whole).toContain('срок раскладки начинается раньше периода')
    expect(lineOf(whole, '- Курс и цена валют')).toBe(
      '- Курс и цена валют, USD: +100,00 ₽ — остаток 10,00 $ на 30.11.2026, курс 90 → 100 RUB за USD',
    )
    expect(lineOf(whole, '- Свои деньги')).toContain('−200,00 ₽ — пришло 100,00 ₽, ушло 300,00 ₽ по 2 записям')
    expect(lineOf(whole, '- Не объяснено записями')).toContain('−50,00 ₽')
    expect(whole).toContain('Сумма строк — −150,00 ₽')
    expect(whole).not.toContain('- Долги:')
  })

  it('сверка — словами «Сверки с записями»', () => {
    const whole = text({ balances, rates, entries })
    expect(lineOf(whole, '- «Синий банк», 30.11.2026 → 14.12.2026')).toContain('разница 50,00 ₽: прошло мимо записей')
    expect(lineOf(whole, '- «Доллары», 30.11.2026 → 14.12.2026')).toContain('сходится с записями')
  })

  it('старый снимок назван вместе с записями, которые ещё не вошли', () => {
    const whole = text({ balances: balances.slice(0, 3), rates, entries: [...entries, dollars('expense', 1, '2026-12-03')] })
    expect(whole).toContain('- «Доллары» — снимок от 30.11.2026: записи после него в капитал ещё не вошли (1)')
  })

  it('счёт без курса назван и в точках, и в оговорках', () => {
    const whole = text({ balances, rates: [], entries })
    expect(whole).toContain('- 14.12.2026: 750,00 ₽ — вне итога без курса: 1')
    expect(whole).toContain('«Доллары» — нет курса USD на 30.11.2026 и 14.12.2026: по строкам не разложен')
  })

  it('снимков нет; снимок один — точка есть, а сравнить не с чем', () => {
    expect(text({ entries })).toContain('Снимков капитала нет.')
    const one = text({ balances: [balance(BANK, '2026-12-14', 750)], entries })
    expect(one).toContain('- 14.12.2026: 750,00 ₽')
    expect(one).toContain('Снимок один — сравнить не с чем.')
  })

  it('точки — за последний год и не больше предела; снимки только старше — последний', () => {
    const many = Array.from({ length: 20 }, (_, n) => balance(BANK, `2026-11-${String(n + 1).padStart(2, '0')}`, n + 1))
    const points = (whole: string) => whole.split('\n').filter((each) => /^- \d\d\.\d\d\.\d{4}: /.test(each))
    expect(points(text({ balances: many }))).toHaveLength(CAPITAL_POINTS)
    const old = [balance(BANK, '2025-10-01', 5), balance(BANK, '2025-12-14', 6), balance(BANK, '2025-12-15', 7)]
    expect(points(text({ balances: old }))).toEqual(['- 15.12.2025: 7,00 ₽'])
    expect(points(text({ balances: old.slice(0, 2) }))).toEqual(['- 14.12.2025: 6,00 ₽'])
  })

  it('удалённое не считается', () => {
    const gone = [...balances, { ...balance(BANK, '2026-12-15', 5), deleted: true }]
    expect(text({ balances: gone, rates, entries })).toContain('С 30.11.2026 по 14.12.2026')
  })
})

describe('оба раздела', () => {
  it('пустая база — текст собирается', () => {
    const whole = askSections(records({ currencies: [], accounts: [] }), DAY, PERIOD)
    expect(whole).toContain('## Динамика по месяцам\n\nМесяцев с записями нет.')
    expect(whole).toContain('## Капитал\n\nСнимков капитала нет.')
  })

  it('имён людей нет, хотя долги есть', () => {
    const data = demo(DAY)
    const names = data.people.filter((each: Person) => !each.self).map((each) => each.name)
    const whole = askSections(data, DAY, PERIOD)
    expect(whole).toContain('- Долги: ')
    for (const name of names) expect(whole).not.toContain(name)
  })
})
