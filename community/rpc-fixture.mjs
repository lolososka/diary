// Local-only PostgREST adapter. Emulates the request header and role set by the HTTPS gateway.
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
export async function makeFixture(db,testSetup) {
  const script=await readFile(new URL('./tatnet.sql',import.meta.url),'utf8');
  if(!(await db.query("select from pg_roles where rolname='anon'")).rows.length)
    await db.exec("create role anon;create role authenticated");
  await db.exec(script);
  if((await db.query("select has_schema_privilege('anon','diary_private','usage') as leak,has_function_privilege('anon','diary_private.activate(text)','execute') as elevate")).rows.some(x=>x.leak||x.elevate))
    throw Error('Private privileges granted');
  async function rpc(token,op,payload) {
    return db.transaction(async tx=>{
      await tx.exec('set local role anon');
      await tx.query("select set_config('request.headers',$1,true)",[JSON.stringify({'x-diary-device':token})]);
      return (await tx.query("select public.diary_v1($1,$2::jsonb) as reply",[op,JSON.stringify(payload)])).rows[0].reply;
    });
  }
  return createServer(async(req,res)=>{
    try{
      const token=req.headers.authorization.slice(7),op=req.url.slice(4);
      let text=''; for await(const part of req)text+=part;
      const body=JSON.parse(text);
      let response;
      if(op==='join'&&body.code===testSetup && !(await db.query('select id from diary_private.members where admin')).rows.length){
        const {proof}=await rpc(token,'apply',{name:body.name,group:'Б3-25'});
        await db.query('select diary_private.activate($1)',[proof]);
        response=await rpc(token,'list',{});
      } else response=await rpc(token,op,body);
      res.writeHead(response.error||200,{'Content-Type':'application/json'});
      res.end(JSON.stringify(response));
    } catch(e){console.error(e.message,e.where);res.writeHead(500);res.end('{}');}
  });
}
