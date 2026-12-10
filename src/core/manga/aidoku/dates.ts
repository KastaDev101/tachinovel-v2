/**
 * Aidoku's std.parse_date takes Swift DateFormatter patterns (Unicode TR35). This covers the patterns sources use:
 * y yy yyyy, M MM MMM MMMM, d dd, H HH, h hh, a, m mm, s ss, S…, E… (skipped), Z/ZZZZZ/X…/x… offsets, 'quoted' text.
 * English month/day/AM-PM names. Returns Unix seconds, or null when the text doesn't match.
 */

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

interface Field {
  re: string;
  set?: (v: string, d: Parts) => boolean;
}

interface Parts {
  y: number;
  mo: number;
  d: number;
  h: number;
  mi: number;
  s: number;
  ms: number;
  pm?: boolean;
  offsetMin?: number;
}

const num = (key: 'y' | 'mo' | 'd' | 'h' | 'mi' | 's'): Field['set'] => (v, d) => {
  d[key] = Number(v);
  return Number.isFinite(d[key]);
};

function tokenField(ch: string, n: number): Field {
  switch (ch) {
    case 'y':
      return n === 2 ? { re: '(\\d{2})', set: (v, d) => ((d.y = 2000 + Number(v)), true) } : { re: '(\\d{1,4})', set: num('y') };
    case 'M':
    case 'L':
      if (n >= 3)
        return {
          re: '([A-Za-z]+\\.?)',
          set: (v, d) => {
            const w = v.replace('.', '').toLowerCase();
            const i = MONTHS.findIndex((m) => (n === 3 ? m.startsWith(w.slice(0, 3)) && w.length >= 3 : m === w));
            d.mo = i + 1;
            return i >= 0;
          },
        };
      return { re: n === 1 ? '(\\d{1,2})' : '(\\d{2})', set: num('mo') };
    case 'd':
      return { re: n === 1 ? '(\\d{1,2})' : '(\\d{2})', set: num('d') };
    case 'H':
    case 'k':
      return { re: n === 1 ? '(\\d{1,2})' : '(\\d{2})', set: num('h') };
    case 'h':
    case 'K':
      return { re: n === 1 ? '(\\d{1,2})' : '(\\d{2})', set: num('h') };
    case 'm':
      return { re: n === 1 ? '(\\d{1,2})' : '(\\d{2})', set: num('mi') };
    case 's':
      return { re: n === 1 ? '(\\d{1,2})' : '(\\d{2})', set: num('s') };
    case 'S':
      return { re: `(\\d{${n}})`, set: (v, d) => ((d.ms = Number(`0.${v}`) * 1000), true) };
    case 'a':
      return { re: '([AaPp]\\.?[Mm]\\.?)', set: (v, d) => ((d.pm = /^p/i.test(v)), true) };
    case 'E':
      return { re: '([A-Za-z]+\\.?)' };
    case 'Z':
    case 'X':
    case 'x':
      return {
        re: '(Z|[+-]\\d{2}:?\\d{2}|[+-]\\d{2})',
        set: (v, d) => {
          if (v === 'Z') d.offsetMin = 0;
          else {
            const m = /^([+-])(\d{2}):?(\d{2})?$/.exec(v);
            if (!m) return false;
            d.offsetMin = (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0));
          }
          return true;
        },
      };
    default:
      return { re: ch.repeat(n) };
  }
}

/** `timezone`: 'UTC', 'current' (the device's), or anything else (treated as UTC). */
export function parseSwiftDate(text: string, format: string, timezone: string): number | null {
  const fields: Field[] = [];
  let re = '';
  for (let i = 0; i < format.length; ) {
    const ch = format[i]!;
    if (ch === "'") {
      const end = format.indexOf("'", i + 1);
      const lit = end < 0 ? format.slice(i + 1) : format.slice(i + 1, end);
      re += lit ? lit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : "'";
      i = end < 0 ? format.length : end + 1;
      continue;
    }
    if (/[A-Za-z]/.test(ch)) {
      let n = 1;
      while (format[i + n] === ch) n++;
      const f = tokenField(ch, n);
      re += f.re;
      if (f.re.startsWith('(')) fields.push(f);
      i += n;
      continue;
    }
    re += /\s/.test(ch) ? '\\s+' : ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    i++;
  }
  const m = new RegExp(`^\\s*${re}\\s*$`, 'i').exec(text);
  if (!m) return null;
  const p: Parts = { y: 1970, mo: 1, d: 1, h: 0, mi: 0, s: 0, ms: 0 };
  for (let k = 0; k < fields.length; k++) if (fields[k]!.set && !fields[k]!.set!(m[k + 1] ?? '', p)) return null;
  if (p.pm !== undefined) p.h = (p.h % 12) + (p.pm ? 12 : 0);
  if (p.mo < 1 || p.mo > 12 || p.d < 1 || p.d > 31 || p.h > 23 || p.mi > 59 || p.s > 60) return null;
  const utc = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s, p.ms);
  let ms: number;
  if (p.offsetMin !== undefined) ms = utc - p.offsetMin * 60_000;
  else if (timezone === 'current') ms = new Date(p.y, p.mo - 1, p.d, p.h, p.mi, p.s, p.ms).getTime();
  else ms = utc;
  return Math.floor(ms / 1000);
}
