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
