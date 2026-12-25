// Is this machine fit to time anything on? Every check is read-only and optional.

import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import os from 'node:os';

const ask = (file, args) => { try { return execFileSync(file, args, { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return ''; } };

/** Share of all cores in use over a short window. Load average counts waiting threads on macOS, so it is only shown. */
async function inUse(ms = 400) {
  const total = () => os.cpus().reduce((sum, { times: t }) => [sum[0] + t.idle, sum[1] + t.idle + t.user + t.sys + t.nice + t.irq], [0, 0]);
  const before = total();
  await new Promise(r => setTimeout(r, ms));
  const after = total();
  return 1 - (after[0] - before[0]) / Math.max(1, after[1] - before[1]);
}

export async function machine() {
  const cores = os.availableParallelism(), load = os.loadavg()[0], used = await inUse(), unfit = [];
  if (process.platform === 'darwin') {
    if (/Battery Power/.test(ask('pmset', ['-g', 'batt']))) unfit.push('running on battery, which lowers clock speed');
    if (/lowpowermode\s+1/.test(ask('pmset', ['-g']))) unfit.push('Low Power Mode is on');
    const limit = Number(ask('pmset', ['-g', 'therm']).match(/CPU_Speed_Limit\s*=\s*(\d+)/)?.[1] ?? 100);
    if (limit < 100) unfit.push(`too hot: the CPU is held to ${limit}% speed`);
  } else if (process.platform === 'linux') {
    const read = path => { try { return readFileSync(path, 'utf8').trim(); } catch { return ''; } };
    let supplies = [];
    try { supplies = readdirSync('/sys/class/power_supply'); } catch { /* no power information */ }
    if (supplies.some(s => read(`/sys/class/power_supply/${s}/type`) === 'Battery' && read(`/sys/class/power_supply/${s}/status`) === 'Discharging')) unfit.push('running on battery, which lowers clock speed');
    if (read('/sys/devices/system/cpu/cpu0/cpufreq/scaling_governor') === 'powersave' && read('/sys/devices/system/cpu/cpu0/cpufreq/scaling_driver') !== 'intel_pstate') unfit.push('the CPU governor is powersave');
  }
  const busy = used > 0.4;
  if (busy) {
    const top = process.platform === 'win32' ? [] : ask('ps', ['-Ao', 'pcpu=,comm=']).split('\n').map(l => l.trim().match(/^([\d.]+)\s+(.*)$/)).filter(Boolean)
      .map(([, cpu, name]) => ({ cpu: Number(cpu), name: name.split('/').pop() })).sort((a, b) => b.cpu - a.cpu).filter(p => p.cpu > 40).slice(0, 3);
    unfit.push(`other programs are using ${Math.round(used * 100)}% of the CPU${top.length ? `, mostly ${top.map(p => `${p.name} ${Math.round(p.cpu)}%`).join(', ')}` : ''}`);
  }
  return { text: `${os.cpus()[0]?.model ?? os.arch()}, ${cores} cores, ${process.platform} ${os.release()}, Node ${process.versions.node}, ${Math.round(used * 100)}% busy, load ${load.toFixed(1)}`, unfit, busy };
}
