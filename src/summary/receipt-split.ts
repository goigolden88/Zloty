/**
 * Деление чека на людей (Р-68): кто что взял — и трата комнаты с долями.
 *
 * Сводит чеки и долги, потому лежит здесь, как `room-links.ts`: модуль чеков
 * не знает долгов, долги — чеков. Своей арифметики долгов тут нет: из отметок
 * на строках выходят доли суммами, а дальше это обычная трата комнаты.
 *
 * — **Один чек — одна трата:** `id` траты равен `id` чека. Отдельного поля
 *   связи у чека нет, и два устройства не заведут две траты.
 * — **Отметки — в строках чека** (`who`), **доли — в трате**. Кого делят,
 *   видно по `split` траты. Главнее трата: правка её в комнате называется
 *   («доли изменены в комнате»), а не затирается молча.
 * — **Сумма долей равна итогу чека всегда.** Счёт идёт в целых дробях,
 *   округление одно — в конце; копейки остатка — плательщику (Р-32), если он
 *   сам что-то взял (Р-71).
 * — **Кто платил — плательщик траты** (Р-71), второго признака у чека нет.
 *   Платил другой — операции по чеку не будет: он её не ждёт и не ищет.
 * — **Есть ли у чека операция** — по чеку, прошедшему `withoutGoneEntry`
 *   (`receipt-links.ts`): удалённая — всё равно что никакой. Функции ниже
 *   получают такой чек готовым, запись (`splitToWrite`) проверяет сама.
 */

import type { Entry, LineMark, Person, Receipt, ReceiptLine, Room, RoomEvent, RoomSpend } from '../app/model.ts'
import {
  createEvent,
  createRoom,
  createSpend,
  removed,
  roomProblem,
  updateEvent,
  updateRoom,
  updateSpend,
} from '../modules/debts/records.ts'
import { shareOf, sharesOf, spendProblem, type Shares } from '../modules/debts/split.ts'
import { selfOf, type DebtsData } from '../modules/debts/summary.ts'
import { spreadDiscount, type NetLine, type OwnLines } from '../modules/receipts/basket.ts'
import { receiptLinesSum, receiptMismatch } from '../modules/receipts/import.ts'
import { receiptTitle, withoutGoneEntry } from './receipt-links.ts'

/** Меньше делить не на кого. */
export const SPLIT_MIN_PEOPLE = 2

/** Что делению нужно из долгов — читается из базы заново перед записью (Р-60). */
export type SplitDebts = Pick<DebtsData, 'people' | 'rooms' | 'roomEvents' | 'roomSpends'>

const live = <T extends { deleted?: boolean }>(list: readonly T[]): T[] => list.filter((each) => !each.deleted)

// ─── Отметки ───────────────────────────────────────────────────────────────

/** Сколько частей может взять один человек: у штучной строки — её количество, у прочих — одна. */
export function maxParts(line: Pick<ReceiptLine, 'qty' | 'unit'>): number {
  return line.unit === 'pcs' && Number.isInteger(line.qty) && line.qty > 1 ? line.qty : 1
}

/** Отметка с частями в пределах строки; одна часть отдельно не пишется. */
function mark(line: ReceiptLine, personId: string, parts: number): LineMark {
  const kept = Math.min(maxParts(line), Math.max(1, Math.trunc(parts)))
  return kept > 1 ? { personId, parts: kept } : { personId }
}

/**
 * Отметки строк — по одной записи на строку чека, только для этих людей:
 * кого убрали из деления, того на строках нет. У строки-скидки отметок нет.
 */
export function marksOf(lines: readonly ReceiptLine[], personIds: readonly string[]): LineMark[][] {
  return lines.map((line) => {
    if (line.discount) return []
    const seen = new Set<string>()
    const out: LineMark[] = []
    for (const each of line.who ?? []) {
      if (!personIds.includes(each.personId) || seen.has(each.personId)) continue
      seen.add(each.personId)
      out.push(mark(line, each.personId, each.parts ?? 1))
    }
    return out
  })
}

/**
 * Тап по человеку на строке. Обычная строка — отметить и снять; штучная —
 * каждый тап добавляет часть, после количества строки — снова ноль.
 */
