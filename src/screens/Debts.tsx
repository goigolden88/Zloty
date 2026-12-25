import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { db } from '../app/core.ts'
import type { Currency, Loan, Money, Person, Room } from '../app/model.ts'
import { byYearMonth, lastEventDate, type ByMonth } from '../modules/debts/byMonth.ts'
import { loanGroups } from '../modules/debts/loanGroups.ts'
import { lastRepayment, loanState, signedLeft } from '../modules/debts/loans.ts'
import {
  createLoan,
  createPerson,
  createRepayment,
  createRoom,
  nameOf,
  personProblem,
  removed,
  repayAll,
  roomProblem,
  setClosed,
  sortedPeople,
  updatePerson,
  type LoanDraft,
  type PersonDraft,
  type RoomDraft,
} from '../modules/debts/records.ts'
import { debtTotals, debtsByPerson, selfOf, type DebtsData, type PersonDebt } from '../modules/debts/summary.ts'
import { useDebts } from '../modules/debts/useDebts.ts'
import { baseCurrencyOf, readProfile } from '../modules/ledger/profile.ts'
import { useLedger, type LedgerData } from '../modules/ledger/useLedger.ts'
import { findCurrency, formatMoney, parseAmount } from '../modules/money/money.ts'
import { formatDateLoose, monthName, today } from '../shared/core/dates.ts'
import { EditedNote } from '../shared/ui/EditedNote.tsx'
import type { FieldNames } from '../shared/ui/edited.ts'
import { Fold } from '../shared/ui/Fold.tsx'
import { differs } from '../shared/ui/leave.ts'
import { notSaved, useOnce } from '../shared/ui/once.ts'
import { closing, FORM, useTyped } from './typed.ts'
import { useEdited } from './useEdited.ts'

/**
 * «Долги» — кто мне должен, кому я, и что лежит в комнатах (Р-01, Р-30).
 *
 * Главное здесь — люди с итогом: человек начинает с того, что нужно ему
 * одному, а комнаты и события лежат внутрь, на свой экран. Всё, что видно
 * на этом экране, посчитано (условие 4 Р-01): хранятся только траты,
 * переводы и долги.
 *
 * Расход месяца этот экран не трогает: связь с учётом идёт со стороны
 * операции, полем `refs` (Р-31), и живёт на «Операциях».
 */
export function Debts() {
  const debts = useDebts()
  const ledger = useLedger()
  const me = selfOf(debts.data.people)

  return (
    <section className="screen">
      <header className="screen-head">
        <div className="screen-head__row">
          <h1>Долги</h1>
          <div className="screen-head__tools">
            <Link className="gear" to="/help" aria-label="Справка">
              ?
            </Link>
          </div>
        </div>
      </header>

      {debts.status === 'loading' && <p className="muted">Читаю…</p>}
      {debts.status === 'failed' && <p className="error">{debts.error}</p>}

      {debts.status === 'ready' && (
        <>
          {!me && <SelfNote people={debts.data.people} />}
          {me && <Summary data={debts.data} ledger={ledger.data} />}

          <Loans data={debts.data} ledger={ledger.data} />
          <Rooms data={debts.data} ledger={ledger.data} />
          <People data={debts.data} />
        </>
      )}
    </section>
  )
}

// ─── Итог ──────────────────────────────────────────────────────────────────

/** Без пометки «я» считать нечего — и приложение говорит это прямо. */
function SelfNote({ people }: { people: readonly Person[] }) {
  const has = people.filter((each) => !each.deleted).length > 0
  return (
    <div className="note">
      <p>
        Отметьте себя среди людей — галочкой «это я». Без неё приложение не знает, чьи долги считать: в комнате
        вы такой же участник, как остальные, и узнаётся только по этой пометке.
      </p>
      {!has && <p className="muted">Людей пока нет вовсе — заведите себя первым, в разделе «Люди» ниже.</p>}
    </div>
  )
}

function moneyList(list: readonly Money[], currencies: readonly Currency[]): string {
  return list.map((money) => formatMoney(money, findCurrency(currencies, money.currency))).join(' и ')
}

