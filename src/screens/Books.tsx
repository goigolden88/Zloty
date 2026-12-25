import { useRef, useState, type RefObject } from 'react'
import { Link } from 'react-router-dom'
import { db } from '../app/core.ts'
import type { Account, Category, Currency, GoodsCategory, Profile, Recurring, StoreRecord } from '../app/model.ts'
import {
  accountProblem,
  accountToWrite,
  active,
  activeCategories,
  archived,
  canPause,
  categoryProblem,
  categoryToWrite,
  cleanName,
  currencyDraftProblem,
  currencyToWrite,
  perMajorOf,
  unitFromPerMajor,
  updateCurrency,
  moved,
  setArchived,
  sortedCurrencies,
  type AccountDraft,
  type CategoryDraft,
  type CurrencyDraft,
} from '../modules/ledger/ledger.ts'
import { goalShown, profileToWrite, readProfile, type ProfileEdit } from '../modules/ledger/profile.ts'
import { recurringRecordProblem, recurringToWrite, type RecurringDraft } from '../modules/ledger/recurring.ts'
import { useLedger, type LedgerData } from '../modules/ledger/useLedger.ts'
import { findCurrency, formatMoney, parseAmount, suggestDecimals } from '../modules/money/money.ts'
import {
  archivedGoods,
  goodsArchiveToWrite,
  goodsChoices,
  goodsProblem,
  goodsToWrite,
  OTHER_GOODS,
  OTHER_GOODS_ID,
  renamedGoods,
  starterGoodsRecord,
  type GoodsChoice,
  type GoodsWrite,
} from '../modules/receipts/goods.ts'
import { GOODS_FORMS } from '../modules/receipts/import.ts'
import { useReceipts } from '../modules/receipts/useReceipts.ts'
import { formatDate, monthOf, plural, today } from '../shared/core/dates.ts'
import { EditedNote } from '../shared/ui/EditedNote.tsx'
import type { FieldNames } from '../shared/ui/edited.ts'
import { Fold } from '../shared/ui/Fold.tsx'
import { differs } from '../shared/ui/leave.ts'
import { notSaved, useOnce } from '../shared/ui/once.ts'
import type { EditHow, Made } from './edited.ts'
import { closing, FORM, useTyped } from './typed.ts'
import { useEdited, useHold, useOpenedRows } from './useEdited.ts'
import { waitingOffer, WaitingReceipts, type WaitingOffer } from './WaitingReceipts.tsx'

/**
 * «Счета и категории» — справочники учёта: где лежат деньги, на что они
 * идут, в каких валютах и как считать итоги.
 *
 * Экран не ежедневный: заводят один раз и правят редко, — поэтому он живёт
 * ссылкой из шапки «Месяца», а не вкладкой внизу. Так же устроены
 * «Настройки»: вкладки — для того, что открывают каждый день.
 *
 * Стартовых счетов и категорий в коде нет (02-Архитектура): у каждого они
 * свои, и подсунутые чужие пришлось бы удалять. Пустой раздел говорит, чего
 * не хватает и почему это нужно.
 */
export function Books() {
  const ledger = useLedger()

  return (
    <>
      <header className="screen-head">
        <div className="screen-head__row">
          <h1>Счета и категории</h1>
          <div className="screen-head__tools">
            <Link className="gear" to="/help" aria-label="Справка">
              ?
            </Link>
          </div>
        </div>
      </header>

      {ledger.status === 'loading' && <p className="muted">Читаю…</p>}
      {ledger.status === 'failed' && <p className="error">{ledger.error}</p>}

      {ledger.status === 'ready' && (
        <>
          <Accounts data={ledger.data} />
          <Categories data={ledger.data} />
          <GoodsCategories />
          <Recurrings data={ledger.data} />
          <Currencies data={ledger.data} />
          <LedgerSettings data={ledger.data} />
        </>
      )}
    </>
  )
}

/** Что показать под заголовком блока — оно же видно, когда блок свёрнут. */
function count(n: number, forms: [string, string, string]): string {
  return `${n} ${plural(n, forms)}`
}

// ─── Счета ─────────────────────────────────────────────────────────────────