export function tapMark(line: ReceiptLine, marks: readonly LineMark[], personId: string): LineMark[] {
  const now = marks.find((each) => each.personId === personId)
  if (!now) return [...marks, mark(line, personId, 1)]
  const next = (now.parts ?? 1) + 1
  if (next > maxParts(line)) return marks.filter((each) => each.personId !== personId)
  return marks.map((each) => (each.personId === personId ? mark(line, personId, next) : each))
}

/** Строки чека с этими отметками. Нет отметок — нет и поля. */
export function withMarks(lines: readonly ReceiptLine[], marks: readonly (readonly LineMark[])[]): ReceiptLine[] {
  return lines.map((line, at) => {
    const next: ReceiptLine = { ...line }
    const own = line.discount ? [] : (marks[at] ?? [])
    if (own.length > 0) next.who = own.map((each) => ({ ...each }))
    else delete next.who
    return next
  })
}

// ─── Доли ──────────────────────────────────────────────────────────────────

function gcd(a: bigint, b: bigint): bigint {
  return b === 0n ? a : gcd(b, a % b)
}

/** Строка чека в делении: сколько она весит и кто её взял какими частями. */
type SplitRow = { line: ReceiptLine; weight: bigint; who: readonly LineMark[]; parts: bigint }

/** Строки-товары чека: вес — сумма за вычетом скидки, без отметок — на всех. */
function splitRows(receipt: Pick<Receipt, 'lines'>, personIds: readonly string[]): SplitRow[] {
  const everyone: LineMark[] = [...new Set(personIds)].map((personId) => ({ personId }))
  const spread = spreadDiscount(receipt.lines)
  const marks = marksOf(
    spread.map((each) => each.line),
    personIds,
  )
  // Скидка не меньше самих строк — по ней доля съеденного не видна: берутся суммы строк.
  const bySums = spread.some((each) => each.net < 0) || !spread.some((each) => each.net > 0)
  return spread.map(({ line, net }, at) => {
    const own = marks[at] ?? []
    const who = own.length > 0 ? own : everyone
    return {
      line,
      weight: BigInt(bySums ? line.sum : net),
      who,
      parts: BigInt(who.reduce((sum, each) => sum + (each.parts ?? 1), 0)),
    }
  })
}

/** Общий знаменатель частей: доли строк складываются целыми. */
const commonOf = (rows: readonly SplitRow[]): bigint =>
  rows.reduce((all, row) => (all / gcd(all, row.parts)) * row.parts, 1n)

/** Доли до целой копейки вниз, что осталось неразданным и кто вообще что-то взял — по порядку списка. */
function floorShares(
  receipt: Pick<Receipt, 'lines' | 'total'>,
  personIds: readonly string[],
): { shares: Shares; left: number; took: string[] } {
  const shares: Shares = new Map(personIds.map((id) => [id, 0]))
  if (shares.size === 0) return { shares, left: 0, took: [] }

  let rows = splitRows(receipt, personIds)
  // Товаров в чеке нет вовсе — весь итог поровну.
  if (!rows.some((row) => row.weight > 0n)) rows = splitRows({ lines: [{ text: '', qty: 1, unit: 'pcs', sum: 1 }] }, personIds)

  const common = commonOf(rows)
  const eaten = new Map<string, bigint>()
  for (const row of rows) {
    for (const each of row.who) {
      const part = row.weight * BigInt(each.parts ?? 1) * (common / row.parts)
      eaten.set(each.personId, (eaten.get(each.personId) ?? 0n) + part)
    }
  }
  const whole = rows.reduce((sum, row) => sum + row.weight, 0n) * common

  let given = 0
  for (const personId of shares.keys()) {
    const share = Number((BigInt(receipt.total.amount) * (eaten.get(personId) ?? 0n)) / whole)
    shares.set(personId, share)
    given += share
  }
  const took = [...shares.keys()].filter((personId) => (eaten.get(personId) ?? 0n) > 0n)
  return { shares, left: receipt.total.amount - given, took }
}

/**
 * Доли чека поимённо, в минимальных единицах его валюты.
 *
 * Строка — тем, кто на ней отмечен, пропорционально частям; без отметок —
 * на всех выбранных поровну. Скидка на чек уже разложена по строкам
 * (`spreadDiscount`), а расхождение строк с итогом ложится по доле
 * съеденного: итог делится в той же пропорции, что и сумма строк.
 *
 * Дроби — целые с общим знаменателем, а не двоичные: копейка не теряется
 * на трети строки. Остаток — плательщику, если он сам что-то взял; нет —
 * первому из взявших (Р-71): кто не ел, у того доля ровно ноль.
 */
