import { useEffect, useMemo, useState } from 'react'
import { db } from '../app/core.ts'
import type { Entry, Money, Receipt, SpecialPeriod } from '../app/model.ts'
import {
  findPriceChanges,
  findSubscriptions,
  hidePrice,
  readFoundMemory,
  refuseSubscription,
  takePrice,
  takeSubscription,
  type FoundMemory,
  type PriceChange,
  type Subscription,
} from '../modules/ledger/found.ts'
import type { LedgerData } from '../modules/ledger/useLedger.ts'
import { findCurrency, formatMoney } from '../modules/money/money.ts'
import { formatDateLong, plural, today } from '../shared/core/dates.ts'
import { Fold } from '../shared/ui/Fold.tsx'
import { differs } from '../shared/ui/leave.ts'
import { notSaved, useOnce } from '../shared/ui/once.ts'
import { entriesWithReceipt } from '../summary/sort-out.ts'
import { FORM, useTyped } from './typed.ts'

/** Сколько строк показать сразу: блок стоит над операциями месяца и не должен их отодвигать. */
const SHOWN = 3

/** «сентября 2025» — после «с». */
const monthAfterSince = (month: string) => formatDateLong(`${month}-01`).split(' ').slice(1).join(' ')

/** «с сентября», а в другом году — «с сентября 2025». */
function sinceMonth(month: string, day: string): string {
  const [name = '', year = ''] = monthAfterSince(month).split(' ')
  return year === day.slice(0, 4) ? name : `${name} ${year}`
}

/**
 * «Нашёл сам» (Р-82) — блок «Операций»: похожее на подписку и регулярные,
 * у которых изменилась цена. Правила — `modules/ledger/found.ts`; здесь выбор
 * и запись. Сказать нечего — блока нет. Цена — первой: таких строк единицы,
 * и под длинным списком подписок их не увидели бы.
 */
export function Found({
  ledger,
  entries,
  specials,
  receipts,
}: {
  ledger: LedgerData
  entries: readonly Entry[]
  specials: readonly SpecialPeriod[]
  receipts: readonly Receipt[]
}) {
  // Пока память не прочитана, блока нет: отклонённое мелькнуло бы снова.
  const [memory, setMemory] = useState<FoundMemory | null>(null)
  const [all, setAll] = useState(false)
  const [unread, setUnread] = useState('')
  /** Отказ — у той строки, где нажали. */
  const [failed, setFailed] = useState<{ row: string; text: string } | null>(null)
  const { busy, once } = useOnce()
  const day = today()

  useEffect(() => {
    let alive = true
    readFoundMemory(db.settings).then(
      (read) => alive && setMemory(read),
      (failure: unknown) => alive && setUnread(`отказы не прочитались: ${String(failure)}`),
    )
    return () => {
      alive = false
    }
  }, [])

  const found = useMemo(() => {
    if (!memory) return { prices: [], subscriptions: [] }
    const data = { ...ledger, entries, specials, withReceipt: entriesWithReceipt(receipts) }
    return {
      prices: findPriceChanges(data, day, memory.seen),
      subscriptions: findSubscriptions(data, day, memory.refused),
    }
  }, [ledger, entries, specials, receipts, memory, day])

  const count = found.prices.length + found.subscriptions.length
  if (count === 0) return unread ? <p className="error">{unread}</p> : null

  const priceRow = (one: PriceChange) => `price-${one.recurring.id}`
  const subscriptionRow = (one: Subscription) => `subscription-${one.key}`
  const errorIn = (row: string) => (failed?.row === row ? failed.text : '')

  /** Одна запись за раз; отказ и сбой — в той же строке. */
  const act = (row: string, write: () => Promise<string | void>) =>
    void once(async () => {
      setFailed(null)
      const problem = await write()
      if (problem) setFailed({ row, text: problem })
    }).catch((failure: unknown) => setFailed({ row, text: notSaved(failure) }))

  // Что записать — по базе, а не с экрана: второй тап приходит раньше перерисовки (Р-60).
  const take = (one: Subscription, name: string) =>
    act(subscriptionRow(one), async () => {
      const [fresh, recurring, categories, accounts, periods, checks] = await Promise.all([
        db.getAll('entries'),
        db.getAll('recurring'),
        db.getAll('categories'),
        db.getAll('accounts'),
        db.getAll('specials'),
        db.getAll('receipts'),
      ])
      const data = { entries: fresh, recurring, categories, accounts, specials: periods, withReceipt: entriesWithReceipt(checks) }
      const made = takeSubscription(data, day, one.key, name)
      if (!made) return
      if ('problem' in made) return made.problem
      // Два хранилища одной транзакцией база не пишет: сначала шаблон, потом отметки.
      if (made.record) await db.put('recurring', made.record)
      await db.putMany('entries', made.entries)
    })

  const update = (one: PriceChange) =>
    act(priceRow(one), async () => {
      const [fresh, recurring, categories] = await Promise.all([
        db.getAll('entries'),
        db.getAll('recurring'),
        db.getAll('categories'),
      ])
      const next = takePrice({ entries: fresh, recurring, categories }, day, one)
      if (next) await db.put('recurring', next)
    })

  const refuse = (one: Subscription) =>
    act(subscriptionRow(one), async () => setMemory(await refuseSubscription(db.settings, one.key)))
  const hide = (one: PriceChange) => act(priceRow(one), async () => setMemory(await hidePrice(db.settings, one)))

  const rows = [
    ...found.prices.map((one) => (
      <PriceRow
        key={priceRow(one)}
        one={one}
        ledger={ledger}
        busy={busy}
        error={errorIn(priceRow(one))}
        onUpdate={() => update(one)}
        onHide={() => hide(one)}
      />
    )),
    ...found.subscriptions.map((one) => (
      <SubscriptionRow
        key={subscriptionRow(one)}
        one={one}
        ledger={ledger}
        day={day}
        busy={busy}
        error={errorIn(subscriptionRow(one))}
        onTake={(name) => take(one, name)}
        onRefuse={() => refuse(one)}
      />
    )),
  ]

  return (
    <Fold id="entries:found" title="Нашёл сам" summary={<span className="muted">{count}</span>}>
      <ul className="plain">{all ? rows : rows.slice(0, SHOWN)}</ul>
      {!all && count > SHOWN && (
        <div className="row">
          <button type="button" className="btn" onClick={() => setAll(true)}>
            Ещё {count - SHOWN}
          </button>
        </div>
      )}
    </Fold>
  )
}

