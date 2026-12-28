import { describe, expect, it } from 'vitest'
import { config } from '../app/config.ts'
import { SYNCED_STORES } from '../app/model.ts'
import { checkDemo } from '../shared/core/demo.ts'
import { addMonths, monthOf } from '../shared/core/dates.ts'
import { capitalOn } from '../modules/capital/capital.ts'
import { loanState } from '../modules/debts/loans.ts'
import { spendProblem } from '../modules/debts/split.ts'
import { findPriceChanges, findSubscriptions } from '../modules/ledger/found.ts'
import { monthReport } from '../modules/ledger/month.ts'
import { receiptMismatch } from '../modules/receipts/import.ts'
import { checksHeadline, lastChecks, mismatched } from '../summary/account-check.ts'
import { linkNote } from '../summary/links.ts'
import { monthData } from '../summary/month-data.ts'
import { splitOf } from '../summary/receipt-split.ts'
import { ownShares } from '../summary/shares.ts'
import { entriesWithReceipt, sortOut } from '../summary/sort-out.ts'
import { demo } from './demo.ts'

/**
 * Демо-данные (Я-44, Я-45 «FamilyCore»). Сторож ядра `checkDemo`: каждое
 * хранилище получает записи, у записей — поля `Base`, id не повторяются.
 * Новое хранилище без строки в `demo.ts` — красный тест здесь.
 *
 * Сверх сторожа — правила модели, которые держит и демо, и то, что экраны
 * на нём отвечают числом, а не «не внесён» и «нет курса».
 */

const DAY = '2026-10-12'

