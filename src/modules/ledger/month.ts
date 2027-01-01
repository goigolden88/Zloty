/**
 * «Месяц»: сколько отложено и хватает ли дохода (Р-07).
 *
 * Главный вопрос приложения, ради которого оно и заводилось. Чистые функции
 * с тестами, без React и без базы: экран только показывает то, что посчитано
 * здесь.
 *
 * Правила, которые здесь держатся:
 *
 * — **Каждое число — с основанием** (Р-07): не «отложено 18%», а «отложено
 *   18% — по 142 операциям». Позиция, которая в итог не вошла, называется,
 *   а не пропадает молча (Р-04).
 * — **Доход не внесён — так и сказано,** а не показан ноль: ноль значил бы
 *   «я ничего не заработал», и это была бы неправда.
 * — **Итог периода по месяцам не дробится** (Р-12, п. 6). Месяц числа из
 *   чужого периода не берёт вовсе; сопоставимость даёт расход в день,
 *   приведённый к `DAYS_IN_MONTH`, — и только там, где сравниваются
 *   промежутки между собой.
 * — **Перевод между своими счетами — не расход и не доход** (Р-12, п. 3):
 *   в итоги он не входит никогда.
 * — **Обычный месяц — без особых трат** (Р-05, Р-07). Особая — по флагу
 *   или по особому периоду, одной функцией `isSpecial` (Р-55).
 * — **Платил другой — своя доля в расходе в день траты** (Р-74), названная
 *   в основании отдельно от операций.
 * — **Отмеченный «не учитываю» — не наблюдение** (Р-109): прошлые месяцы его
 *   пропускают и называют, а окно вместо него дальше не тянется.
 */

import {
  addMonths,
  daysBetween,
  formatDate,
  formatMonth,
  lastDayOf,
  monthOf,
  periodDays,
  plural,
} from '../../shared/core/dates.ts'
import type { Account, Currency, Entry, Money, Rate, SpecialPeriod } from '../../app/model.ts'
import { convert } from '../money/rates.ts'
import type { Recorded } from './entries.ts'
import { skippedWords, type OffMonths } from './month-off.ts'
import { isSpecial, liveSpecials, specialPeriodOf } from './specials.ts'

/** Сколько прошлых месяцев берёт «обычный месяц». Число видно в основании и в справке. */
export const USUAL_MONTHS = 6

/**
 * Сколько месяцев итог прежней таблицы остаётся наблюдением (Р-92). Кончился
 * раньше первого дня месяца, что был столько месяцев назад, — не идёт: обычный
 * месяц — о нынешних тратах, а не о ценах двухлетней давности.
 */
export const TOTALS_MONTHS = 12

/**
 * Средняя длина месяца в днях: 365,25 / 12. Ею промежутки приводятся
 * к месяцу, чтобы период в 41 день и месяц в 31 можно было сравнить
 * (Р-12, п. 6).
 */
export const DAYS_IN_MONTH = 30.44

/** Сколько категорий показывать в «вышло за обычное». */
export const OVER_USUAL_SHOWN = 5

/**
 * Сколько прошлых месяцев нужно, чтобы слово «обычное» что-то значило (Р-21).
 *
 * По одному месяцу «обычное» — это тот самый месяц, и отклонение от него
 * равно нулю по определению. Блок молчит и говорит, чего ждёт.
 */
export const OVER_USUAL_MIN = 3

/**
 * Во сколько раз расход должен превысить доход, чтобы доля перестала
 * читаться (Р-23).
 *
 * До этого предела «отложено −40% дохода» — обычная строка. За ним доля
 * уходит в сотни процентов и говорит уже не о месяце, а о том, что доход
 * записан не весь.
 */
export const SAVINGS_TIMES_LIMIT = 2

/** Позиция, которая в итог не вошла: нет курса на дату (Р-04). */
export type Missing = { currency: string; date: string; count: number }

/** Сколько дат спрашивать у источника курсов за один раз (Р-73): каждая — отдельный запрос. */
export const RATE_DATES_MAX = 31

/** Чего спросить у источника курсов, чтобы вошло не вошедшее в итог. */
export type RatesToAsk = {
  /** Даты без повторов, по порядку; не больше `RATE_DATES_MAX`, последние. */
  dates: string[]
  /** Сколько более ранних дат осталось на следующий раз. */
  left: number
  /** Каких валют не хватило. */
  codes: string[]
}

/**
 * Курсы, которых не хватило итогам (Р-73): дата траты и её валюта. Базовой
 * среди них не бывает — курс ей не нужен. Дата — та, на которую ищут курс:
 * завтрашний к трате не применяется (Р-40).
 */
export function ratesToAsk(missing: readonly Missing[], base: string): RatesToAsk {
  const real = missing.filter((each) => each.date !== '' && each.currency !== base)
  const dates = [...new Set(real.map((each) => each.date))].sort()
  const taken = dates.slice(-RATE_DATES_MAX)
  const asked = new Set(taken)
  return {
    dates: taken,
    left: dates.length - taken.length,
    codes: [...new Set(real.filter((each) => asked.has(each.date)).map((each) => each.currency))].sort(),
  }
}

/** Итог вместе с основанием: по скольким записям и чего не хватило. */
export type Sum = {
  /** В базовой валюте. */
  amount: number
  /** По скольким записям посчитано. Операция с долей ноль сюда не входит (Р-72). */
  entries: number
  /**
   * Доли в тратах, за которые платил другой (Р-74): в `amount` входят,
   * в `entries` — нет, это не операции. Поля нет — таких трат нет.
   */
  friends?: { amount: number; count: number }
  missing: Missing[]
}

/** «14 операциям и 2 тратам, за которые платил другой» — по чему посчитан итог (Р-07, Р-74). */
export function basisWords(sum: Sum): string {
  const operations = `${sum.entries} ${plural(sum.entries, ['операции', 'операциям', 'операциям'])}`
  const count = sum.friends?.count ?? 0
  if (count === 0) return operations
  const what = plural(count, ['трате, за которую', 'тратам, за которые', 'тратам, за которые'])
  const friends = `${count} ${what} платил другой`
  return sum.entries === 0 ? friends : `${operations} и ${friends}`
}

/**
 * Что записано в неучтённом месяце (Р-107): суммы с основанием, но не итог.
 * Одни слова у «Спросить ИИ» и «Что принесла выписка». Пусто — ничего.
 */
export function recordedWords(income: Sum, expense: Sum, show: (amount: number) => string): string[] {
  return [
    ...(isEmptySum(income) ? [] : [`записано дохода ${show(income.amount)} — по ${basisWords(income)}`]),
    ...(isEmptySum(expense) ? [] : [`записано расхода ${show(expense.amount)} — по ${basisWords(expense)}`]),
  ]
}

/** Итог, в который не вошло ничего: ни операции, ни доли в чужой трате. */
export function isEmptySum(sum: Sum): boolean {
  return sum.entries === 0 && sum.friends === undefined
}

/** Расход месяца, где своих операций нет, а есть итог периода (Р-90): слова одни у экрана и отчёта. */
export const BY_PERIOD = 'записан периодом, а не операциями'

/**
 * Доли в чужих тратах отдельно от расхода, которого они не заменяют (Р-90).
 * Вошли ли они в итог периода, приложение не знает — и не говорит. Нет долей — null.
 */
