import { AsyncLocalStorage } from 'node:async_hooks';

type RequestContext = { requestId: string };

const storage = new AsyncLocalStorage<RequestContext>();

export const runWithRequestContext = <T>(context: RequestContext, fn: () => T): T => storage.run(context, fn);

/** The current request's id, available anywhere below the request middleware (e.g. audit logging). */
export const currentRequestId = (): string | undefined => storage.getStore()?.requestId;
