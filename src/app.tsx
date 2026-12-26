import { useEffect } from 'react'
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom'
import { config } from './app/config.ts'
import { db, sync } from './app/core.ts'
import { RECEIPT_ROUTE } from './modules/receipts/link.ts'
import { reminders } from './notify.ts'
import { CoreProvider } from './shared/ui/core.tsx'
import { Layout, type Tab } from './shared/ui/Layout.tsx'
import { Ask } from './screens/Ask.tsx'
import { Books } from './screens/Books.tsx'
import { Capital } from './screens/Capital.tsx'
import { Debts } from './screens/Debts.tsx'
import { Entries } from './screens/Entries.tsx'
import { Help } from './screens/Help.tsx'
import { Import } from './screens/Import.tsx'
import { Month } from './screens/Month.tsx'
import { ReceiptLink } from './screens/ReceiptLink.tsx'
import { Receipts } from './screens/Receipts.tsx'
import { Room } from './screens/Room.tsx'
import { Settings } from './screens/Settings.tsx'

/**
 * Роутинг через хеш: на GitHub Pages обычные пути дают 404 при обновлении
 * страницы — сервер ищет файл, которого нет. Всё после # до сервера не доходит.
 *
 * Синхронизация запускается здесь, один раз на приложение: проход идёт по
 * таймеру и по событиям и не зависит от того, какой экран открыт. Не настроена —
 * проход ничего не делает и в сеть не ходит (Р-11: подключается в Этапе 1).
 *
 * Общий интерфейс ядра — шапка, «Настройки синхронизации», «Что нового» —
 * берёт базу и синхронизацию из `CoreProvider` (Я-03 «FamilyCore»); вкладки —
 * пропсом: их названия у приложения свои.
 */
const TABS: readonly Tab[] = [
  // Внизу — то, что открывают каждый день. «Счета и категории» туда не идут:
  // их заводят один раз, и они живут ссылкой из шапки.
  { to: '/', name: 'Месяц', end: true },
  { to: '/entries', name: 'Операции', end: false },
  { to: '/debts', name: 'Долги', end: false },
  // Капитал открывают раз в месяц, но это второй главный вопрос приложения
  // — «сколько у меня всего» (Р-07), и отдельной ссылкой из шапки он бы потерялся.
  { to: '/capital', name: 'Капитал', end: false },
]

export function App() {
  useEffect(() => sync?.startAutoSync(), [])
  // Звонок (Р-77): план будильников следует за записями. Не включён — в сеть
  // не ходит, в демо его нет.
  useEffect(() => reminders.bell?.start(), [])

  return (
    <CoreProvider value={{ config, db, sync }}>
      <HashRouter>
        <Routes>
          <Route path="/" element={<Layout tabs={TABS} />}>
            <Route index element={<Month />} />
            {/* Справочники учёта: заводят один раз, правят редко — потому
                ссылкой из шапки «Месяца», а не вкладкой. */}
            <Route path="entries" element={<Entries />} />
            {/* Долги: люди с итогом снаружи, комната — своим адресом,
                чтобы на неё можно было вернуться ссылкой (Р-30). */}
            <Route path="debts" element={<Debts />} />
            <Route path="debts/:roomId" element={<Room />} />
            <Route path="capital" element={<Capital />} />
            <Route path="import" element={<Import />} />
            {/* «Чек» (Р-104): вход — кнопкой с «Месяца» и «Операций», не вкладкой. */}
            <Route path="receipts" element={<Receipts />} />
            <Route path="books" element={<Books />} />
            <Route path="settings" element={<Settings />} />
            {/* Справка: вход — «?» в шапке «Месяца». */}
            <Route path="help" element={<Help />} />
            {/* «Спросить ИИ» — не вкладка: вход значком в шапке «Месяца»
                (Я-50 «FamilyCore»). */}
            <Route path="ai" element={<Ask />} />
            {/* Чек по ссылке из беседы (Р-65): данные — в адресе. До `*`:
                иначе незнакомый адрес увёл бы на «Месяц» и стёр их. */}
            <Route path={`${RECEIPT_ROUTE}/:data`} element={<ReceiptLink />} />
            {/* Незнакомый адрес — на главный: приложение открывается,
                а не показывает пустоту. */}
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </HashRouter>
    </CoreProvider>
  )
}
