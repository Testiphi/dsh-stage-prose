import {success,overlap} from './fixtures/fold-receipts.mjs';
import {sendMessagesFixture} from './fixtures/messages-stream.mjs';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn,spawnSync} from 'node:child_process';
import {mkdir,mkdtemp,readFile,readdir,realpath,rename,writeFile} from 'node:fs/promises';
import {join,resolve,sep} from 'node:path';
import {tmpdir} from 'node:os';
import {chromium} from 'playwright';
// This opt-in test always allocates its own home and never uses an existing profile.
const cli=process.env.DSH_TEST_CLI;
const tarball=process.env.STAGE_PROSE_TEST_PACKAGE;
assert(cli&&tarball,'Set DSH_TEST_CLI to a DSH bin.js entry and STAGE_PROSE_TEST_PACKAGE to a local candidate tarball.');
const root=await mkdtemp(join(tmpdir(),'dsh-stage-prose-settings-web-'));
const home=join(root,'home');
const environment={...process.env,DSH_HOME:home};
for(const key of Object.keys(environment)) {
 if(/^(ANTHROPIC_|OPENAI_|DEEPSEEK_|DSH_)|(_TOKEN|_API_KEY)$/i.test(key)&&key!=='DSH_HOME')delete environment[key];
}
console.log('Isolated evidence: '+root);
const installation=spawnSync(process.execPath,[cli,'plugin','--profile','web','add','file:'+resolve(tarball),'--save-exact'],{env:environment,windowsHide:true,stdio:'inherit'});
assert.equal(installation.status,0,'Isolated package installation failed');
const profile=join(home,'profiles/web');
const data=join(home,'plugin-data/dsh-stage-prose');
const workspace=join(root,'deepseek-harness/default-workspace');
const requests=[];
const messagesApi=process.env.STAGE_MESSAGES_API==='1';
const timelineTest=process.env.STAGE_TIMELINE==='true';
const quietTest=process.env.STAGE_TEST_QUIET==='1';
const slow=process.env.STAGE_TEST_SLOW==='1';
const stock=process.env.STAGE_STOCK==='1';
const nativeBatch=process.env.STAGE_NATIVE_BATCH==='1';
const foldNotices=process.env.STAGE_FOLD_RECEIPTS==='1';
const renewal=process.env.STAGE_TEST_RENEWAL;
const recovery=renewal==='recovery';
const readingStage=renewal==='stage';
const finalStep=readingStage?31:22;
if(renewal)assert(['flat','drop','next','recovery','stage'].includes(renewal)&&stock&&!slow&&!nativeBatch&&!quietTest&&!timelineTest&&!foldNotices);
assert(!foldNotices||(stock&&!slow&&!nativeBatch&&!quietTest&&!timelineTest),'Use stock reminders for the compression fixture');
// Synthetic text only. No third-party compression plugin is loaded.
const receipts=[success,overlap];
assert(!nativeBatch||(stock&&!messagesApi&&!slow&&!timelineTest&&!quietTest),'Use the stock completions fixture for native batches');
const batchSizes=[0,1,2,3,3,1];
assert(!(messagesApi&&slow),'The slow reasoning fixture requires the completions stream');
const progress=stock?'配置冲突后草稿仍保留。':'Stage Prose tested progress.';
const final='Stage Prose tested final.';
const reminder='UI_REMINDER_20261127';
const marker=stock?(quietTest?'(process reminder)':'（过程提醒）'):reminder;
let releaseFinal; const finalGate=new Promise(resolve=>releaseFinal=resolve);
const model='stage-test';
const server=createServer(async(req,res)=>{
 try {
 let raw='';for await(const c of req)raw+=c;
 const input=JSON.parse(raw);
 const read=input.tools?.find(t=>(messagesApi?t.name:t.function?.name)==='read');
 if(!read){
  if(messagesApi)return sendMessagesFixture(res,{model,n:0,text:'Stage regression'});
  res.writeHead(200,{'Content-Type':'text/event-stream'});
  res.end('data: '+JSON.stringify({id:'title',object:'chat.completion.chunk',created:1,model,choices:[{index:0,delta:{role:'assistant',content:'Stage regression'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');return;
 }
 const n=requests.length+1;
 const context=JSON.stringify([input.system,input.messages]);
 const toolResults=messagesApi
   ? input.messages.flatMap(m=>m.content).filter(b=>b.type==='tool_result').length
   : input.messages.filter(m=>m.role==='tool').length;
 const last=input.messages.at(-1);
 const containsTool=messagesApi&&Array.isArray(last.content)&&last.content.some(b=>b.type==='tool_result');
 const lastText=typeof last.content==='string'?last.content:last.content?.find?.(b=>b.type==='text')?.text;
 const focus=stock&&last.role==='user'&&lastText==='先报具体发现';
 const scoped=stock&&last.role==='user'&&lastText==='先报单项发现';
 const refresh=stock&&last.role==='user'&&lastText==='先报一项新发现，不累加';
 const contextual=stock&&last.role==='user'&&/^(?:先说(?:在|你|清|任务|问题|对象)|说问题和进展|先告诉用户|先交代现在|先报当前进展|若需工具，同条先报进展|调工具前先报|Pair your update with a tool call\.|Report, use tools\.)/u.test(lastText??'');
 const hasReminder=focus||scoped||refresh||contextual||JSON.stringify(last.content).includes(marker);
 requests.push({
   evidenceGate:/读到了什么条件或现象|已查到哪一步.*点名一个具体对象|查到了哪一步.*能报线索|还缺的验证|已有的线索/.test(lastText??''),
   lastRole:last.role,containsTool,hasReminder,hasPause:JSON.stringify(last.content).includes('本次提醒已结束'),
   ...(renewal&&hasReminder?{bytes:Buffer.byteLength(lastText)}:{}),
   ...(recovery?{focus}:{}),
   ...(readingStage?{scoped,refresh}:{}),
   guidance:stock?context.includes('长任务动手前，先说目标和第一步')&&context.includes('边做边说，不必等提醒')&&context.includes('还需工具时，同条汇报并调用')&&context.includes('循环内逐项发起并await，勿预排')&&context.includes('每项后if(Date.now()-t>=45000)break')&&context.includes('交回结果和首个未做项')&&context.includes('先报发现再续查')&&context.includes('亲自复验须等该项结果再报')&&
     context.includes('一两句话说清具体做了什么、结果怎样')&&context.includes('同类发现一起讲，不重复计划和名单')&&context.includes('收尾查漏。总数用工具汇总'):context.includes('UI_GUIDANCE_20261127'),
   tail:context.includes(stock?'长任务先讲目标和第一步。新发现主动报，同条用所需工具':'UI_TAIL_20261127'),
   n,stage:context.includes(marker),
   timeline:context.includes('Task progress checkpoint:'),toolResults,
 });
 console.log(JSON.stringify(requests.at(-1)));
 if(renewal){
  // No upstream service. Reopen slots after eight regular messages.
  // The stage case has two silent reads between updates, with no misses.
  assert(n<=finalStep);
  const receiptStep=readingStage?25:17;
  const inputTokens=renewal==='flat'||n<receiptStep+Number(renewal==='next')?16000:14000;
  // Leave requests seven and eight unanswered, then supply a receipt
  // and a real fixture read. Step 18 is the first eligible compact hint.
  const silent=recovery&&n>=14&&n<=16;
  const update=n%(readingStage?3:2)===0&&!silent;
  const text=n===finalStep?final:n===receiptStep?success:update?'已核对第'+n+'项。':'';
  if(messagesApi)return sendMessagesFixture(res,{model,n,call:n<finalStep,text,inputTokens});
  res.writeHead(200,{'Content-Type':'text/event-stream'});
  const chunk=(delta,finish_reason=null,usage)=>res.write('data: '+JSON.stringify({
    id:'step-'+n,object:'chat.completion.chunk',created:1,model,choices:[{index:0,delta,finish_reason}],usage,
  })+'\n\n');
  chunk({role:'assistant'});
  if(text)chunk({content:text});
  if(n<finalStep)chunk({tool_calls:[{index:0,id:'read-'+n,type:'function',function:{name:'read',arguments:JSON.stringify({file_path:'fixture.txt'})}}]});
  chunk({},n<finalStep?'tool_calls':'stop',{prompt_tokens:inputTokens,completion_tokens:10,total_tokens:inputTokens+10});
  res.end('data: [DONE]\n\n');return;
 }
 assert(n<=6);
 if(n===6)await finalGate;
 const notice=foldNotices&&(n===2||n===3)?'\n'+receipts[n-2]+'\n':'';
 if(messagesApi)return sendMessagesFixture(res,{model,n,call:n<6,text:n===6?final:n===5&&!quietTest&&!timelineTest?progress:notice});
 res.writeHead(200,{'Content-Type':'text/event-stream'});
 const send=(delta,finish_reason=null)=>res.write('data: '+JSON.stringify({id:'step-'+n,object:'chat.completion.chunk',created:1,model,choices:[{index:0,delta,finish_reason}]})+'\n\n');
 send({role:'assistant'});
 if(n<6){
  send({reasoning_content:'Checking fixture '+n});
  // Split 92 seconds across the first step reminder to verify the original deadline.
  if(slow&&(n===1||n===3)){
   for(let i=0;i<5;i++){
    await new Promise(resolve=>setTimeout(resolve,9200));
    if(res.destroyed)return;
    send({reasoning_content:'.'});
   }
  }
  // A spontaneous report followed by eight native reads spanning two
  // more silent replies. Both replies finish before the 90-second deadline.
  if(nativeBatch&&n===2)send({content:'已读到示例配置。'});
  if(nativeBatch&&(n===3||n===4)){
   for(let i=0;i<3;i++){
    await new Promise(resolve=>setTimeout(resolve,10500));
    if(res.destroyed)return;
    send({reasoning_content:'.'});
   }
  }
  if(notice){
   send({content:notice.slice(0,12)});send({content:notice.slice(12)});
   // Hold the tool call until the streaming preview has been processed.
   const preview=page.locator('[data-streaming] p[data-dsh-stage-acp]').filter({hasText:receipts[n-2]});
   await preview.waitFor({state:'attached',timeout:8000});
   assert.equal(await preview.isVisible(),false);
  }
  if(n===5&&!quietTest&&!timelineTest)send({content:progress});
  const calls=Array.from({length:nativeBatch?batchSizes[n]:1},(_,index)=>({
    index,id:'read-'+n+'-'+index,type:'function',function:{name:'read',arguments:JSON.stringify({file_path:'fixture.txt'})},
  }));
  send({tool_calls:calls});
  send({},'tool_calls');
 }else{send({content:final});send({},'stop');}
 res.end('data: [DONE]\n\n');
 }catch(e){console.error(e);if(!res.headersSent)res.writeHead(500);res.end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
let host,browser,page;const logs=[];let result;
try{
 await mkdir(workspace,{recursive:true});await mkdir(data,{recursive:true});
 await writeFile(join(workspace,'fixture.txt'),'stage fixture\n');
 await writeFile(join(data,'settings.json'),JSON.stringify({schemaVersion:1,everySteps:7,custom:'preserve-me'}));
 const protocol=messagesApi
   ? ['        api: anthropic-messages','        baseURL: http://127.0.0.1:'+server.address().port]
   : ['        api: openai-completions','        baseURL: http://127.0.0.1:'+server.address().port+'/v1','        compat:','          thinkingFormat: deepseek'];
 const config=[
 '- id: llm-pi-ai','  config:','    providers:','      stage-fixture:','        apiKeyEnv: STAGE_FIXTURE_KEY',...protocol,'        models:','          - id: '+model,'            name: Stage Test Model','            contextWindow: 65536','            maxTokens: 4096',
 '- id: agent-default-model','  config:','    provider: stage-fixture','    model: '+model,
 '- id: workspace-controller','  config:','    documentsDirectory: '+JSON.stringify(root),
 '- id: locale','  config:','    preference: zh'
 ];
 if(process.env.STAGE_TIMELINE==='true')config.push('- insert:','    - id: stage-test-timeline','      name: "@deepseek-ai/dsh-timeline"','      config:','        reportsEnabled: false','        reminderIterations: 3');
 await writeFile(join(profile,'cordis.patch.yml'),config.join('\n')+'\n');
 host=spawn(process.execPath,[cli,'--profile','web','--host','127.0.0.1','--port','0','--no-open'],{cwd:workspace,env:{...environment,STAGE_FIXTURE_KEY:'local-fixture'},windowsHide:true});
 const url=await new Promise((resolve,reject)=>{
  let output='';const timer=setTimeout(()=>reject(Error('Startup timeout '+logs.join('').slice(-3000))),240000);
  host.on('exit',c=>{clearTimeout(timer);reject(Error('Host exit '+c+' '+logs.join('').slice(-3500)));});
  for(const stream of [host.stdout,host.stderr])stream.on('data',c=>{
   output+=c;logs.push(String(c).replace(/token=[^\s]+/g,'token=[redacted]'));
   const m=output.match(/dsh web:\s*(http:\/\/127\.0\.0\.1:\d+\/[^\s]*)/);
   if(m){clearTimeout(timer);resolve(m[1]);}
  });
 });
 browser=await chromium.launch({executablePath:process.env.STAGE_PROSE_CHROMIUM});page=await browser.newPage();
 const errors=[];
 page.on('pageerror',error=>{errors.push(error.message);console.error('BROWSER ERROR '+error.message);});
 await page.goto(url);
 await page.locator('[contenteditable=true]').last().waitFor({timeout:45000});
 const notice=page.getByRole('dialog',{name:/Preview Notice|预览/});
 if(await notice.isVisible())await notice.getByRole('button',{name:/Continue|继续/}).click();
 await page.getByRole('button',{name:/账号菜单|Account menu/i}).click({timeout:8000});
 await page.getByText(/^(设置|Settings)$/).last().click({timeout:8000});
 await page.getByText(/^(阶段输出|Stage Prose)$/).last().click({timeout:8000});
 const section=page.locator('.dsh-stage-prose-settings').last();
 await section.getByRole('spinbutton',{name:'时间兜底'}).waitFor({timeout:8000});
 await page.screenshot({path:join(root,'settings-section.png')});
 await page.reload();
 await page.getByRole('button',{name:/^(Plugins|插件)$/}).click();
 await page.getByText(/^(Stage Prose|阶段输出)$/).last().click({timeout:120000});
 const form=page.locator('.dsh-stage-prose-settings');
 const steps=form.getByRole('spinbutton',{name:'连续静默步数'});
 await steps.waitFor({timeout:20000});
 assert.equal(await steps.inputValue(),'7');
 const fallback=form.getByRole('spinbutton',{name:'时间兜底'});
 const cooldown=form.getByRole('spinbutton',{name:'汇报后冷却'});
 assert.equal(await fallback.inputValue(),'90');
 assert.equal(await cooldown.inputValue(),'60');
 await form.getByRole('button',{name:'恢复默认频率'}).click();
 assert.equal(await steps.inputValue(),'6');
 await form.getByText(/6、12、18.*PTC/).waitFor();
 await form.getByText('提醒频率',{exact:true}).click();
 await form.screenshot({path:join(root,'settings-default.png')});
 await cooldown.fill('601');
 assert(await form.getByRole('button',{name:'保存设置',exact:true}).isDisabled());
 await cooldown.fill('35');
 await fallback.fill('75');
 await form.getByText(/75 秒.*35 秒/).waitFor();
 await form.getByText('提醒频率',{exact:true}).click();
 await form.screenshot({path:join(root,'settings.png')});
 assert.equal(await form.locator('details').getAttribute('open'),null);
 const disk=async()=>JSON.parse(await readFile(join(data,'settings.json'),'utf8'));
 const save=async()=>{await form.getByRole('button',{name:'保存设置',exact:true}).click();await form.getByRole('status').filter({hasText:'设置已保存'}).waitFor();};
 const backups=(await readdir(data)).filter(x=>x.endsWith('.bak'));
 assert.equal(backups.length,1);
 assert.equal(await readFile(join(data,backups[0]),'utf8'),JSON.stringify({schemaVersion:1,everySteps:7,custom:'preserve-me'}));
 assert.equal((await disk()).schemaVersion,2);
 const compact=form.getByRole('switch',{name:'精简 ACP 压缩通知',exact:true});
 const compactStyle=page.locator('style#dsh-stage-prose-acp');
 assert.equal(await compact.isChecked(),true);
 assert.equal(await compactStyle.count(),1);
 await compact.uncheck();
 await form.getByRole('switch',{name:'静默提醒',exact:true}).uncheck();
 await steps.fill('2');
 await form.getByRole('switch',{name:'完成后保留阶段正文'}).check();
 await form.getByRole('switch',{name:'与 Timeline 协同'}).uncheck();await save();
 assert.equal((await disk()).fallbackSeconds,75);assert.equal((await disk()).cooldownSeconds,35);
 assert.equal((await disk()).custom,'preserve-me');assert.equal((await disk()).enabled,false);
 assert.equal(await page.locator('style#dsh-stage-prose').count(),1);
 assert.equal((await disk()).compactAcp,false);
 assert.equal(await compactStyle.count(),0);
 await compact.check();
 const retentionCss=await page.locator('style#dsh-stage-prose').textContent();
 await form.getByRole('switch',{name:'静默提醒',exact:true}).check();
 await form.getByRole('switch',{name:'完成后保留阶段正文'}).uncheck();
 await form.getByRole('switch',{name:'与 Timeline 协同'}).check();await save();
 assert.equal(await page.locator('style#dsh-stage-prose').count(),0);
 assert.equal((await disk()).compactAcp,true);
 assert.equal(await compactStyle.count(),1);
 await form.getByText('高级设置',{exact:true}).click();
 await form.getByRole('textbox',{name:'尾部进度指导',exact:true}).fill('UI_TAIL_20261127');
 await form.getByRole('textbox',{name:'英文静默提醒',exact:true}).fill(reminder);
 await form.getByRole('textbox',{name:'中文静默提醒',exact:true}).fill('UI_中文提醒_20261127');
 await form.getByRole('switch',{name:'调试日志',exact:true}).check();
 const guidance=form.getByRole('textbox',{name:'主提示词 guidance.md',exact:true});
 await guidance.fill('UI_GUIDANCE_20261127');await save();
 assert.equal(await guidance.inputValue(),'UI_GUIDANCE_20261127');
 assert.notEqual(await readFile(join(data,'guidance.md'),'utf8'),'UI_GUIDANCE_20261127');
 await form.getByRole('button',{name:'保存主提示词',exact:true}).click();
 await form.getByRole('status').filter({hasText:'主提示词已保存'}).waitFor();
 assert.equal(await readFile(join(data,'guidance.md'),'utf8'),'UI_GUIDANCE_20261127');
 await writeFile(join(data,'settings.json'),JSON.stringify({...await disk(),everySteps:4}));
 await writeFile(join(data,'guidance.md'),'UI_GUIDANCE_20261127 manual');
 await page.waitForFunction(()=>document.querySelector('input[type=number]')?.value==='4',null,{timeout:15000});
 assert.equal(await guidance.inputValue(),'UI_GUIDANCE_20261127 manual');
 await steps.fill('5');
 if(process.env.STAGE_TEST_REMOUNT==='1'){
  await guidance.fill('UNSAVED_LOCAL_GUIDANCE');
  if(process.env.STAGE_TEST_HMR==='1'){
   // Trigger DSH's actual module replacement in this disposable installation.
   // Replace our plugin file with a byte-identical private copy. Writing to a
   // pnpm hard link in place would change shared data.
   const client=await realpath(join(profile,'node_modules','dsh-stage-prose','client.js'));
   assert(client.startsWith(await realpath(profile)+sep));
   const previous=await form.elementHandle();
   const copy=client+'.private-copy';
   await writeFile(copy,await readFile(client),{flag:'wx'});
   await rename(copy,client);
   await page.waitForFunction(old=>!old.isConnected,previous,{timeout:15000});
   await previous.dispose();
   await steps.waitFor();
   assert.equal(await steps.inputValue(),'5');
   assert.equal(await guidance.inputValue(),'UNSAVED_LOCAL_GUIDANCE');
   assert(await form.locator('details').evaluate(node=>node.open));
  }
  await page.getByRole('button',{name:'返回插件',exact:true}).click();
  await form.waitFor({state:'detached',timeout:10000});
  await page.getByText(/^(Stage Prose|阶段输出)$/).last().click();
  await steps.waitFor();
  assert.equal(await steps.inputValue(),'5');
  assert.equal(await guidance.inputValue(),'UNSAVED_LOCAL_GUIDANCE');
  assert.equal((await disk()).everySteps,4);
  assert.equal(await readFile(join(data,'guidance.md'),'utf8'),'UI_GUIDANCE_20261127 manual');
 }
 await writeFile(join(data,'settings.json'),JSON.stringify({...await disk(),everySteps:6}));
 await form.getByRole('button',{name:'保存设置',exact:true}).click();
 await form.getByRole('alert').filter({hasText:'文件已有其他修改'}).waitFor();
 await page.waitForTimeout(5500);assert.equal(await steps.inputValue(),'5');assert.equal((await disk()).everySteps,6);
 page.once('dialog',dialog=>dialog.accept());await form.getByRole('button',{name:'重新读取'}).click();
 await page.waitForFunction(()=>document.querySelector('input[type=number]')?.value==='6');
 await steps.fill('2');await save();
 if(process.env.STAGE_TEST_REMOUNT==='1'){
  await steps.fill('9');
  await page.getByRole('button',{name:'返回插件',exact:true}).click();
  await form.waitFor({state:'detached'});
  await page.waitForTimeout(3500);
  await page.getByText(/^(Stage Prose|阶段输出)$/).last().click();
  await steps.waitFor();
  assert.equal(await steps.inputValue(),'2');
  assert.equal(await form.locator('details').getAttribute('open'),null);
 }
 await page.reload();await page.getByRole('button',{name:/^(Plugins|插件)$/}).click();await page.getByText(/^(Stage Prose|阶段输出)$/).last().click({timeout:120000});await page.getByRole('spinbutton',{name:'连续静默步数'}).waitFor();
 assert.equal(await steps.inputValue(),'2');assert.equal((await disk()).everySteps,2);
 assert.equal(await fallback.inputValue(),'75');assert.equal(await cooldown.inputValue(),'35');
 await form.scrollIntoViewIfNeeded();
 await form.screenshot({path:join(root,'settings-common.png')});
 const unauth=await fetch(new URL('/api/dsh-stage-prose/read',page.url()),{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
 assert.equal(unauth.status,401);
 const cookies=(await page.context().cookies()).map(x=>x.name+'='+x.value).join('; ');
 const wrongOrigin=await fetch(new URL('/api/dsh-stage-prose/read',page.url()),{method:'POST',headers:{'content-type':'application/json',cookie:cookies,origin:'https://untrusted.invalid'},body:'{}'});
 assert.equal(wrongOrigin.status,403);
 if(timelineTest||quietTest){await steps.fill('1');await fallback.fill('10');await save();}
 if(stock){
  // Switch only the disposable profile back to the package's own wording.
  const overrides=await disk();
  if(renewal)Object.assign(overrides,{everySteps:readingStage?2:1,cooldownSeconds:0,fallbackSeconds:90});
  if(nativeBatch)Object.assign(overrides,{everySteps:6,cooldownSeconds:60,fallbackSeconds:90});
  for(const key of ['tailReminder','reminderZh','reminderEn'])delete overrides[key];
  await writeFile(join(data,'settings.json'),JSON.stringify(overrides));
  await writeFile(join(data,'guidance.md'),await readFile(join(profile,'node_modules/dsh-stage-prose/defaults/guidance.md')));
 }
 await page.getByRole('button',{name:/^(New session|New chat|新对话|新会话|新建会话|新建对话)$/}).first().click();
 await page.locator('[contenteditable=true]').last().fill(quietTest?'Final answer only. Please read fixture.txt.':stock?'检查 fixture.txt 中的配置冲突。':'Please read fixture.txt, report progress, then finish.');
 await page.getByRole('button',{name:/^(Send message|发送消息)$/}).click();
 if(renewal){
  await page.getByText(final,{exact:true}).waitFor({timeout:60000});
  const sent=requests.filter(r=>r.hasReminder);
  const expected=readingStage?[3,6,9,12,15,18,21,24,27,30]:[2,4,6,8,10,12,14,recovery?15:16];
  if(renewal==='drop'||recovery)expected.push(18);
  if(!readingStage&&renewal!=='flat')expected.push(20,22);
  assert.equal(requests.length,finalStep);
  assert.deepEqual(requests.map(r=>r.toolResults),Array.from({length:finalStep},(_,i)=>i));
  assert.deepEqual(sent.map(r=>r.n),expected);
  assert(sent.every(r=>r.lastRole==='user'&&!r.containsTool&&r.guidance&&r.tail));
  assert(sent.slice(4).every(r=>r.bytes<=34));
  const bytes=sent.reduce((sum,r)=>sum+r.bytes,0);
  assert(bytes<=2048);
  const diag=await readFile(join(data,'diagnostics.log'),'utf8');
  assert.equal(diag.match(/nudge session=/g)?.length,expected.length);
  if(readingStage){
   assert.match(diag,/step=24 .*budget=time-only live=8 bytes=1020 retired=0 acp=0/);
   assert.deepEqual(sent.filter(r=>r.refresh).map(r=>[r.n,r.bytes]),[[15,33],[18,33],[21,33],[24,33],[27,33]]);
   assert.deepEqual(sent.filter(r=>r.scoped).map(r=>[r.n,r.bytes]),[[30,18]]);
   assert.match(diag,/step=30 .*live=10 bytes=1071 retired=0 acp=1 scope=reading/);
  }else if(recovery){
   assert.match(diag,/step=15 .*budget=time-only live=8 bytes=1020 retired=0 acp=0/);
   assert.deepEqual(sent.filter(r=>r.focus).map(r=>[r.n,r.bytes]),[[18,18]]);
   assert.match(diag,/step=18 .*live=9 bytes=1038 retired=0 acp=1 focus=finding/);
  }else assert.match(diag,/step=16 .*budget=time-only live=8 bytes=1020 retired=0 acp=0/);
  if(!readingStage&&renewal!=='flat')assert.match(diag,/step=22 .*budget=regular .* retired=0 acp=1/);
  assert.deepEqual(errors,[]);
  result={renewal,messagesApi,steps:expected,bytes,errors};console.log('RESULT '+JSON.stringify(result));
 }else if(timelineTest||quietTest){
  for(let i=0;i<160&&requests.length<6;i++)await page.waitForTimeout(200);
  assert.equal(requests.length,6);
  releaseFinal();
  await page.getByText(final,{exact:true}).waitFor();
  result={timelineTest,quietTest,errors}; console.log('RESULT '+JSON.stringify(result));
  assert(requests.every(x=>!x.stage));
  if(timelineTest)assert(requests.some(x=>x.timeline));
  if((await readdir(data)).includes('diagnostics.log')){
   assert.doesNotMatch(await readFile(join(data,'diagnostics.log'),'utf8'),/nudge session=/);
  }
  assert.deepEqual(errors,[]);
 }else{
 await page.getByText(progress,{exact:true}).waitFor({timeout:slow||nativeBatch?155000:45000});
 const row=page.locator('[data-chat-flow-kind="assistant-step"]').filter({hasText:progress}).last();
 assert.equal(await row.evaluate(el=>getComputedStyle(el).contentVisibility),'visible');
 if(foldNotices){
  const successText=page.locator('[data-chat-flow-kind="assistant-step"] p').filter({hasText:success});
  const overlapText=page.locator('[data-chat-flow-kind="assistant-step"] p').filter({hasText:overlap});
  const expand=page.getByRole('button',{name:'上下文已压缩，跳过 1 个重叠区间',exact:true});
  await expand.waitFor({timeout:8000});
  assert.equal(await successText.count(),1);
  assert.equal(await overlapText.count(),1);
  assert.equal(await successText.isVisible(),false);
  assert.equal(await overlapText.isVisible(),false);
  assert.equal(await row.isVisible(),true);
  await page.screenshot({path:join(root,'notices.png')});
  await expand.click();
  assert.equal(await expand.getAttribute('aria-expanded'),'true');
  assert.equal(await overlapText.isVisible(),true);
  assert.equal(await overlapText.textContent(),overlap);
  await page.screenshot({path:join(root,'expanded.png')});
  await expand.click();
  assert.equal(await overlapText.isVisible(),false);
  assert.equal(await expand.evaluate(el=>el===document.activeElement),false);
 }
 releaseFinal();
 await page.getByText(final,{exact:true}).waitFor({timeout:45000});
 // The final text can render before DSH commits turn/end and folds the process.
 const answered=Date.now();
 const foldState=()=>row.evaluate(el=>({
   visibility:getComputedStyle(el).contentVisibility,
   member:el.hasAttribute('data-turn-process-member'),
   hidden:el.hasAttribute('data-turn-process-hidden'),
   retain:!!document.querySelector('style#dsh-stage-prose'),
 }));
 let state=await foldState();
 while(state.visibility!=='hidden'&&Date.now()-answered<8000){
  await page.waitForTimeout(100);
  state=await foldState();
 }
 const foldMs=Date.now()-answered;
 const visibility=state.visibility;
 assert.equal(visibility,'hidden','Fold state '+JSON.stringify({...state,foldMs}));
 if(foldNotices) {
  const warning=page.locator('button[data-dsh-stage-acp-toggle]');
  assert.equal(await warning.evaluate(el=>getComputedStyle(el.closest('[data-chat-flow-kind]')).contentVisibility),'hidden');
 }
 const foldedVisibility=()=>page.locator('[data-chat-flow-kind="tool-call"],[data-chat-flow-kind="assistant-step"][data-chat-group-part="reasoning"]').evaluateAll(nodes=>nodes.map(el=>getComputedStyle(el).contentVisibility));
 const foldedRows=await foldedVisibility();
 assert.equal(foldedRows.length,nativeBatch?15:messagesApi?5:10);
 assert(foldedRows.every(value=>value==='hidden'));
 // Exercise the actual stylesheet on the completed host DOM, including grouped reasoning.
 const retained=await page.addStyleTag({content:retentionCss});
 assert.equal(await row.evaluate(el=>getComputedStyle(el).contentVisibility),'visible');
 assert.deepEqual(await foldedVisibility(),foldedRows);
 await retained.evaluate(el=>el.remove());
 assert.equal(await row.evaluate(el=>getComputedStyle(el).contentVisibility),'hidden');
 await page.getByText(final,{exact:true}).waitFor({state:'visible'});
 const diag=await readFile(join(data,'diagnostics.log'),'utf8');
 result={stock,messagesApi,slow,nativeBatch,foldNotices,migration:true,separateSaves:true,manualReload:true,conflictDraftPreserved:true,reloadPersistence:true,unauthorized:unauth.status,wrongOrigin:wrongOrigin.status,requests,liveProgress:true,retentionStyle:true,completedProgress:visibility,foldMs,foldedRows,nudges:diag.match(/nudge session=/g)?.length??0,errors};
 assert.equal(requests.length,6);assert.deepEqual(requests.map(x=>x.toolResults),nativeBatch?[0,1,3,6,9,10]:[0,1,2,3,4,5]);
 assert.deepEqual(requests.map(x=>x.stage),nativeBatch?[false,false,false,false,true,true]:[false,false,true,true,true,true]);
 assert(requests.every(x=>x.guidance&&x.tail));assert.equal(result.nudges,stock&&!nativeBatch?3:2);
 assert.deepEqual(requests.map(x=>x.hasPause),[false,false,false,false,false,stock]);
 if(stock)assert.match(diag,/step=6 .*level=0 trigger=pause silent=0/);
 for(const n of nativeBatch?[5]:[3,slow?4:5]){
  const request=requests[n-1];
  assert.equal(request.lastRole,'user');
  assert(request.hasReminder);
  assert.equal(request.evidenceGate,stock);
  assert(!request.containsTool);
 }
 if(nativeBatch){
  assert.match(diag,/step=5 .*level=1 trigger=follow silent=2/);
 }else{
  assert.match(diag,/step=3 .*level=1 trigger=steps silent=2/);
  assert.match(diag,slow?/step=4 .*level=2 trigger=time silent=3/:/step=5 .*level=2 trigger=steps silent=4/);
 }
 assert.deepEqual(errors,[]);
 console.log('RESULT '+JSON.stringify(result));
 }
}catch(e){console.error(e.stack);if(page)console.error((await page.locator('body').ariaSnapshot()).slice(-5000));process.exitCode=1;}
finally{
 await mkdir(root,{recursive:true});await writeFile(join(root,'proof.json'),JSON.stringify({result,requests,logs},null,2));
 if(browser)await browser.close();if(host)host.kill();
 server.closeAllConnections();server.close();
}