export function sharesApart(sum: Sum, show: (amount: number) => string): string | null {
  if (!sum.friends) return null
  const { amount, count } = sum.friends
  const what = plural(count, ['трате, за которую', 'тратах, за которые', 'тратах, за которые'])
  return `ваша доля в ${count} ${what} платил другой, — ${show(amount)}, она в «Долгах»`
}

/**
 * Своя доля в трате, за которую платил другой (Р-74): расход без операции.
 * Приходит готовой, как `shares`: комнат учёт не знает
 * (`src/summary/friend-shares.ts`).
 */
export type FriendShare = {
  /** `id` траты комнаты. */
  id: string
  kind: 'expense'
  paidByOther: true
  /** ГГГГ-ММ-ДД, день траты. */
  date: string
  /** Доля в валюте комнаты. */
  money: Money
  /** Категория учёта от разделённого чека; нет — «Без категории». */
  categoryId?: string
}

/** То, что складывается в поток месяца: операция или доля в чужой трате. */
export type Flow = Pick<Entry, 'id' | 'kind' | 'money' | 'date' | 'period' | 'categoryId' | 'recurringId' | 'special'> & {
  paidByOther?: true
}

type Converted = { amount: number } | { missing: Missing }

/** Всё, что нужно расчёту. Записи — уже без надгробий. */
export type MonthData = {
  entries: readonly Entry[]
  currencies: readonly Currency[]
  rates: readonly Rate[]
  base: string
  /**
   * Своя доля связанных операций по `id` (Р-31): есть запись — в поток
   * входит она, а не сумма операции.
   *
   * Считает её не учёт: долги — соседний модуль, и знает их только сводка
   * (`src/summary/shares.ts`). Сюда доля приходит готовой, и модуль учёта
   * по-прежнему ничего не знает про комнаты.
   */
  shares?: ReadonlyMap<string, Money>
  /**
   * Доли в тратах, за которые платил другой (Р-74). Не в `entries`: операций
   * за ними нет, и в основание «по N операциям» они не входят.
   */
  friendShares?: readonly FriendShare[]
  /**
   * Особые периоды трат (Р-55): расход с датой внутри них — особый.
   * Нет — особые только по флагу.
   */
  specials?: readonly SpecialPeriod[]
  /** Месяцы «не учитываю» с причинами (Р-109). Нет — учитываются все. */
  off?: OffMonths
}

/** Особая ли трата — по флагу или по периоду данных (Р-55). */
function special(entry: Flow, data: MonthData): boolean {
  return isSpecial(entry, data.specials)
}

function decimalsOf(currencies: readonly Currency[], code: string): number | null {
  return currencies.find((each) => !each.deleted && each.code === code)?.decimals ?? null
}

/**
 * Сумма записи в базовой валюте на дату записи (Р-04).
 *
 * Курс берётся на дату события, а не сегодняшний: вопрос «сколько это
 * стоило тогда», а не «сколько бы стоило сейчас».
 */
export function convertTo(
  money: Money,
  day: string,
  data: MonthData,
): { amount: number } | { missing: Missing } {
  if (money.currency === data.base) return { amount: money.amount }

  const to = decimalsOf(data.currencies, data.base)
  const from = decimalsOf(data.currencies, money.currency)
  if (to === null || from === null) {
    return { missing: { currency: money.currency, date: day, count: 1 } }
  }

  const result = convert(money, data.base, to, from, data.rates, day)
  if ('missing' in result) {
    return { missing: { currency: result.missing.from, date: result.missing.date, count: 1 } }
  }
  return { amount: result.money.amount }
}

function toBase(entry: Flow, data: MonthData): Converted {
  return convertTo(flowOf(entry, data), entry.date ?? entry.period?.to ?? '', data)
}

/** Сколько из операции идёт в поток: доля, если связь есть, иначе вся сумма (Р-31). */
export function flowOf(entry: Flow, data: MonthData): Money {
  return data.shares?.get(entry.id) ?? entry.money
}

/**
 * Идёт ли запись в поток (Р-72). Доля ноль — возврат, долг, перевод комнаты,
 * чек, где моего нет, — не операция потока: в основание «по N операциям»
 * она не входит и курса не требует. Перевод между своими счетами доли
 * не имеет вовсе — он считается числом, а не суммой.
 */
export function inFlow(entry: Entry, data: MonthData): boolean {
  return entry.kind === 'transfer' || data.shares?.get(entry.id)?.amount !== 0
}

/** Сумма потока в базовой валюте, с основанием. Одна на месяц и на год (`src/summary/year.ts`). */
export function sumOf(entries: readonly Flow[], data: MonthData): Sum {
  const missing = new Map<string, Missing>()
  const friends = { amount: 0, count: 0 }
  let amount = 0
  let counted = 0

  for (const entry of entries) {
    const result = toBase(entry, data)
    if ('missing' in result) {
      const key = `${result.missing.currency}:${result.missing.date}`
      const was = missing.get(key)
      if (was) was.count += 1
      else missing.set(key, { ...result.missing })
      continue
    }
    amount += result.amount
    if (entry.paidByOther) {
      friends.amount += result.amount
      friends.count += 1
    } else {
      counted += 1
    }
  }

  const sum: Sum = { amount, entries: counted, missing: [...missing.values()] }
  if (friends.count > 0) sum.friends = friends
  return sum
}

// ─── Отбор записей ─────────────────────────────────────────────────────────

/**
 * Операции потока за месяц: по дате. Итоги периодов сюда не входят — они
 * не дробятся; операции с долей ноль — тоже (`inFlow`). Отбор один на все
 * расчёты: иначе месяц из одних возвратов стал бы где-то месяцем с нулём.
 */
export function operationsOf(data: MonthData, month: string): Entry[] {
  return data.entries.filter((each) => !each.deleted && each.date?.startsWith(`${month}-`) && inFlow(each, data))
}

/** Доли месяца в тратах, за которые платил другой, — по дню траты (Р-74). */
function friendsOf(data: MonthData, month: string): FriendShare[] {
  return (data.friendShares ?? []).filter((each) => each.date.startsWith(`${month}-`))
}

/**
 * Весь поток месяца: операции и доли в чужих тратах. Им считаются суммы;
 * записан ли месяц вообще, решает `operationsOf`: доля за месяц, где учёт
 * ещё не вёлся, — не месяц трат, и обычное она занизила бы (Р-74).
 */
export function flowsOf(data: MonthData, month: string): Flow[] {
  return [...operationsOf(data, month), ...friendsOf(data, month)]
}

/** Своя операция, а не доля в чужой трате. */
function isOwn(flow: Flow): boolean {
  return flow.paidByOther !== true
}

/** Итоги периодов, задевающие месяц. Числами месяца они не становятся. */
function totalsTouching(entries: readonly Entry[], month: string): Entry[] {
  const from = `${month}-01`
  const to = `${month}-31`
  return entries.filter((each) => !each.deleted && each.period && each.period.from <= to && from <= each.period.to)
}

/**
 * Сколько дней месяца накрыты итогами периодов по расходу — объединением,
 * а не суммой: два периода могут задевать один и тот же день (Р-20).
 *
 * Считаются только расходные итоги: по ним и решается, известен ли расход
 * месяца. Итог по доходу расход месяца не прячет.
 */
export function daysCoveredBy(totals: readonly Entry[], month: string): number {
  return coveredDates(totals, month).size
}

