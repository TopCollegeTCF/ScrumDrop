// Сводка админ-панели: игроки, деньги, игры, кейсы.
import { pool } from '../../infrastructure/db.ts';

export async function getAdminStats() {
  const [summary, games] = await Promise.all([
    pool.query<{
      users_total: number;
      admins: number;
      users_new_24h: number;
      users_active_24h: number;
      players_balance: number;
      top_up_count: number;
      top_up_sum: number;
      top_up_count_24h: number;
      top_up_sum_24h: number;
      top_up_players: number;
      signup_bonus_sum: number;
      admin_credit: number;
      admin_debit: number;
      admin_adjust_count: number;
      openings: number;
      openings_24h: number;
      cases_spent: number;
    }>(
      `SELECT
         (SELECT count(*) FROM users) AS users_total,
         (SELECT count(*) FROM users WHERE role = 'admin') AS admins,
         (SELECT count(*) FROM users WHERE created_at > now() - interval '24 hours') AS users_new_24h,
         (SELECT count(*) FROM users WHERE last_login_at > now() - interval '24 hours') AS users_active_24h,
         (SELECT COALESCE(sum(balance), 0)::bigint FROM users WHERE role = 'user') AS players_balance,
         t.top_up_count, t.top_up_sum, t.top_up_count_24h, t.top_up_sum_24h, t.top_up_players,
         t.signup_bonus_sum, t.admin_credit, t.admin_debit, t.admin_adjust_count,
         o.openings, o.openings_24h, o.cases_spent
       FROM (
         SELECT count(*) FILTER (WHERE type = 'top_up') AS top_up_count,
                COALESCE(sum(amount) FILTER (WHERE type = 'top_up'), 0)::bigint AS top_up_sum,
                count(*) FILTER (WHERE type = 'top_up' AND created_at > now() - interval '24 hours') AS top_up_count_24h,
                COALESCE(sum(amount) FILTER (WHERE type = 'top_up' AND created_at > now() - interval '24 hours'), 0)::bigint
                  AS top_up_sum_24h,
                count(DISTINCT user_id) FILTER (WHERE type = 'top_up') AS top_up_players,
                COALESCE(sum(amount) FILTER (WHERE type = 'signup_bonus'), 0)::bigint AS signup_bonus_sum,
                COALESCE(sum(amount) FILTER (WHERE type = 'admin_adjust' AND amount > 0), 0)::bigint AS admin_credit,
                COALESCE(-sum(amount) FILTER (WHERE type = 'admin_adjust' AND amount < 0), 0)::bigint AS admin_debit,
                count(*) FILTER (WHERE type = 'admin_adjust') AS admin_adjust_count
           FROM transactions
       ) t, (
         SELECT count(*) AS openings,
                count(*) FILTER (WHERE opened_at > now() - interval '24 hours') AS openings_24h,
                COALESCE(sum(price), 0)::bigint AS cases_spent
           FROM case_openings
       ) o`,
    ),
    pool.query<{
      code: string;
      name: string;
      is_active: boolean;
      bets: number;
      bets_24h: number;
      players: number;
      staked: number;
      paid_out: number;
      pending: number;
    }>(
      `SELECT g.code, g.name, g.is_active,
              count(b.id) AS bets,
              count(b.id) FILTER (WHERE b.created_at > now() - interval '24 hours') AS bets_24h,
              count(DISTINCT b.user_id) AS players,
              COALESCE(sum(b.amount) FILTER (WHERE b.status <> 'pending'), 0)::bigint AS staked,
              COALESCE(sum(b.payout) FILTER (WHERE b.status <> 'pending'), 0)::bigint AS paid_out,
              count(b.id) FILTER (WHERE b.status = 'pending') AS pending
         FROM games g
         LEFT JOIN bets b ON b.game_id = g.id
        GROUP BY g.id
        ORDER BY count(b.id) DESC, g.id`,
    ),
  ]);
  const s = summary.rows[0]!;
  return {
    users: {
      total: s.users_total,
      admins: s.admins,
      new24h: s.users_new_24h,
      active24h: s.users_active_24h,
      playersBalance: s.players_balance,
    },
    topUps: {
      count: s.top_up_count,
      sum: s.top_up_sum,
      count24h: s.top_up_count_24h,
      sum24h: s.top_up_sum_24h,
      players: s.top_up_players,
    },
    signupBonusSum: s.signup_bonus_sum,
    adminAdjust: { credited: s.admin_credit, debited: s.admin_debit, count: s.admin_adjust_count },
    cases: { openings: s.openings, openings24h: s.openings_24h, spent: s.cases_spent },
    // Только завершённые ставки: staked − paidOut = результат заведения по игре.
    games: games.rows.map((row) => ({
      code: row.code,
      name: row.name,
      isActive: row.is_active,
      bets: row.bets,
      bets24h: row.bets_24h,
      players: row.players,
      staked: row.staked,
      paidOut: row.paid_out,
      pending: row.pending,
    })),
  };
}
