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
 * Тем же расчётом — сколько на счёте без выписок сейчас (Р-110, `accountNow`).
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

/** Сколько на счёте без выписок сейчас, по записям, — или почему не посчитать (Р-110). */
export type AccountNow = {
  /** Последний снимок счёта не позже сегодня: от него и считается. */
  since: string
  today: string
  /** В снимке есть отложенный платёж: число — за его вычетом (Р-35). */
  deferred: boolean
  answer: Extract<Answer, { kind: 'counted' | 'period' | 'unknown' }>
}

/**
 * Последний снимок и записанное после него по сегодня — тем же расчётом, что
 * «должно быть» в форме снимка. Подсказка: никуда не пишется, в капитал
 * не входит и снимок не заменяет (Р-05, Р-110).
 *
 * null — сказать нечего: счёт с выписками, архивный, на паузе или счёт
 * истории, снимка нет, после снимка ничего не записано. Снимок от сегодня —
 * тоже: он и есть последнее известное, срок после него пуст.
 */
export function accountNow(data: CheckData, account: Account, today: string): AccountNow | null {
  if (!account.cash || !checkable(account)) return null

  // Не `checkAccount`: он берёт снимок строго раньше даты и сегодняшний пропустил бы.
  const found = latestOf(data.balances, account.id, today)
  const since = found[0]?.date
  if (!since || since === today) return null

  const answer = answerOf(data.entries, account, { date: since, amount: totalOf(found) }, today, null)
  if (answer.kind === 'first' || answer.kind === 'statement') return null
  if (answer.kind === 'counted' && answer.count === 0) return null
  return { since, today, deferred: usedOf(found).some((each) => each.amount < 0), answer }
}

/** Строка под счётом на «Капитале». `money` — сумма в валюте счёта. */
export function nowText({ since, today, deferred, answer }: AccountNow, money: (amount: number) => string): string {
  if (answer.kind !== 'counted') return `по записям не посчитать: ${obstacleText(answer)}`
  const less = deferred ? ' за вычетом отложенного платежа' : ''
  // После «≈» — неразрывный пробел: на узком телефоне знак не отрывается от числа.
  return `по записям сейчас ≈ ${money(answer.expected)}${less}, снимок от ${shortDate(since, today)}`
}

/** Записанное по счёту за срок, в его валюте: операции целиком, без долей. */
export type AccountFlow = {
  /** Записи срока: операции, переводы и итоги периодов, целиком попавшие в него. */
  entries: Entry[]
  income: number
  expense: number
  /** Переводы между своими счетами: сюда и отсюда. */
  arrived: number
  sent: number
  /** Итоги за период, заходящие за край срока: в суммы не вошли. */
  crossing: Entry[]
  /** Переводы сюда без «сколько пришло»: в `arrived` не вошли. */
  unknown: Entry[]
}

/**
 * Записи счёта после дня `after` и по день `through` включительно: снимок —
 * конец своего дня. Одна функция у сверки и у раскладки капитала
 * (`capital-change.ts`), чтобы они не разошлись.
 */
export function flowBetween(entries: readonly Entry[], account: Account, after: string, through: string): AccountFlow {
  const flow: AccountFlow = { entries: [], income: 0, expense: 0, arrived: 0, sent: 0, crossing: [], unknown: [] }

  for (const each of entries) {
    if (each.deleted) continue
    const own = each.accountId === account.id
    if (!own && !(each.kind === 'transfer' && each.toAccountId === account.id)) continue

    if (each.period) {
      if (each.period.to <= after || each.period.from > through) continue
      if (each.period.from <= after || each.period.to > through) {
        flow.crossing.push(each)
        continue
      }
    } else if (!each.date || each.date <= after || each.date > through) {
      continue
    }

    flow.entries.push(each)
    if (own) {
      if (each.kind === 'income') flow.income += each.money.amount
      else if (each.kind === 'expense') flow.expense += each.money.amount
      else flow.sent += each.money.amount
      continue
    }
    const arrived = arrivedAmount(each, account.currency)
    if (arrived === null) flow.unknown.push(each)
    else flow.arrived += arrived
  }
  return flow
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

  const flow = flowBetween(entries, account, previous.date, date)
  if (flow.crossing.length > 0) return { kind: 'period' }
  if (flow.unknown.length > 0) return { kind: 'unknown', entries: flow.unknown }

  const came = flow.income + flow.arrived
  const left = flow.expense + flow.sent
  const expected = previous.amount + came - left
  return {
    kind: 'counted',
    came,
    left,
    expected,
    count: flow.entries.length,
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

/** Что в записях не даёт посчитать: одни слова у сверки и у «сейчас». */
function obstacleText(answer: Extract<Answer, { kind: 'period' | 'unknown' }>): string {
  if (answer.kind === 'period') return 'итог за период заходит за дату снимка'
  const count = answer.entries.length
  return `у ${count} ${plural(count, ['перевода', 'переводов', 'переводов'])} не указано, сколько пришло`
}

/** Ответ словами. `money` — сумма в валюте счёта. */
export function answerText({ account, date, answer }: AccountCheck, money: (amount: number) => string): string {
  switch (answer.kind) {
    case 'first':
      return 'сверять не с чем: это первый снимок'
    case 'statement':
      return `выписка по ${shortDate(answer.through, date)} — сверится, когда догрузите`
    case 'period':
    case 'unknown':
      return `сверить нельзя: ${obstacleText(answer)}`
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

/**
 * Строка под суммой счёта в «Новом снимке»: сколько должно быть и что с вписанным.
 *
 * `untouched` — в полях счёта прошлые суммы: он ещё не пересчитан, и разница
 * с записями — не пропажа, о ней ни слова (Р-88).
 */
export function formText(check: AccountCheck, money: (amount: number) => string, untouched: boolean): string {
  const { answer } = check
  const text = answerText(check, money)
  // Без единой записи «должно быть» звучало бы упрёком: сравнивать не с чем.
  if (answer.kind !== 'counted' || answer.difference === null || (answer.count === 0 && answer.difference !== 0)) return text
  const expected = expectedText(answer.expected, money)
  if (untouched && answer.difference !== 0) return expected
  return `${expected} · ${text}`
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