/** Дни месяца под расходными итогами — отрезками подряд, по порядку. */
export function coveredSpans(totals: readonly Entry[], month: string): { from: string; to: string }[] {
  const spans: { from: string; to: string }[] = []
  for (const day of [...coveredDates(totals, month)].sort()) {
    const last = spans.at(-1)
    if (last && daysBetween(last.to, day) === 1) last.to = day
    else spans.push({ from: day, to: day })
  }
  return spans
}

/**
 * Дни месяца под расходными итогами. Период сперва обрезается месяцем и только
 * потом перебирается: у итога с опечаткой в годе — с 1026-го вместо 2026-го —
 * дней сотни тысяч, а форма такой записать разрешает (Р-101).
 */
function coveredDates(totals: readonly Entry[], month: string): Set<string> {
  const days = new Set<string>()
  const first = `${month}-01`
  const last = lastDayOf(month)

  for (const total of totals) {
    const period = total.period
    if (!period || total.kind !== 'expense') continue
    const from = period.from > first ? period.from : first
    const to = period.to < last ? period.to : last
    // Месяца не задевает — `from` позже `to`, и дней нет.
    for (const day of periodDays({ from, to })) days.add(day)
  }

  return days
}

/** Сколько дней в месяце. */
function daysInMonth(month: string): number {
  return daysBetween(`${month}-01`, lastDayOf(month)) + 1
}

/**
 * Владеет ли этими итогами месяц — по большинству его дней (Р-20).
 *
 * Край периода, заходящий в соседний месяц на день-другой, месяц не забирает.
 * Одно правило на два вопроса: считать ли отложенное за месяц (`monthReport`)
 * и становится ли месяц наблюдением для обычного месяца (`observations`).
 * Пока правило жило только в первом, второй брал и неполный месяц операций,
 * и период, который его накрывает, — одни и те же деньги двумя наблюдениями.
 */
export function ownsMonth(totals: readonly Entry[], month: string): boolean {
  return daysCoveredBy(totals, month) * 2 > daysInMonth(month)
}

// ─── Месяц, который ещё идёт ───────────────────────────────────────────────

/** Сколько дней месяца записано, сколько прошло по календарю и сколько всего. */
export type Running = {
  /** Дней месяца, по которые доведены записи. Ими и считается расход. */
  passed: number
  /** Дней месяца, прошедших по календарю. */
  elapsed: number
  /** Всего дней в месяце. */
  total: number
  /**
   * Сегодня — один из дней этого месяца. В последний день прошли все его
   * дни, считая сегодняшний, но месяц не кончился: `elapsed === total` этого
   * не различает (Журнал 01.10.2026).
   */
  going: boolean
}

/**
 * Насколько месяц прожит — и насколько он записан (Р-22, Р-24).
 *
 * Это разные числа, и в этом всё дело. Календарь говорит, что прошло
 * двадцать два дня; выписки доведены до восемнадцатого. Сравнивать расход
 * надо по записанному сроку, а не по прожитому: иначе четыре дня,
 * которых в базе нет, считаются днями без трат.
 *
 * Null — сравнивать можно целиком: месяц кончился и записан до конца.
 *
 * `today` и `through` приходят аргументами, а не берутся из часов и базы:
 * расчёт остаётся чистой функцией, и тест может встать в любой день.
 */
export function monthShare(month: string, today: string, through?: string | null): Running | null {
  const total = daysInMonth(month)
  const now = monthOf(today)
  const elapsed = month < now ? total : month > now ? 0 : Number(today.slice(8, 10))

  // Не сказали, по какое число доведены записи, — считаем, что до сегодня:
  // это прежнее поведение, и оно остаётся у тестов и у вызовов без базы.
  const recorded = through === undefined || through === null ? elapsed : daysOf(month, through, total)
  const passed = Math.min(recorded, elapsed)

  if (month < now && passed >= total) return null
  return { passed, elapsed, total, going: month === now }
}

/** Сколько дней месяца накрыто датой `through`. */
function daysOf(month: string, through: string, total: number): number {
  if (through < `${month}-01`) return 0
  if (through > lastDayOf(month)) return total
  return Number(through.slice(8, 10))
}

/**
 * Часть суммы, приходящаяся на прошедшие дни месяца (Р-22), — только для
 * итогов периодов: дат у них нет, и по дням их больше не разложить. Месяцы
 * урезаются по датам своих трат (Р-76, `spanEnd`).
 *
 * Сравниваются две известные величины, а не известная с выдуманной.
 * Прогноза здесь нет и быть не должно — квартплата первого числа задрала бы
 * темп, тридцатого занизила бы, а период прежней таблицы потому и делится
 * по дням, что он закончен (Р-12, п. 6).
 *
 * Не округляется: округление одно, у среднего (`usualMonth`).
 */
export function toDate(amount: number, running: Running | null): number {
  if (!running || running.total <= 0) return amount
  return (amount * running.passed) / running.total
}

/**
 * Почему «Отложено» месяца предварительное (Р-62) — причины словами.
 * Пустой список — месяц записан до конца, и число окончательное.
 *
 * Месяц, записанный не до конца, — любой: ещё идёт, выписки отстали или
 * счёт на паузе. В каждом случае отложенное ещё изменится, и «цель взята»
 * без оговорки читалась бы как итог. `paused` — счета на паузе, которых
 * не хватает именно этому месяцу (`pausedIn`).
 */
export function provisional(
  running: Running | null,
  recorded: Recorded | null,
  paused: readonly Account[],
): string[] {
  if (running !== null && running.elapsed === 0) return ['месяц ещё не начался']

  const out: string[] = []
  if (running?.going) out.push('месяц ещё идёт')
  if (running !== null && running.passed < running.elapsed) {
    out.push(
      recorded === null
        ? 'записи доведены не по сегодня'
        : `записи доведены по ${formatDate(recorded.day)} — по счёту «${recorded.account.name}»`,
    )
  }
  for (const each of paused) {
    out.push(`без счёта «${each.name}» — он на паузе с ${formatDate(each.pausedSince ?? '')}`)
  }
  return out
}

// ─── Отчёт месяца ──────────────────────────────────────────────────────────

export type MonthReport = {
  month: string
  /** Доход месяца. `entries` = 0 — доход не внесён, и это не ноль. */
  income: Sum
  /** Весь расход месяца, вместе с особыми. */
  expense: Sum
  /** Расход без особых — то, из чего складывается обычный месяц. */
  usualExpense: Sum
  /** Особые траты: в расход месяца входят, в обычный месяц — нет. */
  specialExpense: Sum
  /** Доход − расход. Считать нельзя — null, и `savedProblem` говорит почему. */
  saved: number | null
  /** Почему отложенное не посчитано. Null — посчитано. */
  savedProblem: SavedProblem
  /**
   * Вместо суммы расхода — «записан периодом»: месяц записан итогом, а своих
   * операций расхода нет. Доля в чужой трате операцией не считается (Р-90),
   * а операция без курса — считается: рядом с долей сумма остаётся суммой.
   * Не вошло в сумму вовсе ничего — показывать нечего, и это тоже «периодом».
   */
  byPeriod: boolean
  /** Отложено / доход. Дохода нет или он нулевой — null. */
  savingsRate: number | null
  /** Переводы месяца: не расход и не доход, но их видно числом. */
  transfers: number
  /** Итоги периодов, задевающие месяц: месяц называет их, а не считает. */
  periodTotals: Entry[]
  /** Сколько дней месяца накрыты итогами по расходу и сколько дней в месяце (Р-20). */
  coveredDays: number
  monthDays: number
  /** Месяц ещё идёт — сколько его дней прошло (Р-22). Null — месяц кончился. */
  running: Running | null
  /**
   * Расход без особых за записанный срок (Р-24) — то единственное, что можно
   * сравнивать с урезанным обычным месяцем. Месяц записан целиком — совпадает
   * с `usualExpense`.
   */
  spanExpense: Sum
}

