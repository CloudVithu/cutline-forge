/** Production ProductApi: every call runs as the signed-in user. */
import api from '@forge/api';
import { makeProductApi, type ProductApi, type RawRequester } from './productApi';

export function createUserProductApi(): ProductApi {
  const user = api.asUser();
  const raw: RawRequester = {
    requestJira: (path, init) => user.requestJira(path, init),
    requestConfluence: (path, init) => user.requestConfluence(path, init),
  };
  return makeProductApi(raw);
}
