/**
 * Снимки всех экранов на демо-данных и замер вёрстки.
 *
 * Отвечает на два вопроса: как выглядит каждый экран на телефоне и на
 * компьютере — картинками в `shots/` — и где вёрстка вылезла за край.
 * Работу приложения проверяет прогон (`smoke.mjs`), не этот сценарий.
 *
 * Данные — демо приложения (Я-44 «FamilyCore»), а чего в демо нет — импорта, —
 * выдуманный файл в пустой базе того же профиля (`own`): браузер запускается
 * с пустым временным профилем, токена нет, запрос за пределы просмотра —
 * ошибка. Часы страницы закреплены: два запуска дают одни и те же экраны.
 *
 * Запуск: `npm run shots` — все экраны; `npm run shots -- month` — только те,
 * чьё имя начинается с этого слова. Собирает сам. Код 1 — новое нарушение
 * вёрстки (нет в `KNOWN`), ошибка в консоли или экран не открылся.
 *
 * Обвязка — своя короткая копия из `smoke.mjs`: без Playwright, протокол
 * отладки поверх WebSocket из Node 22+.
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, preview } from 'vite'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = join(ROOT, 'shots')

/** Свой порт отладки: у прогона — 9333, оба могут идти рядом. */
const DEBUG_PORT = 9334

/** «Сегодня» снимков — тот же день, что у прогона (Р-52): демо собирается от него. */
const TODAY = '2026-09-25'

/** Ширины замера — общие правила вёрстки, п. 10 (Ш-172 Штаба). */
const WIDTHS = [320, 360, 390, 768, 1280, 1920]

/** С какой ширины окно — компьютер, а не телефон или планшет. */
const DESKTOP_FROM = 1024

/** Что снимается в каждом виде: телефон — оба вида, компьютер — как открылся. */
const SHOT_WIDTHS = { open: [360, 1280], unfolded: [360] }

const VIEW_NAMES = { open: 'как открылся', unfolded: 'всё раскрыто' }

/** Блок «Корзина» на странице — выражением. */
const BASKET = `[...document.querySelectorAll('.fold__btn')].find((el) => el.textContent.trim() === 'Корзина')?.closest('section')`

/** Что форма снимка сказала, закрываясь, — выражением. */
const KEPT_NOTE = `[...document.querySelectorAll('p.note')].find((el) => el.textContent.includes('оставлено записанное'))`

/** Сворачиваемый раздел с таким заголовком — выражением: в заголовке рядом стоит и итог. */
function foldOf(title) {
  return `[...document.querySelectorAll('.fold__btn')].find((el) => el.textContent.trim().startsWith('${title}'))?.closest('section')`
}

/** Блок «Месяца» с таким заголовком — выражением. */
function blockOf(title) {
  return `[...document.querySelectorAll('.block')].find((el) => el.querySelector('h2')?.textContent === '${title}')`
}

/**
 * Экраны: имя (оно же начало имени файла), адрес и заголовок, по которому
 * видно, что открылся он, а не «Месяц» вместо незнакомого адреса.
 * `prepare` — что нажать после открытия, в обоих видах. `crop` — блок,
 * который попадает на снимок вместо всей страницы. `widths` — свои ширины
 * снимка вместо общих телефонных. `window` — снять окно, а не всю страницу:
 * видно, что стоит на экране без прокрутки. `own` — снять до входа в демо,
 * в своей базе: в демо импорта нет.
 */
