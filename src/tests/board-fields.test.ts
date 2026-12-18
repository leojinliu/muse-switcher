import test from 'node:test';
import assert from 'node:assert/strict';
import {isSpaceNoise, taskFields, orderedTasks} from '../shared/board-fields';

test('only remove the library action from Spaces',()=>{
  assert.ok(isSpaceNoise(' Show in\nLibrary '));
  assert.ok(!isSpaceNoise('Show in library notes'));
});

test('extract next occurrence without overwriting structured values',()=>{
  assert.deepEqual(taskFields('Brief · Tomorrow 9:30 AM','Daily',''),{title:'Brief',schedule:'Daily',nextRun:'Tomorrow 9:30 AM'});
  assert.equal(taskFields('09:00 | Brief','','').title,'Brief');
  assert.equal(taskFields('Brief 09:00','','Tomorrow 10:00').nextRun,'Tomorrow 10:00');
  assert.equal(taskFields('Brief','Every Monday 09:00','').nextRun,'09:00');
  assert.equal(taskFields('Brief 2026','','').title,'Brief 2026');
});

import { orderedAccounts } from '../shared/board-fields';
test('named profiles first in fixed order, stable unknowns, no input mutation',()=>{
  const accounts=['x','阿哒','阿哒哒','咪头子','小小咪头','y','小咪头'].map(alias=>({alias}));
  assert.deepEqual(orderedAccounts(accounts).map(a=>a.alias),['小咪头','小小咪头','咪头子','阿哒哒','阿哒','x','y']);
  assert.equal(accounts[0].alias,'x');
});

test('next run sorts within a board without mutating cache; unknowns and ties stay stable',()=>{
  const now=new Date(2026,11,16,7);
  const values=['—','Tomorrow 8 AM','下午2:00','09:00','Today 9 AM','', '12月17日 07:00','localized'];
  const rows=values.map((nextRun,i)=>({nextRun,schedule:'',nextStamp:i===7?new Date(2026,11,16,10).getTime():undefined}));
  assert.deepEqual(orderedTasks(rows,now).map(r=>rows.indexOf(r)),[3,4,7,2,6,1,0,5]);
  assert.deepEqual(rows.map(r=>r.nextRun),values);
});

import { taskLabel } from '../shared/board-fields';
test('task detail preserves hyphens in title and extra separators in details',()=>{
  assert.deepEqual(taskLabel('Wi-Fi - check - 2026-01-02'),{title:'Wi-Fi',detail:'check - 2026-01-02'});
  assert.deepEqual(taskLabel('Wi-Fi','check'),{title:'Wi-Fi',detail:'check'});
  assert.deepEqual(taskLabel('Wi-Fi'),{title:'Wi-Fi',detail:''});
});

import { dedupeSpaces } from '../shared/board-fields';
test('spaces dedupe merges DOM icon row with protocol slug/path row',()=>{
  const rows=[
    {id:'dom-1',accountId:'a',title:'Bridge',icon:'https://muse.ai/icon.png',schedule:'',status:''},
    {id:'/library/artifacts/bridge-x',accountId:'a',title:' bridge ',slug:'bridge-x',path:'/library/artifacts/bridge-x',icon:'🗂️',schedule:'',status:''},
    {id:'/library/artifacts/roon',accountId:'a',title:'Roon',slug:'roon',path:'/library/artifacts/roon',icon:'🎵',schedule:'',status:''},
    {id:'dom-2',accountId:'b',title:'Bridge',icon:'🌉',schedule:'',status:''}];
  const out=dedupeSpaces(rows);
  assert.equal(out.length,3);
  assert.equal(out[0].slug,'bridge-x');
  assert.equal(out[0].path,'/library/artifacts/bridge-x');
  assert.equal(out[0].icon,'https://muse.ai/icon.png');
  assert.equal(out[2].accountId,'b');
});

import { formatSchedule } from '../shared/board-fields';
test('formatSchedule maps known schedule tokens and passes unknown formats through',()=>{
  assert.equal(formatSchedule('interval@2h'),'Every 2h');
  assert.equal(formatSchedule('interval@5m'),'Every 5m');
  assert.equal(formatSchedule('interval@30s'),'Every 30s');
  assert.equal(formatSchedule('daily@00:00:00'),'Daily 00:00');
  assert.equal(formatSchedule('daily@07:30'),'Daily 07:30');
  assert.equal(formatSchedule('weekly@Sun-21:00:00'),'Weekly Sun 21:00');
  assert.equal(formatSchedule('weekly@Sun 21:00'),'Weekly Sun 21:00');
  assert.equal(formatSchedule('weekly@Mon,Tue,Thu,Fri-08:40:00'),'Weekly Mon/Tue/Thu/Fri 08:40');
  assert.equal(formatSchedule('weekly@mon, wed 09:05'),'Weekly Mon/Wed 09:05');
  assert.equal(formatSchedule('runonce@2027-01-16T09:00:00'),'Once 2027-01-16 09:00');
  assert.equal(formatSchedule('monthly@15-09:00:00'),'Monthly 15 09:00');
  assert.equal(formatSchedule('0 8 * * 1'),'0 8 * * 1');
  assert.equal(formatSchedule('Every weekday'),'Every weekday');
  assert.equal(formatSchedule(''),'');
});