/**
 * Почему отложенное не посчитано.
 *
 * — `no-income` — доход за месяц не внесён: вычитать не из чего;
 * — `covered` — расход месяца записан итогом за период, а не операциями.
 *   Помесячно он неизвестен, и вычесть его из дохода нельзя (Р-12, п. 6).
 *   Без этого «отложено» показало бы весь доход как отложенный — число
 *   уверенное и неверное.
 */
export type SavedProblem = 'no-income' | 'covered' | null

export function monthReport(
  data: MonthData,
  month: string,
  today?: string,
  through?: string | null,
): MonthReport {
  const operations = flowsOf(data, month)

  const income = sumOf(operations.filter((each) => each.kind === 'income'), data)
  const expenses = operations.filter((each) => each.kind === 'expense')
  const expense = sumOf(expenses, data)
  const usualExpense = sumOf(expenses.filter((each) => !special(each, data)), data)
  const specialExpense = sumOf(expenses.filter((each) => special(each, data)), data)

  const periodTotals = totalsTouching(data.entries, month)

  // Расход месяца записан периодом — помесячно он неизвестен, и вычитать
  // его из дохода нельзя. Иначе отложенным окажется весь доход.
  // Доход не внесён — отложенного тоже не существует: ноль здесь означал бы
  // «ничего не отложено», а правда в том, что считать не из чего (Р-07).
  const running = today === undefined ? null : monthShare(month, today, through)
  const monthDays = daysInMonth(month)
  const coveredDays = daysCoveredBy(periodTotals, month)
  // Период «владеет» месяцем по большинству дней (Р-20). Край периода,
  // заходящий в соседний месяц на день-другой, месяц не забирает: иначе
  // первый же месяц с настоящими выписками не отвечает на главный вопрос
  // из-за одного дня.
  const covered = ownsMonth(periodTotals, month)
  const savedProblem: SavedProblem = covered ? 'covered' : income.entries === 0 ? 'no-income' : null

  const saved = savedProblem === null ? income.amount - expense.amount : null
  const savingsRate = saved === null || income.amount === 0 ? null : saved / income.amount

  return {
    month,
    income,
    expense,
    usualExpense,
    specialExpense,
    saved,
    savedProblem,
    byPeriod: covered && (isEmptySum(expense) || !expenses.some(isOwn)),
    savingsRate,
    transfers: operations.filter((each) => each.kind === 'transfer').length,
    periodTotals,
    coveredDays,
    monthDays,
    running,
    spanExpense: sumOf(within(expenses.filter((each) => !special(each, data)), spanEnd(month, running)), data),
  }
}

// ─── Особый расход месяца по периодам ──────────────────────────────────────

/** Особый период, задевший месяц, и его траты в этом месяце (Р-55). */
export type MonthSpecial = {
  period: SpecialPeriod
  /** Траты периода, пришедшиеся на этот месяц: сумма и число операций. */
  sum: Sum
}

/** Особый расход месяца, разложенный по периодам (Р-55). */
export type MonthSpecials = {
  /** Периоды, задевшие месяц, от ранних к поздним — и с нулём трат тоже. */
  periods: MonthSpecial[]
  /** Особые по флагу траты вне периодов. */
  outside: Sum
}

/**
 * Из чего сложился особый расход месяца (Р-55).
 *
 * Период через границу месяцев — у каждого месяца своя часть: берутся
 * только операции этого месяца. Трата с флагом внутри периода — трата
 * периода, а не «вне периодов»: дважды она не считается, и части вместе
 * дают ровно `specialExpense` отчёта месяца.
 */
export function monthSpecials(data: MonthData, month: string): MonthSpecials {
  const first = `${month}-01`
  const last = lastDayOf(month)
  const touching = liveSpecials(data.specials ?? []).filter((each) => each.from <= last && first <= each.to)

  const expenses = flowsOf(data, month).filter((each) => each.kind === 'expense')
  const byPeriod = new Map<string, Flow[]>()
  const outside: Flow[] = []

  for (const entry of expenses) {
    const period = specialPeriodOf(entry, data.specials)
    if (period) byPeriod.set(period.id, [...(byPeriod.get(period.id) ?? []), entry])
    else if (entry.special === true) outside.push(entry)
  }

  return {
    periods: touching.map((period) => ({ period, sum: sumOf(byPeriod.get(period.id) ?? [], data) })),
    outside: sumOf(outside, data),
  }
}

/**
 * Чем называть норму сбережений (Р-23).
 *
 * — `share` — доля дохода, обычный случай;
 * — `times` — расход больше дохода в разы: доля тут нечитаема, и вместо
 *   процентов говорятся кратность и сумма нехватки;
 * — `none` — считать не из чего; почему именно, говорит `savedProblem`.
 */
export type SavingsRate =
  | { kind: 'share'; share: number }
  | { kind: 'times'; times: number; short: number }
  | { kind: 'none' }

/**
 * Норма сбережений словами, которые можно прочесть.
 *
 * «−1016% дохода» — число честное и с основанием, но нечитаемое: доля
 * от неполного дохода говорит о данных, а не о человеке. Деньги читаются
 * всегда, поэтому за пределом доля уступает место сумме и кратности.
 *
 * Отчёт — месяца или нескольких месяцев вместе («Год в деньгах», Р-86).
 */
export function savingsRate(
  report: Pick<MonthReport, 'income' | 'expense' | 'saved'>,
  limit: number = SAVINGS_TIMES_LIMIT,
): SavingsRate {
  if (report.saved === null || report.income.amount <= 0) return { kind: 'none' }
  const times = report.expense.amount / report.income.amount
  if (times <= limit) return { kind: 'share', share: report.saved / report.income.amount }
  return { kind: 'times', times, short: report.expense.amount - report.income.amount }
}

/**
 * Норма сбережений словами, которые читаются (Р-23).
 *
 * Доля от неполного дохода уходит в сотни процентов и говорит о данных,
 * а не о месяце. Деньги читаются всегда.
 */
export function rateWords(rate: SavingsRate): string {
  if (rate.kind === 'none') return 'доход нулевой, доля не считается'
  if (rate.kind === 'share') return `${Math.round(rate.share * 100)}% дохода`
  // Сумму нехватки не повторяем: она и есть «отложено» строкой выше.
  const times = Math.round(rate.times)
  return `расход больше дохода в ${times} ${plural(times, ['раз', 'раза', 'раз'])}`
}

// ─── Обычный месяц ─────────────────────────────────────────────────────────

/**
 * Одно наблюдение для «обычного месяца»: месяц или промежуток, приведённый
 * к месяцу.
 *
 * Промежутки нужны потому, что история прежней таблицы — это итоги периодов,
 * а не месяцы (Р-12, п. 6): часть длиннее месяца, часть короче. Деление их
 * по дням выдумало бы месяцы, которых не было; расход в день ничего
 * не выдумывает.
 */