const SCREENS = [
  // В сентябре демо — трата, за которую платил другой (Р-74): видна в основании расхода.
  { name: 'month', path: '/', title: 'Месяц', widths: [320, 360, 390] },
  // «Можно тратить до конца месяца» (Р-84): доход записан, цель — 20%, выписок в демо нет.
  { name: 'monthspend', path: '/', title: 'Месяц', crop: foldOf('Можно тратить до конца месяца'), widths: [320, 360, 390] },
  // «Год в деньгах» (Р-86) раскрыт: в демо четыре месяца с записями, снимки, траты комнат в обе стороны.
  { name: 'year', path: '/', title: 'Месяц', prepare: () => openFold('Год в деньгах'), crop: foldOf('Год в деньгах'), widths: [320, 390] },
  // Обычно к этому дню — по датам прошлых месяцев (Р-76): сравнение с основанием и отклонения по категориям.
  { name: 'monthusual', path: '/', title: 'Месяц', crop: blockOf('Обычный месяц'), widths: [320, 360, 390] },
  { name: 'monthover', path: '/', title: 'Месяц', crop: blockOf('Вышло за обычное'), widths: [320, 360, 390] },
  // «Корзина» прошлого месяца: среди чеков — разделённый (Р-70). Снимок — только блок, замер — весь экран.
  { name: 'basket', path: '/', title: 'Месяц', prepare: openBasket, crop: BASKET },
  { name: 'entries', path: '/entries', title: 'Операции', prepare: openReceipt, widths: [320, 360, 390] },
  // Деление чека (Р-68): правка разделённого чека кафе и новое деление, где выбирают комнату.
  { name: 'split', path: '/entries', title: 'Операции', prepare: openSplit },
  { name: 'newsplit', path: '/entries', title: 'Операции', prepare: openNewSplit },
  // Операция разделённого чека (Р-69): пояснение вместо выбора связи и предупреждение при удалении его траты.
  { name: 'linkedcheck', path: '/entries', title: 'Операции', prepare: openReceiptLink },
  // Удаление операции с чеком: строка, где чек останется, и кнопки. Снимок — только операция.
  { name: 'dropentry', path: '/entries', title: 'Операции', prepare: openDropEntry, crop: `[...document.querySelectorAll('li.line')].find((el) => el.textContent.includes('чек · Васильки'))` },
  // «Связать» с тратой, которую уже оплатила другая операция (Р-72): пояснение под списком. Снимок — только операция.
  { name: 'takenspend', path: '/entries', title: 'Операции', prepare: openTakenSpend, crop: `document.querySelector('li.line .form').closest('li.line')` },
  { name: 'dropspend', path: '/entries', title: 'Операции', prepare: openDropSpend },
  { name: 'debts', path: '/debts', title: 'Долги' },
  // Адрес и название комнаты — со ссылки на «Долгах»: id у демо каждый раз свой.
  { name: 'room', from: '/debts', link: 'a[href*="#/debts/"]', widths: [320, 360, 390] },
  // «Вернули» у разового долга: поле суммы в ряду с кнопками. Не записывается.
  { name: 'loanpay', path: '/debts', title: 'Долги', prepare: openLoanPay, crop: `document.querySelector('.line > .row input').closest('li.line')`, widths: [320, 390] },
  { name: 'capital', path: '/capital', title: 'Капитал' },
  { name: 'snapshot', path: '/capital', title: 'Капитал', prepare: openSnapshot, crop: `document.querySelector('.form')`, widths: [320, 390] },
  // Стёртые суммы (Р-78): «Как было» и «Ноль» под каждым полем и отказ со счетами. Не записывается.
  { name: 'snapshoterased', path: '/capital', title: 'Капитал', prepare: openErased, crop: `document.querySelector('.form')`, widths: [320, 390] },
  // Часть с нулём (Р-94): «Убрать часть» под её полем. Не записывается.
  { name: 'droppart', path: '/capital', title: 'Капитал', prepare: openDropPart, crop: `document.querySelector('.snapshot-row')`, widths: [320, 390] },
  // «Все снимки» (Р-99): у неоткрытого — «Открыть» и нажатое «Удалить». Не удаляется.
  { name: 'dropsnapshot', path: '/capital', title: 'Капитал', prepare: openDropSnapshot, crop: foldOf('Все снимки'), widths: [320, 390] },
  // Опечатка в годе (Р-99): вопрос вместо кнопок формы — у снимка и у операции. Не записывается.
  { name: 'oddsnapshot', path: '/capital', title: 'Капитал', prepare: () => openOddDate('Новый снимок', 'Записать снимок'), crop: `document.querySelector('.form')`, widths: [320, 390] },
  { name: 'oddentry', path: '/entries', title: 'Операции', prepare: () => openOddDate('Внести', 'Записать'), crop: `document.querySelector('.form')`, widths: [320, 390] },
  // То же у итога за период (Р-101): вопрос о его конце. Не записывается.
  { name: 'oddtotal', path: '/entries', title: 'Операции', prepare: openOddTotal, crop: `document.querySelector('.form')`, widths: [320, 390] },
  // «Сверка с записями» (Р-79): у наличных разница и «Записать расходом», банк сходится, у брокерского записей нет.
  { name: 'checks', path: '/capital', title: 'Капитал', prepare: () => openFold('Сверка с записями'), crop: foldOf('Сверка с записями'), widths: [320, 390] },
  // Перевод между валютами: «Сколько пришло» (Р-79). Не записывается.
  { name: 'toamount', path: '/entries', title: 'Операции', prepare: openToAmount, crop: `document.querySelector('.form')`, widths: [320, 390] },
  // «Назад» поверх набранной операции (Р-97): окно вопроса. Не записывается.
  { name: 'leave', path: '/entries', title: 'Операции', prepare: openLeave, crop: `document.querySelector('dialog.leave')`, widths: [320, 390] },
  // «Разобрать» (Р-81): два получателя в «Прочем», у аптеки категория уже подсказана. Не записывается.
  { name: 'sortout', path: '/entries', title: 'Операции', prepare: openSortOut, crop: foldOf('Разобрать'), widths: [320, 390] },
  // «Это мой счёт» с долларовым счётом: до записи сказано, какой суммы не хватает. Не записывается.
  { name: 'ownforeign', path: '/entries', title: 'Операции', prepare: openOwnForeign, crop: foldOf('Разобрать'), widths: [320, 390] },
  // «Нашёл сам» (Р-82): «Связь» подорожала, «Звукотека» похожа на подписку. Второй — занятое название: отказ.
  { name: 'found', path: '/entries', title: 'Операции', prepare: () => openFold('Нашёл сам'), crop: foldOf('Нашёл сам'), widths: [320, 390] },
  { name: 'foundtaken', path: '/entries', title: 'Операции', prepare: openFoundTaken, crop: foldOf('Нашёл сам'), widths: [320, 390] },
  { name: 'import', path: '/import', title: 'Загрузить выписку' },
  // Загрузка в два неучтённых месяца (Р-108): вопрос по каждому — над «Что принесла выписка».
  { name: 'offask', path: '/import', title: 'Загрузить выписку', prepare: openOffAsk, crop: `document.querySelector('.import-result')`, own: true, widths: [320, 390] },
  // «Чек» (Р-104): в демо вместо поля — «В демо импорта нет». Рядом — кнопки «Месяца» и форма, открытая по «Внести трату».
  { name: 'enterrow', path: '/', title: 'Месяц', crop: `document.querySelector('.enter-row')`, widths: [320, 390] },
  { name: 'receipts', path: '/receipts', title: 'Чек', widths: [320, 360, 390] },
  { name: 'quickadd', path: '/entries?add=1', title: 'Операции', crop: `document.querySelector('.form')`, widths: [320, 360, 390] },
  // Она же, как на телефоне: окном, а не всей высотой — «Записать» над панелью вкладок (Р-106).
  { name: 'quickphone', path: '/entries?add=1', title: 'Операции', window: true, widths: [320, 360, 390] },
  // Недавние (Р-106): после двух трат — строки «кофе · …», тап по одной, раскрытое «Ещё».
  { name: 'quickrecent', path: '/entries', title: 'Операции', prepare: openRecent, crop: `document.querySelector('.form')`, writes: true, widths: [320, 360, 390] },
  { name: 'books', path: '/books', title: 'Счета и категории' },
  { name: 'settings', path: '/settings', title: 'Настройки' },
  // «Напоминания» (Р-77). В демо звонка нет, а браузер без окна уведомлений не даёт: видно, о чём и когда зовёт.
  { name: 'reminders', path: '/settings', title: 'Настройки', prepare: () => openFold('Напоминания'), crop: foldOf('Напоминания'), widths: [320, 390] },
  { name: 'help', path: '/help', title: 'Справка' },
  { name: 'ai', path: '/ai', title: 'Спросить ИИ' },
  // «Выписок не будет» (Р-73): форма счёта с пометкой и предложение чекам, которые уже ждали.
  { name: 'nostatements', path: '/books', title: 'Счета и категории', prepare: openNoStatements, crop: `document.querySelector('.form')`, widths: [320, 390] },
  { name: 'waitingoffer', path: '/books', title: 'Счета и категории', prepare: openWaitingOffer, crop: `document.querySelector('.form')`, writes: true, widths: [320, 390] },
  // «Недавно удалённое» (Я-54 «FamilyCore») с удалённой операцией «Васильков».
  { name: 'deleted', path: '/settings', title: 'Настройки', prepare: openDeleted, crop: foldOf('Недавно удалённое'), writes: true, widths: [320, 390] },
  // Чек, за который платил друг (Р-71): форма с «Кто платил» и чек у траты в комнате. Меняют
  // демо-записи — `writes`: снимаются последними, чтобы остальные экраны остались прежними.
  { name: 'friendform', path: '/entries', title: 'Операции', prepare: openFriendForm, crop: `document.querySelector('.split-form')`, writes: true, widths: [320, 390] },
  { name: 'friendcheck', path: '/entries', title: 'Операции', prepare: openFriendCheck, crop: `[...document.querySelectorAll('li.line')].find((el) => el.textContent.startsWith('ИП Лютикова'))`, writes: true, widths: [320, 390] },
  // Итоги за период: в форме — итог дохода с архивного счёта, в списке у второго — первое нажатие «Удалить».
  { name: 'entriestotal', path: '/entries', title: 'Операции', prepare: openTotal, writes: true, widths: [320, 390] },
  // Траты в валюте без курса (Р-73): «Подтянуть курсы» под «В итог не вошло». Снимок — блок «Из чего это вышло».
  { name: 'tripmonth', path: '/', title: 'Месяц', prepare: openTrip, crop: `[...document.querySelectorAll('.block')].find((el) => el.querySelector('h2')?.textContent === 'Из чего это вышло')`, writes: true, widths: [320, 390] },
  // Аптека отнесена — строка с «Вернуть»; «Это мой счёт» у второй группы; ниже — операция без получателя
  // и перевод без второго счёта: обе внесены руками.
  { name: 'sortdone', path: '/entries', title: 'Операции', prepare: openSorted, crop: foldOf('Разобрать'), writes: true, widths: [320, 390] },
  // Перевод другу (Р-75): операция, похожая на него, на «Месяце»; удаление траты друга и закрытой комнаты
  // с такой тратой и связанным переводом.
  { name: 'monthlink', path: '/', title: 'Месяц', prepare: openTransferHint, crop: `[...document.querySelectorAll('.block')].find((el) => el.querySelector('h2')?.textContent === 'Из чего это вышло')`, writes: true, widths: [320, 390] },
  { name: 'roomdropspend', path: '/debts', title: 'Долги', prepare: openDropFriendSpend, crop: `[...document.querySelectorAll('li.line')].find((el) => el.textContent.trim().startsWith('Аренда беседки'))`, writes: true, widths: [320, 390] },
  { name: 'roomclosed', path: '/debts', title: 'Долги', prepare: openKeptRoom, crop: `[...document.querySelectorAll('.fold__btn')].find((el) => el.textContent.trim() === 'Удаление').closest('section')`, writes: true, widths: [320, 390] },
  // «Можно тратить» со всеми строками (Р-84): ждут доход и два платежа, один доход не прибавлен — мог уже прийти.
  { name: 'spendwait', path: '/', title: 'Месяц', prepare: openSpendWait, crop: foldOf('Можно тратить до конца месяца'), writes: true, widths: [320, 360, 390] },
  // Погашенная кредитка (Р-83): прошлый снимок — ноль, поле — снова «Отложенный платёж», вписан новый долг.
  { name: 'paidcard', path: '/capital', title: 'Капитал', prepare: openPaidCard, crop: `document.querySelector('.snapshot-row')`, writes: true, widths: [320, 390] },
  // Сверка в форме (Р-88): наличные вписаны — ответ с разницей; у брокерского перевод без «Сколько пришло» — текстом.
  { name: 'typedsnapshot', path: '/capital', title: 'Капитал', prepare: openTypedSnapshot, crop: `document.querySelector('.form')`, writes: true, widths: [320, 390] },
  // Снимок наличных появился, пока форма была открыта (Р-100): вместо формы — у каких счетов оставлено записанное.
  { name: 'keptsnapshot', path: '/capital', title: 'Капитал', prepare: openKeptSnapshot, crop: KEPT_NOTE, writes: true, widths: [320, 390] },
  // Регулярные в валюте (Р-89): одна оплачена долларами, другая — рублями; годовая — долей в нужном доходе.
  { name: 'paidforeign', path: '/entries', title: 'Операции', prepare: openPaidForeign, crop: foldOf('Регулярные'), writes: true, widths: [320, 390] },
  { name: 'needforeign', path: '/', title: 'Месяц', prepare: openNeedForeign, crop: blockOf('Какой доход мне нужен'), writes: true, widths: [320, 390] },
  // Месяц записан итогом, а платил друг (Р-90): «записан периодом», доля отдельно; столбик из одной доли
  // назван под графиком; «Можно тратить» называет дни, записанные итогом.
  { name: 'sharemonth', path: '/', title: 'Месяц', prepare: openShareMonth, crop: blockOf('Из чего это вышло'), writes: true, widths: [320, 390] },
  { name: 'sharebars', path: '/', title: 'Месяц', prepare: makeShareMonth, crop: blockOf('Расход по месяцам'), writes: true, widths: [320, 390] },
  { name: 'sharespend', path: '/', title: 'Месяц', prepare: makeShareMonth, crop: foldOf('Можно тратить до конца месяца'), writes: true, widths: [320, 390] },
  // Запись изменили или удалили в другом окне, пока форма открыта (Р-102): ответ формы и имени в строке списка.
  { name: 'editover', path: '/entries', title: 'Операции', prepare: () => openEdited(false), crop: `document.querySelector('.form')`, writes: true, widths: [320, 390] },
  { name: 'editgone', path: '/entries', title: 'Операции', prepare: () => openEdited(true), crop: `document.querySelector('.form')`, writes: true, widths: [320, 390] },
  { name: 'renamegone', path: '/books', title: 'Счета и категории', prepare: openRenameGone, crop: `document.querySelector('.line__note').closest('li')`, writes: true, widths: [320, 390] },
  // Месяц «не учитываю» (Р-107): форма с причиной, отмеченный месяц целиком и он же с длинной причиной, «Регулярные».
  { name: 'offform', path: '/', title: 'Месяц', prepare: openOffForm, crop: blockOf('Отложено'), writes: true, widths: [320, 390] },
  { name: 'offmonth', path: '/', title: 'Месяц', prepare: () => markOff('выписок не будет'), writes: true, widths: [320, 390] },
  { name: 'offlong', path: '/', title: 'Месяц', prepare: () => markOff(OFF_LONG), crop: `document.querySelector('.month-off')`, writes: true, widths: [320, 390] },
  { name: 'offrecurring', path: '/entries', title: 'Операции', prepare: openOffRecurring, crop: foldOf('Регулярные'), writes: true, widths: [320, 390] },
  // Закрытую комнату держат разделённый чек кафе и доля в «Ужине», за который платил Боря (Р-101):
  // чек назван, совета «Снять деление» нет.
  { name: 'keptcheck', path: '/debts', title: 'Долги', prepare: openKeptCheck, crop: `[...document.querySelectorAll('.fold__btn')].find((el) => el.textContent.trim() === 'Удаление').closest('section')`, writes: true, widths: [320, 390] },
  // Прошлый месяц не учитывается (Р-109): чего нет в обычном месяце, росте и году, приглушённый столбик и слова под графиком.
  { name: 'skipusual', path: '/', title: 'Месяц', prepare: skipPast, crop: blockOf('Обычный месяц'), writes: true, widths: [320, 390] },
  { name: 'skipgrowth', path: '/', title: 'Месяц', prepare: skipPast, crop: blockOf('Рост обычного месяца'), writes: true, widths: [320, 390] },
  { name: 'skipbars', path: '/', title: 'Месяц', prepare: skipPast, crop: blockOf('Расход по месяцам'), writes: true, widths: [320, 390] },
  { name: 'skipyear', path: '/', title: 'Месяц', prepare: () => skipPast('Год в деньгах'), crop: foldOf('Год в деньгах'), writes: true, widths: [320, 390] },
  // Сколько на счёте без выписок сейчас (Р-110): сегодняшнего снимка нет, траты наличными после прошлого есть.
  // Последним: снимок дня удаляется насовсем.
  { name: 'accountnow', path: '/capital', title: 'Капитал', prepare: openAccountNow, crop: blockOf('Из чего сложился'), writes: true, widths: [320, 360, 390] },
]

/**
 * Нарушения, которые уже есть: их разбирает аудит, а не этот сценарий.
 * Сверяются экран, ширина, вид нарушения и текст элемента — как в выводе.
 * Исправленное отсюда убирают: сценарий назовёт лишние строки сам.
 *
 * Строка: `{ screen: 'month', widths: [320, 360], what: 'за краем окна', text: '…' }`.
 * Сейчас пусто: подписи столбцов больше не вылезают.
 */
