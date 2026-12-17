import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

test('cleanCitations strips full, partial tail, and partial end-of-string citations without touching ordinary text',()=>{
  const src=readFileSync('src/renderer/universal-search.ts','utf8');
  const m=src.match(/export function cleanCitations\(text:string\):string \{[\s\S]*?^\}/m);
  assert.ok(m,'cleanCitations found');
  const cleanCitations=new Function(
    m[0].replace(/^export function cleanCitations\(text:string\):string/,'function cleanCitations(text)')+'; return cleanCitations;'
  )() as (text:string)=>string;

  // Complete citations
  assert.equal(cleanCitations('结论如下【8682658067340965†L16-L17】。'),'结论如下。');
  assert.equal(cleanCitations('Hello 【123†L5】 world.'),'Hello world.');
  assert.equal(cleanCitations('【8682658067340965†L1-2】'),'');

  // Partial tail (opening 【 cut off by snippet truncation)
  assert.equal(cleanCitations('…8682658067340965†L16-L17】这是正文'),'这是正文');
  assert.equal(cleanCitations('… 8682658067340965†L16-L17】 这是正文'),'这是正文');
  assert.equal(cleanCitations('8682658067340965†L16】 这是正文'),'这是正文');
  assert.equal(cleanCitations('前文 8682658067340965†L16-L17】 后文'),'前文 后文');
  assert.equal(cleanCitations('…†L16-L17】这是正文'),'这是正文');
  assert.equal(cleanCitations('前文 2026 8682658067340965†L16】'),'前文 2026');

  // Leading partial at end-of-string without closing 】
  assert.equal(cleanCitations('这是正文【8682658067340965†L16-L17…'),'这是正文');
  assert.equal(cleanCitations('这是正文【8682658067340965†L16-L17'),'这是正文');
  assert.equal(cleanCitations('这是正文【8682658067340965†L16-L'),'这是正文');
  assert.equal(cleanCitations('这是正文【8682658067340965†L…'),'这是正文');
  assert.equal(cleanCitations('这是正文【8682658067340965†L'),'这是正文');
  assert.equal(cleanCitations('这是正文【普通括号】和【8682658067340965†L16…'),'这是正文【普通括号】和');

  // Both start partial tail and end leading partial
  assert.equal(cleanCitations('…8682658067340965†L16-L17】中间内容【999†L20…'),'中间内容');

  // Ordinary 【...】 text and normal numbers/dates untouched
  assert.equal(cleanCitations('【重要通知】2026-12-17 18:30 会议记录 8682658067340965'),'【重要通知】2026-12-17 18:30 会议记录 8682658067340965');
  assert.equal(cleanCitations('…16-L17】保留无标记后缀'),'…16-L17】保留无标记后缀');
  assert.equal(cleanCitations('正文【未闭合普通括号'),'正文【未闭合普通括号');
  assert.equal(cleanCitations('正文【ordinary†List'),'正文【ordinary†List');
});
