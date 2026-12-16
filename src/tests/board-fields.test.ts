import test from 'node:test';
import assert from 'node:assert/strict';
import {isSpaceNoise, taskFields} from '../shared/board-fields';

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
