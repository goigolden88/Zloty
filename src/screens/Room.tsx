import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { db } from '../app/core.ts'
import type {
  Currency,
  GoodsCategory,
  Person,
  Receipt,
  Room as RoomRecord,
  RoomEvent,
  RoomSpend,
  RoomTransfer,
} from '../app/model.ts'
import {
  eventsOf,
  roomBalances,
  settle,
  spendsOf,
  spentTotal,
  totalsOf,
  transfersOf,
  type Settlement,
} from '../modules/debts/balance.ts'
import {
  createEvent,
  createSpend,
  createTransfer,
  eventProblem,
  markSettled,
  nameOf,
  orderedIds,
  removed,
  roomRemoval,
  updateEvent,
  updateSpend,
  type EventDraft,
  type SpendDraft,
} from '../modules/debts/records.ts'
import { sharesOf, spendProblem, splitMode, type SplitMode } from '../modules/debts/split.ts'
import { selfOf, type DebtsData } from '../modules/debts/summary.ts'
import { roomText } from '../modules/debts/text.ts'
import { useDebts } from '../modules/debts/useDebts.ts'
import { useEntries } from '../modules/ledger/useEntries.ts'
import { useLedger } from '../modules/ledger/useLedger.ts'
import { findCurrency, formatMoney, parseAmount, toMajor } from '../modules/money/money.ts'
import { useReceipts } from '../modules/receipts/useReceipts.ts'
import { formatDate, plural, today } from '../shared/core/dates.ts'
import { EditedNote } from '../shared/ui/EditedNote.tsx'
import type { FieldNames } from '../shared/ui/edited.ts'
import { Fold } from '../shared/ui/Fold.tsx'
import { friendSum } from '../summary/friend-shares.ts'
import { withoutGoneEntry } from '../summary/receipt-links.ts'
import { paidByOthers, payerProblem } from '../summary/receipt-split.ts'
import { isHeld, receiptEntries, roomLinks, unsplitHelps, untieHelps } from '../summary/room-links.ts'
import { CopyText } from './CopyText.tsx'
import { roomById } from './Debts.tsx'
import { chosenInOrder, type Made } from './edited.ts'
import { ReceiptLines } from './ReceiptLines.tsx'
import { closing, FORM, useTyped } from './typed.ts'
import { useEdited, useHold, useOpenedRows } from './useEdited.ts'
import { differs, leaveQuietly } from '../shared/ui/leave.ts'
import { notSaved, useOnce } from '../shared/ui/once.ts'

/** Чем показать чек у траты, за которую платил другой (Р-71). */
type Checks = {
  receipts: readonly Receipt[]
  goods: readonly GoodsCategory[]
  currencies: readonly Currency[]
}

/**
 * Комната: события, траты внутри них, переводы и «кто кому должен» (Р-30).
 *
 * Всё, кроме фактов, считается заново (условие 4 Р-01): итог события, баланс
 * комнаты и минимизация переводов нигде не хранятся. Записью становится
 * только перевод, который отметили сделанным.
 *
 * Чеки читаются ради трат, за которые платил другой (Р-71): операции у такого
 * чека нет, и открыть его больше негде. Комнату их чтение не задерживает.
 */
export function Room() {
  const { roomId } = useParams()
  const debts = useDebts()
  const ledger = useLedger()
  const receipts = useReceipts()
  // Комнату или событие удалили в другом окне — открытая здесь правка остаётся
  // на экране и скажет об этом сама (Р-102).
  const { rows: rooms, hold: holdRoom } = useOpenedRows(debts.data.rooms)
  const { rows: roomEvents, hold: holdEvent, drop: dropEvent } = useOpenedRows(debts.data.roomEvents)
  const room = roomById(rooms, roomId)

  if (debts.status === 'loading') return <p className="muted">Читаю…</p>
  if (debts.status === 'failed') return <p className="error">{debts.error}</p>
  if (!room) {
    return (
      <section className="screen">
        <p className="error">Такой комнаты нет — возможно, её удалили на другом устройстве.</p>
        <Link to="/debts">Ко всем долгам</Link>
      </section>
    )
  }

  const events = eventsOf(roomEvents, room.id).sort((a, b) => b.date.localeCompare(a.date))
  const spends = events.flatMap((event) => spendsOf(debts.data.roomSpends, event.id))
  const transfers = transfersOf(debts.data.roomTransfers, room.id).sort((a, b) => b.date.localeCompare(a.date))
  const currency = findCurrency(ledger.data.currencies, room.currency)
  const balances = roomBalances(room.personIds, spends, transfers)
  const money = (amount: number) => formatMoney({ amount, currency: room.currency }, currency)

  return (
    <section className="screen">
      <header className="screen-head">
        <div className="screen-head__row">
          <h1>{room.name}</h1>
          <div className="screen-head__tools">
            <Link className="gear" to="/debts" aria-label="Ко всем долгам">
              ←
            </Link>
          </div>
        </div>
        <p className="muted">
          {room.personIds.length} {plural(room.personIds.length, ['участник', 'участника', 'участников'])} ·{' '}
          {events.length} {plural(events.length, ['событие', 'события', 'событий'])} · потрачено{' '}
          {money(spentTotal(spends))}
        </p>
      </header>

      <WhoOwes room={room} balances={balances} spends={spends} people={debts.data.people} money={money} />

      {receipts.status === 'failed' && <p className="error">{receipts.error}</p>}
      <Events
        room={room}
        events={events}
        data={debts.data}
        currency={currency}
        checks={{ receipts: receipts.all, goods: receipts.goods, currencies: ledger.data.currencies }}
        hold={(event) => {
          const release = [holdRoom(room), holdEvent(event)]
          return () => release.forEach((each) => each())
        }}
        onRemoved={dropEvent}
      />

      <Transfers room={room} transfers={transfers} people={debts.data.people} money={money} currency={currency} />

      <ShareText
        text={() =>
          roomText({
            name: room.name,
            personIds: room.personIds,
            people: debts.data.people,
            events,
            spends,
            transfers,
            code: room.currency,
            currency,
          })
        }
      />

      {room.closed && <RemoveRoom room={room} data={debts.data} money={money} />}
    </section>
  )
}