export type Observation = {
  kind: 'month' | 'period'
  /** Чем это называть человеку: «2026-08» или «05.01.2026 — 14.02.2026». */
  label: string
  /** Последний день наблюдения, ГГГГ-ММ-ДД: по нему они выстраиваются в ряд. */
  end: string
  /** Расход, приведённый к месяцу, в базовой валюте. */
  monthly: number
  /**
   * Расход к записанному дню нынешнего месяца (Р-76): у месяца — траты с датой
   * не позже того же числа, у итога периода дат нет — доля по дням, с дробной
   * частью. Срок полный — равно `monthly`.
   */
  span: number
}

/** Обычный месяц: средний расход без особых — и по чему он посчитан (Р-07). */
export type Usual = {
  monthly: number
  /** Обычное к этому дню — среднее `span` наблюдений (Р-76). Срок полный — равно `monthly`. */
  span: number
  months: number
  periods: number
  /** Позиции, не вошедшие в расчёт: нет курса. */
  missing: Missing[]
}

/** Итоги прежней таблицы, не ставшие наблюдениями по давности (Р-92). */
export type Dropped = {
  /** Сколько: итоги с одними датами — один, как и у наблюдений. */
  count: number
  /** Последний день самого позднего из них. Нет ни одного — null. */
  last: string | null
}

/**
 * Наблюдения за `count` месяцев до `month` — не включая его самого.
 *
 * Итог прежней таблицы — наблюдение, только если кончился в последние
 * `TOTALS_MONTHS` месяцев до `month` (Р-92); начаться он мог и раньше — берётся
 * целиком. Срок один на обычный месяц и на рост и от `count` не зависит.
 *
 * Месяц без единой записи наблюдением не становится: он означает «я тогда
 * не вносил», а не «я тогда не тратил», и в среднем занизил бы обычный месяц.
 * Месяц, где есть только доли в чужих тратах, — тоже (Р-74): к своим тратам они
 * прибавляются, но сами месяца не заводят.
 *
 * Отмеченный «не учитываю» — тоже нет (Р-109): в нём записано не всё. Он назван
 * в `off`, а взамен дальше в прошлое не берётся ни месяц, ни итог. Курса такой
 * месяц не просит.
 *
 * `running` — насколько записан сам `month`: по нему считается `span`. На то,
 * какие месяцы и траты войдут, он не влияет. Не передали — срок полный.
 */
export function observations(
  data: MonthData,
  month: string,
  options: { count?: number; without?: ReadonlySet<string>; running?: Running | null } = {},
): {
  list: Observation[]
  missing: Missing[]
  excluded: number
  periodsUncleaned: number
  dropped: Dropped
  /** Отмеченные месяцы, которых в наблюдениях нет, — по порядку (Р-109). */
  off: string[]
} {
  const count = options.count ?? USUAL_MONTHS
  const running = options.running ?? null
  // Платежи по неежемесячным шаблонам выносятся из обычного месяца: они
  // вернутся долей в необходимом доходе, и считать их дважды нельзя (Р-27).
  const without = options.without ?? new Set<string>()
  const found: Observation[] = []
  const missing: Missing[] = []
  const off = new Set<string>()
  let excluded = 0

  let cursor = month
  for (let step = 0; step < count; step++) {
    cursor = addMonths(cursor, -1)
    if (data.off?.has(cursor)) {
      off.add(cursor)
      continue
    }
    // Месяцем владеет период — значит его расход записан периодом, а то,
    // что лежит в нём операциями, — часть той же суммы, а не второе
    // наблюдение (Р-20). Считать оба значило бы усреднить неполный месяц
    // выписки вместе с целым периодом, который его же и накрывает.
    if (ownsMonth(totalsTouching(data.entries, cursor), cursor)) continue
    const all = operationsOf(data,cursor).filter((each) => each.kind === 'expense' && !special(each, data))
    const expenses = all.filter((each) => !(each.recurringId !== undefined && without.has(each.recurringId)))
    excluded += all.length - expenses.length
    if (expenses.length === 0) continue
    const friends = friendsOf(data, cursor).filter((each) => !special(each, data))
    const flows = [...expenses, ...friends]
    const sum = sumOf(flows, data)
    missing.push(...sum.missing)
    if (sum.entries > 0) {
      found.push({
        kind: 'month',
        label: cursor,
        end: lastDayOf(cursor),
        monthly: sum.amount,
        span: sumOf(within(flows, spanEnd(cursor, running)), data).amount,
      })
    }
  }

  // Итоги периодов — тоже наблюдения: на них стоит вся история прежней
  // таблицы. Берутся те, что начались раньше этого месяца и им не владеют
  // (Р-20). Прежнее «кончился раньше первого числа» отбрасывало период,
  // кончающийся ровно первым числом, — то есть самый свежий период истории.
  //
  // Итоги с одними и теми же датами — одно наблюдение с общей суммой: это
  // один промежуток, записанный частями, а не два месяца подешевле.
  const byDates = new Map<string, { period: { from: string; to: string }; totals: Entry[] }>()
  for (const each of data.entries) {
    const period = each.period
    if (each.deleted || each.kind !== 'expense' || !period) continue
    if (special(each, data) || !inFlow(each, data)) continue
    if (period.from >= `${month}-01` || ownsMonth([each], month)) continue
    const key = `${period.from}:${period.to}`
    const was = byDates.get(key)
    if (was) was.totals.push(each)
    else byDates.set(key, { period: { from: period.from, to: period.to }, totals: [each] })
  }

  // Последние — по дате конца, а не по порядку записи: историю вносят
  // и задним числом.
  const spans = [...byDates.values()].sort(
    (a, b) => a.period.to.localeCompare(b.period.to) || a.period.from.localeCompare(b.period.from),
  )
  // Давность — до отбора последних и до курсов: недостающее старым
  // не добирается, и курса старый итог не просит (Р-92).
  const since = `${addMonths(month, -TOTALS_MONTHS)}-01`
  const fresh = spans.filter((each) => each.period.to >= since)
  const old = spans.slice(0, spans.length - fresh.length)
  for (const { period, totals } of fresh.slice(-count)) {
    // После отбора последних, а не до: иначе место занял бы итог постарше (Р-109).
    const skipped = offTotal(totals, period, data.off)
    if (skipped !== null) {
      for (const each of skipped) off.add(each)
      continue
    }
    const sum = sumOf(totals, data)
    missing.push(...sum.missing)
    if (sum.entries === 0) continue
    const monthly = perMonth(sum.amount, period)
    found.push({
      kind: 'period',
      label: `${period.from} — ${period.to}`,
      end: period.to,
      monthly,
      span: toDate(monthly, running),
    })
  }

  // Итоги прежней таблицы вычистить нечем: у них нет ни категорий,
  // ни пометок регулярных. Число названо, а не спрятано (Р-27).
  const periodsUncleaned = without.size === 0 ? 0 : found.filter((each) => each.kind === 'period').length

  const dropped: Dropped = { count: old.length, last: old.at(-1)?.period.to ?? null }

  return { list: found, missing, excluded, periodsUncleaned, dropped, off: [...off].sort() }
}

/**
 * Месяцы итога, если отмечены «не учитываю» все (Р-109); учитывается хоть
 * один — null: разделить итог по месяцам нечем, и он идёт целиком. Месяцы
 * итога — те, которыми он владеет (Р-20), а короткий, не владеющий ни одним, —
 * те, которые он задевает.
 */
