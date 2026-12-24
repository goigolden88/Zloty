import { useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { db } from '../app/core.ts'
import type { Category, Entry, Receipt } from '../app/model.ts'
import { activeCategories, importableAccounts } from '../modules/ledger/ledger.ts'
import { isUnsorted, OTHER_CATEGORY } from '../modules/ledger/payee.ts'
import { baseCurrencyOf, readProfile } from '../modules/ledger/profile.ts'
import type { LedgerData } from '../modules/ledger/useLedger.ts'
import { useRates } from '../modules/ledger/useRates.ts'
import { findCurrency, formatMoney } from '../modules/money/money.ts'
import { formatDate, nowIso, plural, today } from '../shared/core/dates.ts'
import { Fold } from '../shared/ui/Fold.tsx'
import { notSaved, useOnce } from '../shared/ui/once.ts'
import { OPERATION_FORMS } from '../summary/receipt-links.ts'
import {
  currencyNote,
  entriesWithReceipt,
  sortBack,
  sortInto,
  sortOut,
  tiedBy,
  type SortAim,
  type SortChange,
  type SortMade,
} from '../summary/sort-out.ts'

/** Сколько строк списка показывать сразу: у каждой — свой выбор, и сотня их телефону тяжела. */
const SHOWN = 15

/** Списки блока: группы, операции без получателя, переводы без второго счёта. */
type ListName = 'groups' | 'loose' | 'transfers'

/** Строка списка — откуда нажали. */
type Place = { list: ListName; id: string }

/**
 * Сделанное на этом экране: строка с «Вернуть» живёт, пока с него не ушли.
 *
 * Стоит там же, где была разобранная группа, — перед строкой `before`:
 * вверху блока её за длинным списком не увидели бы. Строк ниже нет — null.
 */
type Done = {
  id: number
  list: ListName
  before: string | null
  text: string
  changes: SortChange[]
  skipped: SortMade['skipped']
  /** Уже возвращено — или возвращать нечего. */
  closed: boolean
}

const operations = (count: number) => `${count} ${plural(count, OPERATION_FORMS)}`

/**
 * «Разобрать» (Р-81) — блок «Операций»: «Прочее» и «Неразобранные
 * поступления» за всё время группами по получателю, и переводы без второго
 * счёта. Правила — `summary/sort-out.ts`, здесь только выбор и запись.
 *
 * `hidden` — идёт поиск: блок прячется, но не размонтируется, иначе вместе
 * с ним пропало бы «Вернуть».
 */
export function SortOut({
  ledger,
  entries,
  receipts,
  hidden,
}: {
  ledger: LedgerData
  entries: readonly Entry[]
  receipts: readonly Receipt[]
  hidden: boolean
}) {
  const rates = useRates()
  const [done, setDone] = useState<Done[]>([])
  const { busy, once } = useOnce()

  const sort = useMemo(() => {
    const base = baseCurrencyOf(readProfile(ledger.profile), ledger.currencies)
    return sortOut({
      entries,
      categories: ledger.categories,
      currencies: ledger.currencies,
      rates: rates.all,
      base: 'code' in base ? base.code : null,
      day: today(),
    })
  }, [entries, ledger, rates.all])
  const withReceipt = useMemo(() => entriesWithReceipt(receipts), [receipts])

  if (hidden || (sort.count === 0 && done.length === 0)) return null

  /** Записать пачку. Операции и справочники — из базы, а не с экрана (Р-60). */
  async function put(place: Place, list: readonly Entry[], aim: SortAim, say: (count: number) => string) {
    const line = sort[place.list]
    const before = line[line.findIndex((each) => each.id === place.id) + 1]?.id ?? null
    const tell = (one: Pick<Done, 'text' | 'changes' | 'skipped' | 'closed'>) =>
      setDone((was) => [
        // Строка уходит из списка — то, что стояло перед ней, встаёт перед следующей.
        ...was.map((each) => (one.changes.length > 0 && each.before === place.id ? { ...each, before } : each)),
        { ...one, id: was.length, list: place.list, before },
      ])

    await once(async () => {
      const [fresh, freshReceipts, accounts, categories, currencies] = await Promise.all([
        db.getAll('entries'),
        db.getAll('receipts'),
        db.getAll('accounts'),
        db.getAll('categories'),
        db.getAll('currencies'),
      ])
      const data = { entries: fresh, receipts: freshReceipts, accounts, categories, currencies }
      const made = sortInto(list.map((each) => each.id), aim, data, nowIso())
      const count = made.changes.length
      // `updatedAt` ставит база: по нему «Вернуть» узнает, трогали ли операцию.
      const saved = count > 0 ? await db.putMany('entries', made.changes.map((each) => each.after)) : []
      const changes = made.changes.map((each, at) => ({ ...each, after: saved[at] ?? each.after }))
      tell({
        text: count > 0 ? say(count) : 'Ничего не изменилось',
        changes,
        skipped: made.skipped,
        closed: count === 0,
      })
    }).catch((failure: unknown) => tell({ text: notSaved(failure), changes: [], skipped: [], closed: true }))
  }

  async function back(one: Done) {
    const tell = (next: Partial<Done>) =>
      setDone((was) => was.map((each) => (each.id === one.id ? { ...each, ...next } : each)))
    await once(async () => {
      const made = sortBack(one.changes, await db.getAll('entries'), nowIso())
      if (made.entries.length > 0) await db.putMany('entries', made.entries)
      const count = made.entries.length
      tell({
        text: count > 0 ? `Как было: ${operations(count)}` : 'Возвращать нечего',
        skipped: made.touched > 0 ? [{ reason: 'после разбора их меняли ещё раз', count: made.touched }] : [],
        closed: true,
      })
    }).catch((failure: unknown) => tell({ text: notSaved(failure) }))
  }

  const shared = { ledger, withReceipt, busy }
  const doneIn = (list: ListName) => done.filter((each) => each.list === list)
  const line = (one: Done) => <DoneLine key={`done-${one.id}`} one={one} busy={busy} onBack={back} />

  return (
    <Fold
      id="entries:sort"
      title="Разобрать"
      summary={<span className="muted">{sort.count === 0 ? 'всё разобрано' : operations(sort.count)}</span>}
      folded
    >
      <p className="muted">
        То, что попало в «{OTHER_CATEGORY}» и похожее, — за всё время, а не за месяц. Нужной категории нет — заведите
        её в <Link to="/books">«Счетах и категориях»</Link>.
      </p>

      <Shown
        list={sort.groups}
        done={doneIn('groups')}
        line={line}
        render={(group) => (
          <SortItem
            key={group.id}
            {...shared}
            put={(...rest) => put({ list: 'groups', id: group.id }, ...rest)}
            title={group.name}
            entries={group.entries}
            side={group.side}
            sum={group.totals.map((each) => formatMoney(each, findCurrency(ledger.currencies, each.currency))).join(' + ')}
            known={group.known}
          />
        )}
      />

      {(sort.loose.length > 0 || doneIn('loose').length > 0) && (
        <Fold
          id="entries:sort:loose"
          title="Без получателя"
          summary={<span className="muted">{sort.loose.length}</span>}
          sub
          folded
        >
          <p className="muted">
            Внесены руками, или выписка не говорит, кому: «Оплата», «Перевод». Их разбирают по одной.
          </p>
          <Shown
            list={sort.loose}
            done={doneIn('loose')}
            line={line}
            render={(entry) => (
              <SortItem
                key={entry.id}
                {...shared}
                put={(...rest) => put({ list: 'loose', id: entry.id }, ...rest)}
                title={entryText(ledger, entry)}
                entries={[entry]}
                side={entry.kind === 'income' ? 'income' : 'expense'}
                sum=""
                known={null}
              />
            )}
          />
        </Fold>
      )}

      {(sort.transfers.length > 0 || doneIn('transfers').length > 0) && (
        <Fold
          id="entries:sort:transfers"
          title="Второй счёт не указан"
          summary={<span className="muted">{sort.transfers.length}</span>}
          sub
          folded
        >
          <p className="muted">
            Переводы, у которых неизвестно, куда ушли деньги: со счёта сумма ушла, а ни в расходе, ни на другом счёте
            её нет.
          </p>
          <Shown
            list={sort.transfers}
            done={doneIn('transfers')}
            line={line}
            render={(entry) => (
              <TransferItem
                key={entry.id}
                {...shared}
                put={(...rest) => put({ list: 'transfers', id: entry.id }, ...rest)}
                entry={entry}
              />
            )}
          />
        </Fold>
      )}
    </Fold>
  )
}

/** «Отнесено 7 операций в категорию «Красота»» и «Вернуть» — и что не тронуто, с причиной. */
function DoneLine({ one, busy, onBack }: { one: Done; busy: boolean; onBack: (one: Done) => Promise<void> }) {
  return (
    <li className="line sort-done" role="status">
      <span className="line__main">
        {one.text}
        {one.skipped.map((each) => (
          <span key={each.reason} className="basis">
            <br />
            Не тронуто — {operations(each.count)}: {each.reason}
          </span>
        ))}
      </span>
      {!one.closed && (
        <button type="button" className="btn" disabled={busy} onClick={() => void onBack(one)}>
          Вернуть
        </button>
      )}
    </li>
  )
}

/**
 * Список, который не вываливает на телефон всё сразу, со строками сделанного
 * на их местах. Строки, перед которой они стояли, на экране нет — в конце.
 */
function Shown<T extends { id: string }>({
  list,
  done,
  line,
  render,
}: {
  list: readonly T[]
  done: readonly Done[]
  line: (one: Done) => ReactNode
  render: (each: T) => ReactNode
}) {
  const [limit, setLimit] = useState(SHOWN)
  if (list.length === 0 && done.length === 0) return null
  const visible = list.slice(0, limit)
  const ids = new Set(visible.map((each) => each.id))
  return (
    <>
      <ul className="plain">
        {visible.flatMap((each) => [...done.filter((one) => one.before === each.id).map(line), render(each)])}
        {done.filter((one) => one.before === null || !ids.has(one.before)).map(line)}
      </ul>
      {list.length > limit && (
        <div className="row">
          <button type="button" className="btn" onClick={() => setLimit((was) => was + SHOWN)}>
            Показать ещё — осталось {list.length - limit}
          </button>
        </div>
      )}
    </>
  )
}

// ─── Строки ────────────────────────────────────────────────────────────────

type Shared = {
  ledger: LedgerData
  withReceipt: ReadonlySet<string>
  busy: boolean
  put: (list: readonly Entry[], aim: SortAim, say: (count: number) => string) => Promise<void>
}

/** «14.09.2026 · 349,90 ₽ · Синий банк». */
function entryText(ledger: LedgerData, entry: Entry): string {
  const account = ledger.accounts.find((each) => each.id === entry.accountId)?.name ?? 'счёт не найден'
  const money = formatMoney(entry.money, findCurrency(ledger.currencies, entry.money.currency))
  return `${entry.date ? `${formatDate(entry.date)} · ` : ''}${money} · ${account}`
}

const detailOf = (entry: Entry) => [entry.bankText, entry.note].filter(Boolean).join(' · ')

/** Категории, в которые есть смысл относить: свои, без меток «разобрать потом». */
function choices(ledger: LedgerData, side: Category['side']): Category[] {
  return activeCategories(ledger.categories, side).filter((each) => !isUnsorted(each.name))
}

const nameOf = (list: readonly { id: string; name: string }[], id: string) => list.find((each) => each.id === id)?.name ?? ''

const sorted = (name: string) => (count: number) =>
  `${plural(count, ['Отнесена', 'Отнесены', 'Отнесено'])} ${operations(count)} в категорию «${name}»`

/** Группа получателя — или одна операция без него: выбор категории и «Это мой счёт». */
function SortItem({
  ledger,
  withReceipt,
  busy,
  put,
  title,
  entries,
  side,
  sum,
  known,
}: Shared & {
  title: string
  entries: readonly Entry[]
  side: Category['side']
  /** Пусто — у одной операции: сумма уже в заголовке. */
  sum: string
  known: Category | null
}) {
  // Выбранное руками — или то, что подсказывает память: она могла прийти и позже.
  const [picked, setPicked] = useState<string | null>(null)
  const [accountId, setAccountId] = useState('')
  const [own, setOwn] = useState(false)
  const [open, setOpen] = useState(false)

  const single = sum === ''
  const count = entries.length
  const categories = choices(ledger, side)
  const categoryId = picked ?? known?.id ?? ''
  const from = new Set(entries.map((each) => each.accountId))
  // Счёт, на котором лежит вся группа, вторым счётом не бывает.
  const accounts = importableAccounts(ledger.accounts).filter((each) => !(from.size === 1 && from.has(each.id)))
  const tied = entries.flatMap((each) => tiedBy(each, withReceipt) ?? [])
  const only = tied[0]
  const foreign = currencyNote(entries, accounts.find((each) => each.id === accountId), withReceipt)

  return (
    <li className="line sort-item">
      <div className="line__main">
        <b>{title}</b> <span className="muted">· {side === 'income' ? 'доход' : 'расход'}</span>
        {!single && (
          <div className="muted">
            {operations(count)} · {sum}
          </div>
        )}
        {single && entries.map((each) => detailOf(each) && <div key={each.id} className="muted">{detailOf(each)}</div>)}
      </div>

      <div className="sort-actions">
        {own ? (
          <>
            <label className="field">
              {side === 'income' ? 'С какого моего счёта пришло' : 'На какой мой счёт ушло'}
              <select value={accountId} onChange={(event) => setAccountId(event.target.value)}>
                <option value="">— счёт не выбран —</option>
                {accounts.map((each) => (
                  <option key={each.id} value={each.id}>
                    {each.name}
                  </option>
                ))}
              </select>
            </label>
            {foreign && <p className="basis">{foreign}</p>}
            <p className="muted">
              Станут переводами — не расход и не доход. Записи-пары на втором счёте не появится: одно движение — одна
              запись.
            </p>
            {only && (
              <p className="basis">
                Переводом не {plural(tied.length, ['станет', 'станут', 'станут'])} {operations(tied.length)} из {count}:{' '}
                {[...new Set(tied)].join('; ')}. Связь держится на том, что это {side === 'income' ? 'доход' : 'расход'}.
              </p>
            )}
            <div className="row row--wrap">
              <button
                type="button"
                className="btn btn--primary"
                disabled={busy || !accountId || tied.length === count}
                onClick={() =>
                  void put(
                    entries,
                    { accountId },
                    (made) => `${operations(made)} — теперь ${plural(made, ['перевод', 'переводы', 'переводы'])}: «${nameOf(ledger.accounts, accountId)}»`,
                  )
                }
              >
                Сделать {count === 1 ? 'переводом' : 'переводами'}
              </button>
              <button type="button" className="btn" onClick={() => setOwn(false)}>
                Отмена
              </button>
            </div>
          </>
        ) : (
          <>
            <label className="field">
              Категория{known && picked === null && ' — как раньше'}
              <select value={categoryId} onChange={(event) => setPicked(event.target.value)}>
                <option value="">— не выбрана —</option>
                {categories.map((each) => (
                  <option key={each.id} value={each.id}>
                    {each.name}
                  </option>
                ))}
              </select>
            </label>
            <div className="row row--wrap">
              <button
                type="button"
                className="btn btn--primary"
                disabled={busy || !categoryId}
                onClick={() => void put(entries, { categoryId }, sorted(nameOf(ledger.categories, categoryId)))}
              >
                {count === 1 ? 'Отнести' : `Отнести все ${count}`}
              </button>
              <button type="button" className="btn" onClick={() => setOwn(true)}>
                Это мой счёт
              </button>
              {!single && (
                <button type="button" className="btn" aria-expanded={open} onClick={() => setOpen((was) => !was)}>
                  {open ? 'Скрыть' : 'Показать'}
                </button>
              )}
            </div>
          </>
        )}
        {open && (
          <ul className="plain">
            {entries.map((each) => (
              <li key={each.id}>
                {entryText(ledger, each)}
                <div className="muted">{detailOf(each)}</div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </li>
  )
}

/** Перевод без второго счёта: указать счёт — или признать расходом. */
function TransferItem({ ledger, withReceipt, busy, put, entry }: Shared & { entry: Entry }) {
  const [accountId, setAccountId] = useState('')
  const [categoryId, setCategoryId] = useState('')
  const [spent, setSpent] = useState(false)
  const accounts = importableAccounts(ledger.accounts).filter((each) => each.id !== entry.accountId)
  const tied = tiedBy(entry, withReceipt)
  const foreign = currencyNote([entry], accounts.find((each) => each.id === accountId), withReceipt)

  return (
    <li className="line sort-item">
      <div className="line__main">
        <b>{entryText(ledger, entry)}</b>
        <div className="muted">{detailOf(entry)}</div>
      </div>
      <div className="sort-actions">
        {spent ? (
          <>
            <label className="field">
              Категория расхода
              <select value={categoryId} onChange={(event) => setCategoryId(event.target.value)}>
                <option value="">— не выбрана —</option>
                {choices(ledger, 'expense').map((each) => (
                  <option key={each.id} value={each.id}>
                    {each.name}
                  </option>
                ))}
              </select>
            </label>
            {tied && <p className="basis">Расходом не станет: {tied}.</p>}
            <div className="row row--wrap">
              <button
                type="button"
                className="btn btn--primary"
                disabled={busy || !categoryId || tied !== null}
                onClick={() => void put([entry], { categoryId }, sorted(nameOf(ledger.categories, categoryId)))}
              >
                Отнести
              </button>
              <button type="button" className="btn" onClick={() => setSpent(false)}>
                Отмена
              </button>
            </div>
          </>
        ) : (
          <>
            <label className="field">
              На какой мой счёт
              <select value={accountId} onChange={(event) => setAccountId(event.target.value)}>
                <option value="">— счёт не выбран —</option>
                {accounts.map((each) => (
                  <option key={each.id} value={each.id}>
                    {each.name}
                  </option>
                ))}
              </select>
            </label>
            {foreign && <p className="basis">{foreign}</p>}
            <div className="row row--wrap">
              <button
                type="button"
                className="btn btn--primary"
                disabled={busy || !accountId}
                onClick={() =>
                  void put([entry], { accountId }, () => `Второй счёт указан: «${nameOf(ledger.accounts, accountId)}»`)
                }
              >
                Указать счёт
              </button>
              <button type="button" className="btn" onClick={() => setSpent(true)}>
                Это расход
              </button>
            </div>
          </>
        )}
      </div>
    </li>
  )
}
