/**
 * «Нашёл сам» (Р-82): операции, похожие на подписку, и регулярные, у которых
 * изменилась цена. Чистые функции, без React; память об отказах — в настройках
 * устройства, хранилище приходит аргументом.
 *
 * Приложение только предлагает: без тапа не пишется ничего (Р-06). Пороги
 * строгие намеренно — ложное предложение раздражает сильнее пропущенного:
 *
 * — **подписка** — получатель (`payeeKey`, Р-81), который списывает ровно один
 *   раз в месяц не меньше `RUN_MONTHS` месяцев подряд, в близкие дни и близкими
 *   суммами. Второе списание в том же месяце, особое или связанное с чеком,
 *   ряд обрывает: за ним не подписка, а магазин;
 * — **месяц списания** — тот, за который платили: `for`, если он стоит, иначе
 *   месяц даты. Платёж тридцатого в коротком месяце приходит первого числа
 *   следующего — поэтому ряд ищется ещё раз со сдвигом на `DAY_SPREAD` дней;
 * — **цена** — сумма последнего оплаченного месяца против ожидаемой: месяц,
 *   оплаченный частями, складывается. Одинаковые месяцы подряд — одна новая
 *   цена: она названа, пока держится и на неё не ответили (Р-95).
 *
 * Каждый поиск — один проход по операциям: их тысячи, и он идёт на перерисовке.
 */

import type { Category, Entry, Money, Recurring, SpecialPeriod } from '../../app/model.ts'
import type { KeyValue } from '../../shared/core/db.ts'
import { addDays, addMonths, isDateStr, isMonthStr, monthOf, nowIso } from '../../shared/core/dates.ts'
import { payeeKey, payeeName } from './payee.ts'
import { dueIn, recurringToWrite, type RecurringData } from './recurring.ts'
import { isSpecial } from './specials.ts'

// ─── Пороги ────────────────────────────────────────────────────────────────

/** Сколько месяцев подряд по одному списанию делают подписку. */
export const RUN_MONTHS = 3

/** Разброс дней месяца: 31-е и 1-е — рядом. */
export const DAY_SPREAD = 5

/** На сколько процентов списание может отличаться от предыдущего. */
export const STEP_PERCENT = 25

/** С какого изменения, в процентах от ожидаемой суммы, говорить о цене. */
export const PRICE_PERCENT = 5

// ─── Подписки ──────────────────────────────────────────────────────────────

/** Списание и месяц, за который оно. */
export type Charge = { entry: Entry; month: string }

export type Subscription = {
  /** Ключ получателя — по нему и помнится «Не подписка». */
  key: string
  /** Имя из выписки, без сумм и номеров. */
  name: string
  /** Списания подряд, от первого к последнему. */
  charges: Charge[]
  /** Последняя сумма. */
  money: Money
  accountId: string
  /** Самая частая категория этих списаний; нет живой — null. */
  categoryId: string | null
  /** Регулярная уже есть, а операции с ней не связаны: заводить нечего, только отметить. */
  twin: Recurring | null
  /** Что отметить по тапу. */
  toMark: Charge[]
}

export type FoundData = RecurringData & {
  specials: readonly SpecialPeriod[]
  /** Операции с живым чеком: учёт о чеках не знает. */
  withReceipt: ReadonlySet<string>
}

type Expense = Charge & { date: string; fits: boolean }

/** Месяц, за который запись, — то же правило, что у `entriesFor`. */
function paidMonth(entry: Entry): string | null {
  if (entry.for && isMonthStr(entry.for)) return entry.for
  return entry.date && isDateStr(entry.date) ? monthOf(entry.date) : null
}

/** На сколько процентов `now` отличается от `was` — без знака. */
const changePercent = (was: number, now: number) => (Math.abs(now - was) * 100) / was

/** Самая короткая дуга календаря, на которой лежат все дни: 30, 31 и 1 — два дня. */
function daySpread(days: ReadonlySet<number>): number {
  const line = [...days].sort((a, b) => a - b)
  const first = line[0] ?? 0
  const gaps = line.map((day, at) => (line[at + 1] ?? first + 31) - day)
  return 31 - Math.max(...gaps)
}