function offTotal(totals: readonly Entry[], period: { from: string; to: string }, off?: OffMonths): string[] | null {
  if (!off || off.size === 0) return null
  const own: string[] = []
  const edges: string[] = []
  const last = monthOf(period.to)
  for (let month = monthOf(period.from); month <= last; month = addMonths(month, 1)) {
    if (!ownsMonth(totals, month)) edges.push(month)
    else if (off.has(month)) own.push(month)
    // Первый же учитываемый — ответ: у итога с опечаткой в годе месяцев тысячи (Р-101).
    else return null
  }
  if (own.length > 0) return own
  return edges.length > 0 && edges.every((each) => off.has(each)) ? edges : null
}

/** Расход промежутка, приведённый к месяцу в 30,44 дня (Р-12, п. 6). */
export function perMonth(amount: number, period: { from: string; to: string }): number {
  // Границы включительно: период «5 января — 5 января» — это один день,
  // а не ноль, и делить на ноль тут нечего.
  const days = daysBetween(period.from, period.to) + 1
  if (days <= 0) return amount
  return Math.round((amount / days) * DAYS_IN_MONTH)
}

/** Средний расход по наблюдениям. Наблюдений нет — null: считать не по чему. */
export function usualMonth(list: readonly Observation[], missing: readonly Missing[] = []): Usual | null {
  if (list.length === 0) return null
  // Округление одно, в конце: сумма по наблюдениям, потом деление.
  const mean = (of: (each: Observation) => number) =>
    Math.round(list.reduce((all, each) => all + of(each), 0) / list.length)
  return {
    monthly: mean((each) => each.monthly),
    span: mean((each) => each.span),
    months: list.filter((each) => each.kind === 'month').length,
    periods: list.filter((each) => each.kind === 'period').length,
    missing: [...missing],
  }
}

/** «12 месяцев» — давность, после которой итог в расчёт не идёт: «старше», «раньше чем за». */
const totalsSpan = () => `${TOTALS_MONTHS} ${plural(TOTALS_MONTHS, ['месяца', 'месяцев', 'месяцев'])}`

/**
 * Почему обычного месяца нет — одними словами на экране, в отчёте
 * и в «Спросить ИИ». Записи есть, но без курса — причина в курсе; остались
 * одни старые итоги — назван последний из них и то, что без обычного месяца
 * нет и нужного дохода (Р-92). `off` — отмеченные месяцы (Р-109): записи в них
 * бывают, и «записей нет» о них было бы неправдой.
 */
export function noUsualWords(missing: readonly Missing[], dropped: Dropped, off: readonly string[] = []): string {
  const skipped = skippedWords(off)
  const aside = skipped === null ? '' : ` (${skipped})`
  if (missing.length > 0) return `Считать не по чему: у прошлых записей нет курса к валюте итогов${aside}.`
  const empty =
    `Считать не по чему: за прошлые ${USUAL_MONTHS} ` +
    `${plural(USUAL_MONTHS, ['месяц', 'месяца', 'месяцев'])} ${skipped === null ? '' : 'учитываемых '}записей нет${aside}`
  if (dropped.last === null) return `${empty}.`
  return (
    `${empty}, а последний итог прежней таблицы кончился ${formatDate(dropped.last)} — раньше чем ` +
    `за ${totalsSpan()}. «Какой доход мне нужен» без обычного месяца тоже не посчитать.`
  )
}

/**
 * «итоги прежней таблицы старше 12 месяцев (4) в расчёт не идут» — рядом
 * с обычным месяцем, пока наблюдений меньше `USUAL_MONTHS`: видно, почему их
 * мало. Хватает и без старых или отброшенных нет — null.
 */
export function droppedWords(usual: Usual, dropped: Dropped): string | null {
  if (dropped.count === 0 || usual.months + usual.periods >= USUAL_MONTHS) return null
  return `итоги прежней таблицы старше ${totalsSpan()} (${dropped.count}) в расчёт не идут`
}

/** Этот месяц против обычного: оба числа — за один и тот же срок. */
export type AgainstUsual = {
  now: number
  usual: number
  /** Насколько больше обычного. Отрицательное — меньше, ноль — ровно как обычно. */
  delta: number
}

/**
 * Главное сравнение месяца (Р-07): экран и отчёт для беседы берут его
 * отсюда, поэтому число у них одно (Р-76).
 *
 * `usual` считается по наблюдениям с тем же `running`, что и отчёт месяца.
 * Сравнивать нечего — записанных дней нет или за них нет ни одной
 * операции — null.
 */
export function againstUsual(report: MonthReport, usual: Usual): AgainstUsual | null {
  const { running, spanExpense } = report
  if (spanExpense.entries === 0 || running?.passed === 0) return null
  const against = running === null ? usual.monthly : usual.span
  return { now: spanExpense.amount, usual: against, delta: spanExpense.amount - against }
}

/**
 * «больше на 200 ₽», а отклонения нет — «ровно как обычно». Обычное рядом
 * не названо — сравнение называет его само: `than` — «обычного».
 */
export function deltaWords(delta: number, show: (amount: number) => string, than = ''): string {
  if (delta === 0) return 'ровно как обычно'
  return `${delta > 0 ? 'больше' : 'меньше'}${than && ` ${than}`} на ${show(Math.abs(delta))}`
}

/**
 * Как посчитано обычное к этому дню (Р-76): месяцы — по датам, итоги
 * периодов — долей по дням, и сколько таких, сказано числом.
 */
export function spanBasis(usual: Usual): string {
  const parts: string[] = []
  if (usual.months > 0) parts.push('по датам прошлых месяцев')
  if (usual.periods > 0) {
    parts.push(`по дням — у ${usual.periods} ${plural(usual.periods, ['периода', 'периодов', 'периодов'])}`)
  }
  return parts.join(' и ')
}

/**
 * Срок в строке категории. Обычное к этому дню — ноль: в прошлые месяцы
 * трата приходила позже, и сказано про день, а не про срок (Р-76).
 */
export function spanWords(usual: number, running: Running | null): string {
  if (running === null) return ''
  return usual === 0 ? ' к этому дню' : ' за такой же срок'
}

// ─── Рост обычного месяца ──────────────────────────────────────────────────

/**
 * За сколько месяцев смотрится рост (Р-07). Число видно в основании и в справке.
 * Срок тот же, что у давности итогов (Р-92): рост обещает последние месяцы,
 * и более старых наблюдений в нём быть не должно.
 */
export const GROWTH_MONTHS = TOTALS_MONTHS

/**
 * Сколько наблюдений нужно, чтобы считать рост, — по два на половину.
 *
 * По одному наблюдению с каждой стороны «рост» — это разница двух месяцев,
 * а не рост: любая крупная трата в одном из них становится трендом.
 */
export const GROWTH_MIN = 4

/** Рост обычного месяца — и по чему он посчитан (Р-07, Р-28). */
export type Growth = {
  /** Средний месяц ранней половины окна. */
  early: number
  /** Средний месяц поздней половины. */
  late: number
  /** Насколько поздняя больше ранней. Отрицательное — стало дешевле. */
  delta: number
  /** Доля роста: 0,08 — «на 8% больше». Ранняя половина нулевая — null. */
  share: number | null
  earlyCount: number
  lateCount: number
  /** Чем называть половины: «янв 2026 — июн 2026». */
  earlyLabel: string
  lateLabel: string
  /** Сколько наблюдений выброшено серединой при нечётном числе. */
  dropped: number
}

/**
 * Рост обычного месяца: поздняя половина окна против ранней (Р-28).
 *
 * Половины, а не линия тренда: у половин есть основание, которое читается
 * строкой — «6 наблюдений против 6», — а у наклона прямой основания нет,
 * и проверить его человеку нечем.
 *
 * Наблюдений нечётное число — среднее выбрасывается: иначе оно попало бы
 * в одну из половин и перекосило бы обе.
 */
