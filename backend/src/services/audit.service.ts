import type { DbOrTx } from '../db/index.js';
import { auditLogs } from '../db/schema.js';
import type { Actor } from '../types/actor.js';
import { currentRequestId } from '../utils/requestContext.js';

type AuditEntry = {
  /** Dotted verb, e.g. "order.cancel". */
  action: string;
  entity: string;
  entityId: string | number;
  payload?: Record<string, unknown>;
};

const actorTypeOf = (actor: Actor | null) => {
  if (!actor) return 'system' as const;
  if (actor.via === 'agent') return 'agent' as const;
  return actor.role === 'admin' ? ('admin' as const) : ('user' as const);
};

/**
 * Records who changed what. Pass the transaction when the change happens in one,
 * so the audit row commits or rolls back together with the change itself.
 */
export async function recordAudit(executor: DbOrTx, actor: Actor | null, entry: AuditEntry): Promise<void> {
  await executor.insert(auditLogs).values({
    actorType: actorTypeOf(actor),
    actorId: actor?.userId ?? null,
    action: entry.action,
    entity: entry.entity,
    entityId: String(entry.entityId),
    payload: {
      ...entry.payload,
      ...(actor?.conversationId ? { conversationId: actor.conversationId } : {}),
    },
    requestId: currentRequestId() ?? null,
  });
}
