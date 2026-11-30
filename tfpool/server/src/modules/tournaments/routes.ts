import { Router } from 'express';
import crypto from 'node:crypto';
import { getDb, tx } from '../../db/connection';
import { badRequest, conflict, notFound } from '../../lib/errors';
import { body, intParam, z, zOpt, zReason, zReq } from '../../lib/validate';
import { logActivity } from '../../lib/activity';
import { clientIp } from '../../auth/sessions';
import { requirePerm } from '../../auth/middleware';
import { emitChange } from '../../lib/realtime';
import { formatAr } from '@shared/money';
import { buildRoundRobin, buildSingleElimination, eliminationRank, roundName, singleEliminationRounds } from '@shared/bracket';
import { addLine, createInvoice, getInvoice, recalcInvoice } from '../cash/service';
import { normPhone } from '../customers/routes';

export const tournamentsRouter = Router(); // /api/tournaments

interface TRow { id: number; name: string; starts_at: number; game_type: string; rules: string | null; entry_fee: number; prize_info: string | null; format: 'single_elim' | 'round_robin'; max_players: number | null; status: 'registration' | 'in_progress' | 'finished' | 'cancelled'; winner_player_id: number | null; created_at: number; started_at: number | null; finished_at: number | null }
interface PRow { id: number; tournament_id: number; customer_id: number | null; name: string; phone: string | null; seed: number | null; status: 'registered' | 'withdrawn'; invoice_id: number | null; final_rank: number | null }
interface MRow { id: number; tournament_id: number; round: number; position: number; player_a_id: number | null; player_b_id: number | null; score_a: number | null; score_b: number | null; winner_id: number | null; status: 'pending' | 'ready' | 'in_progress' | 'done' | 'bye'; table_id: number | null; next_match_id: number | null; next_slot: 'a' | 'b' | null; scheduled_at: number | null; played_at: number | null }

const getT = (id: number): TRow => {
  const t = getDb().prepare('SELECT * FROM tournaments WHERE id = ?').get(id) as TRow | undefined;
  if (!t) throw notFound('Tournoi introuvable.');
  return t;
};

const activePlayers = (tid: number) => getDb().prepare("SELECT * FROM tournament_players WHERE tournament_id = ? AND status = 'registered' ORDER BY COALESCE(seed, 9999), id").all(tid) as PRow[];

const tDto = (t: TRow) => {
  const n = (getDb().prepare("SELECT COUNT(*) AS n FROM tournament_players WHERE tournament_id = ? AND status = 'registered'").get(t.id) as { n: number }).n;
  const w = t.winner_player_id ? (getDb().prepare('SELECT name FROM tournament_players WHERE id = ?').get(t.winner_player_id) as { name: string } | undefined) : undefined;
  return {
    id: t.id, name: t.name, startsAt: t.starts_at, gameType: t.game_type, rules: t.rules, entryFee: t.entry_fee, prizeInfo: t.prize_info, format: t.format, maxPlayers: t.max_players,
    status: t.status, playersCount: n, winner: t.winner_player_id ? { id: t.winner_player_id, name: w?.name ?? '' } : null, createdAt: t.created_at, startedAt: t.started_at, finishedAt: t.finished_at,
  };
};

tournamentsRouter.get('/', requirePerm('tournaments.view'), (_req, res) => {
  const rows = getDb().prepare('SELECT * FROM tournaments ORDER BY CASE status WHEN \'in_progress\' THEN 0 WHEN \'registration\' THEN 1 ELSE 2 END, starts_at DESC').all() as TRow[];
  res.json({ tournaments: rows.map(tDto) });
});

const tSchema = z.object({
  name: zReq(100),
  startsAt: z.number().int(),
  gameType: z.string().trim().min(1).max(40).default('8-ball'),
  rules: zOpt(2000),
  entryFee: z.number().int().min(0).max(100_000_000).default(0),
  prizeInfo: zOpt(500),
  format: z.enum(['single_elim', 'round_robin']).default('single_elim'),
  maxPlayers: z.number().int().min(2).max(128).nullable().optional(),
});

