/**
 * Сверка счёта между снимками (Р-49, Р-79): всё ли записано.
 *
 * Прошлый остаток плюс записанное за срок — столько должно быть; на деле —
 * столько, сколько в снимке. Не сошлось — что-то прошло мимо записей.
 * Остаток при этом из операций не выводится (Р-05): сверка только сравнивает,
 * снимок пишет человек.
 *
 * — **Снимок — конец своего дня.** Срок — от прошлого снимка счёта (последний
 *   строго раньше даты нового): операция в день прошлого не входит, в день
 *   нового — входит.
 * — **Счёт — сумма всех его частей,** отложенный платёж — с минусом.
 * — **Всё в валюте счёта, операции — целиком, без долей:** из кошелька ушла
 *   вся сумма, сколько бы за неё ни вернули друзья.
 * — **Ответа нет — говорится почему,** а не показывается число, которому
 *   нельзя верить.
 *
 * Знает и снимки, и операции, потому лежит здесь: модули капитала и учёта
 * друг про друга не знают.
 */

import type { Account, Balance, Entry } from '../app/model.ts'
import { capitalAccounts, latestOf, usedOf } from '../modules/capital/capital.ts'
import { arrivedAmount, makeEntry, type EntryData, type Made } from '../modules/ledger/entries.ts'
import { majorText } from '../modules/money/money.ts'
import { formatDate, plural } from '../shared/core/dates.ts'

export type CheckData = {
  accounts: readonly Account[]
  entries: readonly Entry[]
  balances: readonly Balance[]
}

/** Ответ сверки — или причина, почему его нет. */
export type Answer =
  /** Прошлого снимка нет. */
  | { kind: 'first' }
  /** Выписка счёта доведена не до даты снимка. */
  | { kind: 'statement'; through: string }
  /** Итог за период пересекает дату одного из снимков. */
  | { kind: 'period' }
  /** Переводы сюда из другой валюты, у которых не указано, сколько пришло. */
  | { kind: 'unknown'; entries: Entry[] }
  | {
      kind: 'counted'
      came: number
      left: number
      expected: number
      /** По скольким записям. */
      count: number
      /** На деле минус должно быть: меньше нуля — ушло мимо записей. Не вписано — null. */
      difference: number | null
    }

export type AccountCheck = {
  account: Account
  /** Дата снимка, который сверяется. */
  date: string
  previous: { date: string; amount: number } | null
  /** Сколько на деле, в валюте счёта; в форме ещё не вписано — null. */
  actual: number | null
  answer: Answer
}

/** Заметка операции, записанной по «Записать разницу». */
export const DIFFERENCE_NOTE = 'разница при сверке'

/** Позже любого дня: последний снимок счёта, какой есть. */
const ANY_DAY = '9999-12-31'

/** По счёту приходят выписки: разницу принесёт следующая, руками она задвоится. */
export function hasStatements(account: Account): boolean {
  return !account.cash && account.loadedThrough !== undefined
}

/** Счёт истории, архивный и на паузе не сверяются и не показываются. */
function checkable(account: Account): boolean {
  return capitalAccounts([account]).length > 0 && !account.archived && !account.pausedSince
}

const totalOf = (found: readonly Balance[]) => usedOf(found).reduce((all, each) => all + each.amount, 0)

/**
 * Сверка счёта на дату: `actual` — сколько на нём на деле. Снимок той же даты
 * не мешает: прошлый — строго раньше. Счёт не сверяется — null.
 */
export function checkAccount(data: CheckData, account: Account, date: string, actual: number | null): AccountCheck | null {
  if (!checkable(account) || !date) return null

  const before = latestOf(data.balances.filter((each) => each.date < date), account.id, date)
  const first = before[0]
  if (!first) return { account, date, previous: null, actual, answer: { kind: 'first' } }

  const previous = { date: first.date, amount: totalOf(before) }
  return { account, date, previous, actual, answer: answerOf(data.entries, account, previous, date, actual) }
}

function answerOf(
  entries: readonly Entry[],
  account: Account,
  previous: { date: string; amount: number },
  date: string,
  actual: number | null,
): Answer {
  if (hasStatements(account) && account.loadedThrough !== undefined && account.loadedThrough < date) {
    return { kind: 'statement', through: account.loadedThrough }
  }

  const own = entries.filter(
    (each) =>
      !each.deleted && (each.accountId === account.id || (each.kind === 'transfer' && each.toAccountId === account.id)),
  )

  const inside: Entry[] = []
  for (const each of own) {
    if (each.period) {
      if (each.period.to <= previous.date || each.period.from > date) continue
      if (each.period.from <= previous.date || each.period.to > date) return { kind: 'period' }
      inside.push(each)
    } else if (each.date && each.date > previous.date && each.date <= date) {
      inside.push(each)
    }
  }

  let came = 0
  let left = 0
  const unknown: Entry[] = []
  for (const each of inside) {
    if (each.accountId === account.id) {
      if (each.kind === 'income') came += each.money.amount
      else left += each.money.amount
      continue
    }
    const arrived = arrivedAmount(each, account.currency)
    if (arrived === null) unknown.push(each)
    else came += arrived
  }
  if (unknown.length > 0) return { kind: 'unknown', entries: unknown }

  const expected = previous.amount + came - left
  return {
    kind: 'counted',
    came,
    left,
    expected,
    count: inside.length,
    difference: actual === null ? null : actual - expected,
  }
}

