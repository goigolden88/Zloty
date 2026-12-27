/**
 * Записи учёта: операция, перевод между своими счетами и итог периода —
 * заведение и правила (Р-02, Р-12).
 *
 * Чистые функции, без React и без базы. Правил здесь больше, чем кажется,
 * и каждое стоит за решением:
 *
 * — **сумма всегда положительная, направление даёт `kind`** (Р-12, п. 7):
 *   знака в модели нет вовсе, иначе правда о направлении лежала бы в двух
 *   местах и однажды разошлась;
 * — **перевод — одна запись, не доход и не расход** (Р-12, п. 3); движение
 *   внутри одного счёта не записывается вовсе — оно ничего не меняет;
 * — **итог периода держит `period` вместо `date`**, счёт обязателен,
 *   категория — нет (Р-12, п. 6);
 * — **на один счёт в одном периоде — либо итог, либо операции** (Р-02).
 *   Это единственное правило, которое нельзя проверить по одной записи:
 *   ему нужно всё, что уже лежит на этом счёте.
 *
 * Внесённая руками запись **не получает `ext`**: он пишется только импортом
 * и только один раз (Р-12, п. 4). Поэтому руками вносят лишь то, чего в
 * выписке не будет, — наличные; иначе выйдет дубль (Р-12, «Цена», п. 2).
 */

import { formatDate, lastDayOf, nowIso } from '../../shared/core/dates.ts'
import type { FieldOf } from '../../shared/core/edited.ts'
import { ulid } from '../../shared/core/id.ts'
import type { Account, Currency, CurrencyCode, Entry, Money } from '../../app/model.ts'
import { majorText, parseAmount } from '../money/money.ts'

/** Что вводит человек. Сумма — строкой, как он её написал: «1 234,56». */
export type EntryDraft = {
  kind: Entry['kind']
  accountId: string
  amount: string
  /** ГГГГ-ММ-ДД — операция. Итог периода даты не имеет. */
  date?: string
  /** ЧЧ:ММ, если известно. */
  time?: string
  /** Итог периода вместо даты. */
  period?: { from: string; to: string }
  categoryId?: string
  toAccountId?: string
  /** «Сколько пришло» — у перевода между валютами, в валюте второго счёта (Р-79). */
  toAmount?: string
  special?: boolean
  /** ГГГГ-ММ — «за какой период» (Р-06). */
  for?: string
  note?: string
}

/** Справочники, без которых запись не проверить. */
export type EntryData = {
  accounts: readonly Account[]
  currencies: readonly Currency[]
  categories: readonly { id: string; side: 'expense' | 'income'; deleted?: boolean }[]
  entries: readonly Entry[]
}

export type Made = { entry: Entry } | { problem: string }

const DATE = /^\d{4}-\d{2}-\d{2}$/
const MONTH = /^\d{4}-\d{2}$/
const TIME = /^\d{2}:\d{2}$/

/**
 * Валюта, в которой пришло, — если у счетов перевода они разные (Р-79).
 * Одинаковые или второй счёт не указан — null: спрашивать нечего.
 */
export function arrivalCurrency(
  accounts: readonly Account[],
  accountId: string | undefined,
  toAccountId: string | undefined,
): CurrencyCode | null {
  const from = accounts.find((each) => each.id === accountId)
  const to = accounts.find((each) => each.id === toAccountId)
  return from && to && from.currency !== to.currency ? to.currency : null
}

/** «Сколько пришло» после смены второго счёта: у другой валюты прежняя сумма неверна — пусто. */
export function toAmountAfter(accounts: readonly Account[], wasId: string, nextId: string, toAmount: string): string {
  const currencyOf = (id: string) => accounts.find((each) => each.id === id)?.currency
  return currencyOf(wasId) === currencyOf(nextId) ? toAmount : ''
}

/**
 * Сколько перевод принёс на второй счёт в его валюте (Р-79). Валюты разные,
 * а «сколько пришло» не указано — null: складывать рубли с долларами нельзя.
 */
export function arrivedAmount(entry: Entry, currency: CurrencyCode): number | null {
  if (entry.money.currency === currency) return entry.money.amount
  return entry.toMoney?.currency === currency ? entry.toMoney.amount : null
}