export function receiptShares(
  receipt: Pick<Receipt, 'lines' | 'total'>,
  personIds: readonly string[],
  payerId: string,
): Shares {
  const { shares, left, took } = floorShares(receipt, personIds)
  const owner = took.includes(payerId) ? payerId : took[0]
  if (owner !== undefined) shares.set(owner, (shares.get(owner) ?? 0) + left)
  return shares
}

/**
 * Насколько итог чека больше суммы его строк (меньше нуля — меньше):
 * обслуживание, чаевые, ошибка чтения. Ноль — сошлось.
 */
export function splitExtra(receipt: Pick<Receipt, 'lines' | 'total'>): number {
  const mismatch = receiptMismatch(receipt)
  return mismatch ? mismatch.total.amount - mismatch.lines.amount : 0
}

// ─── Что уже разделено ─────────────────────────────────────────────────────

export type ReceiptSplit = {
  spend: RoomSpend
  event: RoomEvent
  room: Room
  /** Своя доля — из траты, а не из отметок: главнее трата. Нет пометки «это я» — null. */
  mine: number | null
  /** Платил не я (Р-71): операции по чеку не будет. Нет пометки «это я» — неизвестно, значит false. */
  paidByOther: boolean
  /** Трату поправили в комнате: доли или сумма — уже не те, что по отметкам чека. */
  changed: boolean
  /** Комната или событие закрыты: деление видно, но не правится. */
  closed: 'комната закрыта' | 'событие закрыто' | null
}

/**
 * Деление чека — или null, если он не разделён. Трату удалили в комнате,
 * удалили её событие или комнату — деления тоже нет: в долгах его не видно.
 */
export function splitOf(receipt: Receipt, debts: SplitDebts): ReceiptSplit | null {
  const spend = live(debts.roomSpends).find((each) => each.id === receipt.id)
  const event = spend && live(debts.roomEvents).find((each) => each.id === spend.eventId)
  const room = event && live(debts.rooms).find((each) => each.id === event.roomId)
  if (!spend || !event || !room) return null

  const me = selfOf(debts.people)
  const { shares: byMarks } = floorShares(
    receipt,
    spend.split.map((part) => part.personId),
  )
  const byRoom = sharesOf(spend)
  // Больше доли вниз у одного — это остаток копеек: чей он, отметки не говорят,
  // и смена плательщика в комнате доли не правит. Разошлись двое — доли другие.
  const differ = [...byMarks].filter(([personId, share]) => byRoom.get(personId) !== share).length
  return {
    spend,
    event,
    room,
    mine: me ? shareOf(spend, me.id) : null,
    paidByOther: me !== null && spend.payerId !== me.id,
    changed: spend.amount !== receipt.total.amount || differ > 1,
    closed: room.closed ? 'комната закрыта' : event.closed ? 'событие закрыто' : null,
  }
}

/**
 * Траты, за которые платил другой, — по `id` (Р-71). `id` траты чека равен
 * `id` чека, так что это и есть чеки, которые операции не ждут: их нет
 * в «Чеках без операции», и при загрузке выписки они ничего не ищут. Трату,
 * её событие или комнату удалили — чек снова ждёт. Пометки «это я» нет —
 * кто «другой», неизвестно: набор пуст.
 */
export function paidByOthers(debts: SplitDebts): Set<string> {
  const me = selfOf(debts.people)
  if (!me) return new Set()
  const rooms = new Set(live(debts.rooms).map((each) => each.id))
  const events = new Set(
    live(debts.roomEvents)
      .filter((each) => rooms.has(each.roomId))
      .map((each) => each.id),
  )
  return new Set(
    live(debts.roomSpends)
      .filter((each) => each.payerId !== me.id && events.has(each.eventId))
      .map((each) => each.id),
  )
}

/** Почему плательщиком не поставить другого: операция есть — значит, платил я (Р-71). */
export function payerProblem(receipt: Receipt | undefined, payerId: string, selfId: string): string | null {
  return payerId !== selfId && receipt && !receipt.deleted && receipt.entryId
    ? 'сначала отвяжите операцию — у чека она уже есть'
    : null
}

