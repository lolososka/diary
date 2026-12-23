import {PGlite} from '@electric-sql/pglite';
import {makeFixture} from './rpc-fixture.mjs';
const db=new PGlite();
const server=await makeFixture(db,process.env.TEST_CODE,'Учебная группа');
server.listen(0,'127.0.0.1',()=>console.log(server.address().port));
