import { Client } from 'pg';

async function waitForBlocked(db: Client, count: number): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const { rows } = await db.query<{ blocked: number }>(`
      SELECT count(*)::int AS blocked FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'`);
    if (rows[0].blocked >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Esperava ${count} pedidos parados numa trava.`);
}

/**
 * Executa `sql` numa transação aberta, dispara os pedidos em ordem, cada um só
 * depois de o anterior parar na trava, e então confirma a transação.
 */
export async function raceAgainst<T>(
  sql: string,
  params: unknown[],
  requests: (() => Promise<T>)[],
): Promise<T[]> {
  const connectionString = process.env.DATABASE_URL;
  const other = new Client({ connectionString });
  const observer = new Client({ connectionString });
  await Promise.all([other.connect(), observer.connect()]);
  try {
    await other.query('BEGIN');
    await other.query(sql, params);
    const pending: Promise<T>[] = [];
    for (const start of requests) {
      pending.push(start());
      await waitForBlocked(observer, pending.length);
    }
    await other.query('COMMIT');
    return await Promise.all(pending);
  } finally {
    await Promise.all([other.end(), observer.end()]);
  }
}