/**
 * Сверка последнего снимка каждого счёта, по порядку счетов. Счёта без
 * снимков в списке нет. Сверять нечего ни у одного — список пуст: у всех
 * снимок первый.
 */
export function lastChecks(data: CheckData): AccountCheck[] {
  const list = [...data.accounts]
    .sort((a, b) => a.order - b.order)
    .flatMap((account) => {
      const found = latestOf(data.balances, account.id, ANY_DAY)
      const date = found[0]?.date
      const check = date ? checkAccount(data, account, date, totalOf(found)) : null
      return check ? [check] : []
    })
  return list.every((each) => each.answer.kind === 'first') ? [] : list
}

/** Не сошлось: записи есть, а остаток не тот. Без единой записи сверять было нечего. */
export function mismatched({ answer }: AccountCheck): boolean {
  return answer.kind === 'counted' && answer.count > 0 && answer.difference !== null && answer.difference !== 0
}

const settled = ({ answer }: AccountCheck) => answer.kind === 'counted' && answer.difference === 0

/** Итог для заголовка блока. «Сходится» — только если сошлись все, кого можно сверить. */
export function checksHeadline(list: readonly AccountCheck[]): string {
  const wrong = list.filter(mismatched).length
  if (wrong > 0) return `не сошлось: ${wrong}`
  const good = list.filter(settled).length
  const silent = list.filter((each) => !settled(each) && each.answer.kind !== 'first').length
  if (silent === 0) return 'сходится'
  return good > 0 ? `сходится: ${good}, без ответа: ${silent}` : `без ответа: ${silent}`
}

/** «12.12», а другого года — «12.12.2026». */
function shortDate(day: string, near: string): string {
  const full = formatDate(day)
  return day.slice(0, 4) === near.slice(0, 4) ? full.slice(0, 5) : full
}

/** Ответ словами. `money` — сумма в валюте счёта. */
export function answerText({ account, date, answer }: AccountCheck, money: (amount: number) => string): string {
  switch (answer.kind) {
    case 'first':
      return 'сверять не с чем: это первый снимок'
    case 'statement':
      return `выписка по ${shortDate(answer.through, date)} — сверится, когда догрузите`
    case 'period':
      return 'сверить нельзя: итог за период заходит за дату снимка'
    case 'unknown': {
      const count = answer.entries.length
      return `сверить нельзя: у ${count} ${plural(count, ['перевода', 'переводов', 'переводов'])} не указано, сколько пришло`
    }
    case 'counted': {
      const { difference } = answer
      if (difference === null) return expectedText(answer.expected, money)
      if (difference === 0) return 'сходится с записями'
      if (answer.count === 0) return 'записей за это время нет'
      const gap = money(Math.abs(difference))
      const lead = difference < 0 ? `разница ${gap}` : `больше записанного на ${gap}`
      if (hasStatements(account)) return `${lead}: мимо записей или пропуск в выписке`
      return difference < 0 ? `${lead}: прошло мимо записей` : `${lead}: доход или перевод не внесён`
    }
  }
}

const expectedText = (expected: number, money: (amount: number) => string) => `по записям должно быть ${money(expected)}`

/** Строка под суммой счёта в «Новом снимке»: сколько должно быть и что с вписанным. */
export function formText(check: AccountCheck, money: (amount: number) => string): string {
  const { answer } = check
  const text = answerText(check, money)
  // Без единой записи «должно быть» звучало бы упрёком: сравнивать не с чем.
  if (answer.kind !== 'counted' || answer.difference === null ||(answer.count === 0 && answer.difference !== 0)) return text
  return `${expectedText(answer.expected, money)} · ${text}`
}

/** Можно ли записать разницу операцией: она есть, и выписка её не принесёт. */
export function recordable({ account, answer }: AccountCheck): boolean {
  return !hasStatements(account) && answer.kind === 'counted' && answer.difference !== null && answer.difference !== 0
}

/** Чем станет разница: меньше записанного — расход, больше — доход. */
export function differenceSide(difference: number): 'expense' | 'income' {
  return difference < 0 ? 'expense' : 'income'
}

/**
 * «Записать разницу» — операция на неё днём снимка.
 *
 * Данные — свежим чтением базы, а не с экрана (Р-60): второй тап приходит
 * раньше перерисовки, и тогда разницы уже нет — null, писать нечего. `seen` —
 * что человек видел на кнопке: числа успели измениться — вопрос, а не запись.
 */
export function differenceEntry(
  data: CheckData & EntryData,
  seen: AccountCheck,
  categoryId: string,
): Made | null {
  const now = lastChecks(data).find((each) => each.account.id === seen.account.id)
  if (seen.answer.kind !== 'counted') return null
  if (now?.date === seen.date && now.answer.kind === 'counted' && now.answer.difference === 0) return null
  if (
    !now ||
    !recordable(now) ||
    now.answer.kind !== 'counted' ||
    now.answer.difference === null ||
    now.date !== seen.date ||
    now.answer.difference !== seen.answer.difference
  ) {
    return { problem: 'числа изменились — посмотрите сверку ещё раз' }
  }

  const { account } = now
  const currency = data.currencies.find((each) => each.code === account.currency && !each.deleted)
  if (!currency) return { problem: `валюты ${account.currency} нет в справочнике` }
  return makeEntry(
    {
      kind: differenceSide(now.answer.difference),
      accountId: account.id,
      amount: majorText(Math.abs(now.answer.difference), currency.decimals),
      date: now.date,
      categoryId,
      note: DIFFERENCE_NOTE,
    },
    data,
  )
}
