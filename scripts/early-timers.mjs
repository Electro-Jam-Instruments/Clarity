// A LONG TIMER GOES OFF WHEN THE CHECK SAYS SO. A check of what happens after
// five minutes, or at the next health check, does not wait for it: the app's own
// timer is run now. Its length is the app's, and is checked as the app states it.
//
// earlyTimers() is put into a page as text (headless-devtest.mjs), and into a
// server with `node --import <this file>`, which listens for { run_timers_due: ms }.
export function earlyTimers (shortMs) {
  const g = globalThis
  const { setTimeout: set, clearTimeout: clear, setInterval: every, clearInterval: stop } = g
  const once = new Map(), again = new Map()
  g.setTimeout = (fn, ms = 0, ...args) => {
    const run = () => { once.delete(id); return typeof fn === 'function' ? fn(...args) : (0, eval)(fn) }
    const id = set(run, ms)
    once.set(id, { run, ms, at: Date.now() + Number(ms || 0) })
    return id
  }
  g.setInterval = (fn, ms, ...args) => { const id = every(fn, ms, ...args); again.set(id, { run: () => fn(...args), ms }); return id }
  g.clearTimeout = (id) => { once.delete(id); again.delete(id); clear(id) }
  g.clearInterval = (id) => { once.delete(id); again.delete(id); stop(id) }
  // How many short waits are still to end.
  g.__shortTimers = () => [...once.values()].filter(t => !(t.ms > shortMs)).length
  // Every timer that would go off within ms, now. Says how many.
  g.__runTimersDue = (ms) => {
    const due = [...once].filter(([, t]) => t.at - Date.now() <= ms)
    for (const [id, t] of due) { clear(id); t.run() }
    const next = [...again.values()].filter(t => t.ms <= ms)
    for (const t of next) t.run()
    return due.length + next.length
  }
}

if (typeof process !== 'undefined' && process.channel) {
  earlyTimers(0)
  process.on('message', (m) => { if (m?.run_timers_due) process.send({ timers_run: globalThis.__runTimersDue(m.run_timers_due) }) })
  process.channel.unref()
}