/**
 * Собрать запись из введённого — или сказать, что не так.
 *
 * Возвращает одно из двух, а не бросает: причина показывается человеку
 * в форме, а не в журнале ошибок.
 */
export function makeEntry(draft: EntryDraft, data: EntryData, id: string = ulid()): Made {
  const account = data.accounts.find((each) => each.id === draft.accountId && !each.deleted)
  if (!account) return { problem: 'не выбран счёт' }

  const currency = data.currencies.find((each) => each.code === account.currency && !each.deleted)
  if (!currency) return { problem: `валюты ${account.currency} нет в справочнике` }

  const parsed = parseAmount(draft.amount, currency.decimals)
  if (!parsed) return { problem: 'сумма — положительное число: 1234,56. Знак не ставится' }
  if (parsed.amount === 0) return { problem: 'сумма — больше нуля' }

  // Ровно одно из двух: операция с датой или итог периода. Запись без того
  // и другого негде разместить в раскладке, а с тем и другим — непонятно,
  // чем она является.
  const when = whenProblem(draft)
  if (when) return { problem: when }

  if (draft.time && !TIME.test(draft.time)) return { problem: 'время — ЧЧ:ММ' }
  if (draft.for && !MONTH.test(draft.for)) return { problem: '«за какой период» — ГГГГ-ММ' }

  const kindProblem = checkKind(draft, data, account)
  if (kindProblem) return { problem: kindProblem }

  const arrival = arrivalOf(draft, data)
  if (arrival && 'problem' in arrival) return arrival

  const clash = periodClash(draft, data, account.id, id)
  if (clash) return { problem: clash }

  const entry: Entry = {
    id,
    updatedAt: nowIso(),
    kind: draft.kind,
    accountId: account.id,
    money: { amount: parsed.amount, currency: account.currency },
  }

  if (draft.date) entry.date = draft.date
  if (draft.period) entry.period = draft.period
  if (draft.time) entry.time = draft.time
  if (draft.categoryId && draft.kind !== 'transfer') entry.categoryId = draft.categoryId
  if (draft.toAccountId && draft.kind === 'transfer') entry.toAccountId = draft.toAccountId
  if (arrival) entry.toMoney = arrival.money
  if (draft.special) entry.special = true
  if (draft.for) entry.for = draft.for
  if (draft.note?.trim()) entry.note = draft.note.trim()

  return { entry }
}

/** «Сколько пришло» из черновика. Не вписано или спрашивать нечего — null. */
function arrivalOf(draft: EntryDraft, data: EntryData): { money: Money } | { problem: string } | null {
  if (draft.kind !== 'transfer' || !draft.toAmount?.trim()) return null
  const code = arrivalCurrency(data.accounts, draft.accountId, draft.toAccountId)
  if (!code) return null
  const currency = data.currencies.find((each) => each.code === code && !each.deleted)
  if (!currency) return { problem: `валюты ${code} нет в справочнике` }
  const parsed = parseAmount(draft.toAmount, currency.decimals)
  if (!parsed || parsed.amount === 0) return { problem: `«сколько пришло» — число больше нуля в ${code}, или оставьте пустым` }
  return { money: { amount: parsed.amount, currency: code } }
}

/**
 * Правка записи.
 *
 * **Ключ импорта и исходная строка выписки остаются как были** (Р-12, п. 4):
 * `ext` пишется один раз и не меняется никогда. Ровно поэтому правка
 * безопасна — поправленная категория не ломает ловлю повторов, и та же
 * выписка, загруженная снова, не принесёт дубль.
 *
 * Это единственный способ починить раскладку, которую беседа сделала не так
 * (02-Код, «Известные слабые места»): удалить и внести заново нельзя —
 * внесённое руками ключа не имеет, и следующая выписка его удвоит.
 */
