// Run only after installing the example APK containing Layout Check.
// Generated fixtures only. Restarts Pictor, never clears app data or touches galleries.
import { execFileSync } from 'node:child_process'

const app = 'dev.pictor.example'
const adb = (...args) => execFileSync('adb', args, { encoding: 'utf8', timeout: 20000 })
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const xmlPath = '/data/local/tmp/pictor-layout-ui.xml'
function tapLabel(label) {
  const focus = adb('shell', 'dumpsys', 'window')
  if (!focus.split('\n').some((line) => line.includes('mCurrentFocus') && line.includes(app))) throw Error('Pictor not foreground')
  adb('shell', 'uiautomator', 'dump', xmlPath)
  const xml = adb('exec-out', 'cat', xmlPath)
  const node = [...xml.matchAll(/<node\b[^>]*>/g)].map((m) => m[0]).find((n) => n.includes(`text="${label}"`) || n.includes(`content-desc="${label}"`))
  const bounds = node?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)
  if (!bounds) throw Error(`Missing control: ${label}`)
  const [, x1, y1, x2, y2] = bounds.map(Number)
  adb('shell', 'input', 'tap', String(Math.round((x1 + x2) / 2)), String(Math.round((y1 + y2) / 2)))
}

const stress = process.argv.includes('--stress')
const all = process.argv.includes('--all')
const pipeline = process.argv.includes('--pipeline')
for (const preset of pipeline ? ['pipeline'] : stress ? ['stress'] : all ? ['all'] : ['1', '2v', '2h', '3v', '4grid', '6grid']) {
  adb('shell', 'am', 'force-stop', app)
  adb('shell', 'am', 'start', '-W', '-n', `${app}/.MainActivity`)
  await pause(1000)
  const pid = adb('shell', 'pidof', app).trim()
  if (!/^\d+$/.test(pid)) throw Error('Invalid Pictor PID')
  tapLabel(pipeline ? 'Pipeline Check' : 'Layout Check')
  await pause(300)
  tapLabel(pipeline ? 'RUN PIPELINE CHECK' : stress ? 'EXPORT STRESS' : `RUN ${preset.toUpperCase()}`)
  const deadline = Date.now() + 180000
  let complete = false
  let lastCount = 0
  while (Date.now() < deadline) {
    await pause(1000)
    if (adb('shell', 'pidof', app).trim() !== pid) throw Error(`${preset}: process exited; INVALID`)
    if (!adb('shell', 'dumpsys', 'window').split('\n').some((line) => line.includes('mCurrentFocus') && line.includes(app))) throw Error(`${preset}: lost foreground; INVALID`)
    const log = adb('logcat', '-d', `--pid=${pid}`, '-v', 'brief', '-s', 'ReactNativeJS:I', '*:S')
    const prefix = pipeline ? 'PIPELINECHECK ' : 'LAYOUTCHECK '
    const records = log.split('\n').filter((line) => line.includes(prefix)).map((line) => JSON.parse(line.split(prefix)[1]))
    const count = records.filter((r) => r.stress).at(-1)?.stress ?? 0
    if (count > lastCount) {
      lastCount = count
      const memory = adb('shell', 'dumpsys', 'meminfo', app)
      console.log(JSON.stringify({ pid, exports: count, memory: memory.split('\n').filter((line) => /TOTAL PSS:|TOTAL RSS:|Graphics:|Native Heap:|Java Heap:/.test(line)).map((line) => line.trim()) }))
    }
    const verdict = records.find((r) => r.verdict)
    if (!verdict) continue
    for (const record of records) console.log(JSON.stringify({ pid, ...record }))
    const expected = pipeline ? 17 : stress ? 60 : all ? 24 : 4
    if (verdict.verdict !== 'PASS' || verdict.cases !== expected || (!stress && records.filter((r) => pipeline ? r.id : all ? r.preset : r.preset === preset).length !== expected)) throw Error(`${preset}: failed or incomplete`)
    complete = true
    break
  }
  if (!complete) throw Error(`${preset}: timed out; INVALID`)
}
console.log(pipeline ? 'COMPLETE: GPU preview vs encoded production export, 17 pipeline cases.' : stress ? 'COMPLETE: 60 production exports in one process.' : all ? 'COMPLETE: 24 Layout cases in one process, including cell edges.' : 'COMPLETE: six fresh-process presets, 24 cases, including cell edges.')
