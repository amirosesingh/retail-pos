import { isCurrentEpoch, sessionEpoch } from "./session-epoch";

/** Retry reads only; permission, validation and schema errors stay definitive. */
export function isTransientReadError(error: unknown): boolean {
  const failure = error as { message?: string; code?: string; status?: number; name?: string } | null;
  if (!failure || failure.name === "AbortError") return false;
  const code = String(failure.code ?? "");
  const status = Number(failure.status ?? 0);
  if ((status >= 400 && status < 500 && ![408, 429].includes(status)) || /^(22|23|28|42)/.test(code)) return false;
  return [408, 429, 502, 503, 504].includes(status) ||
    ["57014", "53300", "ECONNRESET", "ETIMEDOUT"].includes(code) ||
    failure.name === "TimeoutError" ||
    /failed to fetch|fetch failed|network(?:error| error| request failed)|load failed|timed? ?out|connection (?:reset|closed|terminated)/i.test(failure.message ?? "");
}

export async function retryDataRead<T>(read: () => PromiseLike<T>, isCurrent: () => boolean = () => true): Promise<T> {
  const epoch = sessionEpoch();
  const valid = () => isCurrentEpoch(epoch) && isCurrent();
  for (let attempt = 0; ; attempt++) {
    if (!valid()) throw new Error("The data request was superseded by a newer session.");
    try {
      const result = await read();
      if (!valid()) throw new Error("The data request was superseded by a newer session.");
      return result;
    } catch (error) {
      if (attempt >= 2 || !valid() || !isTransientReadError(error) ||
          (typeof navigator !== "undefined" && navigator.onLine === false)) throw error;
      // Equal jitter avoids every till retrying at the same instant after an
      // outage. Keep the existing two-retry budget and maximum wait.
      const cap = Math.min(1200, 300 * 4 ** attempt);
      await new Promise(resolve => setTimeout(resolve, cap / 2 + Math.random() * cap / 2));
    }
  }
}

export type WorkspaceRead = {
  current: () => boolean;
  signal: AbortSignal;
  progress: (completed: number) => void;
  retryOnline: boolean;
  /** Optional web startup budget for parallel table reads, scoped to one attempt. */
  concurrency?: number;
};

/** A transient error in one independent slice must not replay the whole catalogue.
 * Return the final response to the existing platform-specific error handler. */
export function workspaceReader(attempt?: WorkspaceRead) {
  const epoch = sessionEpoch();
  const limit = Math.max(1, attempt?.concurrency ?? Infinity);
  let active = 0;
  const waiting: Array<() => void> = [];
  return async <T extends { error: unknown; status?: number }>(read: () => PromiseLike<T>): Promise<T> => {
    if (!attempt?.retryOnline) return read();
    const current = () => isCurrentEpoch(epoch) && attempt.current() && !attempt.signal.aborted;
    let failed: T | undefined;
    if (active >= limit) await new Promise<void>(resume => waiting.push(resume));
    else active++;
    try {
      return await retryDataRead(async () => {
        failed = undefined;
        const result = await read();
        if (result.error) {
          // Some SDK responses only carry the denial on the HTTP envelope.
          if (result.status && result.status >= 400 && result.status < 500 &&
              result.status !== 408 && result.status !== 429) return result;
          failed = result;
          throw result.error;
        }
        return result;
      }, current);
    } catch (error) {
      if (failed && failed.error === error && current()) return failed;
      throw error;
    } finally {
      // Transfer the occupied slot directly. retryDataRead checks scope again
      // before starting a queued request or retrying after a network delay.
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

/** Bound a composite read too, including credential/client restoration before HTTP starts. */
export async function withReadDeadline<T>(read: () => PromiseLike<T>, milliseconds = 45_000): Promise<T> {
  return withProgressDeadline(() => read(), milliseconds);
}

/** Only a new, validated page extends the deadline. Polls and retries do not. */
export async function withProgressDeadline<T>(
  read: (progress: (rows: number) => void) => PromiseLike<T>,
  milliseconds: number,
  signal?: AbortSignal,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let finished = false;
  let highest = 0;
  let cancel: () => void;
  let progress: (rows: number) => void;
  const deadline = new Promise<never>((_, reject) => {
    cancel = () => reject(new DOMException("Workspace read cancelled.", "AbortError"));
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => reject(new DOMException("The data service did not respond in time. Please retry.", "TimeoutError")), milliseconds);
    };
    progress = rows => {
      if (finished || !Number.isSafeInteger(rows) || rows <= highest) return;
      highest = rows;
      arm();
    };
    arm();
  });
  const abort = () => cancel();
  signal?.addEventListener("abort", abort, { once: true });
  try {
    if (signal?.aborted) throw new DOMException("Workspace read cancelled.", "AbortError");
    return await Promise.race([Promise.resolve().then(() => read(progress)), deadline]);
  } finally {
    finished = true;
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

/** Supply the same bounded web catalogue reader used at startup without
 * changing local SQL selection, foreground progress or session authority. */
export async function readWorkspaceCatchup<T>(
  online: boolean,
  stillCurrent: () => boolean,
  read: (attempt: WorkspaceRead) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const epoch = sessionEpoch();
  const current = () => !controller.signal.aborted && isCurrentEpoch(epoch) && stillCurrent();
  const check = () => {
    if (!current()) throw new DOMException("Workspace read superseded.", "AbortError");
  };
  try {
    return await withReadDeadline(async () => {
      check();
      const result = await read({ signal: controller.signal, current, retryOnline: online, progress: () => {} });
      check();
      return result;
    }, 60_000);
  } finally {
    controller.abort();
  }
}
