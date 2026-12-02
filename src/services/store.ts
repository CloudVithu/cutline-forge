/** Storage interface used by actions and resolvers (Forge KVS in production). */
export interface CutlineStore {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  /** Every key that starts with the prefix. */
  listKeys(prefix: string): Promise<string[]>;
}