export function editEntry(entry: Entry, draft: EntryDraft, data: EntryData): Made {
  const made = makeEntry(draft, data, entry.id)
  if ('problem' in made) return made

  const next = made.entry
  if (entry.ext) next.ext = entry.ext
  if (entry.bankText) next.bankText = entry.bankText
  if (entry.recurringId) next.recurringId = entry.recurringId
  if (entry.refs) next.refs = entry.refs
  return { entry: next }
}

/** Сумма — в валюте счёта, пришедшее — в валюте второго: порознь они неверны. */
const SUM_FIELDS = ['accountId', 'money', 'toAccountId', 'toMoney'] as const
/** День, время и период: операция и итог — одно вместо другого. */
const WHEN_FIELDS = ['date', 'time', 'period'] as const

/**
 * Какие поля берутся из формы все сразу, если изменено одно (Р-102).
 * `versions` — открытая запись, набранная и лежащая в базе.
 *
 * Вид тянет за собой категорию, «особую» и счета — всё, что есть не у каждого
 * вида. Но только когда вид где-то сменили: иначе правка категории здесь
 * стирала бы сумму, поправленную в другом окне.
 */
export function entryTogether(versions: readonly Entry[]): readonly (readonly FieldOf<Entry>[])[] {
  const sameKind = versions.every((each) => each.kind === versions[0]?.kind)
  return sameKind ? [SUM_FIELDS, WHEN_FIELDS] : [['kind', 'categoryId', 'special', ...SUM_FIELDS], WHEN_FIELDS]
}

/** Почему такую запись хранить нельзя — те же правила, что у формы, но по готовой записи (Р-102). */
export function entryProblem(entry: Entry, data: EntryData): string | null {
  const decimalsOf = (code: string | undefined) =>
    data.currencies.find((each) => each.code === code && !each.deleted)?.decimals ?? 2
  const made = makeEntry(draftOf(entry, decimalsOf(entry.money.currency), decimalsOf(entry.toMoney?.currency)), data, entry.id)
  if ('problem' in made) return made.problem
  return made.entry.money.currency === entry.money.currency ? null : 'сумма — не в валюте счёта'
}

/**
 * Что показать в форме правки: запись обратно в то, что вводят.
 * `toDecimals` — знаки валюты второго счёта, для «сколько пришло».
 */
export function draftOf(entry: Entry, decimals: number, toDecimals: number = decimals): EntryDraft {
  const draft: EntryDraft = {
    kind: entry.kind,
    accountId: entry.accountId,
    amount: majorText(entry.money.amount, decimals),
  }
  if (entry.date) draft.date = entry.date
  if (entry.period) draft.period = entry.period
  if (entry.time) draft.time = entry.time
  if (entry.categoryId) draft.categoryId = entry.categoryId
  if (entry.toAccountId) draft.toAccountId = entry.toAccountId
  if (entry.toMoney) draft.toAmount = majorText(entry.toMoney.amount, toDecimals)
  if (entry.special) draft.special = true
  if (entry.for) draft.for = entry.for
  if (entry.note) draft.note = entry.note
  return draft
}

/**
 * Поля формы записи. Вид и «это итог» — разные вещи: итог бывает и расхода,
 * и дохода, и открытый на правку итог дохода обязан им остаться.
 */
export type EntryFields = {
  kind: Entry['kind']
  /** Итог за период: в дело идут `from` и `to`, а не `date`. */
  total: boolean
  accountId: string
  toAccountId: string
  amount: string
  /** «Сколько пришло» — видно, только когда валюты счетов разные (Р-79). */
  toAmount: string
  date: string
  /** Поля в форме у него нет: время операции из выписки правка сохраняет. */
  time: string
  from: string
  to: string
  categoryId: string
  special: boolean
  forMonth: string
  note: string
}

/** С чего форма начинается: запись, которую правят, а чего в ней нет — из предложенного. */
export function fieldsOf(
  was: EntryDraft | null,
  offer: Pick<EntryFields, 'accountId' | 'date' | 'from' | 'to'>,
): EntryFields {
  return {
    kind: was?.kind ?? 'expense',
    total: was?.period !== undefined,
    accountId: was?.accountId ?? offer.accountId,
    toAccountId: was?.toAccountId ?? '',
    amount: was?.amount ?? '',
    toAmount: was?.toAmount ?? '',
    date: was?.date ?? offer.date,
    time: was?.time ?? '',
    from: was?.period?.from ?? offer.from,
    to: was?.period?.to ?? offer.to,
    categoryId: was?.categoryId ?? '',
    special: was?.special === true,
    forMonth: was?.for ?? '',
    note: was?.note ?? '',
  }
}

