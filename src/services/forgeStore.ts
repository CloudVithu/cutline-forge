/** Forge KVS adapter for the CutlineStore interface. */
import { WhereConditions, kvs } from '@forge/kvs';
import type { CutlineStore } from './store';

export const forgeStore: CutlineStore = {
  get: <T>(key: string) => kvs.get<T>(key),
  set: (key: string, value: unknown) => kvs.set(key, value),
  delete: (key: string) => kvs.delete(key),
  async listKeys(prefix: string) {
    const keys: string[] = [];
    let cursor: string | undefined;
    do {
      let q = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(100);
      if (cursor) q = q.cursor(cursor);
      const page = await q.getMany<unknown>();
      for (const r of page.results) keys.push(r.key);
      cursor = page.nextCursor;
    } while (cursor);
    return keys;
  },
};
