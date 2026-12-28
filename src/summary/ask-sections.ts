/**
 * Разделы «Спросить ИИ» сверх операций: «Динамика по месяцам» и «Капитал»
 * (Р-80). Считает приложение, ИИ объясняет: числа приходят в текст готовыми.
 *
 * Второго расчёта здесь нет: месяц — `monthReport` на тех же данных, что
 * у экрана, капитал — `capitalSeries`, раскладка — `capitalChange`, сверка —
 * `lastChecks`. Этот файл только выбирает и пишет словами.
 *
 * Имён людей из «Долгов» в разделах нет: долги — одним числом. Причина отметки
 * «не учитываю» идёт как написана (Р-109): заметки операций в тексте уже есть.
 */

import type { Account, StoreRecord } from '../app/model.ts'
import { capitalDates } from '../modules/capital/capital.ts'
import { entriesOfMonth, monthRecorded, pausedIn } from '../modules/ledger/entries.ts'
import {
  basisWords,
  droppedWords,
  isEmptySum,
  monthReport,
  noUsualWords,
  observations,
  ownsMonth,
  provisional,
  savingsRate,
  sharesApart,
  usualMonth,
  type Dropped,
  type Missing,
  type MonthData,
  type MonthReport,
  type Sum,
  type Usual,
} from '../modules/ledger/month.ts'
import { offReasons, skippedWords } from '../modules/ledger/month-off.ts'
import { rareIds } from '../modules/ledger/need.ts'
import { baseCurrencyOf, readProfile } from '../modules/ledger/profile.ts'
import { findCurrency, formatMoney } from '../modules/money/money.ts'
import { addMonths, formatDate, formatMonth, formatPeriod, monthOf, plural, type Period } from '../shared/core/dates.ts'
import { answerText, lastChecks } from './account-check.ts'
import { capitalChange, comparedDates, type CapitalChange, type ChangeRow } from './capital-change.ts'
import { capitalSeries, type FullData } from './capital.ts'
import { monthData } from './month-data.ts'

/** Сколько последних месяцев с записями в «Динамике». */
export const DYNAMICS_MONTHS = 12

/** Сколько точек капитала — год помесячных снимков вместе с обоими концами. */
export const CAPITAL_POINTS = 13

/** Записи базы по хранилищам — слепок целиком, как его отдаёт `db`. */
export type AskRecords = { readonly [S in keyof StoreRecord]: readonly StoreRecord[S][] }

type Show = (amount: number) => string

const live = <T extends { deleted?: boolean }>(list: readonly T[]): T[] => list.filter((each) => !each.deleted)

/** Без надгробий: слепок несёт и их, а расчёты экранов получают живое. */
function alive(data: AskRecords): AskRecords {
  const entries = Object.entries(data).map(([store, list]) => [store, live(list as readonly { deleted?: boolean }[])])
  return Object.fromEntries(entries) as unknown as AskRecords
}

const showIn = (data: AskRecords, currency: string): Show => (amount) =>
  formatMoney({ amount, currency }, findCurrency(data.currencies, currency))

/** «+1 200 ₽», «−300 ₽»: знак — часть ответа. */
function signed(amount: number, show: Show): string {
  if (amount === 0) return show(0)
  return `${amount > 0 ? '+' : '−'}${show(Math.abs(amount))}`
}

/** Оба раздела подряд. `period` — выбранный период, `day` — сегодня. */
export function askSections(records: AskRecords, day: string, period: Period): string {
  const data = alive(records)
  return `${dynamicsText(data, day)}\n\n${capitalText(data, day, period)}\n`
}

const NO_CURRENCY = 'Валют не заведено — считать не в чем.'

// ─── Динамика по месяцам ───────────────────────────────────────────────────

/** Месяц в динамике: отчёт экрана «Месяц» и оговорки к нему. */
export type MonthLine = {
  report: MonthReport
  marks: string[]
  /** Причина отметки «не учитываю», бывает пустой (Р-109). Нет поля — месяц учитывается. */
  off?: string
}

