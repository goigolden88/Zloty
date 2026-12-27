/**
 * Чек и его операция (Р-63, п. 6–7): кого чек ищет, когда цепляется сам,
 * когда создаёт операцию и что записать по кнопке.
 *
 * Сводит учёт и чеки, потому лежит здесь, как `room-links.ts`: модуль
 * чеков не знает учёта, учёт — чеков. Связь держит только чек, полем
 * `entryId`; операция и её `refs` не трогаются (Р-31).
 *
 * Правило одно — и для загрузки чека, и для загрузки выписки:
 *
 * — **кандидат** — живая операция того же счёта, расход, в валюте итога
 *   и ровно на сумму итога, с датой в пределах `RECEIPT_DAYS` от чека,
 *   не привязанная к другому живому чеку;
 * — **один кандидат** — чек привязывается; **несколько** — не привязывается,
 *   выбирает человек «Привязать к…» (Р-19: про деньги приложение
 *   не угадывает);
 * — **ни одного** — у счёта с пометкой «Выписок не будет» (Р-73) операция
 *   создаётся сразу, `makeEntry` учёта и по его правилам; у любого другого
 *   счёта чек ждёт выписку. Признак — только `cash`, `loadedThrough`
 *   не читается: новая карта без выписок иначе задвоилась бы первой выпиской.
 *   Пометку включили, а чеки уже ждут, — `waitingToWrite`, по кнопке.
 *
 * **Чек, за который платил другой** (Р-71), операции не ждёт и не ищет: своей
 * операции по нему не будет, а чужая покупка на ту же сумму ему не пара. Кто
 * платил, знают долги — такие чеки приходят сюда готовым набором `id`
 * (`paidByOthers`, `receipt-split.ts`).
 *
 * **Операцию чека удалили** — чек снова «без операции» (Р-63) и ведёт себя
 * как только что загруженный. Удаление снимает связь само (`releaseReceipts`),
 * а чеки, потерянные раньше, находит `withoutGoneEntry`: им проходят чеки
 * на входе, дальше правила одни. Запись чека при этом не переписывается.
 */

import { formatDate, plural } from '../shared/core/dates.ts'
import type { Account, Category, Currency, Entry, Receipt, ReceiptLine } from '../app/model.ts'
import { makeEntry, type EntryData, type EntryDraft } from '../modules/ledger/entries.ts'
import { majorText } from '../modules/money/money.ts'

/** На сколько дней дата операции может отстоять от даты чека: банк проводит покупку не сразу. */
export const RECEIPT_DAYS = 2

export const OPERATION_FORMS: [string, string, string] = ['операция', 'операции', 'операций']

const DAY = 24 * 60 * 60 * 1000

const live = <T extends { deleted?: boolean }>(list: readonly T[]): T[] => list.filter((each) => !each.deleted)

/** Дней между двумя датами ГГГГ-ММ-ДД; кривая дата — бесконечно далеко. */
export function daysBetween(a: string, b: string): number {
  const one = Date.parse(`${a}T00:00:00Z`)
  const two = Date.parse(`${b}T00:00:00Z`)
  return Number.isNaN(one) || Number.isNaN(two) ? Number.POSITIVE_INFINITY : Math.abs(one - two) / DAY
}

/** Тот же чек без операции; сама запись в базе не трогается. */
function unlinked(receipt: Receipt): Receipt {
  const next: Receipt = { ...receipt }
  delete next.entryId
  return next
}

/**
 * Чеки, какими их видят правила: операция чека есть в базе и удалена — чек
 * без операции. Операции в базе нет вовсе — чек по-прежнему привязан: она
 * могла не доехать синхронизацией. Потому `entries` — вместе с надгробиями.
 */
export function withoutGoneEntries(receipts: readonly Receipt[], entries: readonly Entry[]): Receipt[] {
  const gone = new Set(entries.filter((each) => each.deleted).map((each) => each.id))
  return receipts.map((each) => (each.entryId !== undefined && gone.has(each.entryId) ? unlinked(each) : each))
}