function Failed({ text }: { text: string }) {
  return text ? (
    <p className="error" role="alert">
      {text}
    </p>
  ) : null
}

const moneyText = (ledger: LedgerData, money: Money) => formatMoney(money, findCurrency(ledger.currencies, money.currency))

const nameOf = (list: readonly { id: string; name: string; deleted?: boolean }[], id: string | null) =>
  list.find((each) => each.id === id && !each.deleted)?.name

/** «Похоже на подписку»: завести регулярную — или отметить операции той, что уже есть. */
function SubscriptionRow({
  one,
  ledger,
  day,
  busy,
  error,
  onTake,
  onRefuse,
}: {
  one: Subscription
  ledger: LedgerData
  day: string
  busy: boolean
  error: string
  onTake: (name: string) => void
  onRefuse: () => void
}) {
  const [name, setName] = useState(one.name)
  // Регулярная уже есть — поля имени нет, и терять нечего.
  useTyped(FORM.subscription, !one.twin && differs(one.name, name))
  const times = one.charges.length
  const account = nameOf(ledger.accounts, one.accountId)
  const category = nameOf(ledger.categories, one.categoryId)

  return (
    <li className="line sort-item">
      <div className="line__main">
        <b>{one.name}</b> — {moneyText(ledger, one.money)} каждый месяц, {times}&nbsp;{plural(times, ['раз', 'раза', 'раз'])} с{' '}
        {sinceMonth(one.charges[0]?.month ?? day.slice(0, 7), day)}
        <div className="muted">
          {one.twin
            ? `Регулярная «${one.twin.name}» уже есть, но эти операции с ней не связаны`
            : ['Похоже на подписку', category ?? 'категории нет', account].filter(Boolean).join(' · ')}
        </div>
      </div>
      <div className="sort-actions">
        {!one.twin && (
          <label className="field">
            Название регулярной
            <input value={name} onChange={(event) => setName(event.target.value)} />
          </label>
        )}
        <Failed text={error} />
        <div className="row row--wrap">
          <button type="button" className="btn btn--primary" disabled={busy} onClick={() => onTake(name)}>
            {one.twin ? 'Отметить' : 'Завести'}
          </button>
          <button type="button" className="btn" disabled={busy} onClick={onRefuse}>
            Не подписка
          </button>
        </div>
      </div>
    </li>
  )
}

/** «Подорожала» — или подешевела: было, стало и сколько это в год. */
function PriceRow({
  one,
  ledger,
  busy,
  error,
  onUpdate,
  onHide,
}: {
  one: PriceChange
  ledger: LedgerData
  busy: boolean
  error: string
  onUpdate: () => void
  onHide: () => void
}) {
  const more = one.now.amount > one.was.amount
  return (
    <li className="line sort-item">
      <div className="line__main">
        <b>{one.recurring.name}</b>: было {moneyText(ledger, one.was)}, стало {!more && 'меньше — '}
        {moneyText(ledger, one.now)} — на {moneyText(ledger, one.perYear)} в год {more ? 'больше' : 'меньше'}
        <div className="muted">
          {more ? 'Подорожала' : 'Подешевела'} · с {monthAfterSince(one.month)}, до этого —{' '}
          {moneyText(ledger, one.before)}
        </div>
      </div>
      <div className="sort-actions">
        <Failed text={error} />
        <div className="row row--wrap">
          <button type="button" className="btn btn--primary" disabled={busy} onClick={onUpdate}>
            Обновить сумму
          </button>
          <button type="button" className="btn" disabled={busy} onClick={onHide}>
            Понятно
          </button>
        </div>
      </div>
    </li>
  )
}
