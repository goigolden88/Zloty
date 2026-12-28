import { Fragment, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { db } from '../app/core.ts'
import type { Account, Currency, Entry, Note, Rate } from '../app/model.ts'
import { capitalDates, staleOf, type Holding } from '../modules/capital/capital.ts'
import { createNote, noteProblem, notesOn, updateNote } from '../modules/capital/notes.ts'
import {
  draftRow,
  erased,
  removable,
  rowTotal,
  rowWrites,
  snapshotRemoval,
  unchanged,
  wasShown,
  withDeferred,
  withoutPart,
  type PartDraft,
  type RowDraft,
  type RowProblem,
} from '../modules/capital/row.ts'
import { useCapital } from '../modules/capital/useCapital.ts'
import { useDebts } from '../modules/debts/useDebts.ts'
import { activeCategories } from '../modules/ledger/ledger.ts'
import { baseCurrencyOf, readProfile } from '../modules/ledger/profile.ts'
import { useEntries } from '../modules/ledger/useEntries.ts'
import { useLedger, type LedgerData } from '../modules/ledger/useLedger.ts'
import { useRates } from '../modules/ledger/useRates.ts'
import { findCurrency, formatMoney } from '../modules/money/money.ts'
import { RATE_SOURCE } from '../modules/money/currency-api.ts'
import { rateEditProblem, rateProblem, ratesOn, rateToWrite, updateRate } from '../modules/money/rate-records.ts'
import { RATE_MAX_AGE_DAYS, type RateLeg } from '../modules/money/rates.ts'
import { addDays, days, formatDate, formatDateLoose, nowIso, plural, today } from '../shared/core/dates.ts'
import { ulid } from '../shared/core/id.ts'
import { BarChart, type BarItem } from '../shared/ui/BarChart.tsx'
import { EditedNote } from '../shared/ui/EditedNote.tsx'
import type { FieldNames } from '../shared/ui/edited.ts'
import { Fold } from '../shared/ui/Fold.tsx'
import {
  accountNow,
  answerText,
  checkAccount,
  checksHeadline,
  differenceEntry,
  differenceSide,
  formText,
  lastChecks,
  mismatched,
  nowText,
  recordable,
  type AccountCheck,
} from '../summary/account-check.ts'
import { capitalSeries, fullCapitalOn, type FullCapital, type FullData } from '../summary/capital.ts'
import { differs } from '../shared/ui/leave.ts'
import { notSaved, useOnce } from '../shared/ui/once.ts'
import { FetchRates } from './FetchRates.tsx'
import { snapshotDateQuestion } from './odd-date.ts'
import { OddDate } from './OddDate.tsx'
import { closing, FORM, useTyped } from './typed.ts'
import { useEdited, useHold, useOpenedRows } from './useEdited.ts'

/**
 * «Капитал» — сколько у меня всего и как это растёт (Р-05, Р-35…Р-40).
 *
 * Сверху — итог на дату с основанием: по скольким счетам, какие снимки
 * устарели, что вне итога без курса. Ниже — из чего он сложился: сбережения
 * как лежат, вложения, отложенный платёж, долги. Всё посчитано из снимков,
 * курсов и долгов; хранятся только они (Р-05, правило 1).
 *
 * Снимок вносится строкой по всем счетам сразу, как строка прежней таблицы
 * (Р-39): форма заполнена прошлыми значениями. Под суммой счёта и блоком
 * «Сверка с записями» — сходится ли она с операциями (Р-49, Р-79). У счёта
 * без выписок между снимками — сколько на нём сейчас по записям (Р-110).
 */
export function Capital() {
  const ledger = useLedger()
  const entries = useEntries()
  const rates = useRates()
  const capital = useCapital()
  const debts = useDebts()
  const [chosen, setChosen] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [said, setSaid] = useState('')

  const statuses = [ledger, entries, rates, capital, debts]
  const failed = statuses.find((each) => each.status === 'failed')
  const loading = statuses.some((each) => each.status === 'loading')

  return (
    <section className="screen">
      <header className="screen-head">
        <div className="screen-head__row">
          <h1>Капитал</h1>
          <div className="screen-head__tools">
            <Link className="gear" to="/books" aria-label="Счета и категории">
              ≡
            </Link>
            <Link className="gear" to="/help" aria-label="Справка">
              ?
            </Link>
          </div>
        </div>
      </header>

      {failed && <p className="error">{failed.error}</p>}
      {loading && !failed && <p className="muted">Загрузка…</p>}

      {!loading && !failed && (
        <Body
          ledger={ledger.data}
          entries={entries.all}
          data={{
            accounts: ledger.data.accounts,
            balances: capital.data.balances,
            rates: rates.all,
            currencies: ledger.data.currencies,
            debts: debts.data,
          }}
          notes={capital.data.notes}
          chosen={chosen}
          onChoose={setChosen}
          adding={adding}
          onAdding={setAdding}
          said={said}
          onSaid={setSaid}
        />
      )}
    </section>
  )
}

type Raw = Omit<FullData, 'base' | 'show'>

function Body({
  ledger,
  entries,
  data: raw,
  notes,
  chosen,
  onChoose,
  adding,
  onAdding,
  said,
  onSaid,
}: {
  ledger: LedgerData
  entries: readonly Entry[]
  data: Raw
  notes: readonly Note[]
  chosen: string | null
  onChoose: (date: string) => void
  adding: boolean
  onAdding: (on: boolean) => void
  /** Что форма снимка сказала, закрываясь: у каких счетов оставлено записанное (Р-100). */
  said: string
  onSaid: (note: string) => void
}) {
  const profile = readProfile(ledger.profile)
  const base = baseCurrencyOf(profile, ledger.currencies)

  if ('pick' in base) {
    return (
      <div className="note">
        <p>
          Ни одной валюты не заведено — считать не в чем. Начните со <Link to="/books">«Счетов и категорий»</Link>:
          там заводятся валюты и счета.
        </p>
      </div>
    )
  }

  const data: FullData = { ...raw, base: base.code }
  if (profile?.showCurrency) data.show = profile.showCurrency
  const dates = capitalDates(data)
  const last = dates.at(-1) ?? null
  const date = chosen && dates.includes(chosen) ? chosen : last
  const show = (amount: number) => formatMoney({ amount, currency: data.base }, findCurrency(data.currencies, data.base))

  const form = adding && (
    <SnapshotForm
      accounts={raw.accounts}
      balances={raw.balances}
      currencies={raw.currencies}
      entries={entries}
      // Дата экрана — явно: снимок позже неё, записавшись, увёл бы экран сам, до вопроса (Р-100).
      onWrite={() => date && onChoose(date)}
      onDone={(saved, note) => {
        onAdding(false)
        onSaid(note)
        // Курс и правка заметки — у прежней даты и закроются с ней; «Остаться» — снимок записан, экран прежний.
        if (saved && saved !== date) closing([FORM.rate, FORM.noteEdit], () => onChoose(saved))
      }}
    />
  )
  const add = (
    <button
      type="button"
      className="btn btn--primary"
      onClick={() => {
        onSaid('')
        onAdding(true)
      }}
    >
      Новый снимок
    </button>
  )

  if (!date) {
    return (
      <>
        <div className="note">
          <p>
            Снимков ещё нет. Снимок — сколько лежит на каждом счёте на дату; капитал складывается из них,
            курсов и долгов. Из операций остаток не выводится (Р-05).
          </p>
        </div>
        {form || add}
      </>
    )
  }

  const capital = fullCapitalOn(data, date)
  const series = capitalSeries(data)
  const index = series.findIndex((point) => point.date === date)
  const previous = index > 0 ? series[index - 1] : undefined

  // «Сейчас» — только у последней даты: на прошлой экран говорит, как было тогда (Р-110).
  const nowOf = (account: Account): string | null => {
    const now = date === last ? accountNow({ accounts: raw.accounts, entries, balances: raw.balances }, account, today()) : null
    return now && nowText(now, (amount) => money(amount, account, raw.currencies))
  }

  return (
    <>
      {form || <div className="row capital-actions">{add}</div>}
      {said && <p className="note">{said}</p>}

      {base.from !== 'profile' && (
        <p className="basis">
          итоги в {base.code} — {base.from === 'only' ? 'единственная' : 'первая'} заведённая валюта; сменить — в{' '}
          <Link to="/books">«Настройках учёта»</Link>
        </p>
      )}
      <Total capital={capital} previous={previous} show={show} data={data} />
      <Parts capital={capital} show={show} currencies={data.currencies} nowOf={nowOf} />
      <Checks ledger={ledger} entries={entries} balances={raw.balances} />
      <Notes date={date} notes={notes} />
      <Rates date={date} data={data} series={series} />
      <Chart series={series} show={show} />
      {/* Курс и правка заметки — у даты и закроются с ней; новая заметка и «Новый снимок» останутся (Р-97). */}
      <Points
        series={series}
        chosen={date}
        show={show}
        onChoose={(next) => closing([FORM.rate, FORM.noteEdit], () => onChoose(next))}
      />
    </>
  )
}

// ─── Итог ──────────────────────────────────────────────────────────────────

const ACCOUNT_FORMS: [string, string, string] = ['счёту', 'счетам', 'счетам']
const POSITION_FORMS: [string, string, string] = ['позиция', 'позиции', 'позиций']

function percent(change: number): string {
  const value = (change * 100).toLocaleString('ru-RU', { maximumFractionDigits: 1, signDisplay: 'exceptZero' })
  return `${value.replace('-', '−')}%`
}

function Total({
  capital,
  previous,
  show,
  data,
}: {
  capital: FullCapital
  previous: { date: string; net: number } | undefined
  show: (amount: number) => string
  data: FullData
}) {
  const counted = capital.holdings.length
  const stale = staleOf(capital)
  const change = previous && previous.net > 0 ? (capital.net - previous.net) / previous.net : null

  return (
    <div className="block">
      <h2>Капитал на {formatDate(capital.date)}</h2>
      <p className="big">{show(capital.net)}</p>
      <SecondCurrency capital={capital} data={data} />

      <p className="basis">
        по {counted} {plural(counted, ACCOUNT_FORMS)}
        {(capital.owedToMe > 0 || capital.owedByMe > 0) && ' и долгам на эту дату'}
        {capital.deferred > 0 && ', за вычетом отложенного платежа'}
      </p>
      {change !== null && previous && (
        <p className="basis">
          {percent(change)} к {formatDate(previous.date)} — было {show(previous.net)}
        </p>
      )}
      {!previous && <p className="basis">первый снимок — сравнивать не с чем</p>}

      {stale.length > 0 && (
        <p className="basis">
          по старым снимкам: {stale.map((each) => `${each.account.name} — ${formatDate(each.date)}`).join(', ')}
        </p>
      )}
      {capital.without.length > 0 && (
        <p className="basis">без снимка, в итог не входят: {capital.without.map((each) => each.name).join(', ')}</p>
      )}
      {capital.missing.length > 0 && (
        <p className="error">
          Вне итога — нет курса на {formatDate(capital.date)}:{' '}
          {capital.missing
            .map((each) => `${each.currency}, ${each.count} ${plural(each.count, POSITION_FORMS)}`)
            .join('; ')}
          . Внесите курс — итог пересчитается.
        </p>
      )}
    </div>
  )
}

function SecondCurrency({ capital, data }: { capital: FullCapital; data: FullData }) {
  if (!data.show) {
    return (
      <p className="basis">
        вторая валюта капитала не выбрана — <Link to="/books">«Настройки учёта»</Link>
      </p>
    )
  }
  if (!capital.shown) return <p className="basis">в {data.show} — нет курса на {formatDate(capital.date)}</p>
  const money = formatMoney({ amount: capital.shown.amount, currency: data.show }, findCurrency(data.currencies, data.show))
  return (
    <p>
      {money} <span className="basis">{legsText(capital.shown.legs, data.currencies)}</span>
    </p>
  )
}

/** Основание пересчёта: «по 86 ₽ за USD на 01.09.2026». Через промежуточную валюту — оба курса (Р-37). */
function legsText(legs: readonly RateLeg[], currencies: readonly Currency[]): string {
  if (legs.length === 0) return ''
  // Курс называется так, как его внесли: «86 RUB за USD», а не перевёрнутым
  // «0,011628 USD за RUB», даже если пересчёт шёл в обратную сторону.
  const parts = legs.map((leg) => {
    const [value, from, to] = leg.inverted ? [1 / leg.rate, leg.to, leg.from] : [leg.rate, leg.from, leg.to]
    const rate = value.toLocaleString('ru-RU', { maximumFractionDigits: value < 1 ? 6 : 2 })
    return `${rate} ${findCurrency(currencies, to)?.code ?? to} за ${from}`
  })
  const dates = [...new Set(legs.map((leg) => leg.date))].map((each) => formatDate(each))
  return `по ${parts.join(' и ')} на ${dates.join(' и ')}`
}

// ─── Из чего сложился ──────────────────────────────────────────────────────

function Parts({
  capital,
  show,
  currencies,
  nowOf,
}: {
  capital: FullCapital
  show: (amount: number) => string
  currencies: readonly Currency[]
  /** Сколько на счёте сейчас по записям — строкой; сказать нечего — null. */
  nowOf: (account: Account) => string | null
}) {
  const savings = capital.holdings.filter((each) => each.account.kind !== 'investment')
  const investments = capital.holdings.filter((each) => each.account.kind === 'investment')
  const deferred = capital.holdings.filter((each) => each.deferred > 0)

  return (
    <div className="block">
      <h2>Из чего сложился</h2>
      <ul className="plain">
        <Group
          title="Сбережения"
          note="деньги как лежат"
          amount={show(capital.savings)}
          list={savings}
          show={show}
          currencies={currencies}
          nowOf={nowOf}
        />
        <Group title="Вложения" amount={show(capital.investments)} list={investments} show={show} currencies={currencies} nowOf={nowOf} />
        {capital.deferred > 0 && (
          <li className="line">
            <div className="line__main">
              Отложенный платёж
              <div className="basis">
                {deferred
                  .map((each) => `${each.account.name}: ${deferredParts(each)} — ${money(each.deferred, each.account, currencies)}`)
                  .join('; ')}
                . Деньги лежат в сбережениях, но их надо вернуть
              </div>
            </div>
            <div>−{show(capital.deferred)}</div>
          </li>
        )}
        {capital.owedToMe > 0 && (
          <li className="line">
            <div className="line__main">
              Мне должны
              <div className="basis">по долгам на эту дату — подробно в «Долгах»</div>
            </div>
            <div>+{show(capital.owedToMe)}</div>
          </li>
        )}
        {capital.owedByMe > 0 && (
          <li className="line">
            <div className="line__main">
              Я должен
              <div className="basis">по долгам на эту дату — подробно в «Долгах»</div>
            </div>
            <div>−{show(capital.owedByMe)}</div>
          </li>
        )}
        {capital.owedToMe === 0 && capital.owedByMe === 0 && (
          <li className="line">
            <div className="line__main muted">Долгов на эту дату нет — ни вам, ни вы</div>
          </li>
        )}
      </ul>
    </div>
  )
}

function money(amount: number, account: Account, currencies: readonly Currency[]): string {
  return formatMoney({ amount, currency: account.currency }, findCurrency(currencies, account.currency))
}

function deferredParts(holding: Holding): string {
  return holding.parts.filter((each) => each.amount < 0).map((each) => each.part ?? 'весь счёт').join(', ')
}

function Group({
  title,
  note,
  amount,
  list,
  show,
  currencies,
  nowOf,
}: {
  title: string
  note?: string
  amount: string
  list: readonly Holding[]
  show: (amount: number) => string
  currencies: readonly Currency[]
  nowOf: (account: Account) => string | null
}) {
  return (
    <li>
      <div className="line">
        <div className="line__main">
          <b>{title}</b>
          {note && <div className="basis">{note}</div>}
        </div>
        <div>
          <b>{amount}</b>
        </div>
      </div>
      {list.length === 0 ? (
        <p className="muted">счетов со снимками нет</p>
      ) : (
        <ul className="plain sub">
          {list.map((each) => {
            const now = nowOf(each.account)
            return (
              <li key={each.account.id} className="line">
                <div className="line__main">
                  {each.account.name}
                  <div className="basis">{holdingBasis(each, currencies)}</div>
                  {now && <div className="basis">{now}</div>}
                </div>
                <div>{each.heldBase === null ? <span className="muted">нет курса</span> : show(each.heldBase)}</div>
              </li>
            )
          })}
        </ul>
      )}
    </li>
  )
}

/** Основание строки счёта: сколько в своей валюте, по какому курсу, с какой даты снимок. */
function holdingBasis(holding: Holding, currencies: readonly Currency[]): string {
  const parts: string[] = []
  const foreign = holding.legs.length > 0
  const named = holding.parts.filter((each) => each.part !== undefined && each.amount >= 0)
  if (named.length > 1) {
    parts.push(named.map((each) => `${each.part} ${money(each.amount, holding.account, currencies)}`).join(', '))
  } else if (foreign) {
    parts.push(money(holding.held, holding.account, currencies))
  }
  if (foreign) parts.push(legsText(holding.legs, currencies))
  if (holding.mixed) parts.push('на эту дату есть и снимок целиком, и части — взяты части')
  parts.push(`снимок ${formatDate(holding.date)}`)
  return parts.join(' · ')
}

// ─── Сверка с записями (Р-49, Р-79) ────────────────────────────────────────

const RECORD_FORMS: [string, string, string] = ['записи', 'записям', 'записям']

/**
 * Последний снимок каждого счёта против его операций. Не от выбранной
 * на экране даты: вопрос блока — всё ли записано сейчас.
 */
function Checks({
  ledger,
  entries,
  balances,
}: {
  ledger: LedgerData
  entries: readonly Entry[]
  balances: FullData['balances']
}) {
  const list = lastChecks({ accounts: ledger.accounts, entries, balances })
  if (list.length === 0) return null

  return (
    <Fold id="capital:checks" title="Сверка с записями" summary={<span className="muted">{checksHeadline(list)}</span>} folded>
      <p className="muted">
        Прошлый снимок счёта и всё записанное после него против последнего снимка. Не сошлось — что-то прошло мимо
        записей.
      </p>
      {list.map((check) => (
        <CheckLine key={check.account.id} check={check} ledger={ledger} />
      ))}
    </Fold>
  )
}

/** Счёт и ответ строкой; не сошёлся — раскрыт сразу: в нём кнопка. */
function CheckLine({ check, ledger }: { check: AccountCheck; ledger: LedgerData }) {
  const { account, answer, previous } = check
  const show = (amount: number) => money(amount, account, ledger.currencies)

  return (
    <Fold
      id={`capital:check:${account.id}`}
      title={account.name}
      summary={<span className="muted">{answerText(check, show)}</span>}
      folded={!mismatched(check)}
      sub
    >
      {answer.kind === 'unknown' && <UnknownArrivals entries={answer.entries} ledger={ledger} />}
      <ul className="plain">
        <CheckRow name={previous ? `Было — снимок ${formatDate(previous.date)}` : 'Прошлого снимка нет'}>
          {previous && show(previous.amount)}
        </CheckRow>
        {answer.kind === 'counted' && (
          <>
            <CheckRow name="Пришло">+{show(answer.came)}</CheckRow>
            <CheckRow name="Ушло">−{show(answer.left)}</CheckRow>
            <CheckRow name="Должно быть">{show(answer.expected)}</CheckRow>
          </>
        )}
        <CheckRow name={`На деле — снимок ${formatDate(check.date)}`}>{check.actual !== null && show(check.actual)}</CheckRow>
      </ul>
      {answer.kind === 'counted' && previous && (
        <p className="basis">
          по {answer.count} {plural(answer.count, RECORD_FORMS)} с {formatDate(addDays(previous.date, 1))} по{' '}
          {formatDate(check.date)}, день последнего снимка входит
        </p>
      )}
      {recordable(check) && <RecordDifference check={check} ledger={ledger} />}
    </Fold>
  )
}

function CheckRow({ name, children }: { name: string; children: ReactNode }) {
  return (
    <li className="line">
      <div className="line__main">{name}</div>
      <div>{children}</div>
    </li>
  )
}

/** «перевод 25.09.2026, 2 500,00 ₽» — датой и ушедшей суммой. */
function transferText(entry: Entry, currencies: readonly Currency[]): string {
  const sent = formatMoney(entry.money, findCurrency(currencies, entry.money.currency))
  return `перевод ${formatDate(entry.date ?? entry.period?.to ?? '')}, ${sent}`
}

/** Переводы, у которых не хватает «сколько пришло», — ссылками на их форму в «Операциях». */
function UnknownArrivals({ entries, ledger }: { entries: readonly Entry[]; ledger: LedgerData }) {
  return (
    <p>
      Впишите «Сколько пришло»:{' '}
      {entries.map((each, index) => (
        <Fragment key={each.id}>
          {index > 0 && ', '}
          <Link to={`/entries?edit=${each.id}`}>{transferText(each, ledger.currencies)}</Link>
        </Fragment>
      ))}
    </p>
  )
}

/** «Записать разницу»: расходом или доходом, днём снимка — только у счёта без выписок. */
function RecordDifference({ check, ledger }: { check: AccountCheck; ledger: LedgerData }) {
  const [categoryId, setCategoryId] = useState('')
  const [error, setError] = useState('')
  const { busy, once } = useOnce()
  if (check.answer.kind !== 'counted' || check.answer.difference === null) return null

  const { difference } = check.answer
  const side = differenceSide(difference)
  const categories = activeCategories(ledger.categories, side)

  async function save() {
    await once(async () => {
      const [accounts, currencies, all, entries, balances] = await Promise.all([
        db.getAll('accounts'),
        db.getAll('currencies'),
        db.getAll('categories'),
        db.getAll('entries'),
        db.getAll('balances'),
      ])
      const made = differenceEntry({ accounts, currencies, categories: all, entries, balances }, check, categoryId)
      if (made && 'problem' in made) return setError(made.problem)
      setError('')
      if (made) await db.put('entries', made.entry)
    }).catch((failure: unknown) => setError(notSaved(failure)))
  }

  if (categories.length === 0) {
    return (
      <p className="muted">
        Чтобы записать разницу, заведите {side === 'expense' ? 'категорию расхода' : 'категорию дохода'} в{' '}
        <Link to="/books">«Счетах и категориях»</Link>.
      </p>
    )
  }

  return (
    <div className="form">
      <label className="field">
        Категория разницы
        <select value={categoryId} onChange={(event) => setCategoryId(event.target.value)}>
          <option value="">— не выбрана —</option>
          {categories.map((each) => (
            <option key={each.id} value={each.id}>
              {each.name}
            </option>
          ))}
        </select>
      </label>
      {error && <p className="error">{error}</p>}
      <div className="form__actions">
        <button type="button" className="btn" disabled={busy} onClick={() => void save()}>
          Записать {side === 'expense' ? 'расходом' : 'доходом'} {money(Math.abs(difference), check.account, ledger.currencies)}
        </button>
      </div>
    </div>
  )
}

// ─── Заметки к дате ────────────────────────────────────────────────────────

function Notes({ date, notes }: { date: string; notes: readonly Note[] }) {
  const { rows, hold } = useOpenedRows(notes)
  const list = notesOn(rows, date)
  const [text, setText] = useState('')
  useTyped(FORM.note, differs('', text))
  const [error, setError] = useState('')
  // Одна запись за раз (Р-60): заметок на дату бывает несколько,
  // и второй быстрый тап завёл бы ту же заметку второй раз.
  const { busy, once } = useOnce()

  async function add() {
    const problem = noteProblem(text, date)
    if (problem) return setError(problem)
    setError('')
    await once(async () => {
      await db.put('notes', createNote(date, text))
      setText('')
    }).catch((failure: unknown) => setError(notSaved(failure)))
  }

  return (
    <div className="block">
      <h2>Заметки к {formatDate(date)}</h2>
      {list.length === 0 && <p className="muted">Заметок к этой дате нет.</p>}
      <ul className="plain">
        {list.map((each) => (
          <NoteLine key={each.id} note={each} hold={hold} />
        ))}
      </ul>
      <div className="form">
        <label className="field">
          Новая заметка — про капитал целиком, для себя
          <textarea rows={2} value={text} onChange={(event) => setText(event.target.value)} />
        </label>
        {error && <p className="error">{error}</p>}
        <div className="form__actions">
          <button type="button" className="btn" disabled={busy} onClick={() => void add()}>
            Добавить заметку
          </button>
        </div>
      </div>
    </div>
  )
}

const NOTE_NAMES: FieldNames<Note> = { text: 'текст' }

/** Правка заметки. Открывается с тем, что в записи сейчас (Р-100). */
function NoteEdit({ note, hold, onDone }: { note: Note; hold: (note: Note) => () => void; onDone: () => void }) {
  const [text, setText] = useState(note.text)
  useHold(() => hold(note))
  const edited = useEdited(FORM.noteEdit, 'notes', note, text, onDone)
  const [error, setError] = useState('')
  // Одна запись за раз (Р-60).
  const { busy, once } = useOnce()

  async function save(revive = false) {
    setError('')
    await once(async () => {
      const done = await edited.save(
        {
          make: (typed, was) => ({ record: updateNote(was, typed) }),
          check: (merged) => noteProblem(merged.text, merged.date),
        },
        revive,
      )
      if ('problem' in done) setError(done.problem)
    }).catch((failure: unknown) => setError(notSaved(failure)))
  }

  return (
    <li className="form">
      <textarea rows={2} value={text} onChange={(event) => setText(event.target.value)} />
      {error && <p className="error">{error}</p>}
      <EditedNote result={edited.result} names={NOTE_NAMES} onRevive={() => void save(true)} onClose={edited.close} />
      <div className="form__actions">
        <button type="button" className="btn" onClick={onDone}>
          Отмена
        </button>
        <button type="button" className="btn btn--primary" disabled={busy || !text.trim()} onClick={() => void save()}>
          Сохранить
        </button>
      </div>
    </li>
  )
}

function NoteLine({ note, hold }: { note: Note; hold: (note: Note) => () => void }) {
  const [editing, setEditing] = useState(false)
  const [sure, setSure] = useState(false)

  if (editing) return <NoteEdit note={note} hold={hold} onDone={() => setEditing(false)} />

  return (
    <li className="line">
      <div className="line__main">{note.text}</div>
      <div className="row">
        <button type="button" className="btn" onClick={() => setEditing(true)}>
          Изменить
        </button>
        {sure ? (
          <button type="button" className="btn btn--danger" onClick={() => void db.remove('notes', note.id)}>
            Точно удалить
          </button>
        ) : (
          <button type="button" className="btn" onClick={() => setSure(true)}>
            Удалить
          </button>
        )}
      </div>
    </li>
  )
}

// ─── Курсы ─────────────────────────────────────────────────────────────────

/** Откуда курс — словами. */
function sourceText(source: string): string {
  if (source === 'manual') return 'внесён руками'
  if (source === 'import') return 'из файла'
  return `из ${source}`
}

/**
 * Курсы на дату капитала, курс руками и «Подтянуть курсы» (Р-04, Р-38).
 *
 * Подтянутое не пишется само: ответ источника становится файлом импорта,
 * проходит ту же проверку, что выписка, и записывается по кнопке (Р-09).
 */
function Rates({ date, data, series }: { date: string; data: FullData; series: ReturnType<typeof capitalSeries> }) {
  const { rows, hold } = useOpenedRows(data.rates)
  const list = ratesOn(rows, date)
  const codes = [...new Set([...data.currencies.filter((each) => !each.deleted).map((each) => each.code)])].filter(
    (code) => code !== data.base,
  )
  // Даты, где пересчёту не хватает курса, — и сегодня (Р-38).
  const lacking = series.filter((point) => point.missing > 0).map((point) => point.date)

  return (
    <Fold id="capital:rates" title={`Курсы на ${formatDate(date)}`} summary={<span className="muted">{list.length}</span>} folded>
      {list.length === 0 && <p className="muted">На эту дату курсов нет — пересчёт берёт ближайший более ранний.</p>}
      <ul className="plain">
        {list.map((each) => (
          <RateLine key={each.id} rate={each} hold={hold} />
        ))}
      </ul>
      <RateForm key={date} date={date} codes={codes} base={data.base} all={data.rates} />
      <FetchRates
        dates={[...lacking, 'latest']}
        codes={codes}
        base={data.base}
        about={
          <>
            Из {RATE_SOURCE} — публичного источника без ключа: на даты снимков, где курса не хватает
            {lacking.length > 0 ? ` (${lacking.map((each) => formatDate(each)).join(', ')})` : ' (таких сейчас нет)'}, и на
            сегодня. Курс рыночный, а не ЦБ. Записывается по кнопке, после сводки.
          </>
        }
        where={
          'Они видны в «Курсах» на эту дату, а пересчёт возьмёт их для снимков с этой даты и позже — ' +
          `не старше ${days(RATE_MAX_AGE_DAYS)}.`
        }
      />
    </Fold>
  )
}

/** Дату и пару форма не меняет, а источник идёт вместе с курсом. */
const RATE_NAMES: FieldNames<Rate> = { rate: 'курс', source: 'курс' }

/** Правка курса. Открывается с тем, что в записи сейчас (Р-100). */
function RateEdit({ rate, hold, onDone }: { rate: Rate; hold: (rate: Rate) => () => void; onDone: () => void }) {
  const [value, setValue] = useState(String(rate.rate))
  useHold(() => hold(rate))
  // Числом: вписанное «87,5» после записи — тот же курс, что 87.5.
  const edited = useEdited(FORM.rate, 'rates', rate, Number(value.replace(',', '.')), onDone)
  const [error, setError] = useState('')
  // Одна запись за раз (Р-60).
  const { busy, once } = useOnce()

  async function save(revive = false) {
    setError('')
    await once(async () => {
      const done = await edited.save(
        {
          make: (typed, was) => ({ record: updateRate(was, typed) }),
          together: [['rate', 'source']],
          check: (merged, rates) => rateEditProblem(rates, merged, revive),
        },
        revive,
      )
      if ('problem' in done) setError(done.problem)
    }).catch((failure: unknown) => setError(notSaved(failure)))
  }

  return (
    <li className="form">
      <label className="field">
        Сколько {rate.to} за один {rate.from}
        <input inputMode="decimal" value={value} onChange={(event) => setValue(event.target.value)} />
      </label>
      {error && <p className="error">{error}</p>}
      <EditedNote result={edited.result} names={RATE_NAMES} onRevive={() => void save(true)} onClose={edited.close} />
      <div className="form__actions">
        <button type="button" className="btn" onClick={onDone}>
          Отмена
        </button>
        <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void save()}>
          Сохранить
        </button>
      </div>
    </li>
  )
}

