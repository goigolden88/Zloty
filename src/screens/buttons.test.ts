import { describe, expect, it } from 'vitest'

/**
 * Сторож кнопок: у каждой `<button>` экранов есть `btn` — стиль приложения,
 * высота под палец — или класс из исключений, у которых стиль свой. Кнопка
 * без класса серая, системная, около 21 px: пальцем в неё не попасть.
 *
 * Исходники — через `import.meta.glob`: новый экран попадает под сторож сам.
 */

/** Кнопки со своим стилем: чип выбора и строка «Корзины». */
const OWN_STYLE = ['chip', 'basket-item']

function sources(): { name: string; text: string }[] {
  const files = import.meta.glob('./*.tsx', { query: '?raw', import: 'default', eager: true })
  return Object.entries(files as Record<string, string>).map(([name, text]) => ({ name, text }))
}

/** Открывающий тег целиком: `>` внутри фигурных скобок — стрелка, а не конец. */
function openingTag(text: string, from: number): string {
  let depth = 0
  for (let at = from; at < text.length; at++) {
    if (text[at] === '{') depth++
    if (text[at] === '}') depth--
    if (text[at] === '>' && depth === 0) return text.slice(from, at + 1)
  }
  return text.slice(from)
}

/** Наборы классов тега: у выбора из двух строк — оба, у строки-шаблона — её постоянная часть. */
function classSets(tag: string): string[][] {
  const found = /className=(?:"([^"]*)"|\{([^}]*(?:\$\{[^}]*\}[^}]*)*)\})/.exec(tag)
  if (!found) return []
  const [, plain, code = ''] = found
  const texts =
    plain !== undefined
      ? [plain]
      : code.trim().startsWith('`')
        ? [code.replace(/\$\{[^}]*\}/g, ' ').replace(/`/g, ' ')]
        : [...code.matchAll(/'([^']*)'|"([^"]*)"/g)].map((each) => each[1] ?? each[2] ?? '')
  return texts.map((each) => each.split(/\s+/).filter(Boolean))
}

/** Кнопки не в стиле приложения — «файл:строка». */
function strangers(name: string, text: string): string[] {
  return [...text.matchAll(/<button(?=[\s>])/g)].flatMap(({ index }) => {
    const sets = classSets(openingTag(text, index))
    const styled =
      sets.length > 0 && sets.every((set) => set.includes('btn') || (OWN_STYLE.some((own) => set.includes(own)) && !set.some((each) => each.startsWith('btn--'))))
    return styled ? [] : [`${name}:${text.slice(0, index).split('\n').length}`]
  })
}

describe('кнопки экранов', () => {
  it('каждая — с `btn` или из исключений', () => {
    const files = sources()
    expect(files.length).toBeGreaterThan(0)
    expect(files.flatMap(({ name, text }) => strangers(name, text))).toEqual([])
  })

  it('сторож видит кнопку без класса и модификатор без `btn`', () => {
    const bad = [
      '<p>',
      '<button type="button" onClick={() => go()}>',
      '<button type="button" className="btn--primary" onClick={() => go()}>',
      "<button className={on ? 'btn btn--primary' : 'big'}>",
      '<button className={`row ${kind}`}>',
      '<button onClick={() => go()}><i className="btn" /></button>',
    ].join('\n')
    expect(strangers('x', bad)).toEqual(['x:2', 'x:3', 'x:4', 'x:5', 'x:6'])
  })

  it('и пропускает стиль приложения и исключения', () => {
    const good = [
      '<button type="button" className="btn btn--danger" disabled={busy}>',
      "<button\n  onClick={() => go()}\n  className={on ? 'chip chip--on' : 'chip'}\n>",
      '<button className={`btn ${kind}`}>',
      '<button className="basket-item">',
    ].join('\n')
    expect(strangers('x', good)).toEqual([])
  })
})
