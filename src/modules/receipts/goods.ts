/**
 * Товарные категории строк чеков (Р-63, п. 3): стартовый список, свои,
 * переименование и архив.
 *
 * Это не категории учёта (Р-05): те говорят, на что ушла операция, эти —
 * на что ушли деньги внутри покупки. Правила — по устройству правил
 * категорий учёта (`categoryProblem` / `categoryToWrite`), но своими
 * функциями: модуль чеков учёта не знает (`CLAUDE.md`).
 *
 * Что здесь важно и почему:
 *
 * — **Стартовая получает запись, когда её впервые тронули** — взяла строка
 *   чека, переименовал или убрал в архив человек. Id — из названия
 *   (`starterGoodsId`, как справочник «Трапезы», Р-12): второе устройство,
 *   тронувшее ту же стартовую, напишет ту же запись, а не двойника.
 * — **Список на всех один** (`goodsChoices`): по нему собирается промпт,
 *   идёт разбор чека и рисуется экран. Архивная из выбора уходит, а строки
 *   прежних чеков на неё ссылаются по-прежнему: запись не удаляется.
 * — **«Прочее» не переименовывается и в архив не уходит**: в неё падает
 *   всё, что беседа назвала не из списка.
 */

import { nowIso } from '../../shared/core/dates.ts'
import { ulid } from '../../shared/core/id.ts'
import { sameText } from '../../shared/core/importing.ts'
import type { GoodsCategory } from '../../app/model.ts'

/** Куда идёт строка, чью товарную категорию беседа назвала не из списка. */
export const OTHER_GOODS = 'Прочее'

/**
 * Стартовые товарные категории (Р-63, п. 3) — те же отделы, что «Покупки»
 * «Трапезы». «Прочее» — последней: в неё уходит всё, что не узнано.
 */
export const GOODS_CATEGORIES: readonly string[] = [
  'Овощи и фрукты',
  'Мясо и рыба',
  'Молочное и яйца',
  'Хлеб и выпечка',
  'Бакалея',
  'Заморозка',
  'Напитки',
  'Сладкое',
  'Алкоголь',
  'Бытовая химия',
  'Гигиена',
  'Для дома',
  'Готовая еда',
  'Животным',
  OTHER_GOODS,
]

/**
 * Id стартовой категории — из названия, а не случайный: два устройства,
 * впервые взявшие «Молочное и яйца», заведут одну запись, а не две.
 */
export function starterGoodsId(name: string): string {
  return `goods-${name.trim().toLocaleLowerCase('ru').replace(/\s+/g, '-')}`
}

/** Id «Прочего» — её одну правила не отпускают. */
export const OTHER_GOODS_ID = starterGoodsId(OTHER_GOODS)

/** Запись стартовой категории — какой её заводит первое касание. Порядок — место в константе. */
export function starterGoodsRecord(name: string, now: string): GoodsCategory {
  return { id: starterGoodsId(name), updatedAt: now, name, order: GOODS_CATEGORIES.indexOf(name) }
}

/** Товарная категория, которую можно выбрать. `record` — null: стартовая, записи ещё нет. */
export type GoodsChoice = { id: string; name: string; record: GoodsCategory | null }

/** Порядок в списке: у записи — её `order`, у стартовой без записи — место в константе. */
function orderOf(choice: GoodsChoice): number {
  return choice.record?.order ?? GOODS_CATEGORIES.indexOf(choice.name)
}

/**
 * Какие товарные категории есть: стартовые — кроме тех, чья запись
 * переименована, убрана в архив или удалена, — и свои живые записи
 * (переименованная стартовая — среди них, новым именем). По этому списку
 * собирается промпт, идёт разбор и рисуется экран. Порядок — `order`,
 * у стартовых без записи — место в константе, свои — после; «Прочее» — последней.
 */
export function goodsChoices(list: readonly GoodsCategory[]): GoodsChoice[] {
  const byId = new Map(list.map((each) => [each.id, each]))
  const starters: GoodsChoice[] = []
  for (const name of GOODS_CATEGORIES) {
    const id = starterGoodsId(name)
    const record = byId.get(id)
    if (!record) starters.push({ id, name, record: null })
    else if (!record.deleted && !record.archived && sameText(record.name, name)) starters.push({ id, name: record.name, record })
  }
  const taken = new Set(starters.map((each) => each.id))
  const own: GoodsChoice[] = list
    .filter((each) => !each.deleted && !each.archived && !taken.has(each.id))
    .map((each) => ({ id: each.id, name: each.name, record: each }))
  const all = [...starters, ...own]
  const rest = all
    .filter((each) => each.id !== OTHER_GOODS_ID)
    .sort((a, b) => orderOf(a) - orderOf(b) || a.name.localeCompare(b.name, 'ru'))
  return [...rest, ...all.filter((each) => each.id === OTHER_GOODS_ID)]
}

