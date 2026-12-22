/**
 * Saves the count a farmer sets on a batch photo. Quick taps on − / + send one request at a time and always end on
 * the last number tapped, so an older answer can never overwrite a newer one.
 */
const jobs = new Map();

export function saveCount(key, value, send) {
  const running = jobs.get(key);
  if (running) {
    running.value = value;
    return running.done;
  }
  const job = { value };
  jobs.set(key, job);
  job.done = (async () => {
    try {
      for (;;) {
        const sent = job.value;
        const result = await send(sent);
        if (Object.is(job.value, sent)) return result;
      }
    } finally {
      jobs.delete(key);
    }
  })();
  return job.done;
}

/** Waits for every count still being saved. False when one of them could not be saved. */
export async function countsSaved() {
  const results = await Promise.allSettled([...jobs.values()].map((job) => job.done));
  return results.every((r) => r.status === 'fulfilled');
}