describe('демо «Злотых»', () => {
  it('полное: записи каждому хранилищу, без изъянов', () => {
    expect(checkDemo(config, DAY)).toEqual([])
  })

  it('в конфиге — та же функция', () => {
    expect(config.demo).toBe(demo)
  })

  it('ни одной записи позже дня входа; учёт — с первого числа три месяца назад', () => {
    const data = demo(DAY)
    expect(data.entries.every((entry) => entry.date !== undefined && entry.date <= DAY)).toBe(true)
    expect(data.balances.every((balance) => balance.date <= DAY)).toBe(true)
    const first = data.entries.map((entry) => entry.date ?? '').sort()[0]
    expect(first).toBe(`${addMonths(monthOf(DAY), -3)}-01`)
  })

  it('суммы — целые, положительные, с кодом валюты из справочника (Р-04)', () => {
    const data = demo(DAY)
    const codes = new Set(data.currencies.map((each) => each.code))
    const moneys = [
      ...data.entries.map((entry) => entry.money),
      ...data.loans.map((loan) => loan.money),
      ...data.repayments.map((repayment) => repayment.money),
      ...data.recurring.map((each) => each.expected),
    ]
    for (const money of moneys) {
      expect(Number.isInteger(money.amount) && money.amount > 0).toBe(true)
      expect(codes.has(money.currency)).toBe(true)
    }
    for (const amount of [...data.roomSpends.map((each) => each.amount), ...data.roomTransfers.map((each) => each.amount)]) {
      expect(Number.isInteger(amount)).toBe(true)
    }
  })

  it('настройки учёта — одна запись, «я» — один человек', () => {
    const data = demo(DAY)
    expect(data.profile).toHaveLength(1)
    expect(data.people.filter((person) => person.self)).toHaveLength(1)
  })

  it('ссылки — на записи того же демо', () => {
    const data = demo(DAY)
    const ids = (list: readonly { id: string }[]) => new Set(list.map((each) => each.id))
    const accounts = ids(data.accounts)
    const categories = ids(data.categories)
    const people = ids(data.people)
    const events = ids(data.roomEvents)
    for (const entry of data.entries) {
      expect(accounts.has(entry.accountId)).toBe(true)
      if (entry.toAccountId) expect(accounts.has(entry.toAccountId)).toBe(true)
      if (entry.categoryId) expect(categories.has(entry.categoryId)).toBe(true)
      if (entry.recurringId) expect(ids(data.recurring).has(entry.recurringId)).toBe(true)
    }
    for (const balance of data.balances) expect(accounts.has(balance.accountId)).toBe(true)
    for (const repayment of data.repayments) expect(ids(data.loans).has(repayment.loanId)).toBe(true)
    for (const spend of data.roomSpends) {
      expect(events.has(spend.eventId)).toBe(true)
      expect(people.has(spend.payerId)).toBe(true)
    }
    for (const transfer of data.roomTransfers) {
      expect(ids(data.rooms).has(transfer.roomId)).toBe(true)
      expect(people.has(transfer.fromId) && people.has(transfer.toId)).toBe(true)
    }
  })

  it('«Месяц» дня входа считает отложенное: доход внесён, курса хватает', () => {
    const data = demo(DAY)
    const report = monthReport(
      monthData({
        entries: data.entries,
        currencies: data.currencies,
        rates: data.rates,
        base: 'RUB',
        debts: data,
        receipts: data.receipts,
        specials: data.specials,
        notes: data.notes,
      }),
      monthOf(DAY),
      DAY,
      null,
    )
    expect(report.savedProblem).toBeNull()
    expect(report.income.entries).toBeGreaterThan(0)
    expect(report.savingsRate).not.toBeNull()
    expect([...report.income.missing, ...report.expense.missing]).toEqual([])
  })

  it('«Капитал» на каждый снимок — без позиций без курса и без счетов без снимка', () => {
    const data = demo(DAY)
    for (const date of new Set(data.balances.map((balance) => balance.date))) {
      const capital = capitalOn({ ...data, base: 'RUB' }, date)
      expect(capital.missing).toEqual([])
      expect(capital.without).toEqual([])
    }
  })

  it('сверка с записями: не сошлись одни наличные, банк сходится (Р-79)', () => {
    for (const day of [DAY, '2026-09-25', '2026-12-01', '2027-03-31']) {
      const data = demo(day)
      const list = lastChecks(data)
      const nameOf = (each: (typeof list)[number]) => each.account.name
      expect(list.filter(mismatched).map(nameOf), day).toEqual(['Наличные'])
      const bank = list.find((each) => each.account.name === 'Северный банк')
      expect(bank?.answer, day).toMatchObject({ kind: 'counted', difference: 0 })
      expect(checksHeadline(list)).toBe('не сошлось: 1')
      expect(data.balances.every((each) => each.amount > 0)).toBe(true)
    }
  })

  it('чеки: сумма строк — итог, операция живая, с тем же счётом и суммой (Р-63)', () => {
    for (const day of [DAY, '2026-12-01']) {
      const data = demo(day)
      expect(data.receipts.length).toBeGreaterThanOrEqual(3)
      for (const receipt of data.receipts) {
        expect(receiptMismatch(receipt)).toBeNull()
        for (const line of receipt.lines) expect(Number.isInteger(line.sum) && line.sum > 0).toBe(true)
        const entry = data.entries.find((each) => each.id === receipt.entryId)
        expect(entry?.deleted).toBeFalsy()
        expect(entry?.kind).toBe('expense')
        expect(entry?.accountId).toBe(receipt.accountId)
        expect(entry?.money).toEqual(receipt.total)
        expect(entry?.date).toBe(receipt.date)
        const goods = new Set(data.goodsCategories.map((each) => each.id))
        for (const line of receipt.lines) if (line.goodsCategoryId) expect(goods.has(line.goodsCategoryId)).toBe(true)
      }
      // Два месяца, две сети; молоко в одной сети — по разной цене.
      expect(new Set(data.receipts.map((each) => each.date.slice(0, 7))).size).toBe(2)
      expect(new Set(data.receipts.flatMap((each) => each.chain ?? [])).size).toBe(2)
      const milk = data.receipts
        .filter((each) => each.chain === 'Ромашка')
        .map((each) => each.lines.find((line) => line.product === 'Молоко')?.price)
      expect(new Set(milk).size).toBe(2)
    }
  })

  it('чек кафе разделён на троих: доли в комнате — те, что по отметкам (Р-68)', () => {
    for (const day of [DAY, '2026-12-01']) {
      const data = demo(day)
      const splits = data.receipts.flatMap((receipt) => {
        const split = splitOf(receipt, data)
        return split ? [split] : []
      })
      expect(splits).toHaveLength(1)
      expect(splits[0]).toMatchObject({ changed: false, closed: null, room: { name: 'Боря, Вера' } })
      expect(splits[0]?.spend.split).toHaveLength(3)
      expect(splits[0]?.mine).toBeGreaterThan(0)
      expect(splits[0] && spendProblem(splits[0].spend)).toBeNull()

      // Операция чека входит в расход своей долей, без `refs` (Р-69).
      const cafe = data.entries.find((each) => each.id === data.receipts.find((one) => splitOf(one, data))?.entryId)
      if (!cafe) throw new Error('в демо нет операции разделённого чека')
      expect(cafe.refs).toBeUndefined()
      const { amounts } = ownShares(data.entries, data, data.receipts)
      expect([...amounts]).toEqual([[cafe.id, { amount: splits[0]?.mine, currency: 'RUB' }]])
      expect(linkNote(cafe, data, data.currencies, data.receipts)).toMatch(/^своя доля .+ · по чеку$/)
    }
  })

  it('«Разобрать»: две группы, у одной категория уже подсказана (Р-81)', () => {
    for (const day of [DAY, '2026-12-01', '2027-03-31']) {
      const data = demo(day)
      const { groups, loose, transfers, count } = sortOut({ ...data, base: 'RUB', day })
      expect(groups.map((each) => [each.name, each.entries.length, each.known?.name]), day).toEqual([
        ['ИП МАСТЕРОВ', 3, undefined],
        ['АПТЕКА ПОДОРОЖНИК', 2, 'Здоровье'],
      ])
      expect([loose.length, transfers.length, count]).toEqual([0, 0, 5])
    }
  })

  it('«Нашёл сам»: одна подписка и одно подорожание, в какой бы день ни вошли (Р-82)', () => {
    for (const day of [DAY, '2026-09-25', '2026-12-01', '2026-12-10', '2027-03-31']) {
      const data = demo(day)
      const found = findSubscriptions({ ...data, withReceipt: entriesWithReceipt(data.receipts) }, day)
      expect(found.map((each) => [each.name, each.money.amount, each.twin]), day).toEqual([['ЗВУКОТЕКА', 29900, null]])
      const prices = findPriceChanges(data, day)
      expect(prices.map((each) => [each.recurring.name, each.was.amount, each.now.amount]), day).toEqual([['Связь', 65000, 72000]])
    }
  })

  it('счёт «Наличные» — с пометкой «Выписок не будет» (Р-63, Р-73)', () => {
    expect(demo(DAY).accounts.find((each) => each.name === 'Наличные')?.cash).toBe(true)
  })

  it('разовый долг возвращён частью', () => {
    const data = demo(DAY)
    const loan = data.loans[0]
    if (!loan) throw new Error('в демо нет долга')
    const { left } = loanState(loan, data.repayments)
    expect(left).toBeGreaterThan(0)
    expect(left).toBeLessThan(loan.money.amount)
  })

  it('другой день — другие даты: демо не стареет, в том числе первого числа', () => {
    for (const later of ['2026-12-01', '2027-03-31']) {
      expect(checkDemo(config, later)).toEqual([])
      expect(demo(later).balances.some((balance) => balance.date === later)).toBe(true)
    }
    expect(Object.keys(demo(DAY)).sort()).toEqual([...SYNCED_STORES].sort())
  })
})