/** То же для одного чека. */
export function withoutGoneEntry(receipt: Receipt, entries: readonly Entry[]): Receipt {
  return entries.some((each) => each.deleted && each.id === receipt.entryId) ? unlinked(receipt) : receipt
}

/** Операции, уже занятые живыми чеками, — кроме этого чека. */
export function takenEntries(receipts: readonly Receipt[], except?: string): Set<string> {
  const taken = new Set<string>()
  for (const each of live(receipts)) {
    if (each.id !== except && each.entryId) taken.add(each.entryId)
  }
  return taken
}

/** Подходит ли операция чеку по счёту, виду, валюте, сумме и дате — без учёта занятых. */
export function fitsReceipt(receipt: Receipt, entry: Entry): boolean {
  return (
    !entry.deleted &&
    entry.accountId === receipt.accountId &&
    entry.kind === 'expense' &&
    entry.date !== undefined &&
    entry.money.currency === receipt.total.currency &&
    entry.money.amount === receipt.total.amount &&
    daysBetween(entry.date, receipt.date) <= RECEIPT_DAYS
  )
}

/** Кандидаты чека: подходящие операции, не занятые другими чеками. */
export function receiptCandidates(receipt: Receipt, entries: readonly Entry[], taken: ReadonlySet<string>): Entry[] {
  return entries.filter((entry) => fitsReceipt(receipt, entry) && !taken.has(entry.id))
}

/** Заголовок чека в сводке импорта — как у раздела чеков: «Магазин, 18.12.2026». */
export function receiptTitle(receipt: Pick<Receipt, 'shop' | 'date'>): string {
  return `${receipt.shop}, ${formatDate(receipt.date)}`
}

// ─── Операция из чека ──────────────────────────────────────────────────────

/** Чем кончается заметка операции, которую создал чек. */
const BY_RECEIPT = ' · по чеку'

/**
 * Создал ли операцию чек, а не рука (Р-73). По заметке, а не по `entryId`
 * чеков: к внесённой руками чек привязывается тоже, и руки это не отменяет.
 */
export function madeByReceipt(entry: Entry): boolean {
  return entry.note?.endsWith(BY_RECEIPT) === true
}

/**
 * Операция по чеку: расход, сумма, дата и время чека, его категория учёта,
 * заметка — сеть, нет её — магазин, и «по чеку» (Р-105). Собирается `makeEntry` учёта и по его
 * правилам: нет категории, итог периода на счёте — отказ с причиной.
 * Ключа импорта у неё нет (Р-12, п. 4), сверку выписки она не проходит.
 */
export function entryFromReceipt(
  receipt: Receipt,
  data: EntryData,
  id: string,
  now: string,
): { entry: Entry } | { problem: string } {
  const account = data.accounts.find((each) => each.id === receipt.accountId && !each.deleted)
  if (!account) return { problem: 'счёта чека нет' }
  if (receipt.total.currency !== account.currency) {
    return { problem: `валюта чека ${receipt.total.currency}, а счёта «${account.name}» — ${account.currency}` }
  }
  const currency = data.currencies.find((each) => each.code === account.currency && !each.deleted)
  if (!currency) return { problem: `валюты ${account.currency} нет в справочнике` }

  const draft: EntryDraft = {
    kind: 'expense',
    accountId: account.id,
    amount: majorText(receipt.total.amount, currency.decimals),
    date: receipt.date,
    note: `${receipt.chain ?? receipt.shop}${BY_RECEIPT}`,
  }
  if (receipt.time) draft.time = receipt.time
  if (receipt.categoryId) draft.categoryId = receipt.categoryId

  const made = makeEntry(draft, data, id)
  if ('problem' in made) return { problem: made.problem }
  return { entry: { ...made.entry, updatedAt: now } }
}

// ─── При загрузке ──────────────────────────────────────────────────────────

