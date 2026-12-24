import { describe, expect, it } from 'vitest'
import { SYNCED_STORES, type Account, type Category, type Currency, type Entry } from '../app/model.ts'
import { ASK_SPANS, askPeriod, askSpans } from '../shared/core/ask.ts'
import { formatPeriod } from '../shared/core/dates.ts'
import { ASK_REPORT_PROMPT } from '../modules/ledger/report.ts'
import { markdownExport, type Data } from '../registry.ts'
import { ASK_QUESTIONS, ASK_UNKNOWN, askMarkdown } from './ask.ts'
/** Счета, суммы и описания выдуманы: код публичный (CLAUDE.md, «Личные данные»). */
const AT = '2026-09-20T10:00:00.000Z'
const DAY = '2026-09-20'

const RUB: Currency = { id: 'c', updatedAt: AT, code: 'RUB', name: 'Рубль', decimals: 2, order: 0 }
const BANK: Account = { id: 'acc', updatedAt: AT, name: 'Синий банк', currency: 'RUB', kind: 'savings', order: 0 }
const FOOD: Category = { id: 'cat', updatedAt: AT, name: 'Продукты', side: 'expense', order: 0 }

function entry(fields: Partial<Entry>): Entry {
  return {
    id: 'e',
    updatedAt: AT,
    kind: 'expense',
    accountId: BANK.id,
    money: { amount: 34990, currency: 'RUB' },
    date: DAY,
    categoryId: FOOD.id,
    ...fields,
  }
}

function data(entries: Entry[]): Data {
  const all = {} as Record<string, unknown[]>
  for (const store of SYNCED_STORES) all[store] = []
  Object.assign(all, { entries, accounts: [BANK], categories: [FOOD], currencies: [RUB] })
  return all as unknown as Data
}

describe('данные «Спросить ИИ»', () => {
  const week = askPeriod('week', DAY)

  it('за 7 дней — только операции дней периода, период назван в шапке', () => {
    const text = askMarkdown(
      data([entry({ id: 'in', date: '2026-09-14' }), entry({ id: 'out', date: '2026-09-13' })]),
      DAY,
      week,
    )
    expect(text).toContain(`Период: ${formatPeriod(week)}.`)
    expect(text).toContain('14.09')
    expect(text).not.toContain('13.09')
  })

  it('итог за период, конец которого в периоде, — входит', () => {
    const total = entry({ date: undefined, categoryId: undefined, period: { from: '2026-08-01', to: '2026-09-15' } })
    const text = askMarkdown(data([total]), DAY, week)
    expect(text).toContain('15.09')
    expect(text).toContain('итог за')
  })

  it('пусто — «Записей нет»', () => {
    expect(askMarkdown(data([entry({ date: '2026-08-01' })]), DAY, week)).toContain('_Записей нет._')
  })

  it('за операциями — динамика и капитал (Р-80)', () => {
    const text = askMarkdown(data([entry({})]), DAY, week)
    const at = ['## Учёт', '\n\n## Динамика по месяцам', '\n\n## Капитал'].map((each) => text.indexOf(each))
    expect(at.every((each) => each >= 0)).toBe(true)
    expect(at).toEqual([...at].sort((a, b) => a - b))
  })

  it('«Выгрузка для чтения» — прежняя: новых разделов в ней нет', () => {
    const text = markdownExport(data([entry({})]), DAY, null)
    expect(text).not.toContain('Динамика по месяцам')
    expect(text).not.toContain('## Капитал')
  })

  it('пустая база — текст собирается', () => {
    const empty = { ...data([]), accounts: [], categories: [], currencies: [] }
    const text = askMarkdown(empty, DAY, week)
    expect(text).toContain('Месяцев с записями нет.')
    expect(text).toContain('Снимков капитала нет.')
  })
})

describe('оговорка «чего приложение не знает»', () => {
  it('долги и капитал — итогами, а не «не входят»; «Не объяснено» — не обязательно пропажа', () => {
    expect(ASK_UNKNOWN).not.toContain('не входят')
    expect(ASK_UNKNOWN).toContain('долги и капитал — только итогами')
    expect(ASK_UNKNOWN).toContain('не обязательно пропажа')
  })
})

describe('вопросы «Спросить ИИ»', () => {
  it('три, id разные', () => {
    expect(ASK_QUESTIONS).toHaveLength(3)
    expect(new Set(ASK_QUESTIONS.map((each) => each.id)).size).toBe(3)
  })

  it('срок у каждого свой: квартал — где ищут повторы, месяц — у остальных (Р-85)', () => {
    expect(Object.fromEntries(ASK_QUESTIONS.map((each) => [each.label, each.span]))).toEqual({
      'Что улучшить': 'month',
      'Куда уходят деньги': 'quarter',
      'Почему изменился капитал': 'month',
    })
  })

  it('«Всё время» не просит ни один — на экране его нет (Р-85)', () => {
    expect(ASK_QUESTIONS.some((each) => each.span === 'all')).toBe(false)
    expect(askSpans(ASK_QUESTIONS)).toEqual(ASK_SPANS)
  })

  it('«Почему изменился капитал» — по раскладке, без пересчёта, с большой строки', () => {
    const question = ASK_QUESTIONS[2]
    expect(question?.label).toBe('Почему изменился капитал')
    for (const part of ['с самой большой строки', 'Ничего не пересчитывай', 'что мне проверить']) {
      expect(question?.text).toContain(part)
    }
  })

  it('«Что улучшить» — вопрос отчёта, переложенный на период', () => {
    expect(ASK_QUESTIONS[0]?.text).toBe(ASK_REPORT_PROMPT)
    expect(ASK_REPORT_PROMPT).toContain('В чём ты сомневаешься')
    expect(ASK_REPORT_PROMPT).toContain('Чего приложение не знает')
  })
})