function Accounts({ data }: { data: LedgerData }) {
  const [editing, setEditing] = useState<Account | null>(null)
  const [adding, setAdding] = useState(false)
  const [offer, setOffer] = useState<WaitingOffer | null>(null)
  const live = active(data.accounts)
  const gone = archived(data.accounts)
  const currencies = sortedCurrencies(data.currencies)

  // Пометку включили, а чеки счёта уже ждут выписку (Р-73): сами они
  // операциями не становятся — предлагаем. Сняли — прежнее не меняется.
  async function offerWaiting(record: Account, before: Account | undefined) {
    setOffer(record.cash && before && !before.cash ? await waitingOffer(record) : null)
  }

  function open(record: Account | null) {
    setOffer(null)
    if (record) setEditing(record)
    else setAdding(true)
  }

  // «Изменить» у того же счёта форму не закрывает — спрашивать не о чем (Р-97).
  const edit = (account: Account) =>
    account.id === editing?.id ? open(account) : closing([FORM.account], () => open(account))

  return (
    <Fold id="books:accounts" title="Счета" summary={<span className="muted">{count(live.length, ['счёт', 'счёта', 'счетов'])}</span>}>
      <p className="muted">
        Счёт — банк целиком, а не отдельная карта или вклад: выписка банка ложится на один счёт, а
        перекидывания между своими картами внутри банка в учёт не попадают. Отдельно заводятся наличные и
        счета в других валютах.
      </p>

      {currencies.length === 0 && <p className="error">Сначала заведите валюту — в разделе «Валюты» ниже.</p>}

      {live.length === 0 && currencies.length > 0 && (
        <p className="muted">Счетов пока нет. Заведите тот банк, выписку которого будете загружать первой.</p>
      )}

      <ul className="plain">
        {live.map((account, at) => (
          <li key={account.id} className="line">
            <div className="line__main">
              <b>{account.name}</b>
              <span className="muted">
                {' '}
                · {account.currency} · {account.kind === 'investment' ? 'вложения' : 'сбережения'}
                {account.ledgerOnly && ' · счёт истории'}
                {account.cash && ' · без выписок'}
              </span>
              {account.pausedSince && canPause(account) && (
                <div className="basis">на паузе с {formatDate(account.pausedSince)} — банк недоступен</div>
              )}
            </div>
            <div className="row row--wrap">
              <button type="button" className="btn" onClick={() => void moveAccount(account.id, -1)} disabled={at === 0} aria-label="Выше">
                ↑
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => void moveAccount(account.id, 1)}
                disabled={at === live.length - 1}
                aria-label="Ниже"
              >
                ↓
              </button>
              <button type="button" className="btn" onClick={() => edit(account)}>
                Изменить
              </button>
              <button type="button" className="btn" onClick={() => void archiveAccount(account.id, true)}>
                В архив
              </button>
            </div>
          </li>
        ))}
      </ul>

      {(adding || editing) && (
        <AccountForm
          // Форма помнит своё состояние: без ключа «Изменить» на другом
          // счёте открыло бы её с прежними значениями.
          key={editing?.id ?? 'new'}
          data={data}
          record={editing}
          onWrote={offerWaiting}
          onDone={() => {
            setEditing(null)
            setAdding(false)
          }}
        />
      )}

      {offer && <WaitingReceipts key={offer.account.id} offer={offer} onDone={() => setOffer(null)} />}

      {!adding && !editing && currencies.length > 0 && (
        <div className="row">
          <button type="button" className="btn btn--primary" onClick={() => open(null)}>
            Завести счёт
          </button>
        </div>
      )}

      {gone.length > 0 && (
        <Fold id="books:accounts:archive" title="Архив" sub summary={<span className="muted">{gone.length}</span>} folded>
          <p className="muted">Из выбора они ушли, а история к ним осталась привязанной.</p>
          <ul className="plain">
            {gone.map((account) => (
              <li key={account.id} className="line">
                <div className="line__main">
                  {account.name} <span className="muted">· {account.currency}</span>
                </div>
                <button type="button" className="btn" onClick={() => void archiveAccount(account.id, false)}>
                  Вернуть
                </button>
              </li>
            ))}
          </ul>
        </Fold>
      )}
    </Fold>
  )
}

/*
 * Порядок и архив — поверх лежащих записей, а не с экрана (Р-102): имя
 * и «загружено по», поправленные в другом окне, кнопка не откатывает.
 */

/** Перестановка — две записи, а не перенумерованный список (`ledger.moved`). */
async function moveAccount(id: string, delta: -1 | 1): Promise<void> {
  await db.updateMany('accounts', (list) => moved(list, id, delta))
}

async function moveCategory(id: string, delta: -1 | 1): Promise<void> {
  await db.updateMany('categories', (list) => moved(list, id, delta))
}

async function archiveAccount(id: string, value: boolean): Promise<void> {
  await db.update('accounts', id, (fresh) => setArchived(fresh, value))
}

async function archiveCategory(id: string, value: boolean): Promise<void> {
  await db.update('categories', id, (fresh) => setArchived(fresh, value))
}

/** Чем называть поля счёта, когда их изменили и в другом окне. */
const ACCOUNT_NAMES: FieldNames<Account> = {
  name: 'название',
  currency: 'валюта',
  kind: 'что это за счёт',
  ledgerOnly: 'счёт истории',
  cash: '«Выписок не будет»',
  pausedSince: 'пауза',
}

