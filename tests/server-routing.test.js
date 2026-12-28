const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { createNotificationDelivery } = require('../notification-routing');

test('server routes newly saved outings, resumes pending alerts, and rejects arbitrary broadcasts', {timeout:10000}, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'awrc-logbook-routing-'));
  for (const file of ['server.js','push-registrations.js','notification-routing.js']) await fs.copyFile(path.join(__dirname,'..',file),path.join(dir,file));
  await fs.mkdir(path.join(dir,'data'));
  const past = {id:'old', key:'old-alert',type:'damage', title:'Historical', recipients:['Person A'],createdAt:new Date(Date.now()-86400000).toISOString()};
  const pending = {id:'pending',key:'pending-alert',type:'damage',title:'Pending',message:'Pending saved alert',recipients:['Person A'],createdAt:new Date().toISOString()};
  pending.notificationDelivery=createNotificationDelivery(pending);
  const stateFile=path.join(dir,'data','stress-test-state.json');
  await fs.writeFile(stateFile,JSON.stringify({outings:[],alerts:[past,pending],subscriptions:[],config:{members:[]}}));
  const callsFile = path.join(dir,'calls.jsonl');
  const stub = path.join(dir,'stub.js');
  await fs.writeFile(stub,`
const fs=require('node:fs');
globalThis.fetch=async(url,options)=>{
  if(url!=='https://awrc-hub.onrender.com/api/notifications/send') throw Error('Unexpected external fetch');
  if(options.headers['X-Hub-Notify-Secret']!=='local-test-secret')throw Error('Missing server secret');
  const body=JSON.parse(options.body);
  fs.appendFileSync(${JSON.stringify(callsFile)},JSON.stringify(body)+'\\n');
  return Response.json({app:'logbook',requestedRecipients:body.recipients,accepted:1,missingRecipients:[]});
};`);
  const probe=net.createServer();
  await new Promise(resolve=>probe.listen(0,'127.0.0.1',resolve));
  const port=probe.address().port;
  await new Promise(resolve=>probe.close(resolve));
  const child=spawn(process.execPath,['--require',stub,path.join(dir,'server.js')],{
    cwd:dir,env:{...process.env,PORT:String(port),LOGBOOK_NOTIFY_SECRET:'local-test-secret',STATE_STORE_URL:'',STATE_STORE_TOKEN:'',VAPID_PUBLIC_KEY:'',VAPID_PRIVATE_KEY:''}, stdio:['ignore','pipe','pipe']
  });
  let output='';
  child.stdout.on('data',d=>output+=d);
  child.stderr.on('data',d=>output+=d);
  t.after(async()=>{child.kill();if(child.exitCode===null)await new Promise(resolve=>child.once('exit',resolve));await fs.rm(dir,{recursive:true,force:true});});
  const root='http://127.0.0.1:'+port;
  const waitUntil=async fn=>{for(let i=0;i<100;i++){try{if(await fn())return;}catch{}await new Promise(r=>setTimeout(r,30));}assert.fail('Timed out waiting for local server: '+output);};
  await waitUntil(async()=> (await fetch(root+'/api/push/status')).ok);
  const post=(url,body)=>fetch(root+url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await post('/api/alerts',{title:'Arbitrary',recipients:['Unrelated']})).status,403);
  const outing={id:'test-outing',boatName:'TEST BOAT',captain:{name:'Person B'},outAt:new Date().toISOString(),dueAt:new Date(Date.now()+7200000).toISOString()};
  assert.equal((await post('/api/outings',outing)).status,200);
  assert.equal((await post('/api/outings/test-outing/sign-in',{issueType:'normal',inAt:new Date().toISOString()})).status,200);
  await waitUntil(async()=>JSON.parse(await fs.readFile(stateFile,'utf8')).alerts.filter(a=>a.notificationDelivery?.recipients.some(r=>r.status==='hub-accepted')).length===3);
  const calls=(await fs.readFile(callsFile,'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(calls.length,3);
  assert.deepEqual(calls.map(x=>x.title).sort(),['Boat signed in','Boat signed out','Pending']);
  assert.deepEqual(calls.filter(x=>x.title.startsWith('Boat')).map(x=>x.recipients),[['Person B'],['Person B']]);
});