export function growthOf(list: readonly Observation[], least: number = GROWTH_MIN): Growth | null {
  if (list.length < least) return null

  const sorted = [...list].sort((a, b) => a.end.localeCompare(b.end))
  const half = Math.floor(sorted.length / 2)
  const early = sorted.slice(0, half)
  const late = sorted.slice(sorted.length - half)

  const mean = (each: readonly Observation[]) =>
    Math.round(each.reduce((all, one) => all + one.monthly, 0) / each.length)

  const before = mean(early)
  const after = mean(late)

  return {
    early: before,
    late: after,
    delta: after - before,
    share: before === 0 ? null : (after - before) / before,
    earlyCount: early.length,
    lateCount: late.length,
    earlyLabel: spanLabel(early),
    lateLabel: spanLabel(late),
    dropped: sorted.length - half * 2,
  }
}

/** «янв 2026 — июн 2026»: чем называть половину окна. */
function spanLabel(list: readonly Observation[]): string {
  const first = list[0]
  const last = list[list.length - 1]
  if (!first || !last) return ''
  const month = (day: string) => formatMonth(day.slice(0, 7))
  return first === last ? month(first.end) : `${month(first.end)} — ${month(last.end)}`
}

/** Рост по одной категории: поздняя половина окна против ранней. */
export type CategoryGrowth = {
  categoryId: string | null
  /** Средний месяц ранней половины. */
  early: number
  /** Средний месяц поздней половины. */
  late: number
  delta: number
  /** Доля роста. Ранняя половина нулевая — null. */
  share: number | null
}

/** Сколько категорий показывать в росте. */
export const GROWTH_SHOWN = 5

/**
 * Рост по категориям (Р-07, Р-28).
 *
 * Считается только по месяцам с операциями: у итогов прежней таблицы
 * категорий нет вовсе (Р-12, п. 6), и разложить их не из чего. Поэтому
 * здесь месяцев может не хватать даже тогда, когда рост в целом уже
 * посчитан по периодам, — и число месяцев называется.
 *
 * Категория, которой нет в одной из половин, в список не идёт: «появилась»
 * и «подорожала» — разные вещи, и деление на ноль второй из них не заменяет.
 *
 * Отмеченные «не учитываю» не идут; называет их рост в целом — окно у них одно
 * (`observations`, `off`; Р-109).
 */
export function growthByCategory(
  data: MonthData,
  month: string,
  options: { count?: number; least?: number; shown?: number; without?: ReadonlySet<string> } = {},
): { rows: CategoryGrowth[]; months: number; dropped: number } {
  const count = options.count ?? GROWTH_MONTHS
  const least = options.least ?? GROWTH_MIN
  const shown = options.shown ?? GROWTH_SHOWN
  const without = options.without ?? new Set<string>()

  const past: string[] = []
  let cursor = month
  for (let step = 0; step < count; step++) {
    cursor = addMonths(cursor, -1)
    if (data.off?.has(cursor)) continue
    if (ownsMonth(totalsTouching(data.entries, cursor), cursor)) continue
    if (operationsOf(data,cursor).some((each) => each.kind === 'expense')) past.push(cursor)
  }

  if (past.length < least) return { rows: [], months: past.length, dropped: 0 }

  // От старых к новым: `past` собирался назад во времени.
  const ordered = [...past].reverse()
  const half = Math.floor(ordered.length / 2)
  const early = ordered.slice(0, half)
  const late = ordered.slice(ordered.length - half)

  const meanOf = (months: readonly string[]) => {
    const sums = new Map<string, number>()
    for (const each of months) {
      for (const [categoryId, amount] of byCategory(flowsOf(data, each), data, without)) {
        sums.set(categoryId, (sums.get(categoryId) ?? 0) + amount)
      }
    }
    for (const [categoryId, amount] of sums) sums.set(categoryId, Math.round(amount / months.length))
    return sums
  }

  const before = meanOf(early)
  const after = meanOf(late)

  const rows: CategoryGrowth[] = []
  for (const [categoryId, earlyAmount] of before) {
    const lateAmount = after.get(categoryId)
    if (lateAmount === undefined || earlyAmount === 0 || lateAmount === 0) continue
    if (lateAmount === earlyAmount) continue
    rows.push({
      categoryId: categoryId === NO_CATEGORY ? null : categoryId,
      early: earlyAmount,
      late: lateAmount,
      delta: lateAmount - earlyAmount,
      share: (lateAmount - earlyAmount) / earlyAmount,
    })
  }

  return {
    rows: rows.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)).slice(0, shown),
    months: past.length,
    dropped: ordered.length - half * 2,
  }
}

// ─── «Вышло за обычное» ────────────────────────────────────────────────────

/** Категория, в которой этот месяц разошёлся с обычным. */
export type OverUsual = {
  categoryId: string | null
  /** Расход этого месяца в базовой валюте. */
  now: number
  /** Обычный расход по этой категории, у неполного месяца — к этому же дню. */
  usual: number
  /** Насколько больше обычного. Отрицательное — меньше обычного. */
  delta: number
  /** По скольким прошлым месяцам посчитано обычное. */
  months: number
  /** В скольких из них категория вообще встречалась (Р-21). */
  seen: number
}

/** Категория, которой в прошлых месяцах не было вовсе: сравнивать не с чем. */
export type Fresh = {
  categoryId: string | null
  /** Расход этого месяца в базовой валюте. */
  now: number
}

/** «Вышло за обычное» целиком — вместе с тем, почему чего-то нет (Р-21). */
export type OverUsualReport = {
  /** Прошлых месяцев, по которым считается обычное. */
  months: number
  /** Месяц ещё идёт: обычное — к этому же дню прошлых месяцев (Р-76). */
  running: Running | null
  /** Отклонения по категориям, которые повторяются. */
  over: OverUsual[]
  /** Появившееся впервые. Прячется только то, что и вправду не с чем сравнить. */
  fresh: Fresh[]
  /**
   * Сколько категорий встречались реже половины прошлых месяцев: обычного
   * у них нет, но пропадать молча они не должны (Р-07).
   */
  rare: number
  /** Отмеченные «не учитываю» среди прошлых месяцев: в `months` их нет (Р-109). */
  off: string[]
}

/**
 * Что вышло за обычное: категории с наибольшим отклонением от обычного
 * месяца (Р-07).
 *
 * Отвечает на «куда уходит» не списком долей, как таблица, а отклонением:
 * доля категории действия не даёт, а «в этом месяце на транспорт вдвое
 * больше обычного» — даёт.
 *
 * Считается только по месяцам: у итогов периодов категории чаще нет вовсе
 * (Р-12, п. 6), и разложить их по категориям не из чего.
 */