/**
 * Две стороны итога — двумя фразами, а не одной с дырой.
 *
 * «Вам должны 100 ₽, вы должны ничего» — не по-русски, а пустая сторона
 * пропасть не должна: её отсутствие и есть ответ.
 */
function totalsSentence(owedToMe: string, owedByMe: string): string {
  if (owedToMe && owedByMe) return `Вам должны ${owedToMe}. Вы должны ${owedByMe}.`
  if (owedToMe) return `Вам должны ${owedToMe}. Вы не должны никому.`
  if (owedByMe) return `Вам не должен никто. Вы должны ${owedByMe}.`
  return 'Никто никому не должен.'
}

function Summary({ data, ledger }: { data: DebtsData; ledger: LedgerData }) {
  const { owedToMe, owedByMe } = debtTotals(data)
  const people = debtsByPerson(data)

  if (people.length === 0) {
    return (
      <div className="note">
        <p>Долгов нет: ни вам, ни вы. Заведите разовый долг или комнату — ниже.</p>
      </div>
    )
  }

  return (
    <div className="unit">
      <h2 className="unit__name">Кто кому должен</h2>
      <p>
        <strong>
          {totalsSentence(moneyList(owedToMe, ledger.currencies), moneyList(owedByMe, ledger.currencies))}
        </strong>
      </p>
      <p className="muted">
        Встречные долги не складываются в одно число: это разные люди и разные сроки.
      </p>

      <ul className="plain">
        {people.map((debt) => (
          <PersonLine key={debt.personId} debt={debt} data={data} ledger={ledger} />
        ))}
      </ul>
    </div>
  )
}

function PersonLine({ debt, data, ledger }: { debt: PersonDebt; data: DebtsData; ledger: LedgerData }) {
  const rooms = debt.sources.filter((each) => each.kind === 'room').length
  const loans = debt.sources.filter((each) => each.kind === 'loan').length
  const basis = [
    rooms > 0 ? `по комнатам: ${rooms}` : '',
    loans > 0 ? `разовых долгов: ${loans}` : '',
  ].filter(Boolean)

  return (
    <li className="line">
      <div className="line__main">
        {nameOf(data.people, debt.personId)}
        <span className="muted"> · {basis.join(', ')}</span>
      </div>
      <SignedAmounts amounts={debt.amounts} ledger={ledger} />
    </li>
  )
}

/** Итог человека по валютам: «должен вам …», «вы должны …» — каждая валюта своей строкой. */
function SignedAmounts({ amounts, ledger }: { amounts: readonly Money[]; ledger: LedgerData }) {
  return (
    <div className="row row--wrap">
      {amounts.map((money) => (
        <span key={money.currency} className={money.amount > 0 ? 'good' : 'error'}>
          {money.amount > 0 ? 'должен вам ' : 'вы должны '}
          {formatMoney(
            { amount: Math.abs(money.amount), currency: money.currency },
            findCurrency(ledger.currencies, money.currency),
          )}
        </span>
      ))}
    </div>
  )
}

// ─── Разовые долги ─────────────────────────────────────────────────────────