/**
 * Внесённое руками, последнее — первым: по нему форма предлагает счёт (Р-73),
 * недавние и частые категории (Р-106).
 *
 * Порядок — по `id`: ULID растёт со временем внесения, а дата говорит
 * о покупке. Не рука — выписка (`ext`), регулярная, операция из чека
 * (`byReceipt`: про чеки учёт не знает) и удалённая.
 */
function handMade(entries: readonly Entry[], byReceipt: (entry: Entry) => boolean): Entry[] {
  return entries
    .filter((each) => !each.deleted && !each.ext && !each.recurringId && !byReceipt(each))
    .sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
}

/**
 * Счёт, который предлагает форма новой записи (Р-73): тот, на который
 * последний раз внесли руками. В поездке это местные наличные, а не первый
 * счёт списка. Нет такой записи или её счёт не предлагается (архив) —
 * первый из предложенных.
 */
export function offeredAccountId(
  offered: readonly Account[],
  entries: readonly Entry[],
  byReceipt: (entry: Entry) => boolean,
): string {
  const last = handMade(entries, byReceipt)[0]
  const account = offered.find((each) => each.id === last?.accountId) ?? offered[0]
  return account?.id ?? ''
}

/** Сколько недавних предлагает форма новой операции (Р-106). */
export const RECENT_MAX = 5

/** Сколько категорий в форме — кнопками, а не только в списке (Р-106). */
export const CATEGORY_CHIPS = 6

/**
 * Недавние (Р-106): последние внесённые руками расходы и доходы, без повторов —
 * тот же счёт, вид, категория, заметка и сумма дают одну строку.
 *
 * `offered` — чем новой записи можно пользоваться: действующие счета
 * и категории. С архивным или удалённым счётом или категорией не предлагается:
 * такую запись форма не собрала бы. То же — если у счёта с тех пор сменили
 * валюту: прежняя сумма стала бы суммой в другой.
 */
export function recentEntries(
  offered: {
    accounts: readonly Account[]
    categories: readonly { id: string; side: 'expense' | 'income' }[]
  },
  entries: readonly Entry[],
  byReceipt: (entry: Entry) => boolean,
  max: number = RECENT_MAX,
): Entry[] {
  const found = new Map<string, Entry>()
  for (const entry of handMade(entries, byReceipt)) {
    if (found.size >= max) break
    if (entry.kind === 'transfer' || entry.period) continue
    const account = offered.accounts.find((each) => each.id === entry.accountId)
    if (account?.currency !== entry.money.currency) continue
    if (!offered.categories.some((each) => each.id === entry.categoryId && each.side === entry.kind)) continue
    const key = JSON.stringify([entry.accountId, entry.kind, entry.categoryId, entry.note ?? '', entry.money.amount])
    if (!found.has(key)) found.set(key, entry)
  }
  return [...found.values()]
}

/**
 * Поля формы по недавней (Р-106). Дата — предложенная новой операции (`start`),
 * а не прошлая. «Особая», «за какой месяц» и связь с долгом не копируются:
 * они про ту трату, а не про такую же.
 */
export function fieldsOfRecent(entry: Entry, decimals: number, start: EntryFields): EntryFields {
  return {
    ...emptied(start),
    kind: entry.kind,
    total: false,
    accountId: entry.accountId,
    toAccountId: '',
    amount: majorText(entry.money.amount, decimals),
    categoryId: entry.categoryId ?? '',
    note: entry.note ?? '',
  }
}

/** «Записать и ещё» (Р-106): вид, счёт и дата прежние, остальное пусто. */
export function emptied(fields: EntryFields): EntryFields {
  return { ...fields, amount: '', toAmount: '', time: '', categoryId: '', special: false, forMonth: '', note: '' }
}

