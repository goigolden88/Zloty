import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { db } from '../app/core.ts'
import { entryDate, type Category, type Entry, type GoodsCategory, type Receipt, type SpecialPeriod } from '../app/model.ts'
import { active, activeCategories, choicesWith } from '../modules/ledger/ledger.ts'
import {
  arrivalCurrency,
  draftOf,
  draftOfFields,
  editEntry,
  emptied,
  entriesOfMonth,
  entryProblem,
  entryTogether,
  fieldsOf,
  fieldsOfRecent,
  frequentCategories,
  makeEntry,
  offeredAccountId,
  recentEntries,
  toAmountAfter,
  type EntryData,
  type EntryFields,
} from '../modules/ledger/entries.ts'
import {
  dueThisMonth,
  enterAll,
  enterRecurring,
  entriesFor,
  leftToPay,
  paidWords,
  type Due,
} from '../modules/ledger/recurring.ts'
import { type DebtsData } from '../modules/debts/summary.ts'
import { useDebts } from '../modules/debts/useDebts.ts'
import { linkChoices, linkedByOthers, linkNote } from '../summary/links.ts'
import { entryLinks, ownShares, type Shares } from '../summary/shares.ts'
import { amountWarning, carriedText, entrySnippet, mergeCandidates, mergeEntries } from '../summary/entry-merge.ts'
import { madeByReceipt, receiptHeadline, receiptOf,releaseNote, releaseReceipts } from '../summary/receipt-links.ts'
import { paidByOthers } from '../summary/receipt-split.ts'
import { receiptAccounts } from '../modules/receipts/import.ts'
import { useReceipts } from '../modules/receipts/useReceipts.ts'
import { specialNote } from '../modules/ledger/feed.ts'
import { useEntries } from '../modules/ledger/useEntries.ts'
import { useLedger, type LedgerData } from '../modules/ledger/useLedger.ts'
import { monthOff } from '../modules/ledger/month-off.ts'
import { useMonthOff } from '../modules/ledger/useMonthOff.ts'
import { useSpecials } from '../modules/ledger/useSpecials.ts'
import { findCurrency, formatMoney } from '../modules/money/money.ts'
import { addMonths, formatDate, formatMonth, monthOf, monthPeriod, nowIso, today } from '../shared/core/dates.ts'
import { feedDateText, feedHeading, filterFeed, groupFeed, recordsText } from '../shared/core/feed.ts'
import { feedItems } from '../registry.ts'
import { useFeed } from '../shared/screens/useFeed.ts'
import { EditedNote } from '../shared/ui/EditedNote.tsx'
import type { FieldNames } from '../shared/ui/edited.ts'
import { Fold } from '../shared/ui/Fold.tsx'
import { notSaved, useOnce } from '../shared/ui/once.ts'
import { Found } from './Found.tsx'
import { entryDateQuestion, periodDateQuestion } from './odd-date.ts'
import { OddDate } from './OddDate.tsx'
import { ReceiptLines } from './ReceiptLines.tsx'
import { SortOut } from './SortOut.tsx'
import { closing, FORM } from './typed.ts'
import { useEdited } from './useEdited.ts'

/**
 * «Операции» — то, что внесено руками, и итоги периодов (Р-02).
 *
 * Руками вносится только то, чего не будет в выписке: наличные и итоги
 * прежней таблицы. Остальное приходит импортом — операция, внесённая
 * руками, ключа импорта не имеет и с той же операцией из выписки
 * не склеится (Р-12, «Цена», п. 2). Форма так и говорит.
 */