const KNOWN = [].flatMap(({ widths, ...each }) => widths.map((width) => ({ ...each, width })))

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

/** Часы страницы — с полудня `TODAY` и дальше идут как обычно (как в прогоне). */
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

/**
 * Следующий экран открывается поверх набранного нарочно: приложение попросило
 * бы браузер переспросить (Р-97), а без человека за экраном тот пишет ошибку.
 * Слушатель встаёт раньше приложения; сам вопрос проверяет прогон.
 */
const DROP_TYPED = `addEventListener('beforeunload', (event) => event.stopImmediatePropagation(), true);`

// ─── Браузер ───────────────────────────────────────────────────────────────

/** Ошибки браузера и сценария. Любая — код 1. */
const problems = []

/** Адрес собранного приложения. Заполняется, когда поднимется сервер. */
let APP = ''

/**
 * Время сборки тоже закреплено: «О приложении» показывает его, и снимок
 * «Настроек» иначе менялся бы с каждым запуском.
 */
async function startServer() {
  const define = { __BUILD_TIME__: JSON.stringify(`${TODAY}T09:00:00.000Z`) }
  await build({ root: ROOT, logLevel: 'warn', define })
  const started = await preview({ root: ROOT })
  const url = started.resolvedUrls?.local?.[0]
  if (!url) {
    await started.close()
    throw new Error('Сервер просмотра не назвал адрес')
  }
  APP = url
  return started
}

function startBrowser(dir) {
  const found = BROWSERS.find((path) => path && existsSync(path))
  if (!found) throw new Error('Браузер на Chromium не найден. Укажите путь в переменной CHROME_PATH.')
  return spawn(
    found,
    [
      '--headless=new',
      `--remote-debugging-port=${DEBUG_PORT}`,
      `--user-data-dir=${dir}`,
      '--no-first-run',
      '--disable-gpu',
      'about:blank',
    ],
    { stdio: 'ignore' },
  )
}