/** Ряд подряд идущих месяцев, который кончается последним списанием. */
function lastRun(expenses: readonly Expense[], shift: number): Charge[] {
  const months = new Map<string, Expense[]>()
  for (const each of expenses) {
    const month = each.entry.for ? each.month : monthOf(addDays(each.date, -shift))
    const list = months.get(month)
    if (list) list.push(each)
    else months.set(month, [each])
  }

  const run: Charge[] = []
  const days = new Set<number>()
  let month = [...months.keys()].reduce((a, b) => (a > b ? a : b), '')
  for (;;) {
    const [one, second] = months.get(month) ?? []
    if (!one || second || !one.fits) break
    const later = run[0]?.entry
    if (later) {
      if (later.accountId !== one.entry.accountId || later.money.currency !== one.entry.money.currency) break
      if (changePercent(one.entry.money.amount, later.money.amount) > STEP_PERCENT) break
    }
    days.add(Number(one.date.slice(8, 10)))
    if (daySpread(days) > DAY_SPREAD) break
    run.unshift({ entry: one.entry, month })
    month = addMonths(month, -1)
  }
  return run
}

/** Самая частая живая расходная категория; поровну — та, что в свежей операции. */
function usualCategory(charges: readonly Charge[], expense: ReadonlySet<string>): string | null {
  const votes = new Map<string, number>()
  for (const { entry } of [...charges].reverse()) {
    if (entry.categoryId && expense.has(entry.categoryId)) votes.set(entry.categoryId, (votes.get(entry.categoryId) ?? 0) + 1)
  }
  let best: string | null = null
  for (const [id, count] of votes) if (best === null || count > (votes.get(best) ?? 0)) best = id
  return best
}

const expenseIds = (categories: readonly Category[]) =>
  new Set(categories.filter((each) => !each.deleted && each.side === 'expense').map((each) => each.id))

/** Всё, что похоже на подписку. Длинные ряды — сверху. */
export function findSubscriptions(data: FoundData, today: string, refused: ReadonlySet<string> = new Set()): Subscription[] {
  const now = monthOf(today)
  const expense = expenseIds(data.categories)
  const templates = new Map(
    data.recurring.filter((each) => !each.deleted && expense.has(each.categoryId)).map((each) => [each.id, each]),
  )
  const named = new Map([...templates.values()].map((each) => [payeeKey(each.name), each]))

  const byPayee = new Map<string, Expense[]>()
  /** Чем уже отмечены операции этого получателя: регулярную могли назвать иначе. */
  const linked = new Map<string, { date: string; recurring: Recurring }>()
  /** «Регулярная и месяц», в котором она уже внесена. */
  const closed = new Set<string>()

  for (const entry of data.entries) {
    if (entry.deleted || entry.period) continue
    const month = paidMonth(entry)
    if (month === null) continue
    if (entry.recurringId) closed.add(`${entry.recurringId}:${month}`)
    if (entry.kind !== 'expense' || !entry.date || !isDateStr(entry.date)) continue
    const key = payeeKey(entry.bankText)
    if (key === null || refused.has(key)) continue

    if (entry.recurringId) {
      const recurring = templates.get(entry.recurringId)
      if (recurring && entry.date >= (linked.get(key)?.date ?? '')) linked.set(key, { date: entry.date, recurring })
      continue
    }
    const fits =
      !isSpecial(entry, data.specials) && !data.withReceipt.has(entry.id) && !entry.refs?.length && entry.money.amount > 0
    const one = { entry, month, date: entry.date, fits }
    const list = byPayee.get(key)
    if (list) list.push(one)
    else byPayee.set(key, [one])
  }

  const found: Subscription[] = []
  for (const [key, expenses] of byPayee) {
    if (expenses.length < RUN_MONTHS) continue
    const straight = lastRun(expenses, 0)
    const shifted = lastRun(expenses, DAY_SPREAD)
    const charges = shifted.length > straight.length ? shifted : straight
    const last = charges.at(-1)?.entry
    if (!last?.date || charges.length < RUN_MONTHS) continue
    // Последнее — в этом месяце или в прошлом: старше — уже отписались.
    if (monthOf(last.date) > now || monthOf(last.date) < addMonths(now, -1)) continue

    const base = {
      key,
      name: payeeName(last.bankText) ?? key,
      charges,
      money: last.money,
      accountId: last.accountId,
      categoryId: usualCategory(charges, expense),
    }
    const byName = named.get(key)
    const twin = byName ?? linked.get(key)?.recurring
    // Закончившаяся — не та же: подписались заново, и шаблон нужен новый.
    const ended = twin?.to !== undefined && twin.to < monthOf(last.date)
    if (twin && !ended && twin.expected.currency === last.money.currency) {
      const paid = (month: string) => closed.has(`${twin.id}:${month}`)
      const toMark = charges.filter(({ month }) => dueIn(twin, month) && !paid(month))
      if (toMark.length > 0) {
        found.push({ ...base, twin, toMark })
        continue
      }
      // Все эти месяцы регулярная закрыта другими списаниями — у получателя
      // две подписки. Одноимённой это не касается: вторую так не назвать.
      if (byName || !charges.every(({ month }) => paid(month))) continue
    }
    found.push({ ...base, twin: null, toMark: charges })
  }

  return found.sort((a, b) => b.charges.length - a.charges.length || a.name.localeCompare(b.name, 'ru'))
}

