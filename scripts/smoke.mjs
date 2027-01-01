/**
 * Прогон собранного приложения в настоящем браузере — обвязка.
 *
 * Отвечает на один вопрос: открывается ли приложение и не падает ли оно
 * на обычном пути. Не проверяет вёрстку и не заменяет тесты расчёта.
 *
 * Без Playwright: уже установленный браузер на Chromium и протокол отладки
 * поверх WebSocket, встроенного в Node 22+. Ни одной зависимости, кроме Vite
 * самого проекта.
 *
 * Данные не трогает: браузер запускается с пустым временным профилем.
 *
 * Запуск: `npm run smoke`. Собирает сам, поэтому проверяет ровно тот код,
 * который лежит в `src/` сейчас. Падает с кодом 1, если браузер сообщил
 * об ошибке или проверка не сошлась.
 *
 * Сценарии идут частями — несколько браузеров разом (`smoke-parts.mjs`), у
 * каждой части своя пустая база. Состав частей — `PARTS` внизу файла; новый
 * сценарий — функция `…Scenario`, вписанная туда, иначе прогон упадёт.
 * Одна часть: `npm run smoke -- debts`.
 */

import { spawn } from 'node:child_process'
import { build, preview } from 'vite'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { reportPart, runSteps, splitRun } from './smoke-parts.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/** Адрес собранного приложения. Заполняется, когда поднимется сервер. */
let APP = ''

/** Где искать браузер. Годится любой на Chromium. Свой путь — CHROME_PATH. */
const BROWSERS = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
]

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

/**
 * «Сегодня» прогона — один и тот же день, а не день запуска. Данные сценария
 * лежат в сентябре 2026, а «Месяц» открывается на текущем месяце: по
 * настоящим часам прогон зеленел только в сентябре и краснел с первого
 * октября (Журнал 01.10.2026). `SMOKE_TODAY` — для разбора другого дня.
 */
const TODAY = process.env.SMOKE_TODAY ?? '2026-09-25'

/** Тот же день по-русски — как его пишет приложение. */
const TODAY_SHOWN = TODAY.split('-').reverse().join('.')

/**
 * Часы страницы — с полудня `TODAY` и дальше идут как обычно. Ставится до
 * загрузки приложения, на каждый документ вкладки, в том числе после
 * перезагрузки без сети. `Date` без аргументов и `Date.now()` сдвинуты,
 * с аргументами — как были; прототип общий, так что `instanceof` верен.
 */
const PIN_CLOCK = `(() => {
  const Real = Date;
  const [year, month, day] = ${JSON.stringify(TODAY)}.split('-').map(Number);
  const shift = new Real(year, month - 1, day, 12).getTime() - Real.now();
  function Pinned(...args) {
    if (!new.target) return new Real(Real.now() + shift).toString();
    return args.length > 0 ? new Real(...args) : new Real(Real.now() + shift);
  }
  Pinned.prototype = Real.prototype;
  Pinned.now = () => Real.now() + shift;
  Pinned.parse = Real.parse;
  Pinned.UTC = Real.UTC;
  globalThis.Date = Pinned;
})();`

// ─── Запуск ────────────────────────────────────────────────────────────────

function findBrowser() {
  const found = BROWSERS.find((path) => path && existsSync(path))
  if (!found) throw new Error('Браузер на Chromium не найден. Укажите путь в переменной CHROME_PATH.')
  return found
}

/**
 * Поднимает просмотр через API Vite, а не `npm run preview`:
 * на Windows Node не запускает `.cmd` без оболочки. Адрес — у самого
 * сервера, вместе с `base` из vite.config.ts.
 */
async function startServer() {
  // Порт — любой свободный: части идут разом, и рядом может идти другой прогон.
  const server = await preview({ root: ROOT, preview: { port: 0 } })
  const url = server.resolvedUrls?.local?.[0]
  if (!url) {
    await server.close()
    throw new Error('Сервер просмотра не назвал адрес')
  }
  APP = url
  return server
}

/** Протокол отладки. Порт браузер выбирает сам и пишет в профиль. */
const debugUrl = (path) => `http://127.0.0.1:${readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]}/json/${path}`

/** Адрес вкладки в протоколе отладки. */
async function pageSocket() {
  for (let i = 0; i < 120; i++) {
    try {
      const tabs = await fetch(debugUrl('list')).then((r) => r.json())
      const page = tabs.find((tab) => tab.type === 'page')
      if (page) return page.webSocketDebuggerUrl
    } catch {
      // Браузер ещё не открыл порт.
    }
    await sleep(250)
  }
  throw new Error('Браузер не отдал порт отладки')
}

// ─── Разговор с браузером ──────────────────────────────────────────────────

/** Ошибки, о которых сообщил сам браузер. Любая валит прогон. */
const problems = []

/** Проверки сценария. */
const checks = []

function check(what, passed, seen = '') {
  checks.push({ what, passed, seen })
}

let socket
let seq = 0
const waiting = new Map()

/**
 * Подменённый ответ публичного источника курсов (Р-38): прогон не ходит во
 * внешнюю сеть, но путь «ответ → сводка → запись» проверяет целиком.
 * Перехват включается шагом сценария, `Fetch.enable` — только на его адреса.
 * Строка — один ответ на всё; функция — ответ по адресу, где стоит дата.
 */
let ratesReply = null

/**
 * Сколько запросов к GitHub ушло со страницы: демо не должно сделать ни
 * одного (Я-44 «FamilyCore»). Считается по событиям сети — `Network.enable`.
 */
let githubHits = 0

/** То же для сервера звонков (Р-77): без нажатия человека он не зовётся, в демо — никогда. */
let bellHits = 0

function connect(url) {
  socket = new WebSocket(url)

  socket.onmessage = (event) => {
    const message = JSON.parse(event.data)

    if (message.id !== undefined) {
      waiting.get(message.id)?.(message)
      waiting.delete(message.id)
      return
    }

    if (message.method === 'Fetch.requestPaused') {
      const { requestId, request } = message.params
      if (ratesReply && request.url.includes('currency-api')) {
        void send('Fetch.fulfillRequest', {
          requestId,
          responseCode: 200,
          responseHeaders: [
            { name: 'Content-Type', value: 'application/json' },
            { name: 'Access-Control-Allow-Origin', value: '*' },
          ],
          body: Buffer.from(typeof ratesReply === 'function' ? ratesReply(request.url) : ratesReply).toString('base64'),
        })
      } else {
        void send('Fetch.continueRequest', { requestId })
      }
      return
    }

    if (message.method === 'Network.requestWillBeSent' && message.params.request.url.includes('github.com')) {
      githubHits++
    }
    if (message.method === 'Network.requestWillBeSent' && message.params.request.url.includes('workers.dev')) {
      bellHits++
    }

    if (message.method === 'Runtime.exceptionThrown') {
      const details = message.params.exceptionDetails
      problems.push(details.exception?.description ?? details.text)
    }

    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      problems.push(message.params.args.map((arg) => arg.value ?? arg.description).join(' '))
    }
  }

  return new Promise((done, fail) => {
    socket.onopen = done
    socket.onerror = fail
  })
}

/** Команда протокола. Ответ с ошибкой приходит без `result` — вернётся undefined. */
function send(method, params = {}) {
  const id = ++seq
  return new Promise((done) => {
    waiting.set(id, (message) => done(message.result))
    socket.send(JSON.stringify({ id, method, params }))
  })
}

/**
 * Выполняет выражение на странице. Исключение здесь — тоже ошибка прогона:
 * не нашлась кнопка — значит экран не тот, каким его считали.
 */
async function run(expression) {
  const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (!result) {
    problems.push(`протокол не ответил на выражение: ${expression.slice(0, 60)}`)
    return null
  }
  if (result.exceptionDetails) {
    problems.push(result.exceptionDetails.exception?.description ?? 'ошибка в сценарии')
    return null
  }
  return result.result.value
}

/**
 * Помощники внутри каждого шага.
 *
 * `set` пишет в поле как человек: React слушает не присваивание `value`,
 * а событие с нативного сеттера. `blur` — через focusout: обычный blur
 * не всплывает, и onBlur его не увидит.
 *
 * Кончаются точкой с запятой: шаг, начатый с `[` или `(`, иначе склеился бы
 * с последней строкой в одно выражение.
 */
const HELPERS = `
  const set = (el, value) => {
    const setter = Object.getOwnPropertyDescriptor(el.constructor.prototype, 'value').set;
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const blur = (el) => {
    el.blur();
    el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  };
  const byText = (tag, label) =>
    [...document.querySelectorAll(tag)].find((el) => el.textContent.trim() === label);
  const startsWith = (tag, prefix) =>
    [...document.querySelectorAll(tag)].find((el) => el.textContent.trim().startsWith(prefix));
  const unfoldAll = (root) => {
    for (const each of root.querySelectorAll('.fold__btn[aria-expanded="false"]')) each.click();
  };
`

/** Шаг сценария: тело выполняется на странице с помощниками выше. */
const act = (body) => run(`(() => {${HELPERS}\n${body}\n})()`)

/** Текст всего экрана. По нему и делаются проверки. Корень — поправить под проект. */
const screen = () => run('document.querySelector("#root")?.innerText ?? ""')

/**
 * Есть ли на экране такой текст — без учёта регистра и неразрывных пробелов.
 * `innerText` отдаёт `text-transform`: заголовки капителью приходят прописными,
 * и проверка «этого больше нет» иначе проходит ложно.
 */
function has(text, needle) {
  const flat = (value) => value.replace(/\u00A0/g, ' ').toLowerCase()
  return flat(text).includes(flat(needle))
}

/** Строка экрана с образцом — для внятного отчёта о непрошедшем. */
function line(text, part) {
  const flat = (value) => value.replace(/\u00A0/g, ' ')
  return flat(text).split('\n').find((each) => each.toLowerCase().includes(part.toLowerCase())) ?? ''
}

/** Переход по хеш-роутингу с ожиданием перерисовки. */
async function go(hash) {
  await run(`location.hash = ${JSON.stringify(hash)}`)
  await sleep(700)
}

/**
 * Ждёт, пока выражение на странице станет истинным. Страница посреди
 * перезагрузки не отвечает или отвечает исключением — это не конец, опрос
 * идёт дальше; исключение, державшееся до самого срока, — ошибка прогона.
 */
async function waitFor(expression, ms = 10_000) {
  let thrown
  for (let spent = 0; spent < ms; spent += 250) {
    const reply = await send('Runtime.evaluate', { expression: `Boolean(${expression})`, awaitPromise: true, returnByValue: true })
    if (reply?.result?.value === true) return true
    thrown = reply?.exceptionDetails
    await sleep(250)
  }
  if (thrown) problems.push(thrown.exception?.description ?? thrown.text)
  return false
}

/** Сеть вкл/выкл — для проверки работы из кеша service worker. */
async function offline(on) {
  await send('Network.enable')
  await send('Network.emulateNetworkConditions', {
    offline: on,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  })
}

// ─── Сценарий ──────────────────────────────────────────────────────────────

/**
 * Выдуманная выписка: настоящих данных в прогоне нет и быть не должно. Грузит её
 * `scenario`, второй раз — после правки и слияния — `incomeScenario`.
 */
const FILE = JSON.stringify({
  format: 'zloty-import',
  version: 1,
  categories: [{ name: 'Транспорт', side: 'expense' }],
  // Второй счёт: у наличных выписки нет и не будет — на них проверяется
  // правило Р-16 «перевод проходит по сверке одной стороны».
  accounts: [{ name: 'Наличные', currency: 'RUB', kind: 'savings' }],
  entries: [
    { kind: 'expense', account: 'Синий банк', amount: 120.5, date: '2026-09-18', category: 'Транспорт', bankText: 'МЕТРО 120.50' },
    { kind: 'income', account: 'Синий банк', amount: 30, date: '2026-09-18', category: 'Кэшбэк', bankText: 'КЭШБЭК' },
  ],
  // Сверка (Р-16): без неё операции счёта не загрузятся вовсе.
  checks: [{ account: 'Синий банк', from: '2026-09-18', to: '2026-09-18', income: 30, expense: 120.5 }],
})

/** Вкладка до первой загрузки: протокол, скачивание, часы. С этого начинается каждая часть. */
async function preparePage() {
  await send('Runtime.enable')
  await send('Page.enable')

  // Скачанное — во временный профиль, который удаляется после прогона.
  // Без этого headless Chrome кладёт файлы в «Загрузки» человека.
  await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: profile })

  // Разрешения — до первой загрузки: уже открытая страница выданное позже не видит.
  // await send('Browser.grantPermissions', { origin: new URL(APP).origin, permissions: ['notifications'] })

  await send('Page.addScriptToEvaluateOnNewDocument', { source: PIN_CLOCK })

  // Запросы считаются с первой загрузки: `githubHits`, `bellHits`.
  await send('Network.enable')
}

/**
 * Обычный путь человека. Ровно то, что делают каждый день; экраны, куда
 * никто не ходит, сюда добавлять незачем.
 */
async function scenario() {
  await preparePage()

  await send('Page.navigate', { url: APP })
  // Ждём приветствие, а не фиксированные секунды: на медленном сервере оно
  // появляется позже. Не дождались за предел — проверки ниже сами сообщат,
  // чего на экране нет.
  await waitFor(
    `(document.querySelector('#root')?.innerText ?? '').replace(/\u00A0/g, ' ').toLowerCase().includes('с чего начать')`,
    20_000,
  )

  const start = await screen()
  check('главный экран открылся', start.trim().length > 0, start.replace(/\s+/g, ' ').slice(0, 80))
  check('это «Месяц»', has(start, 'Месяц'), line(start, 'Месяц'))

  // ── Приветствие первого запуска: база пуста, значит оно на месте.
  check('приветствие показано на пустой базе', has(start, 'С чего начать'), line(start, 'С чего начать'))

  // ── Предложение демо (Я-45 «FamilyCore»): пустая база, токена нет — один
  //    раз. «Нет, начну своё» — и после перезапуска его нет, приветствие на месте.
  // Заголовки — капителью: `innerText` отдаёт их прописными, сравнение — без регистра.
  const offered = await waitFor(`document.body.innerText.toLowerCase().includes('посмотреть на демо-данных?')`)
  const offer = await screen()
  check(
    'на пустой базе без токена — предложение демо — Я-45 «FamilyCore»',
    offered && has(offer, 'Открыть демо') && has(offer, 'Нет, начну своё'),
    line(offer, 'демо'),
  )
  await act(`byText('button', 'Нет, начну своё').click();`)
  await sleep(700)
  await send('Page.navigate', { url: APP })
  await waitFor(
    `(document.querySelector('#root')?.innerText ?? '').replace(/ /g, ' ').toLowerCase().includes('с чего начать')`,
    20_000,
  )
  await sleep(1000)
  const declined = await screen()
  check(
    '«Нет, начну своё» — предложение демо больше не показывается — Я-45 «FamilyCore»',
    !has(declined, 'Посмотреть на демо-данных?') && has(declined, 'С чего начать'),
    line(declined, 'демо'),
  )

  await act(`byText('button', 'Понятно').click();`)
  await sleep(700)
  const afterWelcome = await screen()
  check('«Понятно» убирает приветствие', !has(afterWelcome, 'С чего начать'), line(afterWelcome, 'Месяц'))

  // ── Справочники: без них операцию некуда записать. Заводим валюту, счёт
  //    и категорию — ровно тот путь, которым человек начинает.
  await go('/books')
  const books = await screen()
  check('экран «Счета и категории» открылся', has(books, 'Счета и категории'), line(books, 'Счета и категории'))
  check('пустой справочник просит завести валюту', has(books, 'Сначала заведите валюту'), line(books, 'Сначала заведите'))

  await act(`
    set(document.querySelector('input[placeholder="RUB"]'), 'RUB');
    set(document.querySelector('input[placeholder="Рубль"]'), 'Рубль');
    byText('button', 'Добавить валюту').click();
  `)
  await sleep(700)
  const withCurrency = await screen()
  check('валюта завелась', has(withCurrency, 'RUB — Рубль'), line(withCurrency, 'RUB'))

  await act(`byText('button', 'Завести счёт').click();`)
  await sleep(500)
  await act(`
    set(document.querySelector('input[placeholder="Банк или «Наличные»"]'), 'Синий банк');
    byText('button', 'Завести').click();
  `)
  await sleep(700)
  const withAccount = await screen()
  check('счёт завёлся', has(withAccount, 'Синий банк'), line(withAccount, 'Синий банк'))

  await act(`
    const field = document.querySelector('input[placeholder="Еда, транспорт"]');
    set(field, 'Еда');
    field.closest('.row').querySelector('button').click();
  `)
  await sleep(700)
  const withCategory = await screen()
  check('категория завелась', has(withCategory, 'Еда'), line(withCategory, 'Еда'))

  // «Месяц» обязан считать ещё до того, как заданы настройки учёта:
  // валюта в справочнике одна, и выбирать не из чего. Иначе путь
  // «всё приехало импортом» упирается в пустой экран.
  await go('/')
  const beforeProfile = await screen()
  check(
    '«Месяц» считает в единственной валюте, пока настроек нет',
    has(beforeProfile, 'единственная заведённая валюта'),
    line(beforeProfile, 'единственная заведённая'),
  )
  await go('/books')
  await sleep(500)


  // Настройки учёта — свойство данных, а не устройства: базовая валюта
  // обязана сохраниться и попасть в подпись блока.
  await act(`
    const base = [...document.querySelectorAll('select')].find((each) => each.querySelector('option[value="RUB"]'));
    set(base, 'RUB');
    base.dispatchEvent(new Event('change', { bubbles: true }));
  `)
  await sleep(300)
  await act(`byText('button', 'Сохранить').click();`)
  await sleep(700)
  const saved = await screen()
  check('настройки учёта сохранились', has(saved, 'Сохранено'), line(saved, 'Сохранено'))

  // Регулярная (Р-06): шаблон, который сам ничего не пишет.
  await act(`startsWith('.fold__btn', 'Регулярные').click();`)
  await sleep(400)
  await act(`byText('button', 'Завести регулярную').click();`)
  await sleep(400)
  await act(`
    set(document.querySelector('input[placeholder="Связь"]'), 'Связь');
    set(document.querySelector('input[placeholder="1234,56"]'), '600');
    byText('button', 'Завести').click();
  `)
  await sleep(700)
  const withRecurring = await screen()
  check(
    'регулярная завелась',
    has(withRecurring, 'каждый месяц'),
    line(withRecurring, 'Связь'),
  )

  // «Убрать» шаблон — со второго нажатия. Шаблон нужен дальше: на нём только «Отмена».
  const recurringRow = `[...document.querySelectorAll('li.line')].find((el) => el.textContent.includes('каждый месяц'))`
  await act(`[...${recurringRow}.querySelectorAll('button')].find((each) => each.textContent.trim() === 'Убрать').click();`)
  await sleep(400)
  const recurringAsk = await run(`(() => { const row = ${recurringRow}; return row ? row.textContent : '' })()`)
  check(
    '«Убрать» у регулярной спрашивает второй раз, шаблон на месте',
    String(recurringAsk).includes('Связь') && String(recurringAsk).includes('Точно удалить'),
    String(recurringAsk),
  )
  await act(`[...${recurringRow}.querySelectorAll('button')].find((each) => each.textContent.trim() === 'Отмена').click();`)
  await sleep(400)
  const recurringBack = await run(`(() => { const row = ${recurringRow}; return row ? row.textContent : '' })()`)
  check(
    '«Отмена» возвращает «Изменить» и «Убрать»',
    String(recurringBack).includes('Убрать') && String(recurringBack).includes('Изменить'),
    String(recurringBack),
  )

  // «Точно удалить» — на отдельном шаблоне, заведённом для этого: «Связь»
  // нужна дальше, на «Операциях».
  await act(`byText('button', 'Завести регулярную').click();`)
  await sleep(400)
  await act(`
    set(document.querySelector('input[placeholder="Связь"]'), 'Подписка');
    set(document.querySelector('input[placeholder="1234,56"]'), '300');
    byText('button', 'Завести').click();
  `)
  await sleep(700)
  const spareRecurring = `[...document.querySelectorAll('li.line')].find((el) => el.textContent.includes('Подписка'))`
  const spareMade = await run(`Boolean(${spareRecurring})`)
  check('второй шаблон, на удаление, завёлся', spareMade === true, String(spareMade))
  await act(`[...${spareRecurring}.querySelectorAll('button')].find((each) => each.textContent.trim() === 'Убрать').click();`)
  await sleep(400)
  await act(`[...${spareRecurring}.querySelectorAll('button')].find((each) => each.textContent.trim() === 'Точно удалить').click();`)
  await sleep(700)
  const recurringGone = await screen()
  check(
    '«Точно удалить» убирает шаблон с экрана, а «Связь» остаётся',
    !has(recurringGone, 'Подписка') && has(recurringGone, 'Связь'),
    line(recurringGone, 'Подписка'),
  )

  // Записанное обязано пережить перезагрузку: это IndexedDB, а не состояние
  // экрана. Проверка ловит и то, что запись вообще дошла до базы.
  await send('Page.navigate', { url: APP })
  await sleep(2000)
  await go('/books')
  const again = await screen()
  check('справочники пережили перезагрузку', has(again, 'Синий банк') && has(again, 'RUB'), line(again, 'Синий банк'))

  // Пока ни одной записи нет, главный экран обязан сказать это словами,
  // а не показать ноль: ноль значил бы «ничего не заработал» (Р-07).
  await go('/')
  const empty = await screen()
  check(
    '«Месяц» на пустой базе говорит, что дохода нет, а не показывает ноль',
    has(empty, 'Доход за этот месяц не внесён'),
    line(empty, 'не внесён'),
  )
  check(
    'и что обычный месяц считать не по чему — тоже словами',
    has(empty, 'Считать не по чему'),
    line(empty, 'Считать не по чему'),
  )

  // ── Операции: ввод руками и правило «либо итог, либо операции» (Р-02).
  //    Второе проверяется отказом: правило, которое некому нарушить,
  //    прогоном не проверено.
  await go('/entries')
  const entries = await screen()
  check('экран «Операции» открылся', has(entries, 'Операции'), line(entries, 'Операции'))

  check(
    'блок «Регулярные» говорит, чего не хватает',
    has(entries, 'не внесено 1 из 1'),
    line(entries, 'не внесено'),
  )

  // «Внести» тапом: шаблон сам ничего не пишет, запись появляется по кнопке.
  await act(`
    const row = [...document.querySelectorAll('li')].find((el) => el.textContent.includes('Связь'));
    row.querySelector('button').click();
  `)
  await sleep(800)
  const afterRecurring = await screen()
  check(
    '«Внести» закрывает регулярную',
    has(afterRecurring, 'все внесены'),
    line(afterRecurring, 'все внесены'),
  )
  check(
    'и запись действительно появилась',
    has(afterRecurring, '600,00'),
    line(afterRecurring, '600,00'),
  )

  // Первая трата руками (Р-106): недавних ещё нет — регулярная не в счёт, — и на
  // телефоне «Записать» видна сразу. Категория — кнопкой, заранее не выбрана.
  await send('Emulation.setDeviceMetricsOverride', { width: 360, height: 740, deviceScaleFactor: 2, mobile: true })
  await act(`byText('button', 'Внести').click();`)
  await sleep(500)
  const quick = await run(`(() => {
    scrollTo(0, 0);
    const button = (label) => [...document.querySelectorAll('.form button')].find((el) => el.textContent.trim() === label);
    const floor = document.querySelector('.tabs').getBoundingClientRect().top;
    return {
      recent: Boolean(document.querySelector('.form [aria-label="Недавние"]')),
      seen: button('Записать').getBoundingClientRect().bottom <= floor,
      date: document.querySelector('.form input[type="date"]').getBoundingClientRect().bottom <= button('Записать').getBoundingClientRect().top,
      chosen: document.querySelectorAll('.form [aria-pressed="true"]').length,
      rare: [...document.querySelectorAll('.form .check')].length,
      wide: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      low: [...document.querySelectorAll('.form button')].filter((el) => el.getBoundingClientRect().height < 44).length,
    };
  })()`)
  check(
    'новая операция на 360×740 без недавних: «Записать», счёт и дата видны без прокрутки, «Ещё» свёрнуто, категория не выбрана (Р-106)',
    quick !== null && !quick.recent && quick.seen && quick.date && quick.chosen === 0 && quick.rare === 0 && quick.wide === 0 && quick.low === 0,
    JSON.stringify(quick),
  )
  await act(`
    set(document.querySelector('input[placeholder="1234,56"]'), '500');
    [...document.querySelectorAll('.form .chip')].find((el) => el.textContent.trim() === 'Еда').click();
  `)
  await sleep(300)
  await send('Emulation.clearDeviceMetricsOverride')
  await act(`byText('button', 'Записать').click();`)
  await sleep(700)
  const withEntry = await screen()
  check('расход внесён руками', has(withEntry, '500,00'), line(withEntry, '500,00'))
  check('вид записи назван словом, а не знаком', has(withEntry, 'расход'), line(withEntry, '500,00'))

  await act(`byText('button', 'Внести').click();`)
  await sleep(500)
  await act(`
    const kind = document.querySelectorAll('select')[0];
    set(kind, 'period');
    kind.dispatchEvent(new Event('change', { bubbles: true }));
  `)
  await sleep(400)
  // Границы — явно, с первого числа по сегодня: в них лежит расход, внесённый
  // выше сегодняшним днём. Форма по умолчанию предлагает 1–28, и 29–31 числа
  // итог ложился мимо операции (Журнал 01.10.2026).
  await act(`
    const [from, to] = document.querySelectorAll('input[type="date"]');
    set(from, ${JSON.stringify(`${TODAY.slice(0, 7)}-01`)});
    set(to, ${JSON.stringify(TODAY)});
  `)
  await sleep(300)
  await act(`
    set(document.querySelector('input[placeholder="1234,56"]'), '9000');
    byText('button', 'Записать').click();
  `)
  await sleep(700)
  const clash = await screen()
  check(
    'итог не ложится на счёт, где уже есть операции',
    has(clash, 'уже есть операции'),
    line(clash, 'уже есть операции'),
  )
  await act(`byText('button', 'Отмена').click();`)
  await sleep(400)

  // ── Импорт: единственная дверь в данные извне (Р-09). Проверяется и то,
  //    что повтор не записывается второй раз, — на этом стоит весь Р-12, п. 4.
  await go('/import')
  const importScreen = await screen()
  check('экран импорта открылся', has(importScreen, 'Загрузить выписку'), line(importScreen, 'Загрузить выписку'))
  check(
    'сказано, с какого дня брать выписку',
    has(importScreen, 'берите выписку с этого дня'),
    line(importScreen, 'берите выписку'),
  )

  await act(`
    const field = document.querySelector('.import__text');
    set(field, ${JSON.stringify(FILE)});
  `)
  await sleep(300)
  await act(`byText('button', 'Разобрать').click();`)
  await sleep(700)
  const plan = await screen()
  check('сводка показана до записи', has(plan, 'Добавится'), line(plan, 'Добавится'))

  await act(`startsWith('button', 'Загрузить ').click();`)
  await sleep(900)
  const loaded = await screen()
  check('импорт записал', has(loaded, 'Загружено записей'), line(loaded, 'Загружено записей'))

  // Тот же файл второй раз: ext обязан отсечь всё до единой записи.
  await act(`
    const field = document.querySelector('.import__text');
    set(field, ${JSON.stringify(FILE)});
  `)
  await sleep(300)
  await act(`byText('button', 'Разобрать').click();`)
  await sleep(700)
  const repeat = await screen()
  check('повтор выписки не записывается', has(repeat, 'Добавлять нечего'), line(repeat, 'Добавлять нечего'))
  check('и про пропущенное сказано числом', has(repeat, 'Уже есть'), line(repeat, 'Уже есть'))

  // ── Чек (Р-63): выдуманный, на счёт «Наличные» из файла выше. Итог
  //    неверный нарочно — чек загружается, а расхождение названо суммами.
  const RECEIPT = JSON.stringify({
    format: 'zloty-import',
    version: 1,
    receipts: [
      {
        shop: 'Магазин у дома',
        date: '2026-09-18',
        time: '19:05',
        account: 'Наличные',
        total: 160,
        lines: [
          { text: 'МОЛОКО', sum: 100, goods: 'Молочное и яйца' },
          { text: 'БАТОН', sum: 50, goods: 'Хлеб и выпечка' },
        ],
      },
    ],
  })
  await act(`
    const field = document.querySelector('.import__text');
    set(field, ${JSON.stringify(RECEIPT)});
  `)
  await sleep(300)
  await act(`byText('button', 'Разобрать').click();`)
  await sleep(700)
  const receiptPlan = await screen()
  check('сводка чека — «Добавится: 1 чек»', /Добавится:[^\n]*\b1 чек(?![а-я])/.test(receiptPlan), line(receiptPlan, 'Добавится'))
  check('расхождение суммы чека названо обеими суммами', has(receiptPlan, '≠ итог'), line(receiptPlan, '≠ итог'))
  await act(`startsWith('button', 'Загрузить ').click();`)
  await sleep(900)
  await act(`
    const field = document.querySelector('.import__text');
    set(field, ${JSON.stringify(RECEIPT)});
  `)
  await sleep(300)
  await act(`byText('button', 'Разобрать').click();`)
  await sleep(700)
  const receiptRepeat = await screen()
  check('тот же чек второй раз — «Уже есть»', has(receiptRepeat, 'Уже есть'), line(receiptRepeat, 'Уже есть'))

  // ── Сверка выписки (Р-16). Главное, чего приложение не видело раньше:
  //    беседа на большой выписке приносит часть операций и молчит об этом.
  //    Проверяется обоими отказами — сверки нет и сверка не сошлась.
  const NO_CHECKS = JSON.stringify({
    format: 'zloty-import',
    version: 1,
    entries: [
      { kind: 'expense', account: 'Синий банк', amount: 77.7, date: '2026-09-19', category: 'Транспорт', bankText: 'АВТОБУС 77.70' },
    ],
  })

  await act(`
    const field = document.querySelector('.import__text');
    set(field, ${JSON.stringify(NO_CHECKS)});
  `)
  await sleep(300)
  await act(`byText('button', 'Разобрать').click();`)
  await sleep(700)
  const without = await screen()
  check(
    'без сверки операции счёта не загружаются',
    has(without, 'Добавлять нечего'),
    line(without, 'Добавлять нечего'),
  )
  check(
    'и сказано, чего не хватает',
    has(without, 'сверки по этому счёту нет'),
    line(without, 'сверки по этому счёту нет'),
  )

  const WRONG_CHECK = JSON.stringify({
    format: 'zloty-import',
    version: 1,
    entries: [
      { kind: 'expense', account: 'Синий банк', amount: 77.7, date: '2026-09-19', category: 'Транспорт', bankText: 'АВТОБУС 77.70' },
    ],
    // Выписка говорит, что ушло 999: беседа принесла не все строки.
    checks: [{ account: 'Синий банк', from: '2026-09-19', to: '2026-09-19', income: 0, expense: 999 }],
  })

  await act(`
    const field = document.querySelector('.import__text');
    set(field, ${JSON.stringify(WRONG_CHECK)});
  `)
  await sleep(300)
  await act(`byText('button', 'Разобрать').click();`)
  await sleep(700)
  const mismatch = await screen()
  check(
    'сверка не сошлась — записи не грузятся',
    has(mismatch, 'Добавлять нечего'),
    line(mismatch, 'Добавлять нечего'),
  )
  check(
    'и разница названа суммой, а не «что-то не так»',
    has(mismatch, 'не сошлась') && has(mismatch, '999,00'),
    line(mismatch, 'не сошлась'),
  )

  // Движения внутри счёта в базу не идут (Р-12, п. 1), но остаток выписки
  //    меняют: она приходит на один договор, а счёт — банк целиком. Беседа
  //    объявляет их суммой, и только тогда сверка сходится (Р-17).
  const SKIPPED = JSON.stringify({
    format: 'zloty-import',
    version: 1,
    entries: [
      { kind: 'expense', account: 'Синий банк', amount: 40, date: '2026-09-19', category: 'Транспорт', bankText: 'ТРОЛЛЕЙБУС 40.00' },
    ],
    checks: [{ account: 'Синий банк', from: '2026-09-19', to: '2026-09-19', opening: 3000, closing: 460, skippedOut: 2500 }],
  })

  await act(`
    const field = document.querySelector('.import__text');
    set(field, ${JSON.stringify(SKIPPED)});
  `)
  await sleep(300)
  await act(`byText('button', 'Разобрать').click();`)
  await sleep(700)
  await act(`startsWith('button', 'Загрузить ').click();`)
  await sleep(900)
  const skipped = await screen()
  check(
    'объявленные движения внутри счёта сводят сверку',
    has(skipped, 'Загружено записей'),
    line(skipped, 'Загружено записей'),
  )

  // Счёт, заведённый этим же файлом, обязан называться по имени: сверка
  //    смотрит в справочники после разбора, а не до него. Иначе человек
  //    видит в отказе id вместо названия.
  const NEW_ACCOUNT = JSON.stringify({
    format: 'zloty-import',
    version: 1,
    accounts: [{ name: 'Жёлтый банк', currency: 'RUB', kind: 'savings' }],
    entries: [
      { kind: 'expense', account: 'Жёлтый банк', amount: 10, date: '2026-09-19', category: 'Транспорт', bankText: 'ТРАМВАЙ 10.00' },
    ],
  })

  await act(`
    const field = document.querySelector('.import__text');
    set(field, ${JSON.stringify(NEW_ACCOUNT)});
  `)
  await sleep(300)
  await act(`byText('button', 'Разобрать').click();`)
  await sleep(700)
  const fresh = await screen()
  check(
    'счёт из того же файла назван по имени, а не идентификатором',
    has(fresh, 'Жёлтый банк: сверки по этому счёту нет'),
    line(fresh, 'сверки по этому счёту нет'),
  )
  await act(`byText('button', 'Отмена').click();`)
  await sleep(500)

  // Внесение наличных: сверки у «Наличных» нет и не будет, но движение
  //    объясняет остаток банка — перевод проходит по сверке одной стороны.
  const CASH_IN = JSON.stringify({
    format: 'zloty-import',
    version: 1,
    entries: [
      { kind: 'transfer', account: 'Наличные', toAccount: 'Синий банк', amount: 5000, date: '2026-09-20', bankText: 'ВНЕСЕНИЕ НАЛИЧНЫХ' },
    ],
    checks: [{ account: 'Синий банк', from: '2026-09-20', to: '2026-09-20', income: 5000, expense: 0 }],
  })

  await act(`
    const field = document.querySelector('.import__text');
    set(field, ${JSON.stringify(CASH_IN)});
  `)
  await sleep(300)
  await act(`byText('button', 'Разобрать').click();`)
  await sleep(700)
  await act(`startsWith('button', 'Загрузить ').click();`)
  await sleep(900)
  const cash = await screen()
  check(
    'внесение наличных проходит по сверке одной стороны',
    has(cash, 'Загружено записей'),
    line(cash, 'Загружено записей'),
  )

  // Промпт обязан знать мои счета и категории — иначе беседа разложит наугад.
  await act(`startsWith('.fold__btn', 'Как подготовить файл').click();`)
  await sleep(400)
  await act(`startsWith('.fold__btn', 'Показать промпт').click();`)
  await sleep(400)
  const prompt = await screen()
  check('промпт знает мои счета', has(prompt, '«Синий банк» (RUB)'), line(prompt, 'Синий банк» (RUB)'))
  check('промпт знает мои категории', has(prompt, 'Расходные категории'), line(prompt, 'Расходные категории'))
  check(
    'промпт сам просит сверку, а не надеется на память человека',
    has(prompt, 'напиши строку в разделе «checks»'),
    line(prompt, 'разделе «checks»'),
  )
  check(
    'и сам говорит, как разбирать несколько выписок',
    has(prompt, 'Разбирай выписки по одной'),
    line(prompt, 'Разбирай выписки по одной'),
  )
  check(
    'промпт объясняет направление перевода: «account» — откуда',
    has(prompt, 'счёт, ОТКУДА деньги ушли'),
    line(prompt, 'ОТКУДА деньги ушли'),
  )
  // Капитал (Этап 4): снимки и заметки входят той же дверью (Р-09), и промпт
  // обязан знать, как писать отложенный платёж — иначе беседа поставит минус.
  check(
    'промпт знает снимки, отложенный платёж и заметки к капиталу',
    has(prompt, 'сколько лежало на счёте на дату') && has(prompt, 'отложенный платёж') && has(prompt, 'заметки к капиталу на дату'),
    line(prompt, 'сколько лежало на счёте'),
  )

  await go('/entries')
  const afterImport = await screen()
  check('загруженная операция видна в месяце', has(afterImport, '120,50'), line(afterImport, '120,50'))

  // ── История прежней таблицы (Р-14): счёт истории заводится тем же файлом,
  //    период приходит двумя итогами — обычным и особым.
  const HISTORY = JSON.stringify({
    format: 'zloty-import',
    version: 1,
    accounts: [{ name: 'Старая таблица', currency: 'RUB', kind: 'savings', ledgerOnly: true }],
    entries: [
      { kind: 'expense', account: 'Старая таблица', amount: 20000, periodFrom: '2026-07-01', periodTo: '2026-07-31', note: 'Обычные траты таблицы' },
      { kind: 'expense', account: 'Старая таблица', amount: 5000, periodFrom: '2026-07-01', periodTo: '2026-07-31', special: true, note: 'Особые траты таблицы' },
      // Период, заходящий в сентябрь одним днём: месяц он не забирает
      // (Р-20). Границы прежней таблицы всегда так и падают на край.
      { kind: 'expense', account: 'Старая таблица', amount: 41559, periodFrom: '2026-08-01', periodTo: '2026-09-01', note: 'Край периода' },
    ],
  })

  await go('/import')
  await act(`
    const field = document.querySelector('.import__text');
    set(field, ${JSON.stringify(HISTORY)});
  `)
  await sleep(300)
  await act(`byText('button', 'Разобрать').click();`)
  await sleep(700)
  await act(`startsWith('button', 'Загрузить ').click();`)
  await sleep(900)
  const history = await screen()
  check('история загрузилась', has(history, 'Загружено записей'), line(history, 'Загружено записей'))
  // Именно в списке «С какого дня брать выписку», а не где угодно на экране:
  // в промпте счёт истории назван законно и отдельно — на него переносят
  // прежнюю таблицу.
  const forStatements = await run(`
    (() => {
      const head = [...document.querySelectorAll('h3')].find((el) => el.textContent.includes('С какого дня'));
      return head?.nextElementSibling?.innerText ?? '';
    })()
  `)
  check(
    'счёт истории не попал в список, с какого дня брать выписку',
    typeof forStatements === 'string' && forStatements.length > 0 && !has(forStatements, 'Старая таблица'),
    forStatements.replace(/\s+/g, ' ').slice(0, 70),
  )

  await go('/books')
  const withHistory = await screen()
  check(
    'счёт истории помечен как счёт истории',
    has(withHistory, 'счёт истории'),
    line(withHistory, 'счёт истории'),
  )

  // ── «Месяц»: главный вопрос приложения. Проверяется и то, что доход,
  //    которого нет, назван честно, а не показан нулём (Р-07).
  // Вносим доход — и экран обязан ответить числом с основанием.
  await go('/entries')
  await act(`byText('button', 'Внести').click();`)
  await sleep(500)
  await act(`
    const kind = document.querySelectorAll('select')[0];
    set(kind, 'income');
    kind.dispatchEvent(new Event('change', { bubbles: true }));
  `)
  await sleep(400)
  await act(`
    set(document.querySelector('input[placeholder="1234,56"]'), '100000');
    const category = [...document.querySelectorAll('select')].find((each) =>
      [...each.options].some((option) => option.textContent.trim() === 'Кэшбэк'));
    set(category, [...category.options].find((option) => option.textContent.trim() === 'Кэшбэк').value);
    category.dispatchEvent(new Event('change', { bubbles: true }));
  `)
  await sleep(300)
  await act(`byText('button', 'Записать').click();`)
  await sleep(700)

  await go('/')
  const month = await screen()
  check('«Месяц» считает отложенное', has(month, 'Отложено'), line(month, 'Отложено'))
  check(
    'у числа есть основание — по скольким операциям',
    /по \d+ операци(и|ям)/.test(month),
    line(month, 'операциям'),
  )
  check('норма сбережений показана долей', /\d+% дохода/.test(month), line(month, '% дохода'))
  check('видно, из чего вышло', has(month, 'Расход обычный'), line(month, 'Расход обычный'))
  check('есть столбики по месяцам', has(month, 'Расход по месяцам'), line(month, 'Расход по месяцам'))
  check(
    'обычный месяц опёрся на период прежней таблицы (Р-12, п. 6)',
    has(month, 'прежней таблицы'),
    line(month, 'прежней таблицы'),
  )

  // Период, заходящий в месяц одним днём, месяц не забирает (Р-20): иначе
  // первый месяц с настоящими выписками молчит из-за одного дня.
  check(
    'край чужого периода не отнимает у месяца отложенное',
    !has(month, 'посчитать нельзя'),
    line(month, 'Отложено'),
  )
  check(
    'и задетые дни названы числом, а не словом «частью»',
    /\d+ (день|дня|дней) этого месяца из \d+/.test(month),
    line(month, 'этого месяца из'),
  )
  // Согласование: у одного дня «записан», у нескольких «записаны». Число
  // подставляется склонением, а глагол рядом склонялся не всегда.
  check(
    'и глагол согласован с числом дней',
    /1 день этого месяца из \d+ записан итогами/.test(month),
    line(month, 'этого месяца из'),
  )

  // Блок «Вышло за обычное» не исчезает молча: пустота на его месте
  // читалась бы как «всё в норме» (Р-07).
  check(
    'без прошлых месяцев «Вышло за обычное» говорит почему, а не пропадает',
    has(month, 'Вышло за обычное') && has(month, 'прошлых месяцев с операциями нет'),
    line(month, 'прошлых месяцев с операциями'),
  )

  // ── Особые периоды (Р-55): заводятся на «Месяце», трата с датой внутри
  //    становится особой сама — без пометки. Период — на день загруженной
  //    операции 120,50; в конце он удаляется, чтобы не менять проверок ниже.
  const specialForm = `startsWith('label', 'Название — если хочется').closest('.form')`
  const fillSpecial = (from, to, title) => `
    const form = ${specialForm};
    const [from, to] = form.querySelectorAll('input[type="date"]');
    set(from, ${JSON.stringify(from)});
    set(to, ${JSON.stringify(to)});
    set(startsWith('label', 'Название — если хочется').querySelector('input'), ${JSON.stringify(title)});
  `
  check('на «Месяце» есть блок «Особые периоды»', has(month, 'Особых периодов пока нет'), line(month, 'Особых периодов'))
  await act(`byText('button', '+ Особый период').click();`)
  await sleep(400)
  await act(fillSpecial('2026-09-18', '2026-09-18', 'Прогон: поездка'))
  await sleep(300)
  await act(`${specialForm}.querySelector('.btn--primary').click();`)
  await sleep(700)
  await act(`byText('button', 'Из чего').click();`)
  await sleep(400)
  const withSpecial = await screen()
  check('период завёлся и виден в блоке', has(withSpecial, 'Прогон: поездка'), line(withSpecial, 'Прогон: поездка'))
  check(
    'особый расход раскрылся по периоду: даты, число операций',
    has(withSpecial, '18.09.2026 — 18.09.2026 · в этом месяце — по 1 операции'),
    line(withSpecial, 'в этом месяце'),
  )
  check(
    'трата периода ушла в особый расход без пометки — суммой',
    /Прогон: поездка\s*\n[^\n]*в этом месяце[^\n]*\n\s*120,50/.test(withSpecial.replace(/ /g, ' ')),
    line(withSpecial, '120,50'),
  )
  check('и отдельной строкой — особые вне периодов', has(withSpecial, 'Вне периодов'), line(withSpecial, 'Вне периодов'))

  // Пересекающийся период не записывается, и задетый назван.
  await act(`byText('button', '+ Особый период').click();`)
  await sleep(400)
  await act(fillSpecial('2026-09-17', '2026-09-19', 'Прогон: второй'))
  await sleep(300)
  await act(`${specialForm}.querySelector('.btn--primary').click();`)
  await sleep(500)
  const overlap = await screen()
  check(
    'пересекающийся период не сохраняется, задетый назван',
    has(overlap, 'Не сохраняется: задевает «Прогон: поездка» 18.09.2026 — 18.09.2026'),
    line(overlap, 'Не сохраняется'),
  )
  await act(fillSpecial('2026-09-20', '2026-09-19', 'Прогон: второй'))
  await sleep(300)
  await act(`${specialForm}.querySelector('.btn--primary').click();`)
  await sleep(500)
  const backwards = await screen()
  check(
    'последний день раньше первого — тоже отказ словами',
    has(backwards, 'Не сохраняется: последний день раньше первого'),
    line(backwards, 'Не сохраняется'),
  )
  await act(`${specialForm}.querySelector('button:not(.btn--primary)').click();`)
  await sleep(400)

  await go('/entries')
  const tripEntries = await screen()
  check(
    'в «Операциях» у траты периода — «особая» и название',
    has(tripEntries, 'особая · Прогон: поездка'),
    line(tripEntries, 'особая ·'),
  )

  await go('/')
  await act(`
    const row = startsWith('.line', 'Прогон: поездка');
    [...row.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Удалить').click();
  `)
  await sleep(300)
  await act(`byText('button', 'Точно удалить').click();`)
  await sleep(700)
  const noSpecial = await screen()
  check(
    'период удалился — траты снова обычные',
    has(noSpecial, 'Особых периодов пока нет') && !has(noSpecial, 'Прогон: поездка'),
    line(noSpecial, 'Особых периодов'),
  )

  // Месяц, расход которого записан периодом: ноль тут читался бы как
  // «не тратил», хотя правда — «записан иначе» (Р-07).
  await act(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '←').click();`)
  await sleep(500)
  await act(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '←').click();`)
  await sleep(700)
  const july = await screen()
  check(
    'месяц, покрытый периодом, не показывает расход нулём',
    has(july, 'записан периодом'),
    line(july, 'записан периодом'),
  )
  check(
    'и отложенное по нему не считается — сказано почему',
    has(july, 'посчитать нельзя'),
    line(july, 'посчитать нельзя'),
  )
  check(
    '«Можно тратить» — только у текущего месяца, у прошлого блока нет',
    has(month, 'Можно тратить до конца месяца') && !has(july, 'Можно тратить до конца месяца'),
    line(july, 'Можно тратить'),
  )
  check(
    'пустой график не рисуется: он показывал бы деление в одну копейку',
    has(july, 'Рисовать нечего'),
    line(july, 'Рисовать нечего'),
  )
  // Склонение без числа даёт «за последние месяцев»: `plural` ядра
  // возвращает форму слова, а не число вместе с ней.
  check(
    'и в этом тексте число на месте, а не одно склонение',
    /за последние \d+ месяц/.test(july),
    line(july, 'Рисовать нечего'),
  )

  // ── «Вышло за обычное» по правилам Р-21. Прошлые месяцы грузятся здесь,
  //    а не раньше: июлем и августом владеют периоды прежней таблицы (Р-20),
  //    и без операций в марте — мае блоку не на что опереться. Раньше этого
  //    места они сломали бы проверку пустого графика в июле: столбики
  //    смотрят на двенадцать месяцев назад и увидели бы весну.
  //    Суммы и категории выдуманы (CLAUDE.md, «Личные данные»).
  //    «Еда» — в каждом из трёх месяцев, «Техника» — в одном: она обычной
  //    не станет ни при каком числе наблюдений. «Еда» — восьмого числа,
  //    то есть внутри записанных десяти дней: к десятому она потрачена вся,
  //    а «Техника» двадцатого — ещё нет (Р-76).
  const PAST = JSON.stringify({
    format: 'zloty-import',
    version: 1,
    // Второй банк, чья выписка кончилась раньше: по нему и считается,
    // по какое число доведены записи (Р-24). Выписки приходят вразнобой,
    // и это не выдуманный случай, а обычный.
    // «Тетрадь» — счёт с итогом периода и БЕЗ пометки «счёт истории»:
    //    так бывает, когда галочку забыли. Его `period.to` не должен
    //    утягивать срок назад (Р-24): итог говорит «за промежуток
    //    потрачено столько-то», а не «этот день записан».
    accounts: [
      { name: 'Зелёный банк', currency: 'RUB', kind: 'savings' },
      { name: 'Тетрадь', currency: 'RUB', kind: 'savings' },
    ],
    entries: [
      { kind: 'expense', account: 'Зелёный банк', amount: 300, date: '2026-09-10', category: 'Еда' },
      { kind: 'expense', account: 'Зелёный банк', amount: 200, date: '2026-09-08', category: 'Ветеринар' },
      { kind: 'expense', account: 'Тетрадь', amount: 1000, periodFrom: '2026-08-05', periodTo: '2026-09-03' },
      { kind: 'expense', account: 'Синий банк', amount: 1000, date: '2026-03-08', category: 'Еда' },
      { kind: 'expense', account: 'Синий банк', amount: 1000, date: '2026-04-08', category: 'Еда' },
      { kind: 'expense', account: 'Синий банк', amount: 1000, date: '2026-05-08', category: 'Еда' },
      { kind: 'expense', account: 'Синий банк', amount: 20000, date: '2026-03-20', category: 'Техника' },
      { kind: 'income', account: 'Синий банк', amount: 50, date: '2026-05-14', category: 'Кэшбэк' },
    ],
    checks: [
      { account: 'Синий банк', from: '2026-03-01', to: '2026-05-31', income: 50, expense: 23000 },
      { account: 'Зелёный банк', from: '2026-09-01', to: '2026-09-10', income: 0, expense: 500 },
    ],
  })

  await go('/import')
  await act(`
    const field = document.querySelector('.import__text');
    set(field, ${JSON.stringify(PAST)});
  `)
  await sleep(300)
  await act(`byText('button', 'Разобрать').click();`)
  await sleep(700)
  await act(`startsWith('button', 'Загрузить ').click();`)
  await sleep(900)
  const past = await screen()
  check('прошлые месяцы загрузились', has(past, 'Загружено записей'), line(past, 'Загружено записей'))

  await go('/')
  await sleep(700)
  const usual = await screen()
  check('есть блок «Вышло за обычное»', has(usual, 'Вышло за обычное'), line(usual, 'Вышло за обычное'))
  check(
    'основание отклонения говорит и по скольким месяцам, и в скольких встречалась',
    /встречалась в \d+ из \d+/.test(usual),
    line(usual, 'встречалась в'),
  )
  check(
    'разовая трата обычной не считается, но и не пропадает молча',
    has(usual, 'реже чем в половине прошлых'),
    line(usual, 'реже чем в половине'),
  )
  check(
    'появившееся впервые названо отдельно, а не как отклонение от нуля',
    has(usual, 'Новое в этом месяце') && has(usual, 'сравнивать не с чем'),
    line(usual, 'Новое в этом месяце'),
  )

  // ── Месяц, который ещё идёт (Р-22). Прогон всегда открывается на текущем
  //    месяце, так что строка обязана быть — кроме первого дня месяца,
  //    когда прошедших дней ещё нет.
  const firstOfMonth = TODAY.endsWith('-01')
  check(
    'месяц, который ещё идёт, назван вместе с числом прожитых дней',
    firstOfMonth || /Месяц ещё идёт — прошло \d+ из \d+ дн/.test(usual),
    line(usual, 'Месяц ещё идёт'),
  )
  // Выписка всегда отстаёт от календаря, и дни после последней операции —
  // не дни без трат, а дни, которых в базе нет (Р-24).
  check(
    'экран называет, по какое число доведены записи, а не только прожитые дни',
    firstOfMonth || (has(usual, 'записи доведены только по') && /не хватает \d+ дн/.test(usual)),
    line(usual, 'записи доведены только по'),
  )
  // Без имени счёта «доведено по десятое» — загадка: непонятно, какую
  // выписку грузить (Р-24).
  check(
    'и называет счёт, который отстал сильнее всех',
    firstOfMonth || has(usual, 'по счёту «Зелёный банк»'),
    line(usual, 'по счёту'),
  )
  // Срок берётся из сверки, а не из записей: счёт, на котором в этом месяце
  // только переводили, отставшим не считается (Р-26).
  check(
    'счёт без выписок срока не задаёт',
    firstOfMonth || !has(usual, 'по счёту «Наличные»'),
    line(usual, 'записи доведены только по'),
  )
  // Первая версия Р-24 резала только обычное, и расход за весь месяц
  // сравнивался с обычным за один день.
  check(
    'и говорит, что сравнивается расход за тот же срок, а не за весь месяц',
    firstOfMonth || /сравнивается расход за эти \d+ дн/.test(usual),
    line(usual, 'сравнивается расход за эти'),
  )

  check(
    'сравнение с обычным урезано до того же срока, а не досчитано до месяца',
    firstOfMonth || (has(usual, 'а обычно за такой же срок') && !has(usual, 'на сегодняшнем темпе')),
    line(usual, 'обычно за такой же срок'),
  )

  // Слова про урезание стоят на месте и тогда, когда урезания нет: сторож
  // на текст не ловит пропавшее число. Поэтому здесь сравниваются сами
  // числа — обычный месяц целиком против него же к этому дню (Р-22).
  const toDay = await run(`
    (() => {
      const head = [...document.querySelectorAll('h2')].find((el) => el.textContent.includes('Обычный месяц'));
      const block = head?.closest('.block');
      if (!block) return null;
      const number = (text) => {
        const found = text.replace(/\\s|\\u00a0|\\u202f/g, '').match(/(\\d+(?:,\\d+)?)/);
        return found ? Number(found[1].replace(',', '.')) : null;
      };
      const whole = number(block.querySelector('.big')?.textContent ?? '');
      const line = [...block.querySelectorAll('p')].find((el) => el.textContent.includes('за такой же срок'));
      const part = line ? number(line.textContent.split('за такой же срок')[1] ?? '') : null;
      return { whole, part };
    })()
  `)
  // Слова «сравнивается расход за эти 10 дней» стоят на месте и тогда,
  // когда расход взят за весь месяц: сторож на текст пропавшее число
  // не ловит. Поэтому сравниваются сами числа (Р-24).
  const sides = await run(`
    (() => {
      const number = (text) => {
        const found = String(text).replace(/\\s|\\u00a0|\\u202f/g, '').match(/(\\d+(?:,\\d+)?)/);
        return found ? Number(found[1].replace(',', '.')) : null;
      };
      const row = [...document.querySelectorAll('li')].find((el) => el.textContent.includes('Расход обычный'));
      const whole = row ? number(row.lastElementChild?.textContent) : null;
      const head = [...document.querySelectorAll('h2')].find((el) => el.textContent.includes('Обычный месяц'));
      const line = head && [...head.closest('.block').querySelectorAll('p')]
        .find((el) => el.textContent.includes('месяца —'));
      const part = line ? number(line.textContent.split('месяца —')[1]) : null;
      return { whole, part };
    })()
  `)
  check(
    'расход для сравнения меньше расхода за весь месяц, а не равен ему',
    firstOfMonth ||
      (sides !== null &&
        typeof sides.whole === 'number' &&
        typeof sides.part === 'number' &&
        sides.part > 0 &&
        sides.part < sides.whole),
    `за месяц ${sides?.whole}, за записанный срок ${sides?.part}`,
  )

  check(
    'и урезанное обычное — число меньше целого, а не то же самое',
    firstOfMonth ||
      (toDay !== null &&
        typeof toDay.whole === 'number' &&
        typeof toDay.part === 'number' &&
        toDay.part > 0 &&
        toDay.part < toDay.whole),
    `целиком ${toDay?.whole}, к этому дню ${toDay?.part}`,
  )
  // Доля месяца дала бы здесь 333,33 — треть тысячи (Р-76).
  check(
    'и отклонение по категории считается от обычного к этому дню — по датам, а не долей месяца',
    firstOfMonth || /обычно 1\s000,00\s₽ за такой же срок — по 3 месяц/.test(usual),
    line(usual, 'встречалась в'),
  )
  check(
    'основание говорит, что месяцы взяты по датам, а периоды — по дням',
    firstOfMonth || /обычное — по датам прошлых месяцев и по дням — у \d+ период/.test(usual),
    line(usual, 'обычно за такой же срок'),
  )

  // ── Счёт на паузе (Р-62): банк «Зелёного» недоступен — срок месяца он
  //    больше не держит, но называется рядом с числами. После проверки
  //    пауза снимается руками: дальше прогон ждёт прежнего срока.
  const pauseGreen = async (on) => {
    await go('/books')
    await act(`if (!byText('b', 'Зелёный банк')) startsWith('.fold__btn', 'Счета').click();`)
    await sleep(300)
    await act(`
      const row = byText('b', 'Зелёный банк').closest('li');
      [...row.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Изменить').click();
    `)
    await sleep(400)
    await act(`
      const label = [...document.querySelectorAll('label')].find((el) => el.textContent.includes('Банк недоступен'));
      if (label.querySelector('input').checked !== ${on}) label.querySelector('input').click();
    `)
    await sleep(300)
    await act(`
      const form = [...document.querySelectorAll('label')].find((el) => el.textContent.includes('Банк недоступен')).closest('.form');
      [...form.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Сохранить').click();
    `)
    await sleep(700)
  }

  await go('/books')
  await act(`if (!byText('b', 'Наличные')) startsWith('.fold__btn', 'Счета').click();`)
  await sleep(300)
  await act(`
    const row = byText('b', 'Наличные')?.closest('li');
    if (row) [...row.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Изменить').click();
  `)
  await sleep(400)
  const cashForm = await run(`
    (() => {
      const form = document.querySelector('.form');
      const cash = [...(form?.querySelectorAll('label') ?? [])].find((el) => el.textContent.trim() === 'Выписок не будет');
      return {
        name: form?.querySelector('input')?.value ?? null,
        pause: [...document.querySelectorAll('label')].some((el) => el.textContent.includes('Банк недоступен')),
        cash: cash ? cash.querySelector('input').checked : null,
      };
    })()
  `)
  check(
    'счёту без выписок пауза не предлагается',
    cashForm?.name === 'Наличные' && cashForm.pause === false,
    JSON.stringify(cashForm),
  )
  // «Выписок не будет» (Р-73): форма пометку помнит, список называет.
  check('в форме счёта есть флажок «Выписок не будет», пока не отмечен', cashForm?.cash === false, JSON.stringify(cashForm))
  await act(`
    const form = document.querySelector('.form');
    [...form.querySelectorAll('label')].find((el) => el.textContent.trim() === 'Выписок не будет').querySelector('input').click();
  `)
  await sleep(300)
  await act(`
    const form = document.querySelector('.form');
    [...form.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Сохранить').click();
  `)
  await sleep(700)
  const cashBooks = await screen()
  check('в списке счетов — « · без выписок»', has(cashBooks, '· без выписок'), line(cashBooks, '· без выписок'))
  // Чек без категории уже ждёт на этом счёте: операцию по нему не собрать — назван с причиной.
  check(
    'чек, по которому операцию не создать, назван после сохранения пометки',
    has(cashBooks, 'ждёт операции 1 чек — создать сразу нельзя') && has(cashBooks, 'не выбрана категория'),
    line(cashBooks, 'ждёт операции'),
  )
  await act(`
    const row = byText('b', 'Наличные')?.closest('li');
    if (row) [...row.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Изменить').click();
  `)
  await sleep(400)
  const cashAgain = await run(`
    (() => {
      const form = document.querySelector('.form');
      const cash = [...(form?.querySelectorAll('label') ?? [])].find((el) => el.textContent.trim() === 'Выписок не будет');
      return cash ? cash.querySelector('input').checked : null;
    })()
  `)
  check('после повторного открытия флажок «Выписок не будет» отмечен', cashAgain === true, JSON.stringify(cashAgain))
  await act(`byText('button', 'Отмена').click();`)
  await sleep(300)

  await pauseGreen(true)
  const pausedBooks = await screen()
  check('у счёта на паузе в списке — день паузы', has(pausedBooks, 'на паузе с 10.09.2026'), line(pausedBooks, 'на паузе'))

  await go('/')
  await sleep(700)
  const pausedMonth = await screen()
  check(
    'счёт на паузе срок месяца не держит',
    firstOfMonth || !has(pausedMonth, 'по счёту «Зелёный банк»'),
    line(pausedMonth, 'доведены'),
  )
  check(
    'и назван рядом с числами, а не пропал молча',
    has(pausedMonth, 'Без счёта «Зелёный банк» — на паузе: его операций после 10.09.2026 нет'),
    line(pausedMonth, 'Без счёта'),
  )
  check(
    '«Отложено» в неполном месяце — предварительно, с причиной',
    firstOfMonth || has(pausedMonth, 'предварительно: месяц ещё идёт'),
    line(pausedMonth, 'предварительно'),
  )

  await pauseGreen(false)
  const resumedBooks = await screen()
  check('пауза снимается руками', !has(resumedBooks, 'на паузе с'), line(resumedBooks, 'Зелёный банк'))
  await go('/')
  await sleep(700)
  const resumed = await screen()
  check(
    'и срок снова по отставшему счёту',
    firstOfMonth || (has(resumed, 'по счёту «Зелёный банк»') && !has(resumed, 'Без счёта «Зелёный банк»')),
    line(resumed, 'доведены'),
  )

}

/**
 * Удалённое в `scenario` обязано не вернуться после перезагрузки: регулярная
 * и особый период. Остальные удаления — в `debtsScenario`, со своей перезагрузкой.
 */
async function deletedScenario() {
  await send('Page.navigate', { url: APP })
  await waitFor(`(document.querySelector('#root')?.innerText ?? '').includes('Месяц')`, 20_000)
  await sleep(1000)

  await go('/books')
  const booksReloaded = await screen()
  check(
    'после перезагрузки удалённой регулярной «Подписка» нет, а «Связь» на месте',
    !has(booksReloaded, 'Подписка') && has(booksReloaded, 'Связь'),
    line(booksReloaded, 'Подписка') || line(booksReloaded, 'Связь'),
  )

  await go('/')
  const monthReloaded = await screen()
  check(
    'после перезагрузки удалённого особого периода нет, блок на месте',
    !has(monthReloaded, 'Прогон: поездка') && has(monthReloaded, 'Особых периодов пока нет'),
    line(monthReloaded, 'Прогон: поездка') || line(monthReloaded, 'Особых периодов'),
  )
}

/**
 * Дальше «Месяц» с доходом: регулярные, «Можно тратить», отчёт и «Спросить ИИ»;
 * потом «Операции» — правка, поиск, слияние, итог дохода и архивный счёт.
 */
async function incomeScenario() {
  // Первого числа у месяца ещё нет ни дней, ни отставания выписок.
  const firstOfMonth = TODAY.endsWith('-01')

  // ── Доход, которого ждали и не дождались (Р-23). Доходная регулярная,
  //    не отмеченная за месяц, — не догадка о полноте данных, а факт:
  //    шаблон сам сказал, чего ждать. Категория «Кэшбэк» к этому месту уже
  //    заведена выпиской, и она доходная.
  // Расход, который делает доход месяца заведомо неполным: доля от такого
  //    дохода уходит в сотни процентов. Вносится руками — наличные через
  //    импорт и не ходят (Р-12).
  await go('/entries')
  await act(`byText('button', 'Внести').click();`)
  await sleep(500)
  await act(`
    set(document.querySelector('input[placeholder="1234,56"]'), '2500');
    const category = [...document.querySelectorAll('select')].find((each) =>
      [...each.options].some((option) => option.textContent.trim() === 'Еда'));
    set(category, [...category.options].find((option) => option.textContent.trim() === 'Еда').value);
    category.dispatchEvent(new Event('change', { bubbles: true }));
  `)
  await sleep(300)
  await act(`byText('button', 'Записать').click();`)
  await sleep(700)

  await go('/books')
  // Блок мог остаться развёрнутым с прошлого шага: сворачивание живёт
  // в настройках устройства. Щёлкать вслепую — значит его закрыть.
  await act(`
    if (!byText('button', 'Завести регулярную')) startsWith('.fold__btn', 'Регулярные').click();
  `)
  await sleep(400)
  await act(`byText('button', 'Завести регулярную').click();`)
  await sleep(400)
  await act(`
    set(document.querySelector('input[placeholder="Связь"]'), 'Стипендия');
    const category = [...document.querySelectorAll('select')].find((each) =>
      [...each.options].some((option) => option.textContent.includes('Кэшбэк')));
    const income = [...category.options].find((option) => option.textContent.includes('Кэшбэк'));
    set(category, income.value);
    category.dispatchEvent(new Event('change', { bubbles: true }));
  `)
  await sleep(300)
  await act(`
    set(document.querySelector('input[placeholder="1234,56"]'), '25000');
    byText('button', 'Завести').click();
  `)
  await sleep(800)

  // Годовая регулярная: её доля раскладывается по месяцам в необходимом
  //    доходе, а платёж по ней выносится из обычного месяца (Р-27).
  await act(`byText('button', 'Завести регулярную').click();`)
  await sleep(400)
  await act(`
    set(document.querySelector('input[placeholder="Связь"]'), 'Страховка');
    set(document.querySelector('input[placeholder="1234,56"]'), '12000');
    const every = document.querySelector('input[type="number"]');
    set(every, '12');
    every.dispatchEvent(new Event('change', { bubbles: true }));
    // Сторону говорит категория (Р-06): с доходной шаблон в необходимый
    // доход не пойдёт вовсе, и проверять было бы нечего.
    const category = [...document.querySelectorAll('select')].find((each) =>
      [...each.options].some((option) => option.textContent.includes('Еда')));
    const spend = [...category.options].find((option) => option.textContent.includes('Еда'));
    set(category, spend.value);
    category.dispatchEvent(new Event('change', { bubbles: true }));
  `)
  await sleep(300)
  await act(`byText('button', 'Завести').click();`)
  await sleep(800)
  const yearly = await screen()
  check('годовая регулярная завелась', has(yearly, 'раз в 12 месяцев'), line(yearly, 'Страховка'))

  await go('/')
  await sleep(700)
  const waiting = await screen()
  // ── «Можно тратить до конца месяца» (Р-84): строки складываются в число
  //    заголовка, дата — по отставшей выписке, доход дважды не считается:
  //    «Кэшбэк» уже пришёл без отметки, и «Стипендия» той же категории —
  //    не прибавлена, а названа.
  const spend = await run(`
    (() => {
      const block = [...document.querySelectorAll('.fold__btn')]
        .find((el) => el.textContent.trim() === 'Можно тратить до конца месяца')?.closest('section');
      if (!block) return null;
      const number = (text) =>
        Math.round(Number(text.replace('−', '-').replace(/[^\\d,-]/g, '').replace(',', '.')) * 100);
      return {
        head: number(block.querySelector('.fold__summary').textContent),
        rows: [...block.querySelectorAll('li.line')].map((el) => number(el.lastElementChild.textContent)),
        text: block.textContent.replace(/\\u00a0/g, ' '),
      };
    })()
  `)
  check('на «Месяце» есть «Можно тратить до конца месяца»', spend !== null)
  check(
    'и строки складываются в число заголовка',
    firstOfMonth || (spend?.rows.length >= 3 && spend.rows.reduce((all, each) => all + each, 0) === spend.head),
    `заголовок ${spend?.head}, строки ${spend?.rows.join(' ')}`,
  )
  check(
    'число названо по данным отставшей выписки, незаписанные дни — тоже',
    firstOfMonth ||
      (has(spend?.text ?? '', 'по данным на 10.09.2026 — по счёту «Зелёный банк»') &&
        has(spend?.text ?? '', 'траты по выписке с 11.09 сюда ещё не вошли')),
    spend?.text,
  )
  check(
    'доход, который мог уже прийти, не прибавлен, а назван',
    firstOfMonth || has(spend?.text ?? '', 'Доход «Стипендия» 25 000,00 ₽ не прибавлен: возможно, уже пришёл'),
    spend?.text,
  )

  // ── «Какой доход мне нужен» (Р-07, Р-27): каждое слагаемое названо.
  //    Снимок снят после заведения шаблонов: до них доли быть не может.
  check('есть блок «Какой доход мне нужен»', has(waiting, 'Какой доход мне нужен'), line(waiting, 'Какой доход'))
  check(
    'нужное стоит на обычном месяце и называет его суммой',
    /обычный месяц \d/.test(waiting),
    line(waiting, 'в месяц — доля'),
  )
  check(
    'доля годовой регулярной названа отдельно, а не растворена в числе',
    /плюс [^\n]* в месяц — доля \d+ регулярн/.test(waiting),
    line(waiting, 'в месяц — доля'),
  )
  check(
    'и сказано, хватает ли дохода',
    has(waiting, 'не хватает') || has(waiting, 'хватает с запасом') || has(waiting, 'доход за этот месяц не внесён'),
    line(waiting, 'доход этого месяца'),
  )

  // ── Рост обычного месяца (Р-28): личная инфляция, названная честно.
  check('есть блок «Рост обычного месяца»', has(waiting, 'Рост обычного месяца'), line(waiting, 'Рост обычного'))
  check(
    'оговорка про личную инфляцию стоит рядом с числом, а не в справке',
    has(waiting, 'рост ваших расходов, а не цен'),
    line(waiting, 'личная инфляция'),
  )
  check(
    'рост называет обе половины окна и число наблюдений',
    /позже \([^)]+\) — [^\n]*раньше \([^)]+\) — [^\n]*По \d+ и \d+ наблюдени/.test(waiting),
    line(waiting, 'позже ('),
  )
  // По категориям рост стоит только на месяцах: у итогов прежней таблицы
  // категорий нет вовсе. Месяцев в прогоне три — на порог не хватает,
  // и это обязано быть сказано числом, а не пустотой.
  check(
    'по категориям рост говорит, чего ему не хватает',
    has(waiting, 'По категориям') && /месяцев с операциями — \d+, а нужно \d+/.test(waiting),
    line(waiting, 'месяцев с операциями'),
  )

  // ── «Что улучшить» (Р-29): отчёт уезжает в беседу текстом, а не вызовом
  //    платного API. Проверяется не кнопка, а то, что она кладёт в буфер.
  check('есть блок «Что улучшить»', has(waiting, 'Что улучшить'), line(waiting, 'Что улучшить'))

  // Буфер обмена в headless-браузере недоступен: подменяем его и ловим текст.
  await run(`
    (() => {
      window.__copied = null;
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: (text) => { window.__copied = text; return Promise.resolve(); } },
      });
    })()
  `)
  await act(`byText('button', 'Скопировать отчёт').click();`)
  await sleep(600)
  const copied = await run('window.__copied')
  const said = await screen()

  check(
    'кнопка кладёт отчёт в буфер и говорит об этом',
    typeof copied === 'string' && copied.length > 0 && has(said, 'Отчёт скопирован'),
    line(said, 'Отчёт скопирован'),
  )
  check(
    'в отчёте есть месяц и итоги с основанием',
    typeof copied === 'string' &&
      copied.includes('# Деньги за') &&
      copied.includes('## Итоги месяца') &&
      /по \d+ операци/.test(copied),
    typeof copied === 'string' ? copied.split('\n')[0] : String(copied),
  )
  // Без этого раздела беседа объяснит дыры в данных привычками человека.
  check(
    'и раздел «чего приложение не знает» — он в отчёте главный',
    typeof copied === 'string' && copied.includes('## Чего приложение не знает'),
    'раздел про незнание',
  )
  check(
    'вопрос стоит после чисел и просит сомневаться',
    typeof copied === 'string' &&
      copied.indexOf('## Вопрос') > copied.indexOf('## Итоги месяца') &&
      copied.includes('В чём ты сомневаешься'),
    'вопрос в конце отчёта',
  )

  // ── «Спросить ИИ» (Я-50 «FamilyCore»): значок в шапке «Месяца» ведёт
  //    на #/ai; текст уходит в тот же подменённый буфер — вопрос сверху.
  //    Шапка на 320 px: заголовок и четыре значка — одной строкой, без прокрутки вбок.
  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 700, deviceScaleFactor: 2, mobile: true })
  await sleep(400)
  const aiHead = await run(`(() => {
    const bad = [];
    const page = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    if (page > 0) bad.push('прокрутка вбок ' + page + ' px');
    const row = document.querySelector('.screen-head__row');
    if (!row) return ['шапки нет'];
    const title = row.querySelector('h1');
    const icons = [...row.querySelectorAll('.gear')];
    if (icons.length !== 4) bad.push('значков ' + icons.length);
    const top = title.getBoundingClientRect().top;
    for (const el of [title, ...icons]) {
      const rect = el.getBoundingClientRect();
      if (rect.left < 0 || rect.right > innerWidth) bad.push('за краем: ' + (el.getAttribute('aria-label') ?? el.textContent));
      if (rect.bottom <= top || rect.top >= title.getBoundingClientRect().bottom) bad.push('другой строкой: ' + (el.getAttribute('aria-label') ?? el.textContent));
      if (el !== title && rect.height < 44) bad.push('ниже 44 px: ' + el.getAttribute('aria-label'));
    }
    return bad;
  })()`)
  check('ширина 320 px: «Месяц» и четыре значка шапки — одной строкой', Array.isArray(aiHead) && aiHead.length === 0, (aiHead ?? ['замер не прошёл']).join('; '))
  await send('Emulation.clearDeviceMetricsOverride')
  await sleep(300)

  await act(`document.querySelector('.screen-head__tools [aria-label="Спросить ИИ"]').click();`)
  const aiOpened = await waitFor(`location.hash === '#/ai'`, 5000)
  await waitFor(`[...document.querySelectorAll('button')].some((el) => el.textContent.trim() === 'Скопировать' && !el.disabled)`, 10_000)
  const aiScreen = await screen()
  check(
    'значок «Спросить ИИ» ведёт на #/ai: три вопроса и чипы периода — Я-50 «FamilyCore»',
    aiOpened &&
      has(aiScreen, 'Спросить ИИ') &&
      has(aiScreen, 'Что улучшить') &&
      has(aiScreen, 'Куда уходят деньги') &&
      has(aiScreen, 'Почему изменился капитал') &&
      has(aiScreen, 'Свой вопрос') &&
      has(aiScreen, '7 дней') &&
      has(aiScreen, 'Квартал'),
    line(aiScreen, 'Куда уходят'),
  )
  await run('window.__copied = null')
  await act(`byText('button', 'Скопировать').click();`)
  await sleep(600)
  const aiCopied = await run('window.__copied')
  check(
    '«Скопировать» кладёт вопрос сверху и строку «Чего приложение не знает»',
    typeof aiCopied === 'string' &&
      aiCopied.startsWith('Это операции моего учёта денег за период') &&
      aiCopied.includes('Чего приложение не знает:') &&
      aiCopied.includes('## Учёт'),
    typeof aiCopied === 'string' ? aiCopied.split('\n')[0] : String(aiCopied),
  )
  await go('/')

  check(
    'приложение называет доход, которого ждали и не дождались',
    has(waiting, 'Доход внесён не весь') && has(waiting, 'Стипендия'),
    line(waiting, 'Доход внесён не весь'),
  )
  check(
    'и говорит, сколько по нему ждали, а не только что его нет',
    /ждали 25\s?000,00/.test(waiting.replace(/\u00a0/g, ' ')),
    line(waiting, 'ждали'),
  )
  // Доля от неполного дохода уходит в сотни процентов. В мае доход — копейки
  // против расхода: ровно тот случай, ради которого доля уступает место
  // кратности и сумме (Р-23).
  for (let step = 0; step < 4; step++) {
    await act(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '←').click();`)
    await sleep(400)
  }
  const thin = await screen()
  check(
    'норма сбережений читается: кратность и сумма вместо сотен процентов',
    has(thin, 'расход больше дохода в') && !/\u2212\d{3,}%|-\d{3,}%/.test(thin),
    line(thin, 'расход больше дохода'),
  )

  // ── Правка загруженной операции: ключ импорта обязан её пережить,
  //    иначе следующая выписка принесёт дубль (Р-12, «Цена», п. 2).
  await go('/entries')
  await act(`
    const row = [...document.querySelectorAll('li')].find((el) => el.textContent.includes('120,50'));
    [...row.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Изменить').click();
  `)
  await sleep(600)
  await act(`
    const note = [...document.querySelectorAll('.field')].find((el) => el.textContent.includes('Заметка'));
    set(note.querySelector('input'), 'поправил руками');
    byText('button', 'Сохранить').click();
  `)
  await sleep(800)
  const edited = await screen()
  check('операцию можно поправить', has(edited, 'поправил руками'), line(edited, 'поправил руками'))

  // Та же выписка второй раз: поправленная операция обязана отсечься
  // по ключу, а не приехать второй копией.
  await go('/import')
  await act(`
    const field = document.querySelector('.import__text');
    set(field, ${JSON.stringify(FILE)});
  `)
  await sleep(300)
  await act(`byText('button', 'Разобрать').click();`)
  await sleep(700)
  const afterEdit = await screen()
  check(
    'поправленная операция не приходит выпиской второй раз',
    has(afterEdit, 'Добавлять нечего'),
    line(afterEdit, 'Добавлять нечего'),
  )

  // ── Поиск по всей истории (Р-15): отдельной вкладки «Лента» нет,
  //    ищется внутри «Операций» — и по тому, чего на экране не видно.
  await go('/entries')
  await act(`
    const field = document.querySelector('input[placeholder="Найти по всей истории"]');
    set(field, 'метро');
  `)
  await sleep(800)
  const found = await screen()
  check('поиск находит по описанию из выписки', has(found, '120,50'), line(found, '120,50'))
  check('и говорит, что искал по всей истории', has(found, 'по всей истории, а не за месяц'), line(found, 'Найдено'))

  // Найденное надо уметь поправить: «Неразобранные поступления» ищутся
  // поиском, а разбирать их было негде — кнопки правки у результата не было.
  const editable = await run(`
    (() => {
      const row = [...document.querySelectorAll('li')].find((el) => el.textContent.includes('120,50'));
      return !!(row && [...row.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Изменить'));
    })()
  `)
  check('найденную запись можно поправить прямо из поиска', editable === true, 'кнопка «Изменить» у результата')

  await act(`
    const field = document.querySelector('input[placeholder="Найти по всей истории"]');
    set(field, 'такого точно нет');
  `)
  await sleep(700)
  const empty2 = await screen()
  check('и честно говорит, когда не нашлось', has(empty2, 'Ничего не нашлось'), line(empty2, 'Ничего не нашлось'))
  await act(`byText('button', 'Сбросить').click();`)
  await sleep(500)

  // ── «Слить с…» (Р-64): та же покупка, что пришла выпиской, внесена ещё
  //    и руками — две записи. Слияние оставляет запись выписки с категорией
  //    ручной, и та же выписка снова её не возвращает.
  await act(`byText('button', 'Внести').click();`)
  await sleep(500)
  await act(`
    const account = [...document.querySelectorAll('select')].find((each) =>
      [...each.options].some((option) => option.textContent.startsWith('Синий банк')));
    set(account, [...account.options].find((option) => option.textContent.startsWith('Синий банк')).value);
    account.dispatchEvent(new Event('change', { bubbles: true }));
  `)
  await sleep(300)
  await act(`
    set(document.querySelector('input[placeholder="1234,56"]'), '120,50');
    set(document.querySelector('input[type="date"]'), '2026-09-18');
    const category = [...document.querySelectorAll('select')].find((each) =>
      [...each.options].some((option) => option.textContent.trim() === 'Еда'));
    set(category, [...category.options].find((option) => option.textContent.trim() === 'Еда').value);
    category.dispatchEvent(new Event('change', { bubbles: true }));
    const note = [...document.querySelectorAll('.field')].find((el) => el.textContent.includes('Заметка'));
    set(note.querySelector('input'), 'прогон: дубль');
  `)
  await sleep(300)
  await act(`byText('button', 'Записать').click();`)
  await sleep(800)
  const mergeRows = `[...document.querySelectorAll('li.line')].filter((el) =>
      el.textContent.includes('120,50') &&
      [...el.querySelectorAll('button')].some((each) => each.textContent.trim() === 'Слить с…'))`
  check('дубль внесён руками — в месяце две записи на 120,50', (await run(`${mergeRows}.length`)) === 2, 'строки с 120,50')

  await act(`
    const row = [...document.querySelectorAll('li.line')].find((el) => el.textContent.includes('прогон: дубль'));
    [...row.querySelectorAll('button')].find((each) => each.textContent.trim() === 'Слить с…').click();
  `)
  await sleep(600)
  const candidates = await screen()
  check('«Слить с…» предлагает запись выписки', has(candidates, 'МЕТРО 120.50 · из выписки'), line(candidates, 'из выписки'))
  await act(`
    const row = [...document.querySelectorAll('li.line')].find((el) =>
      el.textContent.includes('из выписки') && el.textContent.includes('МЕТРО') &&
      [...el.querySelectorAll('button')].some((each) => each.textContent.trim() === 'Выбрать'));
    [...row.querySelectorAll('button')].find((each) => each.textContent.trim() === 'Выбрать').click();
  `)
  await sleep(500)
  const preview = await screen()
  check(
    'предпросмотр: остаётся запись выписки с категорией ручной',
    /Останется:[^\n]*Еда · МЕТРО 120\.50 · из выписки/.test(preview),
    line(preview, 'Останется'),
  )
  check('предпросмотр называет, что уйдёт и что перейдёт', has(preview, 'Уйдёт:') && has(preview, 'Перейдёт на оставшуюся: категория, заметка'), line(preview, 'Перейдёт'))
  // Двойной тап — одно слияние (Р-60).
  await act(`
    const button = byText('button', 'Слить');
    button.click();
    button.click();
  `)
  await sleep(900)
  const merged = await screen()
  check('после слияния в месяце одна запись на 120,50', (await run(`${mergeRows}.length`)) === 1, 'строки с 120,50')
  check(
    'у неё категория ручной и обе заметки',
    (await run(`${mergeRows}.some((el) => el.textContent.includes('Еда') && el.textContent.includes('поправил руками · прогон: дубль'))`)) === true,
    line(merged, 'прогон: дубль'),
  )
  check('двойной тап не написал «не записалось»', !has(merged, 'не записалось'), line(merged, 'не записалось'))

  await go('/import')
  await act(`
    const field = document.querySelector('.import__text');
    set(field, ${JSON.stringify(FILE)});
  `)
  await sleep(300)
  await act(`byText('button', 'Разобрать').click();`)
  await sleep(700)
  const afterMerge = await screen()
  check(
    'та же выписка после слияния — «Уже есть», добавлять нечего',
    has(afterMerge, 'Добавлять нечего') && has(afterMerge, 'Уже есть — пропущено'),
    line(afterMerge, 'Уже есть — пропущено'),
  )
  await go('/entries')
  await sleep(400)
  check('слитая запись не вернулась', (await run(`${mergeRows}.length`)) === 1, 'строки с 120,50')

  // ── Правка не портит запись: итог дохода остаётся доходом, архивный счёт
  //    назван. Июнь пуст — итог там никому не мешает и в конце удаляется.
  for (let back = 0; back < 3; back++) {
    await act(`document.querySelector('[aria-label="Прошлый месяц"]').click();`)
    await sleep(300)
  }
  const pick = (label, value) => `
    const select = startsWith('label.field', ${JSON.stringify(label)}).querySelector('select');
    set(select, ${JSON.stringify(value)});
    select.dispatchEvent(new Event('change', { bubbles: true }));
  `
  const picked = (label) =>
    run(`[...document.querySelectorAll('label.field')].find((el) => el.textContent.trim().startsWith(${JSON.stringify(label)}))?.querySelector('select')?.selectedOptions[0]?.textContent.trim() ?? ''`)
  await act(`byText('button', 'Внести').click();`)
  await sleep(400)
  await act(pick('Что вносим', 'period'))
  await sleep(300)
  const newTotal = await picked('Вид итога')
  check('новый итог за период по умолчанию — расход', newTotal === 'Расход', newTotal)
  await act(pick('Вид итога', 'income'))
  await sleep(300)
  check('у итога дохода нет отметки «особая»', !has(await screen(), 'Итог особых трат'), '')
  await act(`
    set(document.querySelector('input[placeholder="1234,56"]'), '77000');
    byText('button', 'Записать').click();
  `)
  await sleep(800)
  await act(`unfoldAll(document);`)
  await sleep(300)
  const totalRow = `[...document.querySelectorAll('li.line')].find((el) => el.textContent.replace(/\\s/g, '').includes('77000,00'))`
  const totalText = async () => String(await run(`${totalRow}?.textContent ?? ''`))
  const pressTotal = (label) =>
    act(`[...${totalRow}.querySelectorAll('button')].find((el) => el.textContent.trim() === ${JSON.stringify(label)}).click();`)
  check('итог дохода записан и назван доходом', (await totalText()).includes('доход'), await totalText())
  await pressTotal('Изменить')
  await sleep(500)
  const openedTotal = await picked('Вид итога')
  check('«Изменить» у итога дохода открывает доход', openedTotal === 'Доход', openedTotal)
  await act(`byText('button', 'Сохранить').click();`)
  await sleep(800)
  check('сохранён без правок — по-прежнему доход', (await totalText()).includes('доход') && !(await totalText()).includes('расход'), await totalText())
  await pressTotal('Удалить')
  await sleep(300)
  check('удаление итога — со второго нажатия', (await totalText()).includes('Точно удалить') && (await totalText()).includes('Оставить'), await totalText())
  await pressTotal('Оставить')
  await sleep(300)
  check('«Оставить» итог не трогает', (await totalText()).includes('Изменить'), await totalText())
  await pressTotal('Удалить')
  await sleep(300)
  await pressTotal('Точно удалить')
  await sleep(800)
  check('итог удалён прямо из списка', (await totalText()) === '', await totalText())

  await go('/books')
  await act(`[...startsWith('li.line', 'Синий банк').querySelectorAll('button')].find((el) => el.textContent.trim() === 'В архив').click();`)
  await sleep(600)
  await go('/entries')
  await act(`
    const row = [...document.querySelectorAll('li.line')].find((el) => el.textContent.includes('120,50'));
    [...row.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Изменить').click();
  `)
  await sleep(500)
  const closedAccount = await picked('Счёт')
  check('операция по архивному счёту открывается со своим счётом, он помечен', closedAccount.startsWith('Синий банк · в архиве'), closedAccount)
  await act(`byText('button', 'Сохранить').click();`)
  await sleep(700)
  const keptAccount = String(await run(`${mergeRows}[0]?.textContent ?? ''`))
  check('и сохраняется с тем же счётом', keptAccount.includes('Синий банк'), keptAccount)
  await act(`byText('button', 'Внести').click();`)
  await sleep(400)
  check('в форме новой записи архивного счёта нет', !(await run(`document.querySelector('.form').textContent.includes('в архиве')`)), '')
  await act(`byText('button', 'Отмена').click();`)
  await go('/books')
  await act(`unfoldAll(document);`)
  await sleep(300)
  await act(`[...startsWith('li.line', 'Синий банк').querySelectorAll('button')].find((el) => el.textContent.trim() === 'Вернуть').click();`)
  await sleep(600)
  await go('/entries')

}

async function debtsScenario() {
  // ── Долги: люди, разовый долг с возвратом, комната с событием и тратой.
  // Экранов долгов тестами не покрыть — их проверяет только этот прогон.
  await go('/debts')
  const debts0 = await screen()
  check('вкладка «Долги» открылась', has(debts0, 'Долги'), line(debts0, 'Долги'))
  check(
    'без пометки «это я» приложение говорит прямо, чего ему не хватает',
    has(debts0, 'Отметьте себя'),
    line(debts0, 'Отметьте себя'),
  )

  // Фолд может быть уже открыт: раскрываем только если кнопки не видно.
  await act(`if (!byText('button', 'Завести человека')) startsWith('.fold__btn', 'Люди').click();`)
  await sleep(400)
  await act(`byText('button', 'Завести человека').click();`)
  await sleep(400)
  await act(`
    set(document.querySelector('.form input'), 'Аня');
    document.querySelector('.form input[type="checkbox"]').click();
  `)
  await sleep(300)
  await act(`byText('button', 'Завести').click();`)
  await sleep(700)

  await act(`byText('button', 'Завести человека').click();`)
  await sleep(400)
  await act(`set(document.querySelector('.form input'), 'Боря');`)
  await sleep(300)
  await act(`byText('button', 'Завести').click();`)
  await sleep(700)

  const people = await screen()
  check('люди завелись, и «я» помечен', has(people, 'это вы'), line(people, 'это вы'))

  // Вторая пометка «я» не ставится: по ней идут все выборки «мои долги».
  await act(`byText('button', 'Завести человека').click();`)
  await sleep(400)
  await act(`
    set(document.querySelector('.form input'), 'Вера');
    document.querySelector('.form input[type="checkbox"]').click();
  `)
  await sleep(300)
  await act(`byText('button', 'Завести').click();`)
  await sleep(500)
  const second = await screen()
  check(
    'вторая пометка «это я» не ставится, и сказано, на ком стоит первая',
    has(second, 'уже стоит на'),
    line(second, 'уже стоит на'),
  )
  await act(`byText('button', 'Отмена').click();`)
  await sleep(400)

  // Важный (Р-56): флажок в форме человека, «★» перед именем в списке.
  await act(`
    const row = [...document.querySelectorAll('li.line')].find((el) => el.textContent.startsWith('Боря'));
    [...row.querySelectorAll('button')].find((el) => el.textContent.includes('Изменить')).click();
  `)
  await sleep(400)
  const starForm = await screen()
  check('в форме человека есть флажок «Важный»', has(starForm, 'Важный'), line(starForm, 'Важный'))
  await act(`
    [...document.querySelectorAll('.form label.check')].find((el) => el.textContent.includes('Важный'))
      .querySelector('input').click();
  `)
  await sleep(300)
  await act(`byText('button', 'Сохранить').click();`)
  await sleep(700)
  const starred = await screen()
  check('важный в списке людей помечен «★»', has(starred, '★ Боря'), line(starred, 'Боря'))

  // ── «Изменить» у другой записи, пока форма открыта (Р-91): в форме та, у
  //    которой нажали, а прежняя в базе цела. Смотрим записи, а не только
  //    экран: порча была молчаливой. К концу шага записи — как до него.
  const stored = (store) => run(`(async () => {
    const base = await new Promise((done, fail) => { const ask = indexedDB.open('zloty'); ask.onsuccess = () => done(ask.result); ask.onerror = () => fail(ask.error); });
    const all = await new Promise((done, fail) => { const ask = base.transaction(${JSON.stringify(store)}).objectStore(${JSON.stringify(store)}).getAll(); ask.onsuccess = () => done(ask.result); ask.onerror = () => fail(ask.error); });
    base.close();
    return all.filter((each) => !each.deleted);
  })()`)
  const pressEdit = (name) => act(`
    const button = [...document.querySelectorAll('li.line')]
      .filter((el) => el.textContent.includes(${JSON.stringify(name)}))
      .flatMap((el) => [...el.querySelectorAll('button')])
      .find((el) => el.textContent.trim() === 'Изменить');
    button.click();
  `)
  /** Дописывает к первому полю формы: чужое имя в поле так и останется чужим. */
  const appendToFirst = (tail) => act(`
    const field = document.querySelector('.form input');
    set(field, field.value + ${JSON.stringify(tail)});
  `)
  const personForm = () => run(`(() => {
    const [name, self, starred] = document.querySelectorAll('.form input');
    return name ? [name.value, self.checked, starred.checked].join('|') : 'формы нет';
  })()`)
  const personIn = (list, id) => {
    const one = (list ?? []).find((each) => each.id === id)
    return one ? [one.name, one.self === true, one.starred === true].join('|') : 'записи нет'
  }

  const peopleBefore = await stored('people')
  const anya = peopleBefore?.find((each) => each.name === 'Аня')
  const borya = peopleBefore?.find((each) => each.name === 'Боря')
  await pressEdit('Боря')
  await sleep(400)
  await pressEdit('Аня')
  await sleep(400)
  const otherPerson = await personForm()
  check('открыт «Боря», «Изменить» у «Ани» — в форме Аня со своими пометками', otherPerson === 'Аня|true|false', String(otherPerson))
  await appendToFirst(' П')
  await sleep(300)
  await act(`byText('button', 'Сохранить').click();`)
  await sleep(700)
  const peopleAfter = await stored('people')
  check(
    'в базе изменилась только Аня, а запись Бори прежняя',
    peopleAfter?.length === peopleBefore?.length &&
      personIn(peopleAfter, anya?.id) === 'Аня П|true|false' &&
      borya !== undefined &&
      JSON.stringify(peopleAfter?.find((each) => each.id === borya.id)) === JSON.stringify(borya),
    JSON.stringify(peopleAfter),
  )

  // От начатого нового человека — к существующему; заодно имя возвращается.
  await act(`byText('button', 'Завести человека').click();`)
  await sleep(400)
  await pressEdit('Аня П')
  await sleep(400)
  const afterNewPerson = await personForm()
  check('«Завести человека», затем «Изменить» у существующего — в форме существующий', afterNewPerson === 'Аня П|true|false', String(afterNewPerson))
  await act(`set(document.querySelector('.form input'), 'Аня');`)
  await sleep(300)
  await act(`byText('button', 'Сохранить').click();`)
  await sleep(700)
  const peopleBack = await stored('people')
  check(
    'и сохранился он, а новый человек не завёлся',
    peopleBack?.length === peopleBefore?.length && personIn(peopleBack, anya?.id) === 'Аня|true|false',
    JSON.stringify(peopleBack),
  )

  // Разовый долг: три поля и дата сегодняшним числом.
  await act(`if (!byText('button', 'Записать долг')) startsWith('.fold__btn', 'Разовые долги').click();`)
  await sleep(400)
  await act(`byText('button', 'Записать долг').click();`)
  await sleep(400)
  await act(`
    const amount = [...document.querySelectorAll('.form input')].find((el) => el.inputMode === 'decimal');
    set(amount, '5000');
  `)
  await sleep(300)
  await act(`byText('button', 'Записать').click();`)
  await sleep(800)

  const lent = await screen()
  check('разовый долг записан и назван суммой', has(lent, '5 000'), line(lent, '5 000'))
  check('и попал в итог «кто кому должен»', has(lent, 'должен вам'), line(lent, 'должен вам'))

  // Разовые долги — группами по человеку, итог в заголовке группы (Р-58).
  const group = await act(`
    const box = document.querySelector('.loan-group');
    return box ? JSON.stringify({ head: box.querySelector(':scope > .line').innerText, lines: box.querySelectorAll('.sub > li').length }) : '';
  `)
  const grouped = group ? JSON.parse(group) : { head: '', lines: 0 }
  check(
    'разовые долги — группой человека: имя и итог в заголовке, долг под ним',
    has(grouped.head, 'Боря') && has(grouped.head, 'должен вам 5 000') && grouped.lines === 1,
    String(group),
  )

  // Возврат частями: остаток считается по возвратам, а не хранится.
  await act(`byText('button', 'Вернули').click();`)
  await sleep(400)
  await act(`
    const box = [...document.querySelectorAll('input')].find((el) => el.placeholder === 'сколько вернули');
    set(box, '2000');
  `)
  await sleep(300)
  await act(`byText('button', 'Записать возврат').click();`)
  await sleep(800)
  const repaid = await screen()
  check('после возврата остаётся 3 000, и видно, сколько вернули', has(repaid, '3 000'), line(repaid, '3 000'))
  check('возврат назван вместе с основанием', has(repaid, 'вернули'), line(repaid, 'вернули'))

  // «Закрытые» разложены по годам и месяцам, всё свёрнуто: раскрывается
  // свёрнутое внутри — сам блок, годы, месяцы, по проходу на уровень.
  // Раскрытое не трогается: тап свернул бы его.
  const unfoldClosed = async (parent) => {
    for (let pass = 0; pass < 3; pass++) {
      await act(`
        const box = startsWith('.fold__btn', ${JSON.stringify(parent)}).closest('section');
        const head = [...box.querySelectorAll('.fold__btn')].find((each) => each.textContent.trim() === 'Закрытые');
        head.closest('section').querySelectorAll('.fold__btn[aria-expanded="false"]').forEach((each) => each.click());
      `)
      await sleep(400)
    }
  }

  // «Вернули всё» (Р-59): один тап — долг в «Закрытых»; «Открыть снова» —
  // обратно с прежним остатком. Тап двойной, без ожидания между кликами
  // (Р-60): записаться должен один возврат — иначе «Открыть снова» ниже
  // снимет лишь один из двух, и долг останется закрытым.
  await act(`
    const button = byText('button', 'Вернули всё');
    button.click();
    button.click();
  `)
  await sleep(800)
  const whole = await act(`
    const box = startsWith('.fold__btn', 'Разовые долги').closest('section');
    return JSON.stringify({
      open: box.querySelectorAll('.loan-group').length,
      closed: !![...box.querySelectorAll('.fold__btn')].find((each) => each.textContent.trim().startsWith('Закрытые')),
    });
  `)
  const closedAll = whole ? JSON.parse(whole) : { open: -1, closed: false }
  check('«Вернули всё» одним тапом закрывает долг', closedAll.open === 0 && closedAll.closed, String(whole))

  await unfoldClosed('Разовые долги')
  const closedLine = await act(`
    const row = byText('button', 'Открыть снова').closest('li');
    return row ? row.innerText : '';
  `)
  check(
    'закрытый долг — в своём месяце, с датой долга и датой расчёта',
    /давали \d\d\.\d\d\.\d{4} · рассчитались \d\d\.\d\d\.\d{4}/.test(String(closedLine)),
    String(closedLine),
  )
  await act(`byText('button', 'Открыть снова').click();`)
  await sleep(800)
  const reopened = await act(`
    const box = document.querySelector('.loan-group');
    return box ? box.innerText : '';
  `)
  check(
    '«Открыть снова» одним тапом возвращает долг в открытые с прежним остатком: после двойного тапа возврат один',
    has(reopened, '3 000') && has(reopened, 'вернули'),
    String(reopened),
  )

  // Удаление долга — на отдельном долге, записанном для этого: узнаётся по
  // заметке. Долг на 3 000 нужен дальше и остаётся.
  await act(`byText('button', 'Записать долг').click();`)
  await sleep(400)
  await act(`
    set([...document.querySelectorAll('.form input')].find((el) => el.inputMode === 'decimal'), '100');
    set(document.querySelector('input[placeholder="за что, если нужно"]'), 'прогон: долг на удаление');
  `)
  await sleep(300)
  await act(`byText('button', 'Записать').click();`)
  await sleep(800)
  const spareLoan = `[...document.querySelectorAll('li.line')].find((el) => el.textContent.includes('прогон: долг на удаление'))`
  const loanMade = await run(`Boolean(${spareLoan})`)
  check('второй долг, на удаление, записался', loanMade === true, String(loanMade))
  await act(`[...${spareLoan}.querySelectorAll('button')].find((each) => each.textContent.trim() === 'Удалить').click();`)
  await sleep(400)
  await act(`[...${spareLoan}.querySelectorAll('button')].find((each) => each.textContent.trim() === 'Точно удалить').click();`)
  await sleep(800)
  const loanGone = await screen()
  check(
    '«Точно удалить» убирает долг с экрана, а долг на 3 000 остаётся',
    !has(loanGone, 'прогон: долг на удаление') && has(loanGone, '3 000'),
    line(loanGone, 'прогон: долг на удаление') || line(loanGone, '3 000'),
  )

  // Комната: заводим на двоих, идём внутрь.
  await act(`if (!byText('button', 'Завести комнату')) startsWith('.fold__btn', 'Комнаты').click();`)
  await sleep(400)
  await act(`byText('button', 'Завести комнату').click();`)
  await sleep(400)
  await act(`
    set(document.querySelector('.form input'), 'Лето');
    [...document.querySelectorAll('.form input[type="checkbox"]')].forEach((box) => {
      if (!box.checked) box.click();
    });
  `)
  await sleep(300)
  await act(`byText('button', 'Завести').click();`)
  await sleep(800)
  const rooms = await screen()
  check('комната завелась', has(rooms, 'Лето'), line(rooms, 'Лето'))

  await act(`byText('a', 'Лето').click();`)
  await sleep(800)
  const room0 = await screen()
  check('комната открылась своим адресом', has(room0, 'События и траты'), line(room0, 'участника'))
  // Число рядом со склонением: `plural` ядра отдаёт форму слова, а не число
  // вместе с ней, и потерянное число не ловит ни сторож цифр, ни проверка
  // на слова. Здесь оно проверяется прямо.
  check(
    'в шапке комнаты число стоит рядом со склонением, а не потерялось',
    /2 участника/.test(room0.replace(/ /g, ' ')),
    line(room0, 'участника'),
  )

  await act(`byText('button', 'Новое событие').click();`)
  await sleep(400)
  await act(`set(document.querySelector('.form input'), 'Корт');`)
  await sleep(300)
  await act(`byText('button', 'Завести').click();`)
  await sleep(800)
  const withEvent = await screen()
  check('событие завелось со своей датой и составом', has(withEvent, 'Корт'), line(withEvent, 'Корт'))

  await act(`byText('button', 'Добавить трату').click();`)
  await sleep(400)
  await act(`
    const fields = [...document.querySelectorAll('.form input')];
    set(fields[0], 'Мячи');
    const amount = fields.find((el) => el.inputMode === 'decimal');
    set(amount, '1000');
  `)
  await sleep(300)
  await act(`byText('button', 'Добавить').click();`)
  await sleep(900)

  const spent = await screen()
  check('трата записана', has(spent, 'Мячи'), line(spent, 'Мячи'))
  check('доли поделены поровну и названы поимённо', has(spent, '500,00'), line(spent, '500,00'))
  check('итог события называет личные расходы и оплаченное', has(spent, 'личные расходы'), line(spent, 'личные расходы'))
  check('и «кто кому должен» посчитан', has(spent, 'Боря → Аня'), line(spent, 'Боря → Аня'))

  // Галочка «перевели» — единственное, что становится записью.
  await act(`byText('button', 'Перевели').click();`)
  await sleep(900)
  const settled = await screen()
  check('после отметки о переводе все в расчёте', has(settled, 'в расчёте'), line(settled, 'в расчёте'))
  await act(`if (!byText('button', 'Записать перевод')) startsWith('.fold__btn', 'Переводы').click();`)
  await sleep(500)
  const transfers = await screen()
  check(
    'а сам перевод стал записью в комнате',
    has(transfers, 'Боря → Аня'),
    line(transfers, 'Боря → Аня'),
  )

  // Удаление перевода — со второго нажатия; «Отмена» возвращает как было.
  // Перевод нужен дальше — на нём только «Отмена».
  const transferRow = `[...document.querySelectorAll('li.line')].find((el) =>
    el.textContent.includes('Боря → Аня') && [...el.querySelectorAll('button')].length > 0)`
  await act(`[...${transferRow}.querySelectorAll('button')].find((each) => each.textContent.trim() === 'Удалить').click();`)
  await sleep(400)
  const transferAsk = await run(`(() => { const row = ${transferRow}; return row ? row.textContent : '' })()`)
  check(
    'удаление перевода спрашивает второй раз, перевод на месте',
    String(transferAsk).includes('Точно удалить') && String(transferAsk).includes('Отмена'),
    String(transferAsk),
  )
  await act(`[...${transferRow}.querySelectorAll('button')].find((each) => each.textContent.trim() === 'Отмена').click();`)
  await sleep(400)
  const transferBack = await run(`(() => { const row = ${transferRow}; return row ? row.textContent : '' })()`)
  check(
    '«Отмена» возвращает «Удалить» у перевода',
    String(transferBack).includes('Удалить') && !String(transferBack).includes('Точно'),
    String(transferBack),
  )

  // «Точно удалить» — на отдельном переводе, записанном руками: узнаётся по
  // тому, куда перевели.
  await act(`byText('button', 'Записать перевод').click();`)
  await sleep(400)
  await act(`
    const form = document.querySelector('input[placeholder="на Сбер, если нужно"]').closest('.form');
    set(form.querySelector('input[inputmode="decimal"]'), '100');
    set(form.querySelector('input[placeholder="на Сбер, если нужно"]'), 'прогон: на удаление');
    [...form.querySelectorAll('button')].find((each) => each.textContent.trim() === 'Записать').click();
  `)
  await sleep(800)
  const spareTransfer = `[...document.querySelectorAll('li.line')].find((el) => el.textContent.includes('прогон: на удаление'))`
  const transferMade = await run(`Boolean(${spareTransfer})`)
  check('второй перевод, на удаление, записался', transferMade === true, String(transferMade))
  await act(`[...${spareTransfer}.querySelectorAll('button')].find((each) => each.textContent.trim() === 'Удалить').click();`)
  await sleep(400)
  await act(`[...${spareTransfer}.querySelectorAll('button')].find((each) => each.textContent.trim() === 'Точно удалить').click();`)
  await sleep(800)
  const transferGone = await screen()
  const transferKept = await run(`(() => { const row = ${transferRow}; return row ? row.textContent : '' })()`)
  check(
    '«Точно удалить» убирает перевод с экрана, а первый перевод остаётся',
    !has(transferGone, 'прогон: на удаление') && String(transferKept).includes('Удалить'),
    line(transferGone, 'прогон: на удаление') || String(transferKept),
  )

  // ── Доля весом (Р-33): «Ане две порции, Боре одна».
  await go('/debts')
  await sleep(400)
  await act(`byText('a', 'Лето').click();`)
  await sleep(800)
  await act(`byText('button', 'Добавить трату').click();`)
  await sleep(400)
  await act(`
    const fields = [...document.querySelectorAll('.form input')];
    set(fields[0], 'Пицца');
    set(fields.find((el) => el.inputMode === 'decimal'), '900');
    const how = [...document.querySelectorAll('.form select')].find((each) =>
      [...each.options].some((option) => option.value === 'weights'));
    set(how, 'weights');
    how.dispatchEvent(new Event('change', { bubbles: true }));
    // Платит Боря, а не Аня, как за «Мячи»: ниже по плательщику видно, чья форма.
    const payer = [...document.querySelectorAll('.form select')].find((each) =>
      [...each.options].some((option) => option.textContent.trim() === 'Боря'));
    set(payer, [...payer.options].find((option) => option.textContent.trim() === 'Боря').value);
    payer.dispatchEvent(new Event('change', { bubbles: true }));
  `)
  await sleep(400)
  await act(`set(document.querySelector('input[aria-label="вес у Аня"]'), '2');`)
  await sleep(300)
  await act(`byText('button', 'Добавить').click();`)
  await sleep(900)
  const weighted = await screen()
  check('трата весами подписана словом «весами»', has(weighted, 'весами'), line(weighted, 'весами'))
  check(
    'доли по весам два к одному: 600 и 300',
    /Аня 600,00/.test(weighted.replace(/ /g, ' ')) && /Боря 300,00/.test(weighted.replace(/ /g, ' ')),
    line(weighted, 'Боря 300'),
  )

  // Правка открывается с записанным, а не с пустой суммой.
  await act(`
    const row = [...document.querySelectorAll('li.line')].find((el) => el.textContent.includes('Пицца'));
    [...row.querySelectorAll('button')].find((each) => each.textContent.trim() === 'Изменить').click();
  `)
  await sleep(500)
  const opened = await run(`
    (() => {
      const amount = [...document.querySelectorAll('.form input')].find((el) => el.inputMode === 'decimal');
      const weight = document.querySelector('input[aria-label="вес у Аня"]');
      return (amount ? amount.value : '') + '|' + (weight ? weight.value : '');
    })()
  `)
  check('правка траты открывается с суммой и весом, а не с пустыми полями', opened === '900|2', String(opened))

  // Форма «Пиццы» открыта — «Изменить» у «Мячей» (Р-91): в форме «Мячи» со
  // своими суммой, плательщиком и делением, и пишется только эта запись.
  const spendForm = () => run(`(() => {
    const fields = [...document.querySelectorAll('.form input')];
    if (fields.length === 0) return 'формы нет';
    const selects = [...document.querySelectorAll('.form select')];
    const how = selects.find((each) => [...each.options].some((option) => option.value === 'weights'));
    const payer = selects.find((each) => each !== how);
    return [fields[0].value, fields.find((el) => el.inputMode === 'decimal').value,
      payer.selectedOptions[0]?.textContent.trim(), how.value].join('|');
  })()`)
  /** Запись траты без названия и отметки времени — то, что правка названия не трогает. */
  const spendRest = (spend) => {
    if (!spend) return 'записи нет'
    const { title, updatedAt, ...rest } = spend
    return JSON.stringify(Object.entries(rest).sort(([a], [b]) => (a < b ? -1 : 1)))
  }
  const spendsBefore = await stored('roomSpends')
  const balls = spendsBefore?.find((each) => each.title === 'Мячи')
  const pizza = spendsBefore?.find((each) => each.title === 'Пицца')
  await pressEdit('Мячи')
  await sleep(500)
  const otherSpend = await spendForm()
  check(
    'открыта «Пицца», «Изменить» у «Мячей» — в форме «Мячи»: своя сумма, плательщик и деление',
    otherSpend === 'Мячи|1000|Аня|equal',
    String(otherSpend),
  )
  await appendToFirst(' П')
  await sleep(300)
  await act(`byText('button', 'Сохранить').click();`)
  await sleep(800)
  const spendsAfter = await stored('roomSpends')
  const ballsAfter = spendsAfter?.find((each) => each.id === balls?.id)
  check(
    'в базе изменились только «Мячи», а запись «Пиццы» прежняя',
    spendsAfter?.length === spendsBefore?.length &&
      ballsAfter?.title === 'Мячи П' &&
      spendRest(ballsAfter) === spendRest(balls) &&
      pizza !== undefined &&
      JSON.stringify(spendsAfter?.find((each) => each.id === pizza.id)) === JSON.stringify(pizza),
    JSON.stringify(spendsAfter),
  )

  // От начатой новой траты — к существующей; заодно название возвращается.
  await act(`byText('button', 'Добавить трату').click();`)
  await sleep(400)
  await pressEdit('Мячи П')
  await sleep(500)
  const afterNewSpend = await spendForm()
  check(
    '«Добавить трату», затем «Изменить» у существующей — в форме существующая',
    afterNewSpend === 'Мячи П|1000|Аня|equal',
    String(afterNewSpend),
  )
  await act(`set(document.querySelector('.form input'), 'Мячи');`)
  await sleep(300)
  await act(`byText('button', 'Сохранить').click();`)
  await sleep(800)
  const spendsBack = await stored('roomSpends')
  const ballsBack = spendsBack?.find((each) => each.id === balls?.id)
  check(
    'и сохранилась она, а новая трата не завелась',
    spendsBack?.length === spendsBefore?.length && ballsBack?.title === 'Мячи' && spendRest(ballsBack) === spendRest(balls),
    JSON.stringify(spendsBack),
  )

  // Удаление траты — со второго нажатия: первое только спрашивает.
  const pizzaRow = `[...document.querySelectorAll('li.line')].find((el) => el.textContent.includes('Пицца'))`
  await act(`[...${pizzaRow}.querySelectorAll('button')].find((each) => each.textContent.trim() === 'Удалить').click();`)
  await sleep(400)
  const pizzaAsk = await run(`(() => { const row = ${pizzaRow}; return row ? row.textContent : '' })()`)
  check(
    'удаление траты спрашивает второй раз, трата на месте',
    String(pizzaAsk).includes('Пицца') && String(pizzaAsk).includes('Точно удалить'),
    String(pizzaAsk),
  )
  await act(`[...${pizzaRow}.querySelectorAll('button')].find((each) => each.textContent.trim() === 'Точно удалить').click();`)
  await sleep(700)
  const pizzaGone = await screen()
  check('после «Точно удалить» трата удалена', !has(pizzaGone, 'Пицца'), line(pizzaGone, 'Пицца'))

  // ── Связь операции с тратой (Р-31): в расход входит доля, а не сумма.
  await go('/entries')
  await sleep(400)
  await act(`byText('button', 'Внести').click();`)
  await sleep(500)
  await act(`
    const amount = document.querySelector('input[placeholder="1234,56"]');
    set(amount, '1000');
    const category = [...document.querySelectorAll('select')].find((each) =>
      [...each.options].some((option) => option.textContent.trim() === 'Еда'));
    set(category, [...category.options].find((option) => option.textContent.trim() === 'Еда').value);
    category.dispatchEvent(new Event('change', { bubbles: true }));
  `)
  await sleep(300)
  await act(`byText('button', 'Записать').click();`)
  await sleep(800)

  // Деньги печатаются неразрывными пробелами, и поиск по обычному не найдёт
  // ничего. Берётся та строка, у которой есть кнопка «Связать»: итог периода
  // с той же суммой её не имеет.
  await act(`
    const flat = (el) => el.textContent.replace(/ | /g, ' ');
    const row = [...document.querySelectorAll('li.line')].find((el) =>
      flat(el).includes('1 000,00') &&
      [...el.querySelectorAll('button')].some((each) => each.textContent.trim() === 'Связать'));
    [...row.querySelectorAll('button')].find((each) => each.textContent.trim() === 'Связать').click();
  `)
  await sleep(600)
  const picker = await screen()
  check('выбор связи предлагает траты комнат', has(picker, 'Мячи'), line(picker, 'Мячи'))

  await act(`
    const pick = [...document.querySelectorAll('select')].find((each) =>
      [...each.options].some((option) => option.textContent.includes('Мячи')));
    set(pick, [...pick.options].find((option) => option.textContent.includes('Мячи')).value);
    pick.dispatchEvent(new Event('change', { bubbles: true }));
  `)
  await sleep(300)
  await act(`byText('button', 'Сохранить').click();`)
  await sleep(900)

  const linked = await screen()
  check('связанная операция показывает свою долю рядом с суммой банка', has(linked, 'своя доля'), line(linked, 'своя доля'))
  check(
    'доля — половина траты, и сумма банка не подменена',
    /своя доля 500,00/.test(linked.replace(/ /g, ' ')) && has(linked, '1 000,00'),
    line(linked, 'своя доля'),
  )

  // Вторая операция той же траты (Р-72): пометка в списке и пояснение под ним.
  // Связь не записывается: дальше прогон считает связи комнаты.
  await act(`byText('button', 'Связать').click();`)
  await sleep(600)
  const takenLabel = await run(`(() => {
    const pick = [...document.querySelectorAll('select')].find((each) =>
      [...each.options].some((option) => option.textContent.includes('Мячи')));
    return pick ? [...pick.options].find((option) => option.textContent.includes('Мячи')).textContent : 'списка нет';
  })()`)
  check('трата другой операции в «Связать» помечена', takenLabel.endsWith('уже связана'), takenLabel)
  await act(`
    const pick = [...document.querySelectorAll('select')].find((each) =>
      [...each.options].some((option) => option.textContent.includes('Мячи')));
    set(pick, [...pick.options].find((option) => option.textContent.includes('Мячи')).value);
    pick.dispatchEvent(new Event('change', { bubbles: true }));
  `)
  await sleep(300)
  const takenHint = await screen()
  check(
    'выбрать её можно, и сказано, что доля поделится',
    has(takenHint, 'Эта трата уже связана с другой операцией'),
    line(takenHint, 'уже связана'),
  )
  await act(`byText('button', 'Отмена').click();`)
  await sleep(400)

  // ── Удаление закрытой комнаты (Р-57): у открытой кнопки нет, со связью
  //    с учётом — отказ с числом связей, без связей — подтверждение и
  //    возврат на «Долги».
  const closedRooms = `
    if (!byText('button', 'Завести комнату')) startsWith('.fold__btn', 'Комнаты').click();
  `
  const pressInRow = (name, label) => `
    const row = [...document.querySelectorAll('li.line')].find((el) =>
      el.textContent.includes(${JSON.stringify(name)}) &&
      [...el.querySelectorAll('button')].some((each) => each.textContent.trim() === ${JSON.stringify(label)}));
    [...row.querySelectorAll('button')].find((each) => each.textContent.trim() === ${JSON.stringify(label)}).click();
  `
  const unfoldRemove = `if (!byText('button', 'Удалить комнату')) startsWith('.fold__btn', 'Удаление').click();`

  await go('/debts')
  await sleep(400)
  await act(closedRooms)
  await sleep(400)
  await act(`byText('a', 'Лето').click();`)
  await sleep(800)
  const openRoom = await run(`!![...document.querySelectorAll('.fold__btn')].find((el) => el.textContent.trim() === 'Удаление')`)
  check('у открытой комнаты удаления нет', openRoom === false, String(openRoom))

  await go('/debts')
  await sleep(400)
  await act(pressInRow('Лето', 'Закрыть'))
  await sleep(800)
  await unfoldClosed('Комнаты')
  await act(`byText('a', 'Лето').click();`)
  await sleep(800)
  await act(unfoldRemove)
  await sleep(600)
  await act(`byText('button', 'Удалить комнату').click();`)
  await sleep(500)
  const refused = await screen()
  check(
    'комнату со связью с учётом удалить нельзя, и сказано, со сколькими операциями',
    has(refused, 'Связана с 1 операцией учёта — удалить нельзя'),
    line(refused, 'Связана'),
  )
  check('держат одни операции — совет снять связь есть', has(refused, 'Сначала снимите связь в операциях'), line(refused, 'Связана'))
  check('и подтверждения удаления у неё нет', !has(refused, 'Да, удалить'), line(refused, 'Да, удалить'))

  // Лето возвращается открытым: дальше по прогону она нужна как была.
  await go('/debts')
  await sleep(400)
  await unfoldClosed('Комнаты')
  await act(pressInRow('Лето', 'Открыть'))
  await sleep(800)

  // Комната без связей: заводим, даём ей событие, закрываем и удаляем.
  await act(closedRooms)
  await sleep(400)
  await act(`byText('button', 'Завести комнату').click();`)
  await sleep(400)
  await act(`
    set(document.querySelector('.form input'), 'Дача');
    [...document.querySelectorAll('.form input[type="checkbox"]')].forEach((box) => {
      if (!box.checked) box.click();
    });
  `)
  await sleep(300)
  await act(`byText('button', 'Завести').click();`)
  await sleep(800)
  await act(`byText('a', 'Дача').click();`)
  await sleep(800)
  await act(`byText('button', 'Новое событие').click();`)
  await sleep(400)
  await act(`set(document.querySelector('.form input'), 'Шашлык');`)
  await sleep(300)
  await act(`byText('button', 'Завести').click();`)
  await sleep(800)

  // Удаление события — со второго нажатия: удалённое прячет и свои траты.
  // Событие нужно дальше, для удаления комнаты, — на нём только «Отмена».
  await act(`byText('button', 'Удалить').click();`)
  await sleep(400)
  const eventAsk = await screen()
  check(
    'удаление события спрашивает второй раз, событие на месте',
    has(eventAsk, 'Точно удалить') && has(eventAsk, 'Шашлык') && !has(eventAsk, 'Изменить событие'),
    line(eventAsk, 'Точно удалить'),
  )
  await act(`byText('button', 'Отмена').click();`)
  await sleep(400)
  const eventBack = await screen()
  check(
    '«Отмена» возвращает кнопки события',
    has(eventBack, 'Изменить событие') && !has(eventBack, 'Точно удалить'),
    line(eventBack, 'Изменить событие'),
  )

  // «Точно удалить» — на втором событии, заведённом для этого. Второе
  // событие может прийти свёрнутым: раскрывается его блок, и кнопки
  // ищутся только в нём.
  await act(`byText('button', 'Новое событие').click();`)
  await sleep(400)
  await act(`set(document.querySelector('.form input'), 'Баня');`)
  await sleep(300)
  await act(`byText('button', 'Завести').click();`)
  await sleep(800)
  const spareEvent = `byText('.fold__btn', 'Баня')`
  const eventMade = await act(`return Boolean(${spareEvent});`)
  check('второе событие, на удаление, завелось', eventMade === true, String(eventMade))
  await act(`
    const head = ${spareEvent};
    if (head.getAttribute('aria-expanded') === 'false') head.click();
  `)
  await sleep(400)
  await act(`[...${spareEvent}.closest('section').querySelectorAll('button')].find((each) => each.textContent.trim() === 'Удалить').click();`)
  await sleep(400)
  await act(`[...${spareEvent}.closest('section').querySelectorAll('button')].find((each) => each.textContent.trim() === 'Точно удалить').click();`)
  await sleep(800)
  const eventGone = await screen()
  check(
    '«Точно удалить» убирает событие с экрана, а «Шашлык» остаётся',
    !has(eventGone, 'Баня') && has(eventGone, 'Шашлык'),
    line(eventGone, 'Баня'),
  )

  // Удалённое обязано не вернуться после перезагрузки: с экрана запись
  // уходит сразу, а до базы удаление могло и не дойти. Одна перезагрузка
  // после всех удалений; рядом с каждым — соседняя запись того же экрана,
  // чтобы пустой экран не сошёл за удаление.
  await send('Page.navigate', { url: APP })
  await waitFor(`(document.querySelector('#root')?.innerText ?? '').includes('Месяц')`, 20_000)
  await sleep(1000)

  await go('/debts')
  await sleep(400)
  const debtsReloaded = await screen()
  check(
    'после перезагрузки удалённого долга нет, а долг на 3 000 на месте',
    !has(debtsReloaded, 'прогон: долг на удаление') && has(debtsReloaded, '3 000'),
    line(debtsReloaded, 'прогон: долг на удаление') || line(debtsReloaded, '3 000'),
  )

  await act(`byText('a', 'Лето').click();`)
  await sleep(800)
  await act(`if (!byText('button', 'Записать перевод')) startsWith('.fold__btn', 'Переводы').click();`)
  await sleep(500)
  const summerReloaded = await screen()
  check(
    'после перезагрузки удалённого перевода нет, а «Боря → Аня» на месте',
    !has(summerReloaded, 'прогон: на удаление') && has(summerReloaded, 'Боря → Аня'),
    line(summerReloaded, 'прогон: на удаление') || line(summerReloaded, 'Боря → Аня'),
  )
  check(
    'после перезагрузки удалённой траты «Пицца» нет, а «Мячи» на месте',
    !has(summerReloaded, 'Пицца') && has(summerReloaded, 'Мячи'),
    line(summerReloaded, 'Пицца') || line(summerReloaded, 'Мячи'),
  )

  await go('/debts')
  await sleep(400)
  await act(`byText('a', 'Дача').click();`)
  await sleep(800)
  const dachaReloaded = await screen()
  check(
    'после перезагрузки удалённого события «Баня» нет, а «Шашлык» на месте',
    !has(dachaReloaded, 'Баня') && has(dachaReloaded, 'Шашлык'),
    line(dachaReloaded, 'Баня') || line(dachaReloaded, 'Шашлык'),
  )

  await go('/debts')
  await sleep(400)
  await act(pressInRow('Дача', 'Закрыть'))
  await sleep(800)
  await unfoldClosed('Комнаты')
  await act(`byText('a', 'Дача').click();`)
  await sleep(800)
  await act(unfoldRemove)
  await sleep(600)
  await act(`byText('button', 'Удалить комнату').click();`)
  await sleep(500)
  const asked = await screen()
  check(
    'удаление спрашивает второй раз и называет, что уйдёт',
    has(asked, 'Удалить комнату «Дача», 1 событие, 0 трат, 0 переводов? Это не отменить'),
    line(asked, 'Удалить комнату «'),
  )
  await act(`byText('button', 'Да, удалить').click();`)
  await sleep(900)
  const afterRemove = await screen()
  const where = await run('location.hash')
  check('после удаления — снова «Долги»', where === '#/debts', String(where))
  check('удалённой комнаты в «Долгах» нет', !has(afterRemove, 'Дача'), line(afterRemove, 'Дача'))
  check('а комната со связью осталась', has(afterRemove, 'Лето'), line(afterRemove, 'Лето'))

}

/**
 * Опечатка в годе и лишний снимок (Р-99): вопрос о дате, «Удалить» → «Точно
 * удалить» во «Всех снимках» и возврат из «Недавно удалённого». Начинается
 * и кончается на «Капитале» с двумя снимками: 01.09 и сегодняшним.
 */
async function oddSnapshotScenario(netNow, netBefore) {
  const ODD = '24.12.2062'
  const heading = () => run(`[...document.querySelectorAll('.block h2')].map((el) => el.textContent.trim()).find((text) => text.startsWith('Капитал на')) ?? ''`)
  const DATE_FIELD = `document.querySelector('.form input[type="date"]')`
  const SUM = `document.querySelector('.snapshot-row input[inputmode="decimal"]')`
  const POINTS = `[...document.querySelectorAll('.fold__btn')].find((el) => el.textContent.trim().startsWith('Все снимки'))?.closest('section')`
  const press = async (label) => {
    await act(`byText('button', ${JSON.stringify(label)}).click();`)
    await sleep(700)
  }
  const drop = async (day) => {
    await act(`${POINTS}.querySelector('.fold__btn[aria-expanded="false"]')?.click();`)
    await sleep(300)
    for (const label of ['Удалить', 'Точно удалить']) {
      await act(`
        const row = [...${POINTS}.querySelectorAll('li.line')].find((el) => el.textContent.includes('${day}'));
        [...row.querySelectorAll('button')].find((el) => el.textContent.trim() === '${label}').click();
      `)
      await sleep(500)
    }
    await sleep(500)
  }
  const openDeletedList = async () => {
    await go('/settings')
    await act(`
      const fold = startsWith('.fold__btn', 'Недавно удалённое');
      if (fold.getAttribute('aria-expanded') === 'false') fold.click();
    `)
    await waitFor(`document.querySelector('.deleted__row')`)
  }
  /** «Вернуть» у снимка этой даты; отдаёт, сколько строк об остатках было в списке. */
  const restore = async (day) => {
    await openDeletedList()
    const rows = `[...document.querySelectorAll('.deleted__row')].filter((el) => el.textContent.includes('Остаток: '))`
    const count = await run(`${rows}.length`)
    await act(`${rows}.find((el) => el.textContent.includes('${day}')).querySelector('.btn').click();`)
    await waitFor(`document.body.innerText.includes('Вернулось: ')`)
    await go('/capital')
    await sleep(500)
    return count
  }

  await press('Новый снимок')
  await act(`set(${SUM}, '13000'); set(${DATE_FIELD}, '2062-12-24');`)
  await sleep(300)
  await press('Записать снимок')
  const asked = await screen()
  check(
    'снимок на 2062 год — вопрос с датой, не записан',
    has(asked, `«Капитал» будет открываться на ${ODD}`) && has(asked, 'Записать всё равно') && (await heading()) === `Капитал на ${TODAY_SHOWN}`,
    line(asked, ODD),
  )
  await press('Исправить дату')
  const fixing = JSON.parse(await run(`JSON.stringify({ date: ${DATE_FIELD}?.value, sum: ${SUM}?.value, focus: document.activeElement === ${DATE_FIELD} })`))
  check(
    '«Исправить дату» — форма с вписанным, вопроса нет',
    fixing.date === '2062-12-24' && fixing.sum === '13000' && fixing.focus && !has(await screen(), 'Записать всё равно'),
    JSON.stringify(fixing),
  )
  await press('Записать снимок')
  await press('Записать всё равно')
  await sleep(500)
  const netOdd = await netNow()
  check('«Записать всё равно» — снимок записан и открыт', (await heading()) === `Капитал на ${ODD}` && netOdd !== netBefore, `${await heading()}, ${netOdd}`)

  await drop(ODD)
  check('снимок удалён — «Капитал» снова на прежней дате, итог прежний', (await heading()) === `Капитал на ${TODAY_SHOWN}` && (await netNow()) === netBefore, `${await heading()}, ${await netNow()}`)
  await restore(ODD)
  check('«Вернуть» — снимок на месте целиком, капитал тот же, что до удаления', (await heading()) === `Капитал на ${ODD}` && (await netNow()) === netOdd, `${await heading()}, ${await netNow()}`)
  await drop(ODD)

  // Единственный снимок: экран пуст. Сегодняшний за прогон переписывали не раз —
  // в списке он одной строкой, без заменённых версий.
  await drop(TODAY_SHOWN)
  check('удалён открытый — открылся последний из оставшихся', (await heading()) === 'Капитал на 01.09.2026', await heading())
  await drop('01.09.2026')
  check('удалён единственный — «Снимков ещё нет»', has(await screen(), 'Снимков ещё нет'))
  const rows = await restore('01.09.2026')
  check('в «Недавно удалённом» — по строке на снимок, заменённых версий нет', rows === 3, `строк ${rows}`)
  check('возвращён снимок на 01.09, его заметка была цела', (await heading()) === 'Капитал на 01.09.2026' && has(await screen(), 'прогон: заметка из файла'), await heading())
  await restore(TODAY_SHOWN)
  check('возвращён и сегодняшний — капитал прежний', (await heading()) === `Капитал на ${TODAY_SHOWN}` && (await netNow()) === netBefore, `${await heading()}, ${await netNow()}`)

  // Операция: та же опечатка. Не записывается — месяц проверять незачем.
  await go('/entries')
  await press('Внести')
  await act(`
    set(document.querySelector('input[placeholder="1234,56"]'), '70');
    set(${DATE_FIELD}, '2062-12-24');
    const category = [...document.querySelectorAll('.form .field')].find((el) => el.textContent.trim().startsWith('Категория')).querySelector('select');
    set(category, category.options[1].value);
    category.dispatchEvent(new Event('change', { bubbles: true }));
  `)
  await sleep(300)
  await press('Записать')
  const entryAsked = await screen()
  check('операция на 2062 год — вопрос с её месяцем', has(entryAsked, 'декабрь 2062') && has(entryAsked, 'Записать всё равно'), line(entryAsked, '2062'))
  await press('Исправить дату')
  await press('Отмена')
  await go('/capital')
  await sleep(500)
}

async function capitalScenario() {
  // ── Капитал (Этап 4): снимки, курсы через доллар, отложенный платёж,
  //    заметки, «Новый снимок» строкой. Экран тестами не покрыть — только
  //    прогоном. Проверяются сами числа, а не слова рядом с ними: слова
  //    остаются верными, когда число посчитано неверно (Журнал 22.09.2026).
  //    Всё выдумано (CLAUDE.md, «Личные данные»).
  await go('/capital')
  const capital0 = await screen()
  check('вкладка «Капитал» открылась и честно пуста', has(capital0, 'Снимков ещё нет'), line(capital0, 'Снимков'))

  // Капитал на 01.09 — до всех долгов прогона (они заведены сегодня), так что
  // итог считается в уме: 12 000 + 0,01 BTC × 50 000 $ × 90 + 100 $ × 90 − 5 000.
  const CAPITAL = JSON.stringify({
    format: 'zloty-import',
    version: 1,
    currencies: [
      { code: 'USD', name: 'Доллар', decimals: 2 },
      { code: 'BTC', name: 'Биткойн', decimals: 8, unit: { name: 'mBTC', factor: 100000 } },
    ],
    accounts: [
      { name: 'Кошелёк', currency: 'BTC', kind: 'savings' },
      { name: 'Площадка', currency: 'USD', kind: 'investment' },
    ],
    rates: [
      { date: '2026-09-01', from: 'USD', to: 'RUB', rate: 90 },
      { date: '2026-09-01', from: 'BTC', to: 'USD', rate: 50000 },
    ],
    balances: [
      { account: 'Синий банк', date: '2026-09-01', part: 'на счёте', amount: 12000 },
      { account: 'Синий банк', date: '2026-09-01', part: 'кредитка', amount: 5000, deferred: true },
      { account: 'Кошелёк', date: '2026-09-01', amount: 0.01 },
      { account: 'Площадка', date: '2026-09-01', amount: 100 },
    ],
    notes: [{ date: '2026-09-01', text: 'прогон: заметка из файла' }],
  })
  await go('/import')
  await act(`set(document.querySelector('.import__text'), ${JSON.stringify(CAPITAL)});`)
  await sleep(300)
  await act(`byText('button', 'Разобрать').click();`)
  await sleep(700)
  const capitalPlan = await screen()
  check(
    'сводка называет снимки и заметки числом',
    /4\s+снимка/.test(capitalPlan.replace(/ /g, ' ')) && /1\s+заметка/.test(capitalPlan.replace(/ /g, ' ')),
    line(capitalPlan, 'Добавится'),
  )
  await act(`startsWith('button', 'Загрузить ').click();`)
  await sleep(900)

  await go('/capital')
  await sleep(500)
  const capital1 = (await screen()).replace(/ /g, ' ')
  check('капитал на дату снимка — 61 000 ₽', has(capital1, 'Капитал на 01.09.2026') && has(capital1, '61 000,00 ₽'), line(capital1, '61 000'))
  check('сбережения — как лежат, кредитка внутри: 57 000 ₽', /Сбережения[\s\S]{0,40}57 000,00 ₽/.test(capital1), line(capital1, '57 000'))
  check('вложения — доллары по 90: 9 000 ₽', /Вложения[\s\S]{0,40}9 000,00 ₽/.test(capital1), line(capital1, '9 000,00'))
  check('отложенный платёж — своей строкой и с минусом', has(capital1, '−5 000,00 ₽'), line(capital1, '−5 000'))
  check('биткойн — через доллар, и оба курса названы (Р-37)', has(capital1, '50 000 USD за BTC и 90 RUB за USD'), line(capital1, 'за BTC'))
  check('счета без снимка названы, а не пропали', has(capital1, 'без снимка, в итог не входят') && has(capital1, 'Наличные'), line(capital1, 'без снимка'))
  check('заметка из файла — у своей даты', has(capital1, 'прогон: заметка из файла'), line(capital1, 'прогон: заметка'))
  check('первая точка сравнивать не с чем', has(capital1, 'первый снимок — сравнивать не с чем'), line(capital1, 'первый снимок'))

  // «Новый снимок» строкой: поля — прошлыми значениями, в единице показа.
  await act(`byText('button', 'Новый снимок').click();`)
  await sleep(500)
  const form = await act(`
    const rows = [...document.querySelectorAll('.snapshot-row')];
    const wallet = rows.find((row) => row.textContent.includes('Кошелёк'));
    return JSON.stringify({ wallet: wallet?.querySelector('input[inputmode="decimal"]')?.value ?? null, same: wallet?.textContent.includes('как в прошлый раз') ?? false });
  `)
  const prefilled = JSON.parse(form ?? '{}')
  check('поле кошелька заполнено прошлым снимком в mBTC: 10', prefilled.wallet === '10', String(prefilled.wallet))
  check('и нетронутая строка так и названа', prefilled.same === true, String(prefilled.same))

  await act(`
    const rows = [...document.querySelectorAll('.snapshot-row')];
    const platform = rows.find((row) => row.textContent.includes('Площадка'));
    set(platform.querySelector('input[inputmode="decimal"]'), '110');
  `)
  await sleep(300)
  await act(`byText('button', 'Записать снимок').click();`)
  await sleep(900)
  const capital2 = (await screen()).replace(/ /g, ' ')
  const todayShown = TODAY_SHOWN
  check('снимок записан строкой на сегодня, и открыт он', has(capital2, `Капитал на ${todayShown}`), line(capital2, 'Капитал на'))
  check('площадка по новому снимку: 110 $ × 90 = 9 900 ₽', /Площадка[\s\S]{0,80}9 900,00 ₽/.test(capital2), line(capital2, '9 900'))
  check('сравнение с прошлым снимком — числом', has(capital2, 'к 01.09.2026 — было 61 000,00 ₽'), line(capital2, 'к 01.09.2026'))

  // Стёртая сумма (Р-78): вопрос под полем, без ответа не пишется, «Ноль»
  // уменьшает капитал. Потом сумма возвращается — дальше она нужна.
  const PLATFORM = `[...document.querySelectorAll('.snapshot-row')].find((row) => row.textContent.includes('Площадка'))`
  const netNow = async () => {
    const text = await run(`document.querySelector('.big')?.textContent ?? ''`)
    return Number(String(text).replace(/[^\d,−-]/g, '').replace('−', '-').replace(',', '.'))
  }
  const typePlatform = async (value) => {
    await act(`set(${PLATFORM}.querySelector('input[inputmode="decimal"]'), '${value}');`)
    await sleep(300)
  }
  const netBefore = await netNow()
  await act(`byText('button', 'Новый снимок').click();`)
  await sleep(500)
  check('пустого поля, где суммы не было, форма не спрашивает', !has(await screen(), 'Как было —'), '')
  await typePlatform('')
  const erasedRow = String(await run(`${PLATFORM}?.textContent ?? ''`))
  check('стёрли сумму — под полем «Как было — 110» и «Ноль»', has(erasedRow, 'Как было — 110') && has(erasedRow, 'Ноль'), erasedRow)
  await act(`byText('button', 'Записать снимок').click();`)
  await sleep(700)
  const unanswered = await screen()
  check(
    'без выбора снимок не пишется, счёт назван',
    has(unanswered, 'Площадка: пусто — как было или ноль?') && has(unanswered, 'Записать снимок') && (await netNow()) === netBefore,
    line(unanswered, 'Площадка: '),
  )
  await act(`[...${PLATFORM}.querySelectorAll('button')].find((el) => el.textContent.startsWith('Как было')).click();`)
  await sleep(300)
  const returned = await run(`${PLATFORM}.querySelector('input[inputmode="decimal"]').value`)
  const answered = await screen()
  check(
    '«Как было» возвращает сумму, вопроса и отказа больше нет',
    returned === '110' && !has(answered, 'Как было —') && !has(answered, 'Площадка: пусто'),
    String(returned),
  )
  await typePlatform('  ')
  await act(`[...${PLATFORM}.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Ноль').click();`)
  await sleep(300)
  await act(`byText('button', 'Записать снимок').click();`)
  await sleep(900)
  const netZero = await netNow()
  check('«Ноль» записан: капитал меньше на 9 900 ₽', Math.round((netBefore - netZero) * 100) === 990000, `было ${netBefore}, стало ${netZero}`)
  await act(`byText('button', 'Новый снимок').click();`)
  await sleep(500)
  await typePlatform('110')
  await act(`byText('button', 'Записать снимок').click();`)
  await sleep(900)
  check('сумма внесена обратно — капитал прежний', (await netNow()) === netBefore, `было ${netBefore}, стало ${await netNow()}`)

  // Погашенная кредитка (Р-83): ноль, в следующем снимке — снова «Отложенный
  // платёж», и новый долг вычитается. Долг прежний — капитал возвращается.
  const CARD = `[...document.querySelectorAll('.snapshot-row')].find((row) => row.textContent.includes('Синий банк'))?.querySelectorAll('.row')[1]`
  const writeCard = async (value) => {
    await act(`set(${CARD}.querySelector('input[inputmode="decimal"]'), '${value}');`)
    await sleep(300)
    await act(`byText('button', 'Записать снимок').click();`)
    await sleep(900)
  }
  await act(`byText('button', 'Новый снимок').click();`)
  await sleep(500)
  await writeCard('0')
  const netPaid = await netNow()
  check('кредитка погашена — капитал больше на 5 000 ₽', Math.round((netPaid - netBefore) * 100) === 500000, `было ${netBefore}, стало ${netPaid}`)
  await act(`byText('button', 'Новый снимок').click();`)
  await sleep(500)
  const cardText = String(await run(`${CARD}?.textContent ?? ''`))
  check('погашенная кредитка — всё ещё «Отложенный платёж», «К возврату»', has(cardText, 'Отложенный платёж') && has(cardText, 'К возврату'), cardText)
  await writeCard('5000')
  check('новый долг вычтен из капитала, а не прибавлен', (await netNow()) === netBefore, `было ${netBefore}, стало ${await netNow()}`)

  // Часть с нулём можно убрать (Р-94): кнопка только при нуле, капитал — как
  // с нулевой частью, в новой форме её нет. Потом кредитка возвращается.
  const BANK_ROW = `[...document.querySelectorAll('.snapshot-row')].find((row) => row.textContent.includes('Синий банк'))`
  const bankRow = async () =>
    JSON.parse(
      await run(`JSON.stringify({ text: ${BANK_ROW}?.textContent ?? '', sums: [...(${BANK_ROW}?.querySelectorAll('input[inputmode="decimal"]') ?? [])].map((el) => el.value) })`),
    )
  await act(`byText('button', 'Новый снимок').click();`)
  await sleep(500)
  const owing = await bankRow()
  check('у части с суммой «Убрать часть» нет', owing.sums.length === 2 && !has(owing.text, 'Убрать часть'), owing.text)
  await act(`set(${CARD}.querySelector('input[inputmode="decimal"]'), '0');`)
  await sleep(300)
  await act(`[...${BANK_ROW}.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Убрать часть').click();`)
  await sleep(300)
  const dropped = await bankRow()
  check(
    'ноль → «Убрать часть»: поле ушло, строка не «как в прошлый раз»',
    dropped.sums.join() === '12000' && !has(dropped.text, 'как в прошлый раз') && !has(dropped.text, 'Убрать часть'),
    dropped.text,
  )
  await act(`byText('button', 'Записать снимок').click();`)
  await sleep(900)
  check('без части капитал тот же, что с нулём в ней', (await netNow()) === netPaid, `с нулём ${netPaid}, без части ${await netNow()}`)
  await act(`byText('button', 'Новый снимок').click();`)
  await sleep(500)
  const nextRow = await bankRow()
  check('в новой форме убранной части нет', nextRow.sums.join() === '12000' && !has(nextRow.text, 'К возврату'), nextRow.text)
  await act(`[...${BANK_ROW}.querySelectorAll('button')].find((el) => el.textContent.includes('отложенный платёж')).click();`)
  await sleep(300)
  await writeCard('5000')
  check('кредитка заведена снова — долг вычтен', (await netNow()) === netBefore, `было ${netBefore}, стало ${await netNow()}`)

  await oddSnapshotScenario(netNow, netBefore)

  // Заметка к дате — руками.
  await act(`set(document.querySelector('.block textarea'), 'прогон: заметка руками');`)
  await sleep(200)
  await act(`byText('button', 'Добавить заметку').click();`)
  await sleep(700)
  const capital3 = await screen()
  check('заметка к дате записана', has(capital3, 'прогон: заметка руками'), line(capital3, 'заметка руками'))

  // Единица показа — словами человека, и у валюты есть «Изменить».
  await go('/books')
  await act(`if (!document.body.innerText.includes('показывается в mBTC')) startsWith('.fold__btn', 'Валюты').click();`)
  await sleep(400)
  const booksCapital = (await screen()).replace(/ /g, ' ')
  check('у биткойна видна единица показа: в одном BTC — 1000', has(booksCapital, 'показывается в mBTC: в одном BTC — 1000'), line(booksCapital, 'mBTC'))
  await act(`
    const item = [...document.querySelectorAll('.line')].find((el) => el.textContent.includes('показывается в mBTC'));
    [...item.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Изменить').click();
  `)
  await sleep(400)
  const perMajor = await act(`return document.querySelector('input[placeholder="1000"]')?.value ?? null;`)
  check('правка валюты открывается с единицей: 1000 в одном', perMajor === '1000', String(perMajor))
  await act(`byText('button', 'Отмена').click();`)
  await sleep(300)

  // День начала месяца убран (Р-78): старая запись с числом читается, а
  // сохранение ниже его уносит. Число кладётся в базу как у прежней версии.
  const profileRecord = (change = '') =>
    run(`(async () => {
      const base = await new Promise((done, fail) => { const ask = indexedDB.open('zloty'); ask.onsuccess = () => done(ask.result); ask.onerror = () => fail(ask.error); });
      const store = base.transaction('profile', 'readwrite').objectStore('profile');
      const all = await new Promise((done) => { const ask = store.getAll(); ask.onsuccess = () => done(ask.result); });
      const record = all.find((each) => !each.deleted);
      ${change}
      base.close();
      return record;
    })()`)
  await profileRecord(`record.periodStartDay = 10; await new Promise((done) => { store.put(record).onsuccess = done; });`)
  const oldProfile = await profileRecord()
  await go('/')
  await go('/books')

  // Вторая валюта капитала: курс в основании называется так, как внесён, —
  // «90 RUB за USD», а не перевёрнутым «0,011111 USD за RUB».
  await act(`if (!document.body.innerText.includes('Вторая валюта капитала')) startsWith('.fold__btn', 'Настройки учёта').click();`)
  await sleep(400)
  const settingsBlock = await screen()
  check(
    'в «Настройках учёта» нет «С какого числа считается месяц», остальное на месте',
    !has(settingsBlock, 'С какого числа') && has(settingsBlock, 'В какой валюте считать итоги') && has(settingsBlock, 'Сколько хочу откладывать'),
    line(settingsBlock, 'С какого числа'),
  )
  await act(`
    const second = [...document.querySelectorAll('label')].find((el) => el.textContent.includes('Вторая валюта капитала')).querySelector('select');
    set(second, 'USD');
    second.dispatchEvent(new Event('change', { bubbles: true }));
  `)
  await sleep(300)
  await act(`
    const block = [...document.querySelectorAll('label')].find((el) => el.textContent.includes('Вторая валюта капитала')).closest('.form');
    [...block.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Сохранить').click();
  `)
  await sleep(700)
  const newProfile = await profileRecord()
  check(
    'сохранение настроек уносит прежний день начала месяца, запись та же',
    oldProfile?.periodStartDay === 10 && newProfile?.id === oldProfile.id && newProfile.showCurrency === 'USD' && !('periodStartDay' in newProfile),
    JSON.stringify(newProfile),
  )
  await go('/capital')
  await sleep(500)
  const capital4 = (await screen()).replace(/ /g, ' ')
  check('итог во второй валюте — с курсом, названным как внесён: 90 RUB за USD', has(capital4, '$ по 90 RUB за USD'), line(capital4, 'за USD'))
  check('перевёрнутого курса на экране нет', !has(capital4, 'USD за RUB'), line(capital4, 'USD за RUB'))

  // Курс руками (Р-04): прямой BTC→RUB на сегодня главнее пути через доллар
  // (Р-37) — 0,01 BTC × 6 000 000 = 60 000 ₽ вместо 45 000.
  await act(`startsWith('.fold__btn', 'Курсы на').click();`)
  await sleep(400)
  await act(`
    const form = [...document.querySelectorAll('.form')].find((el) => el.textContent.includes('Курс руками'));
    const selects = form.querySelectorAll('select');
    set(selects[1], 'BTC');
    selects[1].dispatchEvent(new Event('change', { bubbles: true }));
    set(form.querySelector('input[placeholder="86,3"]'), '6000000');
  `)
  await sleep(300)
  await act(`byText('button', 'Записать курс').click();`)
  await sleep(900)
  const capital5 = (await screen()).replace(/ /g, ' ')
  check('курс руками записан и назван', has(capital5, 'Записано: 6 000 000 RUB за BTC'), line(capital5, 'Записано'))
  check(
    'прямой курс главнее пути через доллар: кошелёк — 60 000 ₽',
    /Кошелёк[\s\S]{0,160}6 000 000 RUB за BTC[\s\S]{0,80}60 000,00 ₽/.test(capital5),
    line(capital5, '60 000'),
  )

  // «Подтянуть курсы» (Р-38): в прогоне сети нет — источник обязан быть
  // назван не ответившим, а в базу не должно попасть ничего.
  await offline(true)
  await act(`byText('button', 'Подтянуть курсы').click();`)
  await waitFor(`document.body.innerText.includes('источник не ответил')`, 30_000)
  // Сводка ядра разбирает файл сама, после ответа источника, — ждём и её.
  await waitFor(`document.body.innerText.includes('Добавлять нечего')`, 5_000)
  const capital6 = await screen()
  await offline(false)
  check('источник не ответил — так и сказано, по дате', has(capital6, 'сегодня: источник не ответил'), line(capital6, 'источник не ответил'))
  const loadIdle = await run(`[...document.querySelectorAll('button')].find((b) => b.textContent.startsWith('Загрузить '))?.disabled === true`)
  check('и записывать нечего — сводка ядра, кнопка не нажимается', has(capital6, 'Добавлять нечего') && loadIdle === true, line(capital6, 'Добавлять нечего'))

  // Источник ответил (ответ подменён перехватом, числа выдуманы): до записи
  // названы каждый курс с датой и сводка ядра (Я-07), после — куда он лёг.
  // Иначе подтянутое на сегодня не видно нигде: блок курсов показывает дату
  // открытого снимка (находка человека на телефоне, 23.09.2026).
  ratesReply = JSON.stringify({ date: '2026-09-21', rub: { usd: 0.0125, btc: 0.0000002 } })
  await send('Fetch.enable', { patterns: [{ urlPattern: '*currency-api*' }] })
  await act(`byText('button', 'Подтянуть курсы').click();`)
  await waitFor(`document.body.innerText.includes('Добавится: 2')`, 15_000)
  const fetched = (await screen()).replace(/ /g, ' ')
  check('ответ источника перечислен с датой: 21.09.2026 — 80 RUB за USD', has(fetched, '21.09.2026: 80 RUB за USD'), line(fetched, '21.09.2026'))
  check('сводка курсов — ядра, та же, что у выписки: «Добавится: 2 курса»', has(fetched, 'Добавится: 2 курса'), line(fetched, 'Добавится'))
  await act(`startsWith('button', 'Загрузить ').click();`)
  await sleep(900)
  const written = (await screen()).replace(/ /g, ' ')
  await send('Fetch.disable')
  ratesReply = null
  check('после записи сказано, куда легли курсы: 2 — на 21.09.2026', has(written, 'Записано курсов: 2 — на 21.09.2026'), line(written, 'Записано курсов'))

}

async function helpScenario() {
  // ── Справка: числа в ней собираются из констант кода, и это видно глазами.
  await go('/help')
  const help = await screen()
  check('справка открылась', has(help, 'Справка'), line(help, 'Справка'))
  await act(`startsWith('.fold__btn', 'Как считаются деньги').click();`)
  await sleep(500)
  const money = await screen()
  check('в справке есть срок годности курса', has(money, 'не старше'), line(money, 'не старше'))
  check(
    'срок подставлен числом из константы',
    /не старше чем\s+\d+\s+(день|дня|дней)/i.test(money.replace(/ /g, ' ')),
    line(money, 'не старше'),
  )

  // Долги в справке: главное правило — долг не расход и не доход (Р-05, Р-31).
  await act(`startsWith('.fold__btn', 'Долги и расход месяца').click();`)
  await sleep(500)
  const helpDebts = await screen()
  check(
    'в справке сказано, что долг не расход и не доход, и как связать операцию',
    has(helpDebts, 'не расход и не доход') && has(helpDebts, 'Связать'),
    line(helpDebts, 'не расход и не доход'),
  )
  await act(`startsWith('.fold__btn', 'Что уже есть').click();`)
  await sleep(500)
  const overview = await screen()
  check(
    '«что уже есть» говорит про долги как про сделанное, а не обещает их',
    has(overview, 'Операцию, оплаченную за компанию') && !has(overview, 'Долги и капитал — следующими'),
    line(overview, 'за компанию'),
  )
  check(
    '«что уже есть» говорит про капитал как про сделанное, а не обещает его',
    has(overview, 'сколько у вас всего на дату') && !has(overview, 'Ещё нет: капитала'),
    line(overview, 'Капитал'),
  )
  // Раздел капитала: имя источника курсов — из константы, а не вписано.
  await act(`startsWith('.fold__btn', 'Капитал: откуда').click();`)
  await sleep(500)
  const helpCapital = await screen()
  check(
    'в справке про капитал — отложенный платёж и источник курсов по имени',
    has(helpCapital, 'Отложенный платёж') && has(helpCapital, 'спрашивает currency-api'),
    line(helpCapital, 'спрашивает'),
  )

}

/** После долгов: «О приложении» считает записи, заведённые в `debtsScenario`. */
async function settingsScenario() {
  // ── Настройки: синхронизация и копия — экраны ядра, счётчики — свои.
  await go('/settings')
  const settings = await screen()
  check('в настройках есть синхронизация', has(settings, 'Синхронизация'), line(settings, 'Синхронизация'))
  // Перед первой настройкой важно, что поля вообще есть: без них человек
  // не поймёт, чего от него хотят.
  await act(`startsWith('.fold__btn', 'Синхронизация').click();`)
  await sleep(500)
  await act(`
    const box = [...document.querySelectorAll('input[type="checkbox"]')].find((each) =>
      each.closest('label').textContent.includes('приватный репозиторий'));
    box.click();
  `)
  await sleep(600)
  const sync = await run(`
    Boolean(
      document.querySelector('input[placeholder="владелец/репозиторий"]') &&
      document.querySelector('input[placeholder="github_pat_…"]')
    )
  `)
  check('включённая синхронизация просит репозиторий и токен', sync === true, 'владелец/репозиторий и github_pat_…')

  // Выключаем обратно: дальше прогон уходит в офлайн, и попытки ходить
  // в сеть сделали бы его шумным.
  await act(`
    const box = [...document.querySelectorAll('input[type="checkbox"]')].find((each) =>
      each.closest('label').textContent.includes('приватный репозиторий'));
    box.click();
  `)
  await sleep(500)
  check('в настройках есть копия данных', has(settings, 'Копия данных'), line(settings, 'Копия данных'))

  await act(`startsWith('.fold__btn', 'Напоминания').click();`)
  await sleep(500)
  const remind = await screen()
  check('в настройках есть напоминания', has(remind, 'Месяц не внесён'), line(remind, 'Месяц не внесён'))
  check(
    'и сроки в них — из констант, а не вписаны',
    /\d+-го числа/.test(remind),
    line(remind, '-го числа'),
  )
  // Звонок прогон не включает: он позвал бы настоящий сервер.
  check(
    'раздел говорит, по каким числам зовёт выбранный час (Р-77)',
    has(remind.replaceAll('‑', '-'), 'о месяце — 3-го, 10-го и 20-го, о платежах — 10-го и 20-го'),
    line(remind, 'выбран час'),
  )

  // Выгрузка для чтения — подгруппой «Копии данных», свёрнутой: кнопки
  // видны только после раскрытия.
  await act(`startsWith('.fold__btn', 'Копия данных').click();`)
  await sleep(500)
  const backup = await screen()
  check(
    'выгрузка для чтения свёрнута подгруппой',
    has(backup, 'Выгрузка для чтения') && !has(backup, 'Весь учёт'),
    line(backup, 'Выгрузка для чтения'),
  )
  await act(`unfoldAll(startsWith('.fold__btn', 'Копия данных').closest('section'));`)
  await sleep(500)
  const backupOpen = await screen()
  check(
    'и раскрывается кнопками выгрузки',
    has(backupOpen, 'Весь учёт') && has(backupOpen, 'Этот месяц'),
    line(backupOpen, 'Весь учёт'),
  )

  await act(`startsWith('.fold__btn', 'О приложении').click();`)
  await sleep(500)
  const aboutFolded = (await screen()).replace(/ /g, ' ')
  // Подгруппы свёрнуты, но не молча: в строке заголовка — версия схемы
  // и дата последней записи «Что нового». Отчёт об ошибке виден сразу.
  // Без учёта регистра: заголовки подгрупп — капителью.
  check(
    'в «О приложении» подгруппы свёрнуты, со сводкой',
    /Что где лежит\s*· схема \d+/i.test(aboutFolded) &&
      /Что нового\s*· \d{2}\.\d{2}\.\d{4}/i.test(aboutFolded) &&
      has(aboutFolded, 'Установка') &&
      !/Операции и итоги:\s*\d+/.test(aboutFolded),
    [line(aboutFolded, 'Что где лежит'), line(aboutFolded, 'Что нового')].join(' · '),
  )
  check('отчёт об ошибке виден без раскрытия', has(aboutFolded, 'Отчёт — только техника'), line(aboutFolded, 'Отчёт'))
  await act(`unfoldAll(startsWith('.fold__btn', 'О приложении').closest('section'));`)
  await sleep(500)
  const about = await screen()
  check('раздел «О приложении» разворачивается', has(about, 'Что где лежит'), line(about, 'Что где лежит'))
  // Именно строка счётчика, а не упоминание в описании приложения: без
  // двоеточия с числом проверка прошла бы по соседнему абзацу.
  check(
    'хранилища посчитаны',
    /Операции и итоги:\s*\d+/.test(about.replace(/ /g, ' ')),
    line(about, 'Операции и итоги'),
  )
  // Миграция на версию 2 (Р-30): хранилища долгов завелись, и сценарий
  // выше в них написал. Считаются именно записи — так проверка ловит и то,
  // что хранилище есть, и то, что запись до него дошла.
  const flat = about.replace(/ /g, ' ')
  check(
    'записи долгов легли в свои хранилища',
    /Люди:\s*2/.test(flat) && /Комнаты:\s*1/.test(flat) && /Переводы в комнатах:\s*1/.test(flat),
    [line(about, 'Люди:'), line(about, 'Комнаты:'), line(about, 'Переводы в комнатах')].join(' · '),
  )
  check('видна версия схемы', has(about, 'Версия схемы данных'), line(about, 'Версия схемы данных'))
  // Миграции на версию 3 (Р-36), 4 (Р-55) и 5 (Р-63): хранилища заметок
  // к капиталу, особых периодов, чеков и товарных категорий завелись. Число —
  // само, а не слово «Версия»: слово стоит на месте при любой версии.
  check(
    'схема — версия 5, хранилища заметок, особых периодов, чеков и товарных категорий есть',
    /Версия схемы данных\D*5\b/.test(flat) &&
      /Заметки и отметки месяцев:\s*\d+/.test(flat) &&
      /Особые периоды:\s*\d+/.test(flat) &&
      /Чеки:\s*1\b/.test(flat) &&
      /Товарные категории:\s*\d+/.test(flat),
    [
      line(about, 'Версия схемы данных'),
      line(about, 'Заметки и отметки месяцев'),
      line(about, 'Особые периоды'),
      line(about, 'Чеки:'),
      line(about, 'Товарные категории'),
    ].join(' · '),
  )
}

/** Последним в своей части: дальше сети нет. Сосед в общей базе — от `nearbyScenario`. */
async function offlineScenario() {
  // Строка соседа — только для этих проверок: остальным она чужая.
  await neighbour(null)
  await reopen()
  check('соседа в общей базе нет — нет и «Рядом», пустого заголовка тоже', !(await run(`Boolean(${NEARBY})`)) && !has(await screen(), 'Рядом'))

  // ── Незнакомый адрес открывает приложение, а не пустоту.
  await go('/nope')
  const unknown = await screen()
  check('незнакомый адрес ведёт на «Месяц»', has(unknown, 'Месяц'), line(unknown, 'Месяц'))

  // ── Без сети — из кеша работника. Последним: дальше сети нет.
  const controlled = await waitFor('navigator.serviceWorker?.controller')
  await offline(true)
  await send('Page.navigate', { url: APP })
  await sleep(2000)
  const cached = await screen()
  check(
    'без сети приложение открывается из кеша',
    controlled && cached.trim().length > 0,
    `работник ${controlled ? 'управляет' : 'не управляет'} страницей`,
  )
  await offline(false)
}

/** «Месяц» после перезагрузки страницы — дочитанный: «Отложено» на экране. */
async function reopen() {
  await send('Page.navigate', { url: APP })
  await waitFor(`document.body.innerText.toLowerCase().includes('отложено')`, 20_000)
  // «Что нового» и «Рядом» читают базу сами и приходят позже месяца.
  await sleep(700)
}

/**
 * «Что нового» — над месяцем, а не вместо него (Р-85): много непрочитанного —
 * строкой, одна запись — списком, и месяц на экране в обоих видах. «Понятно»
 * убирает блок, выбранный месяц остаётся.
 */
async function whatsNewScenario() {
  /** Отметка прочитанного в `settings`: с числом — записать, без него — прочитать. */
  const seen = (value) =>
    run(`(async () => {
      const base = await new Promise((done, fail) => { const ask = indexedDB.open('zloty'); ask.onsuccess = () => done(ask.result); ask.onerror = () => fail(ask.error); });
      const store = base.transaction('settings', 'readwrite').objectStore('settings');
      const ask = ${value === undefined ? `store.get('seenChanges')` : `store.put({ key: 'seenChanges', value: ${value} })`};
      const result = await new Promise((done, fail) => { ask.onsuccess = () => done(ask.result); ask.onerror = () => fail(ask.error); });
      base.close();
      return ${value === undefined ? 'result?.value ?? null' : 'true'};
    })()`)
  const shownMonth = () => run(`document.querySelector('.month-row b')?.textContent ?? ''`)

  await seen(0)
  await reopen()
  const folded = await screen()
  check(
    'много непрочитанного — строкой, и месяц на экране вместе с ней (Р-85)',
    /Обновлений: \d+/.test(folded) && has(folded, 'Отложено'),
    line(folded, 'Обновлений'),
  )
  check(
    'и строка — над месяцем, под шапкой',
    (await run(`(() => {
      const block = document.querySelector('[aria-label="Что нового"]');
      const after = (one, two) => Boolean(one && two && one.compareDocumentPosition(two) & Node.DOCUMENT_POSITION_FOLLOWING);
      return after(document.querySelector('.screen-head'), block) && after(block, document.querySelector('.month-row'));
    })()`)) === true,
  )
  await act(`byText('button', 'Показать').click();`)
  await sleep(400)
  const opened = await screen()
  check('«Показать» раскрывает список, «Отложено» на месте', has(opened, 'Что нового') && !has(opened, 'Обновлений:') && has(opened, 'Отложено'), line(opened, 'Что нового'))

  await act(`document.querySelector('[aria-label="Прошлый месяц"]').click();`)
  await sleep(400)
  const chosen = await shownMonth()
  await act(`byText('button', 'Понятно').click();`)
  await sleep(500)
  const read = await screen()
  check('«Понятно» убирает блок, выбранный месяц прежний', !has(read, 'Что нового') && (await shownMonth()) === chosen, `${chosen} → ${await shownMonth()}`)
  await reopen()
  const quiet = await screen()
  check('и после перезагрузки блока нет', !has(quiet, 'Что нового') && !has(quiet, 'Обновлений:') && has(quiet, 'Отложено'))

  // «Понятно» записало последний id; id идут подряд — предпоследний на единицу меньше.
  const last = await seen()
  await seen(last - 1)
  await reopen()
  const one = await screen()
  check(
    'одна непрочитанная запись — сразу списком, и месяц под ней',
    has(one, 'Что нового') && !has(one, 'Обновлений:') && has(one, 'Отложено') && one.toLowerCase().indexOf('что нового') < one.toLowerCase().indexOf('отложено'),
    line(one, 'Что нового'),
  )
  await act(`byText('button', 'Понятно').click();`)
  await sleep(500)
  await reopen()
  check('«Понятно» и перезагрузка — блока снова нет', !has(await screen(), 'Что нового') && (await seen()) === last, String(last))
}

/**
 * «Год в деньгах» (Р-86): год складывает числа «Месяца», стрелка открывает
 * прошлый. Прошлому году нужна запись — итог прежней таблицы за декабрь:
 * по месяцам он не делится и стоит своей строкой.
 */
async function yearScenario() {
  const block = `[...document.querySelectorAll('.fold__btn')].find((el) => el.textContent.trim() === 'Год в деньгах')?.closest('section')`
  const flat = (text) => String(text).replace(/\s+/g, ' ')
  const text = async () => flat(await run(`${block}?.innerText ?? ''`))
  const year = Number(TODAY.slice(0, 4))
  const inJanuary = TODAY.slice(5, 7) === '01'

  await go('/import')
  const file = JSON.stringify({
    format: 'zloty-import',
    version: 1,
    entries: [
      { kind: 'expense', account: 'Старая таблица', amount: 3210, periodFrom: `${year - 1}-12-01`, periodTo: `${year - 1}-12-31` },
    ],
  })
  await act(`set(document.querySelector('.import__text'), ${JSON.stringify(file)});`)
  await sleep(300)
  await act(`byText('button', 'Разобрать').click();`)
  await sleep(700)
  await act(`startsWith('button', 'Загрузить ').click();`)
  await sleep(900)

  await go('/')
  check('на «Месяце» есть «Год в деньгах» (Р-86)', await waitFor(block))
  await act(`const head = ${block}.querySelector('.fold__btn'); if (head.getAttribute('aria-expanded') === 'false') head.click();`)
  await waitFor(`${block}.querySelector('.year-part')`)
  // В январе сам открывается прошлый год: к нынешнему — стрелкой.
  if (inJanuary) await act(`document.querySelector('[aria-label="Следующий год"]').click();`)
  await sleep(300)
  const now = await text()
  check(
    'раскрыт — «Потрачено» и «Самый дорогой месяц» нынешнего года',
    has(now, `· ${year}`) && /Потрачено \d/.test(now) && (inJanuary || /Самый дорогой месяц \d/.test(now)),
    now.slice(0, 600),
  )
  await act(`document.querySelector('[aria-label="Прошлый год"]').click();`)
  await sleep(300)
  const before = await text()
  check(
    'стрелка открывает прошлый год: итог прежней таблицы — строкой, к «Потрачено» не прибавлен',
    has(before, `· ${year - 1}`) && has(before, 'Потрачено записей нет') && has(before, 'Итоги прежней таблицы 3 210,00 ₽'),
    before.slice(0, 600),
  )
  check(
    'и месяцы без чисел названы с причиной',
    has(before, 'январь — ноябрь: записей нет') && has(before, 'декабрь: расход записан итогом за период'),
    before.slice(0, 600),
  )
  await act(`document.querySelector('[aria-label="Следующий год"]').click();`)
  await sleep(300)
  check('и обратно — тот же год', has(await text(), `· ${year}`))

  // ── Апрель и май «не учитываю» (Р-109): год — без них, записанное рядом; сняли — всё как было.
  const marks = [
    { id: seedId(321), about: 'month', date: '2026-04-01', text: 'прогон: выписок не будет' },
    { id: seedId(322), about: 'month', date: '2026-05-01', text: 'прогон: выписок не будет' },
  ]
  const opened = async () => {
    await go('/')
    await waitFor(`${block}?.querySelector('.year-part')`)
    await sleep(300)
    return text()
  }
  const kopecks = (whole, before) => Number((whole.match(new RegExp(`${before} ([\\d ]+,\\d\\d) ₽`))?.[1] ?? 'NaN').replace(/\D/g, ''))
  const tail = (whole) => whole.slice(whole.indexOf('Капитал'))
  const plain = await opened()
  const wholeMonth = await screen()
  await put({ notes: marks })
  const skipped = await opened()
  const [spentBefore, spentAfter, aside] = [kopecks(plain, 'Потрачено'), kopecks(skipped, 'Потрачено'), kopecks(skipped, 'расход —')]
  check(
    'год с отмеченными апрелем и маем: названы, «Потрачено» меньше ровно на записанное в них (Р-109)',
    has(skipped, 'не учитываются: апрель — май; в них записано:') && aside > 0 && spentBefore - spentAfter === aside && !/(апрель|май)[^;]*: (записей нет|доход не внесён)/.test(skipped),
    `${spentBefore} − ${spentAfter} ≠ ${aside}: ${skipped.slice(0, 500)}`,
  )
  check('капитал и люди года от отметки не изменились', tail(plain).length > 20 && tail(skipped).replace('Неучтённые месяцы здесь считаются, а в «Потрачено» их нет. ', '') === tail(plain), tail(skipped))
  const usual = flat(await run(`[...document.querySelectorAll('.block')].find((el) => el.querySelector('h2')?.textContent === 'Обычный месяц')?.innerText ?? ''`))
  check('в основании обычного месяца — «не учитываются: апрель 2026 — май 2026»', has(usual, 'не учитываются: апрель 2026 — май 2026'), usual)
  const dimmed = await run(`[...document.querySelectorAll('.month-bars .chart__col')].filter((el) => el.querySelector('.chart__bar') && getComputedStyle(el.querySelector('.chart__bar')).opacity !== '1').map((el) => el.querySelector('title').textContent)`)
  check(
    'столбики отмеченных месяцев приглушены — только их',
    dimmed?.length === 2 && dimmed[0].startsWith('апрель 2026') && dimmed[1].startsWith('май 2026') && dimmed.every((each) => each.includes('месяц не учитывается')),
    JSON.stringify(dimmed),
  )
  await put({ notes: marks.map((each) => ({ ...each, deleted: true })) })
  await opened()
  check('отметки сняты — экран слово в слово прежний', (await screen()) === wholeMonth)

  await act(`${block}.querySelector('.fold__btn').click();`)
  await sleep(300)
}

/**
 * «Что принесла выписка» (Р-87): после записи — блок наверху, и «Отложено»
 * в нём то же, что на «Месяце». Та же выписка второй раз блока не даёт,
 * а негодный текст убирает «разнесены как раньше» прошлого файла.
 * Месяц — март: он закончился, а дни взяты те, где у прогона записей нет, —
 * иначе не сошлась бы сверка выписки.
 */
async function broughtScenario() {
  const flat = (text) => String(text).replace(/\s+/g, ' ')
  const block = `document.querySelector('[aria-label="Что принесла выписка"]')`
  const examine = async (text) => {
    await act(`set(document.querySelector('.import__text'), ${JSON.stringify(text)});`)
    await sleep(300)
    await act(`byText('button', 'Разобрать').click();`)
    await sleep(700)
  }
  const statement = (day, income, rows) =>
    JSON.stringify({
      format: 'zloty-import',
      version: 1,
      entries: [
        ...(income > 0 ? [{ kind: 'income', account: 'Синий банк', amount: income, date: day, category: 'Кэшбэк', bankText: 'КЭШБЭК МАРТ' }] : []),
        ...rows.map(([bankText, amount, category]) => ({ kind: 'expense', account: 'Синий банк', amount, date: day, category, bankText })),
      ],
      checks: [{ account: 'Синий банк', from: day, to: day, income, expense: rows.reduce((sum, [, amount]) => sum + amount, 0) }],
    })
  const march = statement('2026-03-12', 5000, [['ЛАВКА ЛЮТИК 1234.00', 1234, 'Еда'], ['БИЛЕТНАЯ КАССА 266.00', 266, 'Транспорт']])

  await go('/import')
  await examine(march)
  check('до записи блока «Что принесла выписка» нет', !(await run(`Boolean(${block})`)))
  await act(`startsWith('button', 'Загрузить ').click();`)
  await waitFor(block, 5000)
  await sleep(300)
  const text = flat(await run(`${block}?.innerText ?? ''`))
  check(
    'после «Загрузить» — «Что принесла выписка»: отложено, крупнейшая трата, новое место (Р-87)',
    has(text, 'Отложено за март 2026') && has(text, 'Самая крупная трата') && has(text, '1 234,00') && /Новое место.*ЛАВКА ЛЮТИК · 1 раз; и ещё 1 новое/i.test(text),
    text,
  )
  check('прежнее «Загружено записей» на месте', has(await screen(), 'Загружено записей: 3'), line(await screen(), 'Загружено записей'))
  const top = await run(`${block}?.getBoundingClientRect().top`)
  check('экран прокручен к блоку', typeof top === 'number' && top >= 0 && top < 100, String(top))

  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 700, deviceScaleFactor: 2, mobile: true })
  await sleep(400)
  const bad = await run(`(() => {
    const bad = [];
    const page = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    if (page > 0) bad.push('прокрутка вбок ' + page + ' px');
    for (const el of ${block}?.querySelectorAll('h2, h3, p, .btn') ?? []) {
      const rect = el.getBoundingClientRect();
      if (rect.left < 0 || rect.right > document.documentElement.clientWidth || el.scrollWidth > el.clientWidth) bad.push('вылезает: ' + el.textContent.slice(0, 30));
      if (el.matches('.btn') && rect.height < 44) bad.push('ссылка ' + rect.height + ' px');
    }
    return bad;
  })()`)
  check('блок на 320 px — без прокрутки вбок, ссылка от 44 px', Array.isArray(bad) && bad.length === 0, (bad ?? ['замер не прошёл']).join('; '))
  await send('Emulation.clearDeviceMetricsOverride')
  await sleep(300)

  const saved = flat(await run(`${block}?.querySelector('.year-part__head b')?.textContent ?? ''`))
  await act(`byText('a', 'Открыть «Месяц»').click();`)
  await sleep(900)
  for (let at = 0; at < 24 && !has(await run(`document.querySelector('.month-row b').textContent`), 'март 2026'); at++) {
    await act(`document.querySelector('[aria-label="Прошлый месяц"]').click();`)
    await sleep(200)
  }
  const onMonth = flat(await run(`document.querySelector('.block .big')?.textContent ?? ''`))
  check('«Отложено» совпало с «Месяцем» того же месяца', saved === onMonth && /\d,\d\d/.test(saved), `${saved} — ${onMonth}`)

  await go('/import')
  check('ушли с экрана — блока больше нет', !(await run(`Boolean(${block})`)))
  await examine(march)
  check('тот же файл второй раз — «Добавлять нечего», блока нет', has(await screen(), 'Добавлять нечего') && !(await run(`Boolean(${block})`)))

  // Память о получателе (Р-81) даёт список; негодный текст его убирает.
  await examine(statement('2026-03-16', 0, [['САЛОН ПРОГОН 100.00 RUB', 100, 'Прочее']]))
  const listed = await run(`Boolean(document.querySelector('.recalled')?.offsetParent)`)
  await examine('это не файл')
  check(
    'негодный текст — ошибка, а списка «разнесены как раньше» от прошлого файла нет',
    listed === true && (await run(`Boolean(document.querySelector('.import__plan .error'))`)) === true && !(await run(`Boolean(document.querySelector('.recalled'))`)),
    `список был: ${listed}`,
  )
  await act(`byText('button', 'Закрыть').click();`)
  await sleep(300)
}

/** Блок «Рядом» на странице — выражением. */
const NEARBY = `document.querySelector('[aria-label="Рядом"]')`

/**
 * Строка соседа в общей базе `nearby` (Я-58 «FamilyCore»); null — убрать.
 * База открывается без номера версии, свежая заводится как у ядра.
 */
function neighbour(value) {
  return run(`(async () => {
    const base = await new Promise((done, fail) => {
      const ask = indexedDB.open('nearby');
      ask.onupgradeneeded = () => ask.result.createObjectStore('apps', { keyPath: 'key' });
      ask.onsuccess = () => done(ask.result);
      ask.onerror = () => fail(ask.error);
    });
    const tx = base.transaction('apps', 'readwrite');
    ${value === null ? `tx.objectStore('apps').delete('trapeza')` : `tx.objectStore('apps').put({ key: 'trapeza', value: ${JSON.stringify(value)} })`};
    await new Promise((done, fail) => { tx.oncomplete = done; tx.onerror = () => fail(tx.error); });
    base.close();
  })()`)
}

/**
 * «Рядом» (Р-85): сосед зовёт — строка под главным ответом нынешнего месяца,
 * у прошлого её нет; выключатель в «Настройках» прячет и помнится. Строка
 * соседа остаётся и после: с ней проверяется демо (`demoScenario`).
 */
async function nearbyScenario() {
  await neighbour({
    name: 'Трапеза',
    path: '/Trapeza/',
    computedOn: TODAY,
    attention: [{ label: 'Приёмы без записи', count: 1, day: TODAY, link: '/' }],
  })
  await reopen()
  await waitFor(NEARBY)
  const row = await run(`${NEARBY}?.querySelector('a')?.innerText ?? ''`)
  const link = await run(`(() => { const to = ${NEARBY}?.querySelector('a'); return to ? to.pathname + to.hash : ''; })()`)
  check('сосед зовёт — строка «Рядом», ведёт на его экран (Р-85)', has(row, 'Трапеза: приёмы без записи · 1') && link === '/Trapeza/#/', `${row.replace(/\s+/g, ' ')} → ${link}`)
  const around = await run(`(() => {
    const title = (el) => el?.querySelector('h2')?.textContent.trim() ?? '';
    const block = ${NEARBY};
    return [title(block?.previousElementSibling), title(block?.nextElementSibling)];
  })()`)
  check(
    'и стоит последним под ответом — после «Года в деньгах», перед «Из чего это вышло»',
    /^Год в деньгах/.test(around?.[0] ?? '') && around?.[1] === 'Из чего это вышло',
    String(around),
  )

  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 700, deviceScaleFactor: 2, mobile: true })
  await sleep(400)
  const bad = await run(`(() => {
    const bad = [];
    const page = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    if (page > 0) bad.push('прокрутка вбок ' + page + ' px');
    const rows = [...(${NEARBY}?.querySelectorAll('a') ?? [])];
    if (rows.length !== 1) bad.push('строк ' + rows.length);
    for (const el of rows) {
      const rect = el.getBoundingClientRect();
      if (rect.height < 44) bad.push('строка ' + rect.height + ' px');
      if (rect.left < 0 || rect.right > document.documentElement.clientWidth) bad.push('за краем окна');
      if (el.scrollWidth > el.clientWidth) bad.push('надпись шире места');
    }
    return bad;
  })()`)
  check('«Рядом» на 320 px — без прокрутки вбок, строка от 44 px', Array.isArray(bad) && bad.length === 0, (bad ?? ['замер не прошёл']).join('; '))
  await send('Emulation.clearDeviceMetricsOverride')
  await sleep(300)

  await act(`document.querySelector('[aria-label="Прошлый месяц"]').click();`)
  await sleep(500)
  check('у прошлого месяца «Рядом» нет', has(await screen(), 'Из чего это вышло') && !(await run(`Boolean(${NEARBY})`)))
  await act(`document.querySelector('[aria-label="Следующий месяц"]').click();`)
  check('вернулись к нынешнему — строка снова на месте', await waitFor(NEARBY, 5000))

  /** Раскрыть раздел «Рядом» в «Настройках» и нажать галочку. */
  const toggle = async () => {
    await go('/settings')
    const box = `startsWith('.fold__btn', 'Рядом').closest('section').querySelector('input[type="checkbox"]')`
    await act(`const head = startsWith('.fold__btn', 'Рядом'); if (head.getAttribute('aria-expanded') === 'false') head.click();`)
    await sleep(400)
    const text = await act(`return startsWith('.fold__btn', 'Рядом').closest('section').innerText;`)
    await act(`${box}.click();`)
    await sleep(400)
    return text
  }
  const section = await toggle()
  check('в «Настройках» — раздел «Рядом»: что видят соседи, без сумм и названий', has(section, 'только на этом устройстве') && has(section, 'без сумм и названий'), line(section, 'без сумм'))
  await go('/')
  await sleep(500)
  check('выключили — «Рядом» на «Месяце» нет', has(await screen(), 'Отложено') && !(await run(`Boolean(${NEARBY})`)))
  await reopen()
  check('и после перезагрузки тоже', !(await run(`Boolean(${NEARBY})`)))
  await toggle()
  await reopen()
  check('включили — строка вернулась', await waitFor(NEARBY, 5000))
}

/**
 * Чек находит свою операцию (Р-63, п. 6–7). После пометки «Выписок не будет» и после
 * счётчика чеков в «О приложении»: чеки здесь добавляются, а операция
 * за наличные меняет суммы месяца — числа сценария выше уже проверены.
 *
 * Чек первой части сценария — без категории, на «Наличные» до пометки —
 * ждёт в «Чеках без операции»; на нём проверяется «Удалить чек». Дальше:
 * чек за наличные — сразу операция, «Чек» раскрывает строки; чек по карте —
 * «Чеки без операции 1»; выписка через день — «Изменится: 1 чек», блок
 * пропал; ещё чек — «Создать операцию сейчас»; операцию удалили — чек
 * снова ждёт, и она создаётся ещё раз. Всё выдумано.
 */
async function receiptsScenario() {
  /** Разобрать файл на экране импорта: текст сводки. `load` — и записать. */
  async function importFile(file, load) {
    await go('/import')
    await act(`set(document.querySelector('.import__text'), ${JSON.stringify(JSON.stringify(file))});`)
    await sleep(300)
    await act(`byText('button', 'Разобрать').click();`)
    await sleep(700)
    const plan = await screen()
    if (load) {
      await act(`startsWith('button', 'Загрузить ').click();`)
      await sleep(900)
    }
    return plan
  }
  const receipt = (account, date, shop, total, line) => ({
    format: 'zloty-import',
    version: 1,
    receipts: [{ shop, date, time: '12:00', account, total, category: 'Транспорт', lines: [line] }],
  })
  const BLOCK = /Чеки без операции\s*·\s*(\d+)/i

  await go('/')
  await act(`unfoldAll(document);`)
  await sleep(400)
  const before = await screen()
  check('чек без категории ждёт в «Чеках без операции»', BLOCK.exec(before)?.[1] === '1', line(before, 'Чеки без операции'))
  await act(`byText('button', 'Удалить чек').click();`)
  await sleep(300)
  await act(`byText('button', 'Точно удалить').click();`)
  await sleep(700)
  const removed = await screen()
  check('«Удалить чек» — со второго нажатия; чеков без операции нет — нет и блока', !BLOCK.test(removed), line(removed, 'Чеки без операции'))

  const cashPlan = await importFile(
    receipt('Наличные', '2026-09-14', 'Лавка «Прогон»', 55, {
      text: 'КЕФИР 1% 900Г', product: 'Кефир', qty: 1, unit: 'шт', sum: 55, goods: 'Молочное и яйца',
    }),
    true,
  )
  check('чек за наличные — «Добавится: 1 чек, 1 запись»', /Добавится:[^\n]*1 чек, 1 запись/.test(cashPlan), line(cashPlan, 'Добавится:'))

  await go('/entries')
  const entries = await screen()
  check('в «Операциях» у операции — «чек»', has(entries, 'чек · Лавка «Прогон» · 1 позиция'), line(entries, 'чек ·'))
  await act(`byText('button', 'Чек').click();`)
  await sleep(400)
  const opened = await screen()
  check('«Чек» раскрывает строки: название, количество, итог', has(opened, 'Кефир') && has(opened, '1 шт') && has(opened, 'Отвязать'), line(opened, 'Кефир'))

  const cardPlan = await importFile(
    receipt('Синий банк', '2026-09-15', 'Пекарня «Прогон»', 64, { text: 'ХЛЕБ', sum: 64, goods: 'Хлеб и выпечка' }),
    true,
  )
  check('чек по карте операции не заводит', /Добавится:[^\n]*1 чек/.test(cardPlan) && !/Добавится:[^\n]*запис/.test(cardPlan), line(cardPlan, 'Добавится:'))
  await go('/')
  await act(`unfoldAll(document);`)
  await sleep(400)
  const waiting = await screen()
  check('на «Месяце» — «Чеки без операции 1»', BLOCK.exec(waiting)?.[1] === '1', line(waiting, 'Чеки без операции'))

  const statement = {
    format: 'zloty-import',
    version: 1,
    entries: [
      { kind: 'expense', account: 'Синий банк', amount: 64, date: '2026-09-16', category: 'Транспорт', bankText: 'ПЕКАРНЯ ПРОГОН' },
    ],
    checks: [{ account: 'Синий банк', from: '2026-09-16', to: '2026-09-16', income: 0, expense: 64 }],
  }
  const statementPlan = await importFile(statement, true)
  check('выписка через день — «Изменится: 1 чек»', /Изменится:[^\n]*1 чек(?![а-я])/.test(statementPlan), line(statementPlan, 'Изменится:'))
  await go('/')
  await act(`unfoldAll(document);`)
  await sleep(400)
  const linked = await screen()
  check('чек привязался — блок пропал', !BLOCK.test(linked), line(linked, 'Чеки без операции'))
  const again = await importFile(statement, false)
  check('та же выписка снова ничего не меняет', !/Изменится:/.test(again), line(again, 'Уже есть'))

  await importFile(
    receipt('Синий банк', '2026-09-15', 'Киоск «Прогон»', 33, { text: 'ГАЗЕТА', sum: 33, goods: 'Прочее' }),
    true,
  )
  await go('/')
  await act(`unfoldAll(document);`)
  await sleep(400)
  await act(`byText('button', 'Создать операцию сейчас').click();`)
  await sleep(900)
  const created = await screen()
  check('«Создать операцию сейчас» — блок пропал', !BLOCK.test(created), line(created, 'Чеки без операции'))
  await go('/entries')
  const withCreated = await screen()
  check('операция по чеку появилась', has(withCreated, 'Киоск «Прогон» · по чеку') && has(withCreated, 'чек · Киоск «Прогон»'), line(withCreated, 'Киоск'))

  // Операцию удалили — чек снова ждёт, и операцию по нему можно создать ещё раз.
  const inKiosk = (body) =>
    act(`const row = [...document.querySelectorAll('li.line')].find((el) => el.textContent.includes('Киоск «Прогон» · по чеку'));
      const button = (label) => [...row.querySelectorAll('button')].find((el) => el.textContent.trim() === label);\n${body}`)
  await inKiosk(`button('Удалить').click();`)
  await sleep(300)
  const asked = await screen()
  check(
    'до удаления сказано, что чек вернётся в «Чеки без операции»',
    has(asked, 'Чек «Киоск «Прогон», 15.09.2026» останется — он вернётся в «Чеки без операции»'),
    line(asked, 'останется'),
  )
  await inKiosk(`const sure = button('Точно удалить'); sure.click(); sure.click();`)
  await sleep(900)
  const dropped = await screen()
  check('операция удалена двойным тапом', !has(dropped, 'Киоск «Прогон» · по чеку'), line(dropped, 'Киоск'))
  await go('/')
  await act(`unfoldAll(document);`)
  await sleep(400)
  const returned = await screen()
  check('чек удалённой операции — снова в «Чеках без операции»', BLOCK.exec(returned)?.[1] === '1' && has(returned, 'Киоск «Прогон»'), line(returned, 'Чеки без операции'))
  await act(`byText('button', 'Создать операцию сейчас').click();`)
  await sleep(900)
  const recreated = await screen()
  check('по нему снова создаётся операция — блок пропал', !BLOCK.test(recreated), line(recreated, 'Чеки без операции'))
  await go('/entries')
  const restored = await screen()
  check('новая операция — со своим чеком', has(restored, 'Киоск «Прогон» · по чеку') && has(restored, 'чек · Киоск «Прогон»'), line(restored, 'Киоск'))

  await receiptLinkScenario(receipt)
}

/**
 * Чек по ссылке `#/receipt/<данные>` (Р-65). Данные собираются в странице
 * тем же способом, что в приложении (`modules/receipts/link.ts`): JSON →
 * UTF-8 → `CompressionStream('deflate')` → base64url без `=`. Импортировать
 * модуль в прогон нельзя — он собран в бандл.
 */
async function receiptLinkScenario(receipt) {
  const file = receipt('Синий банк', '2026-09-17', 'Аптека «Прогон»', 41, { text: 'ПЛАСТЫРЬ', sum: 41, goods: 'Прочее' })
  const data = await run(`(async () => {
    const bytes = new TextEncoder().encode(${JSON.stringify(JSON.stringify(file))});
    const packed = new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate')));
    const out = new Uint8Array(await packed.arrayBuffer());
    let binary = '';
    for (const byte of out) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
  })()`)
  check('ссылка на чек собрана в странице', typeof data === 'string' && data.length > 0, String(data).slice(0, 40))

  await go(`/receipt/${data}`)
  await waitFor(`document.body.innerText.includes('Добавится:')`)
  const plan = await screen()
  check(
    'ссылка открыла «Чек по ссылке» со сводкой — «Добавится: 1 чек»',
    has(plan, 'Чек по ссылке') && /Добавится:[^\n]*1 чек/.test(plan),
    line(plan, 'Добавится:') || line(plan, 'Чек по ссылке'),
  )
  await act(`startsWith('button', 'Загрузить ').click();`)
  await waitFor(`document.body.innerText.includes('Чек записан')`, 3000)
  const written = await screen()
  check('после «Загрузить» — «Чек записан»', has(written, 'Чек записан'), line(written, 'Чек записан'))
  await waitFor(`location.hash === '#/'`, 5000)
  await sleep(500)
  const month = await screen()
  check(
    'затем — «Месяц», адрес ссылки заменён',
    (await run('location.hash')) === '#/' && has(month, 'Месяц') && !has(month, 'Чек по ссылке'),
    await run('location.hash'),
  )

  await go(`/receipt/${data}`)
  await waitFor(`document.body.innerText.includes('Уже есть')`)
  const again = await screen()
  check('та же ссылка второй раз — «Уже есть»', has(again, 'Уже есть') && !/Добавится:/.test(again), line(again, 'Уже есть'))
  await act(`byText('button', 'Отмена').click();`)
  await sleep(500)
}

/**
 * Экран «Чек» и входы с «Месяца» (Р-104), на телефоне. «Внести трату» —
 * форма уже открыта, счёт — тот же, что у «Внести»; «Чек» — промпт в буфер,
 * ответ из буфера сразу сводкой, «Загрузить», «Ещё чек». Буфер в прогоне —
 * подменный: у браузера без окна своего нет. Всё выдумано.
 */
async function receiptScreenScenario() {
  const { asking, hash, back, answer, press, type } = leaveTools()
  const FIELD = `document.querySelector('.import__text')`
  const ACCOUNT = `[...document.querySelectorAll('.form .field')].find((el) => el.textContent.startsWith('Счёт'))?.querySelector('select')?.value ?? null`
  const link = async (label) => {
    await act(`byText('a', ${JSON.stringify(label)}).click();`)
    await sleep(700)
  }
  const size = async (width) => {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 740, deviceScaleFactor: 2, mobile: true })
    await sleep(400)
  }
  /** Что из этих элементов не видно без прокрутки, над панелью вкладок. */
  const hidden = (elements) => run(`(() => {
    scrollTo(0, 0);
    const bad = [];
    const page = document.documentElement;
    if (page.scrollWidth > page.clientWidth) bad.push('прокрутка вбок');
    const floor = document.querySelector('.tabs').getBoundingClientRect().top;
    for (const el of ${elements}) {
      const name = el.textContent.trim().slice(0, 30) || el.tagName;
      const rect = el.getBoundingClientRect();
      if (rect.bottom > floor) bad.push('ниже экрана: ' + name);
      if (rect.left < 0 || rect.right > page.clientWidth || el.scrollWidth > el.clientWidth) bad.push('вылезает: ' + name);
      if (/^(A|BUTTON)$/.test(el.tagName) && rect.height < 44) bad.push('ниже 44 px: ' + name);
    }
    return bad;
  })()`)
  const BUTTONS = `[...document.querySelectorAll('.enter-row a')]`

  // ── «Месяц»: обе кнопки видны, в прошлом месяце — тоже.
  const bad = []
  for (const width of [320, 360]) {
    await size(width)
    await go('/')
    if ((await run(`${BUTTONS}.length`)) !== 2) bad.push(`${width}: кнопок не две`)
    bad.push(...((await hidden(BUTTONS)) ?? ['замер не прошёл']).map((each) => `${width}: ${each}`))
  }
  check('«Внести трату» и «Чек» на «Месяце» — без прокрутки на 320 и 360 px (Р-104)', bad.length === 0, bad.join('; '))
  await act(`document.querySelector('[aria-label="Прошлый месяц"]').click();`)
  await sleep(400)
  check('в прошлом месяце кнопки тоже есть', (await run(`${BUTTONS}.length`)) === 2)

  // ── «Внести трату»: форма открыта, адрес чист — ни «Отмена», ни «Назад» её не вернут.
  await link('Внести трату')
  const opened = { account: await run(ACCOUNT), hash: await hash() }
  await press('Отмена')
  const closed = !(await run(`Boolean(document.querySelector('.form'))`))
  await press('Внести')
  const usual = await run(ACCOUNT)
  check(
    '«Внести трату» — форма открыта, счёт как у «Внести»; «Отмена» закрывает',
    opened.account !== null && opened.account === usual && opened.hash === '#/entries' && closed,
    `${JSON.stringify(opened)}, ${usual}, ${closed}`,
  )
  await go('/')
  await link('Внести трату')
  await go('/settings')
  await back()
  const returned = { hash: await hash(), form: await run(`Boolean(document.querySelector('.form'))`) }
  check('«Назад» на «Операции» форму сам не открывает', returned.hash === '#/entries' && !returned.form, JSON.stringify(returned))

  // ── «Чек»: три шага на одном экране телефона.
  check('«Чек» — и на «Операциях», рядом с «Внести»', await run(`[...document.querySelectorAll('a.btn')].some((el) => el.textContent.trim() === 'Чек')`))
  await go('/')
  await link('Чек')
  await run(`(() => {
    window.__clip = '';
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: (text) => { window.__copied = text; return Promise.resolve(); },
      readText: () => (window.__clip === null ? Promise.reject(new Error('нет')) : Promise.resolve(window.__clip)),
    } });
  })()`)
  const steps = await screen()
  const low = await hidden(`document.querySelectorAll('.step > h3, .step .btn, .import__text')`)
  check(
    'экран «Чек»: три шага, кнопки и поле — без прокрутки на 360×740',
    (await hash()) === '#/receipts' && has(steps, '1. Скопируйте промпт') && has(steps, '2. Отправьте его ИИ') && has(steps, '3. Коснитесь ссылки') && low?.length === 0,
    (low ?? ['замер не прошёл']).join('; '),
  )
  check('есть счёт «Выписок не будет» — о ждущих чеках не сказано', !has(steps, 'Ни у одного счёта'))
  await press('Скопировать промпт')
  const prompt = String(await run('window.__copied'))
  check(
    'короткий промпт: чеки, живые счета, категории и ссылка — без разделов выписки',
    has(await screen(), 'Промпт скопирован') && prompt.includes('"receipts" — ') && prompt.includes('«Наличные» (RUB) — выписок не будет') &&
      prompt.includes('«Синий банк» (RUB)') && !prompt.includes('Старая таблица') && prompt.includes('#/receipt/') && !/"(entries|checks|balances|notes|rates)"/.test(prompt),
    `${prompt.length} знаков`,
  )

  // ── Буфер: отказал, пуст, не JSON.
  const paste = async (clip) => {
    await run(`window.__clip = ${JSON.stringify(clip)}`)
    await press('Вставить ответ')
    await sleep(500)
    return screen()
  }
  const refused = await paste(null)
  const blank = await paste('')
  check(
    'буфер не дали или он пуст — сказано словами, поле на месте',
    has(refused, 'Браузер не дал прочитать буфер') && has(blank, 'Буфер пуст') && (await run(`Boolean(${FIELD})`)),
    `${line(refused, 'буфер')} / ${line(blank, 'буфер')}`,
  )
  const broken = await paste('вот ваш чек')
  check('не JSON — та же ошибка, что у выписки', has(broken, 'Это не JSON'), line(broken, 'JSON'))
  await press('Закрыть')

  // ── Чек за наличные: сводка сразу, операция есть, экран остаётся.
  const file = (account, shop, total) => JSON.stringify({
    format: 'zloty-import',
    version: 1,
    receipts: [{ shop, date: '2026-09-24', time: '18:00', account, total, category: 'Транспорт', lines: [{ text: 'ХЛЕБ', sum: total, goods: 'Хлеб и выпечка' }] }],
  })
  const plan = await paste(`Готово!\n\`\`\`json\n${file('Наличные', 'Булочная «Шаг»', 71)}\n\`\`\`\nВсё сошлось.`)
  check('«Вставить ответ» — сразу сводка: «1 чек, 1 запись»', /Добавится:[^\n]*1 чек, 1 запись/.test(plan), line(plan, 'Добавится:'))
  await act(`startsWith('button', 'Загрузить ').click();`)
  await sleep(900)
  const written = await screen()
  check(
    'после «Загрузить» экран остаётся: «Чек записан», «Ещё чек», об ожидании ни слова',
    (await hash()) === '#/receipts' && has(written, 'Чек записан') && has(written, 'Ещё чек') && !has(written, 'Чеках без операции'),
    line(written, 'Чек записан'),
  )
  await link('К «Операциям»')
  const entries = await screen()
  check('операция по чеку — в «Операциях»', has(entries, 'чек · Булочная «Шаг»'), line(entries, 'Булочная'))

  // ── Чек по карте: операции нет — сказано, где он ждёт. Заодно — вставка руками.
  await go('/receipts')
  await type(FIELD, file('Синий банк', 'Ларёк «Шаг»', 72))
  await back()
  const asked = await asking()
  await answer('Остаться')
  check('ответ в поле — «Назад» спрашивает, «Остаться» — текст на месте', asked && String(await run(`${FIELD}?.value`)).includes('Ларёк'), String(asked))
  await press('Разобрать')
  await sleep(500)
  await act(`startsWith('button', 'Загрузить ').click();`)
  await sleep(900)
  const waiting = await screen()
  check('чек лёг без операции — сказано, что он ждёт на «Месяце»', has(waiting, 'Чек записан') && has(waiting, 'он ждёт в «Чеках без операции» на «Месяце»'), line(waiting, 'ждёт'))
  await press('Ещё чек')
  check('«Ещё чек» — снова шаги, поле пустое', (await run(`${FIELD}?.value`)) === '')
  await type(FIELD, 'начало ответа')
  await back()
  await answer('Уйти без сохранения')
  check('«Уйти без сохранения» — ушли', (await hash()) !== '#/receipts', await hash())

  // ── Пометки «Выписок не будет» ни у кого — экран говорит, что чек подождёт.
  await put({ accounts: [{ id: CASH, order: 1, name: 'Наличные', currency: 'RUB', kind: 'savings' }] })
  await go('/receipts')
  const unmarked = await screen()
  check('ни у одного счёта нет «Выписок не будет» — сказано, со ссылкой на справочник',
    has(unmarked, 'чек будет ждать выписку') && (await run(`Boolean(document.querySelector('.basis a[href="#/books"]'))`)),
    line(unmarked, 'Ни у одного'))
  await go('/import')
  check('«Загрузить выписку» ведёт на «Чек»', await run(`Boolean(document.querySelector('.import a[href="#/receipts"]'))`))
  await send('Emulation.clearDeviceMetricsOverride')
  await sleep(300)
}

/**
 * Чек на иврите (Р-105): подарок с нулём, залог с минусом, граммы и чужая
 * единица чек не отвергают; тот же чек с названием латиницей — «Уже есть».
 * Раскрытый чек — на телефоне и на компьютере: напечатанное под русским
 * названием, дата и время в своём порядке. Счёт и валюта свои, всё выдумано.
 */
async function foreignReceiptScenario() {
  const SHOP = 'שופרסל דיל'
  const plan = async (sections) => {
    await go('/import')
    await act(`set(document.querySelector('.import__text'), ${JSON.stringify(JSON.stringify({ format: 'zloty-import', version: 1, ...sections }))});`)
    await sleep(300)
    await act(`byText('button', 'Разобрать').click();`)
    await sleep(700)
    return screen()
  }
  const receipt = (shop) => ({
    shop, chain: 'Шуферсаль', address: 'הרצל 12, תל אביב', date: '2026-09-24', time: '18:42', account: 'Кошелёк ₪',
    currency: '₪', total: 41.7, category: 'Транспорт',
    lines: [
      { text: 'חלב 3% 1 ליטר', product: 'Молоко', sum: 7, goods: 'Молочное и яйца' },
      { text: 'זיתים', product: 'Оливки', qty: 300, unit: 'г', price: 5, sum: 15 },
      { text: 'ביצים', product: 'Яйца', qty: 1, unit: 'תבנית', sum: 20 },
      { text: '1+1 מתנה', sum: 0 },
      { text: 'פיקדון', sum: -0.3 },
    ],
  })

  const first = await plan({
    currencies: [{ code: 'ILS', name: 'Шекель', decimals: 2 }],
    accounts: [{ name: 'Кошелёк ₪', currency: 'ILS', noStatements: true }],
    receipts: [receipt(SHOP)],
  })
  check(
    'чек на иврите с нулём, минусом, граммами и чужой единицей загружается (Р-105)',
    /Добавится:[^\n]*1 чек/.test(first) && !has(first, 'Не разобрано'),
    line(first, 'Добавится:'),
  )
  check(
    'необычное названо заметками, расхождения суммы нет',
    has(first, 'пропущено строк без суммы: 1') && has(first, 'с минусом, записана скидкой') && has(first, 'записана одной штукой') && !has(first, '≠ итог'),
    line(first, 'пропущено строк'),
  )
  await act(`startsWith('button', 'Загрузить ').click();`)
  await sleep(900)
  const second = await plan({ receipts: [receipt('Shufersal Deal')] })
  check('тот же чек, магазин латиницей — «Уже есть», второй операции нет', has(second, 'не перезаписано: 1') && !/Добавится:/.test(second), line(second, 'не перезаписано'))
  await go('/settings')

  const ROW = `[...document.querySelectorAll('li.line')].find((el) => el.textContent.includes('чек · Шуферсаль'))`
  /** Стоит ли на экране дата левее времени (или строкой выше) — в строке о магазине. */
  const ordered = () => run(`(() => {
    const box = [...${ROW}.querySelectorAll('p.basis')].find((el) => el.textContent.includes(${JSON.stringify(SHOP)}));
    const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    const at = {};
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (const part of ['24.09.2026', '18:42']) {
        const from = node.data.indexOf(part);
        if (from < 0) continue;
        const range = document.createRange();
        range.setStart(node, from);
        range.setEnd(node, from + part.length);
        at[part] = range.getBoundingClientRect();
      }
    }
    const [date, time] = [at['24.09.2026'], at['18:42']];
    return date.bottom <= time.top + 1 || (Math.abs(date.top - time.top) < 2 && date.right <= time.left);
  })()`)
  for (const width of [360, 1280]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: width < 1000 })
    // Через другой экран: раскрытый чек прошлой ширины иначе закрылся бы.
    await go('/settings')
    await go('/entries')
    await act(`[...${ROW}.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Чек').click();`)
    await sleep(400)
    const opened = String(await run(`${ROW}.innerText`))
    check(`заметка операции — сеть: «Шуферсаль · по чеку» (${width} px)`, has(opened, 'Шуферсаль · по чеку'), line(opened, 'по чеку'))
    check(
      `под русским названием — напечатанное на чеке (${width} px)`,
      /Молоко\s*\n\s*חלב 3% 1 ליטר/.test(opened) && has(opened, '0,3 кг') && has(opened, 'פיקדון') && !has(opened, 'מתנה'),
      line(opened, 'Молоко'),
    )
    check(`дата и время рядом с ивритом — «24.09.2026 18:42» (${width} px)`, (await ordered()) === true)
    check(`чек на иврите вбок не вылезает (${width} px)`, (await run('document.documentElement.scrollWidth - document.documentElement.clientWidth')) === 0)
  }
  await send('Emulation.clearDeviceMetricsOverride')
  await sleep(300)
}

/**
 * «Корзина» на «Месяце» (Р-66), на ширине телефона 360 px. Два чека одной
 * сети в августе и сентябре с молоком по разной цене и один — другой сети
 * в мае: вне окна частых товаров, но в цене за всё время. Сентябрь —
 * строки категорий с суммами, «Молоко — 2 раза»; касание — линия с двумя
 * точками и «+11%»; вторая сеть — «одна покупка». Месяц без чеков — словами.
 * Без прокрутки вбок, надписи блока не вылезают. Всё выдумано.
 */
async function basketScenario() {
  await send('Emulation.setDeviceMetricsOverride', { width: 360, height: 780, deviceScaleFactor: 2, mobile: true })
  const milk = (sum) => ({ text: 'МОЛОКО 3,2% 930МЛ', product: 'Молоко', qty: 2, unit: 'шт', pack: 0.93, sum, goods: 'Молочное и яйца' })
  const file = {
    format: 'zloty-import',
    version: 1,
    receipts: [
      {
        shop: 'ООО «Прогон-Ритейл», магазин 3', chain: 'Ромашка', date: '2026-08-12', time: '10:00', account: 'Синий банк',
        total: 279.17, category: 'Транспорт',
        lines: [milk(167.4), { text: 'ЯБЛОКИ ВЕС', product: 'Яблоки', qty: 1, unit: 'кг', sum: 111.77, goods: 'Овощи и фрукты' }],
      },
      {
        shop: 'ООО «Прогон-Ритейл», магазин 3', chain: 'Ромашка', date: '2026-09-12', time: '10:00', account: 'Синий банк',
        total: 286.13, category: 'Транспорт',
        lines: [milk(186), { text: 'МЫЛО', product: 'Мыло', qty: 1, unit: 'шт', sum: 100.13, goods: 'Гигиена' }],
      },
      {
        shop: 'ИП «Прогон», «Васильки»', chain: 'Васильки', date: '2026-05-20', time: '10:00', account: 'Синий банк',
        total: 99.17, category: 'Транспорт',
        lines: [{ ...milk(99.17), qty: 1 }],
      },
    ],
  }
  await go('/import')
  await act(`set(document.querySelector('.import__text'), ${JSON.stringify(JSON.stringify(file))});`)
  await sleep(300)
  await act(`byText('button', 'Разобрать').click();`)
  await sleep(700)
  const plan = await screen()
  check('три чека «Корзины» разобраны — «Добавится: 3 чека»', /Добавится:[^\n]*3 чека/.test(plan), line(plan, 'Добавится:'))
  await act(`startsWith('button', 'Загрузить ').click();`)
  await sleep(900)

  await go('/')
  await act(`unfoldAll(document);`)
  await sleep(500)
  const month = await screen()
  const rows = await run(`[...document.querySelectorAll('.basket-row')].map((el) => el.textContent.replace(/\\u00A0/g, ' '))`)
  check(
    '«Корзина»: основание «по N чекам на …» и строки категорий с суммами и долей',
    /по \d+ чек\S* на /.test(month.replace(/ /g, ' ')) &&
      Array.isArray(rows) &&
      rows.some((row) => /^Молочное и яйца[\d ]+,\d\d ₽ · \d+%$/.test(row)) &&
      rows.some((row) => /^Гигиена100,13 ₽/.test(row)),
    `${line(month, ' чекам на ')} · ${(rows ?? []).join(' | ')}`,
  )
  const items = await run(`[...document.querySelectorAll('.basket-item')].map((el) => el.textContent.replace(/\\u00A0/g, ' '))`)
  check(
    '«Часто покупаю»: «Молоко — 2 раза»: майский чек другой сети — вне окна',
    Array.isArray(items) && items.some((item) => /^Молоко2 раза · /.test(item)),
    (items ?? []).join(' | '),
  )

  await act(`[...document.querySelectorAll('.basket-item')].find((el) => el.textContent.startsWith('Молоко')).click();`)
  await sleep(600)
  const price = await run(`(() => {
    const box = document.querySelector('.basket-price');
    return box ? { text: box.innerText.replace(/\\u00A0/g, ' '), dots: box.querySelectorAll('svg .line-chart__mark').length } : null;
  })()`)
  check(
    'касание товара — линия цены в сети «Ромашка»: две точки и «+11%»',
    price !== null && price.dots === 2 && /Ромашка · 2/.test(price.text) && /\+11\s?%/.test(price.text) && /за кг или л/.test(price.text),
    price ? `${price.dots} точки · ${price.text.split('\n').slice(0, 6).join(' / ')}` : 'блока цены нет',
  )

  const fits = await run(`(() => {
    const bad = [];
    const page = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    if (page > 0) bad.push('прокрутка вбок ' + page + ' px');
    const block = [...document.querySelectorAll('.fold__btn')].find((el) => el.textContent.trim() === 'Корзина')?.closest('section');
    if (!block) return ['блока «Корзина» нет'];
    for (const el of block.querySelectorAll('.basket-row, .basket-item, .basket-price button, .basket-price p, svg')) {
      if (el.offsetParent === null && el.tagName !== 'svg') continue;
      const rect = el.getBoundingClientRect();
      if (rect.left < 0 || rect.right > innerWidth) bad.push('за краем: ' + el.textContent.slice(0, 30));
      if (el.tagName !== 'svg' && el.scrollWidth > el.clientWidth) bad.push('вылезает: ' + el.textContent.slice(0, 30));
    }
    for (const el of block.querySelectorAll('.basket-item, .basket-price button')) {
      if (el.getBoundingClientRect().height < 44) bad.push('ниже 44 px: ' + el.textContent.slice(0, 30));
    }
    return bad;
  })()`)
  check('ширина 360 px: без прокрутки вбок, строки, кнопки и линия в окне', Array.isArray(fits) && fits.length === 0, (fits ?? ['замер не прошёл']).join('; '))

  await act(`[...document.querySelectorAll('.basket-price button')].find((el) => el.textContent.startsWith('Васильки')).click();`)
  await sleep(500)
  const other = await run(`document.querySelector('.basket-price')?.innerText ?? ''`)
  check(
    'вторая сеть — «одна покупка — сравнивать не с чем», без линии',
    has(other ?? '', 'одна покупка — сравнивать не с чем') && (await run(`document.querySelectorAll('.basket-price svg').length`)) === 0,
    line(other ?? '', 'покупка'),
  )

  // Июль: чеков нет — блок говорит словами, а не пустеет.
  await act(`document.querySelector('[aria-label="Прошлый месяц"]').click();`)
  await sleep(300)
  await act(`document.querySelector('[aria-label="Прошлый месяц"]').click();`)
  await sleep(500)
  const july = await screen()
  check('месяц без чеков — «Чеков за этот месяц нет»', has(july, 'Чеков за этот месяц нет'), line(july, 'Чеков'))

  await send('Emulation.clearDeviceMetricsOverride')
  await sleep(300)
}

/**
 * Товарные категории (Р-63, п. 3): своя заводится, двойник — отказ словами,
 * переименованная стартовая уходит в промпт новым именем, а прежнего там нет.
 */
async function goodsScenario() {
  /** Раскрыть блок по заголовку, если свёрнут: что раскрыто, помнит устройство. */
  const unfold = (title) =>
    act(`
      const head = startsWith('.fold__btn', ${JSON.stringify(title)});
      if (head.getAttribute('aria-expanded') === 'false') head.click();
    `)
  const add = (name) =>
    act(`
      const field = document.querySelector('input[placeholder="Новая категория"]');
      set(field, ${JSON.stringify(name)});
      field.closest('.row').querySelector('button').click();
    `)
  /** Строки блока «Товарные категории» — названия, без кнопок. */
  const goodsNames = () =>
    run(`(() => {
      const block = document.querySelector('input[placeholder="Новая категория"]').closest('section');
      return [...block.querySelectorAll('.plain > li > .line__main')].map((el) => (el.childNodes[0]?.textContent ?? el.value ?? '').trim());
    })()`)

  await go('/books')
  await unfold('Товарные категории')
  await sleep(400)
  const opened = await screen()
  check(
    '«Товарные категории» на «Счетах и категориях» — со стартовыми и подписью про ИИ',
    has(opened, 'ИИ выбирает только из этого списка') && has(opened, 'Молочное и яйца'),
    line(opened, 'ИИ выбирает'),
  )

  await add('Кофе')
  await sleep(700)
  const withCoffee = (await goodsNames()) ?? []
  check('своя товарная категория «Кофе» завелась', withCoffee.includes('Кофе'), withCoffee.join(', '))

  await add('кофе')
  await sleep(700)
  const twin = await screen()
  const twice = (await goodsNames()) ?? []
  check(
    'та же «кофе» — отказ «уже есть», второй нет',
    has(twin, 'товарная категория «кофе» уже есть') && twice.filter((each) => each.toLowerCase() === 'кофе').length === 1,
    line(twin, 'уже есть'),
  )

  await act(`
    const row = [...document.querySelectorAll('.line')].find((el) => el.querySelector('.line__main')?.textContent.trim() === 'Сладкое');
    [...row.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Переименовать').click();
  `)
  await sleep(300)
  await act(`
    const field = document.querySelector('li.line > input.line__main');
    set(field, 'Сладости');
    blur(field);
  `)
  await sleep(700)
  const renamed = (await goodsNames()) ?? []
  check(
    'стартовая «Сладкое» переименована в «Сладости»',
    renamed.includes('Сладости') && !renamed.includes('Сладкое'),
    renamed.join(', '),
  )

  // Отвергнутое «кофе» ещё в поле: с ним уход спросил бы (Р-97).
  await act(`set(document.querySelector('input[placeholder="Новая категория"]'), '');`)
  await sleep(300)
  await go('/import')
  await unfold('Как подготовить файл')
  await sleep(300)
  await unfold('Показать промпт')
  await sleep(400)
  const prompt = await screen()
  check(
    'в промпте — «Кофе» и «Сладости», «Сладкого» нет',
    has(prompt, '«Кофе»') && has(prompt, '«Сладости»') && !has(prompt, '«Сладкое»'),
    line(prompt, '«Сладости»') || line(prompt, 'Товарные категории — только'),
  )
}

/**
 * Деление чека на людей (Р-68), на ширине телефона. Чек кафе без операции:
 * три лимонада — два Боре и один новому человеку, пицца — на всех, итог
 * больше строк на обслуживание. «Записать» двойным тапом — одна комната
 * и одна трата с теми же долями; правка меняет ту же трату; снятие убирает
 * её, а отметки остаются. Затем у чека появляется операция: разделён — расход
 * месяца меньше ровно на чужие доли, снят — прежний (Р-69).
 * «Я» прогона — Аня. Второй чек — на сорок строк
 * и шестерых: замер на 320 и 360 px, доли внизу видны при прокрутке.
 */
async function splitScenario() {
  const narrow = (width) => send('Emulation.setDeviceMetricsOverride', { width, height: 700, deviceScaleFactor: 2, mobile: true })
  const flat = (text) => (text ?? '').replace(/[  ]/g, ' ').replace(/\s+/g, ' ')
  const card = (shop) => `[...document.querySelectorAll('li.line')].find((el) => el.textContent.startsWith(${JSON.stringify(shop)}))`
  const inCard = (shop, body) => act(`const card = ${card(shop)}; const button = (label) => [...card.querySelectorAll('button')].find((el) => el.textContent.trim() === label);\n${body}`)
  const cardText = async (shop) => flat(await run(`${card(shop)}?.innerText ?? ''`))
  const totals = async () => flat(await run(`document.querySelector('.split-total')?.innerText ?? ''`))
  const CAFE = 'Кафе «Прогон»'
  const LONG = 'Столовая «Прогон»'
  const month = async () => {
    await go('/')
    await act(`unfoldAll(document);`)
    await sleep(500)
  }

  await narrow(360)
  const receipt = (shop, total, lines) => ({ shop, date: '2026-09-18', time: '21:00', account: 'Синий банк', total, category: 'Транспорт', lines })
  const file = {
    format: 'zloty-import',
    version: 1,
    receipts: [
      receipt(CAFE, 1260, [
        { text: 'ЛИМОНАД', product: 'Лимонад', qty: 3, unit: 'шт', sum: 900, goods: 'Напитки' },
        { text: 'ПИЦЦА', product: 'Пицца', sum: 300, goods: 'Готовая еда' },
      ]),
      receipt(LONG, 4000, Array.from({ length: 40 }, (_, at) => ({ text: `БЛЮДО ДНЯ С ДЛИННЫМ НАЗВАНИЕМ ${at + 1}`, qty: 2, unit: 'шт', sum: 100 }))),
    ],
  }
  await go('/import')
  await act(`set(document.querySelector('.import__text'), ${JSON.stringify(JSON.stringify(file))});`)
  await sleep(300)
  await act(`byText('button', 'Разобрать').click();`)
  await sleep(700)
  await act(`startsWith('button', 'Загрузить ').click();`)
  await sleep(900)

  await month()
  await inCard(CAFE, `button('Разделить').click();`)
  await sleep(400)
  await inCard(CAFE, `button('Боря').click(); set(card.querySelector('input[aria-label="Имя нового человека"]'), 'Вера');`)
  await sleep(300)
  await inCard(CAFE, `button('Добавить').click();`)
  await sleep(800)
  const tapLine = (at, who) =>
    inCard(CAFE, `[...card.querySelectorAll('.split-line')[${at}].querySelectorAll('.chip')].find((el) => el.textContent.startsWith(${JSON.stringify(who)})).click();`)
  await tapLine(0, 'Боря')
  await sleep(150)
  await tapLine(0, 'Боря')
  await sleep(150)
  await tapLine(0, 'Вера')
  await sleep(300)
  const form = await cardText(CAFE)
  check(
    '«Разделить»: части «Боря ×2», строка без отметок — «на всех», обслуживание названо',
    form.includes('Боря ×2') && form.includes('на всех') && form.includes('больше суммы строк на 60,00 ₽'),
    form.slice(0, 200),
  )
  check('доли внизу: Аня 105, Боря 735, Вера 420 — вместе 1 260', (await totals()) === 'Аня — 105,00 ₽, Боря — 735,00 ₽, Вера — 420,00 ₽', await totals())

  await inCard(CAFE, `const save = button('Записать'); save.click(); save.click();`)
  await sleep(1200)
  const saved = await cardText(CAFE)
  check(
    'чек разделён: «Моя доля 105,00 ₽ из 1 260,00 ₽ · комната «Боря, Вера»»',
    saved.includes('Моя доля 105,00 ₽ из 1 260,00 ₽ · комната «Боря, Вера»') && saved.includes('Изменить деление'),
    saved,
  )

  await inCard(CAFE, `card.querySelector('.split a').click();`)
  await sleep(800)
  await act(`unfoldAll(document);`)
  await sleep(300)
  const room = flat(await screen())
  check(
    'в комнате — одна трата с теми же долями, событие — магазин и дата',
    room.includes('Аня 105,00 ₽ · Боря 735,00 ₽ · Вера 420,00 ₽') &&
      /1 событие/i.test(room) &&
      has(room, `${CAFE}, 18.09.2026`) &&
      has(room, '1 трата'),
    room.slice(0, 160),
  )

  await month()
  await inCard(CAFE, `button('Изменить деление').click();`)
  await sleep(400)
  check('«Изменить деление» открывает прежние отметки', (await cardText(CAFE)).includes('Боря ×2') && (await totals()).includes('Боря — 735,00 ₽'), await totals())
  await tapLine(1, 'Аня')
  await sleep(300)
  await inCard(CAFE, `button('Сохранить').click();`)
  await sleep(1000)
  const changed = await cardText(CAFE)
  check('правка меняет ту же трату: моя доля 315', changed.includes('Моя доля 315,00 ₽ из 1 260,00 ₽'), changed)
  const written = await run(`(async () => {
    const base = await new Promise((done, fail) => { const ask = indexedDB.open('zloty'); ask.onsuccess = () => done(ask.result); ask.onerror = () => fail(ask.error); });
    const all = (store) => new Promise((done) => { const ask = base.transaction(store).objectStore(store).getAll(); ask.onsuccess = () => done(ask.result); });
    const receipt = (await all('receipts')).find((each) => each.shop === ${JSON.stringify(CAFE)});
    const out = {
      rooms: (await all('rooms')).filter((each) => !each.deleted && each.name === 'Боря, Вера').length,
      events: (await all('roomEvents')).filter((each) => !each.deleted && each.name.startsWith(${JSON.stringify(CAFE)})).length,
      spends: (await all('roomSpends')).filter((each) => !each.deleted && each.title === ${JSON.stringify(CAFE)}).map((each) => each.id === receipt.id),
    };
    base.close();
    return out;
  })()`)
  check(
    'двойной тап и правка — одна комната, одно событие, одна трата с id чека',
    written?.rooms === 1 && written.events === 1 && written.spends.length === 1 && written.spends[0] === true,
    JSON.stringify(written),
  )

  await inCard(CAFE, `button('Снять деление').click();`)
  await sleep(300)
  await inCard(CAFE, `button('Точно снять').click();`)
  await sleep(900)
  const undone = await cardText(CAFE)
  check('«Снять деление» со второго нажатия — чек снова не разделён', !undone.includes('Моя доля') && undone.includes('Разделить'), undone)
  await inCard(CAFE, `button('Разделить').click();`)
  await sleep(400)
  check('отметки после снятия остались', (await cardText(CAFE)).includes('Боря ×2'), await totals())
  await inCard(CAFE, `button('Отмена').click();`)
  await sleep(300)

  // ── Разделённый чек в расходе (Р-69): операция чека входит своей долей
  //    сама; снять деление — расход прежний.
  /** Весь расход месяца в копейках: обычный и особый вместе. */
  const expense = () =>
    run(`['Расход обычный', 'Расход особый'].reduce((sum, name) => {
      const row = [...document.querySelectorAll('li.line')].find((el) => el.textContent.trim().startsWith(name));
      const found = row.lastElementChild.textContent.replace(/[\\s\\u00a0\\u202f]/g, '').match(/\\d+(?:,\\d+)?/);
      return sum + (found ? Math.round(Number(found[0].replace(',', '.')) * 100) : 0);
    }, 0)`)
  const entryRow = `[...document.querySelectorAll('li.line')].find((el) => el.textContent.includes('чек · ${CAFE}'))`
  const inEntry = (body) =>
    act(`const row = ${entryRow}; const button = (label) => [...row.querySelectorAll('button')].find((el) => el.textContent.trim() === label);\n${body}`)
  const entryText = async () => flat(await run(`${entryRow}?.innerText ?? ''`))
  const sideways = () => run('document.documentElement.scrollWidth - document.documentElement.clientWidth')

  await inCard(CAFE, `button('Создать операцию сейчас').click();`)
  await sleep(900)
  await month()
  const whole = await expense()

  await go('/entries')
  // Кнопки строки — под палец: от 44 px, не вплотную, на 360 px — не больше двух рядов.
  const touch = await run(`(() => {
    const rects = [...(${entryRow}?.querySelectorAll(':scope > .row button') ?? [])].map((el) => ({ name: el.textContent.trim(), rect: el.getBoundingClientRect() }));
    const bad = rects.length < 4 ? ['кнопок ' + rects.length] : [];
    for (const { name, rect } of rects) if (rect.width < 44 || rect.height < 44) bad.push(name + ' ' + Math.round(rect.width) + '×' + Math.round(rect.height));
    rects.forEach((one, at) => rects.slice(at + 1).forEach((two) => {
      const gap = Math.max(two.rect.left - one.rect.right, one.rect.left - two.rect.right, two.rect.top - one.rect.bottom, one.rect.top - two.rect.bottom);
      if (gap < 7.5) bad.push(one.name + ' вплотную к ' + two.name);
    }));
    const lines = new Set(rects.map(({ rect }) => Math.round(rect.top))).size;
    if (lines > 2) bad.push('рядов ' + lines);
    return bad;
  })()`)
  check('кнопки строки операции на 360 px — от 44 px, не вплотную, не больше двух рядов', Array.isArray(touch) && touch.length === 0, (touch ?? ['замер не прошёл']).join('; '))
  await inEntry(`button('Чек').click();`)
  await sleep(400)
  await inEntry(`button('Разделить').click();`)
  await sleep(400)
  const payers = await run(`[...document.querySelector('.split-form select').options].map((each) => [each.textContent, each.disabled])`)
  check(
    'у чека есть операция — другого плательщика не выбрать: «сначала отвяжите операцию» (Р-71)',
    JSON.stringify(payers) === '[["Аня",false],["Боря",true],["Вера",true]]' && (await entryText()).includes('сначала отвяжите операцию'),
    JSON.stringify(payers),
  )
  await inEntry(`button('Записать').click();`)
  await sleep(1000)
  const shared = await entryText()
  check(
    'под операцией разделённого чека — «своя доля 315,00 ₽ … по чеку», сумма банка на месте',
    shared.includes(`своя доля 315,00 ₽ · ${CAFE}, комната «Боря, Вера» · по чеку`) && shared.includes('1 260,00 ₽'),
    shared.slice(0, 200),
  )
  await inEntry(`button('Связь').click();`)
  await sleep(400)
  const why = await entryText()
  check(
    '«Связь» у неё — пояснение, а не выбор',
    why.includes('Связь — от деления чека') && (await run(`${entryRow}.querySelectorAll('select').length`)) === 0,
    why.slice(0, 200),
  )
  check('пояснение связи на 360 px — без прокрутки вбок', (await sideways()) === 0, String(await sideways()))
  await month()
  const mine = await expense()
  check('расход месяца меньше ровно на чужие доли — 945,00 ₽', whole - mine === 94500, `${whole / 100} → ${mine / 100}`)

  await go('/entries')
  await inEntry(`button('Чек').click();`)
  await sleep(400)
  await inEntry(`row.querySelector('.split a').click();`)
  await sleep(800)
  await act(`unfoldAll(document);`)
  await sleep(300)
  await act(`
    const row = [...document.querySelectorAll('li.line')].find((el) => el.textContent.trim().startsWith(${JSON.stringify(CAFE)}));
    [...row.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Удалить').click();
  `)
  await sleep(600)
  const warned = flat(await screen())
  check(
    'удаление траты разделённого чека предупреждает: операция войдёт в расход целиком',
    warned.includes('Это трата разделённого чека: операция снова войдёт в расход месяца целиком.') && warned.includes('Точно удалить'),
    warned.slice(0, 200),
  )
  check('предупреждение на 360 px — без прокрутки вбок', (await sideways()) === 0, String(await sideways()))
  await act(`byText('button', 'Отмена').click();`)
  await sleep(300)

  await go('/entries')
  await inEntry(`button('Чек').click();`)
  await sleep(400)
  await inEntry(`button('Снять деление').click();`)
  await sleep(300)
  await inEntry(`button('Точно снять').click();`)
  await sleep(900)
  check('деление снято — доли под операцией нет', !(await entryText()).includes('своя доля'), (await entryText()).slice(0, 160))
  await month()
  const back = await expense()
  check('после «Снять деление» расход месяца прежний', back === whole, `${back / 100} и ${whole / 100}`)

  await friendPaidScenario({ narrow, flat, receipt, month, expense, inCard, cardText, sideways })
  await narrow(360)
  await month()

  // Длинный чек: сорок строк, шестеро, у одного — длинное имя.
  await inCard(LONG, `button('Разделить').click();`)
  await sleep(400)
  for (const name of ['Глеб', 'Дарья', 'Константин Константинопольский']) {
    await inCard(LONG, `set(card.querySelector('input[aria-label="Имя нового человека"]'), ${JSON.stringify(name)});`)
    await sleep(200)
    await inCard(LONG, `button('Добавить').click();`)
    await sleep(700)
  }
  await inCard(LONG, `button('Боря').click(); button('Вера').click();`)
  await sleep(200)
  await inCard(LONG, `for (const chip of card.querySelectorAll('.split-line .chip')) chip.click();`)
  await sleep(200)
  await inCard(LONG, `for (const chip of card.querySelectorAll('.split-line .chip')) chip.click();`)
  await sleep(400)
  for (const width of [320, 360]) {
    await narrow(width)
    await sleep(400)
    const bad = await run(`(async () => {
      const bad = [];
      const page = document.documentElement.scrollWidth - document.documentElement.clientWidth;
      if (page > 0) bad.push('прокрутка вбок ' + page + ' px');
      const form = document.querySelector('.split-form');
      if (!form) return ['формы нет'];
      const people = form.querySelector('.split-line').querySelectorAll('.chip').length;
      if (people !== 6 || form.querySelectorAll('.split-line').length !== 40) bad.push('людей ' + people);
      const edge = form.getBoundingClientRect();
      for (const el of form.querySelectorAll('button, input, select, p, .split-line__head, .split-total')) {
        const rect = el.getBoundingClientRect();
        if (rect.left < edge.left || rect.right > edge.right + 0.5) bad.push('за краем: ' + el.textContent.slice(0, 30));
        // Поле и список длинное значение прокручивают внутри себя — это не надпись.
        if (!/INPUT|SELECT/.test(el.tagName) && el.scrollWidth > el.clientWidth) bad.push('вылезает: ' + el.textContent.slice(0, 30));
        if (/BUTTON|INPUT|SELECT/.test(el.tagName) && rect.height < 44) bad.push('ниже 44 px: ' + el.textContent.slice(0, 30));
      }
      const tabs = document.querySelector('.tabs').getBoundingClientRect().top;
      for (const at of [0, 20, 39]) {
        form.querySelectorAll('.split-line')[at].scrollIntoView({ block: 'center' });
        await new Promise((done) => setTimeout(done, 100));
        const bar = form.querySelector('.split-total').getBoundingClientRect();
        // Рамка панели — один пиксель сверх её высоты, он ложится на поле полосы.
        if (bar.top < 0 || bar.bottom > tabs + 1.5) bad.push('доли не видны у строки ' + (at + 1));
      }
      return bad;
    })()`)
    check(`форма деления на ${width} px: 40 строк, шестеро, без прокрутки вбок, касание от 44 px, доли видны`, Array.isArray(bad) && bad.length === 0, (bad ?? ['замер не прошёл']).slice(0, 5).join('; '))
  }
  await inCard(LONG, `button('Отмена').click();`)
  await sleep(300)
  await send('Emulation.clearDeviceMetricsOverride')
  await sleep(300)
}

/**
 * Чек, за который платил друг (Р-71). «Кто платил — Боря»: чека нет в «Чеках
 * без операции», расход месяца вырос на мою долю (Р-74); открывается он из
 * комнаты, оттуда же копируется текст друзьям. Перевод другу отмечен и внесён
 * расходом — «Месяц» предлагает связать, а комната с долей не удаляется (Р-75).
 * Плательщик обратно «я» — чек снова ждёт операцию, а расход прежний.
 * Замер формы и открытого чека — на 320 и 360 px.
 */
async function friendPaidScenario({ narrow, flat, receipt, month, expense, inCard, cardText, sideways }) {
  const BAR = 'Бар «Прогон»'
  const pick = (value) => `(() => {
    const select = [...document.querySelectorAll('.split-form label')].find((el) => el.textContent.startsWith('Кто платил')).querySelector('select');
    const option = [...select.options].find((el) => el.textContent.trim() === ${JSON.stringify(value)});
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, option.value);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`
  /** Что не так с вёрсткой блока: край окна, надписи, высота кнопок — на двух ширинах. */
  const fits = async (selector) => {
    const bad = []
    for (const width of [320, 360]) {
      await narrow(width)
      await sleep(400)
      if ((await sideways()) > 0) bad.push(`${width}: прокрутка вбок`)
      const found = await run(`(() => {
        const root = document.querySelector(${JSON.stringify(selector)});
        if (!root) return ['блока нет'];
        const bad = [];
        for (const el of root.querySelectorAll('button, select, input, p, label')) {
          const rect = el.getBoundingClientRect();
          if (rect.left < 0 || rect.right > document.documentElement.clientWidth + 0.5) bad.push('за краем: ' + el.textContent.slice(0, 30));
          if (!/INPUT|SELECT/.test(el.tagName) && el.scrollWidth > el.clientWidth) bad.push('вылезает: ' + el.textContent.slice(0, 30));
          if (/BUTTON|INPUT|SELECT/.test(el.tagName) && rect.height < 44) bad.push('ниже 44 px: ' + el.textContent.slice(0, 30));
        }
        return bad;
      })()`)
      bad.push(...found.map((each) => `${width}: ${each}`))
    }
    return bad
  }
  const row = `[...document.querySelectorAll('li.line')].find((el) => el.textContent.trim().startsWith(${JSON.stringify(BAR)}))`
  const inRow = (body) =>
    act(`const row = ${row}; const button = (label) => [...row.querySelectorAll('button')].find((el) => el.textContent.trim() === label);\n${body}`)
  const rowText = async () => flat(await run(`${row}?.innerText ?? ''`))

  const file = {
    format: 'zloty-import',
    version: 1,
    receipts: [
      receipt(BAR, 900, [
        { text: 'СТЕЙК', product: 'Стейк', sum: 500, goods: 'Готовая еда' },
        { text: 'НАЧОС', product: 'Начос', sum: 400, goods: 'Готовая еда' },
      ]),
    ],
  }
  await go('/import')
  await act(`set(document.querySelector('.import__text'), ${JSON.stringify(JSON.stringify(file))});`)
  await sleep(300)
  await act(`byText('button', 'Разобрать').click();`)
  await sleep(700)
  await act(`startsWith('button', 'Загрузить ').click();`)
  await sleep(900)
  await month()
  const before = await expense()

  await inCard(BAR, `button('Разделить').click();`)
  await sleep(400)
  await inCard(BAR, `button('Боря').click();`)
  await sleep(300)
  await run(pick('Боря'))
  await inCard(BAR, `[...card.querySelectorAll('.split-line')[0].querySelectorAll('.chip')].find((el) => el.textContent.startsWith('Боря')).click();`)
  await sleep(300)
  const form = await cardText(BAR)
  check(
    '«Кто платил — Боря»: сказано, что операции не будет, а доля войдёт в расход сама (Р-71, Р-74)',
    form.includes('Операции по этому чеку не будет, а ваша доля войдёт в расход месяца сама — в день траты'),
    form.slice(0, 200),
  )
  const formBad = await fits('.split-form')
  check('форма с «Кто платил» на 320 и 360 px — ничего не вылезает, касание от 44 px', formBad.length === 0, formBad.slice(0, 4).join('; '))
  await inCard(BAR, `button('Записать').click();`)
  await sleep(1200)
  await month()
  const gone = flat(await screen())
  check('платил друг — чека нет в «Чеках без операции»', (await cardText(BAR)) === '' && /Чеки без операции/i.test(gone), line(gone, 'Чеки без операции').slice(0, 80))
  const withFriend = await expense()
  check('платил друг — расход месяца вырос ровно на мою долю, 200,00 ₽ (Р-74)', withFriend - before === 20000, `${before / 100} → ${withFriend / 100}`)
  check('в основании расхода трата друга названа отдельно от операций', /расход — по \d+ операци[а-я]+ и \d+ трат[а-я]+, за котор[а-я]+ платил другой/.test(gone), line(gone, 'платил другой').slice(0, 160))

  // Комната — та, куда легла трата: её адрес — по записям.
  const roomId = await run(`(async () => {
    const base = await new Promise((done, fail) => { const ask = indexedDB.open('zloty'); ask.onsuccess = () => done(ask.result); ask.onerror = () => fail(ask.error); });
    const all = (store) => new Promise((done) => { const ask = base.transaction(store).objectStore(store).getAll(); ask.onsuccess = () => done(ask.result); });
    const spend = (await all('roomSpends')).find((each) => !each.deleted && each.title === ${JSON.stringify(BAR)});
    const event = (await all('roomEvents')).find((each) => each.id === spend?.eventId);
    base.close();
    return event?.roomId ?? '';
  })()`)
  const openRoom = async () => {
    await go(`/debts/${roomId}`)
    await act(`unfoldAll(document);`)
    await sleep(400)
  }
  await openRoom()
  await inRow(`button('Чек').click();`)
  await sleep(500)
  const opened = await rowText()
  check(
    'в комнате у траты — «Чек»: строки, «входит в расход месяца», правка и снятие деления',
    ['Стейк', 'Начос', 'Моя доля 200,00 ₽ из 900,00 ₽ — входит в расход месяца', 'Изменить деление', 'Снять деление', 'Скопировать друзьям'].every((each) => opened.includes(each)) &&
      !opened.includes('Отвязать'),
    opened.slice(0, 300),
  )
  await run(`${row}.id = 'friend-row'`)
  const openedBad = await fits('#friend-row')
  check('открытый чек в комнате на 320 и 360 px — ничего не вылезает', openedBad.length === 0, openedBad.slice(0, 4).join('; '))

  await run(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (text) => { window.__copied = text; return Promise.resolve(); } } })`)
  await inRow(`button('Скопировать друзьям').click();`)
  await sleep(500)
  const copied = String(await run('window.__copied')).replace(/[  ]/g, ' ')
  check(
    '«Скопировать друзьям»: кто платил, кто что взял, «на всех», кто кому сколько',
    copied ===
      `${BAR}, 18.09.2026 — 900,00 ₽\nКто платил: Боря\n\nАня — 200,00 ₽\nБоря — 700,00 ₽: Стейк\nНа всех поровну: Начос\n\nЗа этот чек:\nАня → Боря: 200,00 ₽\n` &&
      (await rowText()).includes('Чек скопирован'),
    copied.replace(/\n/g, ' / '),
  )
  await run(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => Promise.reject(new Error('нет')) } })`)
  await inRow(`button('Скопировать друзьям').click();`)
  await sleep(500)
  check('буфер не дался — та же фраза, что у «Итога друзьям»', (await rowText()).includes('Скопировать не вышло: браузер не дал доступ к буферу обмена'))

  // ── Перевод другу (Р-75): отмечен в комнате, расход на ту же сумму внесён —
  //    «Месяц» показывает пару, «Связать» убирает второй расход.
  const roomName = await run(`document.querySelector('#root h1').textContent.trim()`)
  await act(`[...startsWith('li.line', 'Аня → Боря').querySelectorAll('button')].find((el) => el.textContent.trim() === 'Перевели').click();`)
  await sleep(900)
  const hintRow = `[...document.querySelectorAll('li.line')].find((el) => el.textContent.includes('Похоже на перевод'))`
  await month()
  check('операции нет — подсказывать нечего', !(await run(`Boolean(${hintRow})`)))

  await go('/entries')
  await act(`byText('button', 'Внести').click();`)
  await sleep(500)
  await act(`
    const choose = (label) => {
      const list = [...document.querySelectorAll('.form select')].find((each) => [...each.options].some((option) => option.textContent.startsWith(label)));
      set(list, [...list.options].find((option) => option.textContent.startsWith(label)).value);
      list.dispatchEvent(new Event('change', { bubbles: true }));
    };
    choose('Синий банк');
    choose('Еда');
    set(document.querySelector('input[placeholder="1234,56"]'), '200');
    const note = [...document.querySelectorAll('.field')].find((el) => el.textContent.includes('Заметка'));
    set(note.querySelector('input'), 'прогон: Боре за бар');
  `)
  await sleep(300)
  await act(`byText('button', 'Записать').click();`)
  await sleep(900)
  await month()
  const twice = await expense()
  check('несвязанный перевод другу — расход второй раз, +200,00 ₽', twice - withFriend === 20000, `${withFriend / 100} → ${twice / 100}`)
  const hint = flat(await run(`${hintRow}?.innerText ?? ''`))
  check(
    '«Месяц» показывает похожую операцию: кому, сколько, когда, какая комната (Р-75)',
    hint.includes(
      `Похоже на перевод Аня → Боря, 200,00 ₽ за ${TODAY_SHOWN}, комната «${roomName}»: пока операция не связана, расход посчитан дважды`,
    ) && hint.includes('прогон: Боре за бар'),
    hint,
  )
  await run(`${hintRow}.id = 'hint-row'`)
  const hintBad = await fits('#hint-row')
  check('подсказка на 320 и 360 px — ничего не вылезает, кнопка от 44 px', hintBad.length === 0, hintBad.slice(0, 4).join('; '))
  await act(`const link = [...${hintRow}.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Связать'); link.click(); link.click();`)
  await sleep(1000)
  const once = await expense()
  check('«Связать» — расход месяца меньше ровно на перевод', twice - once === 20000, `${twice / 100} → ${once / 100}`)
  check('и подсказки больше нет', !(await run(`Boolean(${hintRow})`)))

  // ── Комнату с долей в расходе не удалить (Р-75), трату — можно, и сказано, сколько уйдёт.
  await openRoom()
  await inRow(`button('Удалить').click();`)
  await sleep(600)
  const leaving = await rowText()
  check(
    'удаление траты друга: «Ваша доля, 200,00 ₽, уйдёт из расхода»',
    leaving.includes('Ваша доля, 200,00 ₽, уйдёт из расхода.') && leaving.includes('Точно удалить'),
    leaving.slice(0, 200),
  )
  await inRow(`button('Отмена').click();`)
  await sleep(300)
  /** «Закрыть» или «Открыть» комнату чека на «Долгах»; закрытые — в свёрнутом блоке. */
  const roomSwitch = async (label) => {
    await go('/debts')
    await sleep(400)
    await act(`unfoldAll(document);`)
    await sleep(400)
    await act(`unfoldAll(document);`)
    await sleep(400)
    await act(`
      const row = [...document.querySelectorAll('li.line')].find((el) => el.querySelector('a[href$="#/debts/${roomId}"]'));
      [...row.querySelectorAll('button')].find((el) => el.textContent.trim() === ${JSON.stringify(label)}).click();
    `)
    await sleep(800)
  }
  await roomSwitch('Закрыть')
  await openRoom()
  await act(`byText('button', 'Удалить комнату').click();`)
  await sleep(500)
  const kept = flat(await screen())
  check(
    'закрытую комнату с долей в расходе удалить нельзя, и сказано почему',
    kept.includes(
      'Ваша доля в 1 трате этой комнаты — в расходе месяцев, на 200,00 ₽. Удалите комнату — расход прошлых месяцев уменьшится, поэтому удалить нельзя.',
    ) && !kept.includes('Да, удалить'),
    kept.slice(-300),
  )
  check(
    'держит ещё и доля — снять связь перевода не советует: вышел бы второй расход',
    kept.includes('Связана с 2 операциями учёта — удалить нельзя') && !kept.includes('Сначала снимите связь'),
    kept.slice(-400),
  )
  check('отказ на 360 px — без прокрутки вбок', (await sideways()) === 0, String(await sideways()))
  await roomSwitch('Открыть')
  await openRoom()
  await inRow(`button('Чек').click();`)
  await sleep(500)

  await inRow(`button('Изменить деление').click();`)
  await sleep(500)
  const roomForm = await fits('.split-form')
  check('форма деления в комнате на 320 и 360 px — ничего не вылезает', roomForm.length === 0, roomForm.slice(0, 4).join('; '))
  await run(pick('Аня'))
  await sleep(300)
  await inRow(`button('Сохранить').click();`)
  await sleep(1000)
  check('плательщик снова «я» — «Чека» у траты в комнате нет', !(await run(`[...${row}.querySelectorAll('button')].some((el) => el.textContent.trim() === 'Чек')`)))
  await month()
  const back = await cardText(BAR)
  check('и чек снова ждёт операцию: «Моя доля», «Создать операцию сейчас»', back.includes('Моя доля 200,00 ₽ из 900,00 ₽ · комната') && back.includes('Создать операцию сейчас'), back.slice(0, 200))
  check('плательщик снова «я» — доля из расхода ушла: ждёт операцию', (await expense()) === before, `${before / 100} и ${(await expense()) / 100}`)
}

/**
 * Демо-данные (Я-44, Я-45 «FamilyCore»): вход из настроек на устройстве
 * со своими записями; в демо — полоса, выдуманные месяц, капитал и долги,
 * своих записей не видно, синхронизации нет и к GitHub не уходит ни один
 * запрос; «Выйти» спрашивает, отказ оставляет в демо; выход возвращает
 * свои записи и стирает демо-базу.
 */
async function demoScenario() {
  const bar = 'Демо: данные выдуманные'
  const onPage = (text) => `document.body.innerText.toLowerCase().includes(${JSON.stringify(text.toLowerCase())})`
  await send('Network.enable')

  await go('/capital')
  const own = await screen()
  check('до демо — свои счета на месте', has(own, 'Синий банк') && !has(own, bar), line(own, 'Синий банк'))

  await go('/settings')
  await act(`startsWith('.fold__btn', 'Демо-данные').click();`)
  await sleep(400)
  // Счёт — с нажатия: перезагрузка в демо тоже не должна звать GitHub.
  const hitsBefore = githubHits
  await act(`window.confirm = (text) => { localStorage.setItem('smokeEnterAsked', text); return true }; byText('button', 'Открыть демо').click()`)
  const entered = await waitFor(onPage(bar), 20_000)
  check('«Открыть демо» в настройках спрашивает — Я-46 «FamilyCore»', String(await run(`localStorage.getItem('smokeEnterAsked')`)).includes('сотрётся при выходе'))
  await sleep(1000)

  await go('/')
  await waitFor(onPage('Отложено'), 10_000)
  const month = (await screen()).replace(/ /g, ' ')
  check(
    'демо: полоса и «Месяц» с доходом и нормой сбережений — Я-44 «FamilyCore»',
    entered && has(month, bar) && /\d+% дохода/.test(month) && has(month, 'цель — 20%') && !has(month, 'не внесён'),
    [line(month, 'Демо'), line(month, '% дохода')].join(' · '),
  )
  check(
    'демо: «Месяц» без позиций без курса, обычный месяц посчитан',
    !has(month, 'нет курса') && /по \d+ месяц\S*, без особых трат/.test(month),
    line(month, 'без особых трат'),
  )
  // Сосед в общей базе есть (`nearbyScenario`), но рядом с выдуманным не показывается.
  await sleep(500)
  const demoMonth = await screen()
  check(
    'демо: ни «Рядом», ни «Что нового» (Р-85)',
    !(await run(`Boolean(${NEARBY})`)) && !has(demoMonth, 'Рядом') && !has(demoMonth, 'Что нового') && !has(demoMonth, 'Обновлений:'),
    line(demoMonth, 'Рядом'),
  )

  // Прошлый месяц демо: чек кафе разделён на троих. Моё — суп 320 и треть
  // пиццы 690; лимонады и десерт взяли другие.
  await act(`document.querySelector('[aria-label="Прошлый месяц"]').click();`)
  await sleep(500)
  await act(`unfoldAll(document);`)
  await sleep(500)
  const basket = await run(`(() => {
    const block = [...document.querySelectorAll('.fold__btn')].find((el) => el.textContent.trim() === 'Корзина').closest('section');
    const flat = (el) => el.textContent.replace(/\\s+/g, ' ');
    return {
      basis: [...block.querySelectorAll('.basis')].map(flat),
      rows: [...block.querySelectorAll('.basket-row')].map(flat),
      items: [...block.querySelectorAll('.basket-item')].map(flat),
    };
  })()`)
  check(
    'демо: «Корзина» называет разделённый чек — «в 1 из них — только моя доля» (Р-70)',
    /^по 3 чекам на .+ ₽; в 1 из них — только моя доля\. /.test(basket.basis[0] ?? '') && /от разделённых чеков числа месяца выше зависят/.test(basket.basis[0] ?? ''),
    basket.basis[0],
  )
  check(
    'демо: в «Корзине» от чека кафе — своё: «Готовая еда» 550, чужих лимонадов и десерта нет',
    basket.rows.some((row) => /^Готовая еда550,00 ₽/.test(row)) &&
      !basket.rows.some((row) => /^(Напитки|Сладкое)/.test(row)) &&
      basket.items.some((item) => /^Пицца1 раз · 230,00 ₽/.test(item)) &&
      !basket.items.some((item) => /^(Лимонад|Десерт)/.test(item)),
    [...basket.rows, ...basket.items].join(' | '),
  )

  await go('/capital')
  await sleep(500)
  const capital = await screen()
  check(
    'демо: «Капитал» — выдуманные счета со снимками, своих не видно, курса хватает',
    has(capital, bar) &&
      has(capital, 'Северный банк') &&
      has(capital, 'Брокерский счёт') &&
      !has(capital, 'Синий банк') &&
      !has(capital, 'нет курса') &&
      !has(capital, 'без снимка'),
    line(capital, 'Северный банк'),
  )

  // «Почему изменился капитал» (Р-80): третий вопрос, в тексте — динамика и раскладка.
  await go('/ai')
  await waitFor(`[...document.querySelectorAll('button')].some((el) => el.textContent.trim() === 'Скопировать' && !el.disabled)`, 10_000)
  await run(`(() => {
    window.__copied = null;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (text) => { window.__copied = text; return Promise.resolve(); } } });
  })()`)
  await act(`[...document.querySelectorAll('[aria-label="Вопрос"] button')][2].click();`)
  await sleep(300)
  await act(`byText('button', 'Скопировать').click();`)
  await sleep(600)
  const why = String(await run('window.__copied')).replace(/[  ]/g, ' ')
  check(
    'демо: «Спросить ИИ» → третий вопрос — в тексте «Динамика по месяцам» и «Капитал» с раскладкой (Р-80)',
    why.startsWith('Объясни, почему изменился мой капитал') &&
      why.indexOf('## Учёт') < why.indexOf('## Динамика по месяцам') &&
      why.indexOf('## Динамика по месяцам') < why.indexOf('## Капитал') &&
      /\| ещё идёт, по \d\d\.\d\d;/.test(why) &&
      /- Курс и цена валют, USD: [+−]/.test(why) &&
      /- Свои деньги: /.test(why) &&
      /- Не объяснено записями: −350,00 ₽/.test(why) &&
      /«Наличные», .+: разница 350,00 ₽/.test(why),
    line(why, 'изменение '),
  )

  await go('/debts')
  for (let pass = 0; pass < 3; pass++) {
    await act(`unfoldAll(document);`)
    await sleep(300)
  }
  const debts = await screen()
  check(
    'демо: «Долги» — разовый долг и комната',
    has(debts, bar) && has(debts, 'Вера') && has(debts, 'Дача'),
    [line(debts, 'Вера'), line(debts, 'Дача')].join(' · '),
  )

  await go('/entries')
  await act(`document.querySelector('[aria-label="Прошлый месяц"]').click();`)
  await sleep(500)
  await act(`
    const row = [...document.querySelectorAll('li.line')].find((el) => el.textContent.includes('чек · Кафе «Одуванчик»'));
    [...row.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Чек').click();
  `)
  await sleep(400)
  const cafe = await screen()
  check('демо: чек кафе разделён — «Моя доля … комната «Боря, Вера»» (Р-68)', /Моя доля .+ из .+ · комната «Боря, Вера»/.test(cafe) && !has(cafe, 'доли изменены'), line(cafe, 'Моя доля'))
  check('демо: операция этого чека — своей долей, «по чеку» (Р-69)', /своя доля .+ · Кафе «Одуванчик», комната «Боря, Вера» · по чеку/.test(cafe), line(cafe, 'по чеку'))

  await foundInDemo()

  await go('/receipts')
  await sleep(300)
  const steps = await screen()
  check(
    'демо: экран «Чек» с шагами, вместо поля — «В демо импорта нет» (Р-104)',
    has(steps, '1. Скопируйте промпт') && has(steps, 'В демо импорта нет') && !(await run(`Boolean(document.querySelector('.import__text'))`)),
    line(steps, 'В демо'),
  )

  await go('/settings')
  await sleep(500)
  const settings = await screen()
  const syncFold = await run(`[...document.querySelectorAll('.fold__btn')].some((el) => el.textContent.trim().startsWith('Синхронизация'))`)
  check(
    'в демо «Синхронизации» в настройках нет, «Демо-данные» — с выходом',
    syncFold === false && has(settings, 'Выйти из демо'),
    line(settings, 'демо'),
  )
  check(
    'в демо раздела «Рядом» в «Настройках» нет (Р-85)',
    (await run(`[...document.querySelectorAll('.fold__btn')].some((el) => el.textContent.trim() === 'Рядом')`)) === false,
  )
  check('в демо ни одного запроса к GitHub — Я-44 «FamilyCore»', githubHits === hitsBefore, `запросов ${githubHits - hitsBefore}`)

  // «Недавно удалённое» — в демо: удаление и возврат своих записей не трогают,
  // а выход всё сотрёт. Операция без чека: у чека при удалении своя строка.
  await go('/entries')
  const demoRow = `[...document.querySelectorAll('li.line')].find((el) =>
    [...el.querySelectorAll('button')].some((each) => each.textContent.trim() === 'Удалить') && !el.textContent.includes('чек ·'))`
  const rowText = () => run(`(${demoRow}?.textContent ?? '').replace(/\\s+/g, ' ')`)
  const rowBefore = await rowText()
  const monthBefore = await screen()
  await act(`[...${demoRow}.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Удалить').click();`)
  await sleep(300)
  await act(`byText('button', 'Точно удалить').click();`)
  await sleep(700)
  const monthWithout = await screen()
  await go('/settings')
  await act(`startsWith('.fold__btn', 'Недавно удалённое').click();`)
  await waitFor(`document.querySelector('.deleted__row')`)
  const deletedText = await run(`document.querySelector('.deleted__row')?.innerText ?? ''`)
  check(
    'удалённая операция видна в «Настройках» суммой, днём и счётом',
    /\d,\d\d .+, \d\d\.\d\d\.\d{4} · /.test(deletedText.replace(/ /g, ' ')) && has(deletedText, 'удалено'),
    deletedText.replace(/\s+/g, ' '),
  )
  await act(`document.querySelector('.deleted__row .btn').click();`)
  await waitFor(`document.body.innerText.includes('Вернулось: ')`)
  await go('/entries')
  check(
    '«Вернуть» — операция снова в списке, экран месяца прежний',
    monthWithout !== monthBefore && (await rowText()) === rowBefore && (await screen()) === monthBefore,
    rowBefore,
  )
  check('в демо ни одного запроса к серверу звонков (Р-77)', bellHits === 0, `запросов ${bellHits}`)

  await act(`window.confirm = () => false; document.querySelector('.demo-bar__leave')?.click();`)
  await sleep(700)
  check('«Выйти» с отказом — демо остаётся — Я-45 «FamilyCore»', has(await screen(), bar))

  await act(`window.confirm = (text) => { localStorage.setItem('smokeAsked', text); return true }; document.querySelector('.demo-bar__leave')?.click();`)
  await sleep(1500)
  await waitFor(`!${onPage(bar)}`, 20_000)
  await go('/capital')
  await sleep(500)
  const back = await screen()
  const asked = await run(`localStorage.getItem('smokeAsked')`)
  const bases = await run(`indexedDB.databases().then((list) => list.map((each) => each.name).join(', '))`)
  check(
    'выход: спросил, свои счета вернулись, демо-база стёрта — Я-44, Я-45 «FamilyCore»',
    has(asked ?? '', 'сотрётся') &&
      has(back, 'Синий банк') &&
      !has(back, bar) &&
      !has(back, 'Северный банк') &&
      !String(bases).split(', ').includes('zloty-demo'),
    `${asked}; базы: ${bases}`,
  )
  await send('Network.disable')
}

/**
 * «Нашёл сам» (Р-82) на демо: «Связь» подорожала — «Обновить сумму»;
 * «Звукотека» похожа на подписку — «Завести» двумя тапами подряд, и в
 * справочнике она одна, а в «Регулярных» уже внесена. Сказать больше нечего —
 * блока нет.
 */
async function foundInDemo() {
  const flat = (text) => String(text).replace(/\s+/g, ' ')
  const fold = (title) => `[...document.querySelectorAll('.fold__btn')].find((el) => el.textContent.trim().startsWith('${title}'))?.closest('section')`
  const block = fold('Нашёл сам')
  const text = async (expression) => flat(await run(`${expression}?.innerText ?? ''`))

  await go('/entries')
  await sleep(500)
  const first = await text(block)
  check(
    'демо: «Нашёл сам» — подписка и подорожание, с числами (Р-82)',
    /ЗВУКОТЕКА — 299,00 ₽ каждый месяц, [34] раза с [а-я]+/.test(first) &&
      has(first, 'Связь: было 650,00 ₽, стало 720,00 ₽ — на 840,00 ₽ в год больше'),
    first,
  )
  await act(`byText('button', 'Обновить сумму').click();`)
  await sleep(700)
  const second = await text(block)
  check(
    '«Обновить сумму» — строки о цене нет, «Регулярные» ждут новую',
    !has(second, 'Связь') && has(second, 'ЗВУКОТЕКА') && has(await text(fold('Регулярные')), 'Связь · ждём 720,00 ₽'),
    second,
  )
  // Два тапа подряд — раньше перерисовки: шаблон один (Р-60).
  await act(`const button = byText('button', 'Завести'); button.click(); button.click();`)
  await sleep(900)
  check('«Завести» — строка пропала, и блока больше нет', !(await run(`Boolean(${block})`)))
  // Месяц назад подписка точно списалась: день прогона на это не влияет.
  await act(`document.querySelector('[aria-label="Прошлый месяц"]').click();`)
  await sleep(500)
  const known = await text(fold('Регулярные'))
  check('прошлый месяц: подписка в «Регулярных» уже внесена', /ЗВУКОТЕКА · ждём 299,00 ₽ внесено 299,00 ₽/.test(known), known)

  await go('/books')
  await act(`unfoldAll(document);`)
  await sleep(500)
  const books = flat(await screen())
  check('и одна в справочнике регулярных', books.split('ЗВУКОТЕКА').length === 2, line(books, 'ЗВУКОТЕКА').slice(0, 60))
}

/**
 * Поездка (Р-73) — на своей базе: в демо импорта нет (Я-44 «FamilyCore»).
 * Валюта, счета без выписок и два чека одним файлом — две операции, ждать
 * нечему; наличные руками за прошлый день — форма помнит счёт; курсов нет —
 * «Подтянуть курсы» на «Месяце» спрашивает ровно дни трат, и траты входят
 * в итог. Потом карта, про которую не сказали: чек ждёт, пометка ставится
 * руками, операция — кнопкой. Чеки прежних шагов (`splitScenario`) уже ждут
 * — число ждущих считается от них.
 */
async function tripScenario() {
  const flat = (text) => text.replace(/ /g, ' ')
  const receipt = (account, date, shop, total) => ({
    shop, date, time: '12:00', account, total, category: 'Транспорт', lines: [{ text: 'ХУМУС', sum: total, goods: 'Прочее' }],
  })
  const importFile = async (sections) => {
    const file = JSON.stringify({ format: 'zloty-import', version: 1, ...sections })
    await go('/import')
    await act(`set(document.querySelector('.import__text'), ${JSON.stringify(file)});`)
    await sleep(300)
    await act(`byText('button', 'Разобрать').click();`)
    await sleep(700)
    const plan = await screen()
    await act(`startsWith('button', 'Загрузить ').click();`)
    await sleep(900)
    return plan
  }
  const month = async () => {
    await go('/')
    await sleep(500)
    return flat(await screen())
  }
  /** Основание расхода: по скольким операциям он посчитан. */
  const counted = (text) => Number(/расход — по (\d+)/.exec(text)?.[1] ?? NaN)

  /** Сколько чеков ждёт операцию; блока нет — ноль. */
  const waitingIn = (text) => Number(/Чеки без операции\s*·?\s*(\d+)/i.exec(text)?.[1] ?? 0)

  const start = await month()
  const before = counted(start)
  const waited = waitingIn(start)
  const plan = await importFile({
    currencies: [{ code: 'ILS', name: 'Шекель', decimals: 2 }],
    accounts: [
      { name: 'Наличные ₪', currency: 'ILS', noStatements: true },
      { name: 'Карта ₪', currency: 'ILS', noStatements: true },
    ],
    receipts: [
      receipt('Наличные ₪', '2026-09-23', 'Лавка «Поездка»', 40),
      receipt('Карта ₪', '2026-09-23', 'Кафе «Поездка»', 75.5),
    ],
  })
  check('файл поездки: валюта, счета, чеки — и две операции сразу (Р-73)', /Добавится:[^\n]*2 чека, 2 записи/.test(plan), line(plan, 'Добавится:'))

  await go('/entries')
  const created = await screen()
  check('обе операции — в «Операциях»', has(created, 'Лавка «Поездка» · по чеку') && has(created, 'Кафе «Поездка» · по чеку'), line(created, 'Поездка'))
  const quiet = await month()
  check(
    'в «Чеках без операции» чеков поездки нет',
    waitingIn(quiet) === waited && !has(quiet, 'Лавка «Поездка»') && !has(quiet, 'Кафе «Поездка»'),
    `ждали до файла ${waited}, после ${waitingIn(quiet)}`,
  )

  // Мелочь руками: операции из чеков счёт формы не меняют, своя — меняет.
  const accountOf = `(() => {
    const field = [...document.querySelectorAll('.form label.field')].find((el) => el.textContent.trim().startsWith('Счёт'));
    const select = field?.querySelector('select');
    return select ? select.options[select.selectedIndex].textContent.trim() : '';
  })()`
  await go('/entries')
  await act(`byText('button', 'Внести').click();`)
  await sleep(400)
  const first = await run(accountOf)
  check('операции из чеков счёт формы не меняют', first !== '' && !first.includes('₪'), first)
  const formText = async () => flat(String(await run(`document.querySelector('.form')?.innerText ?? ''`)))
  const [rubles, WARNING] = [await formText(), 'чего не будет в выписке']
  await act(`
    const pick = (label, start) => {
      const select = [...document.querySelectorAll('.form .field')].find((el) => el.textContent.trim().startsWith(label)).querySelector('select');
      set(select, [...select.options].find((el) => el.textContent.trim().startsWith(start)).value);
      select.dispatchEvent(new Event('change', { bubbles: true }));
    };
    pick('Счёт', 'Наличные ₪');
    pick('Категория', 'Транспорт');
    set(document.querySelector('.form input[placeholder="1234,56"]'), '25');
    set(document.querySelector('.form input[type="date"]'), '2026-09-22');
  `)
  await sleep(300)
  const shekels = await formText()
  check(
    'сменили счёт — подпись суммы называет его валюту; «Выписок не будет» — предупреждения о выписке нет (Р-106)',
    has(rubles, 'Сумма, RUB') && has(rubles, WARNING) && has(shekels, 'Сумма, ILS') && !has(shekels, WARNING),
    `${line(rubles, 'Сумма')} → ${line(shekels, 'Сумма')}, ${line(shekels, WARNING)}`,
  )
  await act(`byText('button', 'Записать').click();`)
  await sleep(900)
  await act(`byText('button', 'Внести').click();`)
  await sleep(400)
  const again = await run(accountOf)
  check('форма открылась снова на том же счёте', again === 'Наличные ₪ · ILS', again)

  const lacking = await month()
  check(
    'траты в шекелях не вошли — названы дни, под ними «Подтянуть курсы», одна на экран',
    has(lacking, 'нет курса') &&
      has(lacking, 'ILS на 22.09.2026') &&
      has(lacking, 'ILS на 23.09.2026') &&
      counted(lacking) === before &&
      (await run(`[...document.querySelectorAll('button')].filter((el) => el.textContent.trim() === 'Подтянуть курсы').length`)) === 1,
    line(lacking, 'нет курса'),
  )

  /** Высота кнопок с такими подписями: касание — от 44 px. */
  const tall = (labels) =>
    run(`${JSON.stringify(labels)}.every((label) => [...document.querySelectorAll('button')].find((el) => el.textContent.trim() === label)?.getBoundingClientRect().height >= 44)`)
  check('«Подтянуть курсы» — под палец', (await tall(['Подтянуть курсы'])) === true)

  // Источник молчит: те же слова, что на «Капитале», и ссылка туда.
  await offline(true)
  await act(`byText('button', 'Подтянуть курсы').click();`)
  await waitFor(`document.body.innerText.includes('Добавлять нечего')`, 30_000)
  const silent = await screen()
  await offline(false)
  check(
    'сети нет — «источник не ответил», «внесите руками» ведёт на «Капитал»',
    has(silent, '2026-09-22: источник не ответил') && (await run(`[...document.querySelectorAll('a[href$="#/capital"]')].some((el) => el.textContent.trim() === 'внесите руками')`)),
    line(silent, 'не ответил'),
  )

  // Источник ответил: числа выдуманы, дата — из адреса, 1 ₪ = 25 ₽.
  const askedDates = []
  ratesReply = (url) => {
    const date = /currency-api@([^/]+)\//.exec(url)?.[1] ?? ''
    askedDates.push(date)
    return JSON.stringify({ date, rub: { ils: 0.04, usd: 0.0125 } })
  }
  await send('Fetch.enable', { patterns: [{ urlPattern: '*currency-api*' }] })
  await act(`byText('button', 'Подтянуть курсы').click();`)
  await waitFor(`document.body.innerText.includes('Добавится: 2')`, 15_000)
  const fetched = flat(await screen())
  await send('Fetch.disable')
  ratesReply = null
  check('спрошены ровно дни трат, без повторов и без сегодня', askedDates.join(' ') === '2026-09-22 2026-09-23', askedDates.join(' '))
  check('до записи — ответ источника и сводка, трат в итоге ещё нет', has(fetched, '22.09.2026: 25 RUB за ILS') && has(fetched, 'Добавится: 2 курса') && counted(fetched) === before, line(fetched, 'Добавится'))
  await act(`startsWith('button', 'Загрузить ').click();`)
  await sleep(900)
  const done = flat(await screen())
  check(
    'после записи строки «нет курса» нет, три траты вошли в расход',
    !has(done, 'нет курса') && counted(done) === before + 3 && has(done, 'Записано курсов: 2 — на 22.09.2026, 23.09.2026'),
    `${line(done, 'Записано курсов')}; было ${before}, стало ${counted(done)}`,
  )

  // Про карту не сказали, что выписок не будет: чек ждёт, пока пометку не поставят.
  await importFile({
    accounts: [{ name: 'Вторая карта ₪', currency: 'ILS' }],
    receipts: [receipt('Вторая карта ₪', '2026-09-24', 'Рынок «Поездка»', 30)],
  })
  check('без пометки чек ждёт', waitingIn(await month()) === waited + 1)
  await go('/books')
  await act(`if (!byText('b', 'Вторая карта ₪')) startsWith('.fold__btn', 'Счета').click();`)
  await sleep(400)
  await act(`[...byText('b', 'Вторая карта ₪').closest('li').querySelectorAll('button')].find((el) => el.textContent.trim() === 'Изменить').click();`)
  await sleep(400)
  await act(`byText('label', 'Выписок не будет').querySelector('input').click();`)
  await sleep(300)
  await act(`byText('button', 'Сохранить').click();`)
  await sleep(900)
  const offer = flat(await screen())
  check('пометку поставили — «ждёт операции 1 чек — создать сразу?»', has(offer, 'По этому счёту ждёт операции 1 чек — создать сразу?') && has(offer, 'Не сейчас'), line(offer, 'ждёт операции'))
  check('кнопки предложения — под палец', (await tall(['Создать 1 операцию', 'Не сейчас'])) === true)
  // Два тапа подряд — раньше перерисовки: вторая операция не заводится.
  await act(`const button = byText('button', 'Создать 1 операцию'); button.click(); button.click();`)
  await sleep(1200)
  const made = flat(await screen())
  check('операция создана одна и названа', has(made, 'Создано операций: 1'), line(made, 'Создано операций'))
  const after = await month()
  check('чек больше не ждёт, расход вырос на одну операцию', waitingIn(after) === waited && counted(after) === before + 4, `${counted(after)}`)
}

/**
 * Сверка счёта между снимками (Р-79) — на наличных поездки (`tripScenario`):
 * прошлый снимок 1 000 ₪, после него записано 25 и 40 — должно быть 935.
 * Пока в поле прошлая сумма, форма говорит только «должно быть» (Р-88).
 * В кошельке 885: форма называет разницу, блок на «Капитале» — тоже, «Записать
 * расходом» её закрывает. Потом перевод из рублей без «сколько пришло»: сверки
 * нет, ссылка открывает операцию, с суммой — снова сходится.
 */
async function accountCheckScenario() {
  const flat = (text) => String(text).replace(/\s+/g, ' ')
  const NAME = 'Наличные ₪'
  const row = `[...document.querySelectorAll('.snapshot-row')].find((el) => el.querySelector('b')?.textContent === '${NAME}')`
  const block = `[...document.querySelectorAll('.fold__btn')].find((el) => el.textContent.trim() === 'Сверка с записями')?.closest('section')`
  const account = `[...(${block}?.querySelectorAll('.fold--sub') ?? [])].find((el) => el.querySelector('.fold__btn').textContent.trim() === '${NAME}')`
  const rowText = async () => flat(await run(`${row}?.textContent ?? ''`))
  const accountText = async () => flat(await run(`${account}?.textContent ?? ''`))
  const typeSum = async (value) => {
    await act(`set(${row}.querySelector('input[inputmode="decimal"]'), '${value}');`)
    await sleep(300)
  }
  const unfoldBlock = async () => {
    await go('/capital')
    await act(`const head = ${block}?.querySelector('.fold__btn'); if (head?.getAttribute('aria-expanded') === 'false') head.click();`)
    await sleep(400)
  }

  await go('/import')
  const file = JSON.stringify({
    format: 'zloty-import',
    version: 1,
    balances: [{ account: NAME, date: '2026-09-21', amount: 1000 }],
  })
  await act(`set(document.querySelector('.import__text'), ${JSON.stringify(file)});`)
  await sleep(300)
  await act(`byText('button', 'Разобрать').click();`)
  await sleep(700)
  await act(`startsWith('button', 'Загрузить ').click();`)
  await sleep(900)

  await go('/capital')
  await act(`byText('button', 'Новый снимок').click();`)
  await sleep(500)
  const before = await rowText()
  check(
    'ещё не вписано — только «должно быть 935», без упрёка (Р-88)',
    has(before, 'по записям должно быть 935,00') && !has(before, 'больше записанного') && !has(before, 'не внесён'),
    before,
  )
  await typeSum('990')
  const more = await rowText()
  check('вписали сумму — ответ есть: больше на 55', /по записям должно быть 935,00.* · больше записанного на 55,00/.test(more), more)
  await typeSum('935')
  const exact = await rowText()
  check('вписано как записано — «сходится с записями» (Р-79)', /по записям должно быть 935,00.* · сходится с записями/.test(exact), exact)
  await typeSum('885')
  const short = await rowText()
  check(
    'вписано меньше — под суммой «должно быть 935» и «разница 50»',
    /по записям должно быть 935,00.* · разница 50,00.*: прошло мимо записей/.test(short),
    short,
  )
  await act(`set(document.querySelector('.form input[type="date"]'), '2026-09-22');`)
  await sleep(300)
  const earlier = await rowText()
  check('сменили дату формы — сменился и ответ: 975', has(earlier, 'по записям должно быть 975,00'), earlier)
  await act(`set(document.querySelector('.form input[type="date"]'), '${TODAY}');`)
  await sleep(300)
  await act(`byText('button', 'Записать снимок').click();`)
  await sleep(900)
  check('снимок с разницей записан', has(await screen(), `Капитал на ${TODAY_SHOWN}`) && !(await run(`Boolean(${row})`)))

  await unfoldBlock()
  const headline = flat(await run(`${block}?.querySelector('.fold__summary')?.textContent ?? ''`))
  check('блок «Сверка с записями» называет, сколько не сошлось', /не сошлось: \d+/.test(headline), headline)
  const wrong = await accountText()
  check(
    'несошедшийся счёт раскрыт: было, ушло, должно быть, на деле и по скольким записям',
    ['снимок 21.09.2026', '1 000,00', '−65,00', '935,00', '885,00', 'по 2 записям', 'разница 50,00'].every((part) => has(wrong, part)),
    wrong,
  )
  await act(`
    const select = ${account}.querySelector('select');
    set(select, [...select.options].find((el) => el.textContent.trim() === 'Транспорт').value);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  `)
  await sleep(300)
  // Два тапа подряд — раньше перерисовки: вторая операция не заводится.
  const pressed = await act(`
    const button = [...${account}.querySelectorAll('button')].find((el) => el.textContent.trim().startsWith('Записать расходом'));
    button.click();
    button.click();
    return button.textContent;
  `)
  check('на кнопке — сумма разницы', has(flat(pressed), 'Записать расходом 50,00'), flat(pressed))
  await waitFor(`${account}?.textContent.includes('сходится с записями')`)
  const settled = await accountText()
  check('после записи — «сходится с записями»', has(settled, 'сходится с записями') && !has(settled, 'Записать расходом'), settled)

  await go('/entries')
  const recorded = await run(`[...document.querySelectorAll('li.line')].filter((el) => el.textContent.includes('разница при сверке')).map((el) => el.textContent).join(' | ')`)
  check(
    'разница — в «Операциях» одной тратой, днём снимка',
    String(recorded).split(' | ').length === 1 && has(flat(recorded), '50,00') && has(flat(recorded), TODAY_SHOWN) && has(flat(recorded), 'расход'),
    flat(recorded),
  )

  // Обмен рублей на шекели: поле «Сколько пришло» — только между разными валютами.
  await act(`byText('button', 'Внести').click();`)
  await sleep(400)
  const pick = (label, start) =>
    act(`
      const select = [...document.querySelectorAll('.form label.field')].find((el) => el.textContent.trim().startsWith('${label}')).querySelector('select');
      set(select, [...select.options].find((el) => el.textContent.trim().startsWith('${start}')).value);
      select.dispatchEvent(new Event('change', { bubbles: true }));
    `)
  const arrival = `[...document.querySelectorAll('.form label.field')].find((el) => el.textContent.trim().startsWith('Сколько пришло'))`
  await pick('Что вносим', 'Перевод')
  await sleep(200)
  await pick('Откуда', 'Синий банк')
  await sleep(200)
  await pick('Куда', 'Наличные')
  await sleep(200)
  const sameCurrency = await run(`Boolean(${arrival})`)
  await pick('Куда', NAME)
  await sleep(200)
  check(
    '«Сколько пришло» — только когда валюты счетов разные, и валюта названа',
    sameCurrency === false && has(String(await run(`${arrival}?.textContent ?? ''`)), 'Сколько пришло, ILS'),
  )
  await act(`set(document.querySelector('.form input[placeholder="1234,56"]'), '2500');`)
  await sleep(200)
  await act(`byText('button', 'Записать').click();`)
  await sleep(900)

  await unfoldBlock()
  const lost = await accountText()
  check('пришедшее не указано — сверить нельзя, и сказано почему', has(lost, 'сверить нельзя: у 1 перевода не указано, сколько пришло'), lost)
  // В форме тот же перевод — текстом: ссылка увела бы от вписанного (Р-88).
  await act(`byText('button', 'Новый снимок').click();`)
  await sleep(500)
  const named = await rowText()
  check(
    'в форме снимка перевод назван датой и суммой, ссылок в ней нет',
    has(named, `перевод ${TODAY_SHOWN}, 2 500,00`) &&
      has(named, 'впишите после снимка: ссылка — в «Сверке с записями»') &&
      (await run(`${row}.closest('.form').querySelectorAll('a').length`)) === 0,
    named,
  )
  await act(`byText('button', 'Отмена').click();`)
  await sleep(300)
  await act(`const head = ${account}.querySelector('.fold__btn'); if (head.getAttribute('aria-expanded') === 'false') head.click();`)
  await sleep(300)
  await act(`${account}.querySelector('a[href*="/entries?edit="]').click();`)
  await waitFor(`Boolean(${arrival})`)
  check(
    'ссылка открывает этот перевод на правку',
    (await run(`document.querySelector('.form input[placeholder="1234,56"]')?.value`)) === '2500' && (await run('location.hash')) === '#/entries',
    String(await run('location.hash')),
  )
  await act(`set(${arrival}.querySelector('input'), '100');`)
  await sleep(200)
  await act(`byText('button', 'Сохранить').click();`)
  await sleep(900)
  check('в строке перевода — сколько пришло', has(await screen(), 'пришло 100,00'), line(await screen(), 'пришло'))
  await unfoldBlock()
  const known = await accountText()
  check('с суммой сверка считает её: пришло 100, на деле меньше на 100', has(known, 'разница 100,00'), known)
}

/**
 * «Разобрать» и память о получателе (Р-81): две операции одного получателя
 * приехали в «Прочее» — группа на «Операциях», «Отнести все», «Вернуть»
 * и снова «Отнести все»; следующая выписка с ним ложится уже в категорию.
 * Даты — в апреле: там у прогона других записей нет.
 */
async function sortOutScenario() {
  const flat = (text) => String(text).replace(/\s+/g, ' ')
  const statement = (day, rows) => ({
    format: 'zloty-import',
    version: 1,
    entries: rows.map(([bankText, amount]) => ({ kind: 'expense', account: 'Синий банк', amount, date: day, category: 'Прочее', bankText })),
    checks: [{ account: 'Синий банк', from: day, to: day, income: 0, expense: rows.reduce((sum, [, amount]) => sum + amount, 0) }],
  })
  const examine = async (file) => {
    await go('/import')
    await act(`set(document.querySelector('.import__text'), ${JSON.stringify(JSON.stringify(file))});`)
    await sleep(300)
    await act(`byText('button', 'Разобрать').click();`)
    await sleep(700)
    return flat(await screen())
  }
  const load = async () => {
    await act(`startsWith('button', 'Загрузить ').click();`)
    await sleep(900)
  }
  const block = `[...document.querySelectorAll('.fold__btn')].find((el) => el.textContent.trim() === 'Разобрать')?.closest('section')`
  const group = `[...(${block}?.querySelectorAll('.sort-item') ?? [])].find((el) => el.querySelector('b')?.textContent === 'Салон Прогон')`
  /** Сколько операций ждёт — из заголовка; блока нет — ноль. */
  const waiting = async () => Number(/(\d+) операци/.exec(flat(await run(`${block}?.querySelector('.fold__summary')?.textContent ?? ''`)))?.[1] ?? 0)
  const open = async () => {
    await go('/entries')
    await act(`const head = ${block}?.querySelector('.fold__btn'); if (head?.getAttribute('aria-expanded') === 'false') head.click();`)
    await sleep(500)
  }
  const press = async (label, times = 1) => {
    await act(`
      const button = [...${block}.querySelectorAll('button')].find((el) => el.textContent.trim() === ${JSON.stringify(label)});
      for (let at = 0; at < ${times}; at++) button.click();
    `)
    await sleep(900)
  }
  const choose = async () => {
    await act(`
      const select = ${group}.querySelector('select');
      set(select, [...select.options].find((el) => el.textContent.trim() === 'Еда').value);
      select.dispatchEvent(new Event('change', { bubbles: true }));
    `)
    await sleep(300)
  }

  await open()
  const before = await waiting()
  const first = await examine(statement('2026-04-10', [['САЛОН ПРОГОН 500.00 RUB', 500], ['Салон Прогон 700.00 RUB', 700]]))
  check('незнакомый получатель — в сводке ничего не «разнесено» (Р-81)', has(first, 'Добавится') && !has(first, 'как раньше'), first.match(/Добавится.{0,60}/)?.[0])
  await load()

  await open()
  const text = flat(await run(`${group}?.textContent ?? ''`))
  check('«Разобрать»: группа получателя, сколько операций и на сколько', (await waiting()) === before + 2 && /2 операции · 1 200,00/.test(text), text)

  // «Это мой счёт» с валютным счётом: до записи сказано, какой суммы не хватает. Не записывается.
  await act(`[...${group}.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Это мой счёт').click();`)
  await sleep(300)
  const ownAccount = async (name) => {
    await act(`
      const select = ${group}.querySelector('select');
      set(select, [...select.options].find((el) => el.textContent.trim() === ${JSON.stringify(name)}).value);
      select.dispatchEvent(new Event('change', { bubbles: true }));
    `)
    await sleep(300)
    const button = `[...${group}.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Сделать переводами')`
    return { text: flat(await run(`${group}.textContent`)), ready: await run(`${button}.disabled === false`) }
  }
  const foreign = await ownAccount('Наличные ₪')
  check(
    'счёт в другой валюте — «впишите „Сколько пришло“» до записи, кнопка доступна',
    has(foreign.text, 'Счёт в другой валюте (ILS)') && has(foreign.text, 'Впишите «Сколько пришло» через «Изменить» у операции') && foreign.ready === true,
    foreign.text.slice(-300),
  )
  check('счёт в той же валюте — строки нет', !has((await ownAccount('Наличные')).text, 'в другой валюте'))
  await act(`[...${group}.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Отмена').click();`)
  await sleep(300)

  await choose()
  // Два тапа подряд — раньше перерисовки: пачка пишется один раз (Р-60).
  await press('Отнести все 2', 2)
  const sorted = flat(await run(`${block}?.textContent ?? ''`))
  check(
    '«Отнести все» — группа пропала, блок уменьшился, сказано, сколько и куда',
    !(await run(`Boolean(${group})`)) && (await waiting()) === before && has(sorted, 'Отнесены 2 операции в категорию «Еда»') && !has(sorted, 'Не тронуто'),
    sorted.slice(-160),
  )
  await press('Вернуть')
  check('«Вернуть» — группа снова ждёт', (await waiting()) === before + 2 && (await run(`Boolean(${group})`)) === true, String(await waiting()))
  await choose()
  await press('Отнести все 2')

  const second = await examine(statement('2026-04-20', [['САЛОН ПРОГОН 900.00 RUB', 900]]))
  check('новая выписка: «1 операция разнесена как раньше», новой категории нет', has(second, 'получатели: 1 операция разнесена как раньше') && !/Добавится:[^.]*категори/.test(second), second.match(/Добавится.{0,160}/)?.[0])
  await act(`startsWith('.recalled .fold__btn', '1 операция').click();`)
  await sleep(300)
  const rows = flat(await run(`document.querySelector('.recalled').innerText`))
  check('и раскрывается по получателям', has(rows, 'САЛОН ПРОГОН · 1 · в «Еда»'), rows)
  await load()
  check('после записи список разнесённых не висит', !(await run(`Boolean(document.querySelector('.recalled')?.offsetParent)`)))
  await open()
  check('получатель — уже в категории: ждущих не прибавилось', (await waiting()) === before, String(await waiting()))
}

/** Приёмы для проверки вопроса о несохранённом (Р-97): одни у двух сценариев. */
function leaveTools() {
  const asking = () => run(`Boolean(document.querySelector('dialog.leave[open]'))`)
  const hash = () => run('location.hash')
  const back = async () => {
    await run('history.back()')
    await sleep(600)
  }
  const answer = async (label) => {
    await act(`[...document.querySelectorAll('dialog.leave button')].find((el) => el.textContent.trim() === ${JSON.stringify(label)}).click();`)
    await sleep(600)
  }
  /** Экран — после «Настроек»: «Назад» есть куда вести. */
  const open = async (path) => {
    await go('/settings')
    await go(path)
    for (let at = 0; at < 3; at++) {
      await act(`unfoldAll(document);`)
      await sleep(250)
    }
  }
  const press = async (label, root = 'document') => {
    await act(`[...${root}.querySelectorAll('button')].find((el) => el.textContent.trim() === ${JSON.stringify(label)}).click();`)
    await sleep(400)
  }
  const row = (text, root = 'document') => `[...${root}.querySelectorAll('li.line')].find((el) => el.textContent.includes(${JSON.stringify(text)}))`
  const input = (label, root = 'document') => `[...${root}.querySelectorAll('.field')].find((el) => el.textContent.trim().startsWith(${JSON.stringify(label)}))?.querySelector('input')`
  const type = async (field, value) => {
    await act(`set(${field}, ${JSON.stringify(value)});`)
    await sleep(300)
  }
  const valueOf = (field) => run(`${field}?.value ?? null`)
  const all = (store) => run(`(async () => {
    const base = await new Promise((done, fail) => { const ask = indexedDB.open('zloty'); ask.onsuccess = () => done(ask.result); ask.onerror = () => fail(ask.error); });
    const rows = await new Promise((done) => { const ask = base.transaction('${store}').objectStore('${store}').getAll(); ask.onsuccess = () => done(ask.result); });
    base.close();
    return rows;
  })()`)

  /** Каждая форма: набрано — «Назад» спрашивает, «Остаться» оставляет; записано — «Назад» молчит. */
  const checkForms = async (forms) => {
    for (const form of forms) {
      await open(form.path)
      await form.start()
      await form.typing()
      await back()
      const asked = await asking()
      if (asked) await answer('Остаться')
      const stayed = { asked, closed: !(await asking()), hash: await hash(), kept: await form.kept() }
      check(
        `${form.name}: набрано — «Назад» спрашивает, «Остаться» — набранное на месте`,
        asked && stayed.closed && stayed.kept === true && stayed.hash === `#${form.path}`,
        JSON.stringify(stayed),
      )
      await form.save()
      await sleep(900)
      const written = await form.written()
      await back()
      const gone = { written, asked: await asking(), hash: await hash() }
      check(`${form.name}: записано — «Назад» без вопроса, на прежний экран`, written && !gone.asked && gone.hash === '#/settings', JSON.stringify(gone))
    }
  }

  return { asking, hash, back, answer, open, press, row, input, type, valueOf, all, checkForms }
}

/**
 * «Назад» и «Изменить» не стирают набранное (Р-97, Я-64 «FamilyCore»). Каждая
 * из семи форм: набрали, «Назад» — вопрос, «Остаться» — набранное на месте;
 * записали, «Назад» — без вопроса, на прежний экран. Кнопка, закрывающая форму
 * без смены адреса, спрашивает о ней — и молчит о чужой. Удаление комнаты
 * не мигает вопросом.
 */
async function leaveScenario() {
  const { asking, hash, back, answer, open, press, row, input, type, valueOf, all, checkForms } = leaveTools()
  const CAFE = 'Кафе «Уход»'
  const DINER = 'Чебуречная «Уход»'
  const [BILL, FRIEND, BATH, STEAM] = [201, 202, 203, 204].map(seedId)
  const rub = (amount) => ({ amount, currency: 'RUB' })
  const both = [ANYA, BORYA].map((personId) => ({ personId }))
  const receipt = (id, shop, total, more) => ({
    id, shop, date: TODAY, time: '13:00', accountId: BLUE, total: rub(total),
    lines: [
      { text: 'ПЛОВ', product: 'Плов', qty: 1, unit: 'pcs', sum: total - 10000 },
      { text: 'ЧАЙ', product: 'Чай', qty: 1, unit: 'pcs', sum: 10000 },
    ],
    ext: `${BLUE}:${TODAY}:13:00:${total}:${shop.toLowerCase()}`,
    ...more,
  })
  await put({
    entries: ['2026-07-12', '2026-08-12', '2026-09-12'].map((date, at) => ({
      id: seedId(211 + at), kind: 'expense', accountId: BLUE, money: rub(29900), date, categoryId: FOOD,
      bankText: 'ЗВУКОТЕКА', ext: `${BLUE}:${date}::29900:звукотека:0`,
    })),
    // Один — у операции на «Операциях», за второй платил Боря: он открывается у траты в комнате.
    receipts: [receipt(BILL, CAFE, 50000, { entryId: seedId(102) }), receipt(FRIEND, DINER, 40000)],
    rooms: [{ id: BATH, name: 'Баня', currency: 'RUB', personIds: [ANYA, BORYA], closed: true }],
    roomEvents: [{ id: STEAM, roomId: BATH, name: 'Пар', date: TODAY, personIds: [ANYA, BORYA] }],
    roomSpends: [
      { id: FRIEND, eventId: COURT, date: TODAY, title: DINER, payerId: BORYA, amount: 40000, split: both },
      { id: seedId(205), eventId: STEAM, date: TODAY, title: 'Веники', payerId: ANYA, amount: 20000, split: both },
    ],
  })

  const choose = (label) => act(`
    const list = [...document.querySelectorAll('.form select')].find((each) => [...each.options].some((option) => option.textContent.startsWith(${JSON.stringify(label)})));
    set(list, [...list.options].find((option) => option.textContent.startsWith(${JSON.stringify(label)})).value);
    list.dispatchEvent(new Event('change', { bubbles: true }));
  `)
  const chip = (name, root = `document.querySelector('.split-form')`) => `[...${root}.querySelectorAll('.chip')].find((el) => el.textContent.startsWith(${JSON.stringify(name)}))`
  const tap = async (target) => {
    await run(`${target}.click()`)
    await sleep(300)
  }

  const SUM = `document.querySelector('input[placeholder="1234,56"]')`
  const FIND = `document.querySelector('input[aria-label="Найти по всей истории"]')`
  const month = () => run(`document.querySelector('.month-row b')?.textContent ?? ''`)
  const ROOM = `/debts/${SUMMER}`
  const openSplit = async (button) => {
    await press('Чек', row(`чек · ${CAFE}`))
    await press(button, row(`чек · ${CAFE}`))
  }

  // ── Семь форм: «Назад» с набранным и «Назад» после записи.
  await checkForms([
    {
      name: 'операция', path: '/entries', start: () => press('Внести'),
      typing: () => type(SUM, '77'), kept: async () => (await valueOf(SUM)) === '77',
      save: async () => {
        await choose('Синий банк')
        await choose('Еда')
        await sleep(300)
        await press('Записать')
      },
      written: async () => (await all('entries')).filter((each) => each.money.amount === 7700).length === 1,
    },
    {
      name: 'особый период', path: '/', start: () => press('+ Особый период'),
      typing: () => type(input('Название — если'), 'Уход: сплав'), kept: async () => (await valueOf(input('Название — если'))) === 'Уход: сплав',
      save: () => press('Записать'),
      written: async () => (await all('specials')).filter((each) => each.title === 'Уход: сплав').length === 1,
    },
    {
      name: 'деление чека', path: '/entries', start: () => openSplit('Разделить'),
      typing: () => tap(chip('Боря')), kept: () => run(`${chip('Боря')}?.getAttribute('aria-pressed') === 'true'`),
      save: () => press('Записать', `document.querySelector('.split-form')`),
      written: async () => (await all('roomSpends')).some((each) => each.id === BILL && !each.deleted),
    },
    {
      name: 'имя подписки', path: '/entries', start: () => Promise.resolve(),
      typing: () => type(input('Название регулярной'), 'Музыка'), kept: async () => (await valueOf(input('Название регулярной'))) === 'Музыка',
      save: () => press('Завести'),
      written: async () => (await all('recurring')).filter((each) => each.name === 'Музыка').length === 1,
    },
    {
      name: 'трата', path: ROOM, start: () => press('Добавить трату'),
      typing: async () => {
        await type(input('Что'), 'Аренда')
        await type(input('Сколько'), '300')
      },
      kept: async () => (await valueOf(input('Что'))) === 'Аренда' && (await valueOf(input('Сколько'))) === '300',
      save: () => press('Добавить'),
      written: async () => (await all('roomSpends')).filter((each) => each.title === 'Аренда').length === 1,
    },
    {
      name: 'событие', path: ROOM, start: () => press('Новое событие'),
      typing: () => type(input('Название'), 'Финал'), kept: async () => (await valueOf(input('Название'))) === 'Финал',
      save: () => press('Завести'),
      written: async () => (await all('roomEvents')).filter((each) => each.name === 'Финал').length === 1,
    },
    {
      name: 'перевод', path: ROOM, start: () => press('Записать перевод'),
      typing: () => type(input('Сколько'), '150'), kept: async () => (await valueOf(input('Сколько'))) === '150',
      save: () => press('Записать'),
      written: async () => (await all('roomTransfers')).filter((each) => each.amount === 15000).length === 1,
    },
  ])

  // ── «Месяц»: «Изменить» и «+ Особый период» закрывают форму друг друга.
  const TITLE = input('Название — если')
  await open('/')
  await press('+ Особый период')
  await type(TITLE, 'Уход: баня')
  await press('Изменить', row('Уход: сплав'))
  const overNew = await asking()
  await answer('Уйти без сохранения')
  const switched = await valueOf(TITLE)
  await type(TITLE, 'Уход: байдарки')
  await press('+ Особый период')
  const overOld = await asking()
  await answer('Остаться')
  check(
    'особый период: «Изменить» и «+ Особый период» поверх набранного — вопрос; «Уйти» — тот, у которого нажали, «Остаться» — набранное',
    overNew && switched === 'Уход: сплав' && overOld && (await valueOf(TITLE)) === 'Уход: байдарки',
    `${overNew}, ${switched}, ${overOld}, ${await valueOf(TITLE)}`,
  )
  await press('Отмена')

  // ── «Операции»: «Изменить» поверх набранной суммы. Заодно — само окно на узком телефоне.
  const METRO = row('120,50')
  await open('/entries')
  await press('Внести')
  await type(SUM, '88')
  await press('Изменить', METRO)
  const overEntry = await asking()
  const bad = []
  for (const width of [320, 360]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 700, deviceScaleFactor: 2, mobile: true })
    await sleep(400)
    const found = await run(`(() => {
      const bad = [];
      const page = document.documentElement.scrollWidth - document.documentElement.clientWidth;
      if (page > 0) bad.push('прокрутка вбок ' + page + ' px');
      const box = document.querySelector('dialog.leave[open]');
      if (!box) return ['окна нет'];
      if (box.scrollWidth > box.clientWidth) bad.push('окно прокручивается вбок');
      const buttons = [...box.querySelectorAll('button')];
      if (buttons.length !== 2) bad.push('кнопок ' + buttons.length);
      for (const el of [box, ...buttons]) {
        const rect = el.getBoundingClientRect();
        if (rect.left < 0 || rect.right > innerWidth) bad.push('за краем: ' + el.textContent.slice(0, 30));
        if (el !== box && rect.height < 44) bad.push('ниже 44 px: ' + el.textContent);
        if (el !== box && el.scrollWidth > el.clientWidth) bad.push('вылезает: ' + el.textContent);
      }
      return bad;
    })()`)
    bad.push(...(found ?? ['замер не прошёл']).map((each) => `${width}: ${each}`))
  }
  await send('Emulation.clearDeviceMetricsOverride')
  await sleep(300)
  check('окно вопроса на 320 и 360 px — без прокрутки вбок, кнопки от 44 px', bad.length === 0, bad.join('; '))
  await answer('Остаться')
  check('«Изменить» у другой операции поверх набранной — вопрос, «Остаться» — сумма цела', overEntry && (await valueOf(SUM)) === '88', String(await valueOf(SUM)))
  const before = await month()
  await tap(`document.querySelector('[aria-label="Следующий месяц"]')`)
  check('«→» форму операции не закрывает — без вопроса, сумма цела', !(await asking()) && (await month()) !== before && (await valueOf(SUM)) === '88', await month())
  await tap(`document.querySelector('[aria-label="Прошлый месяц"]')`)
  await press('Изменить', METRO)
  await answer('Уйти без сохранения')
  check('«Уйти» — открыта операция, у которой нажали', String(await valueOf(SUM)).startsWith('120'), String(await valueOf(SUM)))
  await press('Отмена')

  // ── Имя подписки уже занесено; начатое деление — «Чек», «→» и поиск.
  await openSplit('Изменить деление')
  const line = chip('Боря', `document.querySelector('.split-line')`)
  const marked = () => run(`${line}?.getAttribute('aria-pressed') === 'true'`)
  await tap(line)
  const kept = []
  await press('Чек', row(`чек · ${CAFE}`))
  kept.push(await asking())
  await answer('Остаться')
  kept.push(await marked())
  await tap(`document.querySelector('[aria-label="Следующий месяц"]')`)
  kept.push(await asking())
  await answer('Остаться')
  kept.push(await marked(), (await month()) === before)
  await type(FIND, 'М')
  kept.push(await asking())
  await answer('Остаться')
  kept.push(await marked(), (await valueOf(FIND)) === '')
  check('деление начато — «Чек», «→» и поиск спрашивают, «Остаться» — отметка, месяц и пустой поиск на месте', kept.every((each) => each === true), kept.join(', '))
  await type(FIND, 'М')
  await answer('Уйти без сохранения')
  check('поиск, «Уйти» — буква в поле, найденное на экране', (await valueOf(FIND)) === 'М' && has(await screen(), 'Найдено:'), String(await valueOf(FIND)))
  await press('Сбросить')

  // ── Комната: «Изменить» у другой траты — вопрос; набрано в чужой форме — нет.
  await open(ROOM)
  await press('Изменить', row('Мячи'))
  await type(input('Что'), 'Мячи и сетка')
  await press('Изменить', row(DINER))
  const overSpend = await asking()
  await answer('Уйти без сохранения')
  const balls = (await all('roomSpends')).find((each) => each.id === BALLS)
  check(
    '«Изменить» у другой траты поверх набранного — вопрос, «Уйти» — в форме та, у которой нажали, прежняя не изменилась',
    overSpend && (await valueOf(input('Что'))) === DINER && balls?.title === 'Мячи' && balls.amount === 100000,
    `${await valueOf(input('Что'))} / ${balls?.title}`,
  )
  await press('Отмена')
  await press('Записать перевод')
  await type(input('Сколько'), '40')
  await press('Изменить', row('Мячи'))
  check('набран перевод — «Изменить» у траты открывает её без вопроса', !(await asking()) && (await valueOf(input('Что'))) === 'Мячи', String(await valueOf(input('Что'))))
  await press('Отмена')
  await press('Чек', row(DINER))
  await press('Изменить деление', row(DINER))
  await tap(line)
  await press('Чек', row(DINER))
  const overBill = await asking()
  await answer('Уйти без сохранения')
  check('«Чек» у траты в комнате при начатом делении — вопрос, «Уйти» — деление закрыто', overBill && !(await run(`Boolean(document.querySelector('.split-form'))`)), String(overBill))
  // Прежняя «Отмена» закрыла трату; эта — перевод: полей она не чистит.
  await press('Отмена')
  await back()
  check('перевод набран и закрыт «Отменой» — «Назад» без вопроса', !(await asking()) && (await hash()) === '#/settings', await hash())

  // ── Набирать нечего — вопроса нет.
  await open('/entries')
  await press('Внести')
  await tap(`document.querySelector('[aria-label="Следующий месяц"]')`)
  const quiet = !(await asking())
  await back()
  check('пустая новая операция: «→», потом «Назад» — без вопроса', quiet && !(await asking()) && (await hash()) === '#/settings', await hash())
  await open('/entries')
  await openSplit('Изменить деление')
  await tap(line)
  const once = await marked()
  await tap(line)
  const twice = await marked()
  await back()
  check('отметку в чеке поставили и сняли — «Назад» без вопроса', once !== twice && !(await asking()) && (await hash()) === '#/settings', `${once}, ${twice}, ${await hash()}`)

  // ── Закрытая комната с набранным переводом: удалили — вопрос не мелькнул.
  await open(`/debts/${BATH}`)
  await press('Записать перевод')
  await type(input('Сколько'), '60')
  await run(`(() => {
    const box = document.querySelector('dialog.leave');
    window.__asked = 0;
    new MutationObserver(() => { if (box.open) window.__asked++; }).observe(box, { attributes: true });
  })()`)
  await back()
  await answer('Остаться')
  const watched = await run('window.__asked')
  await run('window.__asked = 0')
  await press('Удалить комнату')
  await press('Да, удалить')
  await sleep(1200)
  const removed = (await all('rooms')).find((each) => each.id === BATH)
  check(
    'удалена комната с набранным переводом — вопрос не мелькнул ни разу',
    watched > 0 && (await run('window.__asked')) === 0 && (await hash()) === '#/debts' && removed?.deleted === true,
    `окно: ${watched}, при удалении: ${await run('window.__asked')}, ${await hash()}`,
  )
}

/**
 * То же — в «Долгах», «Капитале» и «Счетах и категориях» (Р-97, Р-98): каждая
 * форма, «Изменить» у соседней строки, «Открыть» у другого снимка. Имя
 * категории пишется по уходу с поля: занятое остаётся в нём, верное — вопроса
 * не ждёт.
 */
async function leaveBooksScenario() {
  const { asking, hash, back, answer, open, press, row, input, type, valueOf, all, checkForms } = leaveTools()
  const block = (title) => `[...document.querySelectorAll('.block')].find((el) => el.querySelector('h2, h3')?.textContent.trim().startsWith(${JSON.stringify(title)}))`
  const [LOANS, ROOMS, PEOPLE] = ['Разовые долги', 'Комнаты', 'Люди'].map(block)
  const [NOTES, RATES, SNAPSHOT] = ['Заметки к', 'Курсы на', 'Новый снимок'].map(block)
  const [ACCOUNTS, EXPENSES, GOODS, RECURRING, CURRENCIES, PROFILE_BLOCK] = [
    'Счета', 'Расходы', 'Товарные категории', 'Регулярные', 'Валюты', 'Настройки учёта',
  ].map(block)
  const PAID = `document.querySelector('input[placeholder="сколько вернули"]')`
  const NOTE = `${NOTES}.querySelector('div.form textarea')`
  const NOTE_EDIT = `${NOTES}.querySelector('li.form textarea')`
  const RATE = `${RATES}.querySelector('input[placeholder="86,3"]')`
  const RATE_EDIT = `${RATES}.querySelector('li.form input')`
  const sum = (at) => `${SNAPSHOT}.querySelectorAll('.snapshot-row input[inputmode="decimal"]')[${at}]`
  const NEW_CATEGORY = `${EXPENSES}.querySelector('input[placeholder="Еда, транспорт"]')`
  const NEW_GOODS = `document.querySelector('input[aria-label="Новая категория"]')`
  const RENAME = `document.querySelector('li.line > input.line__main')`
  const GOAL = input('Сколько хочу', PROFILE_BLOCK)
  const tick = (name, root) => `[...${root}.querySelectorAll('.check')].find((el) => el.textContent.trim().startsWith(${JSON.stringify(name)}))?.querySelector('input')`

  /** Вписать имя и уйти с поля — тогда оно и пишется. */
  const rename = async (value) => {
    await type(RENAME, value)
    await act(`blur(${RENAME});`)
    await sleep(500)
  }
  /** Настоящий тап: поле теряет фокус раньше, чем кнопка его получает, — `click()` этого не делает. */
  const touch = (label, root) => tapOn(`[...${root}.querySelectorAll('button')].find((each) => each.textContent.trim() === ${JSON.stringify(label)})`)
  const field = (path, name, start, target, value, save, written) => ({
    name, path, start,
    typing: () => type(target, value),
    kept: async () => (await valueOf(target)) === value,
    save, written,
  })
  const one = async (store, match) => (await all(store)).filter((each) => !each.deleted && match(each)).length === 1

  await checkForms([
    field('/debts', 'возврат долга', () => press('Вернули'), PAID, '10', () => press('Записать возврат'),
      () => one('repayments', (each) => each.money.amount === 1000)),
    field('/debts', 'разовый долг', () => press('Записать долг'), input('Сколько', LOANS), '321', () => press('Записать', LOANS),
      () => one('loans', (each) => each.money.amount === 32100)),
    {
      name: 'комната', path: '/debts', start: () => press('Завести комнату'),
      // Одна отметка, без названия: состав — тоже набранное.
      typing: async () => {
        await run(`${tick('Боря', ROOMS)}.click()`)
        await sleep(300)
      },
      kept: () => run(`${tick('Боря', ROOMS)}.checked`),
      save: async () => {
        await type(input('Название', ROOMS), 'Уход: сплав')
        await press('Завести', ROOMS)
      },
      written: () => one('rooms', (each) => each.name === 'Уход: сплав' && each.personIds.length === 2),
    },
    field('/debts', 'человек', () => press('Завести человека'), input('Имя', PEOPLE), 'Вика', () => press('Завести', PEOPLE),
      () => one('people', (each) => each.name === 'Вика')),
    field('/capital', 'новая заметка', () => Promise.resolve(), NOTE, 'уход: новая', () => press('Добавить заметку'),
      () => one('notes', (each) => each.text === 'уход: новая')),
    field('/capital', 'правка заметки', () => press('Изменить', row('прогон: заметка руками')), NOTE_EDIT, 'уход: правка', () => press('Сохранить', NOTES),
      () => one('notes', (each) => each.text === 'уход: правка')),
    // Дробное с запятой: в базе — точка, и после записи это тот же курс.
    field('/capital', 'правка курса', () => press('Изменить', RATES), RATE_EDIT, '87,5', () => press('Сохранить', RATES),
      () => one('rates', (each) => each.rate === 87.5)),
    field('/capital', 'новый курс', () => Promise.resolve(), RATE, '91,5', () => press('Записать курс'),
      () => one('rates', (each) => each.rate === 91.5)),
    {
      name: 'новый снимок', path: '/capital', start: () => press('Новый снимок'),
      typing: async () => {
        await type(sum(0), '13000')
        await type(sum(1), '4000')
      },
      kept: async () => (await valueOf(sum(0))) === '13000' && (await valueOf(sum(1))) === '4000',
      save: () => press('Записать снимок'),
      written: () => one('balances', (each) => each.date === TODAY && each.amount === 1300000),
    },
    field('/books', 'счёт', () => press('Завести счёт'), input('Название', ACCOUNTS), 'Уход-банк', () => press('Завести', ACCOUNTS),
      () => one('accounts', (each) => each.name === 'Уход-банк')),
    field('/books', 'новая категория', () => Promise.resolve(), NEW_CATEGORY, 'Книги', () => press('Добавить', EXPENSES),
      () => one('categories', (each) => each.name === 'Книги')),
    field('/books', 'новая товарная категория', () => Promise.resolve(), NEW_GOODS, 'Специи', () => press('Добавить', GOODS),
      () => one('goodsCategories', (each) => each.name === 'Специи')),
    // Верное имя записалось бы уходом с поля — в вопрос попадает только занятое.
    {
      ...field('/books', 'занятое имя категории', () => press('Переименовать', row('Ветеринар', EXPENSES)), RENAME, 'Транспорт', () => rename('Кот'),
        () => one('categories', (each) => each.name === 'Кот' && each.id === VET)),
      typing: () => rename('Транспорт'),
    },
    {
      ...field('/books', 'занятое имя товарной категории', () => press('Переименовать', row('Сладкое', GOODS)), RENAME, 'Молочное и яйца', () => rename('Сладости'),
        () => one('goodsCategories', (each) => each.name === 'Сладости')),
      typing: () => rename('Молочное и яйца'),
    },
    {
      ...field('/books', 'регулярная', () => press('Завести регулярную'), input('Название', RECURRING), 'Уход: зал', null,
        () => one('recurring', (each) => each.name === 'Уход: зал')),
      save: async () => {
        await type(input('Сколько ждём', RECURRING), '500')
        await press('Завести', RECURRING)
      },
    },
    {
      ...field('/books', 'новая валюта', () => Promise.resolve(), input('Название', CURRENCIES), 'Евро', null,
        () => one('currencies', (each) => each.code === 'EUR')),
      save: async () => {
        await type(input('Код', CURRENCIES), 'EUR')
        await press('Добавить валюту')
      },
    },
    field('/books', 'правка валюты', () => press('Изменить', row('USD', CURRENCIES)), input('Название', CURRENCIES), 'Доллар США', () => press('Сохранить', CURRENCIES),
      () => one('currencies', (each) => each.name === 'Доллар США')),
    field('/books', 'настройки учёта', () => Promise.resolve(), GOAL, '7', () => press('Сохранить', PROFILE_BLOCK),
      () => one('profile', (each) => Math.abs(each.savingsGoal - 0.07) < 1e-9)),
  ])

  // Доля 0.07 — это 7.000000000000001 процента: само по себе это не правка.
  await open('/books')
  const goal = await valueOf(GOAL)
  await back()
  check('«Настройки учёта» с целью 7 открыли и не трогали — «Назад» без вопроса', String(goal).startsWith('7') && !(await asking()) && (await hash()) === '#/settings', String(goal))

  // ── «Изменить» у соседней строки поверх набранного: вопрос, «Уйти» — в форме та, у которой нажали.
  for (const [path, root, label, first, second, store, want] of [
    ['/debts', PEOPLE, 'Имя', 'Боря', 'Аня', 'people', 'Аня'],
    ['/books', ACCOUNTS, 'Название', 'Синий банк', 'Зелёный банк', 'accounts', 'Зелёный банк'],
    ['/books', RECURRING, 'Название', 'Связь', 'Страховка', 'recurring', 'Страховка'],
    ['/books', CURRENCIES, 'Название', 'Биткойн', 'Доллар', 'currencies', 'Доллар США'],
  ]) {
    await open(path)
    await press('Изменить', row(first, root))
    const target = input(label, root)
    await type(target, 'Уход: чужое')
    await press('Изменить', row(second, root))
    const asked = await asking()
    await answer('Остаться')
    const kept = await valueOf(target)
    await press('Изменить', row(second, root))
    await answer('Уйти без сохранения')
    const shown = await valueOf(target)
    const names = (await all(store)).map((each) => each.name)
    check(
      `«Изменить» у другой строки (${first} → ${second}) — вопрос; «Остаться» — набранное, «Уйти» — в форме та, у которой нажали, прежняя не изменилась`,
      asked && kept === 'Уход: чужое' && shown === want && names.includes(first) && !names.includes('Уход: чужое'),
      `${asked}, ${kept}, ${shown}`,
    )
    await back()
    check(`${second}: в форме ничего не меняли — «Назад» без вопроса`, !(await asking()) && (await hash()) === '#/settings', await hash())
  }

  // ── «Открыть» другой снимок закрывает курс и правку заметки; новую заметку — нет.
  const shownDate = () => run(`${block('Капитал на')}.querySelector('h2').textContent.trim()`)
  const other = () => press('Открыть', block('Все снимки'))
  await open('/capital')
  const now = await shownDate()
  await type(NOTE, 'уход: останется')
  await type(RATE, '92')
  await other()
  const overRate = await asking()
  await answer('Остаться')
  const rateKept = (await valueOf(RATE)) === '92' && (await shownDate()) === now
  await type(RATE, '')
  await press('Изменить', row('уход: правка'))
  await type(NOTE_EDIT, 'уход: не записано')
  await other()
  const overNote = await asking()
  await answer('Уйти без сохранения')
  const opened = await shownDate()
  check(
    '«Открыть» другой снимок: начат курс, начата правка заметки — вопрос; «Остаться» — курс и дата прежние, «Уйти» — другая дата',
    overRate && rateKept && overNote && opened !== now && (await one('notes', (each) => each.text === 'уход: правка')),
    `${overRate}, ${rateKept}, ${overNote}, ${now} → ${opened}`,
  )
  await other()
  check('набрана только новая заметка — «Открыть» без вопроса, она на месте', !(await asking()) && (await shownDate()) !== opened && (await valueOf(NOTE)) === 'уход: останется', await shownDate())
  await type(NOTE, '')

  // ── Имя категории: верное и тап у соседней — записалось; занятое — вопрос; «Не менять» — без вопроса.
  await open('/books')
  for (const [root, from, to, taken, next, store] of [
    [EXPENSES, 'Транспорт', 'Проезд', 'Еда', 'Техника', 'categories'],
    [GOODS, 'Хлеб и выпечка', 'Хлеб', 'Молочное и яйца', 'Сладости', 'goodsCategories'],
  ]) {
    await touch('Переименовать', row(from, root))
    await type(RENAME, to)
    await touch('Переименовать', row(next, root))
    const quiet = !(await asking()) && (await valueOf(RENAME)) === next
    check(`имя «${from}» → «${to}» и тап «Переименовать» у соседней — без вопроса: записалось, открылась соседняя`, quiet && (await one(store, (each) => each.name === to)), String(await valueOf(RENAME)))
    await type(RENAME, taken)
    await touch('Переименовать', row(to, root))
    const asked = await asking()
    await answer('Уйти без сохранения')
    const moved = await valueOf(RENAME)
    const stale = has(await screen(), 'уже есть')
    await type(RENAME, taken)
    await touch('Не менять', root)
    check(
      `занятое имя у «${next}» и тап у соседней — вопрос, «Уйти» — в поле соседняя, без чужого отказа; «Не менять» закрывает без вопроса`,
      asked && moved === to && !stale && !(await asking()) && !(await run(`Boolean(${RENAME})`)),
      `${asked}, ${moved}, ${stale}`,
    )
  }

  // ── «Отмена» закрывает набранное без вопроса, и терять после неё нечего.
  await open('/debts')
  await press('Вернули')
  await type(PAID, '15')
  await press('Отмена', LOANS)
  const cancelled = !(await asking())
  await back()
  check('возврат набран и закрыт «Отменой» — «Назад» без вопроса', cancelled && !(await asking()) && (await hash()) === '#/settings', await hash())
}

/** Настоящее нажатие по выражению элемента: фокус уходит раньше, чем придёт `click`. */
async function tapOn(target) {
  const at = await run(`(() => {
    const el = ${target};
    el.scrollIntoView({ block: 'center' });
    const box = el.getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  })()`)
  for (const kind of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type: kind, ...at, button: 'left', clickCount: 1 })
  await sleep(700)
}

/**
 * Нетронутое идёт за записью (Р-100), «Счета и категории»: профиль поправлен
 * мимо открытого экрана — запись одной цели его не затирает; «Не менять» и Esc
 * у имени не пишут ничего.
 */
async function untouchedBooksScenario() {
  const { open, press, row, input, type, valueOf, all } = leaveTools()
  const block = (title) => `[...document.querySelectorAll('.block')].find((el) => el.querySelector('h2, h3')?.textContent.trim().startsWith(${JSON.stringify(title)}))`
  const SETTINGS = block('Настройки учёта')
  const GOAL = input('Сколько хочу', SETTINGS)
  const BASE = `${SETTINGS}.querySelector('select')`
  const profile = async () => (await all('profile')).filter((each) => !each.deleted)

  await open('/books')
  check('цель 7% в поле — «7», без хвоста счёта', (await valueOf(GOAL)) === '7', String(await valueOf(GOAL)))

  const [was] = await profile()
  await putAside({ profile: [{ ...was, baseCurrency: 'EUR' }] })
  await type(GOAL, '12,5')
  await press('Сохранить', SETTINGS)
  await sleep(700)
  const after = await profile()
  check(
    'валюту поменяли мимо экрана, здесь — только цель: в силе обе, запись одна',
    was.baseCurrency === 'RUB' && after.length === 1 && after[0].id === was.id && after[0].baseCurrency === 'EUR' && after[0].savingsGoal === 0.125 && after[0].showCurrency === was.showCurrency,
    JSON.stringify(after),
  )
  check('и поля показывают записанное: новая валюта, цель 12,5', (await valueOf(BASE)) === 'EUR' && (await valueOf(GOAL)) === '12,5', `${await valueOf(BASE)}, ${await valueOf(GOAL)}`)

  await press('Сохранить', SETTINGS)
  await sleep(500)
  const [idle] = await profile()
  check('не тронуто ничего — «Сохранить» ничего не пишет', idle.updatedAt === after[0].updatedAt && has(await screen(), 'записывать нечего'), JSON.stringify(idle))

  const RENAME = `document.querySelector('li.line > input.line__main')`
  const button = (label, root) => `[...${root}.querySelectorAll('button')].find((el) => el.textContent.trim() === ${JSON.stringify(label)})`
  for (const [title, name, store] of [
    ['Расходы', 'Техника', 'categories'],
    ['Доходы', 'Кэшбэк', 'categories'],
    ['Товарные категории', 'Сладости', 'goodsCategories'],
  ]) {
    const root = block(title)
    const before = JSON.stringify(await all(store))
    const seen = []
    for (const leave of ['Не менять', 'Esc']) {
      await tapOn(button('Переименовать', row(name, root)))
      await type(RENAME, `Не то: ${leave}`)
      if (leave === 'Esc') {
        for (const kind of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type: kind, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
        await sleep(700)
      } else await tapOn(button(leave, root))
      seen.push({ leave, same: JSON.stringify(await all(store)) === before, closed: !(await run(`Boolean(${RENAME})`)), shown: await run(`Boolean(${row(name, root)})`) })
    }
    check(`${title}: «${name}» — набрали другое, «Не менять» и Esc: не записано ничего, поле закрыто`, seen.every((each) => each.same && each.closed && each.shown), JSON.stringify(seen))
  }
}

/**
 * То же на «Капитале»: «Изменить» открывает записанное, а не брошенное;
 * нетронутая строка снимка не стирает снимок, появившийся при открытой форме;
 * снимок на другую дату спрашивает о начатом курсе.
 */
async function untouchedCapitalScenario() {
  const { asking, answer, open, press, row, input, type, valueOf, all } = leaveTools()
  const block = (title) => `[...document.querySelectorAll('.block')].find((el) => el.querySelector('h2, h3')?.textContent.trim().startsWith(${JSON.stringify(title)}))`
  const [NOTES, RATES, SNAPSHOT] = ['Заметки к', 'Курсы на', 'Новый снимок'].map(block)
  const RATE = `${RATES}.querySelector('input[placeholder="86,3"]')`
  const heading = () => run(`${block('Капитал на')}.querySelector('h2').textContent.trim()`)
  const sumOf = (name) => `[...document.querySelectorAll('.snapshot-row')].find((el) => el.querySelector('b').textContent === ${JSON.stringify(name)}).querySelector('input[inputmode="decimal"]')`
  const accounts = await all('accounts')
  const idOf = (name) => accounts.find((each) => !each.deleted && each.name === name).id
  const on = async (name, date) => (await all('balances')).filter((each) => !each.deleted && each.accountId === idOf(name) && each.date === date)

  await open('/capital')
  for (const [what, start, target] of [
    ['заметка', () => press('Изменить', row('прогон: заметка руками', NOTES)), `${NOTES}.querySelector('li.form textarea')`],
    ['курс', () => press('Изменить', RATES), `${RATES}.querySelector('li.form input')`],
  ]) {
    await start()
    const recorded = await valueOf(target)
    await type(target, '777')
    await press('Отмена')
    await start()
    const again = await valueOf(target)
    await press('Отмена')
    check(`${what}: набрали и «Отмена» — «Изменить» открывает записанное`, Boolean(recorded) && recorded !== '777' && again === recorded, `${recorded} → ${again}`)
  }

  // Форма открыта, а снимок «Площадки» на сегодня заменили мимо экрана: 120 $ вместо 110.
  await press('Новый снимок')
  const [old] = await on('Площадка', TODAY)
  const shown = await valueOf(sumOf('Площадка'))
  await putAside({ balances: [{ ...old, deleted: true }, { id: seedId(301), accountId: old.accountId, date: TODAY, amount: 12000 }] })
  await type(sumOf('Кошелёк'), '11')
  await press('Записать снимок')
  await sleep(900)
  const [platform, wallet] = [await on('Площадка', TODAY), await on('Кошелёк', TODAY)]
  const said = await screen()
  check(
    'снимок появился при открытой форме — нетронутая строка его не стёрла, тронутая записана',
    shown === '110' && platform.length === 1 && platform[0].amount === 12000 && wallet.length === 1 && wallet[0].amount === 1100000,
    JSON.stringify({ shown, platform, wallet }),
  )
  check('и сказано, у какого счёта оставлено записанное', has(said, 'оставлено записанное: Площадка.'), line(said, 'оставлено записанное'))

  // Курс начат, снимок — на дату позже: экран ушёл бы на неё и без кнопки «Открыть».
  const LATER = '2062-12-24'
  const later = async () => {
    await press('Новый снимок')
    await type(input('Дата', SNAPSHOT), LATER)
    await press('Записать снимок')
    await press('Записать всё равно')
    await sleep(900)
  }
  await open('/capital')
  const now = await heading()
  await type(RATE, '92')
  await later()
  const asked = await asking()
  await answer('Остаться')
  const stayed = { heading: await heading(), rate: await valueOf(RATE), written: (await on('Кошелёк', LATER)).length }
  check('курс начат, снимок на другую дату записан — вопрос; «Остаться» — снимок есть, экран и курс прежние', asked && stayed.heading === now && stayed.rate === '92' && stayed.written === 1, JSON.stringify({ asked, now, ...stayed }))
  await later()
  const again = await asking()
  await answer('Уйти без сохранения')
  check('«Уйти» — открыт новый снимок', again && (await heading()) === 'Капитал на 24.12.2062', await heading())
  await type(RATE, '')
}

/**
 * Вторая вкладка того же браузера: база общая, и правка в ней доходит до первой
 * так же, как у человека. `here` и `there` — с какой вкладкой говорят дальше
 * `run`, `send` и помощники.
 */
async function secondTab() {
  const first = socket
  const turn = async (tab) => {
    socket = tab
    await send('Page.bringToFront')
    await sleep(300)
  }
  const tab = await fetch(debugUrl('new?about:blank'), { method: 'PUT' }).then((r) => r.json())
  await connect(tab.webSocketDebuggerUrl)
  const second = socket
  await preparePage()
  await reopen()
  return {
    here: () => turn(first),
    there: () => turn(second),
    async close() {
      await turn(second)
      void send('Page.close')
      await turn(first)
    },
  }
}

/**
 * Форма правки пишет только изменённое (Р-102, Я-68 «FamilyCore»). Форма открыта
 * здесь, запись тем временем меняют во второй вкладке: разные поля — целы оба,
 * одно и то же — осталось здешнее, и форма об этом говорит; удалили там —
 * не воскресает, пока человек не ответит «вернуть».
 */
async function twoTabsScenario() {
  const { asking, hash, back, open, press, row, input, type, valueOf, all } = leaveTools()
  const block = (title) => `[...document.querySelectorAll('.block')].find((el) => el.querySelector('h2, h3')?.textContent.trim().startsWith(${JSON.stringify(title)}))`
  const [ACCOUNTS, EXPENSES, PEOPLE] = ['Счета', 'Расходы', 'Люди'].map(block)
  const FORM = `document.querySelector('.form')`
  const RENAME = `document.querySelector('li.line > input.line__main')`
  const NOTE = input('Заметка', FORM)
  const SUM = input('Сумма', FORM)
  const answer = () => run(`document.querySelector('[role="alert"]')?.innerText.replace(/\\u00A0/g, ' ') ?? ''`)
  const byId = async (store, id) => (await all(store)).find((each) => each.id === id)
  const save = async (root = FORM) => {
    await press('Сохранить', root)
    await sleep(700)
  }
  /** Приехало обменом: запись легла мимо экранов, и окна об этом узнали. */
  const arrive = async (store, record) => {
    await putAside({ [store]: [{ ...record, updatedAt: '2026-09-25T20:00:00.000Z' }] })
    await run(`new BroadcastChannel('zloty:changed').postMessage([${JSON.stringify(store)}])`)
    await sleep(500)
  }

  const LUNCH = seedId(102)
  // Сумма «500,00» есть и у других операций — форма открывается по адресу, а не по строке.
  const openEntry = async (id) => {
    await open(`/entries?edit=${id}`)
    await sleep(400)
  }
  const tabs = await secondTab()

  // ── Счёт: там загрузили выписку, здесь дописали название.
  await tabs.here()
  await open('/books')
  const before = await byId('accounts', BLUE)
  await press('Изменить', row('Синий банк', ACCOUNTS))
  await type(input('Название', ACCOUNTS), 'Синий банк (карта)')

  await tabs.there()
  await go('/import')
  const STATEMENT = JSON.stringify({
    format: 'zloty-import',
    version: 1,
    entries: [{ kind: 'expense', account: 'Синий банк', amount: 77.7, date: '2026-09-24', category: 'Транспорт', bankText: 'ДВЕ ВКЛАДКИ' }],
    checks: [{ account: 'Синий банк', from: '2026-09-24', to: '2026-09-24', income: 0, expense: 77.7 }],
  })
  await act(`set(document.querySelector('.import__text'), ${JSON.stringify(STATEMENT)});`)
  await sleep(300)
  await press('Разобрать')
  await sleep(700)
  await act(`startsWith('button', 'Загрузить ').click();`)
  await sleep(900)
  const loaded = await byId('accounts', BLUE)

  await tabs.here()
  await save(ACCOUNTS)
  const account = await byId('accounts', BLUE)
  check(
    'счёт: там загрузили выписку, здесь поменяли название — в базе и новое «загружено по», и новое название',
    before.loadedThrough === '2026-09-20' && loaded.loadedThrough === '2026-09-24' && account.loadedThrough === '2026-09-24' && account.name === 'Синий банк (карта)' && !(await run(`Boolean(${ACCOUNTS}.querySelector('.form'))`)),
    JSON.stringify(account),
  )

  // ── Операция: там сумма, здесь заметка — целы обе.
  await openEntry(LUNCH)
  await type(NOTE, 'две вкладки: заметка')
  await tabs.there()
  await openEntry(LUNCH)
  await type(SUM, '640')
  await save()
  await tabs.here()
  await save()
  const both = await byId('entries', LUNCH)
  check(
    'операция: там сумма, здесь заметка — в базе обе, счёт и валюта сходятся',
    both.money.amount === 64000 && both.money.currency === 'RUB' && both.accountId === BLUE && both.note === 'две вкладки: заметка',
    JSON.stringify(both),
  )

  // ── Одно и то же поле: осталось здешнее, и форма сказала.
  await openEntry(LUNCH)
  await type(SUM, '710')
  await tabs.there()
  await openEntry(LUNCH)
  await type(SUM, '720')
  await save()
  await tabs.here()
  await save()
  const over = { said: await answer(), amount: (await byId('entries', LUNCH)).money.amount, form: await run(`Boolean(${FORM})`) }
  check('сумму изменили и там и тут — осталась здешняя, форма об этом говорит', over.amount === 71000 && over.form && over.said.includes('Записано') && over.said.includes('сумма'), JSON.stringify(over))
  await back()
  check('записано — «Назад» с ответом на экране ни о чём не спрашивает', !(await asking()) && !(await hash()).startsWith('#/entries'), await hash())

  // Вернуть чужое значение после ответа — тоже правка: пишется.
  await openEntry(LUNCH)
  await type(SUM, '730')
  await tabs.there()
  await openEntry(LUNCH)
  await type(SUM, '740')
  await save()
  await tabs.here()
  await save()
  await type(SUM, '740')
  await save()
  check('после ответа вписали прежнее из другого окна — записалось, форма закрыта', (await byId('entries', LUNCH)).money.amount === 74000 && !(await run(`Boolean(${FORM})`)), JSON.stringify(await byId('entries', LUNCH)))

  // ── Без правки: запись не меняется.
  const idle = await byId('entries', LUNCH)
  await openEntry(LUNCH)
  await save()
  check('сохранили без правки — запись и её время прежние', JSON.stringify(await byId('entries', LUNCH)) === JSON.stringify(idle), JSON.stringify(idle))

  // ── Операцию удалили там: вопрос, набранное на месте; «вернуть» — с правкой.
  await openEntry(LUNCH)
  await type(NOTE, 'две вкладки: вернули')
  await tabs.there()
  await openEntry(LUNCH)
  await press('Отмена', FORM)
  await press('Удалить', row('две вкладки: заметка'))
  await press('Точно удалить')
  await sleep(700)
  await tabs.here()
  const waiting = await valueOf(NOTE)
  await save()
  const gone = { said: await answer(), note: await valueOf(NOTE), deleted: (await byId('entries', LUNCH)).deleted }
  check('операцию удалили там — «Сохранить» её не вернуло, набранное на месте, стоит вопрос', waiting === 'две вкладки: вернули' && gone.note === waiting && gone.deleted === true && gone.said.includes('удалили') && gone.said.includes('Вернуть с моей правкой'), JSON.stringify(gone))
  await press('Вернуть с моей правкой')
  await sleep(700)
  const revived = await byId('entries', LUNCH)
  const twins = (await all('entries')).filter((each) => !each.deleted && each.note === 'две вкладки: вернули')
  check('«Вернуть с моей правкой» — та же операция, с правкой, одна', !revived.deleted && revived.note === 'две вкладки: вернули' && revived.money.amount === 74000 && twins.length === 1, JSON.stringify(revived))

  // ── Связь — одно поле: сумма, поправленная там, цела.
  await open('/entries')
  await press('Связать', row('две вкладки: вернули'))
  await act(`
    const select = document.querySelector('.link-form select');
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, ${JSON.stringify(BALLS)});
    select.dispatchEvent(new Event('change', { bubbles: true }));
  `)
  await arrive('entries', { ...revived, money: { amount: 75000, currency: 'RUB' } })
  await save(`document.querySelector('.link-form')`)
  const linked = await byId('entries', LUNCH)
  check('связь поставлена поверх суммы, поправленной там', linked.money.amount === 75000 && linked.refs?.[0] === BALLS, JSON.stringify(linked))

  // ── Человек: удалили там — не воскрес; «Оставить удалённой» закрывает форму.
  await open('/debts')
  await press('Изменить', row('Боря', PEOPLE))
  await type(input('Имя', PEOPLE), 'Боря-младший')
  await arrive('people', { ...(await byId('people', BORYA)), deleted: true })
  await save(PEOPLE)
  const person = { said: await answer(), name: await valueOf(input('Имя', PEOPLE)), record: await byId('people', BORYA) }
  await press('Оставить удалённой')
  check(
    'человека удалили там — не воскрес, имя на месте, вопрос; «Оставить удалённой» закрывает форму',
    person.said.includes('удалили') && person.name === 'Боря-младший' && person.record.deleted === true && person.record.name === 'Боря' && !(await run(`Boolean(${PEOPLE}.querySelector('.form'))`)),
    JSON.stringify(person),
  )
  await arrive('people', { ...person.record, deleted: undefined })

  // ── Категория, строка списка: удалили там — поле остаётся, кнопка ответа работает настоящим нажатием.
  await open('/books')
  await press('Переименовать', row('Ветеринар', EXPENSES))
  await type(RENAME, 'Кот')
  await arrive('categories', { ...(await byId('categories', VET)), deleted: true })
  const stays = await valueOf(RENAME)
  await act(`blur(${RENAME});`)
  await sleep(700)
  const asked = await answer()
  await run(`${RENAME}.focus()`)
  await tapOn(`[...document.querySelectorAll('[role="alert"] button')].find((el) => el.textContent.trim() === 'Вернуть с моей правкой')`)
  const vet = await byId('categories', VET)
  check('категорию удалили там — имя в поле на месте, вопрос, «Вернуть» пишет его', stays === 'Кот' && asked.includes('удалили') && !vet.deleted && vet.name === 'Кот' && !(await run(`Boolean(${RENAME})`)), JSON.stringify({ stays, asked, vet }))

  // ── Имя изменили и там, а здесь нажали «Переименовать» у соседней: ответ не пропал.
  await press('Переименовать', row('Кот', EXPENSES))
  await type(RENAME, 'Пёс')
  await arrive('categories', { ...vet, name: 'Хомяк' })
  await tapOn(`[...${row('Техника', EXPENSES)}.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Переименовать')`)
  const named = { said: await answer(), field: await valueOf(RENAME), name: (await byId('categories', VET)).name }
  check('имя изменили и там: тап у соседней строки ответа не прячет', named.said.includes('Записано') && named.field === 'Пёс' && named.name === 'Пёс', JSON.stringify(named))
  await press('Понятно')

  // ── Трата: удалили там — не воскресла. Удалили и событие — вернуть не предлагает, карточка на месте.
  const ROOM = `/debts/${SUMMER}`
  const SPEND = input('Что')
  await open(ROOM)
  await press('Изменить', row('Мячи'))
  await type(SPEND, 'Мячи и сетка')
  await tabs.there()
  await open(ROOM)
  await press('Удалить', row('Мячи'))
  await sleep(500)
  await press('Точно удалить')
  await sleep(700)
  await tabs.here()
  await save()
  const spend = { said: await answer(), title: await valueOf(SPEND), record: await byId('roomSpends', BALLS) }
  check('трату удалили там — не воскресла, название на месте, вопрос', spend.said.includes('Вернуть с моей правкой') && spend.title === 'Мячи и сетка' && spend.record.deleted === true && spend.record.title === 'Мячи', JSON.stringify(spend))

  await tabs.there()
  await arrive('roomEvents', { ...(await byId('roomEvents', COURT)), deleted: true })
  await tabs.here()
  const orphan = { said: await answer(), title: await valueOf(SPEND) }
  check('удалили и событие — форма на месте, вернуть трату не предлагает', orphan.title === 'Мячи и сетка' && orphan.said.includes('удалили') && !orphan.said.includes('Вернуть'), JSON.stringify(orphan))
  await press('Понятно')
  check('ответ прочитан — удалённого события на экране нет', !has(await screen(), 'Корт'), line(await screen(), 'Корт'))

  await tabs.close()
}

/**
 * Итог за период с опечаткой в годе (Р-101): вопрос до записи, «Исправить
 * дату» — форма на месте, любая из двух дат поменялась — вопроса нет, год из
 * двух цифр — отказ. Записанный итог и операция удаляются кнопкой «Точно
 * удалить».
 */
async function oddTotalScenario() {
  const { open, press, row, input, type, valueOf, all } = leaveTools()
  const AMOUNT = `document.querySelector('input[placeholder="1234,56"]')`
  const FORM = `${AMOUNT}.closest('.form')`
  const [FROM, TO] = [input('Период с', FORM), input('по', FORM)]
  const text = async () => String(await run(`${FORM}?.innerText ?? ''`)).replace(/ /g, ' ')
  const totals = async () => (await all('entries')).filter((each) => !each.deleted && each.period?.to === '2062-12-24')
  const choose = async (label, option) => {
    await act(`
      const select = [...${FORM}.querySelectorAll('.field')].find((el) => el.textContent.trim().startsWith(${JSON.stringify(label)})).querySelector('select');
      set(select, [...select.options].find((each) => each.textContent.trim().startsWith(${JSON.stringify(option)})).value);
      select.dispatchEvent(new Event('change', { bubbles: true }));
    `)
    await sleep(300)
  }

  await open('/entries')
  await press('Внести')
  await choose('Что вносим', 'Итог за период')
  await choose('Счёт', 'Тетрадь')
  await type(AMOUNT, '900')
  await type(FROM, '2026-09-10')
  await type(TO, '2062-12-24')
  await press('Записать', FORM)
  const asked = await text()
  check(
    'итог с концом в 2062 году — вопрос о периоде, не записан',
    asked.includes('Период итога кончается 24.12.2062') && asked.includes('Записать всё равно') && !asked.includes('операции —') && (await totals()).length === 0,
    line(asked, '2062'),
  )

  await press('Исправить дату', FORM)
  const fixing = { from: await valueOf(FROM), to: await valueOf(TO), amount: await valueOf(AMOUNT), focus: await run(`document.activeElement === ${TO}`) }
  check(
    '«Исправить дату» у итога — форма с вписанным на месте, выбран конец периода',
    fixing.from === '2026-09-10' && fixing.to === '2062-12-24' && fixing.amount === '900' && fixing.focus === true && !(await text()).includes('Записать всё равно'),
    JSON.stringify(fixing),
  )

  const gone = []
  for (const [field, other, back] of [[FROM, '2026-09-11', '2026-09-10'], [TO, '2062-12-25', '2062-12-24']]) {
    await press('Записать', FORM)
    const before = (await text()).includes('Записать всё равно')
    await type(field, other)
    gone.push({ before, after: (await text()).includes('Записать всё равно') })
    await type(field, back)
    if ((await text()).includes('Записать всё равно')) await press('Исправить дату', FORM)
  }
  check('поменяли начало или конец — вопроса больше нет', gone.every((each) => each.before && !each.after), JSON.stringify(gone))

  await type(FROM, '0026-09-10')
  await press('Записать', FORM)
  const refused = await text()
  check(
    'год из двух цифр у итога — отказ: только исправить',
    refused.includes('записать нельзя') && refused.includes('Исправить дату') && !refused.includes('Записать всё равно'),
    line(refused, 'записать нельзя'),
  )

  await type(FROM, '2026-09-10')
  await press('Записать', FORM)
  await press('Записать всё равно', FORM)
  await sleep(700)
  check('«Записать всё равно» — итог записан как вписан', (await totals()).length === 1, JSON.stringify(await totals()))

  await act(`unfoldAll(document);`)
  await sleep(300)
  const TOTAL = row('24.12.2062')
  await press('Удалить', TOTAL)
  await press('Точно удалить', TOTAL)
  await sleep(700)
  check('итог удалён кнопкой «Точно удалить»', (await totals()).length === 0 && !(await run(`Boolean(${TOTAL})`)), JSON.stringify(await totals()))

  const ENTRY = `[...document.querySelectorAll('li.line')].find((el) => [...el.querySelectorAll('button')].some((each) => each.textContent.trim() === 'Слить с…'))`
  await run(`${ENTRY}.id = 'odd-total-entry'`)
  const MARKED = `document.querySelector('#odd-total-entry')`
  await press('Удалить', MARKED)
  const sure = String(await run(`${MARKED}.innerText`))
  await press('Оставить', MARKED)
  check('у операции второе нажатие — «Точно удалить», «насовсем» нет', sure.includes('Точно удалить') && !sure.includes('насовсем'), sure.replace(/\s+/g, ' '))
}

/**
 * Трата руками за четыре касания (Р-106): недавняя заполняет форму, а не
 * записывает; «Записать и ещё» двойным тапом — одна операция, счёт и дата
 * остаются; чего в недавних быть не должно, там нет; у правки — все поля.
 */
async function quickEntryScenario() {
  const { asking, back, answer, open, press, row, input, type, valueOf, all } = leaveTools()
  const [SUM, NOTE] = [input('Сумма'), input('Заметка')]
  const DATE = `document.querySelector('.form input[type="date"]')`
  const RECENT = `document.querySelector('.form [aria-label="Недавние"]')`
  const recent = async () => String(await run(`[...(${RECENT}?.querySelectorAll('button') ?? [])].map((el) => el.textContent.trim()).join(' | ')`)).replace(/ /g, ' ')
  const pressed = () => run(`[...document.querySelectorAll('.form [aria-pressed="true"]')].map((el) => el.textContent.trim()).join(', ')`)
  const account = () => run(`${input('Счёт').replace("querySelector('input')", "querySelector('select')")}.selectedOptions[0].textContent.trim()`)
  const chip = (text) => act(`[...document.querySelectorAll('.form .chip')].find((el) => el.textContent.trim().startsWith(${JSON.stringify(text)})).click();`)
  const tea = async () => (await all('entries')).filter((each) => !each.deleted && each.note === 'прогон: чай')

  // ── «Записать и ещё» двойным тапом: одна операция, форма пуста, счёт и дата прежние.
  await open('/entries')
  await press('Внести')
  const seeded = await recent()
  check(
    'в «Недавних» — внесённое руками; выписки, регулярной и перевода нет (Р-106)',
    has(seeded, '500,00 ₽ · Еда') && has(seeded, 'Кэшбэк') && !has(seeded, '600,00') && !has(seeded, '120,50') && !has(seeded, '5 000,00'),
    seeded,
  )
  await act(`
    const list = [...document.querySelectorAll('.form select')].find((each) => [...each.options].some((option) => option.textContent.startsWith('Наличные')));
    set(list, [...list.options].find((option) => option.textContent.startsWith('Наличные')).value);
    list.dispatchEvent(new Event('change', { bubbles: true }));
  `)
  await type(DATE, '2026-09-23')
  await type(SUM, '18')
  await type(NOTE, 'прогон: чай')
  await chip('Еда')
  await sleep(300)
  await act(`const button = byText('button', 'Записать и ещё'); button.click(); button.click();`)
  await sleep(900)
  const next = { made: (await tea()).length, sum: await valueOf(SUM), note: await valueOf(NOTE), date: await valueOf(DATE), account: await account(), category: await pressed() }
  check(
    '«Записать и ещё» двойным тапом — одна операция; счёт и дата прежние, сумма, категория и заметка пусты',
    next.made === 1 && next.sum === '' && next.note === '' && next.date === '2026-09-23' && String(next.account).startsWith('Наличные') && next.category === '',
    JSON.stringify(next),
  )
  await back()
  check('после «Записать и ещё» набирать нечего — «Назад» без вопроса', !(await asking()) && (await run('location.hash')) === '#/settings', await run('location.hash'))

  // ── Вторая такая же — через «Недавние»: тап заполняет, но не пишет.
  await open('/entries')
  await press('Внести')
  const day = await valueOf(DATE)
  await chip('прогон: чай · 18,00')
  await sleep(300)
  const filled = { made: (await tea()).length, sum: await valueOf(SUM), note: await valueOf(NOTE), category: await pressed(), account: await account(), date: await valueOf(DATE) }
  check(
    'тап по недавней заполняет форму и ничего не записывает; дата — предложенная',
    filled.made === 1 && filled.sum === '18' && filled.note === 'прогон: чай' && filled.category === 'Еда' && String(filled.account).startsWith('Наличные') && filled.date === day && day !== '2026-09-23',
    JSON.stringify(filled),
  )
  await back()
  const kept = await asking()
  await answer('Остаться')
  check('заполненное недавней — набранное: «Назад» спрашивает, «Остаться» — сумма на месте', kept && (await valueOf(SUM)) === '18', String(kept))
  await act(`const button = byText('button', 'Записать'); button.click(); button.click();`)
  await sleep(900)
  const twice = await tea()
  check(
    'вторая трата — через «Недавние», двойной тап — одна запись, форма закрыта',
    twice.length === 2 && twice.every((each) => each.money.amount === 1800 && each.accountId === CASH) && !(await run(`Boolean(document.querySelector('.form'))`)),
    JSON.stringify(twice.map((each) => [each.date, each.money.amount])),
  )
  await press('Внести')
  const once = await recent()
  check('две одинаковые — одна строка в «Недавних», первой', once.startsWith('прогон: чай · 18,00 ₽ · Еда') && once.split('прогон: чай').length === 2, once)
  await press('Отмена')

  // ── «Ещё» и правка: заполненное раскрыто, недавних и «Записать и ещё» нет.
  await press('Изменить', row('прогон: чай'))
  const plain = await run(`document.querySelectorAll('.form .check').length`)
  await press('Ещё')
  await act(`document.querySelector('.form .check input').click();`)
  await type(input('За какой месяц'), '2026-08')
  await press('Сохранить')
  await sleep(700)
  await press('Изменить', row('особая'))
  const editing = await run(`(() => {
    const labels = [...document.querySelectorAll('.form button')].map((el) => el.textContent.trim());
    return {
      special: document.querySelector('.form .check input')?.checked ?? null,
      more: labels.includes('Записать и ещё'),
      recent: Boolean(${RECENT}),
      month: ${input('За какой месяц')}?.value ?? null,
    };
  })()`)
  check(
    'правка: «Ещё» свёрнуто, пока пусто, и раскрыто, когда заполнено; недавних и «Записать и ещё» нет',
    plain === 0 && editing?.special === true && editing.month === '2026-08' && !editing.more && !editing.recent,
    JSON.stringify({ plain, editing }),
  )
  await press('Отмена')
}

/**
 * Месяц «не учитываю» (Р-107): отметить — серое без единой красной строки,
 * «Вернуть» — экран слово в слово как был. Красное ищется по цвету, а не по
 * классу, с раскрытыми блоками; чтобы искать было что, сентябрь запущен
 * нарочно — счёт отстал, другой на паузе, трата без курса, категория выросла.
 */
async function monthOffScenario() {
  const { asking, answer, back, open, press, input, type, valueOf, all } = leaveTools()
  const REASON = input('Почему не учитывать')
  const LONG = 'прогон: банк закрыт, выписок за этот месяц не будет, а наличные записаны не все и вспомнить их уже не по чему'
  const rub = (amount) => ({ amount, currency: 'RUB' })
  await put({
    currencies: [{ id: seedId(301), order: 1, code: 'USD', name: 'Доллар', decimals: 2 }],
    accounts: [{ id: seedId(302), order: 5, name: 'Банк на паузе', currency: 'RUB', kind: 'savings', loadedThrough: '2026-09-05', pausedSince: '2026-09-12' }],
    entries: [
      { id: seedId(303), kind: 'expense', accountId: CASH, money: { amount: 1000, currency: 'USD' }, date: '2026-09-12', categoryId: FOOD },
      { id: seedId(304), kind: 'expense', accountId: BLUE, money: rub(300000), date: '2026-06-08', categoryId: FOOD },
    ],
    recurring: [{ id: seedId(305), order: 3, name: 'Прогон: вода', categoryId: FOOD, expected: rub(40000), every: { months: 1 }, from: TODAY.slice(0, 7), accountId: BLUE }],
  })

  const red = () => run(`(() => {
    const probe = document.createElement('p');
    probe.className = 'error';
    document.querySelector('#root').append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return [...document.querySelectorAll('#root *')]
      .filter((el) => el.checkVisibility() && getComputedStyle(el).color === color && [...el.childNodes].some((node) => node.nodeType === 3 && node.data.trim()))
      .map((el) => el.textContent.trim().slice(0, 60));
  })()`)
  const heads = () => run(`[...document.querySelectorAll('#root h2')].map((el) => el.textContent.trim()).join(' | ')`)
  const HIDDEN = ['Отложено', 'Можно тратить до конца месяца', 'Вышло за обычное', 'Какой доход мне нужен', 'Что улучшить']
  const KEPT = ['Год в деньгах', 'Из чего это вышло', 'Чеки без операции', 'Особые периоды', 'Обычный месяц', 'Рост обычного месяца', 'Расход по месяцам']
  const marks = async () => (await all('notes')).filter((each) => each.about === 'month' && !each.deleted)

  // ── До отметки: красное есть, и всякое.
  await open('/')
  const before = await screen()
  const alarms = (await red()) ?? []
  check(
    'сентябрь зовёт красным: срок записей, пауза, курс, рост категории',
    ['Месяц ещё идёт', 'Без счёта «Банк на паузе»', 'В итог не вошло', '+'].every((each) => alarms.some((text) => text.startsWith(each))),
    alarms.join(' | '),
  )

  // ── Форма: набранное не теряется ни «Назад», ни стрелкой.
  await press('Не учитывать месяц')
  const offered = await valueOf(REASON)
  await type(REASON, LONG)
  await back()
  const left = await asking()
  await answer('Остаться')
  await press('→')
  const turned = await asking()
  await answer('Остаться')
  check(
    'причина подставлена; набрана — «Назад» и стрелка месяца спрашивают, «Остаться» — на месте (Р-107)',
    offered === 'выписок не будет' && left && turned && (await valueOf(REASON)) === LONG,
    `${offered}, ${left}, ${turned}`,
  )

  await act(`const button = byText('button', 'Отметить'); button.click(); button.click();`)
  await sleep(900)
  const made = await marks()
  check(
    'двойной тап «Отметить» — одна отметка на первое число',
    made.length === 1 && made[0].date === '2026-09-01' && made[0].text === LONG,
    JSON.stringify(made),
  )

  const quiet = await screen()
  const shown = String(await heads())
  const stillRed = (await red()) ?? ['не прочиталось']
  check('отмеченный месяц — ни одной красной строки', stillRed.length === 0, stillRed.join(' | '))
  check(
    'вместо «Отложено» — «не учитывается» с причиной; сравнений, «Можно тратить» и «Что улучшить» нет, остальное на месте',
    has(quiet, `не учитывается: ${LONG}`) && HIDDEN.every((each) => !has(shown, each)) && KEPT.every((each) => has(shown, each)),
    shown,
  )
  check(
    'записанное видно: «записано» у дохода и расхода; трата без курса названа',
    has(quiet, 'записано 100 030,00 ₽') && quiet.split('записано ').length === 4 && has(quiet, 'В итог не вошло: нет курса USD') && !has(quiet, 'этот месяц — ') && !has(quiet, 'Доход внесён не весь'),
    line(quiet, 'записано'),
  )

  // ── На узком телефоне длинная причина — строками.
  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 780, deviceScaleFactor: 2, mobile: true })
  await sleep(400)
  const narrow = await run(`(() => {
    const page = document.documentElement;
    const box = document.querySelector('.month-off');
    return {
      sideways: page.scrollWidth - page.clientWidth,
      over: [box, ...box.children].some((el) => el.scrollWidth > el.clientWidth || el.getBoundingClientRect().right > page.clientWidth),
      button: box.querySelector('button').getBoundingClientRect().height,
    };
  })()`)
  await send('Emulation.clearDeviceMetricsOverride')
  await sleep(300)
  check('320 px: блок с длинной причиной не вылезает, «Вернуть» — под палец', narrow?.sideways === 0 && !narrow.over && narrow.button >= 44, JSON.stringify(narrow))

  // ── «Операции»: регулярные не ждут, записи прежние.
  const RECURRING = `[...document.querySelectorAll('.fold__btn')].find((el) => el.textContent.includes('Регулярные')).closest('section')`
  await open('/entries')
  const block = String(await run(`${RECURRING}.innerText`))
  const buttons = await run(`[...${RECURRING}.querySelectorAll('.btn')].length`)
  check(
    '«Регулярные» отмеченного месяца: «месяц не учитывается», внесённая видна, «Внести» нет',
    has(block, 'месяц не учитывается') && !has(block, 'не внесено') && has(block, 'Связь') && !has(block, 'Прогон: вода') && buttons === 0,
    block.replace(/\s+/g, ' '),
  )
  const listed = await run(`[...document.querySelectorAll('li.line button')].filter((el) => el.textContent.trim() === 'Слить с…').length`)
  const dated = (await all('entries')).filter((each) => !each.deleted && each.date?.startsWith('2026-09')).length
  check('записи месяца на «Операциях» все на месте', dated > 0 && listed === dated, `${listed} из ${dated}`)

  // ── «Вернуть» снимает и отметку, о которой экран ещё не знает.
  await open('/')
  await putAside({ notes: [{ id: seedId(306), about: 'month', date: '2026-09-01', text: 'прогон: со второго устройства' }] })
  await press('Вернуть')
  await sleep(700)
  const after = await screen()
  check('«Вернуть» — живых отметок нет, экран слово в слово как до отметки', (await marks()).length === 0 && after === before, String((await marks()).length))

  // ── «Недавно удалённое» называет месяц; вернули оттуда — отмечен снова.
  await open('/settings')
  const deleted = await screen()
  check('в «Недавно удалённом» отметка названа месяцем и причиной', has(deleted, 'Месяц не учитывается: сентябрь 2026 — прогон'), line(deleted, 'Месяц не учитывается'))
  await act(`[...document.querySelectorAll('.deleted__row')].find((el) => el.textContent.includes('Месяц не учитывается')).querySelector('button').click();`)
  await sleep(900)
  await open('/')
  check('вернули отметку — месяц снова не учитывается', (await run(`Boolean(document.querySelector('.month-off'))`)) && (await marks()).length === 2)
  await press('Вернуть')

  // ── Прошлый месяц отмечается, будущий — нет; чужая отметка на будущий видна и снимается.
  await press('←')
  const covered = await run(`[...document.querySelectorAll('.error')].some((el) => el.textContent.includes('записан итогом за период'))`)
  await press('Не учитывать месяц')
  await type(REASON, '')
  await press('Отметить')
  await sleep(700)
  const august = String(await run(`document.querySelector('.month-off')?.innerText ?? ''`))
  const augustRed = (await red()) ?? ['не прочиталось']
  check(
    'август, записанный итогом: отмечен без причины — «не учитывается» без двоеточия и без красного',
    covered && august.includes('не учитывается') && !august.includes(':') && augustRed.length === 0,
    `${august.replace(/\s+/g, ' ')} | ${augustRed.join(' | ')}`,
  )
  await press('Вернуть')

  await put({ notes: [{ id: seedId(307), about: 'month', date: '2026-10-01', text: 'часы забежали' }] })
  await open('/')
  await press('→')
  const future = String(await run(`document.querySelector('.month-off')?.innerText ?? ''`))
  await press('Вернуть')
  await sleep(500)
  const none = await run(`!document.querySelector('.month-off') && ![...document.querySelectorAll('button')].some((el) => el.textContent.trim() === 'Не учитывать месяц')`)
  check('отметка на будущий месяц показана и снимается, а своей кнопки там нет', future.includes('часы забежали') && none === true, future.replace(/\s+/g, ' '))
}

/**
 * Загрузка в отмеченный месяц (Р-108): вопрос по каждому, «Оставить» и уход
 * с экрана отметку не трогают, «Вернуть» снимает, чужой ответ убирает вопрос.
 * Месяцы — январь и февраль: записей у части там нет, и сверка сходится.
 */
async function offImportScenario() {
  const { press, all } = leaveTools()
  const flat = (text) => String(text).replace(/\s+/g, ' ')
  const marks = async () => (await all('notes')).filter((each) => each.about === 'month' && !each.deleted).map((each) => each.date.slice(0, 7)).sort().join(' ')
  const asked = async () => ((await run(`[...document.querySelectorAll('.month-ask > p')].map((el) => el.textContent)`)) ?? ['не прочиталось']).map(flat)
  const ask = (month) => `[...document.querySelectorAll('.month-ask')].find((el) => el.textContent.includes(${JSON.stringify(month)}))`
  const examine = async (file) => {
    await act(`set(document.querySelector('.import__text'), ${JSON.stringify(JSON.stringify({ format: 'zloty-import', version: 1, ...file }))});`)
    await sleep(300)
    await act(`byText('button', 'Разобрать').click();`)
    await sleep(700)
  }
  const load = async (file) => {
    await examine(file)
    await act(`startsWith('button', 'Загрузить ').click();`)
    await waitFor(`[...document.querySelectorAll('.import p')].some((el) => el.textContent.startsWith('Загружено записей'))`, 5000)
    await sleep(500)
  }
  const statement = (rows) => ({
    entries: rows.map(([date, amount]) => ({ kind: 'expense', account: 'Синий банк', amount, date, category: 'Еда', bankText: `ПРОГОН ЗИМА ${amount}.00` })),
    checks: [{ account: 'Синий банк', from: rows[0][0], to: rows.at(-1)[0], income: 0, expense: rows.reduce((sum, [, amount]) => sum + amount, 0) }],
  })
  const JANUARY = 'Январь 2026 отмечен «не учитывается». Вернуть?'
  const FEBRUARY = 'Февраль 2026 отмечен «не учитывается». Вернуть?'

  const february = { id: seedId(312), about: 'month', date: '2026-02-01', text: 'прогон: выписок не будет' }
  await put({ notes: [{ ...february, id: seedId(311), date: '2026-01-01' }, february] })

  await go('/import')
  await load({ categories: [{ name: 'Прогон: зимнее', side: 'expense' }] })
  check('загружен один справочник — вопроса о месяце нет (Р-108)', (await asked()).length === 0 && has(await screen(), 'Загружено записей: 1'))

  // ── Два отмеченных месяца в файле — два вопроса, над итогом загрузки.
  const both = statement([['2026-01-15', 701], ['2026-02-15', 702]])
  await load(both)
  const first = await asked()
  check('в файле два отмеченных месяца — вопрос по каждому', first.join(' | ') === `${JANUARY} | ${FEBRUARY}`, first.join(' | '))
  const placed = await run(`(() => {
    const top = document.querySelector('.month-ask').getBoundingClientRect().top;
    const block = document.querySelector('[aria-label="Что принесла выписка"]').getBoundingClientRect().top;
    return { top, block };
  })()`)
  check('вопрос — над «Что принесла выписка», экран прокручен к нему', placed?.top >= 0 && placed.top < 100 && placed.block > placed.top, JSON.stringify(placed))
  check('сама загрузка отметок не сняла', (await marks()) === '2026-01 2026-02', await marks())
  // Блок — о феврале: он отмечен, и числа «Отложено» у него нет (Р-111).
  const savedPart = async () =>
    flat(await run(`[...document.querySelectorAll('.brought .year-part')].find((el) => el.textContent.includes('Отложено за')).innerText`))
  const offPart = await savedPart()
  check(
    '«Отложено» за отмеченный месяц — «не учитывается», причина и записанное, без процента и красного (Р-111)',
    /^Отложено за февраль 2026 не учитывается прогон: выписок не будет записано .*расхода 702,00/.test(offPart) &&
      !offPart.includes('%') &&
      !(await run(`Boolean(document.querySelector('.brought .error'))`)),
    offPart,
  )

  const bad = []
  for (const width of [320, 360, 390, 768, 1280, 1920]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 780, deviceScaleFactor: 1, mobile: width < 1024 })
    await sleep(300)
    const found = await run(`(() => {
      const page = document.documentElement;
      const bad = [];
      if (page.scrollWidth > page.clientWidth) bad.push('прокрутка вбок');
      for (const el of document.querySelectorAll('.month-ask, .month-ask p, .month-ask .btn')) {
        const rect = el.getBoundingClientRect();
        if (rect.left < 0 || rect.right > page.clientWidth || el.scrollWidth > el.clientWidth) bad.push('вылезает: ' + el.textContent.slice(0, 30));
        if (el.matches('.btn') && rect.height < 44) bad.push('кнопка ' + rect.height + ' px');
      }
      return bad;
    })()`)
    for (const each of found ?? ['замер не прошёл']) bad.push(`${width}: ${each}`)
  }
  await send('Emulation.clearDeviceMetricsOverride')
  await sleep(300)
  check('вопрос на ширинах от 320 до 1920 — без вылета, кнопки от 44 px', bad.length === 0, bad.join('; '))

  // ── «Оставить» — и ответ с другого устройства.
  await press('Оставить', ask('Январь'))
  check('«Оставить» убрало свой вопрос, соседний и отметки на месте', (await asked()).join() === FEBRUARY && (await marks()) === '2026-01 2026-02', (await asked()).join(' | '))
  await putAside({ notes: [{ ...february, deleted: true, updatedAt: '2026-09-25T20:00:00.000Z' }] })
  await run(`new BroadcastChannel('zloty:changed').postMessage(['notes'])`)
  await sleep(700)
  check('месяц вернули на другом устройстве — вопрос исчез, ошибки нет', (await asked()).length === 0 && !(await run(`Boolean(document.querySelector('.import-result .error'))`)))
  const backPart = await savedPart()
  check('вернули — «Отложено» снова как у обычного месяца', backPart.startsWith('Отложено за февраль 2026') && !backPart.includes('не учитывается'), backPart)

  await examine(both)
  check('тот же файл второй раз — «Добавлять нечего», вопроса нет', has(await screen(), 'Добавлять нечего') && (await asked()).length === 0)

  // ── Ушли без ответа — месяц отмечен; следующая загрузка спросит снова.
  await load(statement([['2026-01-17', 703]]))
  const again = await asked()
  await go('/')
  await go('/import')
  check('ушли без ответа — вопроса нет, месяц остался отмеченным', again.join() === JANUARY && (await asked()).length === 0 && (await marks()) === '2026-01', `${again.join()} | ${await marks()}`)

  await load(statement([['2026-01-19', 704]]))
  await press('Вернуть', ask('Январь'))
  await sleep(700)
  const text = await screen()
  check(
    '«Вернуть» сняло отметку, вопрос исчез, итог загрузки на месте',
    (await asked()).length === 0 && (await marks()) === '' && has(text, 'Что принесла выписка') && has(text, 'Загружено записей: 1'),
    await marks(),
  )
}

/**
 * Сколько на счёте без выписок сейчас (Р-110): снимок «Конверта» — 1 000,
 * расход со счёта меняет строку, новый снимок её убирает; капитал и число
 * счёта при этом — от снимка. На прошлой дате строки нет.
 */
async function accountNowScenario() {
  const { open, press, input, type } = leaveTools()
  const NAME = 'Прогон: конверт'
  const ENVELOPE = seedId(321)
  const flat = (text) => String(text).replace(/\s+/g, ' ')
  const HOLDING = `[...document.querySelectorAll('ul.sub > li.line')].find((el) => el.textContent.startsWith('${NAME}'))`
  const holding = async () => flat(await run(`${HOLDING}?.innerText ?? 'счёта нет'`))
  const net = async () => flat(await run(`document.querySelector('.big')?.textContent ?? ''`))
  const spend = (number, amount, date) => ({
    id: seedId(number), kind: 'expense', accountId: ENVELOPE, money: { amount, currency: 'RUB' }, date, categoryId: FOOD,
  })

  await put({
    accounts: [{ id: ENVELOPE, order: 9, name: NAME, currency: 'RUB', kind: 'savings', cash: true }],
    balances: [{ id: seedId(322), accountId: ENVELOPE, date: '2026-09-21', amount: 100000 }],
    entries: [spend(323, 700, '2026-09-21')],
  })
  await open('/capital')
  const untouched = await holding()
  const netWas = await net()
  check('после снимка ничего не записано — строки «сейчас» нет (Р-110)', has(untouched, 'снимок 21.09.2026') && !has(untouched, 'по записям'), untouched)

  // Расход — формой, сегодняшним днём.
  await open('/entries')
  await press('Внести')
  await act(`
    const list = [...document.querySelectorAll('.form select')].find((each) => [...each.options].some((option) => option.textContent.startsWith('${NAME}')));
    set(list, [...list.options].find((option) => option.textContent.startsWith('${NAME}')).value);
    list.dispatchEvent(new Event('change', { bubbles: true }));
  `)
  await type(input('Сумма'), '60')
  await act(`[...document.querySelectorAll('.form .chip')].find((el) => el.textContent.trim() === 'Еда').click();`)
  await press('Записать')
  await sleep(900)
  await open('/capital')
  const spent = await holding()
  check(
    'расход со счёта без выписок — под ним «по записям сейчас ≈ 940», число счёта и капитал прежние',
    has(spent, 'по записям сейчас ≈ 940,00 ₽, снимок от 21.09') && has(spent, '1 000,00 ₽') && (await net()) === netWas,
    `${spent}; ${await net()}`,
  )

  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 780, deviceScaleFactor: 2, mobile: true })
  await sleep(400)
  const narrow = await run(`(() => {
    const page = document.documentElement;
    const row = ${HOLDING};
    return {
      sideways: page.scrollWidth - page.clientWidth,
      over: [row, ...row.querySelectorAll('*')].some((el) => el.scrollWidth > el.clientWidth || el.getBoundingClientRect().right > page.clientWidth),
    };
  })()`)
  await send('Emulation.clearDeviceMetricsOverride')
  await sleep(300)
  check('320 px: строка переносится, а не вылезает', narrow?.sideways === 0 && !narrow.over, JSON.stringify(narrow))

  // Новый снимок другой суммой: на счёте — вписанное, строки нет, разницу называет сверка.
  await press('Новый снимок')
  await type(`[...document.querySelectorAll('.snapshot-row')].find((el) => el.querySelector('b')?.textContent === '${NAME}').querySelector('input[inputmode="decimal"]')`, '900')
  await press('Записать снимок')
  await sleep(900)
  const counted = await holding()
  // Блок сверки появился только что и свёрнут: до второго снимка сверять было нечего.
  await act(`unfoldAll(document);`)
  await sleep(400)
  check(
    'новый снимок строку убирает: на счёте вписанная сумма, «Сверка с записями» — разница',
    has(counted, '900,00 ₽') && !has(counted, 'по записям') && has(flat(await screen()), 'разница 40,00 ₽: прошло мимо записей'),
    counted,
  )

  await act(`
    const block = [...document.querySelectorAll('.fold__btn')].find((el) => el.textContent.trim().startsWith('Все снимки')).closest('section');
    const row = [...block.querySelectorAll('li.line')].find((el) => el.textContent.includes('21.09.2026'));
    [...row.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Открыть').click();
  `)
  await sleep(500)
  const past = await holding()
  check('открыта прошлая дата — строки нет', has(past, '1 000,00 ₽') && !has(past, 'по записям'), past)
}

// ─── Начало части ──────────────────────────────────────────────────────────

/*
 * То, что прежние сценарии оставляют следующим. Части идут порознь, поэтому
 * каждая, кроме первой, кладёт это в свою базу сама — мимо экрана: через экран
 * то же самое проверяют `scenario`, `debtsScenario` и `capitalScenario`.
 * Поменялась модель или числа в них — поправить и здесь.
 */

/** Идентификатор записи по её номеру: ULID, раньше всех созданных прогоном. */
const seedId = (number) => `01JSEED${String(number).padStart(19, '0')}`
const BLUE = seedId(1)
const CASH = seedId(2)
const TABLE = seedId(3)
const GREEN = seedId(4)
const NOTEBOOK = seedId(5)
const WALLET = seedId(6)
const PLATFORM = seedId(7)
const FOOD = seedId(11)
const TRANSPORT = seedId(12)
const CASHBACK = seedId(13)
const VET = seedId(14)
const TECH = seedId(15)
const PROFILE = seedId(20)
const CONNECTION = seedId(31)
const ANYA = seedId(61)
const BORYA = seedId(62)
const LOAN = seedId(63)
/** Новее любой комнаты, заведённой прогоном: чек на Аню и Борю ложится в неё, а не в «Боря, Вера». */
const SUMMER = '01ZSEED0000000000000000065'
const COURT = seedId(66)
const BALLS = seedId(67)

/** Кладёт записи в базу «zloty»: `{ хранилище: [записи] }`. Базу к этому времени завело приложение. */
async function put(stores) {
  await putAside(stores)
  await reopen()
}

/** То же мимо открытого экрана: он об этой записи не знает, пока не перечитает базу сам. */
async function putAside(stores) {
  await run(`(async () => {
    const base = await new Promise((done, fail) => { const ask = indexedDB.open('zloty'); ask.onsuccess = () => done(ask.result); ask.onerror = () => fail(ask.error); });
    const stores = ${JSON.stringify(stores)};
    const tx = base.transaction(Object.keys(stores), 'readwrite');
    for (const [store, rows] of Object.entries(stores)) for (const row of rows) {
      tx.objectStore(store).put(store === 'settings' ? row : { updatedAt: '2026-08-31T09:00:00.000Z', ...row });
    }
    await new Promise((done, fail) => { tx.oncomplete = done; tx.onerror = () => fail(tx.error); });
    base.close();
  })()`)
}

/** После `scenario`: справочники, операции, история прежней таблицы, чек без операции. */
async function seedRecords() {
  await preparePage()
  await send('Page.navigate', { url: APP })
  const ready = await waitFor(`document.body.innerText.replace(/\\u00A0/g, ' ').toLowerCase().includes('с чего начать')`, 20_000)
  if (!ready) throw new Error('начало части: приложение не открылось на пустой базе')

  const rub = (amount) => ({ amount, currency: 'RUB' })
  const spent = (number, accountId, amount, date, categoryId, more) => ({ id: seedId(number), kind: 'expense', accountId, money: rub(amount), date, categoryId, ...more })
  const imported = (accountId, date, amount, text = '') => ({ ext: `${accountId}:${date}::${amount}:${text}:0` })
  const total = (number, accountId, amount, from, to, more) => ({ id: seedId(number), kind: 'expense', accountId, money: rub(amount), period: { from, to }, ...imported(accountId, to, amount), ...more })
  const month = TODAY.slice(0, 7)

  await put({
    settings: [
      { key: 'demoOffered', value: true },
      { key: 'welcomeDone', value: true },
    ],
    currencies: [{ id: seedId(10), order: 0, code: 'RUB', name: 'Рубль', decimals: 2 }],
    profile: [{ id: PROFILE, baseCurrency: 'RUB' }],
    accounts: [
      { id: BLUE, order: 0, name: 'Синий банк', currency: 'RUB', kind: 'savings', loadedThrough: '2026-09-20' },
      { id: CASH, order: 1, name: 'Наличные', currency: 'RUB', kind: 'savings', cash: true },
      { id: TABLE, order: 2, name: 'Старая таблица', currency: 'RUB', kind: 'savings', ledgerOnly: true },
      { id: GREEN, order: 3, name: 'Зелёный банк', currency: 'RUB', kind: 'savings', loadedThrough: '2026-09-10' },
      { id: NOTEBOOK, order: 4, name: 'Тетрадь', currency: 'RUB', kind: 'savings' },
    ],
    categories: [
      { id: FOOD, name: 'Еда', side: 'expense', order: 0 },
      { id: TRANSPORT, name: 'Транспорт', side: 'expense', order: 1 },
      { id: CASHBACK, name: 'Кэшбэк', side: 'income', order: 0 },
      { id: VET, name: 'Ветеринар', side: 'expense', order: 2 },
      { id: TECH, name: 'Техника', side: 'expense', order: 3 },
    ],
    recurring: [
      { id: CONNECTION, order: 0, name: 'Связь', categoryId: FOOD, expected: rub(60000), every: { months: 1 }, from: month, accountId: BLUE },
      { id: seedId(32), order: 1, name: 'Подписка', categoryId: FOOD, expected: rub(30000), every: { months: 1 }, from: month, accountId: BLUE, deleted: true },
    ],
    entries: [
      spent(101, BLUE, 60000, TODAY, FOOD, { recurringId: CONNECTION, for: month }),
      spent(102, BLUE, 50000, TODAY, FOOD),
      // Две записи выписки `FILE`: по ключу `ext` она узнаёт их и второй раз не грузит.
      spent(103, BLUE, 12050, '2026-09-18', TRANSPORT, { bankText: 'МЕТРО 120.50', ...imported(BLUE, '2026-09-18', 12050, 'метро 120.50') }),
      { id: seedId(104), kind: 'income', accountId: BLUE, money: rub(3000), date: '2026-09-18', categoryId: CASHBACK, bankText: 'КЭШБЭК', ...imported(BLUE, '2026-09-18', 3000, 'кэшбэк') },
      spent(105, BLUE, 4000, '2026-09-19', TRANSPORT, { bankText: 'ТРОЛЛЕЙБУС 40.00', ...imported(BLUE, '2026-09-19', 4000, 'троллейбус 40.00') }),
      { id: seedId(106), kind: 'transfer', accountId: CASH, money: rub(500000), date: '2026-09-20', toAccountId: BLUE, bankText: 'ВНЕСЕНИЕ НАЛИЧНЫХ', ...imported(CASH, '2026-09-20', 500000, 'внесение наличных') },
      total(107, TABLE, 2000000, '2026-07-01', '2026-07-31', { note: 'Обычные траты таблицы' }),
      total(108, TABLE, 500000, '2026-07-01', '2026-07-31', { note: 'Особые траты таблицы', special: true }),
      total(109, TABLE, 4155900, '2026-08-01', '2026-09-01', { note: 'Край периода' }),
      { id: seedId(110), kind: 'income', accountId: BLUE, money: rub(10000000), date: TODAY, categoryId: CASHBACK },
      spent(111, GREEN, 30000, '2026-09-10', FOOD, imported(GREEN, '2026-09-10', 30000)),
      spent(112, GREEN, 20000, '2026-09-08', VET, imported(GREEN, '2026-09-08', 20000)),
      total(113, NOTEBOOK, 100000, '2026-08-05', '2026-09-03'),
      spent(114, BLUE, 100000, '2026-03-08', FOOD, imported(BLUE, '2026-03-08', 100000)),
      spent(115, BLUE, 100000, '2026-04-08', FOOD, imported(BLUE, '2026-04-08', 100000)),
      spent(116, BLUE, 100000, '2026-05-08', FOOD, imported(BLUE, '2026-05-08', 100000)),
      spent(117, BLUE, 2000000, '2026-03-20', TECH, imported(BLUE, '2026-03-20', 2000000)),
      { id: seedId(118), kind: 'income', accountId: BLUE, money: rub(5000), date: '2026-05-14', categoryId: CASHBACK, ...imported(BLUE, '2026-05-14', 5000) },
    ],
    specials: [{ id: seedId(40), from: '2026-09-18', to: '2026-09-18', title: 'Прогон: поездка', deleted: true }],
    goodsCategories: [
      { id: 'goods-молочное-и-яйца', name: 'Молочное и яйца', order: 2 },
      { id: 'goods-хлеб-и-выпечка', name: 'Хлеб и выпечка', order: 3 },
    ],
    receipts: [
      {
        id: seedId(50), date: '2026-09-18', time: '19:05', shop: 'Магазин у дома', accountId: CASH, total: rub(16000),
        lines: [
          { text: 'МОЛОКО', qty: 1, unit: 'pcs', sum: 10000, goodsCategoryId: 'goods-молочное-и-яйца' },
          { text: 'БАТОН', qty: 1, unit: 'pcs', sum: 5000, goodsCategoryId: 'goods-хлеб-и-выпечка' },
        ],
        ext: `${CASH}:2026-09-18:19:05:16000:магазин у дома`,
      },
    ],
  })
}

/** После `debtsScenario`: Аня — «я», долг Бори с возвратом, комната «Лето» с тратой, связанной с операцией. */
async function seedDebts() {
  const both = [ANYA, BORYA]
  await put({
    people: [
      { id: ANYA, name: 'Аня', self: true },
      { id: BORYA, name: 'Боря', starred: true },
    ],
    loans: [
      { id: LOAN, personId: BORYA, direction: 'lent', money: { amount: 500000, currency: 'RUB' }, date: TODAY },
      { id: seedId(64), personId: BORYA, direction: 'lent', money: { amount: 10000, currency: 'RUB' }, date: TODAY, note: 'прогон: долг на удаление', deleted: true },
    ],
    repayments: [{ id: seedId(71), loanId: LOAN, money: { amount: 200000, currency: 'RUB' }, date: TODAY }],
    rooms: [
      { id: SUMMER, name: 'Лето', currency: 'RUB', personIds: both },
      { id: seedId(72), name: 'Дача', currency: 'RUB', personIds: both, closed: true, deleted: true },
    ],
    roomEvents: [{ id: COURT, roomId: SUMMER, name: 'Корт', date: TODAY, personIds: both }],
    roomSpends: [
      { id: BALLS, eventId: COURT, date: TODAY, title: 'Мячи', payerId: ANYA, amount: 100000, split: both.map((personId) => ({ personId })) },
      { id: seedId(73), eventId: COURT, date: TODAY, title: 'Пицца', payerId: ANYA, amount: 90000, split: [{ personId: ANYA, weight: 2 }, { personId: BORYA }], deleted: true },
    ],
    roomTransfers: [{ id: seedId(74), roomId: SUMMER, date: TODAY, fromId: BORYA, toId: ANYA, amount: 50000 }],
    entries: [{ id: seedId(119), kind: 'expense', accountId: BLUE, money: { amount: 100000, currency: 'RUB' }, date: TODAY, categoryId: FOOD, refs: [BALLS] }],
  })
}

/** После `incomeScenario` и `capitalScenario`: ещё две регулярные, снимки, курсы и вторая валюта; товарная категория — от чеков. */
async function seedCapital() {
  const balance = (number, accountId, date, amount, more) => ({ id: seedId(number), accountId, date, amount, ...more })
  const rate = (number, date, from, to, value, source) => ({ id: seedId(number), date, from, to, rate: value, source })
  await put({
    settings: [
      { key: 'syncEnabled', value: false },
      // Закрытые комнаты раскрыты: `splitScenario` ищет свою двумя проходами, а вложены они глубже.
      { key: 'folds', value: Object.fromEntries(['', `:${TODAY.slice(0, 4)}`, `:${TODAY.slice(0, 7)}`].map((each) => [`debts:rooms:closed${each}`, false])) },
    ],
    currencies: [
      { id: seedId(21), order: 1, code: 'USD', name: 'Доллар', decimals: 2 },
      { id: seedId(22), order: 2, code: 'BTC', name: 'Биткойн', decimals: 8, unit: { name: 'mBTC', factor: 100000 } },
    ],
    profile: [{ id: PROFILE, baseCurrency: 'RUB', showCurrency: 'USD' }],
    accounts: [
      { id: WALLET, order: 5, name: 'Кошелёк', currency: 'BTC', kind: 'savings' },
      { id: PLATFORM, order: 6, name: 'Площадка', currency: 'USD', kind: 'investment' },
    ],
    recurring: [
      { id: seedId(33), order: 1, name: 'Стипендия', categoryId: CASHBACK, expected: { amount: 2500000, currency: 'RUB' }, every: { months: 1 }, from: TODAY.slice(0, 7), accountId: BLUE },
      { id: seedId(34), order: 2, name: 'Страховка', categoryId: FOOD, expected: { amount: 1200000, currency: 'RUB' }, every: { months: 12 }, from: TODAY.slice(0, 7), accountId: BLUE },
    ],
    entries: [{ id: seedId(120), kind: 'expense', accountId: BLUE, money: { amount: 250000, currency: 'RUB' }, date: TODAY, categoryId: FOOD }],
    rates: [
      rate(81, '2026-09-01', 'USD', 'RUB', 90, 'import'),
      rate(82, '2026-09-01', 'BTC', 'USD', 50000, 'import'),
      rate(83, '2026-09-21', 'USD', 'RUB', 80, 'currency-api'),
      rate(84, '2026-09-21', 'BTC', 'RUB', 5000000, 'currency-api'),
      rate(85, TODAY, 'BTC', 'RUB', 6000000, 'manual'),
    ],
    balances: [
      balance(91, BLUE, '2026-09-01', 1200000, { part: 'на счёте' }),
      balance(92, BLUE, '2026-09-01', -500000, { part: 'кредитка' }),
      balance(93, WALLET, '2026-09-01', 1000000),
      balance(94, PLATFORM, '2026-09-01', 10000),
      balance(95, BLUE, TODAY, 1200000, { part: 'на счёте' }),
      balance(96, BLUE, TODAY, -500000, { part: 'кредитка' }),
      balance(97, WALLET, TODAY, 1000000),
      balance(98, PLATFORM, TODAY, 11000),
      balance(99, PLATFORM, TODAY, 0, { deleted: true }),
    ],
    goodsCategories: [{ id: 'goods-прочее', name: 'Прочее', order: 14 }],
    notes: [
      { id: seedId(41), about: 'capital', date: '2026-09-01', text: 'прогон: заметка из файла' },
      { id: seedId(42), about: 'capital', date: TODAY, text: 'прогон: заметка руками' },
    ],
  })
}

// ─── Прогон ────────────────────────────────────────────────────────────────

/**
 * Части прогона: идут разом, у каждой свой браузер и пустая база, внутри —
 * шаги подряд. Каждый `…Scenario` — ровно в одной части, забытый роняет прогон.
 *
 * Новый сценарий — в конец той части, чьи данные ему нужны; своих данных
 * не ждёт — в самую короткую (время частей — в конце вывода). Сценарии
 * одной части видят записи друг друга, разных — нет.
 */
const PARTS = {
  // Пустая база: справочники → операции → импорт → «Месяц»; каждый шаг ждёт прежний.
  start: [scenario, deletedScenario],
  capital: [seedRecords, incomeScenario, seedDebts, capitalScenario, helpScenario, untouchedCapitalScenario],
  // «О приложении» в «Настройках» считает людей и комнаты из «Долгов».
  debts: [seedRecords, debtsScenario, settingsScenario],
  split: [seedRecords, seedDebts, seedCapital, splitScenario],
  // «Поездка» считает чеки, которые ждут после «Корзины»; сверке счёта нужны её наличные,
  // «Что принесла выписка» помнит получателя из «Разобрать».
  trip: [seedRecords, seedDebts, seedCapital, basketScenario, goodsScenario, tripScenario, accountCheckScenario, sortOutScenario, yearScenario, broughtScenario],
  leave: [seedRecords, seedDebts, leaveScenario, oddTotalScenario, receiptScreenScenario, foreignReceiptScenario],
  leaveBooks: [seedRecords, seedDebts, seedCapital, leaveBooksScenario, untouchedBooksScenario],
  quick: [seedRecords, quickEntryScenario, monthOffScenario, offImportScenario, accountNowScenario],
  tabs: [seedRecords, seedDebts, twoTabsScenario],
  // Сосед из «Рядом» лежит в базе и при демо; без сети — последним.
  demo: [seedRecords, seedDebts, seedCapital, receiptsScenario, whatsNewScenario, nearbyScenario, demoScenario, offlineScenario],
}

// Собираем сами, а не полагаемся на dist от прошлого раза: прогон, который
// молча проверяет вчерашнюю сборку, показывает зелёное на сломанном коде.
const steps = await splitRun(import.meta.url, PARTS, () => build({ root: ROOT, logLevel: 'warn' }))

let server
let browser
let profile

process.on('exit', () => browser?.kill())

try {
  server = await startServer()
  profile = mkdtempSync(join(tmpdir(), 'smoke-'))
  browser = spawn(
    findBrowser(),
    [
      '--headless=new',
      '--remote-debugging-port=0',
      // Пустой временный профиль: своей базы у прогона нет и быть не должно.
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--disable-gpu',
      'about:blank',
    ],
    { stdio: 'ignore' },
  )

  await connect(await pageSocket())
  await runSteps(steps, checks)
} catch (failure) {
  problems.push(failure instanceof Error ? failure.message : String(failure))
} finally {
  socket?.close()
  browser?.kill()
  await server?.close()
}

// Браузер отпускает профиль не мгновенно, и на Windows удаление сразу
// после kill падает с EPERM. Не удалось — останется во временных.
await sleep(500)
if (profile) {
  try {
    rmSync(profile, { recursive: true, force: true })
  } catch {
    // Уберётся с временными файлами.
  }
}

const failed = checks.filter((each) => !each.passed)

for (const each of checks) {
  console.log(`${each.passed ? '  ok' : 'НЕТ '} ${each.what}${each.seen ? ` — ${each.seen}` : ''}`)
}

if (problems.length > 0) {
  console.log('\nБраузер сообщил об ошибках:')
  for (const problem of problems) console.log(`  ${problem}`)
}

const bad = failed.length > 0 || problems.length > 0
console.log(
  bad
    ? `\nЧасть не прошла: проверок ${checks.length}, не сошлось ${failed.length}, ошибок ${problems.length}`
    : `\nЧасть прошла: ${checks.length} проверок, ошибок нет`,
)

await reportPart(checks, problems)
process.exit(bad ? 1 : 0)