/**
 * Своя доля чека по его строкам: что из него — моё и на сколько (Р-70).
 *
 * Сколько всего — говорит доля из траты, строки её только раскладывают:
 * по отметкам «моё» и строкам без отметок. Трату поправили в комнате —
 * те же строки приводятся к её доле пропорционально; отметок «моё» нет,
 * а доля есть — она ложится на все строки. Строки не сходятся с итогом
 * чека — из доли вычитается та же пропорция расхождения: у целого чека
 * «Корзина» обслуживания тоже не видит.
 *
 * Копейки остатка — самой крупной своей строке (первой из равных), как
 * в `spreadDiscount`. Строка, на которую не пришлось ни копейки, не входит.
 */
function ownPart(receipt: Receipt, personIds: readonly string[], selfId: string, mine: number): NetLine[] {
  if (mine <= 0) return []
  const rows = splitRows(receipt, personIds)
  const common = commonOf(rows)
  let parts = rows.map((row) => {
    const own = row.who.find((each) => each.personId === selfId)
    return own ? row.weight * BigInt(own.parts ?? 1) * (common / row.parts) : 0n
  })
  if (!parts.some((part) => part > 0n)) parts = rows.map((row) => row.weight)
  const whole = parts.reduce((sum, part) => sum + part, 0n)
  if (whole <= 0n) return []

  // Доля за вычетом расхождения — до целой копейки, половина вверх.
  const total = BigInt(receipt.total.amount)
  const target =
    total > 0n ? (2n * BigInt(mine) * BigInt(receiptLinesSum(receipt.lines)) + total) / (2n * total) : BigInt(mine)

  const nets = parts.map((part) => (target * part) / whole)
  let largest = 0
  parts.forEach((part, at) => {
    if (part > (parts[largest] ?? 0n)) largest = at
  })
  nets[largest] = (nets[largest] ?? 0n) + target - nets.reduce((sum, net) => sum + net, 0n)
  return rows.map((row, at) => ({ line: row.line, net: Number(nets[at] ?? 0n) })).filter((each) => each.net !== 0)
}

/**
 * Свои доли строк всех разделённых чеков — для «Корзины» (Р-70): модуль чеков
 * долгов не знает и получает их готовыми. Пометки «это я» нет — чья доля своя,
 * неизвестно: чеки считаются целиком, как и расход (Р-31).
 *
 * Чек, за который платил другой, — пустой список (Р-71): «Корзина» объясняет
 * расход, а в расход он не входит. Есть у такого чека операция — плательщика
 * поменяли мимо приложения, — и доля в расходе есть, значит, и здесь.
 */
export function ownLines(receipts: readonly Receipt[], debts: SplitDebts): OwnLines {
  const out = new Map<string, readonly NetLine[]>()
  const me = selfOf(debts.people)
  if (!me) return out
  const spends = new Set(live(debts.roomSpends).map((each) => each.id))
  for (const receipt of live(receipts)) {
    const split = spends.has(receipt.id) ? splitOf(receipt, debts) : null
    if (!split) continue
    if (split.paidByOther && !receipt.entryId) {
      out.set(receipt.id, [])
      continue
    }
    const personIds = split.spend.split.map((part) => part.personId)
    out.set(receipt.id, ownPart(receipt, personIds, me.id, split.mine ?? 0))
  }
  return out
}

/**
 * Связана ли операция чека с долгами руками (Р-31). Связь с самой тратой
 * чека не в счёт: это она же, дважды её не посчитать.
 */
export function linkedByHand(entry: Entry | null | undefined, receiptId: string): boolean {
  return Boolean(entry && !entry.deleted && (entry.refs ?? []).some((ref) => ref !== receiptId))
}

// ─── Форма ─────────────────────────────────────────────────────────────────

/** Имя новой комнаты по умолчанию — остальные: «Боря, Вера». */
export function defaultRoomName(people: readonly Person[], personIds: readonly string[], selfId: string): string {
  return personIds
    .filter((id) => id !== selfId)
    .map((id) => people.find((each) => each.id === id)?.name ?? '')
    .filter(Boolean)
    .join(', ')
}

/** Все ли эти люди уже в комнате. */
const holds = (room: Room, personIds: readonly string[]) => personIds.every((id) => room.personIds.includes(id))

/**
 * Комнаты, куда трату можно положить: открытые, в валюте чека. Сначала те,
 * где уже есть все выбранные, среди равных — заведённые позже.
 */
