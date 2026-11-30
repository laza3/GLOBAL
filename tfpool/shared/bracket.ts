/**
 * Génération de tableaux de compétition — partagé serveur/client et testable isolément.
 *
 * Élimination directe : taille = prochaine puissance de 2 ≥ n ; les `size − n` meilleures têtes de série reçoivent un
 * « bye » (exempt du 1er tour). Championnat : toutes les rencontres, réparties en journées (méthode du cercle).
 */

/** Ordre standard des têtes de série dans un tableau de `size` places (1 vs size, 2 vs size−1 …, séparées par moitié). */
export function bracketOrder(size: number): number[] {
  let order = [1];
  while (order.length < size) {
    const n = order.length * 2;
    order = order.flatMap((s) => [s, n + 1 - s]);
  }
  return order;
}

export interface BracketMatch {
  round: number; // 1 = premier tour
  position: number; // index dans le tour
  /** Index (0-based dans la liste des joueurs classés par tête de série) ou null = exempt/à venir. */
  a: number | null;
  b: number | null;
  bye: boolean;
}

export function singleEliminationRounds(n: number): number {
  return Math.max(1, Math.ceil(Math.log2(Math.max(2, n))));
}

/** Matchs du 1er tour + cases vides des tours suivants. `n` = nombre de joueurs (≥ 2). */
export function buildSingleElimination(n: number): BracketMatch[] {
  if (n < 2) throw new Error('Au moins 2 joueurs sont nécessaires.');
  const size = 2 ** singleEliminationRounds(n);
  const order = bracketOrder(size); // tête de série s (1-based) → joueur s−1 s'il existe
  const out: BracketMatch[] = [];
  for (let i = 0; i < size / 2; i++) {
    const sa = order[2 * i]!;
    const sb = order[2 * i + 1]!;
    const a = sa <= n ? sa - 1 : null;
    const b = sb <= n ? sb - 1 : null;
    out.push({ round: 1, position: i, a, b, bye: a == null || b == null });
  }
  for (let r = 2, count = size / 4; count >= 1; r++, count /= 2) for (let p = 0; p < count; p++) out.push({ round: r, position: p, a: null, b: null, bye: false });
  return out;
}

export interface RRMatch {
  round: number;
  position: number;
  a: number;
  b: number;
}

/** Championnat (chacun contre chacun) : méthode du cercle ; avec un nombre impair de joueurs, un joueur est exempt à chaque journée. */
export function buildRoundRobin(n: number): RRMatch[] {
  if (n < 2) throw new Error('Au moins 2 joueurs sont nécessaires.');
  const players: (number | null)[] = Array.from({ length: n }, (_, i) => i);
  if (n % 2 === 1) players.push(null);
  const m = players.length;
  const out: RRMatch[] = [];
  for (let r = 0; r < m - 1; r++) {
    let pos = 0;
    for (let i = 0; i < m / 2; i++) {
      const a = players[i];
      const b = players[m - 1 - i];
      if (a != null && b != null) out.push({ round: r + 1, position: pos++, a, b });
    }
    players.splice(1, 0, players.pop()!); // rotation en gardant le premier fixe
  }
  return out;
}

/** Rang final d'un joueur éliminé au tour `round` d'un tableau à `rounds` tours (finaliste = 2, demi = 3, quart = 5, …). */
export const eliminationRank = (round: number, rounds: number) => 2 ** (rounds - round) + 1;

/** Nom lisible d'un tour d'élimination. */
export function roundName(round: number, rounds: number): string {
  const left = rounds - round;
  return left === 0 ? 'Finale' : left === 1 ? 'Demi-finales' : left === 2 ? 'Quarts de finale' : left === 3 ? 'Huitièmes de finale' : `Tour ${round}`;
}