// ─── Удаление закрытой комнаты ─────────────────────────────────────────────

/**
 * Удалить можно только закрытую комнату и только без связей с учётом (Р-57):
 * иначе тихо поменялись бы итоги прошлых месяцев — доля операции стала бы
 * «связь никуда не ведёт». Связь считается любая — и ручная, и от разделённого
 * чека (Р-69). Держит комнату и своя доля в трате, за которую платил другой:
 * она в расходе без операции (Р-75). Операции читаются лишь здесь,
 * у закрытой комнаты, при удалении траты или события (`SureDelete`) и
 * у открытого чека (`SpendReceipt`): остальному экрану они не нужны.
 */
function RemoveRoom({ room, data, money }: { room: RoomRecord; data: DebtsData; money: (amount: number) => string }) {
  const entries = useEntries()
  const receipts = useReceipts()
  const navigate = useNavigate()
  const [asked, setAsked] = useState(false)

  const held =
    entries.status === 'ready' && receipts.status === 'ready'
      ? roomLinks(room.id, entries.all, data, receipts.all)
      : null
  const removal = roomRemoval(room, data)
  const events = removal.events.length
  const spends = removal.spends.length
  const transfers = removal.transfers.length

  async function remove() {
    await db.putMany('roomSpends', removal.spends)
    await db.putMany('roomTransfers', removal.transfers)
    await db.putMany('roomEvents', removal.events)
    await db.put('rooms', removal.room)
    // Рядом с кнопкой живы формы трат и переводов: спросили бы о комнате, которой уже нет.
    leaveQuietly(() => navigate('/debts'))
  }

  return (
    <Fold id="room:remove" title="Удаление" folded>
      <p className="muted">
        Комната закрыта. Удаляется вместе с событиями, тратами и переводами; люди и разовые долги остаются.
      </p>
      {entries.status === 'failed' && <p className="error">{entries.error}</p>}
      {receipts.status === 'failed' && <p className="error">{receipts.error}</p>}

      {!asked && (
        <div className="row">
          <button type="button" className="btn" disabled={held === null} onClick={() => setAsked(true)}>
            Удалить комнату
          </button>
        </div>
      )}

      {asked && held !== null && isHeld(held) && (
        <>
          {held.all > 0 && (
            <p className="error">
              Связана с {held.all} {plural(held.all, ['операцией', 'операциями', 'операциями'])} учёта — удалить нельзя:
              их доля перестанет считаться.{untieHelps(held) && ' Сначала снимите связь в операциях.'}
            </p>
          )}
          {held.byReceipt > 0 && (
            <p className="error">
              По разделённым чекам — {held.byReceipt}
              {unsplitHelps(held) ? ': откройте комнату снова и нажмите у чека «Снять деление».' : '.'}
            </p>
          )}
          {held.friends && (
            <p className="error">
              Ваша доля в {held.friends.count} {plural(held.friends.count, ['трате', 'тратах', 'тратах'])} этой комнаты —
              в расходе месяцев, на {money(held.friends.amount)}. Удалите комнату — расход прошлых месяцев уменьшится,
              поэтому удалить нельзя.
            </p>
          )}
          <div className="row">
            <button type="button" className="btn" onClick={() => setAsked(false)}>
              Понятно
            </button>
          </div>
        </>
      )}

      {asked && held !== null && !isHeld(held) && (
        <>
          <p className="error">
            Удалить комнату «{room.name}», {events} {plural(events, ['событие', 'события', 'событий'])}, {spends}{' '}
            {plural(spends, ['трату', 'траты', 'трат'])}, {transfers}{' '}
            {plural(transfers, ['перевод', 'перевода', 'переводов'])}? Это не отменить.
          </p>
          <div className="form__actions">
            <button type="button" className="btn" onClick={() => setAsked(false)}>
              Отмена
            </button>
            <button type="button" className="btn btn--primary" onClick={() => void remove()}>
              Да, удалить
            </button>
          </div>
        </>
      )}
    </Fold>
  )
}

