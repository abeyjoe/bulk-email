const {importLogs}=require('./import-postfix.cjs');
const assert=require('node:assert/strict');
const prefix='2026-12-14T12:00:00+0100 mail postfix/';
const start=prefix+'cleanup[1]: ABC: message-id=<abc@example.org>';
const sent=prefix+'smtp[2]: ABC: to=<a@example.org>, relay=mx[1.2.3.4]:25, delay=1, delays=0/0/0/1, dsn=2.0.0, status=sent (250 OK)';
let recorded=0, lookups=0;
const db={
  emailDeliveryEvent:{findFirst:({where})=>{
    lookups++;
    assert.equal(where.providerMessageId,'<abc@example.org>');
    assert.equal(where.email.equals,'a@example.org');
    return {campaignId:'c',recipientId:'r'};
  },create:()=>recorded++},
  campaign:{update:()=>{}},
  campaignRecipient:{updateMany:({where})=>{
    assert.equal(where.status,'ACCEPTED');
    return {count:recorded?0:1};
  }},
  $transaction:fn=>fn(db)
};
require('node:test')('matches sent only, ignores replay and unrelated queue ids',async()=>{
  const result=await importLogs([start,sent.replace('sent','deferred'),sent.replace('ABC','DEF'),sent,sent],db);
  assert.deepEqual(result,{matched:2,added:1});
  assert.equal(lookups,2);
  assert.equal(recorded,1);
});