export type LinkInput = {
  /** Новые чеки файла. */
  fresh: readonly Receipt[]
  /** Все чеки базы — с надгробиями: по живым видно, какие операции заняты, а без операции ждут. */
  receipts: readonly Receipt[]
  /** Чеки, за которые платил другой (Р-71): операции не ищут. */
  others: ReadonlySet<string>
  /** Ключи `ext` чеков, названных файлом: чек базы среди них загружают повторно. */
  repeated: ReadonlySet<string>
  /** Операции базы — с надгробиями: по ним видно, чья операция удалена. */
  entries: readonly Entry[]
  /** Пришедшие этим файлом — уже после сверки выписки. */
  incoming: readonly Entry[]
  accounts: readonly Account[]
  currencies: readonly Currency[]
  categories: readonly Category[]
  newId: () => string
  now: string
}

export type LinkResult = {
  /** Новые чеки — с привязкой, если нашлась; и чеки базы, которые привязались. */
  receipts: Receipt[]
  /** Операции, созданные чеками за наличные. */
  entries: Entry[]
  /** Сколько чеков базы привязалось — «Изменится». */
  linked: number
  /** Заметки сводки: несколько кандидатов, отказ в операции. */
  notes: { title: string; text: string }[]
}

/**
 * Привязка при импорте (Р-63, п. 6).
 *
 * Чеки базы без операции ищут её только среди пришедших: прежние операции
 * они уже видели, когда загружались. Чек, который загружают повторно, ищет
 * и среди прежних: пока он числился за удалённой операцией, выписка могла
 * принести свою. Операцию за наличные повтор не создаёт — её удалил человек.
 * Новые чеки — среди базы, пришедших и созданных этим же файлом. Чек базы
 * идёт первым — он ждёт дольше. Повторная загрузка той же выписки ничего
 * не приносит — и не меняет.
 */
export function linkReceipts(input: LinkInput): LinkResult {
  const receipts = withoutGoneEntries(input.receipts, input.entries)
  const taken = takenEntries(receipts)
  const incoming = live(input.incoming)
  const created: Entry[] = []
  const out: Receipt[] = []
  const notes: LinkResult['notes'] = []
  let linked = 0

  const many = (receipt: Receipt, count: number) =>
    notes.push({
      title: receiptTitle(receipt),
      text: `подходят ${count} ${plural(count, OPERATION_FORMS)} — привяжите на чеке`,
    })

  for (const receipt of live(receipts)) {
    if (receipt.entryId || input.others.has(receipt.id)) continue
    const pool = input.repeated.has(receipt.ext) ? [...input.entries, ...incoming] : incoming
    const found = receiptCandidates(receipt, pool, taken)
    if (found.length > 1) many(receipt, found.length)
    const [one] = found
    if (found.length !== 1 || !one) continue
    taken.add(one.id)
    out.push({ ...receipt, entryId: one.id, updatedAt: input.now })
    linked += 1
  }

  const accounts = new Map(input.accounts.map((each) => [each.id, each]))
  for (const receipt of input.fresh) {
    const pool = [...live(input.entries), ...incoming, ...created]
    const found = receiptCandidates(receipt, pool, taken)
    const [one] = found
    if (found.length === 1 && one) {
      taken.add(one.id)
      out.push({ ...receipt, entryId: one.id })
      continue
    }
    if (found.length > 1) {
      many(receipt, found.length)
      out.push(receipt)
      continue
    }
    if (!accounts.get(receipt.accountId)?.cash) {
      out.push(receipt)
      continue
    }
    const made = entryFromReceipt(
      receipt,
      {
        accounts: input.accounts,
        currencies: input.currencies,
        categories: input.categories,
        entries: [...input.entries, ...incoming, ...created],
      },
      input.newId(),
      input.now,
    )
    if ('problem' in made) {
      notes.push({ title: receiptTitle(receipt), text: `операция не создана: ${made.problem} — чек ждёт в «Чеках без операции»` })
      out.push(receipt)
      continue
    }
    created.push(made.entry)
    taken.add(made.entry.id)
    out.push({ ...receipt, entryId: made.entry.id })
  }

  return { receipts: out, entries: created, linked, notes }
}

// ─── Руками: «Привязать к…», «Создать операцию сейчас», «Отвязать» ─────────

/** Операция в списке «Привязать к…»: занятая другим чеком видна, но не выбирается. */
export type EntryChoice = { entry: Entry; taken: boolean }