export function roomChoices(
  rooms: readonly Room[],
  currency: string,
  personIds: readonly string[],
): { room: Room; all: boolean }[] {
  return live(rooms)
    .filter((room) => !room.closed && room.currency === currency)
    .map((room) => ({ room, all: holds(room, personIds) }))
    .sort((a, b) => Number(b.all) - Number(a.all) || b.room.id.localeCompare(a.room.id))
}

/** Открытые события комнаты, свежие — первыми. */
export function eventChoices(events: readonly RoomEvent[], roomId: string): RoomEvent[] {
  return live(events)
    .filter((event) => event.roomId === roomId && !event.closed)
    .sort((a, b) => b.date.localeCompare(a.date))
}

/** С чем форма открывается. */
export type SplitStart = {
  personIds: string[]
  /** Кто платил; по умолчанию — я. */
  payerId: string
  marks: LineMark[][]
  /** Прежнее место снятого деления, если оно ещё открыто; нет — выбирается заново. */
  place: { roomId: string; eventId: string } | null
}

/**
 * Начало формы. Разделённый чек — люди его траты, плательщик и прежние
 * отметки. Снятое деление — то же: трата лежит надгробием и помнит, кого
 * делили, где и кто платил; но если у чека с тех пор появилась операция,
 * платил я. Ни того ни другого — «я» и те, кто отмечен на строках.
 */
export function splitStart(receipt: Receipt, debts: SplitDebts, selfId: string): SplitStart {
  const now = splitOf(receipt, debts)
  if (now) {
    const personIds = now.spend.split.map((part) => part.personId)
    return {
      personIds,
      payerId: now.spend.payerId,
      marks: marksOf(receipt.lines, personIds),
      place: { roomId: now.room.id, eventId: now.event.id },
    }
  }

  const known = new Set(live(debts.people).map((each) => each.id))
  const before = debts.roomSpends.find((each) => each.id === receipt.id)
  const wanted = before
    ? before.split.map((part) => part.personId)
    : [selfId, ...receipt.lines.flatMap((line) => (line.who ?? []).map((each) => each.personId))]
  const personIds = [...new Set(wanted)].filter((id) => known.has(id))

  const event = before && live(debts.roomEvents).find((each) => each.id === before.eventId && !each.closed)
  const room =
    event &&
    live(debts.rooms).find(
      (each) => each.id === event.roomId && !each.closed && each.currency === receipt.total.currency,
    )
  return {
    personIds,
    payerId: before && personIds.includes(before.payerId) && !receipt.entryId ? before.payerId : selfId,
    marks: marksOf(receipt.lines, personIds),
    place: event && room ? { roomId: room.id, eventId: event.id } : null,
  }
}

// ─── Запись ────────────────────────────────────────────────────────────────

export type SplitDraft = {
  /** Правка разделённого чека: комната и событие остаются прежними. */
  editing: boolean
  personIds: readonly string[]
  /** Кто платил: я или любой из отмеченных (Р-71). */
  payerId: string
  marks: readonly (readonly LineMark[])[]
  room: { id: string } | { name: string }
  /** `null` — новое событие: «<магазин>, ДД.ММ.ГГГГ». */
  eventId: string | null
}

/** Прочитанное из базы перед самой записью (Р-60). */
export type SplitFresh = {
  receipt: Receipt | undefined
  /** Операция чека; удалённая — надгробием, как лежит. */
  entry: Entry | undefined
  debts: SplitDebts
}

/** Что записать — в этом порядке: чек, комната, событие, трата. */
export type SplitWrites = { receipt: Receipt; room?: Room; event?: RoomEvent; spend: RoomSpend }

/** Прежние и те, кого не хватает; все на месте — null, писать нечего. */
function joined(was: readonly string[], more: readonly string[]): string[] | null {
  const missing = more.filter((id) => !was.includes(id))
  return missing.length > 0 ? [...was, ...missing] : null
}

/**
 * Что записать по «Записать» и «Сохранить» — по свежему чтению базы.
 *
 * `ids` новой комнаты и события форма берёт один раз на своё открытие:
 * повтор после сбоя на полпути пишет те же записи, а не вторые.
 */
