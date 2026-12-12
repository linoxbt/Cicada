// A small pool of worker threads, one job per message. Each worker loads its own ggwave
// module, so the 4-instance limit applies per worker.

import { Worker } from "node:worker_threads";

interface Pending<J, R> {
  job: J;
  resolve: (r: R) => void;
  reject: (e: Error) => void;
}

export function makePool<J, R>(url: URL, size: number) {
  const queue: Pending<J, R>[] = [];
  const workers: Worker[] = [];
  let nextId = 0;
  const inFlight = new Map<number, Pending<J, R>>();
  const idle: Worker[] = [];
  const pump = () => {
    while (idle.length && queue.length) {
      const w = idle.pop() as Worker;
      const p = queue.shift() as Pending<J, R>;
      const id = nextId++;
      inFlight.set(id, p);
      w.postMessage({ id, job: p.job });
    }
  };
  for (let i = 0; i < size; i++) {
    const w = new Worker(url, { execArgv: ["--import", "tsx"] });
    w.on("message", (m: { ready?: true; id?: number; result?: R; error?: string }) => {
      if (m.id !== undefined) {
        const p = inFlight.get(m.id);
        inFlight.delete(m.id);
        if (m.error) p?.reject(new Error(m.error));
        else p?.resolve(m.result as R);
      }
      idle.push(w);
      pump();
    });
    w.on("error", (e: unknown) => {
      const err = e instanceof Error ? e : new Error(String(e));
      for (const p of inFlight.values()) p.reject(err);
    });
    workers.push(w);
  }
  return {
    run: (job: J) =>
      new Promise<R>((resolve, reject) => {
        queue.push({ job, resolve, reject });
        pump();
      }),
    close: () => Promise.all(workers.map((w) => w.terminate())),
  };
}
