import test from 'node:test';
import assert from 'node:assert/strict';
import {searchSince,friendlyTime} from '../shared/search-time';

// 2026-12-16 18:30 NZDT (UTC+13) = 05:30Z, a Wednesday.
const now=Date.UTC(2026,11,16,5,30);
test('Auckland today/week/month windows',()=>{
  assert.equal(searchSince('today',now),Date.UTC(2026,11,15,11,0));
  assert.equal(searchSince('week',now),Date.UTC(2026,11,13,11,0));
  assert.equal(searchSince('month',now),Date.UTC(2026,10,30,11,0));
  assert.equal(searchSince('all',now),undefined);
});
test('friendly time hides raw ISO',()=>{
  assert.match(friendlyTime(now-5*60000,now),/5 分钟前 · 12月16日 18:25/);
  assert.equal(friendlyTime(null,now),'时间未知');
});