function RateLine({ rate, hold }: { rate: Rate; hold: (rate: Rate) => () => void }) {
  const [editing, setEditing] = useState(false)
  const [sure, setSure] = useState(false)

  if (editing) return <RateEdit rate={rate} hold={hold} onDone={() => setEditing(false)} />

  return (
    <li className="line">
      <div className="line__main">
        {rate.rate.toLocaleString('ru-RU', { maximumFractionDigits: 6 })} {rate.to} за {rate.from}
        <div className="basis">{sourceText(rate.source)}</div>
      </div>
      <div className="row">
        <button
          type="button"
          className="btn"
          onClick={() => setEditing(true)}
        >
          Изменить
        </button>
        {sure ? (
          <button type="button" className="btn btn--danger" onClick={() => void db.remove('rates', rate.id)}>
            Точно удалить
          </button>
        ) : (
          <button type="button" className="btn" onClick={() => setSure(true)}>
            Удалить
          </button>
        )}
      </div>
    </li>
  )
}

function RateForm({ date, codes, base, all }: { date: string; codes: readonly string[]; base: string; all: readonly Rate[] }) {
  const [day, setDay] = useState(date)
  const [from, setFrom] = useState(codes[0] ?? '')
  const [to, setTo] = useState(base)
  const [value, setValue] = useState('')
  useTyped(FORM.rate, differs('', value))
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  // Одна запись за раз (Р-60).
  const { busy, once } = useOnce()

  async function save() {
    const draft = { date: day, from, to, rate: Number(value.replace(',', '.')) }
    const problem = rateProblem(all, draft)
    if (problem) return setError(problem)
    setError('')
    // Есть ли пара на дату — по курсам из базы, а не с экрана: по списку
    // экрана второй быстрый тап завёл бы пару второй записью (Р-60).
    await once(async () => {
      const made = rateToWrite(await db.getAll('rates'), draft)
      if ('problem' in made) return setError(made.problem)
      await db.put('rates', made.record)
      setValue('')
      setNote(`Записано: ${draft.rate.toLocaleString('ru-RU', { maximumFractionDigits: 6 })} ${to} за ${from} на ${formatDate(day)}`)
    }).catch((failure: unknown) => setError(notSaved(failure)))
  }

  const options = [base, ...codes]
  return (
    <div className="form">
      <p className="muted">Курс руками: такая пара на эту дату уже есть — она поправится, второй записи не будет.</p>
      <div className="row row--wrap">
        <label className="field">
          Дата
          <input type="date" value={day} onChange={(event) => setDay(event.target.value)} />
        </label>
        <label className="field">
          Сколько
          <select value={to} onChange={(event) => setTo(event.target.value)}>
            {options.map((code) => (
              <option key={code} value={code}>
                {code}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          за один
          <select value={from} onChange={(event) => setFrom(event.target.value)}>
            {options.map((code) => (
              <option key={code} value={code}>
                {code}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Курс
          <input inputMode="decimal" value={value} placeholder="86,3" onChange={(event) => setValue(event.target.value)} />
        </label>
      </div>
      {error && <p className="error">{error}</p>}
      {note && <p className="note">{note}</p>}
      <div className="form__actions">
        <button type="button" className="btn" disabled={busy} onClick={() => void save()}>
          Записать курс
        </button>
      </div>
    </div>
  )
}

// ─── Динамика ──────────────────────────────────────────────────────────────

function Chart({ series, show }: { series: ReturnType<typeof capitalSeries>; show: (amount: number) => string }) {
  if (series.length < 2) return null
  return (
    <div className="block">
      <h2>Капитал по снимкам</h2>
      <BarChart
        items={series.map(
          (point): BarItem => ({
            value: point.net > 0 ? point.net : null,
            label: point.date.slice(8, 10) + '.' + point.date.slice(5, 7),
            title: `${formatDate(point.date)}: ${show(point.net)}${point.missing > 0 ? ' — без части позиций: нет курса' : ''}`,
          }),
        )}
        label="Капитал по снимкам"
        tickText={show}
        peakText={show}
      />
      <p className="basis">столбик — капитал на дату снимка, с долгами и за вычетом отложенного платежа</p>
    </div>
  )
}

function Points({
  series,
  chosen,
  show,
  onChoose,
}: {
  series: ReturnType<typeof capitalSeries>
  chosen: string
  show: (amount: number) => string
  onChoose: (date: string) => void
}) {
  return (
    <Fold id="capital:points" title="Все снимки" summary={<span className="muted">{series.length}</span>} folded>
      <ul className="plain">
        {[...series].reverse().map((point) => (
          <PointLine
            key={point.date}
            point={point}
            open={point.date === chosen}
            only={series.length === 1}
            show={show}
            onChoose={onChoose}
          />
        ))}
      </ul>
    </Fold>
  )
}

/** Какие формы закроются вместе со снимком: у открытого — форма его даты, у единственного — все (Р-97). */
function closedWith(open: boolean, only: boolean): string[] {
  if (!open) return []
  return only ? [FORM.rate, FORM.noteEdit, FORM.note, FORM.snapshot] : [FORM.rate, FORM.noteEdit]
}

function PointLine({
  point,
  open,
  only,
  show,
  onChoose,
}: {
  point: ReturnType<typeof capitalSeries>[number]
  open: boolean
  only: boolean
  show: (amount: number) => string
  onChoose: (date: string) => void
}) {
  const [sure, setSure] = useState(false)
  const [error, setError] = useState('')
  const { busy, once } = useOnce()

  // Остатки даты — из базы, а не с экрана (Р-60), и одной пачкой (Р-99).
  async function remove() {
    await once(async () => {
      setError('')
      await db.putMany('balances', snapshotRemoval(await db.getAll('balances'), point.date, nowIso()))
    }).catch((failure: unknown) => setError(notSaved(failure)))
  }

  return (
    <li className="line">
      <div className="line__main">
        {open ? <b>{formatDateLoose(point.date)}</b> : formatDateLoose(point.date)}
        {point.change !== null && <div className="basis">{percent(point.change)} к прошлому</div>}
        {error && <p className="error">{error}</p>}
      </div>
      <div className="row row--wrap">
        {show(point.net)}
        {/* Своим рядом: на узком телефоне под сумму уходят обе кнопки, а не одна. */}
        <div className="row">
          {!open && (
            <button type="button" className="btn" onClick={() => onChoose(point.date)}>
              Открыть
            </button>
          )}
          {sure ? (
            <button
              type="button"
              className="btn btn--danger"
              disabled={busy}
              onClick={() => closing(closedWith(open, only), () => void remove())}
            >
              Точно удалить
            </button>
          ) : (
            <button type="button" className="btn" onClick={() => setSure(true)}>
              Удалить
            </button>
          )}
        </div>
      </div>
    </li>
  )
}

// ─── Новый снимок ──────────────────────────────────────────────────────────

function SnapshotForm({
  accounts,
  balances,
  currencies,
  entries,
  onWrite,
  onDone,
}: {
  accounts: readonly Account[]
  balances: FullData['balances']
  currencies: readonly Currency[]
  entries: readonly Entry[]
  /** Сейчас запишется: снимок в базе раньше, чем форма закроется. */
  onWrite: () => void
  /** Записано на дату или отменено; `note` — что сказать вместо закрытой формы. */
  onDone: (saved: string | null, note: string) => void
}) {
  const [date, setDate] = useState(today())
  const [rows, setRows] = useState<RowDraft[]>(() => draftRow(accounts, balances, currencies, today()))
  const [opened] = useState({ date, rows })
  // Что было записано, когда форму открыли; сменили дату — на тот миг (Р-100).
  const [known, setKnown] = useState(balances)
  useTyped(FORM.snapshot, differs(opened, { date, rows }))
  const [problems, setProblems] = useState<RowProblem[]>([])
  // О какой дате спросили (Р-99): поменяли дату — вопроса больше нет.
  const [asked, setAsked] = useState('')
  const question = asked === date ? snapshotDateQuestion(date, today()) : null
  const dateField = useRef<HTMLInputElement>(null)
  const { busy, once } = useOnce()

  // Счёт поправили — отказ по нему устарел: новый скажет следующая запись.
  const change = (next: RowDraft) => {
    setRows((was) => was.map((row) => (row.accountId === next.accountId ? next : row)))
    setProblems((was) => was.filter((each) => each.accountId !== next.accountId))
  }

  const changePart = (row: RowDraft, index: number, fields: Partial<PartDraft>) =>
    change({ ...row, parts: row.parts.map((each, at) => (at === index ? { ...each, ...fields } : each)) })

  // Прежние снимки даты — из базы, а не с экрана (Р-60): строка, записанная
  // вторым тапом до обновления экрана, легла бы рядом и удвоила капитал.
  async function save(sure = false) {
    await once(async () => {
      const fresh = await db.getAll('balances')
      const seen = { rows: opened.rows, balances: known }
      const result = rowWrites(rows, { accounts, balances: fresh, currencies }, date, { newId: ulid, now: nowIso() }, seen)
      if (result.problems.length > 0) return setProblems(result.problems)
      const kept = accounts.filter((each) => result.kept?.includes(each.id)).map((each) => each.name).join(', ')
      if (result.put.length === 0) {
        return setProblems([
          {
            accountId: '',
            reason: kept
              ? `записывать нечего: пока форма была открыта, снимок на ${formatDateLoose(date)} записали без неё, он и оставлен — ${kept}`
              : 'все поля пусты — записывать нечего',
          },
        ])
      }
      setProblems([])
      if (!sure && snapshotDateQuestion(date, today())) return setAsked(date)
      onWrite()
      await db.putMany('balances', [...result.removed, ...result.put])
      onDone(
        date,
        kept &&
          `Снимок на ${formatDateLoose(date)} записан не по всем счетам. Пока форма была открыта, на эту дату уже записали другой, а эти строки вы не трогали — оставлено записанное: ${kept}.`,
      )
    }).catch((error: unknown) => setProblems([{ accountId: '', reason: notSaved(error) }]))
  }

  /** О чём отказ: «Наличные: », «Синий банк, „карта“: »; не про счёт — пусто. */
  const whereOf = ({ accountId, part }: RowProblem) => {
    const name = accounts.find((each) => each.id === accountId)?.name
    if (!name) return ''
    return part ? `${name}, «${part}»: ` : `${name}: `
  }

  return (
    <div className="block form">
      <h2>Новый снимок</h2>
      <p className="muted">
        Сколько лежит на каждом счёте на дату. Поля заполнены прошлыми значениями — поменяйте то, что изменилось.
        Стёрли сумму — приложение спросит: как было или ноль. Снимок на дату, где он уже есть, заменит прежний;
        записали его, пока форма открыта, — счета, которые вы не трогали, останутся с ним.
        Под суммой — сколько должно быть по записям, а впишете новую — сходится ли она с ними; не сходится — снимок
        всё равно запишется.
      </p>
      <label className="field">
        Дата
        <input
          ref={dateField}
          type="date"
          value={date}
          onChange={(event) => {
            setDate(event.target.value)
            setKnown(balances)
          }}
        />
      </label>

      {rows.length === 0 && (
        <p className="error">
          Счетов для снимка нет — заведите их в «Счетах и категориях»: знак ≡ вверху экрана.
        </p>
      )}

      {rows.map((row) => {
        const account = accounts.find((each) => each.id === row.accountId)
        const currency = account ? findCurrency(currencies, account.currency) : null
        const unit = currency?.unit?.name ?? account?.currency ?? ''
        const same = unchanged(row)
        // Сверка с записями — от даты формы и вписанного (Р-79), прежняя сумма —
        // ещё не вписанное (Р-88); записать снимок с разницей можно всегда.
        const check =
          account && currency ? checkAccount({ accounts, entries, balances }, account, date, rowTotal(row, currency)) : null
        return (
          <div key={row.accountId} className="snapshot-row">
            <div className="line">
              <div className="line__main">
                <b>{account?.name}</b>{' '}
                <span className="muted">
                  · {account?.kind === 'investment' ? 'вложения' : 'сбережения'}
                  {same && ' · как в прошлый раз'}
                </span>
              </div>
            </div>
            {row.parts.map((part, index) => (
              <Fragment key={index}>
                <div className="row row--wrap">
                  {(row.parts.length > 1 || part.deferred) && (
                    <label className="field">
                      {part.deferred ? 'Отложенный платёж' : 'Часть'}
                      <input
                        value={part.part}
                        size={12}
                        onChange={(event) => changePart(row, index, { part: event.target.value })}
                      />
                    </label>
                  )}
                  <label className="field">
                    {part.deferred ? `К возврату, ${unit}` : unit}
                    <input
                      inputMode="decimal"
                      value={part.value}
                      placeholder={erased(part) ? '' : 'нет снимка'}
                      onChange={(event) => changePart(row, index, { value: event.target.value })}
                    />
                  </label>
                </div>
                {erased(part) && (
                  <div className="row row--wrap" role="group" aria-label="Пусто — как было или ноль?">
                    <button type="button" className="btn" onClick={() => changePart(row, index, { value: part.was })}>
                      Как было — {wasShown(part)}
                    </button>
                    <button type="button" className="btn" onClick={() => changePart(row, index, { value: '0' })}>
                      Ноль
                    </button>
                  </div>
                )}
                {currency && removable(row, index, currency) && (
                  <div className="row row--wrap">
                    <button type="button" className="btn" onClick={() => change(withoutPart(row, index, currency))}>
                      Убрать часть
                    </button>
                  </div>
                )}
              </Fragment>
            ))}
            {check && account && (
              <p className="basis">
                {formText(check, (amount) => money(amount, account, currencies), same)}
                {/* Текстом, а не ссылкой: переход закрыл бы форму вместе с вписанным (Р-88). */}
                {check.answer.kind === 'unknown' &&
                  ` · ${check.answer.entries.map((each) => transferText(each, currencies)).join(', ')} — впишите после снимка: ссылка — в «Сверке с записями»`}
              </p>
            )}
            {!row.parts.some((each) => each.deferred) && (
              <button type="button" className="btn" onClick={() => change(withDeferred(row))}>
                + отложенный платёж (кредитка)
              </button>
            )}
          </div>
        )
      })}

      {problems.map((each, index) => (
        <p key={index} className="error">
          {whereOf(each)}
          {each.reason}
        </p>
      ))}

      {question ? (
        <OddDate
          question={question}
          busy={busy}
          onFix={() => {
            setAsked('')
            dateField.current?.focus()
          }}
          onWrite={() => void save(true)}
        />
      ) : (
        <div className="form__actions">
          <button type="button" className="btn" onClick={() => onDone(null, '')}>
            Отмена
          </button>
          <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void save()}>
            Записать снимок
          </button>
        </div>
      )}
    </div>
  )
}
