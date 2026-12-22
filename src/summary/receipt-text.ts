/**
 * Разделённый чек текстом для друзей (Р-71): кто что взял и сколько должен.
 *
 * Как `roomText` долгов, — снимок, который читают без приложения: магазин,
 * дата, итог, кто платил, у каждого — сумма и его строки, в конце — кто кому
 * за этот чек. Своё имя — то, что в «Долгах». Счетов, категорий и остальной
 * комнаты в тексте нет: они друзьям ни к чему.
 *
 * Суммы — доли траты (главнее она, Р-68), строки — отметки чека. Доли
 * поправили в комнате — отметки им не соответствуют, и строк в тексте нет.
 */

import type { Currency, Person, Receipt, ReceiptLine } from '../app/model.ts'
import { nameOf } from '../modules/debts/records.ts'
import { sharesOf } from '../modules/debts/split.ts'
import { formatMoney } from '../modules/money/money.ts'
import { receiptTitle } from './receipt-links.ts'
import { marksOf, splitExtra, type ReceiptSplit } from './receipt-split.ts'

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b)
}

/** Сколько штук в строке; у весовой и дробной штук нет — null. */
const piecesOf = (line: ReceiptLine): number | null =>
  line.unit === 'pcs' && Number.isInteger(line.qty) && line.qty > 0 ? line.qty : null

const titleOf = (line: ReceiptLine, pieces: number | null): string => {
  const name = line.product ?? line.text
  return pieces !== null && pieces > 1 ? `${name} ×${pieces}` : name
}

/**
 * Что человек взял со строки: «Пиво ×2», «Стейк», «1/3 от «Закуски»».
 * Вышло целое число штук — штуками, иначе долей от строки.
 */
function takenText(line: ReceiptLine, parts: number, all: number): string {
  const pieces = piecesOf(line)
  if (parts === all) return titleOf(line, pieces)
  if (pieces !== null && (pieces * parts) % all === 0) return titleOf(line, (pieces * parts) / all)
  const common = gcd(parts, all)
  return `${parts / common}/${all / common} от «${titleOf(line, pieces)}»`
}

/** Строки поимённо и строки без отметок — на всех. */
function takenBy(receipt: Receipt, personIds: readonly string[]): { own: Map<string, string[]>; common: string[] } {
  const own = new Map<string, string[]>(personIds.map((id) => [id, []]))
  const common: string[] = []
  const marks = marksOf(receipt.lines, personIds)
  receipt.lines.forEach((line, at) => {
    if (line.discount) return
    const who = marks[at] ?? []
    if (who.length === 0) {
      common.push(titleOf(line, piecesOf(line)))
      return
    }
    const all = who.reduce((sum, each) => sum + (each.parts ?? 1), 0)
    for (const each of who) own.get(each.personId)?.push(takenText(line, each.parts ?? 1, all))
  })
  return { own, common }
}

export type ReceiptText = {
  receipt: Receipt
  split: Pick<ReceiptSplit, 'spend' | 'room' | 'changed'>
  people: readonly Person[]
  currency: Currency | null
}

/** Текст по одному чеку, готовый к отправке. */
export function receiptText({ receipt, split, people, currency }: ReceiptText): string {
  const { spend } = split
  const money = (amount: number) => formatMoney({ amount, currency: split.room.currency }, currency)
  const signed = (amount: number) => `${amount < 0 ? '−' : '+'}${money(Math.abs(amount))}`
  const shares = [...sharesOf(spend)]
  const taken = split.changed
    ? null
    : takenBy(
        receipt,
        shares.map(([personId]) => personId),
      )

  const lines = [`${receiptTitle(receipt)} — ${money(spend.amount)}`, `Кто платил: ${nameOf(people, spend.payerId)}`, '']
  for (const [personId, share] of shares) {
    const own = taken?.own.get(personId) ?? []
    lines.push(`${nameOf(people, personId)} — ${money(share)}${own.length > 0 ? `: ${own.join(', ')}` : ''}`)
  }

  if (taken) {
    if (taken.common.length > 0) lines.push(`На всех поровну: ${taken.common.join(', ')}`)
    const discount = receipt.lines.reduce((sum, line) => sum + (line.discount ? line.sum : 0), 0)
    const extra = splitExtra(receipt)
    const rest: string[] = []
    if (discount > 0) rest.push(`скидка ${signed(-discount)}`)
    if (extra !== 0) rest.push(`${extra > 0 ? 'обслуживание' : 'разница с итогом'} ${signed(extra)}`)
    if (rest.length > 0) lines.push(`По доле съеденного: ${rest.join(', ')}`)
  }

  const owed = shares.filter(([personId, share]) => personId !== spend.payerId && share > 0)
  lines.push('', owed.length > 0 ? 'За этот чек:' : 'За этот чек никто никому не должен.')
  for (const [personId, share] of owed) {
    lines.push(`${nameOf(people, personId)} → ${nameOf(people, spend.payerId)}: ${money(share)}`)
  }
  return `${lines.join('\n')}\n`
}