function AccountForm({
  data,
  record,
  onWrote,
  onDone,
}: {
  data: LedgerData
  record: Account | null
  /** Правка записана: какой счёт стал и каким был. */
  onWrote: (record: Account, before: Account | undefined) => Promise<void>
  onDone: () => void
}) {
  const currencies = sortedCurrencies(data.currencies)
  const [name, setName] = useState(record?.name ?? '')
  const [currency, setCurrency] = useState(record?.currency ?? currencies[0]?.code ?? '')
  const [kind, setKind] = useState<Account['kind']>(record?.kind ?? 'savings')
  const [ledgerOnly, setLedgerOnly] = useState(record?.ledgerOnly === true)
  const [cash, setCash] = useState(record?.cash === true)
  const [paused, setPaused] = useState(Boolean(record?.pausedSince))
  const [error, setError] = useState('')
  // Одна запись за раз (Р-60).
  const { busy, once } = useOnce()
  // Пауза — только у счёта, который задаёт срок месяца (Р-62): с выпиской,
  // не истории и не в архиве.
  const pausable = record !== null && !ledgerOnly && canPause(record)

  // «Выписок не будет» (Р-73) — у счёта истории флажка нет: чеков на нём не бывает.
  const draft: AccountDraft = { name, currency, kind, ledgerOnly, cash: !ledgerOnly && cash, paused: pausable && paused }
  const edited = useEdited(FORM.account, 'accounts', record, draft, onDone)

  // Двойник — по счетам из базы, а не с экрана: второй быстрый тап
  // приходит раньше, чем экран перерисуется (Р-60).
  async function submit(revive = false) {
    setError('')
    // Не записалось — форма остаётся с введённым, кнопка снова доступна.
    await once(async () => {
      const currencies = await db.getAll('currencies')
      if (!edited.opened) {
        const made = accountToWrite({ accounts: await db.getAll('accounts'), currencies }, draft, null)
        if ('problem' in made) return setError(made.problem)
        await db.put('accounts', made.record)
        return onDone()
      }
      const done = await edited.save(
        {
          make: (typed, was, fresh) => accountToWrite({ accounts: [], currencies }, typed, was, fresh),
          together: [['ledgerOnly', 'cash']],
          check: (merged, accounts) => accountProblem({ accounts, currencies }, merged, merged.id),
          wrote: onWrote,
        },
        revive,
      )
      if ('problem' in done) setError(done.problem)
    }).catch((failure: unknown) => setError(notSaved(failure)))
  }

  return (
    <div className="form">
      <label className="field">
        Название
        <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Банк или «Наличные»" autoFocus />
      </label>

      <label className="field">
        Валюта
        <select value={currency} onChange={(event) => setCurrency(event.target.value)}>
          {currencies.map((each) => (
            <option key={each.id} value={each.code}>
              {each.code} — {each.name}
            </option>
          ))}
        </select>
      </label>

      <label className="field">
        Что это
        <select value={kind} onChange={(event) => setKind(event.target.value as Account['kind'])}>
          <option value="savings">Сбережения — деньги, которыми пользуются</option>
          <option value="investment">Вложения — то, что вложено</option>
        </select>
      </label>

      <label className="check">
        <input type="checkbox" checked={ledgerOnly} onChange={(event) => setLedgerOnly(event.target.checked)} />
        Счёт истории: операции на него не загружаются
      </label>
      <p className="muted">
        Пометка нужна одному счёту — тому, на который переносятся итоги прежней таблицы. Иначе они столкнутся
        с выписками тех же месяцев.
      </p>

      {!ledgerOnly && (
        <>
          <label className="check">
            <input type="checkbox" checked={cash} onChange={(event) => setCash(event.target.checked)} />
            Выписок не будет
          </label>
          <p className="muted">
            наличные, карта в поездке: чек, оплаченный с этого счёта, сразу станет операцией
          </p>
        </>
      )}

      {pausable && record.loadedThrough && (
        <>
          <label className="check">
            <input type="checkbox" checked={paused} onChange={(event) => setPaused(event.target.checked)} />
            Банк недоступен — счёт на паузе
          </label>
          <p className="muted">
            Выписка загружена по {formatDate(record.pausedSince ?? record.loadedThrough)}. На паузе счёт не держит
            срок «Месяца»: сравнения идут по остальным счетам, а «Месяц» говорит, что операций этого счёта после
            этого дня нет. Пауза снимется сама, когда загрузится его выписка.
          </p>
        </>
      )}

      {error && <p className="error">{error}</p>}
      <EditedNote result={edited.result} names={ACCOUNT_NAMES} onRevive={() => void submit(true)} onClose={edited.close} />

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

// ─── Категории─────────────────────────────────────────────────────────────

function Categories({ data }: { data: LedgerData }) {
  const live = data.categories.filter((each) => !each.deleted && !each.archived)
  const gone = archived(data.categories)

  return (
    <Fold
      id="books:categories"
      title="Категории"
      summary={<span className="muted">{count(live.length, ['категория', 'категории', 'категорий'])}</span>}
    >
      <p className="muted">
        Расходные и доходные категории — разные списки: «Подарки» бывают и тем и другим. Кэшбэк и возврат
        покупки — доход: расход месяца они не уменьшают.
      </p>

      <CategorySide data={data} side="expense" title="Расходы" />
      <CategorySide data={data} side="income" title="Доходы" />

      {gone.length > 0 && (
        <Fold id="books:categories:archive" title="Архив" sub summary={<span className="muted">{gone.length}</span>} folded>
          <ul className="plain">
            {gone.map((each) => (
              <li key={each.id} className="line">
                <div className="line__main">
                  {each.name} <span className="muted">· {each.side === 'income' ? 'доход' : 'расход'}</span>
                </div>
                <button type="button" className="btn" onClick={() => void archiveCategory(each.id, false)}>
                  Вернуть
                </button>
              </li>
            ))}
          </ul>
        </Fold>
      )}
    </Fold>
  )
}

function CategorySide({ data, side, title }: { data: LedgerData; side: Category['side']; title: string }) {
  const [name, setName] = useState('')
  useTyped(FORM.category, differs('', name))
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<Category | null>(null)
  // Одна запись за раз (Р-60): у добавления и переименования флаг общий.
  const { busy, once } = useOnce()
  const saving = useRef<Saving>(null)
  const { rows, hold } = useOpenedRows(data.categories)
  const live = activeCategories(rows, side)

  // Двойник — по категориям из базы, а не с экрана: второй быстрый тап
  // приходит раньше, чем экран перерисуется (Р-60).
  async function add() {
    const draft: CategoryDraft = { name, side }
    const problem = categoryProblem(data.categories, draft)
    if (problem) return setError(problem)
    setError('')
    await once(async () => {
      const made = categoryToWrite(await db.getAll('categories'), draft)
      if ('problem' in made) return setError(made.problem)
      await db.put('categories', made.record)
      setName('')
    }).catch((failure: unknown) => setError(notSaved(failure)))
  }

  /**
   * Переименование. Нужно чаще, чем кажется: недостающие категории заводит
   * импорт, называя их так, как разобрала беседа. Id при этом не меняется —
   * история остаётся привязанной к той же записи (02-Архитектура). Двойник
   * ищется после слияния с базой (Р-102), поэтому `make` списка не видит.
   */
  const rename: EditHow<Category, string> = {
    make: (next, was) => categoryToWrite([], { name: next, side: was.side }, was),
    check: (merged, categories) => categoryProblem(categories, merged, merged.id),
  }

  /** Открыть поле имени у категории или закрыть его; отказ прежнему имени уходит вместе с ним. */
  function showRename(record: Category | null) {
    setEditing(record)
    setError('')
  }

  return (
    <Fold id={`books:categories:${side}`} title={title} sub summary={<span className="muted">{live.length}</span>}>
      {live.length === 0 && <p className="muted">Пусто. Категории можно не заводить заранее — импорт заведёт недостающие сам.</p>}

      <ul className="plain">
        {live.map((each, at) => (
          <li key={each.id} className="line">
            {editing?.id === each.id ? (
              <RenameField
                form={FORM.rename(side)}
                store="categories"
                record={each}
                how={rename}
                names={CATEGORY_NAMES}
                saving={saving}
                hold={hold}
                onError={setError}
                onDone={() => showRename(null)}
              />
            ) : (
              <div className="line__main">{each.name}</div>
            )}
            <div className="row row--wrap">
              {editing?.id === each.id ? (
                <KeepNameButton onClick={() => showRename(null)} />
              ) : (
                <button type="button" className="btn" onClick={() => void openNext(saving, FORM.rename(side), () => showRename(each))}>
                  Переименовать
                </button>
              )}
              <button type="button" className="btn" onClick={() => void moveCategory(each.id, -1)} disabled={at === 0} aria-label="Выше">
                ↑
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => void moveCategory(each.id, 1)}
                disabled={at === live.length - 1}
                aria-label="Ниже"
              >
                ↓
              </button>
              <button type="button" className="btn" onClick={() => void archiveCategory(each.id, true)}>
                В архив
              </button>
            </div>
          </li>
        ))}
      </ul>

      <div className="row">
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder={side === 'income' ? 'Зарплата, кэшбэк' : 'Еда, транспорт'}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void add()
          }}
        />
        <button type="button" className="btn" disabled={busy} onClick={() => void add()}>
          Добавить
        </button>
      </div>
      {error && <p className="error">{error}</p>}
    </Fold>
  )
}

