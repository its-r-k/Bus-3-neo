/** A shared protocol log. The Lab screen shows it and copies it out for sharing. */

export interface LogLine {
  t: number;
  dir: 'tx' | 'rx' | 'sys' | 'err';
  src: string;
  text: string;
}

const MAX = 3000;
const lines: LogLine[] = [];
const subs = new Set<() => void>();

export function log(dir: LogLine['dir'], src: string, text: string) {
  lines.push({ t: Date.now(), dir, src, text });
  if (lines.length > MAX) lines.splice(0, lines.length - MAX);
  subs.forEach((f) => f());
}

export function getLog(): readonly LogLine[] {
  return lines;
}

export function clearLog() {
  lines.length = 0;
  subs.forEach((f) => f());
}

export function onLog(fn: () => void): () => void {
  subs.add(fn);
  return () => subs.delete(fn);
}

export function logText(): string {
  return lines
    .map((l) => `${new Date(l.t).toISOString().slice(11, 23)} ${l.dir.toUpperCase().padEnd(3)} [${l.src}] ${l.text}`)
    .join('\n');
}