/**
 * Категории кнопками (Р-106): сперва самые частые у внесённых руками этого
 * вида, при равенстве — и когда истории нет — по порядку справочника.
 * `offered` — действующие категории одного вида, уже по порядку.
 */
export function frequentCategories<T extends { id: string }>(
  offered: readonly T[],
  kind: Entry['kind'],
  entries: readonly Entry[],
  byReceipt: (entry: Entry) => boolean,
  max: number = CATEGORY_CHIPS,
): T[] {
  const times = new Map<string, number>()
  for (const { kind: its, categoryId } of handMade(entries, byReceipt)) {
    if (its === kind && categoryId) times.set(categoryId, (times.get(categoryId) ?? 0) + 1)
  }
  return [...offered].sort((a, b) => (times.get(b.id) ?? 0) - (times.get(a.id) ?? 0)).slice(0, max)
}

/** Поля формы — в черновик. Чего у вида не бывает, в черновик не идёт: «особая» — только у расхода. */
export function draftOfFields(fields: EntryFields): EntryDraft {
  const { kind } = fields
  const draft: EntryDraft = { kind, accountId: fields.accountId, amount: fields.amount }
  if (fields.total) draft.period = { from: fields.from, to: fields.to }
  else draft.date = fields.date
  if (fields.time) draft.time = fields.time
  if (fields.categoryId && kind !== 'transfer') draft.categoryId = fields.categoryId
  if (fields.toAccountId && kind === 'transfer') draft.toAccountId = fields.toAccountId
  if (fields.toAmount.trim() && kind === 'transfer') draft.toAmount = fields.toAmount
  if (fields.special && kind === 'expense') draft.special = true
  if (fields.forMonth) draft.for = fields.forMonth
  if (fields.note.trim()) draft.note = fields.note
  return draft
}

function whenProblem(draft: EntryDraft): string | null {
  const hasDate = Boolean(draft.date)
  const hasPeriod = Boolean(draft.period)
  if (hasDate && hasPeriod) return 'запись бывает или на дату, или за период — не то и другое сразу'
  if (!hasDate && !hasPeriod) return 'не указана дата'

  if (draft.date && !DATE.test(draft.date)) return 'дата — ГГГГ-ММ-ДД'
  if (draft.period) {
    const { from, to } = draft.period
    if (!DATE.test(from) || !DATE.test(to)) return 'границы периода — ГГГГ-ММ-ДД'
    if (from > to) return 'период кончается раньше, чем начинается'
  }
  return null
}

function checkKind(draft: EntryDraft, data: EntryData, account: Account): string | null {
  if (draft.kind === 'transfer') {
    if (draft.categoryId) return 'у перевода между своими счетами категории нет: это не расход и не доход'
    if (draft.toAccountId) {
      if (draft.toAccountId === account.id) {
        return 'движение внутри одного счёта не записывается: остатка счёта оно не меняет'
      }
      const other = data.accounts.find((each) => each.id === draft.toAccountId && !each.deleted)
      if (!other) return 'второго счёта нет в справочнике'
    }
    if (draft.special) return 'особой бывает трата, а не перевод'
    return null
  }

  // У итога периода категория необязательна (Р-12): в таблице её и не было.
  if (!draft.categoryId) return draft.period ? null : 'не выбрана категория'

  const category = data.categories.find((each) => each.id === draft.categoryId && !each.deleted)
  if (!category) return 'категории нет в справочнике'
  if (category.side !== draft.kind) {
    return category.side === 'income'
      ? 'это доходная категория, а запись — расход'
      : 'это расходная категория, а запись — доход'
  }
  return null
}

// ─── «Либо итог, либо операции» (Р-02) ─────────────────────────────────────

/** Пересекаются ли два отрезка дат. Границы включительно. */
function overlap(a: { from: string; to: string }, b: { from: string; to: string }): boolean {
  return a.from <= b.to && b.from <= a.to
}

/** Отрезок, который занимает запись: у операции — один день. */
function span(entry: Entry): { from: string; to: string } | null {
  if (entry.period) return entry.period
  if (entry.date) return { from: entry.date, to: entry.date }
  return null
}

