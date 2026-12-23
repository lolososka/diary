import {createServer} from 'node:http';
import {randomBytes,createHash,timingSafeEqual} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import pg from 'pg';

const hash = s => createHash('sha256').update(s).digest('hex');
const random = () => randomBytes(18).toString('base64url');
function ensure(ok, status=400) { if (!ok) throw Object.assign(new Error('Invalid request'),{status}); }
function clean(s,n) {
  ensure(typeof s==='string' && s.trim() && s.length<=n && !/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(s));
  return s.trim();
}
const schema = `
CREATE TABLE IF NOT EXISTS diary_clubs (
 id serial PRIMARY KEY, label text NOT NULL, setup_hash text UNIQUE NOT NULL);
CREATE TABLE IF NOT EXISTS diary_members (
 id serial PRIMARY KEY, club int NOT NULL REFERENCES diary_clubs, name text NOT NULL,
 device text NOT NULL UNIQUE, owner boolean NOT NULL DEFAULT false, active boolean NOT NULL DEFAULT true);
CREATE UNIQUE INDEX IF NOT EXISTS diary_handles ON diary_members(club,lower(name)) WHERE active;
CREATE TABLE IF NOT EXISTS diary_invites (
 digest text PRIMARY KEY, club int NOT NULL REFERENCES diary_clubs, expires timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS diary_messages (
 id serial PRIMARY KEY, club int NOT NULL REFERENCES diary_clubs, sender int NOT NULL REFERENCES diary_members,
 peer int REFERENCES diary_members, body text NOT NULL, sent timestamptz NOT NULL DEFAULT now(),
 nonce text NOT NULL, UNIQUE(sender,nonce));
CREATE INDEX IF NOT EXISTS diary_history ON diary_messages(club,id DESC);
CREATE TABLE IF NOT EXISTS diary_feedback (
 member int REFERENCES diary_members, teacher text NOT NULL,
 vote smallint NOT NULL CHECK(vote IN (-1,1)), PRIMARY KEY(member,teacher));
CREATE INDEX IF NOT EXISTS diary_teachers ON diary_feedback(teacher);
`;

