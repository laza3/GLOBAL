import { useSyncExternalStore } from 'react';
import { serverNow } from './serverTime';

/**
 * Horloge partagée : UN seul intervalle pour toute l'application (chronomètres de toutes les tables),
 * basée sur l'heure du serveur (voir serverTime.ts).
 */
let now = serverNow();
const subs = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;

function subscribe(cb: () => void) {
  subs.add(cb);
  if (!timer) {
    timer = setInterval(() => {
      now = serverNow();
      subs.forEach((s) => s());
    }, 1000);
  }
  return () => {
    subs.delete(cb);
    if (!subs.size && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

/** Retourne l'heure serveur courante (ms), rafraîchie chaque seconde. */
export function useNow(): number {
  return useSyncExternalStore(subscribe, () => now, () => now);
}