export function splitToWrite(
  fresh: SplitFresh,
  draft: SplitDraft,
  ids: { room: string; event: string },
  now: string,
): SplitWrites | { problem: string } {
  const { debts } = fresh
  if (!fresh.receipt || fresh.receipt.deleted) return { problem: 'чека больше нет' }
  const receipt = withoutGoneEntry(fresh.receipt, fresh.entry ? [fresh.entry] : [])
  const me = selfOf(debts.people)
  if (!me) return { problem: 'в «Долгах» никто не отмечен «это я»' }
  const personIds = [...new Set(draft.personIds)]
  if (personIds.length < SPLIT_MIN_PEOPLE) return { problem: 'делить не на кого: нужно хотя бы двое' }
  if (draft.marks.length !== receipt.lines.length) return { problem: 'чек изменился — откройте деление заново' }

  const was = splitOf(receipt, debts)
  if (draft.editing && !was) return { problem: 'трату удалили в комнате — чек снова не разделён' }
  if (!draft.editing && was) return { problem: 'чек уже разделён' }
  if (!was && linkedByHand(fresh.entry, receipt.id)) return { problem: 'операция чека уже связана с долгами' }
  if (was?.closed) return { problem: was.closed }

  const { payerId } = draft
  // Прежний плательщик траты может и не делить чек: поставили в комнате.
  if (payerId !== me.id && payerId !== was?.spend.payerId && !personIds.includes(payerId)) {
    return { problem: 'того, кто платил, нет среди отмеченных' }
  }
  const notPayer = payerProblem(receipt, payerId, me.id)
  if (notPayer) return { problem: notPayer }

  const lines = withMarks(receipt.lines, draft.marks)
  const marked: Receipt = { ...receipt, lines: withMarks(lines, marksOf(lines, personIds)), updatedAt: now }
  const shares = receiptShares(marked, personIds, payerId)
  // Плательщик — участник комнаты и события, даже если сам ничего не брал.
  const party = personIds.includes(payerId) ? personIds : [payerId, ...personIds]
  const out: { room?: Room; event?: RoomEvent } = {}

  let room = was?.room
  if (!room && 'name' in draft.room) {
    const made = { name: draft.room.name, currency: receipt.total.currency, personIds: party }
    const problem = roomProblem(debts.rooms, made, ids.room)
    if (problem) return { problem }
    room = createRoom(made, ids.room)
    out.room = room
  } else {
    const wanted = 'id' in draft.room ? draft.room.id : null
    room ??= live(debts.rooms).find((each) => each.id === wanted)
    if (!room) return { problem: 'комнаты больше нет' }
    if (room.closed) return { problem: 'комната закрыта' }
    if (room.currency !== receipt.total.currency) return { problem: 'у комнаты другая валюта, чем у чека' }
    const people = joined(room.personIds, party)
    if (people) out.room = updateRoom(room, { name: room.name, currency: room.currency, personIds: people })
  }

  const roomId = room.id
  let event = was?.event
  if (!event && draft.eventId === null) {
    event = createEvent(roomId, { name: receiptTitle(receipt), date: receipt.date, personIds: party }, ids.event)
    out.event = event
  } else {
    event ??= live(debts.roomEvents).find((each) => each.id === draft.eventId && each.roomId === roomId)
    if (!event) return { problem: 'события больше нет' }
    if (event.closed) return { problem: 'событие закрыто' }
    const people = joined(event.personIds, party)
    if (people) out.event = updateEvent(event, { name: event.name, date: event.date, personIds: people })
  }

  // Название и день траты человек мог поправить в комнате — правка долей их не трогает.
  const content = {
    title: was?.spend.title ?? receipt.shop,
    date: was?.spend.date ?? receipt.date,
    payerId,
    amount: receipt.total.amount,
    split: [...shares].map(([personId, share]) => ({ personId, share })),
  }
  const spend = was ? updateSpend(was.spend, content) : createSpend(event.id, content, receipt.id)
  const problem = spendProblem(spend)
  if (problem) return { problem }
  return { receipt: marked, ...out, spend }
}

/**
 * Что записать по «Снять деление»: трата — надгробием; отметки на строках,
 * комната и событие остаются.
 */
export function unsplitToWrite(
  receipt: Receipt | undefined,
  debts: SplitDebts,
): { spend: RoomSpend } | { problem: string } {
  if (!receipt || receipt.deleted) return { problem: 'чека больше нет' }
  const was = splitOf(receipt, debts)
  if (!was) return { problem: 'чек уже не разделён' }
  if (was.closed) return { problem: was.closed }
  return { spend: removed(was.spend) }
}
