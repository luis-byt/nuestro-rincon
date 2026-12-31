import readline from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { db } from './db.js';
import { createUser, hashPassword, listUsers } from './auth.js';

function askHidden(query) {
  return new Promise((resolve) => {
    stdout.write(query);
    let value = '';
    const onData = (buf) => {
      for (const ch of buf.toString()) {
        if (ch === '\r' || ch === '\n') {
          stdin.removeListener('data', onData);
          stdin.setRawMode(false);
          stdout.write('\n');
          resolve(value);
          return;
        }
        if (ch === '\u0003') {
          stdin.setRawMode(false);
          stdout.write('\n');
          process.exit(1);
        }
        if (ch === '\u007f' || ch === '\b') {
          value = value.slice(0, -1);
          stdout.write('\b \b');
        } else if (ch >= ' ') {
          value += ch;
          stdout.write('*');
        }
      }
    };
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on('data', onData);
  });
}

const rl = readline.createInterface({ input: stdin, output: stdout });

async function main() {
  const existing = listUsers();
  if (existing.length) {
    console.log('Cuentas actuales:', existing.map((u) => u.name).join(', '));
  }
  console.log('Configura las dos cuentas del rincón (si el nombre ya existe, se actualiza su clave).\n');

  for (let i = 1; i <= 2; i++) {
    const name = (await rl.question(`Nombre de la persona ${i}: `)).trim();
    if (!name) {
      console.log('Nombre vacío, omitiendo.');
      continue;
    }
    const password = await askHidden(`Clave para ${name}: `);
    if (password.length < 6) {
      console.log('La clave debe tener al menos 6 caracteres, omitiendo.');
      continue;
    }
    const found = db.prepare('SELECT id FROM users WHERE name = ?').get(name);
    if (found) {
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(password), found.id);
      console.log(`Clave actualizada para ${name}.`);
    } else {
      createUser(name, password);
      console.log(`Cuenta creada: ${name}.`);
    }
  }

  console.log('\nListo. Arranca la app con: npm start');
}

try {
  await main();
} finally {
  rl.close();
  db.close();
}
