/**
 * Части прогона: `npm run smoke` собирает приложение один раз и ведёт
 * несколько частей сразу, каждую — своим процессом: свой браузер, профиль,
 * порты и своя пустая база. Сценарии почти всё время ждут экран, поэтому
 * части делят и две-четыре ядра машины GitHub.
 *
 * Список частей — `PARTS` внизу `smoke.mjs`. Этот файл о приложении ничего
 * не знает: у приложений семьи он одинаковый.
 *
 *   npm run smoke                 все части
 *   npm run smoke -- plans        одна часть (или несколько через пробел),
 *                                 одна — с выводом сразу, а не в конце
 *   SMOKE_LIMIT=600 npm run smoke предел времени части, секунд
 *   SMOKE_JOBS=2 npm run smoke    сколько частей вести разом
 */

import { fork } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/** Имя части, которую ведёт этот процесс. Пусто — процесс главный. */
const PART = process.env.SMOKE_PART_CHILD ?? ''

/** Предел времени одной части. Обычная — полторы минуты: дольше — это уже зависла. */
const LIMIT_S = Number(process.env.SMOKE_LIMIT) || 300

const IS_SCENARIO = /scenario$/i

/**
 * Сценарии файла, которые не запустит ни одна часть, и те, что запустятся
 * дважды. Вошедший — назван в `PARTS` или вызван из вошедшего. Без этой
 * проверки забытый сценарий молчал бы: прогон зелёный, а экран не проверен.
 */
