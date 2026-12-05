import { PgBoss } from "pg-boss";

export type JobName = "rescore" | "pr-comment" | "check-run";

export interface JobQueue {
  send(name: JobName, data: Record<string, unknown>): Promise<void>;
}

/** The subset of PgBoss this queue uses; injectable for tests. */
export interface BossLike {
  on(event: "error", listener: (err: Error) => void): unknown;
  start(): Promise<unknown>;
  createQueue(name: string): Promise<void>;
  send(name: string, data: object): Promise<unknown>;
}

/**
 * pg-boss backed queue; starts lazily on first send and creates each named queue once.
 * A failed start or createQueue is not cached, so the next send retries it.
 */
export function createPgBossQueue(
  url: string,
  createBoss: (url: string) => BossLike = (u) => new PgBoss(u),
): JobQueue {
  let started: Promise<BossLike> | undefined;
  const created = new Map<JobName, Promise<void>>();

  const getBoss = () => {
    started ??= (async () => {
      const boss = createBoss(url);
      // Without a listener, a background pg-boss error is an unhandled 'error' event and kills the process.
      boss.on("error", (err) => console.error("pg-boss error", err));
      await boss.start();
      return boss;
    })().catch((err: unknown) => {
      started = undefined;
      throw err;
    });
    return started;
  };

  return {
    async send(name, data) {
      const boss = await getBoss();
      let ready = created.get(name);
      if (!ready) {
        ready = boss.createQueue(name).catch((err: unknown) => {
          created.delete(name);
          throw err;
        });
        created.set(name, ready);
      }
      await ready;
      await boss.send(name, data);
    },
  };
}