function Loans({ data, ledger }: { data: DebtsData; ledger: LedgerData }) {
  const [adding, setAdding] = useState(false)
  const live = data.loans.filter((each) => !each.deleted)
  const groups = loanGroups(data.people, data.loans, data.repayments)
  const open = groups.flatMap((group) => group.loans)
  const closed = live.filter((loan) => loanState(loan, data.repayments).closed)

  async function save(draft: LoanDraft) {
    await db.put('loans', createLoan(draft))
    setAdding(false)
  }

  return (
    <Fold
      id="debts:loans"
      title="Разовые долги"
      summary={<span className="muted">{open.length}</span>}
    >
      <p className="muted">
        «Дал Боре», «взял у Веры» — без комнаты и компании. Возврат частями законен: остаток считается
        по возвратам, а не хранится числом.
      </p>

      {open.length === 0 && !adding && <p className="muted">Открытых долгов нет.</p>}

      {/* По человеку: «что у меня с Петей» — вопрос про человека (Р-58). */}
      <ul className="plain">
        {groups.map((group) => (
          <li key={group.personId} className="loan-group">
            <div className="line">
              <div className="line__main">
                <b>{nameOf(data.people, group.personId)}</b>
              </div>
              {group.amounts.length > 0 ? (
                <SignedAmounts amounts={group.amounts} ledger={ledger} />
              ) : (
                <span className="muted">встречные долги равны</span>
              )}
            </div>
            <ul className="plain sub">
              {group.loans.map((loan) => (
                <LoanLine key={loan.id} loan={loan} data={data} ledger={ledger} />
              ))}
            </ul>
          </li>
        ))}
      </ul>

      {adding ? (
        <LoanForm data={data} ledger={ledger} onSave={save} onCancel={() => setAdding(false)} />
      ) : (
        <div className="row">
          <button type="button" className="btn btn--primary" onClick={() => setAdding(true)}>
            Записать долг
          </button>
        </div>
      )}

      {closed.length > 0 && (
        <Fold id="debts:loans:closed" title="Закрытые" sub summary={<span className="muted">{closed.length}</span>} folded>
          {/* Долг стоит в месяце, когда взят или дан, а не когда рассчитались. */}
          <ClosedByMonth
            id="debts:loans:closed"
            groups={byYearMonth(closed, (loan) => loan.date)}
            render={(loan) => <ClosedLoanLine key={loan.id} loan={loan} data={data} ledger={ledger} />}
          />
        </Fold>
      )}
    </Fold>
  )
}

function ClosedLoanLine({ loan, data, ledger }: { loan: Loan; data: DebtsData; ledger: LedgerData }) {
  const last = lastRepayment(loan, data.repayments)
  return (
    <li className="line">
      <div className="line__main">
        {nameOf(data.people, loan.personId)}
        <span className="muted">
          {' · '}
          {loan.direction === 'lent' ? 'давали' : 'брали'} {formatDateLoose(loan.date)}
          {last ? ` · рассчитались ${formatDateLoose(last.date)}` : ' · рассчитались'}
        </span>
      </div>
      <div className="row row--wrap">
        <span className="muted">{formatMoney(loan.money, findCurrency(ledger.currencies, loan.money.currency))}</span>
        {/* Снимает последний возврат — долг возвращается с прежним остатком (Р-59). */}
        {last && (
          <button type="button" className="btn" onClick={() => void db.put('repayments', removed(last))}>
            Открыть снова
          </button>
        )}
      </div>
    </li>
  )
}

/** «Октябрь», а не «октябрь»: название месяца стоит заголовком. */
function monthTitle(month: string): string {
  const name = monthName(Number(month.slice(5, 7)))
  return name ? name.charAt(0).toUpperCase() + name.slice(1) : month
}

/**
 * Закрытое по годам и месяцам — всё свёрнуто, пока не трогали; что раскрыто,
 * помнит устройство. Ключи блоков — от `id` родителя, годом и месяцем.
 */
function ClosedByMonth<T>({
  id,
  groups,
  render,
}: {
  id: string
  groups: ByMonth<T>
  render: (item: T) => ReactNode
}) {
  return (
    <>
      {groups.years.map((year) => (
        <Fold
          key={year.year}
          id={`${id}:${year.year}`}
          title={year.year}
          sub
          summary={<span className="muted">{year.count}</span>}
          folded
        >
          {year.months.map((month) => (
            <Fold
              key={month.month}
              id={`${id}:${month.month}`}
              title={monthTitle(month.month)}
              sub
              summary={<span className="muted">{month.items.length}</span>}
              folded
            >
              <ul className="plain">{month.items.map(render)}</ul>
            </Fold>
          ))}
        </Fold>
      ))}
      {groups.undated.length > 0 && (
        <Fold
          id={`${id}:undated`}
          title="Без даты"
          sub
          summary={<span className="muted">{groups.undated.length}</span>}
          folded
        >
          <ul className="plain">{groups.undated.map(render)}</ul>
        </Fold>
      )}
    </>
  )
}

