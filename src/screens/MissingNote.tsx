import type { Missing } from '../modules/ledger/month.ts'
import { formatDate } from '../shared/core/dates.ts'
import { useAlarm } from './quiet.ts'

/** Чего не хватило, чтобы сумма вошла в итог. Молчать об этом нельзя (Р-04). */
export function MissingNote({ list }: { list: readonly Missing[] }) {
  const alarm = useAlarm()
  if (list.length === 0) return null
  const lines = list.map((each) => `${each.currency} на ${formatDate(each.date)}${each.count > 1 ? ` (${each.count})` : ''}`)
  return <p className={alarm}>В итог не вошло: нет курса {lines.join(', ')}.</p>
}