/**
 * Живые расходы счёта чека, ближайшие по дате — первыми (как `linkChoices`):
 * выбирает человек, приложение не угадывает (Р-19).
 */
export function entryChoices(receipt: Receipt, entries: readonly Entry[], receipts: readonly Receipt[]): EntryChoice[] {
  const taken = takenEntries(receipts, receipt.id)
  return live(entries)
    .filter((each) => each.accountId === receipt.accountId && each.kind === 'expense' && each.date !== undefined)
    .sort(
      (a, b) =>
        daysBetween(a.date ?? '', receipt.date) - daysBetween(b.date ?? '', receipt.date) ||
        (b.date ?? '').localeCompare(a.date ?? ''),
    )
    .map((entry) => ({ entry, taken: taken.has(entry.id) }))
}

export type ToWrite = { receipt: Receipt; entry?: Entry } | { problem: string }

/** Разделили на другом экране или устройстве, а здесь чек ещё «без операции» (Р-71). */
const PAID_BY_OTHER = 'за чек платил другой — операции по нему не будет'

/**
 * Что записать по «Привязать»: по свежему чтению базы, а не по экрану —
 * второй тап приходит раньше перерисовки (Р-60). Уже привязан — ничего.
 * `entries` — с надгробиями: чек удалённой операции не привязан.
 * `others` — чеки, за которые платил другой, тоже по свежим долгам.
 */
export function linkToWrite(
  fresh: Receipt | undefined,
  entryId: string,
  entries: readonly Entry[],
  receipts: readonly Receipt[],
  others: ReadonlySet<string>,
  now: string,
): ToWrite {
  if (!fresh || fresh.deleted) return { problem: 'чека больше нет' }
  if (withoutGoneEntry(fresh, entries).entryId) return { problem: 'уже привязан' }
  if (others.has(fresh.id)) return { problem: PAID_BY_OTHER }
  const entry =entries.find((each) => each.id === entryId && !each.deleted)
  if (!entry) return { problem: 'операции больше нет' }
  if (takenEntries(receipts, fresh.id).has(entryId)) return { problem: 'операция уже привязана к другому чеку' }
  return { receipt: { ...fresh, entryId, updatedAt: now } }
}

/**
 * Что записать по «Создать операцию сейчас» — то же создание, что у наличных,
 * для любого счёта. Уже привязан — ничего: двойной тап даёт одну операцию.
 * `data.entries` — с надгробиями, как у «Привязать».
 */
export function createToWrite(
  fresh: Receipt | undefined,
  data: EntryData,
  id: string,
  others: ReadonlySet<string>,
  now: string,
): ToWrite {
  if (!fresh || fresh.deleted) return { problem: 'чека больше нет' }
  if (withoutGoneEntry(fresh, data.entries).entryId) return { problem: 'уже привязан' }
  if (others.has(fresh.id)) return { problem: PAID_BY_OTHER }
  const made= entryFromReceipt(fresh, data, id, now)
  if ('problem' in made) return { problem: made.problem }
  return { receipt: { ...fresh, entryId: made.entry.id, updatedAt: now }, entry: made.entry }
}

/** Пачка ждущих чеков счёта: что записать и кто пропущен — с причиной. */
export type WaitingToWrite = {
  receipts: Receipt[]
  entries: Entry[]
  skipped: { title: string; reason: string }[]
}

/**
 * Что записать по «Создать N операций» — чекам, ждавшим до пометки
 * «Выписок не будет» (Р-73). `ids` — чеки, которые человеку предложены;
 * сами чеки и операции — свежим чтением базы, операции с надгробиями (Р-60).
 *
 * Правила те же, что у загрузки: подходящая операция уже есть — чек её
 * не дублирует и не привязывается сам, её выбирает человек на «Месяце».
 * Такой чек и тот, по которому операцию не собрать, пропущены и названы.
 * Созданная операция занята своим чеком: два одинаковых чека — две операции.
 */