async function pageSocket() {
  for (let i = 0; i < 40; i++) {
    try {
      const tabs = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`).then((r) => r.json())
      const page = tabs.find((tab) => tab.type === 'page')
      if (page) return page.webSocketDebuggerUrl
    } catch {
      // Браузер ещё не открыл порт.
    }
    await sleep(250)
  }
  throw new Error('Браузер не отдал порт отладки')
}

let socket
let seq = 0
const waiting = new Map()

function connect(url) {
  socket = new WebSocket(url)
  socket.onmessage = (event) => {
    const { id, method, params, result, error } = JSON.parse(event.data)
    if (id !== undefined) {
      const { done, fail } = waiting.get(id)
      waiting.delete(id)
      if (error) fail(new Error(`протокол: ${error.message}`))
      else done(result)
      return
    }
    if (method === 'Runtime.exceptionThrown') {
      problems.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text)
    }
    if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
      problems.push(params.args.map((arg) => arg.value ?? arg.description).join(' '))
    }
    if (method === 'Log.entryAdded' && params.entry.level === 'error') {
      problems.push(`${params.entry.text} ${params.entry.url ?? ''}`.trim())
    }
    if (method === 'Network.requestWillBeSent') {
      const asked = new URL(params.request.url)
      if (asked.protocol.startsWith('http') && asked.origin !== new URL(APP).origin) {
        problems.push(`запрос наружу: ${asked.origin}${asked.pathname}`)
      }
    }
  }
  return new Promise((done, fail) => {
    socket.onopen = done
    socket.onerror = () => fail(new Error('Браузер не принял соединение'))
    // Браузер закрылся посреди работы: без этого сценарий ждал бы вечно.
    socket.onclose = () => {
      for (const each of waiting.values()) each.fail(new Error('Браузер закрыл соединение'))
      waiting.clear()
    }
  })
}

function send(method, params = {}) {
  const id = ++seq
  return new Promise((done, fail) => {
    waiting.set(id, { done, fail })
    socket.send(JSON.stringify({ id, method, params }))
  })
}

/** Выражение на странице. Исключение там — исключение здесь. */
async function run(expression) {
  const { result, exceptionDetails } = await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  })
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? 'ошибка на странице')
  return result.value
}

async function waitFor(expression, what, ms = 20_000) {
  for (let spent = 0; spent < ms; spent += 100) {
    if (await run(`Boolean(${expression})`)) return
    await sleep(100)
  }
  throw new Error(`не дождались: ${what}`)
}

// ─── Экран ─────────────────────────────────────────────────────────────────

function resize(width, height) {
  const mobile = width < DESKTOP_FROM
  return send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile })
}

const windowHeight = (width) => (width < DESKTOP_FROM ? 780 : 900)

/**
 * Ждёт, пока экран дочитает базу и перестанет меняться: шрифты на месте,
 * строк «Читаю…», «Считаю…», «Загрузка…» нет, текст и размеры не меняются несколько раз подряд.
 */
async function settle() {
  await run('document.fonts.ready.then(() => true)')
  let was = ''
  let same = 0
  for (let spent = 0; spent < 15_000; spent += 60) {
    const now = await run(`(() => {
      const text = document.querySelector('#root')?.innerText ?? '';
      const loading = [...document.querySelectorAll('p.muted')].some((el) => /^[А-Я][а-я]+…$/.test(el.textContent.trim()));
      if (!text.trim() || loading) return '';
      const page = document.documentElement;
      return [innerWidth, innerHeight, page.scrollWidth, page.scrollHeight, text].join('|');
    })()`)
    same = now && now === was ? same + 1 : 0
    if (same >= 4) return
    was = now
    await sleep(60)
  }
  throw new Error('экран не успокоился: читает или меняется')
}

/**
 * Открывает адрес заново, через пустую страницу: смена одного хеша оставила
 * бы раскрытое и нажатое на прошлом виде экрана.
 */
async function openPath(path) {
  await send('Page.navigate', { url: 'about:blank' })
  await send('Page.navigate', { url: `${APP}#${path}` })
  await waitFor(`document.querySelector('#root h1')`, `экран ${path}`)
  await settle()
}

const pressText = (label) =>
  run(`(() => {
    const button = [...document.querySelectorAll('button')].find((el) => el.textContent.trim() === ${JSON.stringify(label)});
    if (!button) throw new Error('нет кнопки «' + ${JSON.stringify(label)} + '»');
    button.click();
  })()`)

/** «Корзина» месяца с разделённым чеком; свёрнута — раскрывается. */
async function openBasket() {
  await run(`document.querySelector('[aria-label="Прошлый месяц"]').click()`)
  await settle()
  await run(`${BASKET}.querySelector('.fold__btn[aria-expanded="false"]')?.click()`)
  await waitFor(`${BASKET}.querySelector('.basket-row')`, 'строки «Корзины»')
}

/** Чеки демо — в прошлых месяцах: на месяц назад и «Чек» у первой операции с ним. */
async function openReceipt() {
  await run(`document.querySelector('[aria-label="Прошлый месяц"]').click()`)
  await settle()
  await pressText('Чек')
  await waitFor(`document.querySelector('.line button[aria-expanded="true"]')`, 'раскрытый «Чек»')
}

/** Первый чек месяца в демо — кафе, он уже разделён: форма правки с отметками. */
async function openSplit() {
  await openReceipt()
  await pressText('Изменить деление')
  await waitFor(`document.querySelector('.split-form')`, 'форма деления')
}

/** «Связь» у операции кафе — связь от деления чека, и вместо списка пояснение. */
async function openReceiptLink() {
  await run(`document.querySelector('[aria-label="Прошлый месяц"]').click()`)
  await settle()
  await pressText('Связь')
  await waitFor(`document.querySelector('.line .split')`, 'пояснение связи')
}

/** Из чека кафе — в его комнату, и первое нажатие «Удалить» у траты: предупреждение про расход. */
async function openDropSpend() {
  await openReceipt()
  await run(`document.querySelector('.split a').click()`)
  await waitFor(`document.querySelector('#root h1')?.textContent.trim() === 'Боря, Вера'`, 'комната чека')
  await settle()
  await run(`(() => {
    const row = [...document.querySelectorAll('li.line')].find((el) => el.textContent.trim().startsWith('Кафе «Одуванчик»'));
    [...row.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Удалить').click();
  })()`)
  await waitFor(`document.querySelector('li.line .error')`, 'предупреждение')
}

/** Первое нажатие «Удалить» у операции с чеком. */
async function openDropEntry() {
  await run(`document.querySelector('[aria-label="Прошлый месяц"]').click()`)
  await settle()
  await run(`(() => {
    const row = [...document.querySelectorAll('li.line')].find((el) => el.textContent.includes('чек · Васильки'));
    [...row.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Удалить').click();
  })()`)
  await waitFor(`[...document.querySelectorAll('li.line .basis')].some((el) => el.textContent.includes('он вернётся в «Чеки без операции»'))`, 'строка о чеке')
}

/** «Связать» у операции «Васильков», выбрана трата кафе — её уже оплатила операция кафе. Не записывается. */
async function openTakenSpend() {
  await run(`document.querySelector('[aria-label="Прошлый месяц"]').click()`)
  await settle()
  await run(`(() => {
    const row = [...document.querySelectorAll('li.line')].find((el) => el.textContent.includes('чек · Васильки'));
    [...row.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Связать').click();
  })()`)
  await waitFor(`document.querySelector('li.line .form select')`, 'список связей')
  await run(`(() => {
    const select = document.querySelector('li.line .form select');
    const option = [...select.options].find((el) => el.textContent.endsWith('уже связана'));
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, option.value);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  await waitFor(`document.querySelector('li.line .form .basis')`, 'пояснение об общей трате')
}

/** «Вернули» у первого открытого долга: сумма и две кнопки. */
async function openLoanPay() {
  await pressText('Вернули')
  await waitFor(`document.querySelector('.line > .row input')`, 'поле возврата')
}

/** Форма «Новый снимок»: поля счетов и кнопка отложенного платежа. */
async function openSnapshot() {
  await pressText('Новый снимок')
  await waitFor(`document.querySelector('.snapshot-row')`, 'форма снимка')
}

/** «Все снимки»: первое нажатие «Удалить» у второго сверху — в его строке и «Открыть», и «Точно удалить». */
async function openDropSnapshot() {
  await openFold('Все снимки')
  await run(`(() => {
    const row = ${foldOf('Все снимки')}.querySelectorAll('li.line')[1];
    [...row.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Удалить').click();
  })()`)
  await waitFor(`${foldOf('Все снимки')}.querySelector('.btn--danger')`, '«Точно удалить»')
}

/** Снимок дня удалён — под «Наличными» «по записям сейчас ≈ …» от снимка конца прошлого месяца. */
let todayDropped = false
async function openAccountNow() {
  if (!todayDropped) {
    await openFold('Все снимки')
    const top = `${foldOf('Все снимки')}.querySelector('li.line')`
    await run(`[...${top}.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Удалить').click()`)
    await waitFor(`${top}.querySelector('.btn--danger')`, '«Точно удалить»')
    await run(`${top}.querySelector('.btn--danger').click()`)
    todayDropped = true
  }
  await waitFor(`${blockOf('Из чего сложился')}?.textContent.includes('по записям сейчас')`, 'строка под наличными')
  await settle()
}

/** Форма с датой в 2062 году: вопрос на месте её кнопок. */
async function openOddDate(open, save) {
  await pressText(open)
  await waitFor(`document.querySelector('.form input[type="date"]')`, 'форма')
  if (open === 'Внести') {
    await type('1234,56', '450')
    await pick('Категория', 'Продукты')
  }
  await fillField(`document.querySelector('.form input[type="date"]')`, '2062-12-24')
  await pressText(save)
  await waitFor(`[...document.querySelectorAll('.form button')].some((el) => el.textContent.trim() === 'Записать всё равно')`, 'вопрос о дате')
}

/** Две траты руками, форма заново, тап по одной из недавних и раскрытое «Ещё». */
let recentMade = false
async function openRecent() {
  const NOTE = `[...document.querySelectorAll('.form .field')].find((el) => el.textContent.trim().startsWith('Заметка')).querySelector('input')`
  if (!recentMade) {
    for (const [note, amount] of [['автобус до рынка и обратно, с пересадкой', '64'], ['кофе', '180']]) {
      await pressText('Внести')
      await settle()
      await pick('Категория', 'Продукты')
      await type('1234,56', amount)
      await fillField(NOTE, note)
      await pressText('Записать')
      await waitFor(`!document.querySelector('.form')`, 'трата записана')
      await settle()
    }
    recentMade = true
  }
  await pressText('Внести')
  await waitFor(`[...document.querySelectorAll('.form .chip')].some((el) => el.textContent.startsWith('кофе'))`, 'недавняя «кофе»')
  await run(`[...document.querySelectorAll('.form .chip')].find((el) => el.textContent.startsWith('кофе')).click()`)
  await pressText('Ещё')
  await waitFor(`document.querySelector('.form .check')`, '«Особая трата»')
}

/** Итог за период с концом в 2062 году. Счёт — новый: у прочих в эти дни операции. */
let oddTotalMade = false
async function openOddTotal() {
  if (!oddTotalMade) {
    await moveTo('/books', 'Счета и категории')
    await pressText('Завести счёт')
    await settle()
    await type('Банк или «Наличные»', 'Тетрадь')
    await pressText('Завести')
    await settle()
    oddTotalMade = true
    await moveTo('/entries', 'Операции')
  }
  await pressText('Внести')
  await settle()
  await pick('Что вносим', 'Итог за период')
  await pick('Счёт', 'Тетрадь')
  await type('1234,56', '41000')
  await fillField(`document.querySelectorAll('.form input[type="date"]')[1]`, '2062-09-30')
  await pressText('Записать')
  await waitFor(`[...document.querySelectorAll('.form button')].some((el) => el.textContent.trim() === 'Записать всё равно')`, 'вопрос о периоде')
}

/** Форма перевода с рублёвого счёта на долларовый: поле «Сколько пришло». */
async function openToAmount() {
  await pressText('Внести')
  await settle()
  await pick('Что вносим', 'Перевод')
  await pick('Откуда', 'Северный банк')
  await pick('Куда', 'Брокерский счёт')
  await waitFor(`[...document.querySelectorAll('.form label.field')].some((el) => el.textContent.trim().startsWith('Сколько пришло'))`, '«Сколько пришло»')
}

/** «Новый снимок» с вписанными наличными и переводом на брокерский без «Сколько пришло». Снимок не записывается. */
let arrivalLost = false
async function openTypedSnapshot() {
  if (!arrivalLost) {
    await moveTo('/entries', 'Операции')
    await openToAmount()
    await type('1234,56', '9000')
    await pressText('Записать')
    await waitFor(`!document.querySelector('.form')`, 'перевод записан')
    arrivalLost = true
    await moveTo('/capital', 'Капитал')
  }
  await openSnapshot()
  await run(`(() => {
    const row = [...document.querySelectorAll('.snapshot-row')].find((el) => el.querySelector('b')?.textContent === 'Наличные');
    const field = row.querySelector('input[inputmode="decimal"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, '3000');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`)
  await waitFor(`document.querySelector('.form').textContent.includes('впишите после снимка')`, 'перевод текстом')
}

/** «Новый снимок» записан, а наличные на ту же дату за это время записали мимо открытого экрана. */
async function openKeptSnapshot() {
  await openSnapshot()
  await run(`(async () => {
    const base = await new Promise((done, fail) => { const ask = indexedDB.open('zloty-demo'); ask.onsuccess = () => done(ask.result); ask.onerror = () => fail(ask.error); });
    const all = (store) => new Promise((done) => { const ask = base.transaction(store).objectStore(store).getAll(); ask.onsuccess = () => done(ask.result); });
    const cash = (await all('accounts')).find((each) => !each.deleted && each.name === 'Наличные');
    const old = (await all('balances')).filter((each) => !each.deleted && each.accountId === cash.id && each.date === '${TODAY}');
    const tx = base.transaction('balances', 'readwrite');
    const updatedAt = new Date().toISOString();
    for (const each of old) tx.objectStore('balances').put({ ...each, deleted: true, updatedAt });
    tx.objectStore('balances').put({ id: 'shots-' + Date.now(), updatedAt, accountId: cash.id, date: '${TODAY}', amount: 420000 });
    await new Promise((done, fail) => { tx.oncomplete = done; tx.onerror = () => fail(tx.error); });
    base.close();
  })()`)
  await pressText('Записать снимок')
  await waitFor(KEPT_NOTE, 'счета, у которых оставлено записанное')
}

/** Поправить запись мимо открытого экрана: `change` — функция текстом, отдаёт новую запись или ложь — «не эта». */
function changeAside(store, change) {
  return run(`(async () => {
    const base = await new Promise((done, fail) => { const ask = indexedDB.open('zloty-demo'); ask.onsuccess = () => done(ask.result); ask.onerror = () => fail(ask.error); });
    const tx = base.transaction('${store}', 'readwrite');
    const rows = await new Promise((done) => { const ask = tx.objectStore('${store}').getAll(); ask.onsuccess = () => done(ask.result); });
    const next = rows.filter((each) => !each.deleted).map((each) => (${change})(each)).find(Boolean);
    tx.objectStore('${store}').put({ ...next, updatedAt: new Date().toISOString() });
    await new Promise((done, fail) => { tx.oncomplete = done; tx.onerror = () => fail(tx.error); });
    base.close();
  })()`)
}

/** Вписать в поле, заданное выражением. */
function fill(field, value) {
  return run(`(() => {
    const field = ${field};
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(value)});
    field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`)
}

/** Правка операции, которую за это время изменили (`gone` — удалили) в другом окне, и «Сохранить». */
async function openEdited(gone) {
  const NOTE = `[...document.querySelectorAll('.form label.field')].find((el) => el.textContent.trim().startsWith('Заметка')).querySelector('input')`
  // Операция — своя, по метке в заметке: записи демо остаются как были.
  const mark = `снимок: ${Date.now()}`
  await pressText('Внести')
  await waitFor(`document.querySelector('.form')`, 'форма операции')
  await fill(`document.querySelector('.form input[placeholder="1234,56"]')`, '640')
  await pick('Категория', 'Продукты')
  await fill(NOTE, mark)
  await pressText('Записать')
  const LINE = `[...document.querySelectorAll('li.line')].find((el) => el.textContent.includes('${mark}'))`
  await waitFor(LINE, 'записанная операция')
  await run(`[...${LINE}.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Изменить').click()`)
  await waitFor(`document.querySelector('.form')`, 'правка операции')
  await fill(`document.querySelector('.form input[placeholder="1234,56"]')`, '710')
  await changeAside('entries', `(each) => each.note === '${mark}' && { ...each, ${gone ? 'deleted: true' : "money: { ...each.money, amount: 72000 }"} }`)
  await pressText('Сохранить')
  await waitFor(`document.querySelector('.form [role="alert"]')`, 'ответ формы')
}

/** Имя категории, которую за это время удалили в другом окне: ответ под полем в строке списка. */
async function openRenameGone() {
  const FIELD = `document.querySelector('li.line > input.line__main')`
  await run(`(() => { for (const each of document.querySelectorAll('.fold__btn[aria-expanded="false"]')) each.click(); })()`)
  await settle()
  await pressText('Переименовать')
  await waitFor(FIELD, 'поле имени')
  const name = await run(`${FIELD}.value`)
  await fill(FIELD, 'Продукты и хозяйство')
  await changeAside('categories', `(each) => each.name === ${JSON.stringify(name)} && { ...each, deleted: true }`)
  await run(`${FIELD}.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))`)
  await waitFor(`document.querySelector('.line__note [role="alert"]')`, 'ответ под именем')
}

/** «Новый снимок», где стёрты все суммы, и «Записать снимок» без выбора. */
async function openErased() {
  await openSnapshot()
  await run(`(() => {
    for (const field of document.querySelectorAll('.snapshot-row input[inputmode="decimal"]')) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, '');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    }
  })()`)
  await settle()
  await pressText('Записать снимок')
  await waitFor(`[...document.querySelectorAll('.form .error')].some((el) => el.textContent.includes('как было или ноль?'))`, 'отказ')
}

/** «Новый снимок», где у первого счёта вторая часть с нулём: кнопка «Убрать часть». */
async function openDropPart() {
  await openSnapshot()
  await pressText('+ отложенный платёж (кредитка)')
  await run(`(() => {
    const field = [...document.querySelector('.snapshot-row').querySelectorAll('input[inputmode="decimal"]')].at(-1);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, '0');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`)
  await waitFor(
    `[...document.querySelectorAll('.snapshot-row button')].some((el) => el.textContent.trim() === 'Убрать часть' && el.getBoundingClientRect().height >= 44)`,
    '«Убрать часть» не ниже 44 px',
  )
}

/**
 * Кредитка у первого счёта (Р-83): долг прошлым снимком, ноль — сегодняшним,
 * и «Новый снимок» с новым долгом в её поле — он не записывается.
 */
let cardPaid = false
async function openPaidCard() {
  const owe = async (value) => {
    await run(`(() => {
      const field = [...document.querySelector('.snapshot-row').querySelectorAll('input[inputmode="decimal"]')].at(-1);
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(value)});
      field.dispatchEvent(new Event('input', { bubbles: true }));
    })()`)
    await settle()
  }
  const save = async () => {
    await pressText('Записать снимок')
    await waitFor(`!document.querySelector('.snapshot-row')`, 'снимок записан')
    await settle()
  }
  await openSnapshot()
  if (!cardPaid) {
    await pressText('+ отложенный платёж (кредитка)')
    await owe('12000')
    await run(`(() => {
      const field = document.querySelector('.form input[type="date"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, '2026-08-31');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    })()`)
    await save()
    await openSnapshot()
    // Сегодняшний снимок демо — без кредитки: часть добавляется и сюда.
    await pressText('+ отложенный платёж (кредитка)')
    await owe('0')
    await save()
    cardPaid = true
    await openSnapshot()
  }
  await waitFor(`document.querySelector('.snapshot-row').textContent.includes('К возврату')`, 'поле погашенной кредитки')
  await owe('3000')
}

/**
 * Регулярные, которых ждут (Р-84): «Стипендия» — своей доходной категорией,
 * «Аванс» — «Зарплатой», которая в демо уже пришла без отметки, и два платежа.
 */
let spendMade = false
async function openSpendWait() {
  if (!spendMade) {
    await moveTo('/books', 'Счета и категории')
    await unfoldAll()
    await type('Зарплата, кэшбэк', 'Стипендия')
    await settle()
    await run(`document.querySelector('input[placeholder="Зарплата, кэшбэк"]').closest('.row').querySelector('.btn').click()`)
    await settle()
    for (const [name, category, amount] of [
      ['Стипендия', 'Стипендия', '12000'],
      ['Аванс', 'Зарплата', '60000'],
      ['Интернет', 'Связь', '700'],
      ['Аренда гаража', 'Жильё', '4500'],
    ]) {
      await pressText('Завести регулярную')
      await settle()
      await type('Связь', name)
      await pick('Категория', category)
      await type('1234,56', amount)
      await pressText('Завести')
      await waitFor(`!document.querySelector('input[placeholder="1234,56"]')`, 'регулярная заведена')
      await settle()
    }
    spendMade = true
    await moveTo('/', 'Месяц')
  }
  await waitFor(`${foldOf('Можно тратить')}?.textContent.includes('не прибавлен')`, 'ждущий доход')
}

/**
 * Регулярные в долларах (Р-89): «Облако» внесено долларами, «Хостинг» — рублями
 * (заведён на рублёвый счёт, внесён и переведён на долларовый), «Домен» — раз в год.
 */
let foreignMade = false
async function makeForeign() {
  if (foreignMade) return
  const fill = async (account, amount, button) => {
    await pick('Счёт', account)
    await type('1234,56', amount)
    await pressText(button)
    await waitFor(`!document.querySelector('input[placeholder="1234,56"]')`, 'регулярная записана')
    await settle()
  }
  await moveTo('/books', 'Счета и категории')
  await unfoldAll()
  for (const [name, account, amount, months] of [
    ['Облако', 'Брокерский счёт', '5', 1],
    ['Хостинг', 'Северный банк', '4500', 1],
    ['Домен', 'Брокерский счёт', '120', 12],
  ]) {
    await pressText('Завести регулярную')
    await settle()
    await type('Связь', name)
    await pick('Категория', 'Связь')
    await run(`(() => {
      const field = document.querySelector('.form input[type="number"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, '${months}');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    })()`)
    await fill(account, amount, 'Завести')
  }
  await moveTo('/entries', 'Операции')
  await openFold('Регулярные')
  for (const name of ['Облако', 'Хостинг']) {
    const row = `[...${foldOf('Регулярные')}.querySelectorAll('li.line')].find((el) => el.querySelector('b')?.textContent === '${name}')`
    await run(`${row}.querySelector('.btn').click()`)
    await waitFor(`${row}.textContent.includes('внесено')`, `«${name}» внесена`)
    await settle()
  }
  await moveTo('/books', 'Счета и категории')
  await unfoldAll()
  await run(`(() => {
    const row = [...document.querySelectorAll('li.line')].find((el) => el.querySelector('b')?.textContent === 'Хостинг');
    [...row.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Изменить').click();
  })()`)
  await settle()
  await fill('Брокерский счёт', '50', 'Сохранить')
  foreignMade = true
}

/** «Регулярные»: внесённое — со знаком своей валюты, другая валюта с ожидаемым не сравнивается. */
async function openPaidForeign() {
  await makeForeign()
  await moveTo('/entries', 'Операции')
  await openFold('Регулярные')
  await waitFor(`${foldOf('Регулярные')}.textContent.includes('в другой валюте, с ожидаемым не сравнивается')`, 'другая валюта')
}

/** «Какой доход мне нужен» с долей годовой регулярной в долларах — по сегодняшнему курсу. */
async function openNeedForeign() {
  await makeForeign()
  await moveTo('/', 'Месяц')
  await waitFor(`${blockOf('Какой доход мне нужен')}?.textContent.includes('реже раза в месяц')`, 'доля годовой')
}

/** Длинная причина — для замера: строки, а не вылет за край. */
const OFF_LONG = 'банк закрыт, выписок за этот месяц не будет, а наличные записаны не все и вспомнить их уже не по чему'

/** «Не учитывать месяц»: отметка от прошлого снимка снимается, форма открыта. */
async function openOffForm() {
  if (await run(`Boolean(document.querySelector('.month-off'))`)) await pressText('Вернуть')
  await waitFor(`[...document.querySelectorAll('button')].some((el) => el.textContent.trim() === 'Не учитывать месяц')`, '«Не учитывать месяц»')
  await pressText('Не учитывать месяц')
  await waitFor(`document.querySelector('.form input')`, 'поле причины')
}

async function markOff(reason) {
  await openOffForm()
  await fill(`document.querySelector('.form input')`, reason)
  await pressText('Отметить')
  await waitFor(`document.querySelector('.month-off')`, 'месяц отмечен')
  await settle()
}

/** Прошлый месяц отмечен «не учитывать», на экране — нынешний, учитываемый. */
let pastSkipped = false
async function skipPast(fold) {
  if (!pastSkipped) {
    await openOffForm()
    await pressText('Отмена')
    await run(`document.querySelector('[aria-label="Прошлый месяц"]').click()`)
    await settle()
    await markOff('выписок не будет')
    await run(`document.querySelector('[aria-label="Следующий месяц"]').click()`)
    await settle()
    pastSkipped = true
  }
  await waitFor(`${blockOf('Обычный месяц')}?.textContent.includes('не учитывается: август')`, 'август назван в основании')
  if (fold) await openFold(fold)
}

/** Файл импорта — вставкой в поле и «Загрузить». */
async function loadFile(file) {
  await run(`(() => {
    const field = document.querySelector('.import__text');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, ${JSON.stringify(JSON.stringify({ format: 'zloty-import', version: 1, ...file }))});
    field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`)
  await settle()
  await pressText('Разобрать')
  await waitFor(`document.querySelector('.import__plan .btn--primary')`, 'сводка файла')
  await run(`document.querySelector('.import__plan .btn--primary').click()`)
  await waitFor(`!document.querySelector('.import__plan') && document.querySelector('.import-result')`, 'итог загрузки')
  await settle()
}

/**
 * Вопрос о неучтённых месяцах (Р-108): своя база — счёт и две операции
 * из файла, июль и август отмечены, ещё одна выписка принесла их записи.
 */
let askShots = 0
async function openOffAsk() {
  askShots += 1
  // Сумма каждый раз своя: ту же операцию импорт второй раз не загрузит.
  const statement = (from, to, amount) => ({
    entries: [
      { kind: 'expense', account: 'Синий банк', amount, date: from, category: 'Еда', bankText: `ЛАВКА ЛЮТИК ${amount}.00` },
      { kind: 'income', account: 'Синий банк', amount: amount * 3, date: to, category: 'Зарплата', bankText: `ЗАРПЛАТА ${amount * 3}.00` },
    ],
    checks: [{ account: 'Синий банк', from, to, income: amount * 3, expense: amount }],
  })
  if (askShots === 1) {
    await loadFile({
      currencies: [{ code: 'RUB', name: 'Рубль', decimals: 2 }],
      accounts: [{ name: 'Синий банк', currency: 'RUB', kind: 'savings' }],
      ...statement('2026-09-02', '2026-09-03', 1200),
    })
    await moveTo('/', 'Месяц')
    for (const _month of ['август', 'июль']) {
      await run(`document.querySelector('[aria-label="Прошлый месяц"]').click()`)
      await settle()
      await markOff('выписок не будет')
    }
    await moveTo('/import', 'Загрузить выписку')
  }
  // Каждая следующая выписка — внутри прежней: её операций между своими днями сверка не увидит.
  await loadFile(statement(`2026-07-${10 + askShots}`, `2026-08-${25 - askShots}`, 1300 + askShots))
  await waitFor(`document.querySelectorAll('.month-ask').length === 2`, 'вопрос о двух месяцах')
}

/** «Регулярные» отмеченного месяца: внесённые видны, «Внести» нет. */
async function openOffRecurring() {
  // Отметку прошлого снимка — прочь: при ней «Внести» у регулярных нет.
  await moveTo('/', 'Месяц')
  await openOffForm()
  await pressText('Отмена')
  await makeForeign()
  await moveTo('/', 'Месяц')
  await markOff('выписок не будет')
  await moveTo('/entries', 'Операции')
  await openFold('Регулярные')
  await waitFor(`${foldOf('Регулярные')}.textContent.includes('месяц не учитывается')`, 'тихие «Регулярные»')
}

/** «Внести», сумма и «Назад»: приложение спрашивает о набранном. */
async function openLeave() {
  await pressText('Внести')
  await waitFor(`document.querySelector('input[placeholder="1234,56"]')`, 'форма операции')
  await run(`(() => {
    const amount = document.querySelector('input[placeholder="1234,56"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(amount, '450');
    amount.dispatchEvent(new Event('input', { bubbles: true }));
  })()`)
  await settle()
  await run('history.back()')
  await waitFor(`document.querySelector('dialog.leave[open]')`, 'вопрос о набранном')
}

/** Чек прошлого месяца, который ещё не разделён: форма с двумя людьми и выбором комнаты. */
async function openNewSplit() {
  await run(`document.querySelector('[aria-label="Прошлый месяц"]').click()`)
  await settle()
  await run(`(() => {
    const row = [...document.querySelectorAll('li.line')].find((el) => el.textContent.includes('чек · Васильки'));
    [...row.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Чек').click();
  })()`)
  await settle()
  await pressText('Разделить')
  await waitFor(`document.querySelector('.split-form')`, 'форма деления')
  await run(`[...document.querySelectorAll('.split-form .chip')].find((el) => el.textContent.trim() === 'Аня').click()`)
}

/**
 * Форма деления на «Месяце», платил Боря. Чек «Васильков» в демо привязан
 * к операции, а с ней другого плательщика не выбрать — сначала отвязывается.
 */
async function openFriendForm() {
  await run(`document.querySelector('[aria-label="Прошлый месяц"]').click()`)
  await settle()
  const row = `[...document.querySelectorAll('li.line')].find((el) => el.textContent.includes('чек · Васильки'))`
  if (await run(`Boolean(${row})`)) {
    await run(`[...${row}.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Чек').click()`)
    await settle()
    await pressText('Отвязать')
    await waitFor(`!${row}`, 'чек отвязан')
  }
  await run(`location.hash = '/'`)
  await waitFor(`document.querySelector('#root h1')?.textContent.trim() === 'Месяц'`, '«Месяц»')
  await settle()
  await pressText('Разделить')
  await waitFor(`document.querySelector('.split-form')`, 'форма деления')
  for (const name of ['Боря', 'Вера']) {
    await run(`[...document.querySelectorAll('.split-form .chips')][0].querySelectorAll('.chip').forEach((el) => { if (el.textContent.trim() === ${JSON.stringify(name)}) el.click() })`)
  }
  await settle()
  await run(`(() => {
    const select = document.querySelector('.split-form select');
    const option = [...select.options].find((el) => el.textContent.trim() === 'Боря');
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, option.value);
    select.dispatchEvent(new Event('change', { bubbles: true }));
    const tap = (at, name) => [...document.querySelectorAll('.split-line')[at].querySelectorAll('.chip')].find((el) => el.textContent.trim() === name).click();
    tap(0, 'Боря');
    tap(1, 'Вера');
  })()`)
  await settle()
}

/** Тот же чек, записанный: «Чек» у траты в комнате — строки, деление, «Скопировать друзьям». */
let friendSaved = false
async function openFriendCheck() {
  if (!friendSaved) {
    await openFriendForm()
    await pressText('Записать')
    await waitFor(`!document.querySelector('.split-form')`, 'деление записано')
    friendSaved = true
  }
  await run(`location.hash = '/debts'`)
  await waitFor(`document.querySelector('#root h1')?.textContent.trim() === 'Долги'`, '«Долги»')
  await settle()
  await run(`[...document.querySelectorAll('a[href*="#/debts/"]')].find((el) => el.textContent.trim() === 'Боря, Вера').click()`)
  await waitFor(`document.querySelector('#root h1')?.textContent.trim() === 'Боря, Вера'`, 'комната чека')
  await settle()
  // Событие старше соседнего стоит свёрнутым.
  await unfoldAll()
  await pressText('Чек')
  await settle()
  // Буфера у браузера без окна нет — на снимке нужен удачный ответ.
  await run(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => Promise.resolve() } })`)
  await pressText('Скопировать друзьям')
  await waitFor(`[...document.querySelectorAll('.split-share p')].some((el) => el.textContent.startsWith('Чек скопирован'))`, 'чек скопирован')
}

/** Переход внутри приложения, без перезагрузки. */
async function moveTo(path, title) {
  await run(`location.hash = ${JSON.stringify(path)}`)
  await waitFor(`document.querySelector('#root h1')?.textContent.trim() === ${JSON.stringify(title)}`, `«${title}»`)
  await settle()
}

/** Ввод в поле с такой подсказкой. */
function type(placeholder, value) {
  return run(`(() => {
    const field = [...document.querySelectorAll('input')].find((el) => el.placeholder === ${JSON.stringify(placeholder)});
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(value)});
    field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`)
}

/** Выбор в списке с такой подписью — по началу строки списка. */
async function pick(label, option) {
  await run(`(() => {
    const field = [...document.querySelectorAll('.form .field')].find((el) => el.textContent.trim().startsWith(${JSON.stringify(label)}));
    const select = field.querySelector('select');
    const chosen = [...select.options].find((el) => el.textContent.trim().startsWith(${JSON.stringify(option)}));
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, chosen.value);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  await settle()
}

/** «Изменить» у счёта и флажок «Выписок не будет» — в нужное положение; `save` — записать. */
async function setNoStatements(name, on, save) {
  await run(`(() => {
    const row = [...document.querySelectorAll('li.line')].find((el) => el.querySelector('b')?.textContent === ${JSON.stringify(name)});
    [...row.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Изменить').click();
  })()`)
  await settle()
  await run(`(() => {
    const box = [...document.querySelectorAll('label.check')].find((el) => el.textContent.trim() === 'Выписок не будет').querySelector('input');
    if (box.checked !== ${on}) box.click();
  })()`)
  await settle()
  if (save) {
    await pressText('Сохранить')
    await settle()
  }
}

/** Форма счёта с пометкой «Выписок не будет» (Р-73). Не записывается. */
function openNoStatements() {
  return setNoStatements('Наличные', true, false)
}

/**
 * Предложение ждавшим чекам (Р-73): операция «Васильков» удаляется — чек снова
 * ждёт, — а пометка счёта снимается и ставится обратно.
 */
let waitingMade = false
async function openWaitingOffer() {
  if (!waitingMade) {
    await moveTo('/entries', 'Операции')
    await openDropEntry()
    await pressText('Точно удалить')
    await waitFor(`![...document.querySelectorAll('li.line')].some((el) => el.textContent.includes('чек · Васильки'))`, 'операция удалена')
    waitingMade = true
    await moveTo('/books', 'Счета и категории')
  }
  await setNoStatements('Наличные', false, true)
  await setNoStatements('Наличные', true, true)
  await waitFor(`[...document.querySelectorAll('.form p')].some((el) => el.textContent.includes('создать сразу?'))`, 'предложение')
}

/** Раскрывает раздел экрана, если он свёрнут. */
async function openFold(title) {
  await waitFor(foldOf(title), `раздел «${title}»`)
  await run(`${foldOf(title)}.querySelector('.fold__btn[aria-expanded="false"]')?.click()`)
  await settle()
}

/** «Разобрать» с раскрытыми операциями первой группы. */
async function openSortOut() {
  await openFold('Разобрать')
  await pressText('Показать')
  await settle()
}

/** «Это мой счёт» у первой группы и счёт в другой валюте. */
async function openOwnForeign() {
  await openFold('Разобрать')
  await pressText('Это мой счёт')
  await settle()
  await run(`(() => {
    const select = document.querySelector('.sort-item select');
    const option = [...select.options].find((el) => el.textContent.trim() === 'Брокерский счёт');
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, option.value);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`)
  await waitFor(`[...document.querySelectorAll('.sort-item .basis')].some((el) => el.textContent.includes('Сколько пришло'))`, 'строка о валюте')
}

/** «Завести» с названием, которое уже занято: отказ под полем. Не записывается. */
async function openFoundTaken() {
  await openFold('Нашёл сам')
  await run(`(() => {
    const field = ${foldOf('Нашёл сам')}.querySelector('input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, 'Связь');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`)
  await settle()
  await pressText('Завести')
  await waitFor(`${foldOf('Нашёл сам')}.querySelector('.error')`, 'отказ')
}

/** Что останется после «Отнести все»: возврат, перевод на свой счёт и списки по одной. */
let sortMade = false
async function openSorted() {
  if (!sortMade) {
    for (const [what, field, value] of [['Расход', 'Категория', 'Прочее'], ['Перевод', 'Куда', '— второй счёт не указан']]) {
      await pressText('Внести')
      await settle()
      await pick('Что вносим', what)
      await pick(field, value)
      await type('1234,56', '700')
      await pressText('Записать')
      await waitFor(`!document.querySelector('.form')`, 'записано')
      await settle()
    }
    sortMade = true
  }
  await openFold('Разобрать')
  // Вход второго вида — после записи первого: аптеки в списке уже нет, возврата — тоже.
  if (await run(`[...document.querySelectorAll('.sort-item b')].some((el) => el.textContent.startsWith('АПТЕКА'))`)) {
    await openFold('Второй счёт не указан')
    await run(`(() => {
      const row = [...document.querySelectorAll('.sort-item')].find((el) => el.querySelector('b').textContent.startsWith('АПТЕКА'));
      [...row.querySelectorAll('button')].find((el) => el.textContent.trim().startsWith('Отнести')).click();
    })()`)
    await waitFor(`document.querySelector('.sort-done .btn')`, '«Вернуть»')
  }
  await pressText('Это мой счёт')
  await settle()
}

/** «Недавно удалённое» с операцией «Васильков»: её мог удалить и прошлый сценарий. */
async function openDeleted() {
  await moveTo('/entries', 'Операции')
  await run(`document.querySelector('[aria-label="Прошлый месяц"]').click()`)
  await settle()
  if (await run(`[...document.querySelectorAll('li.line')].some((el) => el.textContent.includes('чек · Васильки'))`)) {
    await run(`document.querySelector('[aria-label="Следующий месяц"]').click()`)
    await settle()
    await openDropEntry()
    await pressText('Точно удалить')
    await waitFor(`![...document.querySelectorAll('li.line')].some((el) => el.textContent.includes('чек · Васильки'))`, 'операция удалена')
  }
  await moveTo('/settings', 'Настройки')
  await openFold('Недавно удалённое')
  await waitFor(`document.querySelector('.deleted__row')`, 'строка удалённого')
}

/** Трата в валюте без курса (Р-73): валюта, счёт и две траты вносятся руками, на «Месяце» — «Подтянуть курсы». */
let tripMade = false
async function openTrip() {
  if (!tripMade) {
    await moveTo('/books', 'Счета и категории')
    await unfoldAll()
    await type('RUB', 'ILS')
    await type('Рубль', 'Шекель')
    await pressText('Добавить валюту')
    await settle()
    await pressText('Завести счёт')
    await settle()
    await type('Банк или «Наличные»', 'Наличные ₪')
    await pick('Валюта', 'ILS')
    await pressText('Завести')
    await settle()
    await moveTo('/entries', 'Операции')
    for (const [day, amount] of [['2026-09-22', '25'], ['2026-09-23', '40']]) {
      await pressText('Внести')
      await settle()
      await pick('Счёт', 'Наличные ₪')
      await pick('Категория', 'Продукты')
      await type('1234,56', amount)
      await run(`(() => {
        const field = document.querySelector('.form input[type="date"]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(day)});
        field.dispatchEvent(new Event('input', { bubbles: true }));
      })()`)
      await pressText('Записать')
      await waitFor(`!document.querySelector('.form')`, 'трата записана')
      await settle()
    }
    tripMade = true
    await moveTo('/', 'Месяц')
  }
  await waitFor(`[...document.querySelectorAll('button')].some((el) => el.textContent.trim() === 'Подтянуть курсы')`, '«Подтянуть курсы»')
}

/** Комната «Дача» демо со ссылки на «Долгах»: беседку в ней оплатила Аня. Закрытая — в свёрнутом блоке. */
async function openDacha() {
  await unfoldAll()
  await run(`[...document.querySelectorAll('a[href*="#/debts/"]')].find((el) => el.textContent.trim() === 'Дача').click()`)
  await waitFor(`document.querySelector('#root h1')?.textContent.trim() === 'Дача'`, 'комната «Дача»')
  await settle()
  await unfoldAll()
}

/** Операция, похожая на перевод другу (Р-75): перевод Ане отмечен в комнате, такой же расход внесён руками. */
let transferMade = false
async function openTransferHint() {
  if (!transferMade) {
    await moveTo('/debts', 'Долги')
    await openDacha()
    await pressText('Записать перевод')
    await settle()
    await pick('Кто перевёл', 'Я')
    await pick('Кому', 'Аня')
    await run(`(() => {
      const field = [...document.querySelectorAll('.form label.field')].find((el) => el.textContent.trim().startsWith('Сколько')).querySelector('input');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, '1000');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    })()`)
    await pressText('Записать')
    await waitFor(`!document.querySelector('.form')`, 'перевод записан')
    await moveTo('/entries', 'Операции')
    await pressText('Внести')
    await settle()
    await pick('Счёт', 'Северный банк')
    await pick('Категория', 'Продукты')
    await type('1234,56', '1000')
    await pressText('Записать')
    await waitFor(`!document.querySelector('.form')`, 'расход записан')
    transferMade = true
    await moveTo('/', 'Месяц')
  }
  await waitFor(`[...document.querySelectorAll('li.line')].some((el) => el.textContent.includes('Похоже на перевод'))`, 'похожая операция')
}

/** Первое нажатие «Удалить» у траты, за которую платила Аня: сколько уйдёт из расхода. Не удаляется. */
async function openDropFriendSpend() {
  await openDacha()
  await run(`(() => {
    const row = [...document.querySelectorAll('li.line')].find((el) => el.textContent.trim().startsWith('Аренда беседки'));
    [...row.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Удалить').click();
  })()`)
  await waitFor(`[...document.querySelectorAll('li.line .error')].some((el) => el.textContent.includes('уйдёт из расхода'))`, 'строка о доле')
}

/**
 * «Дача» закрыта, «Удалить комнату» — отказ: держат и связанный перевод Ане,
 * и своя доля в расходе — совета «снимите связь» нет.
 */
let dachaClosed = false
async function openKeptRoom() {
  if (!dachaClosed) {
    await moveTo('/', 'Месяц')
    await openTransferHint()
    await run(`(() => {
      const row = [...document.querySelectorAll('li.line')].find((el) => el.textContent.includes('Похоже на перевод'));
      [...row.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Связать').click();
    })()`)
    await waitFor(`![...document.querySelectorAll('li.line')].some((el) => el.textContent.includes('Похоже на перевод'))`, 'перевод связан')
    await moveTo('/debts', 'Долги')
    await run(`(() => {
      const row = [...document.querySelectorAll('li.line')].find((el) => [...el.querySelectorAll('a')].some((link) => link.textContent.trim() === 'Дача'));
      [...row.querySelectorAll('button')].find((el) => el.textContent.trim() === 'Закрыть').click();
    })()`)
    await settle()
    dachaClosed = true
  }
  await openDacha()
  await pressText('Удалить комнату')
  await waitFor(`[...document.querySelectorAll('.error')].some((el) => el.textContent.includes('поэтому удалить нельзя'))`, 'отказ')
}

/**
 * Итоги за период: в демо их нет, как и импорта, — два вносятся формой на
 * свой счёт, и счёт убирается в архив. Открыта правка итога дохода.
 */
let totalsMade = false
async function openTotal() {
  if (!totalsMade) {
    await moveTo('/books', 'Счета и категории')
    await pressText('Завести счёт')
    await settle()
    await type('Банк или «Наличные»', 'Старая таблица')
    await pressText('Завести')
    await settle()

    await moveTo('/entries', 'Операции')
    await run(`document.querySelector('[aria-label="Прошлый месяц"]').click()`)
    await settle()
    for (const [kind, amount] of [['Расход', '41000'], ['Доход', '97000']]) {
      await run(`document.querySelector('.btn--primary').click()`)
      await settle()
      await pick('Что вносим', 'Итог за период')
      await pick('Вид итога', kind)
      await pick('Счёт', 'Старая таблица')
      await type('1234,56', amount)
      await pressText('Записать')
      await waitFor(`!document.querySelector('.form')`, 'итог записан')
      await settle()
    }

    await moveTo('/books', 'Счета и категории')
    await run(`(() => {
      const row = [...document.querySelectorAll('li.line')].find((el) => el.textContent.trim().startsWith('Старая таблица'));
      [...row.querySelectorAll('button')].find((el) => el.textContent.trim() === 'В архив').click();
    })()`)
    await settle()
    totalsMade = true
    await moveTo('/entries', 'Операции')
  }
  await run(`document.querySelector('[aria-label="Прошлый месяц"]').click()`)
  await settle()
  await unfoldAll()
  await run(`(() => {
    const press = (kind, label) => {
      const row = [...document.querySelectorAll('li.line')].find((el) => el.textContent.includes('· ' + kind + ' · за 01.08.2026'));
      [...row.querySelectorAll('button')].find((el) => el.textContent.trim() === label).click();
    };
    press('расход', 'Удалить');
    press('доход', 'Изменить');
  })()`)
  await waitFor(`document.querySelector('.form')`, 'форма итога')
}

/** Значение поля формы — выражением, которое его находит. */
async function fillField(field, value) {
  await run(`(() => {
    const field = ${field};
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(value)});
    field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`)
  await settle()
}

/**
 * Май, которого в демо нет (Р-90): расход — одним итогом, а ужин оплатил Боря.
 * Второй итог — пять дней сентября. Остаётся на «Месяце» нынешнего месяца.
 */
let shareMade = false
async function makeShareMonth() {
  if (shareMade) return
  await moveTo('/books', 'Счета и категории')
  await pressText('Завести счёт')
  await settle()
  await type('Банк или «Наличные»', 'Прежняя таблица')
  await pressText('Завести')
  await settle()

  await moveTo('/entries', 'Операции')
  for (const [from, to, amount] of [['2026-05-01', '2026-05-31', '45000'], ['2026-09-03', '2026-09-07', '7000']]) {
    await pressText('Внести')
    await settle()
    await pick('Что вносим', 'Итог за период')
    await pick('Вид итога', 'Расход')
    await pick('Счёт', 'Прежняя таблица')
    await fillField(`document.querySelectorAll('.form input[type="date"]')[0]`, from)
    await fillField(`document.querySelectorAll('.form input[type="date"]')[1]`, to)
    await type('1234,56', amount)
    await pressText('Записать')
    await waitFor(`!document.querySelector('.form')`, 'итог записан')
    await settle()
  }

  await moveTo('/debts', 'Долги')
  await run(`[...document.querySelectorAll('a[href*="#/debts/"]')].find((el) => el.textContent.trim() === 'Боря, Вера').click()`)
  await waitFor(`document.querySelector('#root h1')?.textContent.trim() === 'Боря, Вера'`, 'комната')
  await settle()
  await unfoldAll()
  await pressText('Добавить трату')
  await settle()
  await type('За что платили', 'Ужин')
  await pick('Кто заплатил', 'Боря')
  await fillField(`document.querySelector('.form input[inputmode="decimal"]')`, '3000')
  await fillField(`document.querySelector('.form input[type="date"]')`, '2026-05-16')
  await pressText('Добавить')
  await waitFor(`!document.querySelector('.form')`, 'трата записана')
  shareMade = true
  await moveTo('/', 'Месяц')
}

/** Май на «Месяце»: «записан периодом» и доля отдельно. */
async function openShareMonth() {
  await makeShareMonth()
  for (let back = 0; back < 4; back++) {
    await run(`document.querySelector('[aria-label="Прошлый месяц"]').click()`)
    await settle()
  }
  await waitFor(`${blockOf('Из чего это вышло')}?.textContent.includes('записан периодом, а не операциями; ваша доля')`, 'доля отдельно')
}

/** «Боря, Вера» закрыта, «Удалить комнату» — отказ: держат и чек кафе, и своя доля в «Ужине». */
let cafeRoomClosed = false
async function openKeptCheck() {
  await makeShareMonth()
  await moveTo('/debts', 'Долги')
  const link = `[...document.querySelectorAll('a[href*="#/debts/"]')].find((el) => el.textContent.trim() === 'Боря, Вера')`
  if (!cafeRoomClosed) {
    await run(`[...${link}.closest('li.line').querySelectorAll('button')].find((el) => el.textContent.trim() === 'Закрыть').click()`)
    await settle()
    cafeRoomClosed = true
  }
  await unfoldAll()
  await run(`${link}.click()`)
  await waitFor(`document.querySelector('#root h1')?.textContent.trim() === 'Боря, Вера'`, 'комната чека')
  await settle()
  await unfoldAll()
  await pressText('Удалить комнату')
  await waitFor(`[...document.querySelectorAll('.error')].some((el) => el.textContent.includes('По разделённым чекам'))`, 'отказ с чеком')
}

/** Раскрывает все блоки: внутри раскрытого бывают свои, поэтому в несколько проходов. */
async function unfoldAll() {
  for (let pass = 0; pass < 10; pass++) {
    const clicked = await run(`(() => {
      const folded = [...document.querySelectorAll('.fold__btn[aria-expanded="false"]')];
      for (const each of folded) each.click();
      return folded.length;
    })()`)
    if (clicked === 0) return
    await settle()
  }
  throw new Error('блоки не раскрылись все')
}

/** Вход в демо из настроек, как в прогоне; вопрос при входе — «да». */
async function enterDemo() {
  await openPath('/settings')
  await run(`(() => {
    const fold = [...document.querySelectorAll('.fold__btn')].find((el) => el.textContent.trim() === 'Демо-данные');
    if (fold.getAttribute('aria-expanded') === 'false') fold.click();
  })()`)
  await settle()
  await run('window.confirm = () => true')
  await pressText('Открыть демо')
  await waitFor(`document.querySelector('.demo-bar')`, 'полоса демо')
  await settle()
}

// ─── Замер ─────────────────────────────────────────────────────────────────

/**
 * Замер на странице: что вылезло и на сколько.
 *
 * Край — `clientWidth` страницы, а не `innerWidth`: в окне телефона
 * распёртая страница отдаляется, и `innerWidth` растёт вместе с ней.
 * Надпись — ближайший нестрочный предок каждого куска текста: так в замер
 * попадают кнопки, чипы и подписи без списка классов. Размер и расстояние
 * до соседней меряются у кнопок в стиле приложения; что другой нет, следит
 * `src/screens/buttons.test.ts`.
 */
const MEASURE = `(() => {
  const page = document.documentElement;
  const edge = page.clientWidth;
  const shown = (el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const scrolls = (el) => {
    for (let each = el; each && each !== page && each !== document.body; each = each.parentElement) {
      if (/^(auto|scroll)$/.test(getComputedStyle(each).overflowX)) return true;
    }
    return false;
  };
  const textOf = (el) => (el.getAttribute('aria-label') ?? el.textContent).replace(/\\s+/g, ' ').trim().slice(0, 60)
    || el.tagName.toLowerCase();
  const beyond = new Map();
  const labels = new Set();
  const look = (el, rect) => {
    if (rect.width === 0 || rect.height === 0) return;
    const over = Math.max(-rect.left, rect.right - edge);
    if (over > 0.5) beyond.set(el, Math.max(over, beyond.get(el) ?? 0));
  };
  for (const el of document.body.querySelectorAll('*')) {
    if (el.closest('option, textarea') || !shown(el) || scrolls(el)) continue;
    look(el, el.getBoundingClientRect());
    for (const node of el.childNodes) {
      if (node.nodeType !== Node.TEXT_NODE || !node.data.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      look(el, range.getBoundingClientRect());
      if (el instanceof SVGElement) continue;
      let box = el;
      while (/^(inline|contents)$/.test(getComputedStyle(box).display)) box = box.parentElement;
      labels.add(box);
    }
  }
  const found = [];
  const wide = page.scrollWidth - page.clientWidth;
  if (wide > 0) {
    const worst = [...beyond].sort((a, b) => b[1] - a[1])[0];
    found.push({ what: 'прокрутка вбок', text: worst ? textOf(worst[0]) : 'страница', over: wide });
  }
  for (const [el, over] of beyond) {
    // Из вложенных друг в друга — самый внутренний: он и есть причина.
    if ([...beyond.keys()].some((each) => each !== el && el.contains(each))) continue;
    found.push({ what: 'за краем окна', text: textOf(el), over: Math.ceil(over) });
  }
  for (const el of labels) {
    const over = el.scrollWidth - el.clientWidth;
    if (over > 0) found.push({ what: 'надпись шире места', text: textOf(el), over });
  }
  // Кнопки — под палец: от 44 px, и до соседней от 8 px вбок и вниз.
  const buttons = [...document.querySelectorAll('.btn, .basket-item')]
    .filter((el) => shown(el) && !scrolls(el))
    .map((el) => ({ el, rect: el.getBoundingClientRect() }));
  buttons.forEach(({ el, rect }, at) => {
    const small = 44 - Math.min(rect.width, rect.height);
    if (small > 0.5) found.push({ what: 'кнопка меньше 44 px', text: textOf(el), over: Math.ceil(small) });
    for (const other of buttons.slice(at + 1)) {
      const aside = Math.max(other.rect.left - rect.right, rect.left - other.rect.right);
      const below = Math.max(other.rect.top - rect.bottom, rect.top - other.rect.bottom);
      const near = 8 - Math.max(aside, below);
      if (near > 0.5) found.push({ what: 'кнопка вплотную к «' + textOf(other.el) + '»', text: textOf(el), over: Math.ceil(near) });
    }
  });
  return found;
})()`

/** Новые нарушения — строками отчёта. */
const fresh = []
const seenKnown = new Set()
let knownHits = 0

async function measure(screen, view) {
  for (const width of WIDTHS) {
    await resize(width, windowHeight(width))
    await settle()
    for (const { what, text, over } of await run(MEASURE)) {
      const known = KNOWN.find(
        (each) => each.screen === screen.name && each.width === width && each.what === what && each.text === text,
      )
      if (known) {
        seenKnown.add(known)
        knownHits++
      } else {
        fresh.push(`${screen.name} · ${VIEW_NAMES[view]} · ${width} px · ${what}: «${text}» — на ${over} px`)
      }
    }
  }
}

/**
 * Снимок всей высоты: окно растягивается до высоты страницы, чтобы полоса
 * демо и панель вкладок встали по краям, а не посреди снимка.
 */
async function shoot(screen, view, width) {
  let height = windowHeight(width)
  for (let pass = 0; pass < 3; pass++) {
    await resize(width, height)
    await settle()
    if (screen.window) await run('scrollTo(0, 0)')
    if (screen.window) break
    const full = await run('document.documentElement.scrollHeight')
    if (full <= height) break
    height = full
  }
  const part = screen.crop
    ? await run(`(() => { const { top, height } = ${screen.crop}.getBoundingClientRect(); return { y: top + scrollY, height }; })()`)
    : { y: 0, height }
  const { data } = await send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: true,
    clip: { x: 0, width, scale: 1, ...part },
  })
  writeFileSync(join(OUT, `${screen.name}-${view}-${width}.png`), Buffer.from(data, 'base64'))
}

// ─── Проход ────────────────────────────────────────────────────────────────

/** Один экран в одном виде: открыть, убедиться, что это он, замерить и снять. */
async function visit(screen, view) {
  await resize(360, windowHeight(360))
  let { path, title } = screen
  if (screen.link) {
    await openPath(screen.from)
    const link = await run(`(() => {
      const el = document.querySelector(${JSON.stringify(screen.link)});
      return el && { path: el.getAttribute('href').replace(/^.*#/, ''), title: el.textContent.trim() };
    })()`)
    if (!link) throw new Error(`на ${screen.from} нет ссылки на экран`)
    path = link.path
    title = link.title
  }
  await openPath(path)
  const opened = await run(`document.querySelector('#root h1').textContent.trim()`)
  if (opened !== title) throw new Error(`открылся «${opened}», а не «${title}»`)
  const demo = await run(`Boolean(document.querySelector('.demo-bar'))`)
  if (demo === Boolean(screen.own)) throw new Error(demo ? 'открылся в демо' : 'открылся не в демо')
  await screen.prepare?.()

  if (view === 'unfolded') {
    if (!(await run(`Boolean(document.querySelector('.fold__btn'))`))) return
    await unfoldAll()
  }
  await measure(screen, view)
  const common = SHOT_WIDTHS[view]
  const widths = screen.widths ? [...screen.widths, ...common.filter((each) => each >= DESKTOP_FROM)] : common
  for (const width of widths) await shoot(screen, view, width)
  console.log(`  снято: ${screen.name} · ${VIEW_NAMES[view]}`)
}

const asked = process.argv.slice(2)
const unknown = asked.filter((word) => !SCREENS.some((each) => each.name.startsWith(word)))
if (unknown.length > 0) {
  console.log(`Нет экрана: ${unknown.join(', ')}. Есть: ${SCREENS.map((each) => each.name).join(', ')}`)
  process.exit(1)
}
const chosen = SCREENS.filter((each) => asked.length === 0 || asked.some((word) => each.name.startsWith(word)))

let server
let browser
let profile

try {
  mkdirSync(OUT, { recursive: true })
  // Прошлые снимки этих экранов — прочь: упавший экран не должен выглядеть снятым.
  for (const file of readdirSync(OUT)) {
    if (chosen.some((each) => new RegExp(`^${each.name}-(open|unfolded)-\\d+\\.png$`).test(file))) rmSync(join(OUT, file))
  }

  server = await startServer()
  profile = mkdtempSync(join(tmpdir(), 'shots-'))
  browser = startBrowser(profile)
  await connect(await pageSocket())
  for (const domain of ['Runtime', 'Page', 'Network', 'Log']) await send(`${domain}.enable`)
  await send('Page.addScriptToEvaluateOnNewDocument', { source: PIN_CLOCK })
  await send('Page.addScriptToEvaluateOnNewDocument', { source: DROP_TYPED })
  // Тема и анимация — не от настроек компьютера, на котором снимают.
  await send('Emulation.setEmulatedMedia', {
    features: [
      { name: 'prefers-color-scheme', value: 'light' },
      { name: 'prefers-reduced-motion', value: 'reduce' },
    ],
  })

  // Сначала все экраны как открылись, потом раскрытые: что раскрыто, помнит
  // устройство, а блок с одним ключом бывает на двух экранах.
  const views = ['open', 'unfolded']
  const inDemo = chosen.filter((each) => !each.own)
  const passes = [
    ...views.flatMap((view) => inDemo.filter((each) => !each.writes).map((screen) => ({ screen, view }))),
    ...inDemo.filter((each) => each.writes).flatMap((screen) => views.map((view) => ({ screen, view }))),
  ]
  const pass = async ({ screen, view }) => {
    try {
      await visit(screen, view)
    } catch (failure) {
      problems.push(`${screen.name} · ${VIEW_NAMES[view]}: ${failure.message}`)
    }
  }
  for (const screen of chosen.filter((each) => each.own)) for (const view of views) await pass({ screen, view })
  if (passes.length > 0) await enterDemo()
  for (const each of passes) await pass(each)
} catch (failure) {
  problems.push(failure instanceof Error ? failure.message : String(failure))
} finally {
  socket?.close()
  browser?.kill()
  await server?.close()
}

// Браузер отпускает профиль не мгновенно: на Windows удаление сразу падает.
await sleep(500)
if (profile) {
  try {
    rmSync(profile, { recursive: true, force: true })
  } catch {
    // Уберётся с временными файлами.
  }
}

if (fresh.length > 0) {
  console.log('\nВёрстка вылезла:')
  for (const each of fresh) console.log(`  ${each}`)
}
if (problems.length > 0) {
  console.log('\nОшибки:')
  for (const each of problems) console.log(`  ${each}`)
}
const gone = KNOWN.filter((each) => chosen.some((screen) => screen.name === each.screen) && !seenKnown.has(each))
if (gone.length > 0 && problems.length === 0) {
  console.log('\nИзвестного нарушения больше нет — уберите из KNOWN:')
  for (const each of gone) console.log(`  ${each.screen} · ${each.width} px · ${each.what}: «${each.text}»`)
}

const bad = fresh.length > 0 || problems.length > 0
console.log(
  `\n${bad ? 'Снимки не прошли' : 'Снимки готовы'}: экранов ${chosen.length}, новых нарушений ${fresh.length}, ` +
    `известных ${knownHits}, ошибок ${problems.length}. Картинки — в shots/`,
)
process.exit(bad ? 1 : 0)
