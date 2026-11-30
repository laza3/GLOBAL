import type { SessionDto } from '@/api/types';

/** Durée de jeu d'une session terminée/annulée (figée) à partir du DTO. */
export const elapsedFromDto = (s: SessionDto) => (s.status === 'ended' || s.status === 'cancelled' ? Math.max(0, (s.endedAt ?? s.startedAt) - s.startedAt - s.pausedTotalMs) : s.elapsedMs);
