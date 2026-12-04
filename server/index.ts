import { createAi } from './ai.ts'
import { config } from './config.ts'
import { Db } from './db.ts'
import { seedFeeds } from './feeds.ts'
import { makeServer } from './http.ts'
import { startScheduler } from './jobs.ts'

if (!['127.0.0.1', '::1', 'localhost'].includes(config.host) && !config.password) {
  throw new Error('OTTO_PASSWORD ist für eine öffentliche oder private Netzwerkadresse erforderlich.')
}
const db = new Db(config.database)
seedFeeds(db)
const ask = createAi(db)
const server = makeServer(db, ask, config.password, undefined, config.origin)
let stop = () => {}
server.listen(config.port, config.host, () => {
  console.log(`Ottonews auf http://${config.host}:${config.port}`)
  if (config.scheduler) stop = startScheduler(db, ask)
})
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {
  stop()
  server.close(() => process.exit(0))
})
