// Run interactively: node scripts/seed-users.mjs
// Or with an untracked secret file: SEED_PASSWORD_FILE=../seed-passwords.json node scripts/seed-users.mjs
// Or with Node env-file: node --env-file=.env.seed.local scripts/seed-users.mjs
// Requires: Firebase Admin credentials (GOOGLE_APPLICATION_CREDENTIALS or FIREBASE_SERVICE_ACCOUNT_PATH)

import { readFileSync, existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { initializeApp, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

const MIN_PASSWORD_LENGTH = 8;
const DISALLOWED_CLI_FLAGS = ['--password', '-p', '--pass', '--secret'];

const ROLE_ENV_KEYS = {
  farmer: 'SEED_FARMER_PASSWORD',
  supervisor: 'SEED_SUPERVISOR_PASSWORD',
  admin: 'SEED_ADMIN_PASSWORD',
};

const EMAIL_ENV_KEYS = {
  farmer: 'SEED_FARMER_EMAIL',
  supervisor: 'SEED_SUPERVISOR_EMAIL',
  admin: 'SEED_ADMIN_EMAIL',
};

/**
 * Builds the default seed user templates without embedding any passwords.
 */
export function buildSeedUserTemplates(env = process.env) {
  return [
    {
      key: 'farmer',
      email: env[EMAIL_ENV_KEYS.farmer]?.trim() || 'farmer@test.com',
      profile: {
        // Same schema the backend writes and Firestore rules/AuthContext read.
        role: 'farmer',
        name: 'Ramesh',
        farmIds: ['AP12'],
        active: true,
      },
    },
    {
      key: 'supervisor',
      email: env[EMAIL_ENV_KEYS.supervisor]?.trim() || 'supervisor@test.com',
      profile: {
        role: 'supervisor',
        name: 'Supervisor Kumar',
        farmIds: ['AP12'],
        active: true,
      },
    },
    {
      key: 'admin',
      email: env[EMAIL_ENV_KEYS.admin]?.trim() || 'admin@test.com',
      profile: {
        role: 'admin',
        name: 'Admin',
        farmIds: [],
        active: true,
      },
    },
  ];
}

/**
 * Rejects CLI password flags so credentials are never exposed in shell history or process lists.
 */
export function validateCliArgs(argv = process.argv.slice(2)) {
  for (const arg of argv) {
    const flag = arg.split('=')[0].toLowerCase();
    if (DISALLOWED_CLI_FLAGS.includes(flag)) {
      throw new Error(
        `Refusing CLI flag "${flag}". Passwords must not be supplied via command-line arguments (use interactive prompt, SEED_PASSWORD_FILE, or an untracked --env-file).`
      );
    }
  }
}

/**
 * Validates that a supplied password is non-empty and meets the minimum length requirement.
 */
export function validatePassword(password, roleLabel) {
  if (typeof password !== 'string' || password.trim().length === 0) {
    throw new Error(`Missing password for seed account "${roleLabel}".`);
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(
      `Password for "${roleLabel}" must be at least ${MIN_PASSWORD_LENGTH} characters.`
    );
  }
  return password;
}

/**
 * Parses an untracked JSON or key=value secret file into role-keyed passwords.
 */
export function loadPasswordsFromFile(filePath) {
  const raw = readFileSync(filePath, 'utf8').trim();
  if (!raw) {
    throw new Error(`Seed password file is empty: ${filePath}`);
  }

  if (raw.startsWith('{')) {
    const parsed = JSON.parse(raw);
    return {
      farmer: parsed.farmer ?? parsed.SEED_FARMER_PASSWORD,
      supervisor: parsed.supervisor ?? parsed.SEED_SUPERVISOR_PASSWORD,
      admin: parsed.admin ?? parsed.SEED_ADMIN_PASSWORD,
      default: parsed.default ?? parsed.SEED_DEFAULT_PASSWORD,
    };
  }

  const map = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || !trimmed.includes('=')) continue;
    const eqIndex = trimmed.indexOf('=');
    const key = trimmed.slice(0, eqIndex).trim();
    const val = trimmed.slice(eqIndex + 1).trim().replace(/^['"]|['"]$/g, '');
    map[key] = val;
  }

  return {
    farmer: map.farmer ?? map.SEED_FARMER_PASSWORD,
    supervisor: map.supervisor ?? map.SEED_SUPERVISOR_PASSWORD,
    admin: map.admin ?? map.SEED_ADMIN_PASSWORD,
    default: map.default ?? map.SEED_DEFAULT_PASSWORD,
  };
}

/**
 * Reads a password interactively without echoing characters to the terminal.
 */
export function promptHiddenPassword(
  label,
  input = process.stdin,
  output = process.stderr
) {
  return new Promise((resolve, reject) => {
    if (!input || !input.isTTY) {
      reject(
        new Error(
          `Cannot prompt interactively for "${label}" without a TTY. Configure SEED_PASSWORD_FILE or an untracked --env-file.`
        )
      );
      return;
    }

    output.write(`Enter initial password for ${label} (input hidden): `);

    const wasRaw = Boolean(input.isRaw);
    if (typeof input.setRawMode === 'function') {
      input.setRawMode(true);
    }
    input.resume();
    input.setEncoding('utf8');

    let buffer = '';

    const cleanup = () => {
      input.removeListener('data', onData);
      if (typeof input.setRawMode === 'function') {
        input.setRawMode(wasRaw);
      }
      input.pause();
    };

    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          cleanup();
          output.write('\n');
          resolve(buffer);
          return;
        }
        if (ch === '\u0003') {
          cleanup();
          output.write('\n');
          reject(new Error('Password entry cancelled by user.'));
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          if (buffer.length > 0) {
            buffer = buffer.slice(0, -1);
          }
          continue;
        }
        buffer += ch;
      }
    };

    input.on('data', onData);
  });
}

