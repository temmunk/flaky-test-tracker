import { PgBoss } from "pg-boss";

export type JobName = "rescore" | "pr-comment" | "check-run";

export interface JobQueue {
  send(name: JobName, data: Record<string, unknown>): Promise<void>;
}

/** pg-boss backed queue; starts lazily on first send and creates each named queue once. */
export function createPgBossQueue(url: string): JobQueue {
  let started: Promise<PgBoss> | undefined;
  const created = new Map<JobName, Promise<void>>();

  const getBoss = () => {
    started ??= (async () => {
      const boss = new PgBoss(url);
      await boss.start();
      return boss;
    })();
    return started;
  };

  return {
    async send(name, data) {
      const boss = await getBoss();
      let ready = created.get(name);
      if (!ready) {
        ready = boss.createQueue(name);
        created.set(name, ready);
      }
      await ready;
      await boss.send(name, data);
    },
  };
}