/** Убранные в архив: из выбора ушли, строки прежних чеков на них ссылаются. */
export function archivedGoods(list: readonly GoodsCategory[]): GoodsCategory[] {
  return list
    .filter((each) => !each.deleted && each.archived === true)
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, 'ru'))
}

// ─── Правила ───────────────────────────────────────────────────────────────

/** Название на экран и в базу: без пробелов по краям и без двойных внутри. */
function cleanName(name: string): string {
  return name.trim().replace(/\s+/g, ' ')
}

const OTHER_LOCKED = `в «${OTHER_GOODS}» падает всё, что не узнано из списка, — её не переименовать и не убрать`

/**
 * Почему название не годится — или null. Двойник ищется среди живых,
 * стартовых и своих, и в архиве: архивную возвращают, а не заводят вторую.
 */
export function goodsProblem(list: readonly GoodsCategory[], name: string, selfId?: string): string | null {
  const clean = cleanName(name)
  if (!clean) return 'у товарной категории нет названия'
  if (selfId === OTHER_GOODS_ID) return OTHER_LOCKED
  if (goodsChoices(list).some((each) => each.id !== selfId && sameText(each.name, clean))) {
    return `товарная категория «${clean}» уже есть`
  }
  if (archivedGoods(list).some((each) => each.id !== selfId && sameText(each.name, clean))) {
    return `товарная категория «${clean}» лежит в архиве — верните её, а не заводите вторую`
  }
  return null
}

/** Номер своей: после всех стартовых и после последней записи. */
function nextGoodsOrder(list: readonly GoodsCategory[]): number {
  const orders = list.filter((each) => !each.deleted).map((each) => each.order)
  return Math.max(GOODS_CATEGORIES.length - 1, ...orders) + 1
}

/** Запись категории по id: из базы, а у стартовой без записи — заведённая сейчас. */
function recordOf(list: readonly GoodsCategory[], id: string): GoodsCategory | null {
  const found = list.find((each) => each.id === id && !each.deleted)
  if (found) return found
  const name = GOODS_CATEGORIES.find((each) => starterGoodsId(each) === id)
  return name ? starterGoodsRecord(name, nowIso()) : null
}

export type GoodsWrite = { record: GoodsCategory } | { problem: string }

/**
 * Новая своя категория (`id` не задан) или переименование. Список — свежее
 * чтение базы (Р-60): второй быстрый тап «Добавить» видит первую запись.
 * Переименование стартовой без записи заводит её запись с id из названия.
 */
export function goodsToWrite(list: readonly GoodsCategory[], name: string, id?: string): GoodsWrite {
  const problem = goodsProblem(list, name, id)
  if (problem) return { problem }
  if (id === undefined) {
    return { record: { id: ulid(), updatedAt: nowIso(), name: cleanName(name), order: nextGoodsOrder(list) } }
  }
  const record = recordOf(list, id)
  if (!record) return { problem: 'такой товарной категории нет — её удалили на другом устройстве' }
  return { record: renamedGoods(record, name) }
}

/** Та же товарная категория под другим именем. Годится ли имя — `goodsProblem`. */
export function renamedGoods(record: GoodsCategory, name: string): GoodsCategory {
  return { ...record, updatedAt: nowIso(), name: cleanName(name) }
}

/**
 * В архив (`value` — true) или назад. Стартовая без записи получает запись
 * с `archived: true` и id из названия. Вернуть нельзя, если живая с тем же
 * названием уже есть — тогда их стало бы две.
 */
export function goodsArchiveToWrite(list: readonly GoodsCategory[], id: string, value: boolean): GoodsWrite {
  if (id === OTHER_GOODS_ID) return { problem: OTHER_LOCKED }
  const record = recordOf(list, id)
  if (!record) return { problem: 'такой товарной категории нет — её удалили на другом устройстве' }
  const next: GoodsCategory = { ...record, updatedAt: nowIso() }
  if (value) {
    next.archived = true
    return { record: next }
  }
  if (goodsChoices(list).some((each) => each.id !== id && sameText(each.name, record.name))) {
    return { problem: `товарная категория «${record.name}» уже есть — переименуйте ту, прежде чем возвращать эту` }
  }
  delete next.archived
  return { record: next }
}
