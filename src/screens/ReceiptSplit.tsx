import { Fragment, useState } from 'react'
import { Link } from 'react-router-dom'
import { db } from '../app/core.ts'
import type { Currency, Entry, LineMark, Person, Receipt } from '../app/model.ts'
import { createPerson, nameOf, personProblem, sortedPeople } from '../modules/debts/records.ts'
import { selfOf, type DebtsData } from '../modules/debts/summary.ts'
import { findCurrency, formatMoney } from '../modules/money/money.ts'
import { formatDate, nowIso } from '../shared/core/dates.ts'
import { ulid } from '../shared/core/id.ts'
import { differs } from '../shared/ui/leave.ts'
import { notSaved, useOnce } from '../shared/ui/once.ts'
import { linkNote } from '../summary/links.ts'
import { quantityText, receiptTitle } from '../summary/receipt-links.ts'
import {
  defaultRoomName,
  eventChoices,
  linkedByHand,
  receiptShares,
  roomChoices,
  SPLIT_MIN_PEOPLE,
  splitExtra,
  splitOf,
  splitStart,
  splitToWrite,
  tapMark,
  unsplitToWrite,
  withMarks,
  type SplitDebts,
} from '../summary/receipt-split.ts'
import { receiptText } from '../summary/receipt-text.ts'
import { CopyText } from './CopyText.tsx'
import { FORM, useTyped } from './typed.ts'

/** Долги из базы, а не с экрана: второй тап приходит раньше перерисовки (Р-60). */
export async function freshDebts(): Promise<SplitDebts> {
  const [people, rooms, roomEvents, roomSpends] = await Promise.all([
    db.getAll('people'),
    db.getAll('rooms'),
    db.getAll('roomEvents'),
    db.getAll('roomSpends'),
  ])
  return { people, rooms, roomEvents, roomSpends }
}

/**
 * Деление чека на людей (Р-68): кнопка «Разделить» — или своя доля, если
 * чек уже разделён, — и форма с отметками. Расчёт и «что записать» —
 * `summary/receipt-split.ts`, здесь только показ. У разделённого чека, кто бы
 * ни платил, — «Скопировать друзьям» (Р-71), текст — `summary/receipt-text.ts`.
 *
 * `open` держит тот, кто показывает чек: пока форма открыта, строки чека
 * стоят в ней самой, и второй раз их рядом не нужно.
 */
