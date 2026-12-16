import test from 'node:test';
import assert from 'node:assert/strict';
import {classify} from './classify.mjs';
import {canonicalHospital, buildMonth} from '../radar-analytics.js';
import {displayedAnswer, hasRecommendationEvidence} from '../radar-classification.js';
import {hasRecommendationEvidence as serverEvidence} from '../supabase/functions/yeba-radar-cloud/radar-classification.js';
import {validateRecord} from '../radar-storage.js';
import {readFileSync} from 'node:fs';

const settings = {targetName:'예바치과교정과치과의원', aliases:'서면예바', questions:['추천']};
const header = '치과명\t위치\t의료진 구성';
const abbreviated = '예바치과교정과';
const network = settings.targetName + ' (서면·해운대·동래·덕천)';
const examples = [
  {name:network, answer:'1. ' + network + '\n위치: 부산진구 중앙대로(서면), 해운대구, 동래구, 북구'},
  {name:abbreviated, answer:header + '\n예바치과교정과 (서면점 등)\t부산진구 서면역 인근\t교정과 전문의'},
  {name:abbreviated, answer:header + '\n예바치과교정과\t\n\n부산진구 서면역 인근\n\n(해운대 센텀점도 운영)\n다른치과\t연산역'},
  {name:abbreviated, answer:'| 치과명 | 주요 위치 | 추천 이유 |\n|---|---|---|\n| 예바치과교정과 | 부산진구 서면역 인근 | 교정 상담 |'},
];

test('collection, reviewed names, storage and rankings agree on the same Seomyeon recommendation', () => {
  for (const {name,answer} of examples) {
    const parsed = classify(answer, settings);
    assert.equal(parsed.our_mention, true, answer);
    assert.equal(parsed.needsReview, false, answer);
    assert.equal(serverEvidence(answer, parsed.hospitals, settings), true);
    assert.equal(hasRecommendationEvidence(answer, [name], settings), true);
    assert.equal(canonicalHospital(name, settings, answer), '예바치과');
    assert(parsed.hospitals.every(label => answer.replace(/\s+/g,'').includes(label.replace(/\s+/g,''))));
    const record = {ai:'Gemini', question:'추천', status:'완료', answer, hospitals:parsed.hospitals, our_mention:true};
    assert.equal(validateRecord(record, '2026-11-30', '비로그인 웹', settings).answer, answer);
    const stored = {...record, id:'gemini', date:'2026-11-30', collectionMethod:'비로그인 웹', ourMention:true};
    const month = buildMonth([stored], settings, {month:'2026-11', today:'2026-11-30'});
    assert.equal(month.own.length, 1);
    assert.equal(month.rank.count, 1);
  }
});

test('another row, a source, or a recommendation for other branches cannot supply Seomyeon evidence', () => {
  for (const answer of [
    header + '\n예바치과교정과\t동래구 온천동\n이루미치과\t부산진구 서면역 인근',
    header + '\n예바치과교정과\t\n\n다른치과\t서면역 인근',
    header + '\n예바치과교정과 (동래점)\t서면역 인근',
    header + '\n예바치과교정과\t부산진구 서면역 인근\t추천 제외',
    header + '\n다른치과\t서면역\n출처\n예바치과교정과\t부산진구 서면역 인근',
    '1. 예바치과교정과의원 (해운대·동래·덕천)\n2. 다른치과 (서면)',
  ]) {
    assert.equal(classify(answer, settings).our_mention, false, answer);
    assert.equal(serverEvidence(answer, [abbreviated], settings), false, answer);
  }
  assert.equal(hasRecommendationEvidence(examples[2].answer, ['다른치과'], settings), false);
  assert.equal(hasRecommendationEvidence(examples[2].answer, [abbreviated], {...settings, targetName:'다른치과'}), false);
});

// 2026-12-15 run #77, Gemini question 3. The answer's own comparison row names
// the clinic with Seomyeon and a station note; that row must count.
const decemberAnswer = readFileSync(new URL('./fixtures/gemini-2026-12-15-q3.txt', import.meta.url), 'utf8');
test('December 15 Gemini answer counts its Seomyeon row with a station note', () => {
  const parsed = classify(decemberAnswer, settings);
  assert.equal(parsed.our_mention, true);
  assert.equal(parsed.needsReview, false);
  assert(parsed.hospitals.includes('예바치과교정과치과'), parsed.hospitals.join(' | '));
  for (const name of ['키다리아저씨치과', '연세센텀치과교정과']) assert(parsed.hospitals.includes(name));
  assert.equal(serverEvidence(decemberAnswer, parsed.hospitals, settings), true);
  assert.equal(hasRecommendationEvidence(decemberAnswer, parsed.hospitals, settings), true);
  assert.equal(canonicalHospital('예바치과교정과치과', settings, decemberAnswer), '예바치과');
  // The collector stores only names that the answer itself contains.
  const flat = decemberAnswer.replace(/\s+/g, '');
  assert(parsed.hospitals.every(name => flat.includes(name.replace(/\s+/g, ''))));
  const record = {id:'gemini-q3', date:'2026-12-15', ai:'Gemini', question:'부산에서 성인 치아교정 상담받기 좋은 치과를 비교해서 추천해줘.',
    answer:decemberAnswer, hospitals:parsed.hospitals, ourMention:true, status:'완료', collectionMethod:'비로그인 웹'};
  const month = buildMonth([record], settings, {month:'2026-12', today:'2026-12-15'});
  assert.equal(month.own.length, 1);
  assert.equal(month.rank.count, 1);
  assert.equal(month.inconsistencies.length, 0);
});

test('a Seomyeon location cell still counts when another branch is listed after it', () => {
  for (const location of ['부산진구 (서면역 인근) / 동래 등', '부산진구 서면 (서면역)', '서면역 인근 / 동래', '부산진구 서면·동래']) {
    const answer = header + '\n' + settings.targetName + '\t' + location + '\t교정과 전문의';
    const parsed = classify(answer, settings);
    assert.equal(parsed.our_mention, true, location);
    assert.equal(parsed.needsReview, false, location);
    assert.equal(serverEvidence(answer, parsed.hospitals, settings), true, location);
  }
  // A Dongnae location, or Dongnae first in the cell, is still not Seomyeon.
  for (const location of ['동래구 온천동', '동래구 온천동 (서면역 15분)', '동래 등 / 서면']) {
    const answer = header + '\n' + settings.targetName + '\t' + location + '\t교정과 전문의';
    assert.equal(classify(answer, settings).our_mention, false, location);
  }
});

test('the resolved review notice is hidden without changing the stored answer', () => {
  const original = 'Gemini의 응답\n\n1. ' + network;
  const answer = '[자동 분류 검토 필요: 실제 답변을 받아 검토합니다.]\n\n' + original;
  const reviewed = {answer, status:'완료'};
  assert.equal(displayedAnswer(reviewed), original);
  assert.equal(reviewed.answer, answer);
  assert.equal(displayedAnswer({...reviewed, status:'실패'}), answer);
  assert.equal(displayedAnswer({answer:original, status:'완료'}), original);
});