function LoanLine({ loan, data, ledger }: { loan: Loan; data: DebtsData; ledger: LedgerData }) {
  const [paying, setPaying] = useState(false)
  const [amount, setAmount] = useState('')
  useTyped(FORM.repayment, paying && differs('', amount))
  const [error, setError] = useState('')
  const [sure, setSure] = useState(false)
  // Одна запись за раз (Р-60).
  const { busy, once } = useOnce()
  const state = loanState(loan, data.repayments)
  const currency = findCurrency(ledger.currencies, loan.money.currency)
  const mine = signedLeft(loan, data.repayments).amount > 0

  async function repay() {
    if (!currency) return setError(`валюты ${loan.money.currency} нет в справочнике`)
    const parsed = parseAmount(amount, currency.decimals)
    if (!parsed) return setError('сумма возврата — положительное число')
    if (parsed.amount > state.left) return setError(`осталось меньше: ${formatMoney({ amount: state.left, currency: loan.money.currency }, currency)}`)

    setError('')
    await once(async () => {
      await db.put('repayments', createRepayment(loan.id, { amount: parsed.amount, currency: loan.money.currency }, today()))
      setAmount('')
      setPaying(false)
    }).catch((problem: unknown) => setError(notSaved(problem)))
  }

  // Остаток — по возвратам из базы, а не с экрана (Р-60).
  async function repayWhole() {
    await once(async () => {
      const whole = repayAll(loan, await db.getAll('repayments'), today())
      if (whole) await db.put('repayments', whole)
    }).catch((problem: unknown) => setError(notSaved(problem)))
  }

  return (
    <li className="line">
      <div className="line__main">
        {/* Имя — в заголовке группы, здесь не повторяется (Р-58). */}
        <span className="muted">
          {mine ? 'должен вам' : 'вы должны'} · от {formatDateLoose(loan.date)}
          {loan.note ? ` · ${loan.note}` : ''}
        </span>
        {state.repaid > 0 && (
          <div className="muted">
            вернули {formatMoney({ amount: state.repaid, currency: loan.money.currency }, currency)} из{' '}
            {formatMoney(loan.money, currency)}
          </div>
        )}
      </div>

      <div className="row row--wrap">
        <strong>{formatMoney({ amount: state.left, currency: loan.money.currency }, currency)}</strong>
        {paying ? (
          <>
            <input
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              placeholder="сколько вернули"
              inputMode="decimal"
              autoFocus
            />
            <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void repay()}>
              Записать возврат
            </button>
            <button type="button" className="btn" onClick={() => { setPaying(false); setError('') }}>
              Отмена
            </button>
          </>
        ) : sure ? (
          // Удалённый долг из приложения не вернуть — поэтому со второго нажатия.
          <>
            <button type="button" className="btn btn--danger" onClick={() => void db.put('loans', removed(loan))}>
              Точно удалить
            </button>
            <button type="button" className="btn" onClick={() => setSure(false)}>
              Отмена
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn" onClick={() => setPaying(true)}>
              Вернули
            </button>
            {/* Без подтверждения: ошибку тапа исправляет «Открыть снова» в «Закрытых» (Р-59). */}
            <button type="button" className="btn" disabled={busy} onClick={() => void repayWhole()}>
              Вернули всё
            </button>
            <button type="button" className="btn" onClick={() => setSure(true)}>
              Удалить
            </button>
          </>
        )}
      </div>
      {error && <p className="error">{error}</p>}
    </li>
  )
}

