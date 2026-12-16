// Bounded retries for answers that were not collected in the first pass.
// The job runs under a workflow timeout, so a retry is allowed only while both
// the attempt count and the remaining run time leave room for it.

export const RETRY_KEY = '\u0000';

export const DEFAULT_RETRY_CONFIG = {
  maxAttempts: 3,      // collection failures: first pass + two retries
  reviewAttempts: 2,   // answers already held for classification review: one retry
  delayMinutes: 10,    // wait before a retry pass
  minDelayMinutes: 1,  // shortest wait worth calling a retry
  budgetMinutes: 24,   // collect run; the workflow itself is capped at 30 minutes
  attemptMinutes: 4,   // conservative cost of one answer, including page load
};

const setting = (value, fallback, min, max) => {
  const number = Number(value);
  return Number.isFinite(number) && number >= min && number <= max ? number : fallback;
};

export function retryConfig(env = {}) {
  return {
    ...DEFAULT_RETRY_CONFIG,
    maxAttempts: setting(env.RETRY_MAX_ATTEMPTS, DEFAULT_RETRY_CONFIG.maxAttempts, 1, 5),
    reviewAttempts: setting(env.RETRY_REVIEW_ATTEMPTS, DEFAULT_RETRY_CONFIG.reviewAttempts, 1, 5),
    delayMinutes: setting(env.RETRY_DELAY_MINUTES, DEFAULT_RETRY_CONFIG.delayMinutes, 1, 60),
    budgetMinutes: setting(env.RUN_BUDGET_MINUTES, DEFAULT_RETRY_CONFIG.budgetMinutes, 1, 120),
  };
}

export const retryKey = (ai, question) => `${ai}${RETRY_KEY}${question}`;

// Keys still worth another attempt: review holds get one retry, genuine
// collection failures get the full allowance.
export function pendingKeys(keys, { attempts = {}, reviewKeys = new Set(), config = {} } = {}) {
  const { maxAttempts, reviewAttempts } = { ...DEFAULT_RETRY_CONFIG, ...config };
  return keys.filter(key => (attempts[key] || 0) < (reviewKeys.has(key) ? reviewAttempts : maxAttempts));
}

export function planRetry({ remaining = [], elapsedMinutes = 0, config = {} } = {}) {
  const { delayMinutes, minDelayMinutes, budgetMinutes, attemptMinutes } = { ...DEFAULT_RETRY_CONFIG, ...config };
  const items = [...remaining];
  if (!items.length) return { retry: false, reason: 'complete', delayMinutes: 0, items };
  const neededMinutes = items.length * attemptMinutes;
  if (elapsedMinutes + delayMinutes + neededMinutes <= budgetMinutes) {
    return { retry: true, reason: 'incomplete', delayMinutes, waitMs: Math.round(delayMinutes * 60000), items, neededMinutes };
  }
  // Keep some of the wait when the rest of the run still fits; a retry that
  // starts too close to the job timeout would be cut off mid-answer.
  const available = budgetMinutes - elapsedMinutes - neededMinutes;
  if (available >= minDelayMinutes) {
    return { retry: true, reason: 'shortened_wait', delayMinutes: available, waitMs: Math.round(available * 60000), items, neededMinutes };
  }
  return { retry: false, reason: 'time_budget', delayMinutes: 0, items, neededMinutes };
}

// Runs the first pass, then retries only what is still missing until every
// answer is collected, its allowance is used up, or the run budget is gone.
export async function runRetryLoop({
  collectPass, readState, missingKeys, attempts = {}, reviewKeys = new Set(), config = {},
  startedAt = Date.now(), now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  log = () => {},
}) {
  let rounds = 0;
  let last = { retry: false, reason: 'complete', items: [] };
  await collectPass({ retryPass: false, round: 0 });
  for (;;) {
    const state = await readState();
    const missing = missingKeys(state);
    const remaining = pendingKeys(missing, { attempts, reviewKeys, config });
    last = planRetry({ remaining, elapsedMinutes: (now() - startedAt) / 60000, config });
    if (!last.retry && !remaining.length && missing.length) last = { ...last, reason: 'attempts_exhausted', items: missing };
    if (!last.retry) return { rounds, last };
    rounds++;
    log(last, rounds);
    await sleep(last.waitMs);
    await collectPass({ retryPass: true, round: rounds });
  }
}
