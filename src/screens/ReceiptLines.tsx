import { useState } from 'react'
import { db } from '../app/core.ts'
import type { Currency, Entry, GoodsCategory, Receipt, ReceiptLine } from '../app/model.ts'
import type { DebtsData } from '../modules/debts/summary.ts'
import { findCurrency, formatMoney } from '../modules/money/money.ts'
import { mismatchText, receiptMismatch } from '../modules/receipts/import.ts'
import { formatDate, nowIso } from '../shared/core/dates.ts'
import { sameText } from '../shared/core/importing.ts'
import { notSaved, useOnce } from '../shared/ui/once.ts'
import { quantityText, unlinkToWrite } from '../summary/receipt-links.ts'
import { ReceiptSplit } from './ReceiptSplit.tsx'

/** Как строка названа на экране; напечатанное на чеке — строкой ниже, если оно другое (Р-105). */
const lineName = (line: ReceiptLine) => (line.discount ? 'Скидка на чек' : (line.product ?? line.text))

/**
 * Строки чека (Р-63, п. 7): что куплено, сколько и почём, — под операцией
 * в «Операциях» и у траты в комнате, если за чек платил другой (Р-71).
 * Чек деньги не считает — сумма операции остаётся банковской, расхождение
 * строк с итогом называется. «Отвязать» — только у чека с операцией
 * и трогает только чек.
 */
export function ReceiptLines({
  receipt,
  entry,
  debts,
  goods,
  currencies,
}: {
  receipt: Receipt
  /** Операция чека; в комнате — null. */
  entry: Entry | null
  debts: DebtsData
  goods: readonly GoodsCategory[]
  currencies: readonly Currency[]
}) {
  const [splitting, setSplitting] = useState(false)
  const [error, setError] = useState('')
  const { busy, once } = useOnce()
  const currency = findCurrency(currencies, receipt.total.currency)
  const show = (amount: number) => formatMoney({ amount, currency: receipt.total.currency }, currency)
  const goodsName = (id: string | undefined) => goods.find((each) => each.id === id)?.name
  const mismatch = receiptMismatch(receipt)

  async function unlink() {
    // Свежий чек из базы, а не с экрана: второй тап не пишет второй раз (Р-60).
    await once(async () => {
      const made = unlinkToWrite(await db.get('receipts', receipt.id), nowIso())
      if ('problem' in made) return setError(made.problem)
      setError('')
      await db.put('receipts', made.receipt)
    }).catch((failure: unknown) => setError(notSaved(failure)))
  }

  const split = (
    <ReceiptSplit
      receipt={receipt}
      entry={entry}
      debts={debts}
      currencies={currencies}
      open={splitting}
      onOpen={setSplitting}
    />
  )
  // Строки чека форма деления показывает сама — с отметками (Р-68).
  if (splitting) return split

  return (
    <div className="block">
      <ul className="plain">
        {receipt.lines.map((line, at) => (
          <li key={at} className="line">
            <div className="line__main">
              <bdi>{lineName(line)}</bdi>
              {!sameText(lineName(line), line.text) && (
                <div className="basis">
                  <bdi>{line.text}</bdi>
                </div>
              )}
              {!line.discount && (
                <div className="basis">
                  {quantityText(line)}
                  {goodsName(line.goodsCategoryId) && ` · ${goodsName(line.goodsCategoryId)}`}
                </div>
              )}
            </div>
            <div>{line.discount ? `−${show(line.sum)}` : show(line.sum)}</div>
          </li>
        ))}
        <li className="line">
          <div className="line__main">
            <b>Итог</b>
          </div>
          <div>
            <b>{show(receipt.total.amount)}</b>
          </div>
        </li>
      </ul>
      {mismatch && <p className="error">{mismatchText(mismatch, currency)}</p>}
      <p className="basis">
        {/* Чек на иврите пишется справа налево: без изоляции он переставил бы дату и время. */}
        <bdi>{receipt.shop}</bdi>
        {receipt.address && (
          <>
            , <bdi>{receipt.address}</bdi>
          </>
        )}{' '}
        · {formatDate(receipt.date)}
        {receipt.time && ` ${receipt.time}`}
      </p>
      {split}
      {error && <p className="error">{error}</p>}
      {entry && (
        <div className="row">
          <button type="button" className="btn" disabled={busy} onClick={() => void unlink()}>
            Отвязать
          </button>
        </div>
      )}
    </div>
  )
}