tournamentsRouter.post('/', requirePerm('tournaments.manage'), (req, res) => {
  const b = body(req, tSchema);
  const id = tx(() => {
    const r = getDb().prepare('INSERT INTO tournaments (name, starts_at, game_type, rules, entry_fee, prize_info, format, max_players, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(b.name, b.startsAt, b.gameType, b.rules || null, b.entryFee, b.prizeInfo || null, b.format, b.maxPlayers ?? null, req.user!.id, Date.now());
    logActivity({ user: req.user!, action: 'tournament.create', entityType: 'tournament', entityId: Number(r.lastInsertRowid), summary: `Tournoi « ${b.name} » créé (inscription ${formatAr(b.entryFee)})`, ip: clientIp(req) });
    return Number(r.lastInsertRowid);
  });
  emitChange('tournaments', 'activity');
  res.status(201).json({ id });
});

tournamentsRouter.put('/:id', requirePerm('tournaments.manage'), (req, res) => {
  const id = intParam(req);
  const b = body(req, tSchema);
  tx(() => {
    const t = getT(id);
    if (t.status !== 'registration') {
      // Après le début : seuls le nom, les règles et les lots restent modifiables (jamais le format ni les frais).
      getDb().prepare('UPDATE tournaments SET name = ?, rules = ?, prize_info = ? WHERE id = ?').run(b.name, b.rules || null, b.prizeInfo || null, id);
    } else {
      getDb().prepare('UPDATE tournaments SET name=?, starts_at=?, game_type=?, rules=?, entry_fee=?, prize_info=?, format=?, max_players=? WHERE id=?').run(b.name, b.startsAt, b.gameType, b.rules || null, b.entryFee, b.prizeInfo || null, b.format, b.maxPlayers ?? null, id);
    }
    logActivity({ user: req.user!, action: 'tournament.update', entityType: 'tournament', entityId: id, summary: `Tournoi « ${b.name} » modifié`, ip: clientIp(req) });
  });
  emitChange('tournaments', 'activity');
  res.json({ ok: true });
});

// ═══════════════ Détail, classement ═══════════════
function standings(t: TRow, players: PRow[], matches: MRow[]) {
  const s = new Map(players.map((p) => [p.id, { playerId: p.id, name: p.name, played: 0, wins: 0, losses: 0, pointsFor: 0, pointsAgainst: 0 }]));
  for (const m of matches) {
    if (m.status !== 'done' || m.player_a_id == null || m.player_b_id == null) continue;
    const a = s.get(m.player_a_id), b = s.get(m.player_b_id);
    if (!a || !b) continue;
    a.played++; b.played++;
    a.pointsFor += m.score_a ?? 0; a.pointsAgainst += m.score_b ?? 0;
    b.pointsFor += m.score_b ?? 0; b.pointsAgainst += m.score_a ?? 0;
    if (m.winner_id === a.playerId) { a.wins++; b.losses++; } else { b.wins++; a.losses++; }
  }
  void t;
  return [...s.values()].map((x) => ({ ...x, diff: x.pointsFor - x.pointsAgainst })).sort((x, y) => y.wins - x.wins || y.diff - x.diff || x.name.localeCompare(y.name));
}

function detail(id: number) {
  const db = getDb();
  const t = getT(id);
  const players = db.prepare("SELECT * FROM tournament_players WHERE tournament_id = ? ORDER BY CASE status WHEN 'registered' THEN 0 ELSE 1 END, COALESCE(seed, 9999), id").all(id) as PRow[];
  const matches = db.prepare('SELECT * FROM tournament_matches WHERE tournament_id = ? ORDER BY round, position').all(id) as MRow[];
  const inv = new Map((db.prepare('SELECT id, number, status, total, paid_amount FROM invoices WHERE id IN (SELECT invoice_id FROM tournament_players WHERE tournament_id = ? AND invoice_id IS NOT NULL)').all(id) as { id: number; number: string; status: string; total: number; paid_amount: number }[]).map((i) => [i.id, i]));
  const names = new Map(players.map((p) => [p.id, p.name]));
  const tnames = new Map((db.prepare('SELECT id, name FROM billiard_tables').all() as { id: number; name: string }[]).map((x) => [x.id, x.name]));
  const rounds = t.format === 'single_elim' ? (matches.length ? Math.max(...matches.map((m) => m.round)) : singleEliminationRounds(Math.max(2, players.filter((p) => p.status === 'registered').length))) : matches.length ? Math.max(...matches.map((m) => m.round)) : 0;
  const active = players.filter((p) => p.status === 'registered');
  return {
    tournament: tDto(t),
    rounds,
    players: players.map((p) => ({ id: p.id, name: p.name, phone: p.phone, customerId: p.customer_id, seed: p.seed, status: p.status, finalRank: p.final_rank, invoice: p.invoice_id ? { id: p.invoice_id, number: inv.get(p.invoice_id)?.number, status: inv.get(p.invoice_id)?.status, paid: inv.get(p.invoice_id)?.paid_amount ?? 0, total: inv.get(p.invoice_id)?.total ?? 0 } : null })),
    matches: matches.map((m) => ({
      id: m.id, round: m.round, position: m.position, roundName: t.format === 'single_elim' ? roundName(m.round, rounds) : `Journée ${m.round}`,
      playerA: m.player_a_id ? { id: m.player_a_id, name: names.get(m.player_a_id) ?? '' } : null, playerB: m.player_b_id ? { id: m.player_b_id, name: names.get(m.player_b_id) ?? '' } : null,
      scoreA: m.score_a, scoreB: m.score_b, winnerId: m.winner_id, status: m.status, tableId: m.table_id, tableName: m.table_id ? (tnames.get(m.table_id) ?? null) : null, scheduledAt: m.scheduled_at, playedAt: m.played_at,
    })),
    standings: t.format === 'round_robin' ? standings(t, active, matches) : null,
  };
}

tournamentsRouter.get('/:id', requirePerm('tournaments.view'), (req, res) => {
  res.json(detail(intParam(req)));
});

// ═══════════════ Inscriptions ═══════════════
const playerSchema = z.object({ customerId: z.number().int().positive().nullable().optional(), name: zReq(80), phone: zOpt(30) });

tournamentsRouter.post('/:id/players', requirePerm('tournaments.manage'), (req, res) => {
  const id = intParam(req);
  const b = body(req, playerSchema);
  const pid = tx(() => {
    const db = getDb();
    const t = getT(id);
    if (t.status !== 'registration') throw conflict('Les inscriptions sont closes.');
    const players = activePlayers(id);
    if (t.max_players && players.length >= t.max_players) throw conflict(`Le tournoi est complet (${t.max_players} joueurs).`);
    let name = b.name.trim();
    let phone = normPhone(b.phone);
    if (b.customerId) {
      const c = db.prepare('SELECT name, phone FROM customers WHERE id = ? AND is_active = 1').get(b.customerId) as { name: string; phone: string | null } | undefined;
      if (!c) throw badRequest('Client introuvable.');
      name = c.name;
      phone = phone ?? c.phone;
      if (players.some((p) => p.customer_id === b.customerId)) throw conflict(`${c.name} est déjà inscrit.`);
    }
    if (players.some((p) => p.name.toLowerCase() === name.toLowerCase())) throw conflict(`« ${name} » est déjà inscrit.`);
    let invoiceId: number | null = null;
    if (t.entry_fee > 0) {
      invoiceId = createInvoice({ kind: 'tournament', customerId: b.customerId ?? null, customerName: name, userId: req.user!.id, note: `Inscription tournoi ${t.name}` });
      addLine({ invoiceId, kind: 'tournament', stream: 'other', label: `Inscription — ${t.name}`, unitPrice: t.entry_fee, userId: req.user!.id });
      recalcInvoice(invoiceId);
    }
    const r = db.prepare('INSERT INTO tournament_players (tournament_id, customer_id, name, phone, invoice_id, created_at) VALUES (?,?,?,?,?,?)').run(id, b.customerId ?? null, name, phone, invoiceId, Date.now());
    logActivity({ user: req.user!, action: 'tournament.register', entityType: 'tournament', entityId: id, summary: `${name} inscrit au tournoi « ${t.name} »${t.entry_fee ? ` (frais ${formatAr(t.entry_fee)} à encaisser)` : ''}`, ip: clientIp(req) });
    return Number(r.lastInsertRowid);
  });
  emitChange('tournaments', 'invoices', 'cash', 'dashboard', 'activity');
  res.status(201).json({ id: pid });
});

tournamentsRouter.delete('/:id/players/:pid', requirePerm('tournaments.manage'), (req, res) => {
  const id = intParam(req);
  const pid = intParam(req, 'pid');
  tx(() => {
    const db = getDb();
    const t = getT(id);
    if (t.status !== 'registration') throw conflict('Après le début du tournoi, un joueur ne peut plus être retiré.');
    const p = db.prepare('SELECT * FROM tournament_players WHERE id = ? AND tournament_id = ?').get(pid, id) as PRow | undefined;
    if (!p || p.status === 'withdrawn') throw notFound('Joueur introuvable.');
    if (p.invoice_id) {
      const inv = getInvoice(p.invoice_id);
      if (inv.paid_amount > 0) throw conflict(`Les frais d'inscription (${formatAr(inv.paid_amount)}) ont été encaissés : remboursez-les en caisse avant de retirer ce joueur.`);
      db.prepare("UPDATE invoices SET status = 'void', void_reason = ?, voided_by = ?, voided_at = ? WHERE id = ?").run('Inscription annulée', req.user!.id, Date.now(), inv.id);
    }
    db.prepare("UPDATE tournament_players SET status = 'withdrawn' WHERE id = ?").run(pid);
    logActivity({ user: req.user!, action: 'tournament.withdraw', entityType: 'tournament', entityId: id, summary: `${p.name} retiré du tournoi « ${t.name} »`, ip: clientIp(req) });
  });
  emitChange('tournaments', 'invoices', 'cash', 'dashboard', 'activity');
  res.json({ ok: true });
});

// ═══════════════ Démarrage : génération du tableau ═══════════════
const shuffle = <T,>(a: T[]): T[] => {
  const x = [...a];
  for (let i = x.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [x[i], x[j]] = [x[j]!, x[i]!]; }
  return x;
};

tournamentsRouter.post('/:id/start', requirePerm('tournaments.manage'), (req, res) => {
  const id = intParam(req);
  const b = body(req, z.object({ draw: z.enum(['registration', 'random']).default('random') }));
  tx(() => {
    const db = getDb();
    const t = getT(id);
    if (t.status !== 'registration') throw conflict('Ce tournoi a déjà démarré.');
    let players = activePlayers(id);
    if (players.length < 2) throw conflict('Il faut au moins 2 joueurs inscrits pour démarrer.');
    if (b.draw === 'random') players = shuffle(players);
    players.forEach((p, i) => db.prepare('UPDATE tournament_players SET seed = ? WHERE id = ?').run(i + 1, p.id));
    const insM = db.prepare('INSERT INTO tournament_matches (tournament_id, round, position, player_a_id, player_b_id, winner_id, status) VALUES (?,?,?,?,?,?,?)');
    if (t.format === 'single_elim') {
      const plan = buildSingleElimination(players.length);
      const ids = new Map<string, number>();
      for (const m of plan) {
        const a = m.a != null ? players[m.a]!.id : null;
        const bb = m.b != null ? players[m.b]!.id : null;
        const winner = m.bye ? (a ?? bb) : null;
        const status = m.bye ? 'bye' : m.round === 1 ? 'ready' : 'pending';
        ids.set(`${m.round}:${m.position}`, Number(insM.run(id, m.round, m.position, a, bb, winner, status).lastInsertRowid));
      }
      const rounds = singleEliminationRounds(players.length);
      for (const m of plan) {
        if (m.round >= rounds) continue;
        const next = ids.get(`${m.round + 1}:${m.position >> 1}`)!;
        db.prepare('UPDATE tournament_matches SET next_match_id = ?, next_slot = ? WHERE id = ?').run(next, m.position % 2 === 0 ? 'a' : 'b', ids.get(`${m.round}:${m.position}`)!);
      }
      // les exemptés (byes) avancent immédiatement
      for (const m of plan.filter((x) => x.bye)) {
        const row = db.prepare('SELECT * FROM tournament_matches WHERE id = ?').get(ids.get(`${m.round}:${m.position}`)!) as MRow;
        advance(row, row.winner_id!);
      }
    } else {
      for (const m of buildRoundRobin(players.length)) insM.run(id, m.round, m.position, players[m.a]!.id, players[m.b]!.id, null, 'ready');
    }
    db.prepare("UPDATE tournaments SET status = 'in_progress', started_at = ? WHERE id = ?").run(Date.now(), id);
    logActivity({ user: req.user!, action: 'tournament.start', entityType: 'tournament', entityId: id, summary: `Tournoi « ${t.name} » démarré avec ${players.length} joueurs (${t.format === 'single_elim' ? 'élimination directe' : 'championnat'})`, ip: clientIp(req) });
  });
  emitChange('tournaments', 'activity');
  res.json(detail(id));
});

/** Place le vainqueur dans la case du tour suivant ; le match suivant devient « prêt » quand ses deux joueurs sont connus. */
function advance(m: MRow, winnerId: number | null) {
  if (!m.next_match_id) return;
  const db = getDb();
  db.prepare(`UPDATE tournament_matches SET ${m.next_slot === 'a' ? 'player_a_id' : 'player_b_id'} = ? WHERE id = ?`).run(winnerId, m.next_match_id);
  const nx = db.prepare('SELECT * FROM tournament_matches WHERE id = ?').get(m.next_match_id) as MRow;
  if (nx.status === 'pending' && nx.player_a_id && nx.player_b_id) db.prepare("UPDATE tournament_matches SET status = 'ready' WHERE id = ?").run(nx.id);
  if (nx.status === 'ready' && (!nx.player_a_id || !nx.player_b_id)) db.prepare("UPDATE tournament_matches SET status = 'pending' WHERE id = ?").run(nx.id);
}

/** Recalcule les rangs finaux et l'état du tournoi à partir des résultats (robuste après correction). */
function refreshRanking(tid: number) {
  const db = getDb();
  const t = getT(tid);
  const matches = db.prepare('SELECT * FROM tournament_matches WHERE tournament_id = ? ORDER BY round, position').all(tid) as MRow[];
  db.prepare('UPDATE tournament_players SET final_rank = NULL WHERE tournament_id = ?').run(tid);
  let finished = false;
  let winner: number | null = null;
  if (t.format === 'single_elim') {
    const rounds = Math.max(...matches.map((m) => m.round));
    for (const m of matches) {
      if (m.status !== 'done' || !m.winner_id) continue;
      const loser = m.winner_id === m.player_a_id ? m.player_b_id : m.player_a_id;
      if (loser) db.prepare('UPDATE tournament_players SET final_rank = ? WHERE id = ?').run(eliminationRank(m.round, rounds), loser);
      if (m.round === rounds) { db.prepare('UPDATE tournament_players SET final_rank = 1 WHERE id = ?').run(m.winner_id); finished = true; winner = m.winner_id; }
    }
  } else if (matches.length && matches.every((m) => m.status === 'done')) {
    const st = standings(t, activePlayers(tid), matches);
    st.forEach((s, i) => db.prepare('UPDATE tournament_players SET final_rank = ? WHERE id = ?').run(i + 1, s.playerId));
    finished = true;
    winner = st[0]?.playerId ?? null;
  }
  db.prepare('UPDATE tournaments SET status = ?, winner_player_id = ?, finished_at = ? WHERE id = ?').run(finished ? 'finished' : 'in_progress', winner, finished ? (t.finished_at ?? Date.now()) : null, tid);
  return finished;
}

const resultSchema = z.object({ scoreA: z.number().int().min(0).max(999), scoreB: z.number().int().min(0).max(999) });

tournamentsRouter.post('/:id/matches/:mid/result', requirePerm('tournaments.manage'), (req, res) => {
  const id = intParam(req);
  const mid = intParam(req, 'mid');
  const b = body(req, resultSchema);
  tx(() => {
    const db = getDb();
    const t = getT(id);
    if (t.status === 'cancelled') throw conflict('Ce tournoi est annulé.');
    const m = db.prepare('SELECT * FROM tournament_matches WHERE id = ? AND tournament_id = ?').get(mid, id) as MRow | undefined;
    if (!m) throw notFound('Match introuvable.');
    if (m.status === 'bye') throw conflict('Ce joueur est exempté : aucun résultat à saisir.');
    if (!m.player_a_id || !m.player_b_id) throw conflict('Les deux joueurs ne sont pas encore connus.');
    if (b.scoreA === b.scoreB) throw badRequest('Un match doit avoir un vainqueur : les scores ne peuvent pas être égaux.');
    const winner = b.scoreA > b.scoreB ? m.player_a_id : m.player_b_id;
    if (m.status === 'done' && m.next_match_id) {
      const nx = db.prepare('SELECT status FROM tournament_matches WHERE id = ?').get(m.next_match_id) as { status: string };
      if (nx.status === 'done') throw conflict('Le match suivant est déjà joué : corrigez d’abord son résultat.');
    }
    db.prepare("UPDATE tournament_matches SET score_a = ?, score_b = ?, winner_id = ?, status = 'done', played_at = ? WHERE id = ?").run(b.scoreA, b.scoreB, winner, Date.now(), mid);
    if (t.format === 'single_elim') advance({ ...m, winner_id: winner }, winner);
    const done = refreshRanking(id);
    const names = db.prepare('SELECT id, name FROM tournament_players WHERE id IN (?, ?)').all(m.player_a_id, m.player_b_id) as { id: number; name: string }[];
    const nm = (pid: number) => names.find((x) => x.id === pid)?.name ?? '';
    logActivity({ user: req.user!, action: 'tournament.result', entityType: 'tournament', entityId: id, summary: `Tournoi « ${t.name} » : ${nm(m.player_a_id)} ${b.scoreA}–${b.scoreB} ${nm(m.player_b_id)}${done ? ' — tournoi terminé' : ''}`, ip: clientIp(req) });
  });
  emitChange('tournaments', 'activity');
  res.json(detail(id));
});

tournamentsRouter.post('/:id/matches/:mid/table', requirePerm('tournaments.manage'), (req, res) => {
  const id = intParam(req);
  const mid = intParam(req, 'mid');
  const b = body(req, z.object({ tableId: z.number().int().positive().nullable(), scheduledAt: z.number().int().nullable().optional() }));
  tx(() => {
    if (b.tableId && !getDb().prepare('SELECT 1 FROM billiard_tables WHERE id = ? AND is_active = 1').get(b.tableId)) throw notFound('Table introuvable.');
    const r = getDb().prepare('UPDATE tournament_matches SET table_id = ?, scheduled_at = COALESCE(?, scheduled_at) WHERE id = ? AND tournament_id = ?').run(b.tableId, b.scheduledAt ?? null, mid, id);
    if (!r.changes) throw notFound('Match introuvable.');
  });
  emitChange('tournaments');
  res.json({ ok: true });
});

tournamentsRouter.post('/:id/cancel', requirePerm('tournaments.manage'), (req, res) => {
  const id = intParam(req);
  const b = body(req, z.object({ reason: zReason }));
  tx(() => {
    const db = getDb();
    const t = getT(id);
    if (t.status === 'finished' || t.status === 'cancelled') throw conflict('Ce tournoi est déjà terminé ou annulé.');
    const paid = (db.prepare('SELECT COUNT(*) AS n FROM invoices i JOIN tournament_players p ON p.invoice_id = i.id WHERE p.tournament_id = ? AND i.paid_amount > 0 AND i.status <> \'void\'').get(id) as { n: number }).n;
    if (paid > 0) throw conflict(`${paid} inscription(s) ont été encaissées : remboursez-les en caisse avant d'annuler le tournoi.`);
    db.prepare("UPDATE invoices SET status = 'void', void_reason = ?, voided_by = ?, voided_at = ? WHERE id IN (SELECT invoice_id FROM tournament_players WHERE tournament_id = ? AND invoice_id IS NOT NULL) AND status = 'open'").run(`Tournoi annulé : ${b.reason}`, req.user!.id, Date.now(), id);
    db.prepare("UPDATE tournaments SET status = 'cancelled', finished_at = ? WHERE id = ?").run(Date.now(), id);
    logActivity({ user: req.user!, action: 'tournament.cancel', entityType: 'tournament', entityId: id, summary: `Tournoi « ${t.name} » annulé : ${b.reason}`, ip: clientIp(req) });
  });
  emitChange('tournaments', 'invoices', 'cash', 'dashboard', 'activity');
  res.json({ ok: true });
});
