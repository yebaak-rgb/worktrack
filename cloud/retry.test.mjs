import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_RETRY_CONFIG, retryConfig, retryKey, pendingKeys, planRetry, runRetryLoop } from './retry.mjs';

const config = { ...DEFAULT_RETRY_CONFIG };

test('a complete run schedules no retry', () => {
  const decision = planRetry({ remaining: [], elapsedMinutes: 6, config });
  assert.equal(decision.retry, false);
  assert.equal(decision.reason, 'complete');
});

test('missing answers are retried after the configured wait', () => {
  const remaining = [retryKey('Gemini', '질문 3'), retryKey('ChatGPT', '질문 1')];
  const decision = planRetry({ remaining, elapsedMinutes: 4, config });
  assert.equal(decision.retry, true);
  assert.equal(decision.reason, 'incomplete');
  assert.equal(decision.delayMinutes, DEFAULT_RETRY_CONFIG.delayMinutes);
  assert.equal(decision.waitMs, DEFAULT_RETRY_CONFIG.delayMinutes * 60000);
  assert.deepEqual(decision.items, remaining);
});

test('the wait shrinks instead of running into the job timeout', () => {
  const decision = planRetry({ remaining: [retryKey('Gemini', '질문 3')], elapsedMinutes: 18, config });
  assert.equal(decision.retry, true);
  assert.equal(decision.reason, 'shortened_wait');
  assert.equal(decision.delayMinutes, 2);
  assert(decision.delayMinutes < DEFAULT_RETRY_CONFIG.delayMinutes);
});

test('no retry starts when the remaining time cannot cover the answers', () => {
  const remaining = [retryKey('Gemini', '질문 1'), retryKey('Gemini', '질문 2'), retryKey('ChatGPT', '질문 3')];
  const decision = planRetry({ remaining, elapsedMinutes: 22, config });
  assert.equal(decision.retry, false);
  assert.equal(decision.reason, 'time_budget');
  assert.deepEqual(decision.items, remaining);
});

test('retry count is capped per answer so a run cannot loop', () => {
  const key = retryKey('Gemini', '질문 3');
  const reviewKey = retryKey('Gemini', '질문 1');
  const reviewKeys = new Set([reviewKey]);
  assert.deepEqual(pendingKeys([key, reviewKey], { attempts: {}, reviewKeys, config }), [key, reviewKey]);
  assert.deepEqual(pendingKeys([key, reviewKey], { attempts: { [key]: 1, [reviewKey]: 1 }, reviewKeys, config }), [key, reviewKey]);
  assert.deepEqual(pendingKeys([key, reviewKey], { attempts: { [key]: 2, [reviewKey]: 2 }, reviewKeys, config }), [key]);
  assert.deepEqual(pendingKeys([key, reviewKey], { attempts: { [key]: 3, [reviewKey]: 2 }, reviewKeys, config }), []);
  assert.deepEqual(pendingKeys([key], { attempts: { [key]: 3 }, config }), []);
});

test('run settings come from the environment only within safe bounds', () => {
  assert.deepEqual(retryConfig({}), DEFAULT_RETRY_CONFIG);
  assert.equal(retryConfig({ RETRY_DELAY_MINUTES: '12' }).delayMinutes, 12);
  assert.equal(retryConfig({ RETRY_MAX_ATTEMPTS: '2' }).maxAttempts, 2);
  assert.equal(retryConfig({ RETRY_DELAY_MINUTES: '0' }).delayMinutes, DEFAULT_RETRY_CONFIG.delayMinutes);
  assert.equal(retryConfig({ RETRY_MAX_ATTEMPTS: '99' }).maxAttempts, DEFAULT_RETRY_CONFIG.maxAttempts);
  assert.equal(retryConfig({ RUN_BUDGET_MINUTES: 'abc' }).budgetMinutes, DEFAULT_RETRY_CONFIG.budgetMinutes);
  assert(DEFAULT_RETRY_CONFIG.budgetMinutes < 30, 'must stay under the workflow timeout');
});

test('keys keep AI and question apart, including identical question text', () => {
  assert.notEqual(retryKey('Gemini', 'q'), retryKey('ChatGPT', 'q'));
  assert.equal(retryKey('Gemini', 'q'), retryKey('Gemini', 'q'));
});

function fakeRun({ succeedsAt, startedAt = 0, clock = () => 5 * 60000, questions = ['q1', 'q2'] }) {
  const stored = new Set();
  const attempts = {};
  const seen = [];
  const sleeps = [];
  const run = () => runRetryLoop({
    config, attempts, reviewKeys: new Set(), startedAt, now: clock,
    sleep: async ms => { sleeps.push(ms); },
    // Mirrors the collector: only answers absent from the site are fetched.
    readState: async () => ({ completed: [...stored].map(key => {
      const [ai, question] = key.split('\u0000');
      return { ai, question };
    }) }),
    missingKeys: state => questions.map(question => retryKey('Gemini', question))
      .filter(key => !state.completed.some(r => retryKey(r.ai, r.question) === key)),
    collectPass: async () => {
      for (const question of questions) {
        const key = retryKey('Gemini', question);
        if (stored.has(key)) continue;
        if (!pendingKeys([key], { attempts, config }).length) continue;
        attempts[key] = (attempts[key] || 0) + 1;
        seen.push(`${key.split('\u0000')[1]}#${attempts[key]}`);
        if (attempts[key] >= succeedsAt[question]) stored.add(key);
      }
    },
  });
  return { run, seen, sleeps, attempts, stored };
}

test('a retry pass collects only the missing answer and then finishes', async () => {
  const { run, seen, sleeps } = fakeRun({ succeedsAt: { q1: 1, q2: 2 } });
  const outcome = await run();
  assert.deepEqual(seen, ['q1#1', 'q2#1', 'q2#2']);
  assert.equal(sleeps.length, 1);
  assert.equal(sleeps[0], DEFAULT_RETRY_CONFIG.delayMinutes * 60000);
  assert.equal(outcome.rounds, 1);
  assert.equal(outcome.last.reason, 'complete');
});

test('an answer that never arrives stops after the attempt cap', async () => {
  const { run, seen } = fakeRun({ succeedsAt: { q1: 1, q2: 99 } });
  const outcome = await run();
  assert.equal(seen.filter(item => item.startsWith('q2')).length, DEFAULT_RETRY_CONFIG.maxAttempts);
  assert.equal(outcome.rounds, DEFAULT_RETRY_CONFIG.maxAttempts - 1);
  assert.equal(outcome.last.reason, 'attempts_exhausted');
});

test('no retry pass starts once the run budget is used up', async () => {
  const { run, seen, sleeps } = fakeRun({ succeedsAt: { q1: 1, q2: 99 }, clock: () => DEFAULT_RETRY_CONFIG.budgetMinutes * 60000 });
  const outcome = await run();
  assert.deepEqual(seen, ['q1#1', 'q2#1']);
  assert.equal(sleeps.length, 0);
  assert.equal(outcome.rounds, 0);
  assert.equal(outcome.last.reason, 'time_budget');
});