/** Что записать по тапу. `record` нет — шаблон уже есть, отмечаются одни операции. */
export type Taken = { record: Recurring | null; entries: Entry[] }

/**
 * «Завести» или «Отметить» — по свежему чтению базы (Р-60). Null — предлагать
 * больше нечего: второй быстрый тап или отметка с другого устройства.
 */
export function takeSubscription(
  data: FoundData,
  today: string,
  key: string,
  name: string,
): Taken | { problem: string } | null {
  const found = findSubscriptions(data, today).find((each) => each.key === key)
  if (!found) return null
  if (found.twin) return { record: null, entries: marked(found.toMark, found.twin.id) }

  const made = recurringToWrite(
    data,
    {
      name,
      categoryId: found.categoryId ?? '',
      accountId: found.accountId,
      expected: found.money,
      everyMonths: 1,
      from: found.charges[0]?.month ?? monthOf(today),
    },
    null,
  )
  if ('problem' in made) return made
  return { record: made.record, entries: marked(found.toMark, made.record.id) }
}

/** Отметка регулярной. `for` не затирается, а пишется, только когда платёж ушёл в соседний месяц. */
function marked(charges: readonly Charge[], recurringId: string): Entry[] {
  return charges.map(({ entry, month }) =>
    paidMonth(entry) === month ? { ...entry, recurringId } : { ...entry, recurringId, for: month },
  )
}

// ─── Цена ──────────────────────────────────────────────────────────────────

export type PriceChange = {
  recurring: Recurring
  /** Ожидаемая сумма. */
  was: Money
  /** Новая цена — сумма последнего оплаченного месяца. */
  now: Money
  /** Сумма последнего оплаченного месяца перед новой ценой. */
  before: Money
  /** Первый месяц новой цены. */
  month: string
  /** На сколько в год больше или меньше — без знака. */
  perYear: Money
}

type Paid = { month: string; amount: number; count: number; foreign: boolean }

/**
 * Оплаченные месяцы по порядку. Текущий, где частей и денег пока меньше, чем
 * в прошлый раз, не в счёт: его ещё доплатят.
 */
function settledMonths(months: Iterable<Paid>, now: string): Paid[] {
  const settled: Paid[] = []
  for (const each of [...months].sort((a, b) => a.month.localeCompare(b.month))) {
    const before = settled.at(-1)
    const comparable = before && !before.foreign && !each.foreign
    if (each.month >= now && comparable && each.count < before.count && each.amount < before.amount) continue
    settled.push(each)
  }
  return settled
}