function LoanForm({
  data,
  ledger,
  onSave,
  onCancel,
}: {
  data: DebtsData
  ledger: LedgerData
  onSave: (draft: LoanDraft) => Promise<void>
  onCancel: () => void
}) {
  const people = sortedPeople(data.people).filter((each) => !each.self)
  const base = baseCurrencyOf(readProfile(ledger.profile), ledger.currencies)
  const [personId, setPersonId] = useState(people[0]?.id ?? '')
  const [direction, setDirection] = useState<Loan['direction']>('lent')
  const [amount, setAmount] = useState('')
  const [code, setCode] = useState('code' in base ? base.code : (ledger.currencies[0]?.code ?? ''))
  const [date, setDate] = useState(today())
  const [note, setNote] = useState('')
  const now = { personId, direction, amount, code, date, note }
  const [opened] = useState(now)
  useTyped(FORM.loan, differs(opened, now))
  const [error, setError] = useState('')
  const { busy, once } = useOnce()

  const chosenCurrency = findCurrency(ledger.currencies, code)
  const typed = chosenCurrency ? parseAmount(amount, chosenCurrency.decimals) : null
  const written = typed
    ? `Запишется ${formatMoney({ amount: typed.amount, currency: code }, chosenCurrency)}` +
      (typed.rounded ? ' — округлено: больше знаков у этой валюты нет' : '')
    : ''

  async function submit() {
    if (!personId) return setError('не выбран человек')
    const currency = findCurrency(ledger.currencies, code)
    if (!currency) return setError(`валюты ${code} нет в справочнике`)
    const parsed = parseAmount(amount, currency.decimals)
    if (!parsed) return setError('сумма — положительное число')

    const draft: LoanDraft = { personId, direction, money: { amount: parsed.amount, currency: code }, date, note }
    setError('')
    // Не записалось — форма остаётся с введённым, кнопка снова доступна.
    await once(() => onSave(draft)).catch((problem: unknown) => setError(notSaved(problem)))
  }

  if (people.length === 0) {
    return <p className="error">Сначала заведите человека — в разделе «Люди» ниже.</p>
  }

  return (
    <div className="form">
      <label className="field">
        Кто
        <select value={personId} onChange={(event) => setPersonId(event.target.value)}>
          {people.map((each) => (
            <option key={each.id} value={each.id}>
              {each.name}
            </option>
          ))}
        </select>
      </label>

      <label className="field">
        Что было
        <select value={direction} onChange={(event) => setDirection(event.target.value as Loan['direction'])}>
          <option value="lent">Дал в долг — должны мне</option>
          <option value="borrowed">Взял в долг — должен я</option>
        </select>
      </label>

      <label className="field">
        Сколько, {code}
        <input value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" autoFocus />
      </label>
      {/* Валюта в подписи, а записанная сумма — под полем: число вместе
          с основанием. Заодно видно округление — оно молчаливое. */}
      {written && <p className="muted">{written}</p>}

      {ledger.currencies.length > 1 && (
        <label className="field">
          Валюта
          <select value={code} onChange={(event) => setCode(event.target.value)}>
            {ledger.currencies.map((each) => (
              <option key={each.id} value={each.code}>
                {each.code}
              </option>
            ))}
          </select>
        </label>
      )}

      <label className="field">
        Когда
        <input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
      </label>

      <label className="field">
        Заметка
        <input value={note} onChange={(event) => setNote(event.target.value)} placeholder="за что, если нужно" />
      </label>

      {error && <p className="error">{error}</p>}

      <div className="form__actions">
        <button type="button" className="btn" onClick={onCancel}>
          Отмена
        </button>
        <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void submit()}>
          Записать
        </button>
      </div>
    </div>
  )
}

// ─── Комнаты ───────────────────────────────────────────────────────────────

/** Закрыть или открыть — поверх лежащей комнаты, а не с экрана (Р-102). */
async function closeRoom(id: string, value: boolean): Promise<void> {
  await db.update('rooms', id, (fresh) => setClosed(fresh, value))
}

