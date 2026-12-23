import { useState } from 'react'
import { Link } from 'react-router-dom'
import { db } from '../app/core.ts'
import type { Receipt } from '../app/model.ts'
import { RECEIPT_FORMS } from '../modules/receipts/import.ts'
import { nowIso, plural } from '../shared/core/dates.ts'
import { ulid } from '../shared/core/id.ts'
import { notSaved, useOnce } from '../shared/ui/once.ts'
import {
  unlinkedReceipts,
  waitingToWrite,
  withoutGoneEntries,
  type WaitingToWrite,
} from '../summary/receipt-links.ts'
import { paidByOthers } from '../summary/receipt-split.ts'
import { freshDebts } from './ReceiptSplit.tsx'

/** Чеки счёта, которые ждали операцию, когда ему поставили «Выписок не будет» (Р-73). */
export type WaitingOffer = {
  account: { id: string; name: string }
  /** Кого предложили: пишутся ровно они, а не всё, что приехало потом. */
  ids: string[]
  /** Что записалось бы сейчас — для числа на кнопке и названных заранее пропусков. */
  plan: WaitingToWrite
}

/**
 * Что записать чекам, которых выберут из ждущих, — по свежему чтению базы
 * (Р-60). Операции — с надгробиями: по ним видно, чью операцию удалили.
 */
async function planOf(pick: (waiting: Receipt[]) => string[]) {
  const [receipts, entries, accounts, currencies, categories, debts] = await Promise.all([
    db.getAll('receipts'),
    db.getAll('entries', { includeDeleted: true }),
    db.getAll('accounts'),
    db.getAll('currencies'),
    db.getAll('categories'),
    freshDebts(),
  ])
  const others = paidByOthers(debts)
  const ids = pick(unlinkedReceipts(withoutGoneEntries(receipts, entries), others))
  const plan = waitingToWrite(ids, receipts, { accounts, currencies, categories, entries }, others, ulid, nowIso())
  return { ids, plan }
}

/** Предложение для счёта — или null: по нему никто не ждёт. */
export async function waitingOffer(account: { id: string; name: string }): Promise<WaitingOffer | null> {
  const { ids, plan } = await planOf((waiting) =>
    waiting.filter((each) => each.accountId === account.id).map((each) => each.id),
  )
  return ids.length === 0 ? null : { account, ids, plan }
}

/**
 * «По этому счёту ждут операции 3 чека — создать сразу?» Само ничего не
 * пишет: пометка — про будущие чеки, а прежние человек решает отдельно.
 */
export function WaitingReceipts({ offer, onDone }: { offer: WaitingOffer; onDone: () => void }) {
  const [written, setWritten] = useState<WaitingToWrite | null>(null)
  const [error, setError] = useState('')
  const { busy, once } = useOnce()
  const waiting = offer.ids.length
  const count = offer.plan.entries.length

  async function create() {
    setError('')
    await once(async () => {
      const { plan } = await planOf(() => offer.ids)
      // Сначала операции, потом чеки: оборвётся посередине — чек ждёт,
      // а его операцию правило найдёт и вторую не заведёт.
      if (plan.entries.length > 0) {
        await db.putMany('entries', plan.entries)
        await db.putMany('receipts', plan.receipts)
      }
      setWritten(plan)
    }).catch((failure: unknown) => setError(notSaved(failure)))
  }

  if (written) {
    return (
      <div className="form">
        <b>{offer.account.name}</b>
        <p className="note">
          {written.entries.length > 0 ? (
            <>
              Создано операций: {written.entries.length} — они в <Link to="/entries">«Операциях»</Link>.
            </>
          ) : (
            'Ни одной операции не создано.'
          )}
        </p>
        <Skipped list={written.skipped} />
        <div className="row row--wrap">
          <button type="button" className="btn" onClick={onDone}>
            Понятно
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="form">
      <b>{offer.account.name}</b>
      <p>
        По этому счёту {plural(waiting, ['ждёт', 'ждут', 'ждут'])} операции {waiting} {plural(waiting, RECEIPT_FORMS)} —{' '}
        {count > 0 ? 'создать сразу?' : 'создать сразу нельзя.'}
      </p>
      <Skipped list={offer.plan.skipped} />
      {error && <p className="error">{error}</p>}
      <div className="row row--wrap">
        {count > 0 && (
          <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void create()}>
            Создать {count} {plural(count, ['операцию', 'операции', 'операций'])}
          </button>
        )}
        <button type="button" className="btn" disabled={busy} onClick={onDone}>
          {count > 0 ? 'Не сейчас' : 'Понятно'}
        </button>
      </div>
    </div>
  )
}

/** Чеки, которым операция не создаётся, — каждый с причиной. */
function Skipped({ list }: { list: WaitingToWrite['skipped'] }) {
  if (list.length === 0) return null
  return (
    <>
      <p className="basis">
        без операции {plural(list.length, ['остаётся', 'остаются', 'остаются'])} {list.length}{' '}
        {plural(list.length, RECEIPT_FORMS)}:
      </p>
      <ul className="plain">
        {list.map((each, index) => (
          <li key={index} className="basis">
            {each.title}: {each.reason}
          </li>
        ))}
      </ul>
    </>
  )
}
