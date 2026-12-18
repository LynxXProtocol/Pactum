import {describe,it} from 'node:test';import assert from 'node:assert/strict';
import {NotificationPreferencesService,type NotificationPreferences,type NotificationPreferencesInput,type NotificationPreferencesRepository} from './preferencesService';
const address='G'.padEnd(56,'A');
class MemoryRepo implements NotificationPreferencesRepository{
 value:NotificationPreferences|null=null;hash='';
 async get(){return this.value}
 async save(a:string,i:NotificationPreferencesInput,h:string){this.hash=h;const saved:NotificationPreferences={address:a,emailReminders:i.emailReminders??this.value?.emailReminders??false,timezone:i.timezone??this.value?.timezone??'UTC',unsubscribedAt:i.emailReminders===true?null:i.emailReminders===false?new Date().toISOString():this.value?.unsubscribedAt??null,updatedAt:new Date().toISOString(),mandatoryInAppSettlementNotifications:true};this.value=saved;return saved}
 async unsubscribe(h:string){if(!this.value||h!==this.hash||!this.value.emailReminders)return false;this.value.emailReminders=false;this.value.unsubscribedAt=new Date().toISOString();return true}
}
describe('notification preferences',()=>{
 it('defaults optional email reminders off while retaining mandatory in-app notifications',async()=>{const v=await new NotificationPreferencesService(new MemoryRepo()).get(address);assert.equal(v.emailReminders,false);assert.equal(v.timezone,'UTC');assert.equal(v.mandatoryInAppSettlementNotifications,true)});
 it('saves explicit consent and timezone',async()=>{const v=await new NotificationPreferencesService(new MemoryRepo()).update(address,{emailReminders:true,timezone:'Africa/Lagos'});assert.equal(v.emailReminders,true);assert.equal(v.timezone,'Africa/Lagos');assert.ok(v.unsubscribeToken)});
 it('rejects malformed preferences and invalid timezone identifiers',async()=>{const s=new NotificationPreferencesService(new MemoryRepo());await assert.rejects(s.update(address,{emailReminders:'yes'}),{code:'BAD_REQUEST'});await assert.rejects(s.update(address,{timezone:'Mars/Olympus'}),{code:'INVALID_TIMEZONE'});await assert.rejects(s.update(address,{timezone:'UTC',extra:true}),{code:'BAD_REQUEST'})});
 it('supports one-click unsubscribe and preserves in-app settlement notifications',async()=>{const r=new MemoryRepo(),s=new NotificationPreferencesService(r),v=await s.update(address,{emailReminders:true});assert.equal(await s.unsubscribe(v.unsubscribeToken!),true);assert.equal(await s.unsubscribe(v.unsubscribeToken!),false);const current=await s.get(address);assert.equal(current.emailReminders,false);assert.ok(current.unsubscribedAt);assert.equal(current.mandatoryInAppSettlementNotifications,true)})
});