function strayScenarios(source, parts) {
  const bodies = new Map()
  for (const found of source.matchAll(/^(?:async )?function (\w*scenario)\b|^const (\w*scenario) =/gim)) {
    const end = source.indexOf('\n}', found.index)
    const body = source.slice(found.index + found[0].length, end < 0 ? undefined : end)
    bodies.set(found[1] ?? found[2], body.replace(/^\s*(\/\/|\/?\*).*$/gm, ''))
  }

  const steps = Object.values(parts).flat()
  const listed = steps.map((step) => step.name).filter((name) => bodies.has(name))
  const called = new Set()
  const visit = (text) => {
    for (const [, name] of text.matchAll(/\b(\w*scenario)\(/gi)) {
      if (called.has(name)) continue
      called.add(name)
      visit(bodies.get(name) ?? '')
    }
  }
  for (const step of steps) visit(bodies.get(step.name) ?? String(step))

  return {
    forgotten: [...bodies.keys()].filter((name) => !listed.includes(name) && !called.has(name)),
    twice: listed.filter((name, i) => called.has(name) || listed.indexOf(name) !== i),
  }
}

/**
 * Главный процесс: сборка, части, общий итог — и выход; отсюда он не
 * возвращается. Процессу части отдаёт её шаги.
 */
export async function splitRun(url, parts, build) {
  if (PART) return parts[PART]

  const file = fileURLToPath(url)
  const names = Object.keys(parts)
  const asked = process.argv.slice(2)
  const unknown = asked.filter((name) => !names.includes(name))
  if (unknown.length > 0) stop(`Нет такой части: ${unknown.join(', ')}. Есть: ${names.join(', ')}`)

  const { forgotten, twice } = strayScenarios(readFileSync(file, 'utf8'), parts)
  if (forgotten.length > 0) {
    stop(`Сценарий не вошёл ни в одну часть и не проверялся бы: ${forgotten.join(', ')}. Впишите его в PARTS внизу файла прогона`)
  }
  if (twice.length > 0) stop(`Сценарий запустился бы дважды: ${twice.join(', ')}. Оставьте его в PARTS один раз`)

  const started = Date.now()
  await build()

  const chosen = asked.length > 0 ? names.filter((name) => asked.includes(name)) : names
  const queue = [...chosen]
  const results = []
  const jobs = Number(process.env.SMOKE_JOBS) || chosen.length
  await Promise.all(
    Array.from({ length: Math.min(jobs, chosen.length) }, async () => {
      while (queue.length > 0) results.push(await runChild(file, queue.shift(), chosen.length === 1))
    }),
  )

  // Итог — в самом низу: в журнале CI первым видно его.
  const bad = results.filter((each) => each.bad)
  console.log(`\n${'═'.repeat(60)}`)
  for (const name of chosen) {
    const each = results.find((result) => result.name === name)
    console.log(`${each.bad ? 'НЕТ ' : '  ok'} часть ${name}: проверок ${each.checks}, ${each.seconds} с`)
    for (const what of each.wrong) console.log(`       ${what}`)
  }
  const total = results.reduce((sum, each) => sum + each.checks, 0)
  const time = `${Math.round((Date.now() - started) / 1000)} с со сборкой`
  console.log(
    bad.length > 0
      ? `\nПрогон не прошёл: не сошлось в частях — ${bad.map((each) => each.name).join(', ')}; проверок ${total}, ${time}\nОдна часть отдельно: npm run smoke -- ${bad[0].name}`
      : `\nПрогон прошёл: ${total} проверок, ошибок нет, ${time}`,
  )
  process.exit(bad.length > 0 ? 1 : 0)
}

function stop(message) {
  console.error(message)
  process.exit(1)
}

/** Одна часть своим процессом. Вывод копится и печатается целиком, чтобы части не перемешались. */
function runChild(file, name, live) {
  return new Promise((done) => {
    const started = Date.now()
    const child = fork(file, [], { env: { ...process.env, SMOKE_PART_CHILD: name }, silent: true })
    let text = ''
    let report = null
    let killed = false

    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8')
      stream.on('data', (piece) => {
        if (live) process.stdout.write(piece)
        else text += piece
      })
    }
    child.on('message', (message) => (report = message))

    // Предел часть держит сама и сама рассказывает, где застряла. Этот — на случай, если молчит и она.
    const guard = setTimeout(() => {
      killed = true
      child.kill('SIGKILL')
    }, (LIMIT_S + 60) * 1000)

    child.on('close', (code, signal) => {
      clearTimeout(guard)
      if (!live) console.log(`\n── Часть ${name} ${'─'.repeat(40)}\n${text.trimEnd()}`)
      const wrong = [...(report?.failed ?? []), ...(report?.problems ?? [])]
      if (killed) wrong.push(`часть зависла и снята через ${LIMIT_S + 60} с`)
      else if (!report) wrong.push(`процесс части кончился без отчёта: код ${code}, сигнал ${signal ?? 'нет'}`)
      done({
        name,
        bad: code !== 0 || !report || wrong.length > 0,
        checks: report?.checks ?? 0,
        wrong,
        seconds: Math.round((Date.now() - started) / 1000),
      })
    })
  })
}

/**
 * Процесс части: шаги подряд, не дольше предела. Сценарий без единой
 * проверки — тоже ошибка: значит, он кончился раньше, чем начал.
 */
export async function runSteps(steps, checks) {
  let late
  let now = ''
  const limit = new Promise((_, fail) => {
    late = setTimeout(() => {
      const last = checks.at(-1)?.what ?? 'ни одной'
      fail(new Error(`часть не уложилась в ${LIMIT_S} с: шаг ${now}, последняя проверка — ${last}`))
    }, LIMIT_S * 1000)
  })
  try {
    for (const step of steps) {
      now = step.name || 'без имени'
      const before = checks.length
      await Promise.race([step(), limit])
      if (IS_SCENARIO.test(step.name) && checks.length === before) throw new Error(`${step.name}: ни одной проверки`)
    }
  } finally {
    clearTimeout(late)
  }
}

/** Процесс части: отдаёт итог главному и дожидается, пока вывод уйдёт. */
export async function reportPart(checks, problems) {
  const failed = checks.filter((each) => !each.passed).map((each) => each.what)
  await new Promise((done) => process.send({ checks: checks.length, failed, problems }, done))
  await new Promise((done) => process.stdout.write('', done))
}

// Главного процесса не стало (Ctrl+C, предел времени агента) — часть не остаётся одна.
if (PART) process.on('disconnect', () => process.exit(1))
