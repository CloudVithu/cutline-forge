/** Forge KVS adapter for the CutlineStore interface. */
import { kvs } from '@forge/kvs';
import type { CutlineStore } from './actions';

export const forgeStore: CutlineStore = {
  get: <T>(key: string) => kvs.get<T>(key),
  set: (key: string, value: unknown) => kvs.set(key, value),
};