export function Entries() {
  const ledger = useLedger()
  const entries = useEntries()
  const debts = useDebts()
  const specials = useSpecials()
  const receipts = useReceipts()
  const marks = useMonthOff()
  const [month, setMonth] = useState(() => monthOf(today()))
  const [adding, setAdding] = useState(false)
  // «Записать и ещё» (Р-106): форма открывается заново с прежними счётом и датой.
  const [again, setAgain] = useState<{ round: number; fields: EntryFields } | null>(null)
  // Удалили в другом окне — форма остаётся и спрашивает сама (Р-102).
  const [editing, setEditing] = useState<Entry | null>(null)
  const [query, setQuery] = useState('')
  const searching = query.trim().length > 0

  // `/entries?edit=<id>` — ссылка на операцию (сверка «Капитала», Р-79):
  // открывает её месяц и форму. Из адреса убирается сразу: иначе «Отмена»
  // и возврат назад открывали бы форму снова.
  const [params, setParams] = useSearchParams()
  const asked = params.get('edit')
  useEffect(() => {
    if (!asked || entries.status !== 'ready') return
    const found = entries.all.find((each) => each.id === asked && !each.deleted)
    if (found) {
      const day = entryDate(found)
      if (day) setMonth(monthOf(day))
      setEditing(found)
    }
    setParams({}, { replace: true })
  }, [asked, entries.status, entries.all, setParams])

  // `/entries?add=1` — «Внести трату» с «Месяца» (Р-104): форма новой операции
  // уже открыта. Из адреса — тоже сразу, по той же причине.
  const toAdd = params.has('add')
  useEffect(() => {
    if (!toAdd) return
    setAdding(true)
    setParams({}, { replace: true })
  }, [toAdd, setParams])

  // Без отметок (Р-107) «Регулярные» мигнули бы «не внесено» и «Внести».
  const busy = ledger.status === 'loading' || entries.status === 'loading' || marks.status === 'loading'
  const failed = ledger.status === 'failed' || entries.status === 'failed'
  const accounts = active(ledger.data.accounts)
  const shown = entriesOfMonth(entries.all, month)
  /** Удалили или слили здесь же — форме этой операции спрашивать не о чем. */
  const removedHere = (id: string) => setEditing((was) => (was?.id === id ? null : was))
  // По всем операциям, а не по месяцу: доля траты делится между всеми, кто её оплатил (Р-72).
  const { amounts } = ownShares(entries.all, debts.data, receipts.all)

  // Что закроет каждая кнопка (Р-97): форма операции живёт выше месяца и поиска,
  // а деление чека стоит в строке — месяц и поиск убирают его с экрана.
  const splits = receipts.all.map((each) => FORM.split(each.id))
  const toMonth = (next: string) => closing(splits, () => setMonth(next))
  const edit = (entry: Entry) =>
    entry.id === editing?.id ? setEditing(entry) : closing([FORM.entry], () => setEditing(entry))
  const search = (text: string) =>
    !searching && text.trim().length > 0
      ? closing([...splits, FORM.subscription], () => setQuery(text))
      : setQuery(text)

  return (
    <>
      <header className="screen-head">
        <div className="screen-head__row">
          <h1>Операции</h1>
          <div className="screen-head__tools">
            <Link className="gear" to="/import" aria-label="Загрузить выписку">
              ↓
            </Link>
            <Link className="gear" to="/books" aria-label="Счета и категории">
              ₽
            </Link>
            <Link className="gear" to="/help" aria-label="Справка">
              ?
            </Link>
          </div>
        </div>
      </header>

      {!searching && (
        <div className="row month-row">
          <button type="button" className="btn" onClick={() => toMonth(addMonths(month, -1))} aria-label="Прошлый месяц">
            ←
          </button>
          <b>{formatMonth(month)}</b>
          <button type="button" className="btn" onClick={() => toMonth(addMonths(month, 1))} aria-label="Следующий месяц">
            →
          </button>
        </div>
      )}

      {busy && <p className="muted">Читаю…</p>}
      {failed && <p className="error">{ledger.error || entries.error}</p>}

      {!busy && !failed && accounts.length === 0 && (
        <p className="muted">
          Сначала заведите счёт — на <Link to="/books">«Счетах и категориях»</Link>. Без него операцию некуда
          записать.
        </p>
      )}

      {!busy && !failed && accounts.length > 0 && (
        <>
          {adding || editing ? (
            <EntryForm
              // Форма помнит своё состояние: без ключа «Изменить» на другой
              // записи открыло бы её с прежними значениями.
              key={editing?.id ?? `new${again?.round ?? 0}`}
              ledger={ledger.data}
              entries={entries.all}
              month={month}
              record={editing}
              carried={editing ? null : (again?.fields ?? null)}
              onMore={(fields) => setAgain((was) => ({ round: (was?.round ?? 0) + 1, fields }))}
              onDone={() => {
                setAdding(false)
                setEditing(null)
                setAgain(null)
              }}
            />
          ) : (
            <div className="row">
              <button type="button" className="btn btn--primary" onClick={() => setAdding(true)}>
                Внести
              </button>
              {receiptAccounts(accounts).length > 0 && (
                <Link className="btn" to="/receipts">
                  Чек
                </Link>
              )}
            </div>
          )}

          <div className="row">
            <input
              value={query}
              onChange={(event) => search(event.target.value)}
              placeholder="Найти по всей истории"
              aria-label="Найти по всей истории"
            />
            {searching && (
              <button type="button" className="btn" onClick={() => setQuery('')}>
                Сбросить
              </button>
            )}
          </div>

          {/* Вне выбора «поиск или месяц»: «Вернуть» обязано пережить и поиск. */}
          <SortOut ledger={ledger.data} entries={entries.all} receipts={receipts.all} hidden={searching} />

          {searching ? (
            <Search query={query} entries={entries.all} onEdit={edit} editing={editing} />
          ) : (
            <>
              <RecurringBlock
                ledger={ledger.data}
                entries={entries.all}
                month={month}
                off={monthOff(marks.all, month) !== null}
              />

              {/* Без чеков и особых периодов поиск предложил бы лишнее — ждём их. */}
              {specials.status === 'ready' && receipts.status === 'ready' && (
                <Found ledger={ledger.data} entries={entries.all} specials={specials.all} receipts={receipts.all} />
              )}

              <Periods list={shown.periods} ledger={ledger.data} onEdit={edit} onRemoved={removedHere} />

              <h2>Операции месяца</h2>
              {shown.operations.length === 0 ? (
                <p className="muted">
                  За этот месяц ничего не внесено. Выписку банка можно{' '}
                  <Link to="/import">загрузить</Link>, а руками вносится то, чего в выписке не будет.
                </p>
              ) : (
                <ul className="plain">
                  {shown.operations.map((entry) => (
                    <EntryLine
                      key={entry.id}
                      entry={entry}
                      ledger={ledger.data}
                      debts={debts.data}
                      amounts={amounts}
                      specials={specials.all}
                      receipt={receiptOf(entry.id, receipts.all)}
                      receipts={receipts.all}
                      entries={entries.all}
                      goods={receipts.goods}
                      onEdit={edit}
                      onRemoved={removedHere}
                    />
                  ))}
                </ul>
              )}
            </>
          )}
        </>
      )}
    </>
  )
}

// ─── Поиск по всей истории (Р-15) ──────────────────────────────────────────

/**
 * Поиск живёт здесь, а не на отдельной вкладке «Лента» (Р-15): два похожих
 * списка записей рядом заставляли бы вспоминать, в какой идти.
 *
 * Механика — ядра: слова запроса ищутся по отдельности и нужны все, дата
 * ищется цифрами и словами, а ищется и то, чего на экране нет, — исходная
 * строка выписки и заметка.
 */
