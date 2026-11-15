export type Role = 'customer' | 'admin';

/**
 * Who a request is acting as. Every service function takes one and enforces
 * ownership against `userId`.
 */
export type Actor = {
  userId: number;
  role: Role;
  /**
   * 'user'  = the person themselves, through a session.
   * 'agent' = the AI service acting on the user's behalf with a delegated token.
   *           Agent actors are always treated as customers, never as admins.
   */
  via: 'user' | 'agent';
  /** Set for agent actors when the delegated token is scoped to one conversation. */
  conversationId?: string;
};

export const isAdmin = (actor: Actor) => actor.role === 'admin' && actor.via === 'user';
