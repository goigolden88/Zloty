import { describe, expect, it } from 'vitest'
import {
  BROKEN_LINK,
  LINK_LIMIT,
  RECEIPT_ROUTE,
  decodeReceiptLink,
  encodeReceiptLink,
  receiptLink,
  receiptLinkRecipe,
} from './link.ts'

/** Примеры выдуманные: ни магазинов, ни сумм из настоящих чеков. */

const ADDRESS = 'https://example.org/Zloty/'

function file(lines: number): string {
  const goods = ['Молочное и яйца', 'Овощи и фрукты', 'Хлеб и выпечка', 'Бакалея', 'Напитки']
  return JSON.stringify(
    {
      format: 'zloty-import',
      version: 1,
      receipts: [
        {
          shop: 'ООО «Ромашка-Ритейл», магазин 12',
          chain: 'Ромашка',
          address: 'ул. Садовая, 5',
          date: '2026-09-14',
          time: '18:42',
          account: 'Наличные',
          total: lines * 100,
          category: 'Продукты',
          fiscal: { fn: '7380000000000001', fd: '12345', fp: '1234567890' },
          lines: Array.from({ length: lines }, (_, at) => ({
            text: `ТОВАР ВЫДУМАННЫЙ №${at + 1} ${(at * 37) % 1000}Г`,
            product: `Товар ${at + 1}`,
            qty: 1 + (at % 3),
            unit: at % 4 === 0 ? 'кг' : 'шт',
            price: 100 / (1 + (at % 3)),
            sum: 100,
            goods: goods[at % goods.length],
          })),
        },
      ],
    },
    null,
    2,
  )
}

describe('ссылка на чек', () => {
  it('туда и обратно — тот же текст, с кириллицей', async () => {
    const text = file(3)
    const data = await encodeReceiptLink(text)
    expect(data).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(await decodeReceiptLink(data)).toBe(text)
  })

  it('данные, сжатые как в Python, разбираются', async () => {
    // Python: base64.urlsafe_b64encode(zlib.compress(json.dumps(f, ensure_ascii=False)
    // .encode('utf-8'), 0)).decode().rstrip('=') — тот же формат zlib, что у
    // `zlib.compress` без уровня, только без сжатия: строку можно проверить глазами.
    const python =
      'eAEB7QAS_3siZm9ybWF0IjogInpsb3R5LWltcG9ydCIsICJ2ZXJzaW9uIjogMSwgInJlY2VpcHRzIjogW3sic2hvcCI6ICLQm9Cw0LLQutCwIMKr0KDQvtC80LDRiNC60LDCuyIsICJkYXRlIjogIjIwMjYtMDktMTQiLCAiYWNjb3VudCI6ICLQndCw0LvQuNGH0L3Ri9C1IiwgInRvdGFsIjogNTUsICJsaW5lcyI6IFt7InRleHQiOiAi0JrQldCk0JjQoCAxJSIsICJwcm9kdWN0IjogItCa0LXRhNC40YAiLCAic3VtIjogNTV9XX1dfUi6YAs'
    expect(await decodeReceiptLink(python)).toBe(
      '{"format": "zloty-import", "version": 1, "receipts": [{"shop": "Лавка «Ромашка»", "date": "2026-09-14", ' +
        '"account": "Наличные", "total": 55, "lines": [{"text": "КЕФИР 1%", "product": "Кефир", "sum": 55}]}]}',
    )
  })

  it('обрезанная ссылка — ошибка со словами для человека, не падение', async () => {
    const data = await encodeReceiptLink(file(5))
    await expect(decodeReceiptLink(data.slice(0, Math.floor(data.length / 2)))).rejects.toThrow(BROKEN_LINK)
    await expect(decodeReceiptLink(data.slice(0, -3))).rejects.toThrow(BROKEN_LINK)
  })

  it('чужая строка — та же ошибка', async () => {
    await expect(decodeReceiptLink('privet-eto-ne-chek')).rejects.toThrow(BROKEN_LINK)
    await expect(decodeReceiptLink('%D0%BA%20чек')).rejects.toThrow(BROKEN_LINK)
    await expect(decodeReceiptLink('')).rejects.toThrow(BROKEN_LINK)
  })

  it(`чек на 30 строк — ссылка не длиннее ${LINK_LIMIT} знаков`, async () => {
    const link = receiptLink(ADDRESS, await encodeReceiptLink(file(30)))
    expect(link.length).toBeLessThanOrEqual(LINK_LIMIT)
  })

  it('ссылка — адрес приложения и путь экрана чека', () => {
    expect(receiptLink(ADDRESS, 'abc')).toBe(`${ADDRESS}#/${RECEIPT_ROUTE}/abc`)
  })

  it('рецепт промпта — с адресом, где открыт промпт, пределом длины и одной строкой Python', () => {
    const recipe = receiptLinkRecipe(ADDRESS)
    expect(recipe).toContain(`'${ADDRESS}#/${RECEIPT_ROUTE}/'`)
    expect(recipe).toContain('zlib.compress(')
    expect(recipe).toContain(".rstrip('=')")
    expect(recipe).toContain(String(LINK_LIMIT))
    expect(recipe).toContain('JSON — всё равно отдельным блоком')
  })
})