export type Dynamics = {
  /** От давнего к нынешнему. */
  months: MonthLine[]
  usual: Usual | null
  /** Сколько редких платежей вынесено из обычного месяца (Р-27). */
  excluded: number
  /** Чему в обычном месяце не хватило курса — и тогда, когда самого месяца нет. */
  usualMissing: Missing[]
  /** Итоги прежней таблицы, не вошедшие в обычный месяц по давности (Р-92). */
  dropped: Dropped
  /** Месяцы «не учитываю», которых нет в обычном месяце (Р-109). */
  off: string[]
}

/** Месяц записан: в нём есть операции — или расход записан итогом за период. */
export function recordedMonth(entries: MonthData['entries'], month: string): boolean {
  const { operations, periods } = entriesOfMonth(entries, month)
  return operations.length > 0 || ownsMonth(periods, month)
}

/** Последние месяцы с записями, позже нынешнего — нет. Отмеченный «не учитываю» — и без записей: он назван. */
function lastMonths({ entries, off }: MonthData, now: string): string[] {
  const first = entries
    .map((each) => monthOf(each.date ?? each.period?.from ?? `${now}-01`))
    .reduce((least, each) => (each < least ? each : least), now)

  const found: string[] = []
  for (let month = now; month >= first && found.length < DYNAMICS_MONTHS; month = addMonths(month, -1)) {
    if (off?.has(month) || recordedMonth(entries, month)) found.unshift(month)
  }
  return found
}

/** Числа динамики — те же вызовы, что у экрана «Месяц». */
export function dynamicsOf(records: AskRecords, day: string, base: string): Dynamics {
  const data = monthData({
    entries: records.entries,
    currencies: records.currencies,
    rates: records.rates,
    base,
    debts: records,
    receipts: records.receipts,
    specials: records.specials,
    notes: records.notes,
  })
  const now = monthOf(day)
  const { recorded, paused } = monthRecorded(records.accounts)
  const through = recorded?.day ?? null

  const months = lastMonths(data, now).map((month): MonthLine => {
    const report = monthReport(data, month, day, through)
    const marks: string[] = []
    // Срока и пауз у неучтённого нет: он весь записан не до конца (Р-109).
    const off = data.off?.get(month)
    if (off !== undefined) return { report, marks, off }
    const until = through !== null && through < day ? through : day
    if (report.running?.going) marks.push(`ещё идёт, по ${shortDate(until, month)}`)
    else if (report.running) marks.push(`записан не до конца, по ${shortDate(until, month)}`)
    marks.push(...provisional(null, null, pausedIn(paused, month)))
    return { report, marks }
  })

  const without = rareIds({ ...data, recurring: records.recurring, categories: records.categories }, now)
  const seen = observations(data, now, { without })
  return {
    months,
    usual: usualMonth(seen.list, seen.missing),
    excluded: seen.excluded,
    usualMissing: seen.missing,
    dropped: seen.dropped,
    off: seen.off,
  }
}

/** «15.12», а другого года, чем месяц, — «30.11.2025». */
function shortDate(date: string, month: string): string {
  const full = formatDate(date)
  return date.slice(0, 4) === month.slice(0, 4) ? full.slice(0, 5) : full
}

function dynamicsText(data: AskRecords, day: string): string {
  const head = ['## Динамика по месяцам', '']
  if (data.entries.length === 0) return [...head, 'Месяцев с записями нет.'].join('\n')
  const base = baseCurrencyOf(readProfile(data.profile), data.currencies)
  if ('pick' in base) return [...head, NO_CURRENCY].join('\n')

  const show = showIn(data, base.code)
  const { months, usual, excluded, usualMissing, dropped, off } = dynamicsOf(data, day, base.code)
  if (months.length === 0) return [...head, 'Месяцев с записями нет.'].join('\n')

  head.push(
    `Суммы — в ${base.code}, числа — как на экране «Месяц»: своя доля в тратах за компанию, другая валюта — по курсу` +
      ' на день операции, переводы между своими счетами не считаются. Отложено — доход минус весь расход, вместе с особым.' +
      (months.some((each) => each.off !== undefined)
        ? ' Месяц «не учитывается» отметил сам человек: записано в нём не всё, и сравнивать с ним нельзя.'
        : ''),
    '',
    '| Месяц | Доход | Расход | Из него особый | Отложено | Основание и оговорки |',
    '|---|---|---|---|---|---|',
    ...months.map((each) => monthRow(each, show)),
    '',
  )
  head.push(
    usual === null
      ? `Обычного месяца нет. ${noUsualWords(usualMissing, dropped, off)}`
      : usualText(usual, excluded, dropped, skippedWords(off, { reasons: offReasons(data.notes) }), show),
  )
  return head.join('\n').trimEnd()
}