function Rooms({ data, ledger }: { data: DebtsData; ledger: LedgerData }) {
  const [adding, setAdding] = useState(false)
  const live = data.rooms.filter((each) => !each.deleted)
  const open = live.filter((room) => !room.closed)
  const done = live.filter((room) => room.closed)

  async function save(draft: RoomDraft) {
    await db.put('rooms', createRoom(draft))
    setAdding(false)
  }

  return (
    <Fold id="debts:rooms" title="Комнаты" summary={<span className="muted">{open.length}</span>}>
      <p className="muted">
        Комната — компания, на которую ведётся общий счёт: внутри неё события, а в событиях траты. Вести её —
        вам одному: друзья получают итог текстом.
      </p>

      {open.length === 0 && !adding && <p className="muted">Комнат пока нет.</p>}

      <ul className="plain">
        {open.map((room) => (
          <li key={room.id} className="line">
            <div className="line__main">
              <Link to={`/debts/${room.id}`}>{room.name}</Link>
              <span className="muted">
                {' · '}
                {room.personIds.length} участников · {room.currency}
              </span>
            </div>
            <div className="row row--wrap">
              <button type="button" className="btn" onClick={() => void closeRoom(room.id, true)}>
                Закрыть
              </button>
            </div>
          </li>
        ))}
      </ul>

      {adding ? (
        <RoomForm data={data} ledger={ledger} onSave={save} onCancel={() => setAdding(false)} />
      ) : (
        <div className="row">
          <button type="button" className="btn" onClick={() => setAdding(true)}>
            Завести комнату
          </button>
        </div>
      )}

      {done.length > 0 && (
        <Fold id="debts:rooms:closed" title="Закрытые" sub summary={<span className="muted">{done.length}</span>} folded>
          {/* Своей даты у комнаты нет — по дню последнего события. */}
          <ClosedByMonth
            id="debts:rooms:closed"
            groups={byYearMonth(done, (room) => lastEventDate(data.roomEvents, room.id))}
            render={(room) => (
              <li key={room.id} className="line">
                <div className="line__main">
                  <Link to={`/debts/${room.id}`}>{room.name}</Link>
                </div>
                <div className="row row--wrap">
                  <button type="button" className="btn" onClick={() => void closeRoom(room.id, false)}>
                    Открыть
                  </button>
                </div>
              </li>
            )}
          />
        </Fold>
      )}
    </Fold>
  )
}

function RoomForm({
  data,
  ledger,
  onSave,
  onCancel,
}: {
  data: DebtsData
  ledger: LedgerData
  onSave: (draft: RoomDraft) => Promise<void>
  onCancel: () => void
}) {
  const people = sortedPeople(data.people)
  const me = selfOf(data.people)
  const base = baseCurrencyOf(readProfile(ledger.profile), ledger.currencies)
  const [name, setName] = useState('')
  const [code, setCode] = useState('code' in base ? base.code : (ledger.currencies[0]?.code ?? ''))
  const [chosen, setChosen] = useState<string[]>(me ? [me.id] : [])
  const typed = { name, code, ids: [...chosen].sort() }
  const [opened] = useState(typed)
  useTyped(FORM.room, differs(opened, typed))
  const [error, setError] = useState('')
  const { busy, once } = useOnce()

  function toggle(id: string) {
    setChosen((was) => (was.includes(id) ? was.filter((each) => each !== id) : [...was, id]))
  }

  async function submit() {
    const draft: RoomDraft = { name, currency: code, personIds: chosen }
    const problem = roomProblem(data.rooms, draft)
    if (problem) return setError(problem)
    setError('')
    await once(() => onSave(draft)).catch((failure: unknown) => setError(notSaved(failure)))
  }

  return (
    <div className="form">
      <label className="field">
        Название
        <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Компания или повод" autoFocus />
      </label>

      <label className="field">
        Валюта комнаты
        <select value={code} onChange={(event) => setCode(event.target.value)}>
          {ledger.currencies.map((each) => (
            <option key={each.id} value={each.code}>
              {each.code} — {each.name}
            </option>
          ))}
        </select>
      </label>
      <p className="muted">Потом она не меняется: суммы трат записываются целыми именно в ней.</p>

      <fieldset className="field">
        <legend>Кто в комнате</legend>
        {people.map((each) => (
          <label key={each.id} className="check">
            <input type="checkbox" checked={chosen.includes(each.id)} onChange={() => toggle(each.id)} />
            {each.name}
            {each.self && <span className="muted"> · это вы</span>}
          </label>
        ))}
      </fieldset>

      {error && <p className="error">{error}</p>}

      <div className="form__actions">
        <button type="button" className="btn" onClick={onCancel}>
          Отмена
        </button>
        <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void submit()}>
          Завести
        </button>
      </div>
    </div>
  )
}

// ─── Люди ──────────────────────────────────────────────────────────────────