// ─── Товарные категории (Р-63, п. 3) ───────────────────────────────────────

/**
 * Товарные категории строк чеков — другой справочник, чем категории учёта:
 * на что ушли деньги внутри покупки. Беседа при разборе чека берёт их только
 * из этого списка. Правила — `modules/receipts/goods.ts`; стартовые без
 * записи получают её при первом переименовании или архиве.
 */
function GoodsCategories() {
  const receipts = useReceipts()
  const [name, setName] = useState('')
  useTyped(FORM.category, differs('', name))
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<string | null>(null)
  // Одна запись за раз (Р-60): у добавления, переименования и архива флаг общий.
  const { busy, once } = useOnce()
  const saving = useRef<Saving>(null)
  const { rows, hold } = useOpenedRows(receipts.goods)
  const live = goodsChoices(rows)
  const gone = archivedGoods(receipts.goods)

  // Двойник — по товарным категориям из базы, а не с экрана: второй быстрый
  // тап приходит раньше, чем экран перерисуется (Р-60).
  async function write(make: (fresh: GoodsCategory[]) => GoodsWrite): Promise<boolean> {
    let done = false
    await once(async () => {
      const made = make(await db.getAll('goodsCategories'))
      if ('problem' in made) return setError(made.problem)
      await db.put('goodsCategories', made.record)
      done = true
    }).catch((failure: unknown) => setError(notSaved(failure)))
    return done
  }

  async function add() {
    const problem = goodsProblem(receipts.goods, name)
    if (problem) return setError(problem)
    setError('')
    if (await write((fresh) => goodsToWrite(fresh, name))) setName('')
  }

  /** Открыть поле имени у категории или закрыть его; отказ прежнему имени уходит вместе с ним. */
  function showRename(id: string | null) {
    setEditing(id)
    setError('')
  }

  // Имя не принято — поле остаётся с набранным (Р-98).
  const rename: EditHow<GoodsCategory, string> = {
    make: (next, was) => ({ record: renamedGoods(was, next) }),
    check: (merged, goods) => goodsProblem(goods, merged.name, merged.id),
  }

  /**
   * Стартовой без записи переименование её заводит — но не от одного взгляда:
   * имя прежнее — писать нечего. Запись уже есть — это правка: `null`.
   */
  async function firstRename({ id, name: current }: GoodsChoice, next: string): Promise<Made<GoodsCategory> | 'same' | null> {
    if (await db.get('goodsCategories', id)) return null
    if (cleanName(next) === current) return 'same'
    return goodsToWrite(await db.getAll('goodsCategories'), next, id)
  }

  async function archive(id: string, value: boolean) {
    setError('')
    await write((fresh) => goodsArchiveToWrite(fresh, id, value))
  }

  return (
    <Fold
      id="books:goods"
      title="Товарные категории"
      summary={<span className="muted">{receipts.status === 'ready' ? count(live.length, GOODS_FORMS) : ''}</span>}
      folded
    >
      <p className="muted">
        Для строк чеков — на что ушли деньги внутри покупки. ИИ выбирает только из этого списка; чего в нём
        нет, уходит в «{OTHER_GOODS}».
      </p>

      {receipts.status === 'loading' && <p className="muted">Читаю…</p>}
      {receipts.status === 'failed' && <p className="error">{receipts.error}</p>}

      {receipts.status === 'ready' && (
        <>
          <ul className="plain">
            {live.map((each) => (
              <li key={each.id} className="line">
                {editing === each.id ? (
                  <RenameField
                    form={FORM.rename('goods')}
                    store="goodsCategories"
                    record={each.record ?? starterGoodsRecord(each.name, '')}
                    how={rename}
                    first={(next) => firstRename(each, next)}
                    names={GOODS_NAMES}
                    saving={saving}
                    hold={hold}
                    onError={setError}
                    onDone={() => showRename(null)}
                  />
                ) : (
                  <div className="line__main">
                    {each.name}
                    {each.id === OTHER_GOODS_ID && <span className="muted"> · сюда — всё, что не из списка</span>}
                  </div>
                )}
                {each.id !== OTHER_GOODS_ID && (
                  <div className="row row--wrap">
                    {editing === each.id ? (
                      <KeepNameButton onClick={() => showRename(null)} />
                    ) : (
                      <button
                        type="button"
                        className="btn"
                        onClick={() => void openNext(saving, FORM.rename('goods'), () => showRename(each.id))}
                      >
                        Переименовать
                      </button>
                    )}
                    <button type="button" className="btn" disabled={busy} onClick={() => void archive(each.id, true)}>
                      В архив
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>

          <div className="row">
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Новая категория"
              aria-label="Новая категория"
              onKeyDown={(event) => {
                if (event.key === 'Enter') void add()
              }}
            />
            <button type="button" className="btn" disabled={busy} onClick={() => void add()}>
              Добавить
            </button>
          </div>
          {error && <p className="error">{error}</p>}

          {gone.length > 0 && (
            <Fold id="books:goods:archive" title="Архив" sub summary={<span className="muted">{gone.length}</span>} folded>
              <p className="muted">Из выбора они ушли, а строки прежних чеков остались с ними.</p>
              <ul className="plain">
                {gone.map((each) => (
                  <li key={each.id} className="line">
                    <div className="line__main">{each.name}</div>
                    <button type="button" className="btn" disabled={busy} onClick={() => void archive(each.id, false)}>
                      Вернуть
                    </button>
                  </li>
                ))}
              </ul>
            </Fold>
          )}
        </>
      )}
    </Fold>
  )
}

const CATEGORY_NAMES: FieldNames<Category> = { name: 'название' }
const GOODS_NAMES: FieldNames<GoodsCategory> = { name: 'название' }

/**
 * Последняя запись имени и чем она кончилась: поле закрылось, осталось
 * с ответом «изменили» или «удалили там» — или имя не принято.
 */
type Saving = Promise<'closed' | 'answered' | 'refused'> | null

/**
 * «Переименовать» у соседней строки. Нажатие увело фокус, и прежнее имя уже
 * пишется: дождаться, чем кончилось, — иначе соседнее поле закрыло бы ответ
 * раньше, чем его прочтут. Второе нажатие — ответ прочли, открывается.
 */
async function openNext(saving: RefObject<Saving>, form: string, open: () => void): Promise<void> {
  const done = await saving.current
  saving.current = null
  if (done === 'closed') open()
  else if (done !== 'answered') closing([form], open)
}

/** Поле переименования: сохраняется по Enter и по уходу с него, закрывается по Esc. */
function RenameField<S extends 'categories' | 'goodsCategories'>({
  form,
  store,
  record,
  how,
  first,
  names,
  saving,
  hold,
  onError,
  onDone,
}: {
  /** Под каким именем поле говорит о несохранённом (Р-97). */
  form: string
  store: S
  record: StoreRecord[S]
  how: EditHow<StoreRecord[S], string>
  /** Записи ещё нет — завести её; `same` — имя прежнее, заводить незачем; `null` — есть, правится она. */
  first?: (next: string) => Promise<Made<StoreRecord[S]> | 'same' | null>
  names: FieldNames<StoreRecord[S]>
  saving: RefObject<Saving>
  hold: (record: StoreRecord[S]) => () => void
  onError: (text: string) => void
  onDone: () => void
}) {
  const [text, setText] = useState(record.name)
  const writing = useRef(false)
  useHold(() => hold(record))
  const edited = useEdited(form, store, record, text, onDone)

  async function write(revive: boolean) {
    onError('')
    const made = await first?.(text)
    if (made === 'same' || (made && 'record' in made)) {
      if (made !== 'same') await db.put(store, made.record)
      onDone()
      return 'closed'
    }
    const done = made ?? (await edited.save(how, revive))
    if ('problem' in done) {
      onError(done.problem)
      return 'refused'
    }
    return done.kind === 'saved' ? 'closed' : 'answered'
  }

  // Одна запись за раз (Р-60): Enter, а следом уход фокуса.
  function save(revive = false) {
    if (writing.current) return
    writing.current = true
    saving.current = write(revive)
      .catch((failure: unknown) => {
        onError(notSaved(failure))
        return 'refused' as const
      })
      .finally(() => {
        writing.current = false
      })
  }

  return (
    <>
      <input
        className="line__main"
        value={text}
        autoFocus
        onChange={(event) => {
          saving.current = null
          setText(event.target.value)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') save()
          if (event.key === 'Escape') onDone()
        }}
        onBlur={() => save()}
      />
      {/* Нажатие на ответ не уводит фокус из поля: иначе оно записалось бы ещё раз, и кнопка пропала. */}
      <div className="line__note" onMouseDown={(event) => event.preventDefault()}>
        <EditedNote result={edited.result} names={names} onRevive={() => save(true)} onClose={edited.close} />
      </div>
    </>
  )
}

/**
 * «Не менять» у поля имени. Поле пишет по уходу фокуса, а нажатие увело бы его
 * раньше, чем сработает кнопка, — и имя записалось бы (Р-100). Поэтому нажатие
 * фокуса не трогает. `relatedTarget` не годится: в Safari кнопка фокуса не берёт.
 */
function KeepNameButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="btn" onMouseDown={(event) => event.preventDefault()} onClick={onClick}>
      Не менять
    </button>
  )
}

// ─── Регулярные (Р-06) ─────────────────────────────────────────

/**
 * Шаблоны того, что повторяется: связь, интернет, страховка, стипендия.
 * Сами они ничего не пишут — запись появляется тапом на «Операциях»
 * или приходит выпиской. Месяц целиком не копируется, и в этом весь смысл.
 */
function Recurrings({ data }: { data: LedgerData }) {
  const [editing, setEditing] = useState<Recurring | null>(null)
  const [adding, setAdding] = useState(false)
  // Какой шаблон ждёт второго нажатия «Точно удалить».
  const [sure, setSure] = useState<string | null>(null)
  const live = data.recurring.filter((each) => !each.deleted).sort((a, b) => a.order - b.order)

  async function remove(id: string) {
    await db.remove('recurring', id)
    // Удалили здесь же — форме этого шаблона спрашивать не о чем (Р-102).
    setEditing((was) => (was?.id === id ? null : was))
  }

  // «Изменить» у того же шаблона форму не закрывает — спрашивать не о чем (Р-97).
  const edit = (record: Recurring) =>
    record.id === editing?.id ? setEditing(record) : closing([FORM.recurring], () => setEditing(record))

  return (
    <Fold
      id="books:recurring"
      title="Регулярные"
      summary={<span className="muted">{count(live.length, ['шаблон', 'шаблона', 'шаблонов'])}</span>}
      folded
    >
      <p className="muted">
        Шаблон помнит, чего ждать каждый месяц, но сам ничего не записывает: на «Операциях» появится
        блок «Регулярные» с кнопкой «Внести». Месяц целиком не копируется — вместе с суммами переезжали
        бы и прошлые ошибки.
      </p>

      <ul className="plain">
        {live.map((each) => (
          <li key={each.id} className="line">
            <div className="line__main">
              <b>{each.name}</b>{' '}
              <span className="muted">
                · {formatMoney(each.expected, findCurrency(data.currencies, each.expected.currency))} ·{' '}
                {each.every.months === 1
                  ? 'каждый месяц'
                  : `раз в ${each.every.months} ${plural(each.every.months, ['месяц', 'месяца', 'месяцев'])}`}
              </span>
              <div className="basis">
                {data.categories.find((one) => one.id === each.categoryId)?.name ?? 'категория удалена'} · с{' '}
                {each.from}
                {each.to && ` по ${each.to}`}
              </div>
            </div>
            <div className="row row--wrap">
              {sure === each.id ? (
                <>
                  <button type="button" className="btn btn--danger" onClick={() => void remove(each.id)}>
                    Точно удалить
                  </button>
                  <button type="button" className="btn" onClick={() => setSure(null)}>
                    Отмена
                  </button>
                </>
              ) : (
                <>
                  <button type="button" className="btn" onClick={() => edit(each)}>
                    Изменить
                  </button>
                  <button type="button" className="btn" onClick={() => setSure(each.id)}>
                    Убрать
                  </button>
                </>
              )}
            </div>
          </li>
        ))}
      </ul>

      {(adding || editing) && (
        <RecurringForm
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
            Завести регулярную
          </button>
        </div>
      )}
    </Fold>
  )
}

/** Чем называть поля шаблона, когда их изменили и в другом окне. */
const RECURRING_NAMES: FieldNames<Recurring> = {
  name: 'название',
  categoryId: 'категория',
  accountId: 'счёт',
  expected: 'сумма',
  every: 'раз в сколько месяцев',
  from: 'с какого месяца',
  to: 'по какой месяц',
}

function RecurringForm({
  data,
  record,
  onDone,
}: {
  data: LedgerData
  record: Recurring | null
  onDone: () => void
}) {
  const accounts = active(data.accounts)
  const categories = active(data.categories)
  const [name, setName] = useState(record?.name ?? '')
  const [categoryId, setCategoryId] = useState(record?.categoryId ?? categories[0]?.id ?? '')
  // Счёт предлагается только новой: у записанной без счёта он молча записался бы сам.
  const [accountId, setAccountId] = useState(record ? (record.accountId ?? '') : (accounts[0]?.id ?? ''))
  const [amount, setAmount] = useState(() => {
    if (!record) return ''
    const currency = findCurrency(data.currencies, record.expected.currency)
    return currency ? String(record.expected.amount / 10 ** currency.decimals) : ''
  })
  const [everyMonths, setEveryMonths] = useState(record?.every.months ?? 1)
  const [from, setFrom] = useState(record?.from ?? monthOf(today()))
  const [to, setTo] = useState(record?.to ?? '')
  const now = { name, categoryId, accountId, amount, everyMonths, from, to }
  const edited = useEdited(FORM.recurring, 'recurring', record, now, onDone)
  const [error, setError] = useState('')
  // Одна запись за раз (Р-60).
  const { busy, once } = useOnce()

  /** Набранное — в шаблон. Записанный без счёта вправе остаться без него: сумма тогда в прежней валюте. */
  function make(typed: typeof now, recurring: readonly Recurring[], was: Recurring | null): Made<Recurring> {
    const account = accounts.find((each) => each.id === typed.accountId)
    const code = account?.currency ?? (was && !was.accountId && !typed.accountId ? was.expected.currency : null)
    if (!code) return { problem: 'не выбран счёт' }
    const currency = findCurrency(data.currencies, code)
    if (!currency) return { problem: `валюты ${code} нет в справочнике` }

    const parsed = parseAmount(typed.amount, currency.decimals)
    if (!parsed) return { problem: 'ожидаемая сумма — положительное число' }

    const draft: RecurringDraft = {
      name: typed.name,
      categoryId: typed.categoryId,
      expected: { amount: parsed.amount, currency: code },
      everyMonths: typed.everyMonths,
      from: typed.from,
    }
    if (account) draft.accountId = account.id
    if (typed.to) draft.to = typed.to
    return recurringToWrite({ ...books, recurring }, draft, was)
  }
  const books = { categories: data.categories, accounts: data.accounts, entries: [] }

  async function submit(revive = false) {
    setError('')
    // Не записалось — форма остаётся с введённым, кнопка снова доступна.
    await once(async () => {
      if (!edited.opened) {
        // Двойник — по шаблонам из базы, а не с экрана (Р-60).
        const made = make(now, await db.getAll('recurring'), null)
        if ('problem' in made) return setError(made.problem)
        await db.put('recurring', made.record)
        return onDone()
      }
      const done = await edited.save(
        {
          make: (typed, was) => make(typed, [], was),
          together: [
            ['expected', 'accountId'],
            ['from', 'to', 'every'],
          ],
          check: (merged, recurring) => recurringRecordProblem({ ...books, recurring }, merged),
        },
        revive,
      )
      if ('problem' in done) setError(done.problem)
    }).catch((failure: unknown) => setError(notSaved(failure)))
  }

  return (
    <div className="form">
      <label className="field">
        Название
        <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Связь" autoFocus />
      </label>

      <label className="field">
        Категория — она же говорит, расход это или доход
        <select value={categoryId} onChange={(event) => setCategoryId(event.target.value)}>
          {categories.map((each) => (
            <option key={each.id} value={each.id}>
              {each.name} · {each.side === 'income' ? 'доход' : 'расход'}
            </option>
          ))}
        </select>
      </label>

      <label className="field">
        Счёт
        <select value={accountId} onChange={(event) => setAccountId(event.target.value)}>
          {record && !record.accountId && <option value="">— не выбран —</option>}
          {accounts.map((each) => (
            <option key={each.id} value={each.id}>
              {each.name} · {each.currency}
            </option>
          ))}
        </select>
      </label>

      <label className="field">
        Сколько ждём
        <input
          value={amount}
          onChange={(event) => setAmount(event.target.value)}
          placeholder="1234,56"
          inputMode="decimal"
        />
      </label>

      <div className="row row--wrap">
        <label className="field">
          Раз в сколько месяцев
          <input
            type="number"
            value={everyMonths}
            onChange={(event) => setEveryMonths(Number(event.target.value))}
            min={1}
          />
        </label>
        <label className="field">
          С какого месяца
          <input value={from} onChange={(event) => setFrom(event.target.value)} placeholder="2026-09" />
        </label>
        <label className="field">
          По какой — если кончается
          <input value={to} onChange={(event) => setTo(event.target.value)} placeholder="2027-06" />
        </label>
      </div>

      {error && <p className="error">{error}</p>}
      <EditedNote result={edited.result} names={RECURRING_NAMES} onRevive={() => void submit(true)} onClose={edited.close} />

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

// ─── Валюты ────────────────────────────────────────────────────────────────

function Currencies({ data }: { data: LedgerData }) {
  const { rows, hold } = useOpenedRows(data.currencies)
  const list = sortedCurrencies(rows)
  const [code, setCode] = useState('')
  const [name, setName] = useState('')
  const [decimals, setDecimals] = useState<number | null>(null)
  const [unitName, setUnitName] = useState('')
  const [perMajor, setPerMajor] = useState('')
  // «Знаков» стоит сразу, а «Сколько её в одном» без единицы спрятано — не набранное.
  useTyped(FORM.currency, differs({}, { code, name, unitName, perMajor: unitName.trim() && perMajor }))
  const [editing, setEditing] = useState<string | null>(null)
  const [error, setError] = useState('')
  // Одна запись за раз (Р-60).
  const { busy, once } = useOnce()

  // Свёрнут ли блок, решается один раз при открытии экрана, а не считается
  // из данных на каждой перерисовке: иначе первая заведённая валюта
  // схлопывает блок под руками, и второй валюты уже не добавить.
  const [foldedAtStart] = useState(list.length > 0)

  // Сколько знаков у валюты, пока человек не сказал иначе: `Intl` знает про
  // фиат и не знает про крипту (Р-12, п. 10) — это подсказка, а не правило.
  const shownDecimals = decimals ?? suggestDecimals(code.trim().toUpperCase())

  async function add() {
    const unit = unitFromPerMajor(shownDecimals, unitName, Number(perMajor.replace(',', '.')))
    if ('problem' in unit) return setError(unit.problem)
    const draft: CurrencyDraft = unit.unit ? { code, name, decimals: shownDecimals, unit: unit.unit } : { code, name, decimals: shownDecimals }
    const problem = currencyDraftProblem(data.currencies, draft)
    if (problem) return setError(problem)
    setError('')
    // Код занят ли — по валютам из базы, а не с экрана (Р-60).
    await once(async () => {
      const made = currencyToWrite(await db.getAll('currencies'), draft)
      if ('problem' in made) return setError(made.problem)
      await db.put('currencies', made.record)
      setCode('')
      setName('')
      setDecimals(null)
      setUnitName('')
      setPerMajor('')
    }).catch((failure: unknown) => setError(notSaved(failure)))
  }

  return (
    <Fold
      id="books:currencies"
      title="Валюты"
      summary={<span className="muted">{list.map((each) => each.code).join(', ') || 'пусто'}</span>}
      folded={foldedAtStart}
    >
      <p className="muted">
        Валюта — запись, а не строка в коде: новая заводится здесь, без обновления приложения. Число знаков
        после запятой менять после первых операций нельзя — суммы уже записаны в этих единицах.
      </p>

      <ul className="plain">
        {list.map((each) =>
          editing === each.id ? (
            <li key={each.id}>
              <CurrencyEdit record={each} hold={hold} onDone={() => setEditing(null)} />
            </li>
          ) : (
            <li key={each.id} className="line">
              <div className="line__main">
                <b>{each.code}</b> <span className="muted">— {each.name}, знаков: {each.decimals}</span>
                {each.unit && (
                  <span className="muted">
                    {' '}
                    · показывается в {each.unit.name}: в одном {each.code} — {perMajorOf(each)}
                  </span>
                )}
              </div>
              <button type="button" className="btn" onClick={() => closing([FORM.currencyEdit], () => setEditing(each.id))}>
                Изменить
              </button>
            </li>
          ),
        )}
      </ul>

      <div className="form">
        <div className="row row--wrap">
          <label className="field">
            Код
            <input value={code} onChange={(event) => setCode(event.target.value)} placeholder="RUB" size={6} />
          </label>
          <label className="field">
            Название
            <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Рубль" />
          </label>
          <label className="field">
            Знаков
            <input
              type="number"
              value={shownDecimals}
              onChange={(event) => setDecimals(Number(event.target.value))}
              min={0}
              max={8}
              size={3}
            />
          </label>
        </div>
        <UnitFields code={code.trim().toUpperCase()} name={unitName} perMajor={perMajor} onName={setUnitName} onPerMajor={setPerMajor} />

        {error && <p className="error">{error}</p>}

        <div className="form__actions">
          <button type="button" className="btn" disabled={busy} onClick={() => void add()}>
            Добавить валюту
          </button>
        </div>
      </div>
    </Fold>
  )
}

/**
 * Единица показа словами человека: «в одном BTC — 1000 mBTC» (Р-04, п. 2).
 * Про минимальные единицы и множитель не спрашиваем: их считает `unitFromPerMajor`.
 */
function UnitFields({
  code,
  name,
  perMajor,
  onName,
  onPerMajor,
}: {
  code: string
  name: string
  perMajor: string
  onName: (value: string) => void
  onPerMajor: (value: string) => void
}) {
  return (
    <div className="row row--wrap">
      <label className="field">
        Показывать в единице, если нужно
        <input value={name} onChange={(event) => onName(event.target.value)} placeholder="mBTC" size={8} />
      </label>
      {name.trim() && (
        <label className="field">
          Сколько её в одном {code || 'единице валюты'}
          <input value={perMajor} onChange={(event) => onPerMajor(event.target.value)} placeholder="1000" inputMode="numeric" size={8} />
        </label>
      )}
    </div>
  )
}

const CURRENCY_NAMES: FieldNames<Currency> = { name: 'название', unit: 'единица показа' }

/**
 * Правка валюты: название и единица показа. Код и число знаков не меняются —
 * на код ссылаются счета, а в числе знаков уже записаны суммы.
 */
function CurrencyEdit({
  record,
  hold,
  onDone,
}: {
  record: Currency
  hold: (record: Currency) => () => void
  onDone: () => void
}) {
  useHold(() => hold(record))
  const [name, setName] = useState(record.name)
  const [unitName, setUnitName] = useState(record.unit?.name ?? '')
  const [perMajor, setPerMajor] = useState(String(perMajorOf(record) ?? ''))
  const now = { name, unitName, perMajor: unitName.trim() && perMajor }
  const edited = useEdited(FORM.currencyEdit, 'currencies', record, now, onDone)
  const [error, setError] = useState('')
  // Одна запись за раз (Р-60).
  const { busy, once } = useOnce()

  // Единица показа — имя вместе с множителем, одним полем записи: порознь их не взять.
  function make(typed: typeof now, was: Currency): Made<Currency> {
    const unit = unitFromPerMajor(was.decimals, typed.unitName, Number(typed.perMajor.replace(',', '.')))
    if ('problem' in unit) return unit
    const { code, decimals } = was
    return { record: updateCurrency(was, { code, name: typed.name, decimals, ...(unit.unit ? { unit: unit.unit } : {}) }) }
  }

  async function save(revive = false) {
    setError('')
    await once(async () => {
      const done = await edited.save({ make, check: (merged, list) => currencyDraftProblem(list, merged, merged.id) }, revive)
      if ('problem' in done) setError(done.problem)
    }).catch((failure: unknown) => setError(notSaved(failure)))
  }

  return (
    <div className="form">
      <p>
        <b>{record.code}</b> <span className="muted">— код и знаков после запятой ({record.decimals}) не меняются</span>
      </p>
      <label className="field">
        Название
        <input value={name} onChange={(event) => setName(event.target.value)} />
      </label>
      <UnitFields code={record.code} name={unitName} perMajor={perMajor} onName={setUnitName} onPerMajor={setPerMajor} />
      {error && <p className="error">{error}</p>}
      <EditedNote result={edited.result} names={CURRENCY_NAMES} onRevive={() => void save(true)} onClose={edited.close} />
      <div className="form__actions">
        <button type="button" className="btn" onClick={onDone}>
          Отмена
        </button>
        <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void save()}>
          Сохранить
        </button>
      </div>
    </div>
  )
}

// ─── Настройки учёта ───────────────────────────────────────────────────────

function LedgerSettings({ data }: { data: LedgerData }) {
  // Записанное здесь — пока экран не перечитал базу: иначе поле на миг показало бы прежнее.
  const [written, setWritten] = useState<Profile | null>(null)
  const current = readProfile(written ? [...data.profile, written] : data.profile)
  const currencies = sortedCurrencies(data.currencies)
  // Поле держит только тронутое; остальное — запись, какой она стала сейчас (Р-100).
  const live = {
    base: current?.baseCurrency ?? '',
    show: current?.showCurrency ?? '',
    goal: goalShown(current?.savingsGoal),
  }
  const [touched, setTouched] = useState<Partial<typeof live>>({})
  const { base, show, goal } = { ...live, ...touched }
  useTyped(FORM.profile, differs(live, { base, show, goal }))
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  // Одна запись за раз (Р-60).
  const { busy, once } = useOnce()
  // То же, что у валют: сохранение не должно закрывать блок на глазах.
  const [foldedAtStart] = useState(current !== null)

  /** Вернули как было — поле снова не тронуто и идёт за записью. */
  function touch(field: keyof typeof live, value: string) {
    setNote('')
    setTouched((was) => {
      const { [field]: _, ...rest } = was
      return value === live[field] ? rest : { ...rest, [field]: value }
    })
  }

  async function save() {
    const percent = touched.goal?.trim() ? Number(touched.goal.replace(',', '.')) : null
    if (percent !== null && !Number.isFinite(percent)) return setError('цель — число процентов: 20')

    const edit: ProfileEdit = {}
    if (touched.base !== undefined) edit.baseCurrency = touched.base
    if (touched.show !== undefined) edit.showCurrency = touched.show
    if (touched.goal !== undefined) edit.savingsGoal = percent === null ? null : percent / 100

    setError('')
    setNote('')
    // Тронутое — поверх записи из базы, а не с экрана (Р-100). Настройки — одна
    // запись (Р-12, п. 9), лишние уходят надгробиями: довод — в `profileWrites`.
    await once(async () => {
      const made = profileToWrite(await db.getAll('profile'), await db.getAll('currencies'), edit)
      if ('problem' in made) return setError(made.problem)
      const [saved] = await db.putMany('profile', made.records)
      if (!saved) return setNote('Ничего не изменено — записывать нечего')
      setWritten(saved)
      // Пока писалось, поле могли тронуть снова — новое остаётся.
      setTouched((was) => Object.fromEntries(Object.entries(was).filter(([field, value]) => touched[field as keyof typeof live] !== value)))

      const extra = made.records.length - 1
      setNote(extra === 0 ? 'Сохранено' : `Сохранено. Лишних записей настроек убрано: ${extra}`)
    }).catch((failure: unknown) => setError(notSaved(failure)))
  }

  return (
    <Fold
      id="books:profile"
      title="Настройки учёта"
      summary={<span className="muted">{current ? `итоги в ${current.baseCurrency}` : 'не заданы'}</span>}
      folded={foldedAtStart}
    >
      <p className="muted">
        Это настройки данных, а не устройства: они уезжают на второй телефон вместе с записями. Токен и
        синхронизация — в <Link to="/settings">«Настройках»</Link>.
      </p>

      {currencies.length === 0 && <p className="error">Сначала заведите валюту.</p>}

      <div className="form">
        <label className="field">
          В какой валюте считать итоги
          <select value={base} onChange={(event) => touch('base', event.target.value)}>
            <option value="">— не выбрана —</option>
            {currencies.map((each) => (
              <option key={each.id} value={each.code}>
                {each.code} — {each.name}
              </option>
            ))}
          </select>
        </label>

        <label className="field">
          Вторая валюта капитала, если нужна
          <select value={show} onChange={(event) => touch('show', event.target.value)}>
            <option value="">— нет —</option>
            {currencies.map((each) => (
              <option key={each.id} value={each.code}>
                {each.code}
              </option>
            ))}
          </select>
        </label>

        <label className="field">
          Сколько хочу откладывать, % дохода
          <input value={goal} onChange={(event) => touch('goal', event.target.value)} placeholder="20" inputMode="decimal" />
        </label>

        {error && <p className="error">{error}</p>}
        {note && <p className="note">{note}</p>}

        <div className="form__actions">
          <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void save()}>
            Сохранить
          </button>
        </div>
      </div>
    </Fold>
  )
}