/** Почему дохода месяца нет: не внесён — или внесён, но пересчитать не по чему. */
export function noIncomeWords(income: Sum): string {
  return income.missing.length > 0 ? 'доход не посчитан: нет курса' : 'доход не внесён'
}

/** Строка неучтённого месяца: чисел в колонках нет, записанное — в примечании (Р-109). */
function offRow({ income, expense, month }: MonthReport, reason: string, show: Show): string {
  const notes = [
    // Черта в причине разорвала бы строку таблицы.
    ...(reason === '' ? [] : [reason.replaceAll('|', '/')]),
    ...(isEmptySum(income) ? [] : [`записано дохода ${show(income.amount)} — по ${basisWords(income)}`]),
    ...(isEmptySum(expense) ? [] : [`записано расхода ${show(expense.amount)} — по ${basisWords(expense)}`]),
    ...lackWords([...income.missing, ...expense.missing]),
  ]
  return `| ${[formatMonth(month), ...Array<string>(4).fill('не учитывается'), notes.join('; ')].join(' | ')} |`
}

function monthRow({ report, marks, off }: MonthLine, show: Show): string {
  if (off !== undefined) return offRow(report, off, show)
  const { income, expense, specialExpense } = report
  const covered = report.savedProblem === 'covered'
  const noIncome = noIncomeWords(income)
  // Одна доля в чужой трате — не расход месяца, записанного итогом (Р-90).
  const spent = (sum: Sum) => (report.byPeriod ? 'записан итогом за период' : show(sum.amount))
  const apart = report.byPeriod ? sharesApart(expense, show) : null

  const notes = [
    ...marks,
    ...(income.entries > 0 ? [`доход — по ${basisWords(income)}`] : []),
    ...(isEmptySum(expense) || report.byPeriod ? [] : [`расход — по ${basisWords(expense)}`]),
    ...(covered ? ['расход месяца записан итогом за период, помесячно он неизвестен'] : []),
    ...(apart === null ? [] : [apart]),
    ...lackWords([...income.missing, ...expense.missing]),
  ]
  const cells = [
    formatMonth(report.month),
    income.entries === 0 ? noIncome : show(income.amount),
    spent(expense),
    spent(specialExpense),
    report.saved === null ? 'не посчитано' : `${show(report.saved)}${rateText(report)}`,
    notes.join('; '),
  ]
  return `| ${cells.join(' | ')} |`
}

/** Доля дохода — как на экране: за пределом (Р-23) она не читается, хватает суммы. */
function rateText(report: MonthReport): string {
  const rate = savingsRate(report)
  return rate.kind === 'share' ? ` (${Math.round(rate.share * 100)}% дохода)` : ''
}

/** «не вошло без курса: USD — 3». Дат не называет: их может быть по одной на операцию. */
function lackWords(missing: readonly Missing[]): string[] {
  const counts = new Map<string, number>()
  for (const each of missing) counts.set(each.currency, (counts.get(each.currency) ?? 0) + each.count)
  if (counts.size === 0) return []
  return [`не вошло без курса: ${[...counts].map(([currency, count]) => `${currency} — ${count}`).join(', ')}`]
}

