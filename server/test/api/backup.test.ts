// Резервные копии базы в админ-панели: только главный администратор, выгрузка и восстановление.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, test } from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import { api, ledgerMismatches, Player, pool, registered, useTestServer } from '../support/harness.ts';

useTestServer();

async function admin(prefix = 'admin') {
  const account = await registered(prefix);
  await pool.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [account.user.id]);
  return account;
}

/** Главный администратор: в этой базе он первый, поэтому claimMainAdmin его назначит. */
async function mainAdmin() {
  const account = await admin('main');
  const { claimMainAdmin } = await import('../../src/application/admin/provisioning.ts');
  assert.equal(await claimMainAdmin(account.user.id), true);
  return account;
}

async function download(player: Player) {
  const response = await fetch(api + '/admin/backup/download', { headers: { cookie: player.cookie } });
  return { status: response.status, type: response.headers.get('content-type'), body: Buffer.from(await response.arrayBuffer()) };
}

async function restore(player: Player, body: Buffer, confirm = 'restore') {
  const response = await fetch(api + '/admin/backup/restore?confirm=' + confirm, {
    method: 'POST',
    headers: { cookie: player.cookie, 'content-type': 'application/octet-stream' },
    body,
  });
  return { status: response.status, data: (await response.json()) as any };
}

describe('резервные копии базы', () => {
  test('доступны только главному администратору', async () => {
    const { player: boss } = await mainAdmin();
    const { player: other } = await admin();
    const { player } = await registered();

    assert.equal((await boss.get('/me')).data.user.isMainAdmin, true);
    assert.equal((await other.get('/me')).data.user.isMainAdmin, false);

    assert.equal((await boss.get('/admin/backup')).status, 200);
    const denied = await other.get('/admin/backup');
    assert.equal(denied.status, 403);
    assert.equal(denied.data.error.code, 'main_admin_only');
    assert.equal((await download(other)).status, 403);
    assert.equal((await restore(other, Buffer.from('x'))).status, 403);
    assert.equal((await player.get('/admin/backup')).status, 403);
    assert.equal((await new Player().get('/admin/backup')).status, 401);
  });

  test('копия восстанавливает данные как были; новые записи исчезают; входы закрываются', async () => {
    const { rows: mains } = await pool.query(`SELECT username FROM users WHERE is_main_admin`);
    const boss = new Player();
    // Главный администратор назначен в прошлом тесте — входим под ним заново.
    assert.equal((await boss.post('/auth/login', { login: mains[0].username, password: 'correct-horse' })).status, 200);

    const { player: alice } = await registered('alice');
    await alice.post('/wallet/top-up', { amount: 250, requestId: randomUUID() });
    const info = await boss.get('/admin/backup');
    const users = info.data.tables.find((t: { name: string }) => t.name === 'users').rows;

    const file = await download(boss);
    assert.equal(file.status, 200);
    assert.equal(file.type, 'application/gzip');
    const text = gunzipSync(file.body).toString('utf8');
    assert.ok(text.startsWith('SCRUMDROP-BACKUP 1\n'));
    assert.ok(text.trimEnd().endsWith('#end'));
    assert.ok(!text.includes('#sessions'), 'сессии в копию не попадают');

    // После копии: новый игрок и новая операция — после восстановления их быть не должно.
    const { user: late } = await registered('late');
    await alice.post('/wallet/top-up', { amount: 5, requestId: randomUUID() });

    const before = await pool.query(`SELECT id, balance FROM users ORDER BY id`);
    const restored = await restore(boss, file.body);
    assert.equal(restored.status, 200, JSON.stringify(restored.data));
    assert.equal(restored.data.restored, true);

    const after = await pool.query(`SELECT id, balance FROM users ORDER BY id`);
    assert.equal(after.rows.length, users);
    assert.ok(!after.rows.some((u) => u.id === late.id), 'игрок, созданный после копии, исчез');
    assert.equal(before.rows.length, users + 1);
    assert.equal(await ledgerMismatches(), 0);

    // Все входы закрыты, но с паролем из копии вход работает; новые id идут после восстановленных.
    assert.equal((await alice.get('/me')).status, 401);
    assert.equal((await boss.post('/auth/login', { login: mains[0].username, password: 'correct-horse' })).status, 200);
    const { user: fresh } = await registered('fresh');
    assert.ok(fresh.id > Math.max(...after.rows.map((u) => u.id)));
  });

  test('повреждённый файл, другая версия и отсутствие подтверждения — данные не меняются', async () => {
    const { rows: mains } = await pool.query(`SELECT username FROM users WHERE is_main_admin`);
    const boss = new Player();
    await boss.post('/auth/login', { login: mains[0].username, password: 'correct-horse' });
    const file = await download(boss);
    const text = gunzipSync(file.body).toString('utf8');
    const count = async () => (await pool.query(`SELECT count(*)::int AS n FROM users`)).rows[0].n;
    const users = await count();

    const noConfirm = await restore(boss, file.body, 'no');
    assert.equal(noConfirm.status, 400);
    assert.equal(noConfirm.data.error.code, 'confirm_required');

    const cut = await restore(boss, gzipSync(text.slice(0, Math.floor(text.length / 2))));
    assert.equal(cut.status, 400);
    assert.equal(cut.data.error.code, 'backup_invalid');

    assert.equal((await restore(boss, Buffer.from('не копия'))).data.error.code, 'backup_invalid');

    const header = JSON.parse(text.split('\n')[1]!);
    header.migrations = header.migrations.slice(1);
    const lines = text.split('\n');
    lines[1] = JSON.stringify(header);
    const older = await restore(boss, gzipSync(lines.join('\n')));
    assert.equal(older.status, 409);
    assert.equal(older.data.error.code, 'backup_version_mismatch');

    assert.equal(await count(), users);
    assert.equal((await boss.get('/admin/backup')).status, 200, 'неудачная попытка не закрывает входы');
  });
});
