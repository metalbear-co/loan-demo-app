const CREDIT_SERVICE_URL = process.env.CREDIT_SERVICE_URL ?? "http://localhost:8081";

const MAX_ATTEMPTS = 3;
const TIMEOUT_MS = 2000;
const BASE_BACKOFF_MS = 200;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface CreditScore {
  id_number: string;
  score: number;
}

/**
 * The "resilient" outgoing call in this demo: bounded per-attempt timeout
 * plus retry with exponential backoff. This absorbs latency that stays under
 * TIMEOUT_MS, and faults that are intermittent enough for a later attempt to
 * get through. A dependency that fails every attempt still surfaces as an
 * error here, just later, which is the limit of what retries can do.
 */
export async function getCreditScore(
  idNumber: string,
  forwardHeaders: Record<string, string> = {}
): Promise<CreditScore | null> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const res = await fetch(`${CREDIT_SERVICE_URL}/credit/${encodeURIComponent(idNumber)}`, {
        headers: forwardHeaders,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });

      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`credit-check-service responded ${res.status}`);

      return (await res.json()) as CreditScore;
    } catch (err) {
      lastError = err;
      if (attempt < MAX_ATTEMPTS) {
        const backoffMs = BASE_BACKOFF_MS * 2 ** (attempt - 1);
        console.warn(
          `[credit-check-service] attempt ${attempt}/${MAX_ATTEMPTS} failed (${(err as Error).message}), retrying in ${backoffMs}ms`
        );
        await sleep(backoffMs);
      }
    }
  }

  throw new Error(`credit-check-service unreachable after ${MAX_ATTEMPTS} attempts: ${(lastError as Error)?.message}`);
}