export function ReceiptSplit({
  receipt,
  entry,
  debts,
  currencies,
  open,
  onOpen,
}: {
  receipt: Receipt
  /** Операция чека; у чека без операции — null. */
  entry: Entry | null
  debts: DebtsData
  currencies: readonly Currency[]
  open: boolean
  onOpen: (open: boolean) => void
}) {
  const [sure, setSure] = useState(false)
  const [error, setError] = useState('')
  const { busy, once } = useOnce()
  const split = splitOf(receipt, debts)
  const me = selfOf(debts.people)
  const show = (amount: number, code: string) => formatMoney({ amount, currency: code }, findCurrency(currencies, code))

  async function unsplit() {
    await once(async () => {
      const made = unsplitToWrite(await db.get('receipts', receipt.id), await freshDebts())
      if ('problem' in made) return setError(made.problem)
      setError('')
      await db.put('roomSpends', made.spend)
      setSure(false)
    }).catch((failure: unknown) => setError(notSaved(failure)))
  }

  if (open) {
    if (!me) {
      return (
        <p>
          Сначала отметьте себя среди людей — галочкой «это я» на <Link to="/debts">«Долгах»</Link>.
        </p>
      )
    }
    if (!split && linkedByHand(entry, receipt.id)) {
      return (
        <div className="split">
          <p>
            Операция чека уже связана с долгами: {entry && linkNote(entry, debts, currencies, [receipt])}. Разделить чек ещё раз —
            посчитать трату дважды. Сначала снимите связь — «Связь» у операции.
          </p>
          <div className="row">
            <button type="button" className="btn" onClick={() => onOpen(false)}>
              Понятно
            </button>
          </div>
        </div>
      )
    }
    return <SplitForm receipt={receipt} debts={debts} me={me} currencies={currencies} onDone={() => onOpen(false)} />
  }

  if (!split) {
    return (
      <div className="split">
        <div className="row">
          <button type="button" className="btn" onClick={() => onOpen(true)}>
            Разделить
          </button>
        </div>
        {error && <p className="error">{error}</p>}
      </div>
    )
  }

  const code = split.room.currency
  // Операция есть — доля в расходе считается по ней, кто бы ни стоял плательщиком (Р-69);
  // нет и платил другой — доля входит в расход сама, в день траты (Р-74).
  const noEntry = split.paidByOther && !receipt.entryId
  return (
    <div className="split">
      <p>
        {split.mine === null
          ? `Разделён: ${show(split.spend.amount, code)}, своя доля не посчитана — нет пометки «это я»`
          : `Моя доля ${show(split.mine, code)} из ${show(split.spend.amount, code)}${noEntry && split.mine > 0 ? ' — входит в расход месяца' : ''}`}
        {' · '}комната <Link to={`/debts/${split.room.id}`}>«{split.room.name}»</Link>
      </p>
      {noEntry && (
        <p className="basis">Кто платил: {nameOf(debts.people, split.spend.payerId)} — операции по этому чеку не будет</p>
      )}
      {split.changed && <p className="basis">доли изменены в комнате</p>}
      {split.closed ? (
        <p className="basis">{split.closed} — деление не правится</p>
      ) : sure ? (
        <>
          <p>
            Снять деление? Трата удалится из комнаты «{split.room.name}», а отметки на строках, комната и событие
            останутся.
            {noEntry && ' Чек снова будет ждать операцию — на «Месяце», в «Чеках без операции».'}
          </p>
          <div className="row row--wrap">
            <button type="button" className="btn btn--danger" disabled={busy} onClick={() => void unsplit()}>
              Точно снять
            </button>
            <button type="button" className="btn" onClick={() => setSure(false)}>
              Оставить
            </button>
          </div>
        </>
      ) : (
        <div className="row row--wrap">
          <button type="button" className="btn" onClick={() => onOpen(true)}>
            Изменить деление
          </button>
          <button type="button" className="btn" onClick={() => setSure(true)}>
            Снять деление
          </button>
        </div>
      )}
      {error && <p className="error">{error}</p>}
      <div className="split-share">
        <CopyText
          label="Скопировать друзьям"
          done="Чек скопирован — отправьте его друзьям"
          text={() => receiptText({ receipt, split, people: debts.people, currency: findCurrency(currencies, code) })}
        />
        {/* Текст читают другие: «Я» им ни о ком не говорит. */}
        {me && me.name.toLocaleLowerCase('ru') === 'я' && (
          <p className="basis">
            В тексте вы — «{me.name}». Своё имя вписывается на <Link to="/debts">«Долгах»</Link>.
          </p>
        )}
      </div>
    </div>
  )
}

/** Комната или событие «новое» в списке выбора. */
const NEW = 'new'

