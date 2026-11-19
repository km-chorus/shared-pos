// Copies the parts of MySQL Server 8.4 the installed app runs into apps/desktop/build/mysql:
// the server, the client, mysqldump and mysqladmin with the libraries they load, the Visual C++ runtime (so the
// shop PC needs nothing installed), MySQL's message and character-set files, ICU data, and the licence.
//
// Source: MYSQL_HOME, or C:\Program Files\MySQL\MySQL Server 8.4 (the MySQL Installer's default).
// MySQL Community Server is GPL-2.0 software; it ships unchanged, as its own program, with its licence.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktopDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = process.env.MYSQL_HOME || 'C:\\Program Files\\MySQL\\MySQL Server 8.4';
const target = join(desktopDir, 'build', 'mysql');
const system32 = join(process.env.SystemRoot || 'C:\\Windows', 'System32');

if (!existsSync(join(source, 'bin', 'mysqld.exe'))) {
  throw new Error(`MySQL Server 8.4 was not found at ${source}. Install it, or set MYSQL_HOME to its folder.`);
}

rmSync(target, { recursive: true, force: true });
mkdirSync(join(target, 'bin'), { recursive: true });

for (const program of ['mysqld.exe', 'mysql.exe', 'mysqldump.exe', 'mysqladmin.exe']) cpSync(join(source, 'bin', program), join(target, 'bin', program));
// The server's and tools' libraries; not MySQL Router's, and no debug builds.
for (const file of readdirSync(join(source, 'bin'))) {
  if (/\.dll$/i.test(file) && !/debug|^mysqlrouter|^mysqlharness/i.test(file)) cpSync(join(source, 'bin', file), join(target, 'bin', file));
}
// Microsoft's Visual C++ runtime, deployed next to the programs (app-local), so no redistributable install is needed.
for (const runtime of ['msvcp140.dll', 'msvcp140_1.dll', 'msvcp140_2.dll', 'vcruntime140.dll', 'vcruntime140_1.dll']) {
  if (!existsSync(join(system32, runtime))) throw new Error(`${runtime} was not found in ${system32}. Install the Visual C++ 2015-2022 Redistributable (x64) on this build computer.`);
  cpSync(join(system32, runtime), join(target, 'bin', runtime));
}
cpSync(join(source, 'share'), join(target, 'share'), { recursive: true });
cpSync(join(source, 'lib', 'private'), join(target, 'lib', 'private'), { recursive: true });
cpSync(join(source, 'LICENSE'), join(target, 'LICENSE'));
if (existsSync(join(source, 'README'))) cpSync(join(source, 'README'), join(target, 'README'));

const version = spawnSync(join(target, 'bin', 'mysqld.exe'), ['--version'], { encoding: 'utf8' });
if (version.status !== 0) throw new Error(`The copied MySQL server does not run: ${version.stderr}`);
console.log(`MySQL prepared in ${target}: ${version.stdout.trim()}`);
