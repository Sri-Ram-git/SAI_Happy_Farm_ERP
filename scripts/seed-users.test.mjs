import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import {
  buildSeedUserTemplates,
  validateCliArgs,
  validatePassword,
  loadPasswordsFromFile,
  promptHiddenPassword,
  resolveSeedUsers,
  seedUsers,
} from './seed-users.mjs';

test('seed-users.mjs contains no hardcoded plaintext passwords or credential log statements', () => {
  const source = readFileSync(new URL('./seed-users.mjs', import.meta.url), 'utf8');
  assert.equal(/password\s*:\s*['"][^'"]+['"]/i.test(source), false);
  assert.equal(/test1234/.test(source), false);
  assert.equal(/console\.log\([^)]*\/\s*test/i.test(source), false);
});

test('validateCliArgs rejects CLI password flags to protect shell history', () => {
  assert.throws(() => validateCliArgs(['--password', 'abc']), /Refusing CLI flag/);
  assert.throws(() => validateCliArgs(['-p=abc']), /Refusing CLI flag/);
  assert.throws(() => validateCliArgs(['--secret']), /Refusing CLI flag/);
  assert.doesNotThrow(() => validateCliArgs([]));
});

test('validatePassword enforces non-empty minimum-length passwords', () => {
  assert.throws(() => validatePassword('', 'farmer'), /Missing password/);
  assert.throws(() => validatePassword('   ', 'farmer'), /Missing password/);
  assert.throws(() => validatePassword('short', 'farmer'), /at least 8 characters/);
  assert.equal(validatePassword('valid-pass-99', 'farmer'), 'valid-pass-99');
});

test('resolveSeedUsers loads role passwords from SEED_PASSWORD_FILE without prompting', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'seed-users-test-'));
  try {
    const secretFile = join(dir, 'passwords.json');
    const p1 = 'SyntheticFarmer#1';
    const p2 = 'SyntheticSup#2222';
    const p3 = 'SyntheticAdmin#33';
    writeFileSync(secretFile, JSON.stringify({ farmer: p1, supervisor: p2, admin: p3 }), 'utf8');

    const loaded = loadPasswordsFromFile(secretFile);
    assert.deepEqual(loaded, { farmer: p1, supervisor: p2, admin: p3, default: undefined });

    let prompted = false;
    const users = await resolveSeedUsers({
      env: { SEED_PASSWORD_FILE: secretFile },
      promptFn: async () => {
        prompted = true;
        return 'unused-prompt';
      },
    });

    assert.equal(prompted, false);
    assert.equal(users.length, 3);
    assert.deepEqual(
      users.map((u) => [u.profile.role, u.password]),
      [
        ['farmer', p1],
        ['supervisor', p2],
        ['admin', p3],
      ]
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('resolveSeedUsers supports key=value secret file and env-var fallback', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'seed-users-kv-'));
  try {
    const kvFile = join(dir, 'secrets.env');
    writeFileSync(kvFile, 'SEED_DEFAULT_PASSWORD=EnvFileShared#2026\n', 'utf8');

    const users = await resolveSeedUsers({
      env: {
        SEED_PASSWORD_FILE: kvFile,
        SEED_ADMIN_EMAIL: 'custom-admin@example.invalid',
      },
    });

    assert.equal(users[2].email, 'custom-admin@example.invalid');
    assert.ok(users.every((u) => u.password === 'EnvFileShared#2026'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('promptHiddenPassword collects input without echoing password characters', async () => {
  const fakeInput = new EventEmitter();
  fakeInput.isTTY = true;
  fakeInput.isRaw = false;
  fakeInput.setRawMode = () => {};
  fakeInput.resume = () => {};
  fakeInput.pause = () => {};
  fakeInput.setEncoding = () => {};

  const chunks = [];
  const fakeOutput = { write: (s) => chunks.push(s) };

  const promise = promptHiddenPassword('admin (admin@test.com)', fakeInput, fakeOutput);
  fakeInput.emit('data', 'Secr');
  fakeInput.emit('data', 'x');
  fakeInput.emit('data', '\u007f');
  fakeInput.emit('data', 'et#99\r');

  const result = await promise;
  assert.equal(result, 'Secret#99');
  assert.equal(chunks.join('').includes('Secret#99'), false);
});

test('seedUsers creates missing Auth users, updates existing ones, writes Firestore profiles, and never logs passwords', async () => {
  const createdAuthUsers = [];
  const savedDocs = [];
  const logLines = [];

  const mockAuth = {
    async getUserByEmail(email) {
      if (email === 'supervisor@test.com') {
        return { uid: 'uid-sup-existing', email };
      }
      throw new Error('auth/user-not-found');
    },
    async createUser(payload) {
      const uid = `uid-new-${createdAuthUsers.length + 1}`;
      createdAuthUsers.push({ uid, ...payload });
      return { uid, email: payload.email };
    },
  };

  const mockDb = {
    collection(name) {
      assert.equal(name, 'users');
      return {
        doc(uid) {
          return {
            async set(data) {
              savedDocs.push({ uid, data });
            },
          };
        },
      };
    },
  };

  const mockLogger = {
    log: (...args) => logLines.push(args.join(' ')),
    error: (...args) => logLines.push(args.join(' ')),
  };

  const templates = buildSeedUserTemplates({});
  const users = templates.map((t, i) => ({
    email: t.email,
    password: `MockSecret#00${i + 1}`,
    profile: t.profile,
  }));

  const results = await seedUsers({ auth: mockAuth, db: mockDb, users, logger: mockLogger });

  assert.equal(results.length, 3);
  assert.ok(results.every((r) => r.ok));
  assert.equal(createdAuthUsers.length, 2);
  assert.equal(savedDocs.length, 3);
  assert.equal(savedDocs[1].uid, 'uid-sup-existing');
  assert.equal(savedDocs[0].data.role, 'farmer');
  assert.deepEqual(savedDocs[0].data.farmIds, ['AP12']);
  assert.equal(savedDocs[0].data.active, true);

  const combinedLogs = logLines.join('\n');
  for (const u of users) {
    assert.equal(combinedLogs.includes(u.password), false);
  }
});