/**
 * Итог периода и операции на одном счёте в одном промежутке — двойной счёт
 * (Р-02, «Известные слабые места»). Здесь он и ловится: до записи, с
 * объяснением, а не сводкой расхода вдвое больше настоящего.
 *
 * **Столкновением считаются только записи одной природы** (Р-14): того же
 * вида и с тем же признаком «особая». Разные природы в одном периоде — это
 * не двойной счёт, а разбивка:
 *
 * — итог расхода и доход того же периода говорят о разном, и запретить
 *   второе значило бы, что в период с итогом дохода вообще не внести;
 * — обычный итог и особый итог того же периода — ровно то, как устроен лист
 *   расходов прежней таблицы: три столбца по частоте трат. Без этой разбивки
 *   «обычный месяц» на истории был бы завышен на все особые траты — то
 *   самое число, ради которого история и переносится (Р-07).
 *
 * Переводы не в счёт вовсе: они не расход и не доход.
 */
export function periodClash(
  draft: EntryDraft,
  data: EntryData,
  accountId: string,
  selfId?: string,
): string | null {
  const mine = draft.period ?? (draft.date ? { from: draft.date, to: draft.date } : null)
  if (!mine) return null
  if (draft.kind === 'transfer') return null

  // При правке запись не спорит сама с собой: иначе поправить у итога
  // периода заметку было бы нельзя — он сталкивался бы с собой же.
  const onAccount = data.entries.filter(
    (each) =>
      !each.deleted &&
      each.id !== selfId &&
      each.accountId === accountId &&
      each.kind === draft.kind &&
      Boolean(each.special) === Boolean(draft.special),
  )

  if (draft.period) {
    const hit = onAccount.find((each) => {
      const its = each.period ? null : span(each)
      return its !== null && overlap(mine, its)
    })
    if (hit) {
      return (
        `на этом счёте внутри периода уже есть операции (например, за ${formatDate(hit.date ?? '')}). ` +
        'На один счёт в одном периоде — либо итог, либо операции'
      )
    }
    const twin = onAccount.find((each) => each.period && overlap(mine, each.period))
    if (twin) {
      return (
        `на этом счёте уже есть такой же итог за ${formatDate(twin.period?.from ?? '')} — ` +
        `${formatDate(twin.period?.to ?? '')}, и периоды пересекаются`
      )
    }
    return null
  }

  const cover = onAccount.find((each) => each.period && overlap(mine, each.period))
  if (cover) {
    return (
      `этот день на этом счёте уже покрыт итогом за ${formatDate(cover.period?.from ?? '')} — ` +
      `${formatDate(cover.period?.to ?? '')}. Либо итог, либо операции`
    )
  }
  return null
}

// ─── Чтение ────────────────────────────────────────────────────────────────

/** Записи месяца: операции — по дате, итоги — те, что месяц задевают. */
export type MonthEntries = {
  /** Операции и переводы с датой внутри месяца. */
  operations: Entry[]
  /** Итоги периодов, пересекающихся с месяцем. По месяцам они не дробятся (Р-12). */
  periods: Entry[]
}

export function entriesOfMonth(entries: readonly Entry[], month: string): MonthEntries {
  // Границы сравниваются как строки, поэтому 31-е годится и февралю:
  // несуществующей даты в данных нет, а всякая настоящая дата февраля
  // меньше «ГГГГ-02-31».
  const bounds = { from: `${month}-01`, to: `${month}-31` }

  const live = entries.filter((each) => !each.deleted)
  const operations = live
    .filter((each) => each.date?.startsWith(`${month}-`))
    .sort(byTime)
  const periods = live.filter((each) => each.period && overlap(bounds, each.period))

  return { operations, periods }
}

/**
 * Позже — выше. Время есть не у всех записей (Р-12): банк его даёт не
 * всегда, и без времени запись встаёт в начало своего дня, а не теряется.
 * При равенстве порядок даёт id: ULID сортируется по времени создания.
 */
function byTime(a: Entry, b: Entry): number {
  const date = (b.date ?? '').localeCompare(a.date ?? '')
  if (date !== 0) return date
  const time = (b.time ?? '').localeCompare(a.time ?? '')
  if (time !== 0) return time
  return b.id.localeCompare(a.id)
}

