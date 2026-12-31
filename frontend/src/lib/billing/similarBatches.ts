/** Edits needed to turn one batch number into the other. */
function distance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previous = row;
  }
  return previous[b.length];
}

/** Batches a mistyped number probably meant, closest first. */
export function similarBatches<T extends { batch_no: string }>(typed: string, batches: T[]): T[] {
  const wanted = typed.trim().toUpperCase();
  return batches
    .map((batch) => ({ batch, score: distance(wanted, batch.batch_no.toUpperCase()) }))
    .filter((entry) => entry.score <= 2)
    .sort((a, b) => a.score - b.score)
    .slice(0, 3)
    .map((entry) => entry.batch);
}
