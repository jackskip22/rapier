import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {receiveFeedback} from '../feedback-server.js';

class LocalD1 {
  constructor() {
    this.db = new DatabaseSync(':memory:');
    this.db.exec("CREATE TABLE feedback (id TEXT NOT NULL PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('bug','idea','other')), message TEXT NOT NULL, version TEXT NOT NULL, source TEXT NOT NULL, received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);" +
      'CREATE TABLE feedback_rate (bucket INTEGER NOT NULL, identity TEXT NOT NULL, count INTEGER NOT NULL CHECK(count >= 1), PRIMARY KEY (bucket,identity));');
    this.serial = Promise.resolve(); this.race = null; this.pruneFails = false; this.pruneHangs = false;
  }
  prepare(sql) {
    const db = this.db, self = this;
    return {bind: (...args) => ({sql, args,
      first: async () => db.prepare(sql).get(...args) ?? null,
      run: async () => {
        if (sql.startsWith('DELETE FROM feedback_rate')) {
          if (self.pruneHangs) return new Promise(() => {});
          if (self.pruneFails) throw Error('synthetic prune failure');
        }
        return {success: true, meta: {changes: db.prepare(sql).run(...args).changes}};
      }})};
  }
  async batch(stmts) {
    const job = () => {
      if (this.race) {
        const r = this.race; this.race = null;
        this.db.prepare('INSERT INTO feedback(id,kind,message,version,source) VALUES(?,?,?,?,?)')
          .run(r.id, r.kind, r.message, r.version, r.source);
      }
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const out = stmts.map(({sql, args}) => {
          const st = this.db.prepare(sql);
          return /^\s*SELECT\s/i.test(sql) ? {success: true, results: st.all(...args)}
            : {success: true, results: [], meta: {changes: st.run(...args).changes}};
        });
        this.db.exec('COMMIT'); return out;
      } catch (err) { this.db.exec('ROLLBACK'); throw err; }
    };
    const out = this.serial.then(job, job);
    this.serial = out.then(() => {}, () => {});
    return out;
  }
  get rows() { return new Map(this.db.prepare('SELECT * FROM feedback').all().map(r => [r.id, r])); }
  charged() { return this.db.prepare('SELECT COALESCE(SUM(count),0) n FROM feedback_rate').get().n; }
  fail() { this.db.exec("CREATE TRIGGER fail_insert BEFORE INSERT ON feedback BEGIN SELECT RAISE(ABORT,'synthetic'); END;"); }
  heal() { this.db.exec('DROP TRIGGER fail_insert'); }
}
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const input = (n, message='synthetic local fixture') =>
  ({id:id(n),kind:'bug',message,version:'1.2.53',source:'website'});
async function send(db, body, opts={}) {
  const req = new Request('https://rapier.website/api/feedback',{
    method:'POST',headers:{origin:opts.origin||'https://rapier.website',
    'content-type':'application/json','CF-Connecting-IP':'192.0.2.1'},
    body:typeof body==='string'?body:JSON.stringify(body)});
  const res = await receiveFeedback(req, {FEEDBACK_DB:db}, opts.ctx);
  return {status:res.status,json:await res.json()};
}
const db = new LocalD1();
for (const missing of [undefined, null, '', 0]) {
  const rejected = await send(db,{...input(90),id:missing});
  assert.equal(rejected.status,400,'every report needs a v4 client receipt ID');
  assert.equal(rejected.json.received,undefined);
}
assert.equal(db.rows.size,0,'rejected submissions did not persist');
assert.equal(db.charged(),0,'rejected submissions did not consume rate quota');
const first = await send(db,input(1));
assert.deepEqual(first,{status:200,json:{received:true,id:id(1)}});
const rateAfterFirst = db.charged();
assert.equal(rateAfterFirst,1);
assert.deepEqual(await send(db,input(1)), first,'identical retry reuses receipt');
assert.equal(db.charged(),rateAfterFirst,
  'existing ID returns before rate increment');
const changed = await send(db,input(1,'new report should never reuse first receipt'));
assert.equal(changed.status,409,'changed payload with same ID cannot be confirmed');
assert.equal(changed.json.received,undefined);
assert.equal(db.rows.get(id(1)).message,'synthetic local fixture','stored data preserved');
assert.equal((await send(db,input(2))).status,200);
assert.equal((await send(db,input(3))).status,200);
assert.equal((await send(db,input(4))).status,200);
assert.equal((await send(db,input(5))).status,429,'fifth distinct report rate limited');
assert.equal((await send(db,input(1))).status,200,'existing receipt after rate exhaustion');
assert.equal((await send(db,{...input(6),id:'not-a-v4-uuid'})).status,400);
assert.equal((await send(db,{...input(6),kind:'invalid'})).status,400);
assert.equal((await send(db,input(6),{origin:'https://other.example'})).status,403);
assert.equal((await send(db,{...input(6),message:'x'.repeat(7000)})).status,413);
const racing = new LocalD1();
racing.race = {...input(7),message:'other saved payload'};
const racer = await send(racing,input(7));
assert.equal(racer.status,409,'race after initial SELECT cannot attach wrong stored payload');
assert.equal(racing.rows.get(id(7)).message,'other saved payload');
const noDb = await receiveFeedback(new Request('https://rapier.website/api/feedback',{
 method:'POST',headers:{origin:'https://rapier.website','content-type':'application/json'},
 body:JSON.stringify(input(8))}),{});
assert.equal(noDb.status,503);
const twin = new LocalD1();
assert.deepEqual((await Promise.all([send(twin,input(20)),send(twin,input(20))])).map(r=>r.status),[200,200]);
assert.equal(twin.charged(),1); assert.equal(twin.rows.size,1);
const full = new LocalD1();
for (let n=30;n<34;n++) assert.equal((await send(full,input(n))).status,200);
assert.equal((await send(full,input(34))).status,429);
assert.equal(full.charged(),4); assert.equal(full.rows.size,4);
const broken = new LocalD1(); broken.fail();
assert.equal((await send(broken,input(40))).status,503);
assert.equal(broken.charged(),0); broken.heal();
assert.equal((await send(broken,input(40))).status,200); assert.equal(broken.charged(),1);
for (const mode of ['ok','fails','hangs']) {
  const d = new LocalD1(); d.pruneFails = mode==='fails'; d.pruneHangs = mode==='hangs';
  const waits = [];
  const r = await send(d,input(50),{ctx:{waitUntil:p=>waits.push(p)}});
  assert.deepEqual(r,{status:200,json:{received:true,id:id(50)}},'prune '+mode);
  assert.equal(waits.length,1,'prune handed to waitUntil');
  if (mode!=='hangs') await waits[0];
}
assert.equal((await send(new LocalD1(),input(51),{ctx:{waitUntil(){throw Error('x')}}})).status,200);
assert.equal((await send(new LocalD1(),input(52))).status,200,'no ctx: prune skipped, receipt kept');
console.log('PASS: retry/id-conflict/rate-limit/race/atomic-admission/prune (native SQLite, no network)');