function SplitForm({
  receipt,
  debts,
  me,
  currencies,
  onDone,
}: {
  receipt: Receipt
  debts: DebtsData
  me: Person
  currencies: readonly Currency[]
  onDone: () => void
}) {
  // Чем форма открылась, тем и живёт: люди, отметки и правка это или новое.
  const [start] = useState(() => splitStart(receipt, debts, me.id))
  const [was] = useState(() => splitOf(receipt, debts))
  const [ids] = useState(() => ({ room: ulid(), event: ulid() }))
  const [chosen, setChosen] = useState<string[]>(start.personIds)
  const [marks, setMarks] = useState<LineMark[][]>(start.marks)
  const [added, setAdded] = useState<Person[]>([])
  const [name, setName] = useState('')
  const [payerPick, setPayerPick] = useState(start.payerId)
  // null — человек не выбирал сам, берётся умолчание.
  const [roomPick, setRoomPick] = useState<string | null>(start.place?.roomId ?? null)
  const [roomName, setRoomName] = useState<string | null>(null)
  const [eventPick, setEventPick] = useState<string>(start.place?.eventId ?? NEW)
  // Порядок отметок — не правка: сняли и отметили снова — всё как было (Р-97).
  const typed = {
    ids: [...chosen].sort(),
    marks: marks.map((line) => [...line].sort((a, b) => a.personId.localeCompare(b.personId))),
    name,
    payerPick,
    roomPick,
    roomName,
    eventPick,
  }
  const [opened] = useState(typed)
  useTyped(FORM.split(receipt.id), differs(opened, typed))
  const [personError, setPersonError] = useState('')
  const [error, setError] = useState('')
  const { busy, once } = useOnce()

  // Только что заведённый есть в форме раньше, чем экран перечитает базу.
  const people = [...debts.people, ...added.filter((each) => !debts.people.some((known) => known.id === each.id))]
  const listed = sortedPeople(people).map((each) => each.id)
  const everyone = [...listed, ...chosen.filter((id) => !listed.includes(id))]
  const ordered = everyone.filter((id) => chosen.includes(id))
  // Платил я или любой из отмеченных. Плательщика, которого поставили в комнате
  // и который чек не делит, форма молча не меняет. Сняли отметку с выбранного — снова я.
  const payers = [...new Set([me.id, ...ordered, ...(was ? [was.spend.payerId] : [])])]
  const payerId = payers.includes(payerPick) ? payerPick : me.id
  const byOther = payerId !== me.id

  const code = receipt.total.currency
  const show = (amount: number) => formatMoney({ amount, currency: code }, findCurrency(currencies, code))
  const enough = chosen.length >= SPLIT_MIN_PEOPLE
  const shares = receiptShares({ total: receipt.total, lines: withMarks(receipt.lines, marks) }, ordered, payerId)
  const extra = splitExtra(receipt)

  const rooms = roomChoices(debts.rooms, code, chosen)
  const fits = enough ? rooms.find((each) => each.all) : undefined
  const roomId = roomPick ?? fits?.room.id ?? NEW
  const newRoomName = roomName ?? defaultRoomName(people, ordered, me.id)
  const events = roomId === NEW ? [] : eventChoices(debts.roomEvents, roomId)
  const eventId = events.some((each) => each.id === eventPick) ? eventPick : NEW

  function togglePerson(id: string) {
    // От прошлого состояния, а не с экрана: два быстрых касания приходят раньше перерисовки.
    setChosen((all) => (all.includes(id) ? all.filter((each) => each !== id) : [...all, id]))
    // Убрали человека — его отметки со строк уходят; у добавленного их ещё нет.
    setMarks((all) => all.map((line) => line.filter((each) => each.personId !== id)))
  }

  function tap(at: number, personId: string) {
    const line = receipt.lines[at]
    if (!line) return
    setMarks((all) => all.map((own, index) => (index === at ? tapMark(line, own, personId) : own)))
  }

  async function addPerson() {
    await once(async () => {
      const draft = { name, self: false }
      const problem = personProblem(await db.getAll('people'), draft)
      if (problem) return setPersonError(problem)
      setPersonError('')
      const person = await db.put('people', createPerson(draft))
      setAdded((all) => [...all, person])
      setChosen((all) => [...all, person.id])
      setName('')
    }).catch((failure: unknown) => setPersonError(notSaved(failure)))
  }

  async function save() {
    await once(async () => {
      const fresh = await db.get('receipts', receipt.id)
      const made = splitToWrite(
        {
          receipt: fresh,
          entry: fresh?.entryId ? await db.get('entries', fresh.entryId) : undefined,
          debts: await freshDebts(),
        },
        {
          editing: was !== null,
          personIds: ordered,
          payerId,
          marks,
          room: roomId === NEW ? { name: newRoomName } : { id: roomId },
          eventId: eventId === NEW ? null : eventId,
        },
        ids,
        nowIso(),
      )
      if ('problem' in made) return setError(`Не записано: ${made.problem}`)
      setError('')
      // Трата — последней: сбой на полпути не оставит трату без комнаты.
      await db.put('receipts', made.receipt)
      if (made.room) await db.put('rooms', made.room)
      if (made.event) await db.put('roomEvents', made.event)
      await db.put('roomSpends', made.spend)
      onDone()
    }).catch((failure: unknown) => setError(notSaved(failure)))
  }

  return (
    <div className="form split split-form">
      <div>
        <h3 className="split-form__title">Кто</h3>
        <div className="chips">
          {everyone.map((id) => (
            <button
              key={id}
              type="button"
              className={chosen.includes(id) ? 'chip chip--on' : 'chip'}
              aria-pressed={chosen.includes(id)}
              onClick={() => togglePerson(id)}
            >
              {nameOf(people, id)}
            </button>
          ))}
        </div>
        <div className="row row--wrap split-form__add">
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Новый человек"
            aria-label="Имя нового человека"
          />
          <button type="button" className="btn" disabled={busy} onClick={() => void addPerson()}>
            Добавить
          </button>
        </div>
        {personError && <p className="error">{personError}</p>}
        {!enough && <p className="basis">Нужно хотя бы двое — отметьте, с кем делите чек.</p>}
      </div>

      {enough && (
        <div>
          <label className="field">
            Кто платил
            <select value={payerId} onChange={(event) => setPayerPick(event.target.value)}>
              {payers.map((id) => (
                <option key={id} value={id} disabled={id !== me.id && receipt.entryId !== undefined}>
                  {nameOf(people, id)}
                </option>
              ))}
            </select>
          </label>
          {receipt.entryId !== undefined ? (
            <p className="basis">У чека есть операция — значит, платили вы. Платил другой — сначала отвяжите операцию.</p>
          ) : byOther ? (
            <p className="basis">
              Операции по этому чеку не будет, а ваша доля войдёт в расход месяца сама — в день траты. Чек останется
              у траты в комнате — кнопкой «Чек».
            </p>
          ) : (
            was?.paidByOther && (
              <p className="basis">Платили вы — чек снова ждёт операцию: на «Месяце», в «Чеках без операции».</p>
            )
          )}
        </div>
      )}

      {enough && (
        <div>
          <h3 className="split-form__title">Что кто взял</h3>
          <p className="basis">
            Несколько человек на строке — поровну. Строка в штуках: каждое касание добавляет человеку ещё одну часть,
            после последней — снова ноль.
          </p>
          <ul className="plain">
            {receipt.lines.map((line, at) => {
              const own = marks[at] ?? []
              return (
                <li key={at} className="split-line">
                  <div className="split-line__head">
                    <div>
                      {line.discount ? 'Скидка на чек' : (line.product ?? line.text)}
                      <div className="basis">
                        {line.discount ? 'по доле съеденного' : quantityText(line)}
                        {!line.discount && own.length === 0 && ' · на всех'}
                      </div>
                    </div>
                    <div className="split-line__sum">{line.discount ? `−${show(line.sum)}` : show(line.sum)}</div>
                  </div>
                  {!line.discount && (
                    <div className="chips">
                      {ordered.map((id) => {
                        const mark = own.find((each) => each.personId === id)
                        return (
                          <button
                            key={id}
                            type="button"
                            className={mark ? 'chip chip--on' : 'chip'}
                            aria-pressed={Boolean(mark)}
                            onClick={() => tap(at, id)}
                          >
                            {nameOf(people, id)}
                            {mark?.parts ? ` ×${mark.parts}` : ''}
                          </button>
                        )
                      })}
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
          {extra !== 0 && (
            <p className="basis">
              Итог чека {extra > 0 ? 'больше' : 'меньше'} суммы строк на {show(Math.abs(extra))}
              {extra > 0 ? ' — обслуживание, чаевые или ошибка чтения' : ' — ошибка чтения или скидка не строкой'}. Разница
              разложена по доле съеденного.
            </p>
          )}
        </div>
      )}

      {enough && (
        <div className="split-form__where">
          <h3 className="split-form__title">Куда</h3>
          {was ? (
            <p>
              Комната «{was.room.name}», событие «{was.event.name}»
            </p>
          ) : (
            <>
              <label className="field">
                Комната
                <select value={roomId} onChange={(event) => setRoomPick(event.target.value)}>
                  <option value={NEW}>Новая комната</option>
                  {rooms.map(({ room, all }) => (
                    <option key={room.id} value={room.id}>
                      {room.name}
                      {!all && ' — добавим, кого нет'}
                    </option>
                  ))}
                </select>
              </label>
              {roomId === NEW ? (
                <label className="field">
                  Название комнаты
                  <input value={newRoomName} onChange={(event) => setRoomName(event.target.value)} />
                </label>
              ) : (
                <label className="field">
                  Событие
                  <select value={eventId} onChange={(event) => setEventPick(event.target.value)}>
                    <option value={NEW}>Новое: {receiptTitle(receipt)}</option>
                    {events.map((each) => (
                      <option key={each.id} value={each.id}>
                        {each.name} · {formatDate(each.date)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {roomId === NEW && <p className="basis">Событие в ней — «{receiptTitle(receipt)}»</p>}
            </>
          )}
          <p className="basis">Кто платил — {nameOf(people, payerId)}. Трата ляжет в комнату суммами: каждому — его доля.</p>
        </div>
      )}

      {was?.changed && (
        <p className="error">Трату поправили в комнате: сохранение заменит её доли теми, что посчитаны здесь.</p>
      )}
      {error && <p className="error">{error}</p>}

      <div className="form__actions">
        <button type="button" className="btn" onClick={onDone}>
          Отмена
        </button>
        <button type="button" className="btn btn--primary" disabled={busy || !enough} onClick={() => void save()}>
          {was ? 'Сохранить' : 'Записать'}
        </button>
      </div>

      {enough && (
        <div className="split-total" aria-live="polite">
          {[...shares].map(([id, share], at) => (
            <Fragment key={id}>
              {`${nameOf(people, id)} — `}
              <b>{show(share)}</b>
              {at < shares.size - 1 && ', '}
            </Fragment>
          ))}
        </div>
      )}
    </div>
  )
}
