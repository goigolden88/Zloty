import type { Missing } from '../modules/ledger/month.ts'
import { formatDate } from '../shared/core/dates.ts'

/** Чего не хватило, чтобы сумма вошла в итог. Молчать об этом нельзя (Р-04). */
export function MissingNote({ list }: { list: readonly Missing[] }) {
  if (list.length === 0) return null
  const lines = list.map((each) => `${each.currency} на ${formatDate(each.date)}${each.count > 1 ? ` (${each.count})` : ''}`)
  return <p className="error">В итог не вошло: нет курса {lines.join(', ')}.</p>
}