export function overUsual(
  data: MonthData,
  month: string,
  options: { count?: number; shown?: number; least?: number; today?: string; through?: string | null } = {},
): OverUsualReport {
  const count = options.count ?? USUAL_MONTHS
  const shown = options.shown ?? OVER_USUAL_SHOWN
  const least = options.least ?? OVER_USUAL_MIN
  // Месяц ещё идёт — обычное берётся к этому же дню прошлых месяцев
  // (Р-22, Р-76). Иначе двадцатого числа каждая категория оказывается «ниже
  // обычного», и список отклонений говорит только о том, что месяц не кончился.
  const running =
    options.today === undefined ? null : monthShare(month, options.today, options.through)

  const past: string[] = []
  const off: string[] = []
  let cursor = month
  for (let step = 0; step < count; step++) {
    cursor = addMonths(cursor, -1)
    if (data.off?.has(cursor)) {
      off.unshift(cursor)
      continue
    }
    // Тем же правилом, что и наблюдения: месяц, которым владеет период,
    // своих чисел по категориям не имеет — период их не разложен (Р-20).
    if (ownsMonth(totalsTouching(data.entries, cursor), cursor)) continue
    if (operationsOf(data,cursor).some((each) => each.kind === 'expense')) past.push(cursor)
  }

  const empty: OverUsualReport = { months: past.length, running, over: [], fresh: [], rare: 0, off }
  // Прошлых месяцев мало — «обычное» по ним равно им самим. Число молчит,
  // а экран говорит, чего ждёт (Р-21, п. 4).
  if (past.length < least) return empty

  // Этот месяц берётся за тот же срок, что и урезанное обычное: иначе
  // сравниваются разные промежутки и каждая категория «выше обычного».
  const now = byCategory(within(flowsOf(data, month), spanEnd(month, running)), data)

  // Не только сумма за прошлые месяцы, но и в скольких месяцах категория
  // вообще встречалась: разовый платёж, размазанный по шести месяцам, даёт
  // верную арифметику без смысла (Р-21, п. 5). Встречалась — по целым
  // месяцам, а сумма — по датам не позже записанного дня (Р-76).
  const before = new Map<string, number>()
  const seen = new Map<string, number>()
  for (const each of past) {
    const flows = flowsOf(data, each)
    for (const [categoryId, amount] of byCategory(flows, data)) {
      if (amount !== 0) seen.set(categoryId, (seen.get(categoryId) ?? 0) + 1)
    }
    for (const [categoryId, amount] of byCategory(within(flows, spanEnd(each, running)), data)) {
      before.set(categoryId, (before.get(categoryId) ?? 0) + amount)
    }
  }

  const over: OverUsual[] = []
  const fresh: Fresh[] = []
  let rare = 0

  for (const categoryId of new Set([...now.keys(), ...seen.keys()])) {
    const thisMonth = now.get(categoryId) ?? 0
    const months = seen.get(categoryId) ?? 0
    const id = categoryId === NO_CATEGORY ? null : categoryId

    // Категории в прошлом не было вовсе. «Обычно 0» — выдуманное число:
    // обычного у неё нет, и это отдельная строка, а не отклонение.
    if (months === 0) {
      if (thisMonth !== 0) fresh.push({ categoryId: id, now: thisMonth })
      continue
    }

    // Встречалась, но реже половины месяцев — обычного у неё тоже нет.
    // Молча пропасть она не может: её считают числом (Р-07).
    if (months * 2 <= past.length) {
      rare += 1
      continue
    }

    const usual = Math.round((before.get(categoryId) ?? 0) / past.length)
    if (thisMonth === usual) continue
    over.push({ categoryId: id, now: thisMonth, usual, delta: thisMonth - usual, months: past.length, seen: months })
  }

  return {
    months: past.length,
    running,
    over: over.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)).slice(0, shown),
    fresh: fresh.sort((a, b) => b.now - a.now).slice(0, shown),
    rare,
    off,
  }
}

/** Ключ для расходов, у которых категории нет: в разбивке они не прячутся. */
const NO_CATEGORY = '—'

/** Обычный расход по категориям: особые не в счёт (Р-05). */
function byCategory(
  entries: readonly Flow[],
  data: MonthData,
  without: ReadonlySet<string> = new Set(),
): Map<string, number> {
  const sums = new Map<string, number>()
  for (const entry of entries) {
    if (entry.kind !== 'expense' || special(entry, data)) continue
    if (entry.recurringId !== undefined && without.has(entry.recurringId)) continue
    const result = toBase(entry, data)
    if ('missing' in result) continue
    const key = entry.categoryId ?? NO_CATEGORY
    sums.set(key, (sums.get(key) ?? 0) + result.amount)
  }
  return sums
}

// ─── Месяцы ────────────────────────────────────────────────────────────────

/**
 * Столбик месяца. `onlyShare` — в нём одни доли в чужих тратах, своих операций
 * расхода нет (Р-90); `off` — месяц не учитывается, и записано в нём не всё (Р-109).
 */
export type MonthBar = { month: string; amount: number; onlyShare?: true; off?: true }

/** Столбики по месяцам: расход каждого месяца в базовой валюте (`BarChart` ядра). */
export function monthlyExpenses(data: MonthData, month: string, count: number): MonthBar[] {
  const bars: MonthBar[] = []
  let cursor = month
  for (let step = 0; step < count; step++) {
    const expenses = flowsOf(data, cursor).filter((each) => each.kind === 'expense')
    const bar: MonthBar = { month: cursor, amount: sumOf(expenses, data).amount }
    if (bar.amount > 0 && !expenses.some(isOwn)) bar.onlyShare = true
    if (data.off?.has(cursor)) bar.off = true
    bars.unshift(bar)
    cursor = addMonths(cursor, -1)
  }
  return bars
}

const ONLY_SHARE = 'только ваша доля в тратах, за которые платил другой; своих операций нет'

/** Подпись столбика: что и сколько — и что это не весь расход месяца. */
export function barTitle(bar: MonthBar, show: (amount: number) => string): string {
  const off = bar.off ? ' — месяц не учитывается' : ''
  if (bar.amount <= 0) return `${formatMonth(bar.month)}: записей нет${off}`
  return `${formatMonth(bar.month)}: ${show(bar.amount)}${off}${bar.onlyShare ? ` — ${ONLY_SHARE}` : ''}`
}

/** Та же оговорка под графиком: на телефоне подписи столбика не видно. Таких столбиков нет — null. */
export function onlyShareNote(bars: readonly MonthBar[]): string | null {
  const months = bars.filter((each) => each.onlyShare).map((each) => formatMonth(each.month))
  return months.length === 0 ? null : `${months.join(', ')} — ${ONLY_SHARE}`
}

/**
 * Последний день месяца, по который доведены записи (Р-24).
 *
 * Им отрезается и расход этого месяца: сравнивать расход за весь записанный
 * месяц с обычным, урезанным до части месяца, нельзя — стороны меряют разные
 * сроки. Именно так и вышло в первой версии Р-24: «за 1 день месяца —
 * 44 090 ₽» при расходе за весь месяц.
 *
 * Им же отрезаются прошлые месяцы, по которым считается обычное к этому дню
 * (Р-76): `month` — прошлый, `running` — нынешнего. Месяц короче записанного
 * срока входит весь: дат позже его конца нет. Записан и последний день
 * нынешнего — null: февраль кончился 28-го, и январь берётся с 31-м.
 */
export function spanEnd(month: string, running: Running | null): string | null {
  if (running === null || running.passed >= running.total) return null
  return `${month}-${String(running.passed).padStart(2, '0')}`
}

/** Записи месяца не позже записанного дня. `end` пуст — месяц берётся целиком. */
function within(entries: readonly Flow[], end: string | null): Flow[] {
  if (end === null) return [...entries]
  return entries.filter((each) => (each.date ?? '') <= end)
}

/** Сумма в базовой валюте — для показа. */
export function inBase(amount: number, base: string): Money {
  return { amount, currency: base }
}
