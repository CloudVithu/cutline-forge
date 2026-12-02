/** Resolver functions for the Jira global page, project page and issue panel. */
import Resolver from '@forge/resolver';
import { createUserProductApi } from '../adapters/forgeUserApi';
import type { InvocationContext } from '../services/caller';
import { forgeStore } from '../services/forgeStore';
import { RESOLVER_FUNCTIONS, createWorkspace, type Payload } from '../services/workspace';

const resolver = new Resolver();

for (const name of RESOLVER_FUNCTIONS) {
  resolver.define(name, async (req) => {
    // A fresh asUser() client per request: it acts as whoever made this call.
    const handlers = createWorkspace({ store: forgeStore, api: createUserProductApi() });
    return handlers[name]!((req.payload ?? {}) as Payload, (req.context ?? {}) as InvocationContext);
  });
}

export const uiResolverHandler = resolver.getDefinitions();
