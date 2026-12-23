import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {randomBytes} from 'node:crypto';
import {makeApp} from './server.mjs';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
const token=()=>randomBytes(32).toString('base64url');
const nonce=()=>randomBytes(16).toString('hex');
test('real HTTP, multiple devices, isolation, votes, restart and history',async()=>{
 const folder=await mkdtemp(join(tmpdir(),'diary-test-'));
 const setup=randomBytes(32).toString('base64'),anna=token(),boris=token(),max=token(),guest=token();
 let server,base,db;
 async function boot(){
   db=new PGlite(folder);
   server=await makeApp(db,setup,'Б3-25');
   await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
   base='http://127.0.0.1:'+server.address().port+'/v1/';
 }
 async function stop(){await new Promise(ok=>server.close(ok));await db.close();}
 async function send(t,op,p={},expected=200){
   const res=await fetch(base+op,{method:'POST',headers:{Authorization:'Bearer '+t,'Content-Type':'application/json'},body:JSON.stringify(p)});
   assert.equal(res.status,expected,op+' '+res.status);
   return res.json();
 }
 try{
   await boot();
   await send(guest,'list',{},401);
   const {id:a}=await send(anna,'join',{code:setup,name:'Анна'});
   await send(guest,'join',{code:setup,name:'Тест'},403);
   const {code}=await send(anna,'invite');
   await send(boris,'join',{code,name:'Анна'},409);
   const {id:b}=await send(boris,'join',{code,name:'Борис'});
   await send(max,'join',{code,name:'Макс'},403);
   const {id:c}=await send(max,'join',{code:(await send(anna,'invite')).code,name:'Макс'});
   assert.equal((await send(boris,'list')).members.length,3);
   await send(boris,'invite',{},403);
   const dm={peer:b,text:'Привет!',nonce:nonce()};
   await send(anna,'send',dm);
   await send(anna,'send',dm);
   await send(anna,'send',{...dm,text:'other'},409);
   await send(anna,'send',{...dm,peer:19999},404);
   assert.equal((await send(max,'messages',{peer:a})).items.length,0);
   assert.equal((await send(boris,'messages',{peer:a})).items.length,1);
   assert.equal((await send(boris,'messages',{peer:0})).items.length,0);
   await send(boris,'send',{peer:0,text:' ',nonce:nonce()},400);
   for(let i=0;i<42;i++) await send(i%2?max:boris,'send',{peer:0,text:String(i),nonce:nonce()});
   const last=await send(anna,'messages',{peer:0});
   assert.equal(last.items.length,40);assert.ok(last.more);
   assert.equal((await send(anna,'messages',{peer:0,before:last.items[0].id})).items.length,2);
   const teacher='prepod:15';
   await send(anna,'rate',{teacher,vote:1});
   await send(anna,'rate',{teacher,vote:1});
   assert.deepEqual(await send(boris,'rate',{teacher,vote:-1}),{mine:-1,likes:1,dislikes:1});
   await send(anna,'rate',{teacher,vote:-1});
   assert.deepEqual(await send(boris,'rate',{teacher,vote:0}),{mine:0,likes:0,dislikes:1});
   await send(boris,'rate',{teacher,vote:3},400);
   await stop();await boot();
   assert.equal((await send(boris,'messages',{peer:a})).items[0].text,'Привет!');
   assert.equal((await send(anna,'ratings',{teacher})).mine,-1);
   await send(boris,'remove',{peer:c},403);
   await send(anna,'remove',{peer:c});
   await send(max,'messages',{peer:0},401);
   assert.equal((await send(anna,'list')).members.length,2);
 }finally{if(server?.listening) await stop();await rm(folder,{recursive:true,force:true});}
});