// ─── Кто кому должен ───────────────────────────────────────────────────────

function WhoOwes({
  room,
  balances,
  spends,
  people,
  money,
}: {
  room: { id: string; personIds: string[] }
  balances: Map<string, number>
  spends: readonly RoomSpend[]
  people: readonly Person[]
  money: (amount: number) => string
}) {
  const lines = settle(balances)
  const [error, setError] = useState('')
  // Одна запись за раз на все строки: остаток комнаты у них общий.
  const { busy, once } = useOnce()

  // Нужен ли ещё перевод — по переводам из базы, а не с экрана (Р-60).
  async function mark(line: Settlement) {
    setError('')
    await once(async () => {
      const transfer = markSettled(room, line, spends, await db.getAll('roomTransfers'), today())
      if (transfer) await db.put('roomTransfers', transfer)
    }).catch((problem: unknown) => setError(notSaved(problem)))
  }

  return (
    <div className="unit">
      <h2 className="unit__name">Кто кому должен</h2>
      <p className="muted">
        Это подсказка, а не запись: переводы считаются каждый раз заново. Записью становится тот, который
        вы отметите сделанным.
      </p>

      {lines.length === 0 && <p className="muted">Все в расчёте — переводить нечего.</p>}

      <ul className="plain">
        {lines.map((line) => (
          <li key={`${line.fromId}-${line.toId}`} className="line">
            <div className="line__main">
              {nameOf(people, line.fromId)} → {nameOf(people, line.toId)}
            </div>
            <div className="row row--wrap">
              <strong>{money(line.amount)}</strong>
              <button type="button" className="btn" disabled={busy} onClick={() => void mark(line)}>
                Перевели
              </button>
            </div>
          </li>
        ))}
      </ul>
      {error && <p className="error">{error}</p>}

      <Fold id="room:balances" title="Итог по участникам" sub folded>
        <ul className="plain">
          {[...balances].map(([personId, amount]) => (
            <li key={personId} className="line">
              <div className="line__main">{nameOf(people, personId)}</div>
              <div className="row row--wrap">
                <span className={amount === 0 ? 'muted' : amount > 0 ? 'good' : 'error'}>
                  {amount === 0 ? 'в расчёте' : amount > 0 ? `получит ${money(amount)}` : `должен ${money(-amount)}`}
                </span>
              </div>
            </li>
          ))}
        </ul>
      </Fold>
    </div>
  )
}

// ─── События и траты ───────────────────────────────────────────────────────

/**
 * Второе нажатие удаления траты или события. Среди удаляемых трат есть трата
 * разделённого чека (Р-69) — сказано до записи, что расход месяца вырастет:
 * её операция снова войдёт в него целиком. Есть трата, за которую платил
 * другой, — сказано, сколько из расхода уйдёт (Р-75). Операции и чеки
 * читаются, только когда это окошко открыто; пока не прочитаны, удалить
 * нельзя — предупреждение не должно опоздать.
 */
function SureDelete({
  spendIds,
  data,
  money,
  onDelete,
  onCancel,
}: {
  spendIds: readonly string[]
  data: DebtsData
  money: (amount: number) => string
  onDelete: () => void
  onCancel: () => void
}) {
  const entries = useEntries()
  const receipts = useReceipts()
  const loading = entries.status === 'loading' || receipts.status === 'loading'
  const back = loading ? 0 : receiptEntries(spendIds, entries.all, data, receipts.all)
  const own = loading ? null : friendSum(spendIds, entries.all, data, receipts.all)

  return (
    <>
      {own && <p className="error">Ваша доля, {money(own.amount)}, уйдёт из расхода.</p>}
      {back > 0 && (
        <p className="error">
          {spendIds.length === 1 ? 'Это трата разделённого чека' : 'Среди трат есть траты разделённых чеков'}:{' '}
          {back === 1
            ? 'операция снова войдёт в расход месяца целиком'
            : `${back} ${plural(back, ['операция', 'операции', 'операций'])} снова войдут в расход месяца целиком`}
          .
        </p>
      )}
      <button type="button" className="btn btn--danger" disabled={loading} onClick={onDelete}>
        Точно удалить
      </button>
      <button type="button" className="btn" onClick={onCancel}>
        Отмена
      </button>
    </>
  )
}

/** Держать событие и его комнату на экране, пока открыта правка (Р-102). */
type HoldEvent = (event: RoomEvent) => () => void

