import {PGlite} from '@electric-sql/pglite';
import {makeApp} from './server.mjs';
const db=new PGlite();
const server=await makeApp(db,process.env.TEST_CODE,'Б3-25');
server.listen(0,'127.0.0.1',()=>console.log(server.address().port));