/**
 * Resolves passwords for each seed template from SEED_PASSWORD_FILE, env vars, or hidden TTY prompt.
 */
export async function resolveSeedUsers({
  env = process.env,
  templates = buildSeedUserTemplates(env),
  promptFn = promptHiddenPassword,
} = {}) {
  const filePasswords = env.SEED_PASSWORD_FILE
    ? loadPasswordsFromFile(env.SEED_PASSWORD_FILE)
    : {};

  const resolved = [];
  for (const tpl of templates) {
    const envKey = ROLE_ENV_KEYS[tpl.key];
    let candidate =
      filePasswords[tpl.key] ??
      filePasswords.default ??
      env[envKey] ??
      env.SEED_DEFAULT_PASSWORD;

    if (candidate === undefined) {
      candidate = await promptFn(`${tpl.profile.role} (${tpl.email})`);
    }

    const password = validatePassword(candidate, tpl.key);
    resolved.push({
      email: tpl.email,
      password,
      profile: tpl.profile,
    });
  }

  return resolved;
}

function initFirebaseAdmin(env = process.env) {
  // No default project: seeding well-known test accounts must be an explicit choice,
  // never an accident against production.
  const projectId = env.FIREBASE_PROJECT_ID?.trim();
  if (!projectId) {
    throw new Error('Set FIREBASE_PROJECT_ID explicitly (use a demo-* project with the emulator for local testing).');
  }
  const saPath = env.FIREBASE_SERVICE_ACCOUNT_PATH;

  if (saPath && existsSync(saPath)) {
    const serviceAccount = JSON.parse(readFileSync(saPath, 'utf8'));
    return initializeApp({
      credential: cert(serviceAccount),
      projectId,
    });
  }

  return initializeApp({ projectId });
}

/**
 * Seeds Firebase Auth users (if missing) and upserts their Firestore user profiles without logging credentials.
 */
export async function seedUsers({ auth, db, users, logger = console }) {
  const results = [];

  for (const user of users) {
    try {
      let userRecord;
      let created = false;

      try {
        userRecord = await auth.getUserByEmail(user.email);
        logger.log(`User ${user.email} already exists (uid: ${userRecord.uid})`);
      } catch {
        userRecord = await auth.createUser({
          email: user.email,
          password: user.password,
          emailVerified: true,
        });
        created = true;
        logger.log(`Created user ${user.email} (uid: ${userRecord.uid})`);
      }

      await db.collection('users').doc(userRecord.uid).set({
        uid: userRecord.uid,
        email: user.email,
        ...user.profile,
        createdAt: new Date().toISOString(),
      });
      logger.log(`  → Firestore profile saved for ${user.email}`);
      results.push({ email: user.email, uid: userRecord.uid, created, ok: true });
    } catch (error) {
      logger.error(`Error with ${user.email}:`, error.message);
      results.push({ email: user.email, ok: false, error: error.message });
    }
  }

  logger.log('\nDone! Seeded user profiles (credentials are not printed to logs).');
  return results;
}

async function main() {
  validateCliArgs(process.argv.slice(2));
  const users = await resolveSeedUsers();
  const app = initFirebaseAdmin();
  const auth = getAuth(app);
  const db = getFirestore(app);
  await seedUsers({ auth, db, users });
}

const isDirectExecution =
  Boolean(process.argv[1]) &&
  pathToFileURL(process.argv[1]).href === import.meta.url;

if (isDirectExecution) {
  main().catch((err) => {
    console.error(`Seed failed: ${err.message}`);
    process.exitCode = 1;
  });
}