/** Регулярные, у которых новая цена держится и разошлась с ожидаемой (Р-95). */
export function findPriceChanges(
  data: Pick<RecurringData, 'recurring' | 'categories' | 'entries'>,
  today: string,
  seen: Readonly<Record<string, string>> = {},
): PriceChange[] {
  const now = monthOf(today)
  const income = new Set(data.categories.filter((each) => each.side === 'income').map((each) => each.id))
  const templates = new Map(
    data.recurring
      .filter((each) => !each.deleted && !income.has(each.categoryId) && !(each.to && each.to < now) && each.expected.amount > 0)
      .map((each) => [each.id, { recurring: each, months: new Map<string, Paid>() }]),
  )

  for (const entry of data.entries) {
    const template = entry.recurringId ? templates.get(entry.recurringId) : undefined
    if (!template || entry.deleted || entry.period || entry.kind !== 'expense') continue
    const month = paidMonth(entry)
    if (month === null) continue
    const paid = template.months.get(month) ?? { month, amount: 0, count: 0, foreign: false }
    paid.amount += entry.money.amount
    paid.count += 1
    if (entry.money.currency !== template.recurring.expected.currency) paid.foreign = true
    template.months.set(month, paid)
  }

  const found: PriceChange[] = []
  for (const { recurring, months } of templates.values()) {
    const paid = settledMonths(months.values(), now)
    const last = paid.at(-1)
    if (!last || last.foreign) continue
    const { amount: was, currency } = recurring.expected
    if (changePercent(was, last.amount) < PRICE_PERCENT) continue
    // Одинаковые месяцы подряд — одна цена; сравнивается с тем, что было до неё.
    const changedAt = paid.findLastIndex((each) => each.foreign || each.amount !== last.amount)
    const before = paid[changedAt]
    const same = paid.slice(changedAt + 1)
    const first = same[0]
    if (!before || before.foreign || !first) continue
    if (last.amount > was ? last.amount < before.amount : last.amount > before.amount) continue
    // Любой месяц этой цены: выписка за прошлое могла сдвинуть первый.
    if (same.some((each) => seen[recurring.id] === priceMark(each.month, each.amount))) continue
    found.push({
      recurring,
      was: recurring.expected,
      now: { amount: last.amount, currency },
      before: { amount: before.amount, currency },
      month: first.month,
      perYear: { amount: Math.round((Math.abs(last.amount - was) * 12) / recurring.every.months), currency },
    })
  }
  return found.sort((a, b) => a.recurring.order - b.recurring.order || a.recurring.name.localeCompare(b.recurring.name, 'ru'))
}

/**
 * «Обновить сумму» — по свежему чтению базы. Null — цена с тех пор уже другая
 * или обновлена: пишется только то, что человек видел.
 */
export function takePrice(
  data: Pick<RecurringData, 'recurring' | 'categories' | 'entries'>,
  today: string,
  shown: PriceChange,
): Recurring | null {
  const fresh = findPriceChanges(data, today).find((each) => each.recurring.id === shown.recurring.id)
  if (!fresh || fresh.now.amount !== shown.now.amount || fresh.now.currency !== shown.now.currency) return null
  return { ...fresh.recurring, expected: { ...fresh.now }, updatedAt: nowIso() }
}

// ─── Память об отказах ─────────────────────────────────────────────────────

/** Ключи `db.settings`: помнит это устройство, не переименовываются. */
export const FOUND_KEYS = { refused: 'foundNotSubscriptions', seen: 'foundPriceSeen' } as const

type Settings = Pick<KeyValue, 'get' | 'set'>

/** «Понятно» — про первый месяц новой цены и её сумму: следующее изменение скажется снова. */
const priceMark = (month: string, amount: number) => `${month}:${amount}`

export type FoundMemory = {
  /** Ключи получателей, о которых сказано «Не подписка». */
  refused: ReadonlySet<string>
  /** По id регулярной — первый месяц новой цены и сумма, о которых сказано «Понятно». */
  seen: Readonly<Record<string, string>>
}

export async function readFoundMemory(settings: Settings): Promise<FoundMemory> {
  const [refused, seen] = await Promise.all([
    settings.get<string[]>(FOUND_KEYS.refused),
    settings.get<Record<string, string>>(FOUND_KEYS.seen),
  ])
  return { refused: new Set(refused ?? []), seen: seen ?? {} }
}

/** «Не подписка»: больше не предлагать этого получателя. */
export async function refuseSubscription(settings: Settings, key: string): Promise<FoundMemory> {
  const { refused } = await readFoundMemory(settings)
  await settings.set(FOUND_KEYS.refused, [...new Set([...refused, key])])
  return readFoundMemory(settings)
}

/** «Понятно»: не говорить об этом изменении цены. */
export async function hidePrice(settings: Settings, change: PriceChange): Promise<FoundMemory> {
  const { seen } = await readFoundMemory(settings)
  await settings.set(FOUND_KEYS.seen, { ...seen, [change.recurring.id]: priceMark(change.month, change.now.amount) })
  return readFoundMemory(settings)
}
