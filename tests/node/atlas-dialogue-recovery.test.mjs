import test from 'node:test';
import assert from 'node:assert/strict';
import {recoverDialogueDelivery} from '../../apps/web/src/assistant/dialogueRecovery.ts';
const base={delivered:()=>false,cancelled:()=>false,failure:'provider_unavailable'};
test('provider failure still reads committed ledger before deciding delivery',async()=>{
 let reads=0;const turns=[];
 const result=await recoverDialogueDelivery({...base,read:async()=>{reads++;turns.push('user','openai');return 'found';}});
 assert.equal(reads,1);assert.deepEqual(turns,['user','openai']);assert.equal(result,'persisted');
});
test('previous committed turn survives unavailable final read',async()=>assert.equal(await recoverDialogueDelivery({...base,delivered:()=>true,read:async()=>{throw Error('network');}}),'persisted'));
test('ambiguous transport failure never restores a possible duplicate draft',async()=>assert.equal(await recoverDialogueDelivery({...base,read:async()=> 'missing'}),'unconfirmed'));
test('confirmed preflight rejection restores unsent draft',async()=>assert.equal(await recoverDialogueDelivery({...base,failure:'dialogue_disabled',read:async()=> 'missing'}),'not_sent'));
test('interruption during final read suppresses stale UI updates',async()=>{let cancelled=false;assert.equal(await recoverDialogueDelivery({...base,cancelled:()=>cancelled,read:async()=>{cancelled=true;return 'found';}}),'cancelled');});