function People({ data }: { data: DebtsData }) {
  const [adding, setAdding] = useState(false)
  const [editing, setEditing] = useState<Person | null>(null)
  const live = sortedPeople(data.people)

  // «Изменить» у того же человека форму не закрывает — спрашивать не о чем (Р-97).
  const edit = (person: Person) =>
    person.id === editing?.id ? setEditing(person) : closing([FORM.person], () => setEditing(person))

  // Умолчание не зависит от числа людей: иначе блок сворачивался бы сам
  // в тот момент, когда появляется первый человек, — вместе с кнопкой
  // «Завести». Что свёрнуто, помнит устройство.
  return (
    <Fold id="debts:people" title="Люди" summary={<span className="muted">{live.length}</span>}>
      <p className="muted">
        Один справочник на комнаты и разовые долги: «сколько мне должен Боря» считается по всему сразу. Себя
        заведите тоже — с пометкой «это я».
      </p>

      <ul className="plain">
        {live.map((person) => (
          <li key={person.id} className="line">
            <div className="line__main">
              {person.starred && '★ '}
              {person.name}
              {person.self && <span className="muted"> · это вы</span>}
            </div>
            <div className="row row--wrap">
              <button type="button" className="btn" onClick={() => edit(person)}>
                Изменить
              </button>
            </div>
          </li>
        ))}
      </ul>

      {(adding || editing) && (
        <PersonForm
          // Форма помнит своё состояние: без ключа «Изменить» у другого
          // человека переименовало бы его в прежнего (Р-91).
          key={editing?.id ?? 'new'}
          data={data}
          record={editing}
          onDone={() => {
            setEditing(null)
            setAdding(false)
          }}
        />
      )}

      {!adding && !editing && (
        <div className="row">
          <button type="button" className="btn" onClick={() => setAdding(true)}>
            Завести человека
          </button>
        </div>
      )}
    </Fold>
  )
}

/** Чем называть поля человека, когда их изменили и в другом окне. */
const PERSON_NAMES: FieldNames<Person> = { name: 'имя', self: 'пометка «это я»', starred: '«Важный»' }

function PersonForm({ data, record, onDone }: { data: DebtsData; record: Person | null; onDone: () => void }) {
  const [name, setName] = useState(record?.name ?? '')
  const [self, setSelf] = useState(record?.self === true)
  const [starred, setStarred] = useState(record?.starred === true)
  const draft: PersonDraft = { name, self, starred }
  const edited = useEdited(FORM.person, 'people', record, draft, onDone)
  const [error, setError] = useState('')
  const { busy, once } = useOnce()

  async function submit(revive = false) {
    setError('')
    await once(async () => {
      if (!edited.opened) {
        const problem = personProblem(data.people, draft)
        if (problem) return setError(problem)
        await db.put('people', createPerson(draft))
        return onDone()
      }
      const done = await edited.save(
        {
          make: (typed, was) => ({ record: updatePerson(was, typed) }),
          check: (merged, people) => personProblem(people, { name: merged.name, self: merged.self === true }, merged.id),
        },
        revive,
      )
      if ('problem' in done) setError(done.problem)
    }).catch((failure: unknown) => setError(notSaved(failure)))
  }

  return (
    <div className="form">
      <label className="field">
        Имя
        <input value={name} onChange={(event) => setName(event.target.value)} autoFocus />
      </label>

      <label className="check">
        <input type="checkbox" checked={self} onChange={(event) => setSelf(event.target.checked)} />
        Это я
      </label>
      <p className="muted">
        Пометка нужна одному человеку. По ней приложение отличает ваши долги от чужих: в комнате вы такой же
        участник, как остальные.
      </p>

      <label className="check">
        <input type="checkbox" checked={starred} onChange={(event) => setStarred(event.target.checked)} />
        Важный
      </label>
      <p className="muted">Важные идут сразу за вами везде, где выбирают людей, — не нужно искать их в алфавите.</p>

      {error && <p className="error">{error}</p>}
      <EditedNote result={edited.result} names={PERSON_NAMES} onRevive={() => void submit(true)} onClose={edited.close} />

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

/** Комната по адресу; нет такой — `null`, и экран комнаты скажет об этом. */
export function roomById(rooms: readonly Room[], id: string | undefined): Room | null {
  if (!id) return null
  return rooms.find((each) => each.id === id && !each.deleted) ?? null
}