function usualText(usual: Usual, excluded: number, dropped: Dropped, skipped: string | null, show: Show): string {
  const basis: string[] = []
  if (usual.months > 0) basis.push(`${usual.months} ${plural(usual.months, ['месяцу', 'месяцам', 'месяцам'])}`)
  if (usual.periods > 0) {
    basis.push(`${usual.periods} ${plural(usual.periods, ['периоду', 'периодам', 'периодам'])} прежней таблицы`)
  }
  const old = droppedWords(usual, dropped)
  const notes = [
    ...(skipped === null ? [] : [skipped]),
    ...(old === null ? [] : [old]),
    ...(excluded > 0
      ? [`вынесено ${excluded} ${plural(excluded, ['платёж', 'платежа', 'платежей'])} по редким регулярным`]
      : []),
    ...lackWords(usual.missing),
  ]
  return `Обычный месяц: расход ${show(usual.monthly)} — по ${basis.join(' и ')}, без особых трат${notes.map((each) => `; ${each}`).join('')}.`
}

// ─── Капитал ───────────────────────────────────────────────────────────────

function capitalText(data: AskRecords, day: string, period: Period): string {
  const head = ['## Капитал', '']
  if (capitalDates(data).length === 0) return [...head, 'Снимков капитала нет.'].join('\n')
  const base = baseCurrencyOf(readProfile(data.profile), data.currencies)
  if ('pick' in base) return [...head, NO_CURRENCY].join('\n')

  const show = showIn(data, base.code)
  const full: FullData = {
    accounts: data.accounts,
    balances: data.balances,
    rates: data.rates,
    currencies: data.currencies,
    base: base.code,
    debts: data,
  }
  const series = capitalSeries(full)
  const yearAgo = `${Number(day.slice(0, 4)) - 1}${day.slice(4)}`
  const recent = series.filter((each) => each.date >= yearAgo).slice(-CAPITAL_POINTS)
  const points = recent.length > 0 ? recent : series.slice(-1)

  head.push(
    `Суммы — в ${base.code}, по курсу на дату снимка: сбережения и вложения минус отложенный платёж,` +
      ' плюс «мне должны», минус «я должен».',
    '',
    '### Итог по датам снимков',
    '',
    ...points.map((each) => {
      const lack = each.missing > 0 ? ` — вне итога без курса: ${each.missing}` : ''
      return `- ${formatDate(each.date)}: ${show(each.net)}${lack}`
    }),
    '',
    '### Почему изменился',
    '',
  )

  const dates = comparedDates(series.map((each) => each.date), period.from)
  if (dates === null) head.push('Снимок один — сравнить не с чем.')
  else {
    const change = capitalChange(full, data.entries, dates.from, dates.to)
    head.push(...changeLines(change, period, { base: base.code, show, own: (currency) => showIn(data, currency) }))
  }

  head.push('', '### Сверка счетов', '', ...checkLines(data))
  return head.join('\n')
}

/** Почему даты раскладки — не выбранный период. Совпали — говорить не о чем. */
function datesNote({ from, to }: CapitalChange, period: Period): string {
  if (from.date === period.from && to.date === period.to) return ''
  const why =
    to.date <= period.from
      ? 'за период новых снимков нет, взяты два последних'
      : from.date > period.from
        ? 'снимка к началу периода нет, взяты два последних'
        : from.date < period.from
          ? 'срок раскладки начинается раньше периода'
          : 'последний снимок раньше конца периода'
  return ` Это даты снимков, а не выбранный период (${formatPeriod(period)}): ${why}.`
}

/** Как писать суммы: `show` — в базовой валюте, `own` — в названной. */
type Shown = { base: string; show: Show; own: (currency: string) => Show }

function changeLines(change: CapitalChange, period: Period, shown: Shown): string[] {
  const { from, to } = change
  const { show } = shown
  const out = [
    `С ${formatDate(from.date)} по ${formatDate(to.date)}: было ${show(from.net)}, стало ${show(to.net)}, ` +
      `изменение ${signed(change.change, show)}.${datesNote(change, period)}`,
    '',
  ]

  if (change.rows.length === 0) out.push('Раскладывать нечего: ни одна часть капитала не изменилась.')
  else {
    out.push(
      ...change.rows.map((row) => `- ${rowText(row, formatDate(from.date), shown)}`),
      '',
      `Сумма строк — ${signed(change.change, show)}, ровно изменение капитала.`,
    )
  }

  const notes = noteLines(change, show)
  if (notes.length > 0) out.push('', 'Оговорки к раскладке:', ...notes.map((each) => `- ${each}`))
  return out
}