function Search({
  query,
  entries,
  onEdit,
  editing,
}: {
  query: string
  entries: readonly Entry[]
  onEdit: (entry: Entry) => void
  editing: Entry | null
}) {
  // Слепок базы берёт ядро: строки ленты знают все хранилища сразу, и когда
  // долги и снимки капитала добавят свои, поиск найдёт их, не меняя экрана.
  const feed = useFeed(feedItems)
  const found = filterFeed(feed.items, { query })
  const groups = groupFeed(found)

  // Строка ленты несёт id записи, поэтому правка из поиска — не догадка
  // по тексту, а та же запись. Когда в ленте появятся долги и снимки,
  // их строки просто не найдутся среди операций, и кнопки у них не будет.
  const byId = new Map(entries.filter((each) => !each.deleted).map((each) => [each.id, each]))

  if (feed.status === 'loading') return <p className="muted">Ищу…</p>
  if (feed.status === 'failed') return <p className="error">{feed.error}</p>

  if (found.length === 0) {
    return <p className="muted">Ничего не нашлось. Ищется и по описанию из выписки, и по заметке, и по дате.</p>
  }

  return (
    <>
      <p className="basis">Найдено: {recordsText(found.length)} — по всей истории, а не за месяц</p>
      {editing !== null && (
        <p className="basis">Правка открыта выше — над строкой поиска.</p>
      )}
      {groups.map((group) => (
        <div key={group.month ?? 'без даты'} className="block">
          <h2>{feedHeading(group.month)}</h2>
          <ul className="plain">
            {group.items.map((item) => {
              const entry = byId.get(item.id)
              return (
                <li key={item.id} className="line">
                  <div className="line__main">
                    <b>{item.title}</b>
                    <div className="muted">
                      {feedDateText(item.date)} · {item.detail}
                    </div>
                  </div>
                  {entry && (
                    <div className="row row--wrap">
                      <button type="button" className="btn" onClick={() => onEdit(entry)}>
                        Изменить
                      </button>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        </div>
      ))}
    </>
  )
}

// ─── Регулярные (Р-06) ─────────────────────────────────────────────────────

/**
 * Что ждёт этого месяца. Шаблон сам ничего не пишет: запись появляется
 * тапом «Внести» — или сама, когда платёж придёт выпиской.
 *
 * Внесённое из списка не исчезает: человеку нужно видеть, что платёж был,
 * а не только то, чего не хватает.
 *
 * Месяц «не учитывается» (Р-107) — ничего не ждём: остаётся внесённое.
 */
function RecurringBlock({
  ledger,
  entries,
  month,
  off,
}: {
  ledger: LedgerData
  entries: readonly Entry[]
  month: string
  off: boolean
}) {
  const [problems, setProblems] = useState<string[]>([])
  const { busy, once } = useOnce()
  const data = {
    recurring: ledger.recurring,
    categories: ledger.categories,
    accounts: ledger.accounts,
    entries,
  }
  const due = dueThisMonth(data, month)
  if (due.length === 0) return null

  const left = off ? [] : due.filter((each) => each.entries.length === 0)
  const shown = off ? due.filter((each) => each.entries.length > 0) : due

  // Внесено ли — по записям из базы, а не с экрана: экран мог ещё
  // не перерисоваться после прошлого тапа (как у долгов, Р-60).
  async function fresh() {
    return { ...data, entries: await db.getAll('entries') }
  }

  async function enterOne(one: Due) {
    await once(async () => {
      const now = await fresh()
      if (entriesFor(now.entries, one.recurring.id, month).length > 0) return setProblems([])
      const made = enterRecurring(one.recurring, now, month, today())
      if ('problem' in made) return setProblems([made.problem])
      setProblems([])
      await db.put('entries', made.entry)
    }).catch((error: unknown) => setProblems([notSaved(error)]))
  }

  async function all() {
    await once(async () => {
      const made = enterAll(await fresh(), month, today())
      setProblems(made.problems)
      if (made.entries.length > 0) await db.putMany('entries', made.entries)
    }).catch((error: unknown) => setProblems([notSaved(error)]))
  }

  return (
    <Fold
      id="entries:recurring"
      title="Регулярные"
      summary={
        <span className="muted">
          {off
            ? 'месяц не учитывается'
            : left.length === 0
              ? 'все внесены'
              : `не внесено ${left.length} из ${due.length}`}
        </span>
      }
    >
      {shown.length === 0 && <p className="muted">Внесённых платежей нет.</p>}
      <ul className="plain">
        {shown.map((one) => (
          <li key={one.recurring.id} className="line">
            <div className="line__main">
              <b>{one.recurring.name}</b>{' '}
              <span className="muted">
                · ждём {formatMoney(one.recurring.expected, findCurrency(ledger.currencies, one.recurring.expected.currency))}
              </span>
              {one.entries.length > 0 && (
                <div className="basis">
                  {paidWords(one, (sum) => formatMoney(sum, findCurrency(ledger.currencies, sum.currency)))}
                  {againstExpected(leftToPay(one))}
                </div>
              )}
            </div>
            {one.entries.length === 0 && (
              <button type="button" className="btn" disabled={busy} onClick={() => void enterOne(one)}>
                Внести
              </button>
            )}
          </li>
        ))}
      </ul>

      {left.length > 1 && (
        <div className="row">
          <button type="button" className="btn" disabled={busy} onClick={() => void all()}>
            Внести все — {left.length}
          </button>
        </div>
      )}

      {!off && problems.map((problem) => (
        <p key={problem} className="error">
          {problem}
        </p>
      ))}
    </Fold>
  )
}

/** Сошлось ли внесённое с ожидаемым; `null` — сравнивать нечего, и молчим. */
function againstExpected(left: number | null): string {
  if (left === null || left === 0) return ''
  return ` — это ${left > 0 ? 'меньше' : 'больше'} ожидаемого`
}

// ─── Показ записи ──────────────────────────────────────────────────────────

function accountName(data: LedgerData, id: string | undefined): string {
  return data.accounts.find((each) => each.id === id)?.name ?? 'счёт не найден'
}

function categoryName(data: LedgerData, id: string | undefined): string | null {
  if (!id) return null
  return data.categories.find((each) => each.id === id)?.name ?? 'категория не найдена'
}

function money(data: LedgerData, entry: Entry): string {
  return formatMoney(entry.money, findCurrency(data.currencies, entry.money.currency))
}

/** Вид записи словом: знака у суммы нет, направление говорит подпись (Р-12). */
function kindWord(entry: Entry): string {
  if (entry.kind === 'transfer') return 'перевод'
  return entry.kind === 'income' ? 'доход' : 'расход'
}

/**
 * С чем связана операция (Р-31).
 *
 * Один список вместо перебора «комната → событие → трата»: связывают редко
 * и обычно с тем, что случилось в тот же день, — поэтому ближайшее по дате
 * стоит первым. Угадывать приложение не будет: выбирает человек.
 *
 * Связь от разделённого чека (Р-69) не выбирается — вместо списка пояснение:
 * её задал человек, разделив чек, и снимается она там же.
 */
function LinkPicker({
  entry,
  entries,
  ledger,
  debts,
  receipts,
  onDone,
}: {
  entry: Entry
  entries: readonly Entry[]
  ledger: LedgerData
  debts: DebtsData
  receipts: readonly Receipt[]
  onDone: () => void
}) {
  const choices = linkChoices(debts, ledger.currencies, entry.date, linkedByOthers(entry, entries, debts, receipts))
  const [was] = useState(entry.refs?.[0] ?? '')
  const [chosen, setChosen] = useState(was)
  const taken = choices.some((each) => each.id === chosen && each.taken)
  const linkOf = entryLinks(debts, receipts)
  // Чем операция останется без ручной связи: разделённый чек вернёт свою.
  const { refs: _manual, ...bare } = entry
  const splitReceipt = linkOf(bare).byReceipt

  // Одно поле — поверх лежащей записи (Р-102): сумму и заметку, поправленные
  // в другом окне, связь не трогает, удалённую не возвращает.
  async function save() {
    if (chosen !== was) {
      await db.update('entries', entry.id, ({ refs: _refs, ...rest }) => (chosen ? { ...rest, refs: [chosen] } : rest))
    }
    onDone()
  }

  if (linkOf(entry).byReceipt) {
    return (
      <div className="split">
        <p>
          Связь — от деления чека: в расход месяца идёт только ваша доля. Меняется она тоже на чеке — кнопка «Чек»:
          «Снять деление» или «Отвязать», и операция снова считается целиком.
        </p>
        <div className="row">
          <button type="button" className="btn" onClick={onDone}>
            Понятно
          </button>
        </div>
      </div>
    )
  }

  if (choices.length === 0) {
    return (
      <p className="muted">
        Связывать не с чем: ни трат в комнатах, ни разовых долгов пока нет. Они заводятся на{' '}
        <Link to="/debts">«Долгах»</Link>.
      </p>
    )
  }

  const groups: ('Траты комнат' | 'Долги и возвраты')[] = ['Траты комнат', 'Долги и возвраты']

  return (
    <div className="form link-form">
      <label className="field">
        С чем связана
        <select value={chosen} onChange={(event) => setChosen(event.target.value)}>
          <option value="">
            {splitReceipt ? 'Без ручной связи — доля по чеку' : 'Ни с чем — считается целиком'}
          </option>
          {groups.map((group) => {
            const rows = choices.filter((each) => each.group === group)
            if (rows.length === 0) return null
            return (
              <optgroup key={group} label={group}>
                {rows.map((each) => (
                  <option key={each.id} value={each.id}>
                    {each.label}
                  </option>
                ))}
              </optgroup>
            )
          })}
        </select>
      </label>
      <p className="muted">
        Связана с тратой комнаты — в расход месяца войдёт только ваша доля. Связана с долгом, возвратом или
        переводом в комнате — не войдёт вовсе: долги не расход и не доход.
      </p>
      {/* В закрытом списке длинное название обрезано, и пометки в нём не видно. */}
      {taken && (
        <p className="basis">
          Эта трата уже связана с другой операцией. Платили двумя частями — выбирайте: ваша доля поделится между
          операциями и войдёт в расход один раз.
        </p>
      )}

      <div className="form__actions">
        <button type="button" className="btn" onClick={onDone}>
          Отмена
        </button>
        <button type="button" className="btn btn--primary" onClick={() => void save()}>
          Сохранить
        </button>
      </div>
    </div>
  )
}

/** «12.12.2026 · 1 240,00 ₽ · Продукты · ОПЛАТА МАГАЗИН · из выписки» — запись в списке слияния. */
function mergeLine(data: LedgerData, entry: Entry): string {
  const parts = [entry.date ? formatDate(entry.date) : '', money(data, entry)]
  const category = categoryName(data, entry.categoryId)
  if (category) parts.push(category)
  const snippet = entrySnippet(entry)
  if (snippet) parts.push(snippet)
  if (entry.ext !== undefined) parts.push('из выписки')
  return parts.filter(Boolean).join(' · ')
}

/**
 * «Слить с…» (Р-64): две записи одной покупки — одна. Кандидатов выбирает
 * человек, приложение дубли не угадывает (Р-19); перед записью — что
 * останется, что уйдёт и что перейдёт. Само правило — `summary/entry-merge.ts`.
 */
function MergePicker({
  entry,
  entries,
  receipts,
  ledger,
  onDone,
  onRemoved,
}: {
  entry: Entry
  entries: readonly Entry[]
  receipts: readonly Receipt[]
  ledger: LedgerData
  onDone: () => void
  onRemoved: (id: string) => void
}) {
  const [chosen, setChosen] = useState<Entry | null>(null)
  const [error, setError] = useState('')
  const { busy, once } = useOnce()
  const candidates = mergeCandidates(entry, entries)

  async function merge(other: Entry) {
    // Обе — из базы, а не с экрана: второй тап приходит раньше перерисовки,
    // и вторая тогда уже надгробие — «уже слито», ничего не пишется (Р-60).
    await once(async () => {
      const made = mergeEntries(
        await db.get('entries', entry.id),
        await db.get('entries', other.id),
        await db.getAll('receipts'),
        nowIso(),
      )
      if ('problem' in made) return setError(made.problem)
      setError('')
      if (made.receipts.length > 0) await db.putMany('receipts', made.receipts)
      await db.putMany('entries', [made.keep, made.gone])
      onRemoved(made.gone.id)
      onDone()
    }).catch((failure: unknown) => setError(notSaved(failure)))
  }

  if (candidates.length === 0) {
    return <p className="muted">Сливать не с чем: нет такой же операции этого счёта рядом по дате.</p>
  }

  if (!chosen) {
    return (
      <div className="block">
        <p className="muted">С какой записью слить — та же покупка, записанная дважды. Ближайшие по дате — первыми.</p>
        <ul className="plain">
          {candidates.map((each) => (
            <li key={each.id} className="line">
              <div className="line__main">{mergeLine(ledger, each)}</div>
              <button type="button" className="btn" onClick={() => setChosen(each)}>
                Выбрать
              </button>
            </li>
          ))}
        </ul>
        <div className="row">
          <button type="button" className="btn" onClick={onDone}>
            Отмена
          </button>
        </div>
      </div>
    )
  }

  const plan = mergeEntries(entry, chosen, receipts, nowIso())
  const currency = findCurrency(ledger.currencies, entry.money.currency)
  const warning = 'problem' in plan ? null : amountWarning(plan, currency)

  return (
    <div className="block">
      {'problem' in plan ? (
        <p className="error">Слить нельзя: {plan.problem}</p>
      ) : (
        <>
          <p>
            <b>Останется:</b> {mergeLine(ledger, plan.keep)}
          </p>
          <p>
            <b>Уйдёт:</b> {mergeLine(ledger, plan.gone)}
          </p>
          <p className="muted">{carriedText(plan)}</p>
          {warning && <p className="error">Внимание: {warning}</p>}
          <p className="muted">Отменить слияние нельзя: ушедшая запись удаляется.</p>
        </>
      )}
      {error && <p className="error">{error}</p>}
      <div className="form__actions">
        <button type="button" className="btn" onClick={onDone}>
          Отмена
        </button>
        {!('problem' in plan) && (
          <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void merge(chosen)}>
            Слить
          </button>
        )}
      </div>
    </div>
  )
}

function EntryLine({
  entry,
  ledger,
  debts,
  amounts,
  specials,
  receipt,
  receipts,
  entries,
  goods,
  onEdit,
  onRemoved,
}: {
  entry: Entry
  ledger: LedgerData
  debts: DebtsData
  /** Доли связанных операций — те же, что входят в расход месяца. */
  amounts: Shares['amounts']
  specials: readonly SpecialPeriod[]
  /** Чек, привязанный к операции (Р-63); нет — null. */
  receipt: Receipt | null
  /** Все чеки — для доли по чеку (Р-69), и вместе со всеми записями — для «Слить с…» (Р-64). */
  receipts: readonly Receipt[]
  entries: readonly Entry[]
  goods: readonly GoodsCategory[]
  onEdit: (entry: Entry) => void
  onRemoved: (id: string) => void
}) {
  const [asking, setAsking] = useState(false)
  const [linking, setLinking] = useState(false)
  const [merging, setMerging] = useState(false)
  const [lines, setLines] = useState(false)
  const category = categoryName(ledger, entry.categoryId)
  const link = linkNote(entry, debts, ledger.currencies, receipts, amounts)
  // Трата периода называет его (Р-55): особая она не флагом, а датой.
  const special = specialNote(entry, specials)
  const [error, setError] = useState('')
  const { busy, once } = useOnce()

  // Сначала чек без операции, потом сама операция: оборвётся посередине —
  // операция жива, а чек ждёт. Чеки — из базы, а не с экрана (Р-60).
  async function remove() {
    await once(async () => {
      setError('')
      const released = releaseReceipts(entry.id, await db.getAll('receipts'), nowIso())
      await db.putMany('receipts', released)
      await db.remove('entries', entry.id)
      onRemoved(entry.id)
    }).catch((failure: unknown) => setError(notSaved(failure)))
  }

  return (
    <li className="line">
      <div className="line__main">
        <b>{money(ledger, entry)}</b> <span className="muted">· {kindWord(entry)}</span>
        {category && <span className="muted"> · {category}</span>}
        <div className="muted">
          {entry.date && formatDate(entry.date)}
          {entry.time && ` ${entry.time}`} · {accountName(ledger, entry.accountId)}
          {entry.toAccountId && ` → ${accountName(ledger, entry.toAccountId)}`}
          {entry.kind === 'transfer' && !entry.toAccountId && ' → второй счёт не указан'}
          {entry.toMoney && ` · пришло ${formatMoney(entry.toMoney, findCurrency(ledger.currencies, entry.toMoney.currency))}`}
          {special && ` · ${special}`}
          {entry.for && ` · за ${formatMonth(entry.for)}`}
        </div>
        {entry.note && (
          <div className="muted">
            <bdi>{entry.note}</bdi>
          </div>
        )}
        {/* Сумма банка не подменяется: рядом с ней стоит доля вместе
            с основанием — за что и в какой комнате (Р-31), «по чеку» —
            если связь от его деления (Р-69). */}
        {link && <div className="muted">{link}</div>}
        {receipt && <div className="muted">{receiptHeadline(receipt)}</div>}
        {receipt && lines && (
          <ReceiptLines receipt={receipt} entry={entry} debts={debts} goods={goods} currencies={ledger.currencies} />
        )}
        {linking && (
          <LinkPicker
            entry={entry}
            entries={entries}
            ledger={ledger}
            debts={debts}
            receipts={receipts}
            onDone={() => setLinking(false)}
          />
        )}
        {merging && (
          <MergePicker
            entry={entry}
            entries={entries}
            receipts={receipts}
            ledger={ledger}
            onDone={() => setMerging(false)}
            onRemoved={onRemoved}
          />
        )}
        {asking && receipt && <p className="basis">{releaseNote(receipt, paidByOthers(debts))}</p>}
        {error && <p className="error">{error}</p>}
      </div>

      {asking ? (
        <div className="row row--wrap">
          <button type="button" className="btn btn--danger" disabled={busy} onClick={() => void remove()}>
            Точно удалить
          </button>
          <button type="button" className="btn" onClick={() => setAsking(false)}>
            Оставить
          </button>
        </div>
      ) : (
        <div className="row row--wrap">
          <button type="button" className="btn" onClick={() => onEdit(entry)}>
            Изменить
          </button>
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
          {entry.kind !== 'transfer' && (
            <button type="button" className="btn" onClick={() => setLinking((was) => !was)}>
              {link ? 'Связь' : 'Связать'}
            </button>
          )}
          <button type="button" className="btn" aria-expanded={merging} onClick={() => setMerging((was) => !was)}>
            Слить с…
          </button>
          <button type="button" className="btn" onClick={() => setAsking(true)}>
            Удалить
          </button>
        </div>
      )}
    </li>
  )
}

/**
 * Итоги периодов, которые задевают месяц. Числом месяц их не показывает:
 * по месяцам итог не дробится (Р-12, п. 6) — он называет период, за который
 * записан, а сопоставимость даст расход в день на экране «Месяц».
 */
function Periods({
  list,
  ledger,
  onEdit,
  onRemoved,
}: {
  list: Entry[]
  ledger: LedgerData
  onEdit: (entry: Entry) => void
  onRemoved: (id: string) => void
}) {
  if (list.length === 0) return null

  return (
    // «Покрыт» — слово неверное: период, заходящий в месяц одним днём,
    // его не покрывает (Р-20). «Задевают» верно в обоих случаях.
    <Fold id="entries:periods" title="Итоги периодов, задевающие этот месяц" summary={<span className="muted">{list.length}</span>}>
      <p className="muted">
        Итог периода по месяцам не дробится: он записан целиком за свой промежуток, а не за этот месяц.
        Сравнивать такие промежутки между собой будет экран «Месяц» — расходом в день.
      </p>
      <ul className="plain">
        {list.map((entry) => (
          <PeriodLine key={entry.id} entry={entry} ledger={ledger} onEdit={onEdit} onRemoved={onRemoved} />
        ))}
      </ul>
    </Fold>
  )
}

/** Итог периода с правкой и удалением — как у операции. Чеков у итогов не бывает. */
function PeriodLine({
  entry,
  ledger,
  onEdit,
  onRemoved,
}: {
  entry: Entry
  ledger: LedgerData
  onEdit: (entry: Entry) => void
  onRemoved: (id: string) => void
}) {
  const [asking, setAsking] = useState(false)
  const [error, setError] = useState('')
  const { busy, once } = useOnce()

  async function remove() {
    await once(async () => {
      setError('')
      await db.remove('entries', entry.id)
      onRemoved(entry.id)
    }).catch((failure: unknown) => setError(notSaved(failure)))
  }

  return (
    <li className="line">
      <div className="line__main">
        <b>{money(ledger, entry)}</b>{' '}
        <span className="muted">
          · {kindWord(entry)} · за {formatDate(entry.period?.from ?? '')} — {formatDate(entry.period?.to ?? '')} ·{' '}
          {accountName(ledger, entry.accountId)}
        </span>
        {!entry.categoryId && <div className="muted">по категориям не разложено</div>}
        {error && <p className="error">{error}</p>}
      </div>

      {asking ? (
        <div className="row row--wrap">
          <button type="button" className="btn btn--danger" disabled={busy} onClick={() => void remove()}>
            Точно удалить
          </button>
          <button type="button" className="btn" onClick={() => setAsking(false)}>
            Оставить
          </button>
        </div>
      ) : (
        <div className="row row--wrap">
          <button type="button" className="btn" onClick={() => onEdit(entry)}>
            Изменить
          </button>
          <button type="button" className="btn" onClick={() => setAsking(true)}>
            Удалить
          </button>
        </div>
      )}
    </li>
  )
}

// ─── Форма ─────────────────────────────────────────────────────────────────

/** Чего нет в списках новой записи, но стоит в правимой. */
const ACCOUNT_WORDS = { deleted: 'удалён', missing: 'счёт не найден' }
const CATEGORY_WORDS = { deleted: 'удалена', missing: 'категория не найдена' }

/** Чем называть поля операции, когда их изменили и в другом окне. */
const ENTRY_NAMES: FieldNames<Entry> = {
  kind: 'вид',
  accountId: 'счёт',
  money: 'сумма',
  date: 'дата',
  time: 'время',
  period: 'период',
  categoryId: 'категория',
  toAccountId: 'второй счёт',
  toMoney: 'сколько пришло',
  special: 'особая трата',
  for: 'за какой месяц',
  note: 'заметка',
}

function EntryForm({
  ledger,
  entries,
  month,
  record,
  carried,
  onMore,
  onDone,
}: {
  ledger: LedgerData
  entries: readonly Entry[]
  month: string
  /** Запись, которую правят. Null — вносят новую. */
  record: Entry | null
  /** С чего начать новую после «Записать и ещё». Null — с предложенного. */
  carried: EntryFields | null
  /** «Записать и ещё» записало: с чего начать следующую. */
  onMore: (fields: EntryFields) => void
  onDone: () => void
}) {
  const offered = active(ledger.accounts)

  // Поправить загруженную операцию — единственный способ починить
  // раскладку, которую беседа сделала не так: удалить и внести заново
  // нельзя, внесённое руками ключа импорта не имеет, и следующая выписка
  // принесёт дубль (Р-12, «Цена», п. 2).
  const decimalsOf = (code: string | undefined) => (code ? findCurrency(ledger.currencies, code)?.decimals : undefined) ?? 2
  // Один раз, при открытии: предложенное зависит от месяца на экране и последней
  // операции, а набранное сравнивается с тем, с чем форма открылась (Р-97).
  const [start] = useState(() =>
    carried ?? fieldsOf(record ? draftOf(record, decimalsOf(record.money.currency), decimalsOf(record.toMoney?.currency)) : null, {
      accountId: offeredAccountId(offered, entries, madeByReceipt),
      date: monthOf(today()) === month ? today() : `${month}-01`,
      ...monthPeriod(month),
    }),
  )

  const [kind, setKind] = useState(start.kind)
  // Итог — не вид, а «период вместо даты»: расход он или доход, говорит `kind`.
  const [total, setTotal] = useState(start.total)
  const [accountId, setAccountId] = useState(start.accountId)
  const [toAccountId, setToAccountId] = useState(start.toAccountId)
  const [amount, setAmount] = useState(start.amount)
  const [toAmount, setToAmount] = useState(start.toAmount)
  const [date, setDate] = useState(start.date)
  const [from, setFrom] = useState(start.from)
  const [to, setTo] = useState(start.to)
  const [categoryId, setCategoryId] = useState(start.categoryId)
  const [special, setSpecial] = useState(start.special)
  const [forMonth, setForMonth] = useState(start.forMonth)
  const [note, setNote] = useState(start.note)
  /** «Ещё»: редкие поля. Заполнены у правимой — раскрыто сразу; прошлый раз не помнится. */
  const [rare, setRare] = useState(start.special || start.forMonth !== '')
  const [error, setError] = useState('')
  // О каких датах спросили (Р-99, Р-101): поменяли любую — вопроса больше нет.
  const [asked, setAsked] = useState('')
  const dates = total ? `${from} ${to}` : date
  const oddDate = () => (total ? periodDateQuestion(from, to, today()) : entryDateQuestion(date, today()))
  const question = asked === dates ? oddDate() : null
  /** Поле, которое исправлять: дата операции или та граница периода, о которой спросили. */
  const oddField = useRef<HTMLInputElement>(null)
  const oddEnd = question !== null && 'field' in question && question.field === 'to'
  const { busy, once } = useOnce()
  /** Новая записана: тап, успевший до закрытия формы, второй не заведёт. */
  const written = useRef(false)

  const account = ledger.accounts.find((each) => each.id === accountId)
  const accounts = choicesWith(offered, ledger.accounts, record?.accountId, ACCOUNT_WORDS)
  const toAccounts = choicesWith(offered, ledger.accounts, record?.toAccountId, ACCOUNT_WORDS)
  /** Валюта «Сколько пришло»: счета перевода — в разных (Р-79). Иначе поля нет. */
  const arrival = kind === 'transfer' ? arrivalCurrency(ledger.accounts, accountId, toAccountId) : null
  const side: Category['side'] = kind === 'income' ? 'income' : 'expense'
  const ofSide = activeCategories(ledger.categories, side)
  const frequent = frequentCategories(ofSide, side, entries, madeByReceipt)
  const recent = record ? [] : recentEntries({ accounts: offered, categories: active(ledger.categories) }, entries, madeByReceipt)
  const categories = choicesWith(
    ofSide,
    ledger.categories,
    // Своя категория — только у своего вида: расходной у дохода не бывает.
    record?.kind === kind ? record.categoryId : undefined,
    CATEGORY_WORDS,
  )

  function chooseKind(value: Entry['kind']) {
    setKind(value)
    setCategoryId('')
  }

  /** «Что вносим». Итог правимой записи остаётся её вида, итог новой — расход. */
  function chooseWhat(value: Entry['kind'] | 'period') {
    setTotal(value === 'period')
    if (value !== 'period') return chooseKind(value)
    chooseKind(record && (record.period || record.kind !== 'transfer') ? record.kind : 'expense')
  }

  /** Тап по недавней: заполняет, а не записывает (Р-106) — сумму ещё можно поправить. */
  function fill(entry: Entry) {
    const next = fieldsOfRecent(entry, decimalsOf(entry.money.currency), start)
    setKind(next.kind)
    setTotal(next.total)
    setAccountId(next.accountId)
    setToAccountId(next.toAccountId)
    setAmount(next.amount)
    setToAmount(next.toAmount)
    setDate(next.date)
    setCategoryId(next.categoryId)
    setSpecial(next.special)
    setForMonth(next.forMonth)
    setNote(next.note)
    setError('')
    setAsked('')
  }

  /** «кофе · 18,00 ₪ · Кафе»; с двух счетов одинаковые — со счётом, иначе их не различить. */
  function recentText(entry: Entry): string {
    const text = (each: Entry) => [each.note, money(ledger, each), categoryName(ledger, each.categoryId)].filter(Boolean).join(' · ')
    const twin = recent.some((each) => each.id !== entry.id && text(each) === text(entry))
    return twin ? `${text(entry)} · ${accountName(ledger, entry.accountId)}` : text(entry)
  }

  /** Расход или доход, а не перевод и не итог: форма короткая, подписи — слева, с недавними (Р-106). */
  const everyday = !total && kind !== 'transfer'
  const aside = everyday ? 'field entry-aside' : 'field'

  const hiddenRare = [special && kind === 'expense' && 'особая трата', forMonth && `за ${forMonth}`].filter(Boolean).join(', ')

  const data: EntryData = {
    accounts: ledger.accounts,
    currencies: ledger.currencies,
    categories: ledger.categories,
    entries,
  }

  const fields: EntryFields = {
    kind,
    total,
    accountId,
    toAccountId,
    amount,
    toAmount,
    date,
    // Операция стала итогом — время операции итогу не принадлежит.
    time: total === start.total ? start.time : '',
    from,
    to,
    categoryId,
    special,
    forMonth,
    note,
  }
  const draft = draftOfFields(fields)
  const edited = useEdited(FORM.entry, 'entries', record, draft, onDone)
  // «Либо итог, либо операции» у правки проверяется после слияния с базой,
  // а не по черновику (Р-102), — поэтому здесь записей для сверки нет.
  const alone: EntryData = { ...data, entries: [] }

  /** Какой кнопкой записывали, когда форма спросила о дате: «Записать всё равно» продолжает её. */
  const [askedMore, setAskedMore] = useState(false)

  /** `more` — «Записать и ещё»: новая записывается, форма остаётся для следующей (Р-106). */
  async function save({ sure = false, revive = false, more = false } = {}) {
    setAskedMore(more)
    const odd = oddDate()
    // Дата, которой не прочесть, — раньше проверок формы: период с такого года
    // задел бы все операции счёта, и форма ругалась бы на них, а не на год.
    if (odd && !odd.writable) {
      setError('')
      return setAsked(dates)
    }
    const result = edited.opened ? editEntry(edited.opened, draft, alone) : makeEntry(draft, data)
    if ('problem' in result) return setError(result.problem)

    setError('')
    if (!sure && odd) return setAsked(dates)
    // Не записалось — форма остаётся с введённым, кнопка снова доступна.
    await once(async () => {
      if (!edited.opened) {
        if (written.current) return
        await db.put('entries', result.entry)
        written.current = true
        return more ? onMore(emptied(fields)) : onDone()
      }
      const done = await edited.save(
        {
          make(typed, was) {
            const made = editEntry(was, typed, alone)
            return 'problem' in made ? made : { record: made.entry }
          },
          together: entryTogether,
          check: async (merged, live) =>
            entryProblem(merged, {
              accounts: await db.getAll('accounts'),
              currencies: await db.getAll('currencies'),
              categories: await db.getAll('categories'),
              entries: live,
            }),
          wrote: () => setAsked(''),
        },
        revive,
      )
      if ('problem' in done) setError(done.problem)
    }).catch((problem: unknown) => setError(notSaved(problem)))
  }

  return (
    <div className="form entry-form">
      <label className={aside}>
        Что вносим
        <select
          value={total ? 'period' : kind}
          onChange={(event) => chooseWhat(event.target.value as Entry['kind'] | 'period')}
        >
          <option value="expense">Расход</option>
          <option value="income">Доход</option>
          <option value="transfer">Перевод между своими счетами</option>
          <option value="period">Итог за период — там, где операций нет</option>
        </select>
      </label>

      {total && (
        <label className="field">
          Вид итога
          <select value={kind} onChange={(event) => chooseKind(event.target.value as Entry['kind'])}>
            <option value="expense">Расход</option>
            <option value="income">Доход</option>
            {/* Руками такой не вносится, но импорт его принимает: правка вид не меняет. */}
            {record?.period && record.kind === 'transfer' && (
              <option value="transfer">Перевод между своими счетами</option>
            )}
          </select>
        </label>
      )}

      {everyday && recent.length > 0 && (
        <div className="field" role="group" aria-label="Недавние">
          Недавние
          <div className="chips">
            {recent.map((each) => (
              <button key={each.id} type="button" className="chip" onClick={() => fill(each)}>
                {recentText(each)}
              </button>
            ))}
          </div>
        </div>
      )}

      <label className="field">
        Сумма{account && `, ${account.currency}`}
        <input
          value={amount}
          onChange={(event) => setAmount(event.target.value)}
          placeholder="1234,56"
          inputMode="decimal"
          autoFocus
        />
      </label>

      {kind !== 'transfer' && (
        <div className="field" role="group" aria-label="Категория">
          Категория{total && ' — если она известна'}
          <div className="chips">
            {frequent.map((each) => (
              <button
                key={each.id}
                type="button"
                className={each.id === categoryId ? 'chip chip--on' : 'chip'}
                aria-pressed={each.id === categoryId}
                onClick={() => setCategoryId(each.id)}
              >
                {each.name}
              </button>
            ))}
            <select aria-label="Категория списком" value={categoryId} onChange={(event) => setCategoryId(event.target.value)}>
              <option value="">{total ? '— по категориям не разложено —' : '— не выбрана —'}</option>
              {categories.map((each) => (
                <option key={each.id} value={each.id}>
                  {each.name}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      <label className={aside}>
        {kind === 'transfer' ? 'Откуда' : 'Счёт'}
        <select value={accountId} onChange={(event) => setAccountId(event.target.value)}>
          {accounts.map((each) => (
            <option key={each.id} value={each.id}>
              {each.name}
              {each.record && ` · ${each.record.currency}`}
            </option>
          ))}
        </select>
      </label>

      {kind === 'transfer' && (
        <label className="field">
          Куда — если известно
          <select
            value={toAccountId}
            onChange={(event) => {
              setToAmount(toAmountAfter(ledger.accounts, toAccountId, event.target.value, toAmount))
              setToAccountId(event.target.value)
            }}
          >
            <option value="">— второй счёт не указан —</option>
            {toAccounts
              .filter((each) => each.id !== accountId)
              .map((each) => (
                <option key={each.id} value={each.id}>
                  {each.name}
                </option>
              ))}
          </select>
        </label>
      )}

      {arrival && (
        <label className="field">
          Сколько пришло, {arrival} — если известно
          <input value={toAmount} onChange={(event) => setToAmount(event.target.value)} inputMode="decimal" />
          <span>Без этой суммы второй счёт не сверить: ни с выпиской, ни со снимком.</span>
        </label>
      )}

      {total ? (
        <div className="row row--wrap">
          <label className="field">
            Период с
            <input ref={oddEnd ? null : oddField} type="date" value={from} onChange={(event) => setFrom(event.target.value)} />
          </label>
          <label className="field">
            по
            <input ref={oddEnd ? oddField : null} type="date" value={to} onChange={(event) => setTo(event.target.value)} />
          </label>
        </div>
      ) : (
        <label className={aside}>
          Дата
          <input ref={oddField} type="date" value={date} onChange={(event) => setDate(event.target.value)} />
        </label>
      )}

      {/* У итога «особый» — не редкость, а половина разбивки: в «Ещё» не прячется. */}
      {total && kind === 'expense' && (
        <>
          <label className="check">
            <input type="checkbox" checked={special} onChange={(event) => setSpecial(event.target.checked)} />
            Итог особых трат за период
          </label>
          <p className="muted">
            Лист прежней таблицы делит период на обычные и особые траты. Внесите их двумя итогами:
            обычный — без пометки, особый — с ней. Иначе «обычный месяц» на истории окажется завышен
            на все особые траты.
          </p>
        </>
      )}

      <div className="entry-note">
        <label className="field">
          Заметка
          <input value={note} onChange={(event) => setNote(event.target.value)} />
        </label>
        {!total && (
          <button type="button" className={rare ? 'chip chip--on' : 'chip'} aria-expanded={rare} onClick={() => setRare(!rare)}>
            Ещё
          </button>
        )}
      </div>

      {!total && rare && (
        <>
          {kind === 'expense' && (
            <label className="check">
              <input type="checkbox" checked={special} onChange={(event) => setSpecial(event.target.checked)} />
              Особая трата: в обычный месяц не идёт
            </label>
          )}
          <label className="field">
            За какой месяц — если платёж не за этот
            <input
              value={forMonth}
              onChange={(event) => setForMonth(event.target.value)}
              placeholder="2026-08"
            />
          </label>
        </>
      )}
      {/* Свёрнутое не пропадает молча: заполненное названо. */}
      {!total && !rare && hiddenRare && <p className="basis">В «Ещё»: {hiddenRare}</p>}

      {record ? (
        <p className="muted">
          Правка не ломает ловлю повторов: ключ, по которому приложение узнаёт уже загруженное, записан
          один раз и не меняется. Поэтому поправить категорию у операции из выписки — правильнее, чем
          удалить её и внести заново.
        </p>
      ) : (
        // «Выписок не будет» — вписать дважды неоткуда, и предупреждать не о чем.
        !account?.cash && (
          <p className="muted">
            Руками вносите только то, чего не будет в выписке: наличные и итоги прежней таблицы. Внесённая
            руками операция и она же из выписки не склеятся — выйдет двойная запись.
          </p>
        )
      )}

      {/* Низ формы всегда на виду, поэтому и ответы — в нём: иначе «Записать»
          нажали бы, а причина отказа осталась ниже экрана. */}
      <div className="entry-foot">
        {error && <p className="error">{error}</p>}
        <EditedNote
          result={edited.result}
          names={ENTRY_NAMES}
          // О необычной дате уже ответили — второй раз не спрашивать.
          onRevive={() => void save({ sure: asked === dates, revive: true })}
          onClose={edited.close}
        />

        {question ? (
          <OddDate
            question={question}
            busy={busy}
            onFix={() => {
              setAsked('')
              oddField.current?.focus()
            }}
            onWrite={() => void save({ sure: true, more: askedMore })}
          />
        ) : (
          <div className="form__actions">
            <button type="button" className="btn" onClick={onDone}>
              Отмена
            </button>
            {!record && (
              <button type="button" className="btn entry-more" disabled={busy} onClick={() => void save({ more: true })}>
                Записать и ещё
              </button>
            )}
            <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void save()}>
              {record ? 'Сохранить' : 'Записать'}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
