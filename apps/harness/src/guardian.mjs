import { spawn } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';

// Independent lifetime owner. The bridge's IPC connection is deliberately
// separate from native stdin: an SDK may legitimately finish writing its input.
const [deadlineText, binary, ...args] = process.argv.slice(2);
const deadlineAt = Number(deadlineText);
if (process.platform === 'win32' || !process.connected || !Number.isFinite(deadlineAt) || !binary || deadlineAt <= Date.now()) process.exit(125);
const environment = { ...process.env };
delete environment.NODE_CHANNEL_FD;
delete environment.NODE_CHANNEL_SERIALIZATION_MODE;
const child = spawn(binary, args, { env: environment, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true });
let nativeCode = null;
let exited = false;
let stopping;
let deadline;
const closed = new Promise(resolve => child.once('close', resolve));
process.stdin.pipe(child.stdin);
child.stdin.on('error', () => {});
child.stdout.pipe(process.stdout, { end: false });
child.stderr.pipe(process.stderr, { end: false });
process.stdout.on('error', () => { void stop(true); });
process.stderr.on('error', () => { void stop(true); });

function notify(value) {
  if (!process.connected) return Promise.resolve();
  return new Promise(resolve => {
    try { process.send(value, () => resolve()); } catch { resolve(); }
  });
}
function killGroup(signal) {
  if (!child.pid) return;
  try {
    if (process.platform === 'win32') throw new Error('Native process-group stop proof requires a POSIX host');
    process.kill(-child.pid, signal);
  } catch (error) { if (error.code !== 'ESRCH') throw error; }
}
function groupRunning() {
  if (!child.pid) return false;
  try { process.kill(-child.pid, 0); }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
  if (process.platform !== 'linux') return true;
  // Linux may retain dead, reparented zombies. They cannot execute; checking
  // states avoids mistaking them for surviving native work or claiming a live
  // descendant stopped merely because its leader exited.
  for (const id of readdirSync('/proc')) {
    if (!/^\d+$/.test(id)) continue;
    let value;
    try { value = readFileSync(`/proc/${id}/stat`, 'utf8'); }
    catch (error) { if (error.code === 'ENOENT' || error.code === 'ESRCH') continue; throw error; }
    const fields = value.slice(value.lastIndexOf(')') + 2).split(' ');
    if (Number(fields[2]) === child.pid && !['Z', 'X'].includes(fields[0])) return true;
  }
  return false;
}
function stop(immediate = false) {
  stopping ??= (async () => {
    clearTimeout(deadline);
    try {
      if (!immediate) { killGroup('SIGTERM'); await new Promise(resolve => setTimeout(resolve, 100)); }
      killGroup('SIGKILL');
      const until = Date.now() + 3_000;
      while (groupRunning() && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 20));
      if (groupRunning()) throw new Error('Native process group remains active');
      let closeTimeout;
      const observedClose = await Promise.race([closed.then(() => true), new Promise(resolve => { closeTimeout = setTimeout(() => resolve(false), 3_000); })]).finally(() => clearTimeout(closeTimeout));
      if (!observedClose) throw new Error('Native process pipes did not close');
      await notify({ type: 'native-stopped', pid: child.pid ?? null });
      process.exitCode = exited && nativeCode !== null ? nativeCode : 1;
    } catch {
      await notify({ type: 'native-stop-unconfirmed', pid: child.pid ?? null });
      process.exitCode = 125;
    } finally {
      process.stdin.destroy();
      if (process.connected) process.disconnect();
    }
  })();
  return stopping;
}

child.once('spawn', () => { void notify({ type: 'native-started', pid: child.pid }); });
child.once('error', () => { nativeCode = 127; exited = true; void stop(true); });
child.once('exit', code => { nativeCode = code; exited = true; void stop(true); });
process.on('message', message => { if (message?.type === 'stop') void stop(); });
process.once('disconnect', () => { void stop(true); });
process.once('SIGTERM', () => { void stop(); });
process.once('SIGINT', () => { void stop(); });
deadline = setTimeout(() => { void stop(true); }, Math.max(1, deadlineAt - Date.now()));