export function waitingToWrite(
  ids: readonly string[],
  receipts: readonly Receipt[],
  data: EntryData,
  others: ReadonlySet<string>,
  newId: () => string,
  now: string,
): WaitingToWrite {
  const out: WaitingToWrite = { receipts: [], entries: [], skipped: [] }
  const taken = takenEntries(withoutGoneEntries(receipts, data.entries))

  for (const id of ids) {
    const fresh = receipts.find((each) => each.id === id)
    // Чек удалили, пока предложение висело: называть нечего и нечем.
    if (!fresh || fresh.deleted) continue
    const skip = (reason: string) => out.skipped.push({ title: receiptTitle(fresh), reason })

    const waits = !withoutGoneEntry(fresh, data.entries).entryId && !others.has(id)
    if (waits && receiptCandidates(fresh, data.entries, taken).length > 0) {
      skip('в «Операциях» уже есть подходящая — привяжите чек на «Месяце»')
      continue
    }
    const made = createToWrite(fresh, { ...data, entries: [...data.entries, ...out.entries] }, newId(), others, now)
    if ('problem' in made) skip(made.problem)
    else if (made.entry) {
      out.entries.push(made.entry)
      out.receipts.push(made.receipt)
    }
  }
  return out
}

/** Что записать по «Отвязать»: чек снова без операции, операция не трогается. */
export function unlinkToWrite(fresh: Receipt | undefined, now: string): ToWrite {
  if (!fresh || fresh.deleted) return { problem: 'чека больше нет' }
  if (!fresh.entryId) return { problem: 'уже отвязан' }
  return { receipt: { ...unlinked(fresh), updatedAt: now } }
}

/**
 * Что записать по «Точно удалить» до самой операции: её живые чеки — без
 * неё. Сначала чеки, потом операция: оборвётся посередине — операция жива
 * и без чека, а чек ждёт. Чеки — свежим чтением базы (Р-60).
 */
export function releaseReceipts(entryId: string, receipts: readonly Receipt[], now: string): Receipt[] {
  return live(receipts)
    .filter((each) => each.entryId === entryId)
    .map((each) => ({ ...unlinked(each), updatedAt: now }))
}

/** Что будет с чеком, если удалить его операцию, — до нажатия. Платил другой — чек живёт у траты (Р-71). */
export function releaseNote(receipt: Pick<Receipt, 'id' | 'shop' | 'date'>, others: ReadonlySet<string>): string {
  const title = `Чек «${receiptTitle(receipt)}» останется`
  return others.has(receipt.id) ? `${title} в комнате «Долгов»` : `${title} — он вернётся в «Чеки без операции»`
}

/**
 * Живые чеки, которые ждут операцию, — для «Месяца»; свежие сверху. Оплаченные
 * другим её не ждут (Р-71). Чеки — уже прошедшие `withoutGoneEntries`.
 */
export function unlinkedReceipts(receipts: readonly Receipt[], others: ReadonlySet<string>): Receipt[] {
  return live(receipts)
    .filter((each) => !each.entryId && !others.has(each.id))
    .sort((a, b) => b.date.localeCompare(a.date) || (b.time ?? '').localeCompare(a.time ?? ''))
}

export const POSITION_FORMS: [string, string, string] = ['позиция', 'позиции', 'позиций']

/** Единица строки словом. */
export const UNIT_WORDS: Record<ReceiptLine['unit'], string> = { pcs: 'шт', kg: 'кг', l: 'л' }

/** «чек · Ромашка · 3 позиции» — строка у операции; скидка позицией не считается. */
export function receiptHeadline(receipt: Pick<Receipt, 'chain' | 'shop' | 'lines'>): string {
  const count = receipt.lines.filter((line) => !line.discount).length
  return `чек · ${receipt.chain ?? receipt.shop} · ${count} ${plural(count, POSITION_FORMS)}`
}

/** «0,334 кг» — количество строки с единицей. */
export function quantityText(line: Pick<ReceiptLine, 'qty' | 'unit'>): string {
  return `${String(line.qty).replace('.', ',')} ${UNIT_WORDS[line.unit]}`
}

/** Чек операции: живой, с её `entryId`. Нет — null. */
export function receiptOf(entryId: string, receipts: readonly Receipt[]): Receipt | null {
  return live(receipts).find((each) => each.entryId === entryId) ?? null
}
