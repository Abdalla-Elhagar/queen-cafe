import type { DB } from '../db/connection';
import type { SessionUser } from '../../shared/types';

export interface Session { user: SessionUser | null }
export interface Ctx { db: DB; user: SessionUser; session: Session }