/**
 * Последний день, за который на счёте есть операции. Нужен промпту импорта
 * (Р-12, п. 5): с этого дня человек берёт следующую выписку.
 *
 * **Переводы не считаются.** Перевод со счёта мог приехать из выписки
 * другого счёта: одно движение — одна запись (Р-19), и пишется она со
 * стороны отправителя, откуда бы её ни прочитали. Если считать и их, то
 * счёт, чья выписка кончилась первого числа, получил бы «загружено по
 * восемнадцатое» — по чужому переводу, — и следующая выписка началась бы
 * с восемнадцатого, потеряв две недели своих трат. Расход и доход такого
 * не умеют: они бывают только в выписке своего счёта.
 */
export function lastDayOn(entries: readonly Entry[], accountId: string): string | null {
  let last: string | null = null
  for (const entry of entries) {
    if (entry.deleted || entry.accountId !== accountId || entry.kind === 'transfer') continue
    const day = entry.date ?? entry.period?.to ?? null
    if (day && (last === null || day > last)) last = day
  }
  return last
}

/**
 * По какое число доведены выписки целиком (Р-26).
 *
 * **Это факт, а не вывод.** Выписка сама говорит, по какой день она
 * составлена, — раздел `checks` (Р-16), — и импорт записывает это на счёт,
 * когда сверка сошлась. Выводить срок из записей нельзя: две попытки это
 * доказали. Счёт, на котором в этом месяце только переводили, по записям
 * выглядит отставшим на три недели, хотя выписка загружена до вчера.
 *
 * Берётся счёт, отставший сильнее всех: пока отстал хотя бы один, расход
 * этих дней неизвестен. Счета без отметки — наличные и всё, что вносится
 * руками, — срока не задают: выписок по ним не бывает.
 */
export function recordedThrough(accounts: readonly Account[]): Recorded | null {
  let earliest: Recorded | null = null

  for (const account of accounts) {
    if (account.deleted || account.archived || account.ledgerOnly) continue
    const day = account.loadedThrough
    if (!day) continue
    if (earliest === null || day < earliest.day) earliest = { day, account }
  }

  return earliest
}

export type Recorded = {
  /** День, по который доведены все выписки. */
  day: string
  /** Счёт, чья выписка отстала сильнее всех: его и надо догрузить. */
  account: Account
}

/** Срок месяца без счетов на паузе — и сами эти счета (Р-62). */
export type MonthRecorded = {
  /** Как у `recordedThrough`, но без счетов на паузе. Null — срока не задаёт ни один счёт. */
  recorded: Recorded | null
  /** Счета на паузе, которые срок задавали бы: их называют рядом с числами. */
  paused: Account[]
}

/**
 * Срок «Месяца» и отчёта (Р-62): то же правило, что у `recordedThrough`,
 * но счёт на паузе — банк недоступен — его не задаёт. Иначе один банк,
 * недоступный неделями, держит весь месяц: сравнения урезаны до его дня,
 * а следующий месяц — «записей нет вовсе».
 *
 * Молча счёт не выпадает: он возвращается списком, и «Месяц» называет его
 * строкой с основанием. Срез итогов берёт `recordedThrough`, как прежде.
 */
export function monthRecorded(accounts: readonly Account[]): MonthRecorded {
  const counted = accounts.filter((each) => !each.deleted && !each.archived && !each.ledgerOnly && each.loadedThrough)
  const paused = counted.filter((each) => each.pausedSince)
  return { recorded: recordedThrough(counted.filter((each) => !each.pausedSince)), paused }
}

/**
 * Счета на паузе, которых не хватает именно этому месяцу: пауза началась
 * раньше его последнего дня. Месяц, целиком загруженный до паузы, о ней
 * не говорит — в нём всё есть.
 */
export function pausedIn(paused: readonly Account[], month: string): Account[] {
  const last = lastDayOf(month)
  return paused.filter((each) => each.pausedSince !== undefined && each.pausedSince < last)
}