function Events({
  room,
  events,
  data,
  currency,
  checks,
  hold,
  onRemoved,
}: {
  room: { id: string; personIds: string[] }
  events: readonly RoomEvent[]
  data: DebtsData
  currency: Currency | null
  checks: Checks
  hold: HoldEvent
  /** Событие удалили здесь же: держать его незачем. */
  onRemoved: (eventId: string) => void
}) {
  const [adding, setAdding] = useState(false)

  return (
    <div className="unit">
      <h2 className="unit__name">События и траты</h2>
      <p className="muted">
        Событие — повод, на который скидывались. Траты живут внутри него, и участники берутся из состава
        события, а не всей комнаты.
      </p>

      {events.length === 0 && !adding && <p className="muted">Событий пока нет.</p>}

      {events.map((event, index) => (
        <EventCard
          key={event.id}
          event={event}
          room={room}
          data={data}
          currency={currency}
          checks={checks}
          folded={index > 0}
          hold={() => hold(event)}
          onRemoved={() => onRemoved(event.id)}
        />
      ))}

      {adding ? (
        <EventForm room={room} data={data} record={null} onDone={() => setAdding(false)} />
      ) : (
        <div className="row">
          <button type="button" className="btn btn--primary" onClick={() => setAdding(true)}>
            Новое событие
          </button>
        </div>
      )}
    </div>
  )
}

