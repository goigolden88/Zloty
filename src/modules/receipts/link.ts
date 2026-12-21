/**
 * Ссылка «Открыть в Злотых» (Р-65): чек приходит адресом приложения.
 *
 * `<адрес приложения>#/receipt/<данные>`, где `<данные>` — тот же файл
 * `zloty-import` с разделом `receipts`, что вставляют руками: JSON → UTF-8 →
 * сжатие deflate в формате zlib → base64url без `=`. Так же его собирает
 * беседа с ИИ одной строкой Python (`zlib.compress`) — рецепт в промпте.
 *
 * Здесь только упаковка. Ссылка ничего не пишет: разобранный текст идёт
 * в ту же сводку импорта, что и вставленный, — запись по кнопке (Р-09).
 * Разбор — средствами браузера (`CompressionStream`), без зависимостей.
 */

/** Путь экрана ссылки в хеш-роутинге: `#/receipt/<данные>`. */
export const RECEIPT_ROUTE = 'receipt'

/**
 * Предел длины ссылки в знаках: длиннее — беседа ссылку не даёт, только JSON.
 * Чек на 30 строк в него укладывается с запасом (тест), а мессенджеры
 * и браузеры такие ссылки не режут.
 */
export const LINK_LIMIT = 4000

/** Что сказать человеку, если данные ссылки не разобрались. */
export const BROKEN_LINK =
  'Ссылка повреждена — попросите чек заново или вставьте JSON на «Загрузить выписку».'

const ALPHABET = /^[A-Za-z0-9_-]+$/

/** Байты через поток сжатия или разжатия браузера. */
async function through(
  bytes: Uint8Array<ArrayBuffer>,
  stream: CompressionStream | DecompressionStream,
): Promise<Uint8Array> {
  const source = new ReadableStream<BufferSource>({
    start(controller) {
      controller.enqueue(bytes)
      controller.close()
    },
  })
  const reader = source.pipeThrough(stream).getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    length += value.length
  }
  const out = new Uint8Array(length)
  let at = 0
  for (const chunk of chunks) {
    out.set(chunk, at)
    at += chunk.length
  }
  return out
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  // Кусками: `String.fromCharCode` с сотнями тысяч аргументов падает.
  for (let at = 0; at < bytes.length; at += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(data: string): Uint8Array<ArrayBuffer> {
  const base64 = data.replace(/-/g, '+').replace(/_/g, '/')
  const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4))
  const bytes = new Uint8Array(binary.length)
  for (let at = 0; at < binary.length; at += 1) bytes[at] = binary.charCodeAt(at)
  return bytes
}

/** Текст файла импорта → `<данные>` ссылки. */
export async function encodeReceiptLink(text: string): Promise<string> {
  return toBase64Url(await through(new TextEncoder().encode(text), new CompressionStream('deflate')))
}

/**
 * `<данные>` ссылки → текст файла импорта. Обрезанные, чужие и битые
 * данные — ошибка со словами `BROKEN_LINK`, а не падение экрана.
 */
export async function decodeReceiptLink(data: string): Promise<string> {
  try {
    const clean = data.trim()
    if (!ALPHABET.test(clean)) throw new Error('не base64url')
    const bytes = await through(fromBase64Url(clean), new DecompressionStream('deflate'))
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    if (!text.trim()) throw new Error('пусто')
    return text
  } catch {
    throw new Error(BROKEN_LINK)
  }
}

/** Ссылка целиком: адрес приложения и данные. */
export function receiptLink(address: string, data: string): string {
  return `${address}#/${RECEIPT_ROUTE}/${data}`
}

/**
 * Абзац промпта раздела `receipts`: как беседе, умеющей запускать код,
 * собрать ссылку (Р-65, п. 5). Адрес — того приложения, где открыт промпт:
 * его даёт экран, а не константа кода.
 */
export function receiptLinkRecipe(address: string): string {
  const python =
    'import json, zlib, base64; ' +
    `print('${receiptLink(address, '')}' + base64.urlsafe_b64encode(zlib.compress(` +
    "json.dumps(f, ensure_ascii=False).encode('utf-8'))).decode().rstrip('='))"
  return [
    'Если можешь запускать код — кроме JSON собери ссылку: по касанию она откроет чек в приложении. ' +
      'Ссылка — только для файла с одними чеками ("format", "version" и "receipts", без других разделов): ' +
      'JSON файла → UTF-8 → сжатие zlib (deflate) → base64url без "=" в конце, после адреса. ' +
      'Одной строкой Python, где f — файл как словарь:',
    python,
    `Ссылку дай отдельной строкой; вышла длиннее ${LINK_LIMIT} знаков — не давай её. ` +
      'JSON — всё равно отдельным блоком: ссылка — не замена ему.',
  ].join('\n')
}