/** Строка раскладки с основанием. `before` — день прошлой точки. */
function rowText(row: ChangeRow, before: string, { base, show, own }: Shown): string {
  const amount = signed(row.amount, show)
  switch (row.kind) {
    case 'rate': {
      const rates =
        row.was === null || row.now === null
          ? ''
          : `, курс ${rateNumber(row.was)} → ${rateNumber(row.now)} ${base} за ${row.currency}`
      return `Курс и цена валют, ${row.currency}: ${amount} — остаток ${own(row.currency)(row.balance)} на ${before}${rates}`
    }
    case 'own':
      return (
        `Свои деньги: ${amount} — пришло ${show(row.came)}, ушло ${show(row.left)} по ${row.count} ` +
        `${plural(row.count, ['записи', 'записям', 'записям'])} доходов и расходов; суммы целиком, вместе с чужими долями` +
        ' и данным в долг: их обратная сторона — в «Долгах»'
      )
    case 'debts':
      return `Долги: ${amount} — «мне должны» ${signed(row.owedToMe, show)}, «я должен» ${signed(row.owedByMe, show)}`
    case 'untracked': {
      const moved = row.moved === 0 ? '' : `; записанные переводы (${signed(row.moved, show)}) сюда не входят`
      return `Счета без записей, ${named(row.account)}: ${amount} — доходов и расходов по счёту за этот срок не записано${moved}`
    }
    case 'new': {
      const moved =
        row.moved === 0
          ? ''
          : `; записанными переводами на него — ${signed(row.moved, show)}, обратная сторона этой суммы — в «Не объяснено записями»`
      return `Новые в снимке, ${named(row.account)}: ${amount} — на ${before} снимка у счёта не было${moved}`
    }
    case 'unexplained':
      return `Не объяснено записями: ${amount} — всё остальное: прошло мимо записей, потеря или выигрыш на обмене валюты, округление`
  }
}

const named = (account: Account) => `«${account.name}»`

const rateNumber = (rate: number) => rate.toLocaleString('ru-RU', { maximumFractionDigits: rate < 1 ? 6 : 2 })

/** Что в раскладку не легло — по именам счетов, а не молча (Р-04, Р-07). */
function noteLines(change: CapitalChange, show: Show): string[] {
  const at = (date: string) => formatDate(date)
  return [
    ...change.unpriced.map(({ account, dates, amount }) => {
      const effect =
        amount === 0 ? '' : `; из-за этого итог изменился на ${signed(amount, show)}, и эта сумма — в «Не объяснено записями»`
      return `${named(account)} — нет курса ${account.currency} на ${dates.map(at).join(' и ')}: по строкам не разложен${effect}`
    }),
    ...change.unpricedDebts.map(
      ({ currency, date }) => `Долги в ${currency} на ${at(date)} в итог не вошли: нет курса`,
    ),
    ...change.stale.map(({ account, date, entries }) =>
      entries > 0
        ? `${named(account)} — снимок от ${at(date)}: записи после него в капитал ещё не вошли (${entries})`
        : `${named(account)} — снимок от ${at(date)}, записей после него нет`,
    ),
    ...change.since.map(
      ({ account, date }) => `${named(account)} — прошлый снимок от ${at(date)}: записи счёта взяты с этого дня`,
    ),
    ...change.crossing.map(
      (account) => `${named(account)} — итог за период заходит за дату снимка: в «Свои деньги» он не вошёл`,
    ),
    ...change.unknown.map(
      (account) =>
        `${named(account)} — у перевода на счёт не указано, сколько пришло: изменение счёта — в «Не объяснено записями»`,
    ),
    ...change.to.without.map((account) => `${named(account)} — снимка нет, в капитал не входит`),
  ]
}

function checkLines(data: AskRecords): string[] {
  const list = lastChecks(data)
  if (list.length === 0) return ['Сверять не с чем: второго снимка нет ни у одного счёта, который сверяется.']
  return list.map((check) => {
    const span = check.previous ? `${formatDate(check.previous.date)} → ${formatDate(check.date)}` : formatDate(check.date)
    return `- ${named(check.account)}, ${span}: ${answerText(check, showIn(data, check.account.currency))}`
  })
}