function EventCard({
  event,
  room,
  data,
  currency,
  checks,
  folded,
  hold,
  onRemoved,
}: {
  event: RoomEvent
  room: { id: string; personIds: string[] }
  data: DebtsData
  currency: Currency | null
  checks: Checks
  folded: boolean
  hold: () => () => void
  onRemoved: () => void
}) {
  const [adding, setAdding] = useState(false)
  const [editing, setEditing] = useState<RoomSpend | null>(null)
  const [renaming, setRenaming] = useState(false)
  const [sure, setSure] = useState(false)
  const spends = spendsOf(data.roomSpends, event.id)
  const code = currency?.code ?? ''
  const money = (amount: number) => formatMoney({ amount, currency: code }, currency)

  const others = paidByOthers(data)
  const receiptOfSpend = (spend: RoomSpend) =>
    others.has(spend.id) ? (checks.receipts.find((each) => each.id === spend.id) ?? null) : null

  async function removeEvent() {
    await db.put('roomEvents', removed(event))
    onRemoved()
  }

  async function removeSpend(spend: RoomSpend) {
    await db.put('roomSpends', removed(spend))
    // Удалили здесь же — форме этой траты спрашивать не о чем (Р-102).
    setEditing((was) => (was?.id === spend.id ? null : was))
  }

  return (
    <Fold
      id={`room:event:${event.id}`}
      title={event.name}
      sub
      folded={folded}
      summary={
        <span className="muted">
          {formatDate(event.date)} · {spends.length} {plural(spends.length, ['трата', 'траты', 'трат'])} ·{' '}
          {event.personIds.length} {plural(event.personIds.length, ['человек', 'человека', 'человек'])}
        </span>
      }
    >
      {renaming ? (
        <EventForm room={room} data={data} record={event} hold={hold} onDone={() => setRenaming(false)} />
      ) : sure ? (
        // Удалённое событие прячет и свои траты, а вернуть его нечем — поэтому со второго нажатия.
        <div className="row row--wrap">
          <SureDelete
            spendIds={spends.map((each) => each.id)}
            data={data}
            money={money}
            onDelete={() => void removeEvent()}
            onCancel={() => setSure(false)}
          />
        </div>
      ) : (
        <div className="row row--wrap">
          <button type="button" className="btn" onClick={() => setRenaming(true)}>
            Изменить событие
          </button>
          <button type="button" className="btn" onClick={() => setSure(true)}>
            Удалить
          </button>
        </div>
      )}

      <ul className="plain">
        {spends.map((spend) => (
          <SpendLine
            key={spend.id}
            spend={spend}
            event={event}
            data={data}
            money={money}
            receipt={receiptOfSpend(spend)}
            checks={checks}
            onEdit={(next) =>
              next.id === editing?.id ? setEditing(next) : closing([FORM.spend(event.id)], () => setEditing(next))
            }
            onDelete={() => void removeSpend(spend)}
          />
        ))}
      </ul>

      {spends.length > 0 && (
        <>
          <h3 className="unit__name">Итог события</h3>
          <p className="muted">Потрачено всего {money(spentTotal(spends))}</p>
          <ul className="plain">
            {totalsOf(spends).map((total) => (
              <li key={total.personId} className="line">
                <div className="line__main">
                  {nameOf(data.people, total.personId)}
                  <span className="muted">
                    {' · '}личные расходы {money(total.personal)} · оплачено {money(total.paid)}
                  </span>
                </div>
                <div className="row row--wrap">
                  <span className={total.net === 0 ? 'muted' : total.net > 0 ? 'good' : 'error'}>
                    {total.net === 0 ? 'в расчёте' : total.net > 0 ? `получит ${money(total.net)}` : `к оплате ${money(-total.net)}`}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}

      {adding || editing ? (
        <SpendForm
          // Форма помнит своё состояние: без ключа «Изменить» у другой траты
          // оставило бы в ней прежнюю, и «Сохранить» затёрло бы чужую (Р-91).
          key={editing?.id ?? 'new'}
          event={event}
          data={data}
          currency={currency}
          record={editing}
          hold={editing ? hold : undefined}
          onDone={() => {
            setEditing(null)
            setAdding(false)
          }}
        />
      ) : (
        <div className="row">
          <button type="button" className="btn" onClick={() => setAdding(true)}>
            Добавить трату
          </button>
        </div>
      )}
    </Fold>
  )
}

/**
 * Открытый чек траты. Операции читаются ради одного: удалённая — не повод
 * говорить «у чека есть операция» и запрещать смену плательщика (Р-71).
 */
function SpendReceipt({ receipt, data, checks }: { receipt: Receipt; data: DebtsData; checks: Checks }) {
  const entries = useEntries()
  if (entries.status === 'loading') return <p className="muted">Читаю…</p>
  if (entries.status === 'failed') return <p className="error">{entries.error}</p>

  return (
    <ReceiptLines
      receipt={withoutGoneEntry(receipt, entries.all)}
      entry={null}
      debts={data}
      goods={checks.goods}
      currencies={checks.currencies}
    />
  )
}

function SpendLine({
  spend,
  event,
  data,
  money,
  receipt,
  checks,
  onEdit,
  onDelete,
}: {
  spend: RoomSpend
  event: RoomEvent
  data: DebtsData
  money: (amount: number) => string
  /** Чек этой траты, если платил другой (Р-71); иначе null — такой открывается у своей операции. */
  receipt: Receipt | null
  checks: Checks
  onEdit: (spend: RoomSpend) => void
  onDelete: () => void
}) {
  const { people } = data
  const [sure, setSure] = useState(false)
  const [lines, setLines] = useState(false)
  const shares = sharesOf(spend)
  const missing = event.personIds.length - spend.split.length

  return (
    <li className="line">
      <div className="line__main">
        {spend.title}
        <span className="muted">
          {' · '}заплатил {nameOf(people, spend.payerId)} ·{' '}
          {MODE_WORD[splitMode(spend)]} · {spend.split.length}{' '}
          {plural(spend.split.length, ['человек', 'человека', 'человек'])}
        </span>
        {missing > 0 && (
          <div className="muted">
            в событии {event.personIds.length}{' '}
            {plural(event.personIds.length, ['участник', 'участника', 'участников'])}, в этой трате{' '}
            {spend.split.length}
          </div>
        )}
        <div className="muted">
          {[...shares].map(([personId, share]) => `${nameOf(people, personId)} ${money(share)}`).join(' · ')}
        </div>
        {receipt && lines && <SpendReceipt receipt={receipt} data={data} checks={checks} />}
      </div>
      <div className="row row--wrap">
        <strong>{money(spend.amount)}</strong>
        {sure ? (
          <SureDelete
            spendIds={[spend.id]}
            data={data}
            money={money}
            onDelete={onDelete}
            onCancel={() => setSure(false)}
          />
        ) : (
          <>
            {receipt && (
              <button
                type="button"
                className="btn"
                aria-expanded={lines}
                onClick={() => closing([FORM.split(receipt.id)], () => setLines((was) => !was))}
              >
                Чек
              </button>
            )}
            <button type="button" className="btn" onClick={() => onEdit(spend)}>
              Изменить
            </button>
            <button type="button" className="btn" onClick={() => setSure(true)}>
              Удалить
            </button>
          </>
        )}
      </div>
    </li>
  )
}

/** Чем называть поля события, когда их изменили и в другом окне. */
const EVENT_NAMES: FieldNames<RoomEvent> = { name: 'название', date: 'дата', personIds: 'кто участвовал' }

function EventForm({
  room,
  data,
  record,
  hold,
  onDone,
}: {
  room: { id: string; personIds: string[] }
  data: DebtsData
  record: RoomEvent | null
  hold?: (() => () => void) | undefined
  onDone: () => void
}) {
  const { people } = data
  useHold(hold)
  const [name, setName] = useState(record?.name ?? '')
  const [date, setDate] = useState(record?.date ?? today())
  const [chosen, setChosen] = useState<string[]>(record ? [...record.personIds] : [...room.personIds])
  const [was] = useState(chosen)
  const draft: EventDraft = { name, date, personIds: chosenInOrder(was, chosen) }
  const edited = useEdited(FORM.event, 'roomEvents', record, draft, onDone)
  const [error, setError] = useState('')
  const { busy, once } = useOnce()

  function toggle(id: string) {
    setChosen((was) => (was.includes(id) ? was.filter((each) => each !== id) : [...was, id]))
  }

  async function submit(revive = false) {
    setError('')
    // Не записалось — форма остаётся с введённым, кнопка снова доступна.
    await once(async () => {
      if (!edited.opened) {
        const problem = eventProblem(draft)
        if (problem) return setError(problem)
        await db.put('roomEvents', createEvent(room.id, draft))
        return onDone()
      }
      const done = await edited.save(
        { make: (typed, opened) => ({ record: updateEvent(opened, typed) }), check: (merged) => eventProblem(merged) },
        revive,
      )
      if ('problem' in done) setError(done.problem)
    }).catch((failure: unknown) => setError(notSaved(failure)))
  }

  return (
    <div className="form">
      <label className="field">
        Название
        <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Повод" autoFocus />
      </label>

      <label className="field">
        Когда
        <input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
      </label>

      <fieldset className="field">
        <legend>Кто участвовал</legend>
        {orderedIds(people, room.personIds).map((id) => (
          <label key={id} className="check">
            <input type="checkbox" checked={chosen.includes(id)} onChange={() => toggle(id)} />
            {nameOf(people, id)}
          </label>
        ))}
      </fieldset>
      <p className="muted">
        Состав подставится в новую трату. Уже записанные траты он не меняет: доли в них записаны поимённо.
      </p>

      {error && <p className="error">{error}</p>}
      <EditedNote
        result={edited.result}
        names={EVENT_NAMES}
        // Удалили и комнату — событие вернулось бы туда, где его никто не увидит.
        onRevive={roomById(data.rooms, room.id) ? () => void submit(true) : undefined}
        onClose={edited.close}
      />

      <div className="form__actions">
        <button type="button" className="btn" onClick={onDone}>
          Отмена
        </button>
        <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void submit()}>
          {record ? 'Сохранить' : 'Завести'}
        </button>
      </div>
    </div>
  )
}

/** Способ деления словом — в строке траты и в выборе формы. */
const MODE_WORD: Record<SplitMode, string> = {
  equal: 'поровну',
  amounts: 'суммами',
  weights: 'весами',
}

/** Что значит поле у человека при каждом способе и что в нём, если пусто. */
const MODE_HINT: Record<SplitMode, string> = {
  equal: 'Все отмеченные платят поровну. Остаток от деления достаётся тому, кто платил.',
  amounts:
    'Вписанная сумма — его личный расход: «взял на эту сумму». Пустое поле — поровну с остальными пустыми. ' +
    'Остаток от деления достаётся тому, кто платил.',
  weights:
    'Вес — сколько порций: «Боре две, Вере одна». Можно дробный — полторы. Пустое поле — одна порция, ноль — ' +
    'ничего не должен. Остаток от деления достаётся тому, кто платил.',
}

/** Вес из строки: «2», «1,5». Отрицательный и нечисловой — отказ. */
function parseWeight(value: string): number | null {
  const number = Number(value.trim().replace(',', '.'))
  return Number.isFinite(number) && number >= 0 ? number : null
}

/** Число для поля ввода: 1234.5 → «1234,5». */
function field(value: number): string {
  return String(value).replace('.', ',')
}

/** Чем называть поля траты, когда их изменили и в другом окне. */
const SPEND_NAMES: FieldNames<RoomSpend> = {
  title: 'название',
  date: 'дата',
  payerId: 'кто заплатил',
  amount: 'сумма',
  split: 'доли',
}

/**
 * Можно ли поменять плательщика. Трата чека с операцией: платил я, иначе
 * операции бы не было (Р-71). Удалённая операция не в счёт — отвязывать
 * её не нужно.
 */
async function newPayerProblem(spend: RoomSpend, people: readonly Person[]): Promise<string | null> {
  const me = selfOf(people)
  if (!me) return null
  const fresh = await db.get('receipts', spend.id)
  const entry = fresh?.entryId ? await db.get('entries', fresh.entryId) : undefined
  const receipt = fresh && withoutGoneEntry(fresh, entry ? [entry] : [])
  return payerProblem(receipt, spend.payerId, me.id)
}

function SpendForm({
  event,
  data,
  currency,
  record,
  hold,
  onDone,
}: {
  event: RoomEvent
  data: DebtsData
  currency: Currency | null
  record: RoomSpend | null
  hold: (() => () => void) | undefined
  onDone: () => void
}) {
  const { people } = data
  useHold(hold)
  const decimals = currency?.decimals ?? 0
  const [title, setTitle] = useState(record?.title ?? '')
  const [date, setDate] = useState(record?.date ?? event.date)
  const [payerId, setPayerId] = useState(record?.payerId ?? event.personIds[0] ?? '')
  // Правка открывается с записанным, а не с пустыми полями: иначе сумму
  // пришлось бы вспоминать и вводить заново ради одной опечатки в названии.
  const [amount, setAmount] = useState(record ? field(toMajor(record.amount, decimals)) : '')
  const [mode, setMode] = useState<SplitMode>(record ? splitMode(record) : 'equal')
  const [chosen, setChosen] = useState<string[]>(
    record ? record.split.map((part) => part.personId) : [...event.personIds],
  )
  const [typed, setTyped] = useState<Record<string, string>>(() => {
    const out: Record<string, string> = {}
    for (const part of record?.split ?? []) {
      if (part.share !== undefined) out[part.personId] = field(toMajor(part.share, decimals))
      else if (part.weight !== undefined && part.weight !== 1) out[part.personId] = field(part.weight)
    }
    return out
  })
  const [was] = useState(chosen)
  const now = { title, date, payerId, amount, mode, ids: chosenInOrder(was, chosen), typed }
  const edited = useEdited(FORM.spend(event.id), 'roomSpends', record, now, onDone)
  const [error, setError] = useState('')
  const { busy, once } = useOnce()

  // Люди, которых трата делит, но в событии их уже нет, — не теряются при правке.
  const listed = orderedIds(people, [...event.personIds, ...chosen.filter((id) => !event.personIds.includes(id))])

  function toggle(id: string) {
    setChosen((was) => (was.includes(id) ? was.filter((each) => each !== id) : [...was, id]))
  }

  function switchMode(next: SplitMode) {
    // Число в поле значит разное при разных способах: 700 рублей — не 700 порций.
    setMode(next)
    setTyped({})
    setError('')
  }

  /** Набранное — в трату; `opened` — null у новой. */
  function make(form: typeof now, opened: RoomSpend | null): Made<RoomSpend> {
    if (!currency) return { problem: 'у комнаты валюта, которой нет в справочнике' }
    if (form.title.trim() === '') return { problem: 'не сказано, за что платили' }
    const parsed = parseAmount(form.amount, currency.decimals)
    if (!parsed || parsed.amount === 0) return { problem: 'сумма — положительное число' }
    if (form.ids.length === 0) return { problem: 'не выбрано, на кого делится' }

    const split: SpendDraft['split'] = []
    for (const personId of form.ids) {
      const text = (form.typed[personId] ?? '').trim()
      if (form.mode === 'equal' || text === '') {
        split.push({ personId })
        continue
      }
      if (form.mode === 'amounts') {
        const share = parseAmount(text, currency.decimals)
        if (!share) return { problem: `сумма у «${nameOf(people, personId)}» — число в ${currency.code} или пусто` }
        split.push({ personId, share: share.amount })
        continue
      }
      const weight = parseWeight(text)
      if (weight === null) return { problem: `вес у «${nameOf(people, personId)}» — число порций или пусто` }
      split.push(weight === 1 ? { personId } : { personId, weight })
    }

    const draft: SpendDraft = { title: form.title, date: form.date, payerId: form.payerId, amount: parsed.amount, split }
    return { record: opened ? updateSpend(opened, draft) : createSpend(event.id, draft) }
  }

  async function submit(revive = false) {
    setError('')
    await once(async () => {
      if (!edited.opened) {
        const made = make(now, null)
        if ('problem' in made) return setError(made.problem)
        const problem = spendProblem(made.record)
        if (problem) return setError(problem)
        await db.put('roomSpends', made.record)
        return onDone()
      }
      const done = await edited.save(
        {
          make,
          together: [['amount', 'payerId', 'split']],
          async check(merged, _spends, lying) {
            const owner = await db.get('roomEvents', merged.eventId)
            if (!owner || owner.deleted) return 'событие этой траты удалили в другом окне или на другом устройстве'
            const problem = spendProblem(merged)
            return problem ?? (merged.payerId === lying?.payerId ? null : newPayerProblem(merged, people))
          },
        },
        revive,
      )
      if ('problem' in done) setError(done.problem)
    }).catch((failure: unknown) => setError(notSaved(failure)))
  }
  const ownerAlive = data.roomEvents.some((each) => each.id === event.id && !each.deleted)

  return (
    <div className="form">
      <label className="field">
        Что
        <input value={title} onChange={(input) => setTitle(input.target.value)} placeholder="За что платили" autoFocus />
      </label>

      <label className="field">
        Сколько, {currency?.code ?? ''}
        <input value={amount} onChange={(input) => setAmount(input.target.value)} inputMode="decimal" />
      </label>

      <label className="field">
        Кто заплатил
        <select value={payerId} onChange={(input) => setPayerId(input.target.value)}>
          {listed.map((id) => (
            <option key={id} value={id}>
              {nameOf(people, id)}
            </option>
          ))}
        </select>
      </label>

      <label className="field">
        Когда
        <input type="date" value={date} onChange={(input) => setDate(input.target.value)} />
      </label>

      <label className="field">
        Как делить
        <select value={mode} onChange={(input) => switchMode(input.target.value as SplitMode)}>
          <option value="equal">Поровну</option>
          <option value="amounts">Суммами — кто на сколько взял</option>
          <option value="weights">Весами — кому сколько порций</option>
        </select>
      </label>

      <fieldset className="field">
        <legend>На кого делится</legend>
        {listed.map((id) => (
          <div key={id} className="row row--wrap">
            <label className="check">
              <input type="checkbox" checked={chosen.includes(id)} onChange={() => toggle(id)} />
              {nameOf(people, id)}
            </label>
            {mode !== 'equal' && chosen.includes(id) && (
              <input
                value={typed[id] ?? ''}
                onChange={(input) => setTyped((was) => ({ ...was, [id]: input.target.value }))}
                placeholder={mode === 'amounts' ? 'поровну' : 'одна порция'}
                inputMode="decimal"
                aria-label={mode === 'amounts' ? `сумма у ${nameOf(people, id)}` : `вес у ${nameOf(people, id)}`}
              />
            )}
          </div>
        ))}
      </fieldset>
      <p className="muted">{MODE_HINT[mode]}</p>

      {error && <p className="error">{error}</p>}
      <EditedNote
        result={edited.result}
        names={SPEND_NAMES}
        // Удалили и событие — трата вернулась бы туда, где её никто не увидит.
        onRevive={ownerAlive ? () => void submit(true) : undefined}
        onClose={edited.close}
      />

      <div className="form__actions">
        <button type="button" className="btn" onClick={onDone}>
          Отмена
        </button>
        <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void submit()}>
          {record ? 'Сохранить' : 'Добавить'}
        </button>
      </div>
    </div>
  )
}

// ─── Переводы ──────────────────────────────────────────────────────────────

function Transfers({
  room,
  transfers,
  people,
  money,
  currency,
}: {
  room: { id: string; personIds: string[] }
  transfers: readonly RoomTransfer[]
  people: readonly Person[]
  money: (amount: number) => string
  currency: Currency | null
}) {
  const [adding, setAdding] = useState(false)
  const [fromId, setFromId] = useState(room.personIds[0] ?? '')
  const [toId, setToId] = useState(room.personIds[1] ?? '')
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  // «Отмена» полей не чистит, поэтому `adding`; «Кто» и «Кому» стоят сами — не набранное.
  useTyped(FORM.transfer, adding && differs({}, { amount, note }))
  const [error, setError] = useState('')
  // Какой перевод ждёт второго нажатия «Точно удалить».
  const [sure, setSure] = useState<string | null>(null)
  const { busy, once } = useOnce()

  async function submit() {
    if (!currency) return setError('у комнаты валюта, которой нет в справочнике')
    const parsed = parseAmount(amount, currency.decimals)
    if (!parsed) return setError('сумма — положительное число')
    if (fromId === toId) return setError('перевод самому себе ничего не меняет')

    setError('')
    await once(async () => {
      await db.put('roomTransfers', createTransfer(room.id, { fromId, toId, amount: parsed.amount, date: today(), note }))
      setAmount('')
      setNote('')
      setAdding(false)
    }).catch((problem: unknown) => setError(notSaved(problem)))
  }

  return (
    <Fold id="room:transfers" title="Переводы" summary={<span className="muted">{transfers.length}</span>} folded>
      <p className="muted">
        Кто кому уже вернул. Банк — по желанию: справочника банков нет, там банки друзей, а не ваши счета.
      </p>

      {transfers.length === 0 && <p className="muted">Переводов пока не было.</p>}

      <ul className="plain">
        {transfers.map((transfer) => (
          <li key={transfer.id} className="line">
            <div className="line__main">
              {nameOf(people, transfer.fromId)} → {nameOf(people, transfer.toId)}
              <span className="muted">
                {' · '}
                {formatDate(transfer.date)}
                {transfer.note ? ` · ${transfer.note}` : ''}
              </span>
            </div>
            <div className="row row--wrap">
              <strong>{money(transfer.amount)}</strong>
              {sure === transfer.id ? (
                <>
                  <button
                    type="button"
                    className="btn btn--danger"
                    onClick={() => void db.put('roomTransfers', removed(transfer))}
                  >
                    Точно удалить
                  </button>
                  <button type="button" className="btn" onClick={() => setSure(null)}>
                    Отмена
                  </button>
                </>
              ) : (
                <button type="button" className="btn" onClick={() => setSure(transfer.id)}>
                  Удалить
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>

      {adding ? (
        <div className="form">
          <label className="field">
            Кто перевёл
            <select value={fromId} onChange={(input) => setFromId(input.target.value)}>
              {orderedIds(people, room.personIds).map((id) => (
                <option key={id} value={id}>
                  {nameOf(people, id)}
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            Кому
            <select value={toId} onChange={(input) => setToId(input.target.value)}>
              {orderedIds(people, room.personIds).map((id) => (
                <option key={id} value={id}>
                  {nameOf(people, id)}
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            Сколько, {currency?.code ?? ''}
            <input value={amount} onChange={(input) => setAmount(input.target.value)} inputMode="decimal" />
          </label>

          <label className="field">
            Куда
            <input value={note} onChange={(input) => setNote(input.target.value)} placeholder="на Сбер, если нужно" />
          </label>

          {error && <p className="error">{error}</p>}

          <div className="form__actions">
            <button type="button" className="btn" onClick={() => setAdding(false)}>
              Отмена
            </button>
            <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void submit()}>
              Записать
            </button>
          </div>
        </div>
      ) : (
        <div className="row">
          <button type="button" className="btn" onClick={() => setAdding(true)}>
            Записать перевод
          </button>
        </div>
      )}
    </Fold>
  )
}

// ─── Итог друзьям ──────────────────────────────────────────────────────────

function ShareText({ text }: { text: () => string }) {
  return (
    <div className="unit">
      <h2 className="unit__name">Итог друзьям</h2>
      <p className="muted">
        Друзья получают снимок текстом, а не живую комнату: вести её может только один человек. В тексте —
        и суммы, и основания.
      </p>
      <CopyText label="Скопировать итог" done="Итог скопирован — отправьте его друзьям" text={text} />
    </div>
  )
}