// Database adapter: a pg Pool in production, an isolated Postgres instance for tests.
export async function makeApp(db,setupCode,label) {
  ensure(/^[A-Za-z0-9_+\/-]{20,98}={0,2}$/.test(setupCode));
  label=clean(label,48);
  await db.exec(schema);
  const rows=async(sql,...a)=>(await db.query(sql,a)).rows;
  const one=async(...args)=>(await rows(...args))[0];
  const limits=new Map();
  function limit(key,max) {
    const now=Date.now();
    let bucket=limits.get(key);
    if (!bucket || bucket.end<=now) {
      if (limits.size>=10000) {
        for(const [k,v] of limits) if(v.end<=now) limits.delete(k);
        ensure(limits.size<10000,429);
      }
      limits.set(key,bucket={end:now+60000,count:0});
    }
    ensure(++bucket.count<=max,429);
  }
  async function api(op,token,b) {
    ensure(/^[A-Za-z0-9_-]{43}$/.test(token),401);
    const device=hash(token);
    limit('device:'+device,120);
    const me=await one('SELECT id,club,name,owner,active FROM diary_members WHERE device=$1',device);
    if(op==='join' && !me) {
      const name=clean(b.name,32).replace(/\s+/g,' ');
      const code=clean(b.code,100);
      ensure(/^[A-Za-z0-9_+\/-]{20,98}={0,2}$/.test(code));
      const digest=hash(code);
      const admin=timingSafeEqual(Buffer.from(digest),Buffer.from(hash(setupCode)));
      // Consume a code and insert its member in one statement, even on a name collision.
      const source=admin ?
        'INSERT INTO diary_clubs(setup_hash,label) VALUES($1,$4) ON CONFLICT DO NOTHING RETURNING id AS club' :
        'DELETE FROM diary_invites WHERE digest=$1 AND expires>now() RETURNING club';
      const member=await one('WITH ticket AS ('+source+') INSERT INTO diary_members(club,name,device,owner) SELECT club,$2,$3,'+(admin?'true':'false')+' FROM ticket RETURNING id',
        digest,name,device,...(admin?[label]:[]));
      ensure(member,403);
      return {id:member.id};
    }
    ensure(me?.active,401);
    const {id,club,owner}=me;
    if(op==='join') return {id};
    if(op==='list') {
      const members=await rows('SELECT id,name,owner FROM diary_members WHERE club=$1 AND active ORDER BY owner DESC,lower(name)',club);
      return {id,owner,members,label:(await one('SELECT label FROM diary_clubs WHERE id=$1',club)).label};
    }
    if(op==='invite') {
      ensure(owner,403);
      limit('invite:'+id,15);
      const code=random();
      await rows('DELETE FROM diary_invites WHERE expires<=now()');
      await rows("INSERT INTO diary_invites VALUES($1,$2,now()+interval '1 day')",hash(code),club);
      return {code};
    }
    if(op==='remove') {
      ensure(owner,403);
      ensure(Number.isSafeInteger(b.peer) && b.peer!==id);
      ensure(await one('UPDATE diary_members SET active=false WHERE id=$1 AND club=$2 AND active AND NOT owner RETURNING id',b.peer,club),404);
      return {ok:true};
    }
    if(op==='rate'||op==='ratings') {
      const teacher=clean(b.teacher,42);
      ensure(/^(teacher|prepod):-?[1-9]\d{0,9}$/.test(teacher));
      if(op==='rate') {
        limit('rate:'+id,30);
        ensure([-1,0,1].includes(b.vote));
        if(b.vote===0) await rows('DELETE FROM diary_feedback WHERE member=$1 AND teacher=$2',id,teacher);
        else await rows('INSERT INTO diary_feedback VALUES($1,$2,$3) ON CONFLICT(member,teacher) DO UPDATE SET vote=excluded.vote',id,teacher,b.vote);
      }
      return one(`SELECT count(*) FILTER(WHERE vote=1)::int AS likes,count(*) FILTER(WHERE vote=-1)::int AS dislikes,
        coalesce(max(vote) FILTER(WHERE member=$1),0) AS mine FROM diary_feedback f JOIN diary_members m ON f.member=m.id
        WHERE m.club=$2 AND m.active AND f.teacher=$3`,id,club,teacher);
    }
    ensure(op==='messages'||op==='send',404);
    const peer=b.peer;
    ensure(Number.isSafeInteger(peer) && peer>=0 && peer<=2147483647 && peer!==id);
    if(peer) ensure(await one('SELECT id FROM diary_members WHERE id=$1 AND club=$2 AND active',peer,club),404);
    if(op==='send') {
      limit('send:'+id,40);
      const body=clean(b.text,1500);
      const key=clean(b.nonce,48);
      ensure(/^[a-f0-9]{32}$/.test(key));
      const sent=await one('INSERT INTO diary_messages(club,sender,peer,body,nonce) VALUES($1,$2,$3,$4,$5) ON CONFLICT(sender,nonce) DO NOTHING RETURNING id',club,id,peer||null,body,key);
      if(sent) return sent;
      ensure(await one('SELECT id FROM diary_messages WHERE sender=$1 AND nonce=$2 AND peer IS NOT DISTINCT FROM $3::int AND body=$4',id,key,peer||null,body),409);
      return {ok:true};
    }
    const before=b.before??0,after=b.after??0;
    ensure([before,after].every(x=>Number.isSafeInteger(x)&&x>=0&&x<=2147483647)&&!(before&&after));
    const history=await rows(`SELECT x.id,x.sender,x.body AS text,x.sent,m.name FROM diary_messages x
      JOIN diary_members m ON x.sender=m.id WHERE x.club=$1
      AND (($2::int=0 AND x.peer IS NULL) OR (x.sender=$3 AND x.peer=$2) OR (x.sender=$2 AND x.peer=$3))
      AND ($4::int=0 OR x.id<$4) AND x.id>$5 ORDER BY x.id `+(after?'ASC':'DESC')+' LIMIT 41',club,peer,id,before,after);
    const more=history.length>40;
    const items=history.slice(0,40);
    return {items:after?items:items.reverse(),more};
  }
  return createServer({maxHeaderSize:8192,requestTimeout:15000},async(req,res)=>{
    const send=(status,value)=>{
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
      res.end(JSON.stringify(value));
    };
    try {
      if(req.method==='GET' && req.url==='/healthz') return send(200,{ok:true});
      const route=/^\/v1\/(join|list|invite|remove|messages|send|rate|ratings)$/.exec(req.url);
      ensure(req.method==='POST' && route,404);
      ensure(/^application\/json(?:;|$)/i.test(req.headers['content-type']||''),415);
      ensure(/^Bearer [a-zA-Z0-9_-]{43}$/.test(req.headers.authorization||''),401);
      if(route[1]==='join') limit('register',60);
      let body='';
      for await (const chunk of req.setEncoding('utf8')) {body+=chunk;ensure(body.length<=8192,413);}
      let b;
      try{b=JSON.parse(body);}catch{ensure(false);}
      ensure(b&&typeof b==='object'&&!Array.isArray(b));
      send(200,await api(route[1],req.headers.authorization.slice(7),b));
    } catch(e) {
      const status=e.code==='23505'?409:([400,401,403,404,409,413,415,429].includes(e.status)?e.status:503);
      send(status,{error:status});
    }
  });
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const url=new URL(process.env.DATABASE_URL);
    ensure(['postgres:','postgresql:'].includes(url.protocol));
    const pool=new pg.Pool({host:url.hostname,port:Number(url.port||5432),user:decodeURIComponent(url.username),
      password:decodeURIComponent(url.password),database:decodeURIComponent(url.pathname.slice(1)),
      ssl:{rejectUnauthorized:true},max:4,connectionTimeoutMillis:15000,idleTimeoutMillis:10000});
    pool.on('error',()=>console.warn('Database connection dropped'));
    const app=await makeApp({exec:sql=>pool.query(sql),query:(sql,args)=>pool.query(sql,args)},
      process.env.DIARY_SETUP_CODE,process.env.DIARY_GROUP||'Моя группа');
    app.listen(Number(process.env.PORT||8080),'0.0.0.0',()=>console.log('Diary community ready'));
  } catch { console.error('Cannot start Diary. Check DATABASE_URL, DIARY_GROUP and DIARY_SETUP_CODE.'); process.exitCode=1; }
}
