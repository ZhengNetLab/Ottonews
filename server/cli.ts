import { config } from './config.ts'
import { Db } from './db.ts'
import { collect, seedFeeds } from './feeds.ts'
import { createAi } from './ai.ts'
import { sourceQuality } from './analytics.ts'
import { collectJob, dailyJob } from './jobs.ts'

const command = process.argv[2]
const db = new Db(command === 'probe' ? ':memory:' : config.database)
try {
  seedFeeds(db)
  if (command === 'probe') console.log(JSON.stringify(await collect(db, { audit: true }), null, 2))
  else if (command === 'collect') { if ((await collectJob(db, true)).status === 'error') process.exitCode = 1 }
  else if (command === 'briefing') {
    const result = await dailyJob(db, createAi(db))
    if (['error', 'waiting'].includes(result.status)) process.exitCode = 1
  } else if (command === 'sources') console.log(JSON.stringify(sourceQuality(db), null, 2))
  else if (command === 'status') console.table(db.all('SELECT kind,day,status,detail,started,finished FROM jobs ORDER BY id DESC LIMIT 20'))
  else throw new Error('Verwendung: npm run ops -- <probe|collect|briefing|sources|status>')
} finally {
  db.sql.close()
}
