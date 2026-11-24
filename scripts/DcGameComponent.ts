/**
 * DcGameComponent: the client-side game script for Doublecrossery,
 * attached to the GameRoot entity. Add the game rules here.
 *
 * TEMPORARY (day-one check): on start it runs a runtime feature probe and logs
 * one "[DcProbe]" line, so we know which JavaScript features the ported rules
 * code can rely on. Remove once the results are recorded.
 */
import {
  Component,
  component,
  ExecuteOn,
  NetworkingService,
  OnEntityStartEvent,
  subscribe,
} from 'meta/worlds';

// Shadows the global for type-checking only (emits no code), so the probe
// compiles whether or not the SDK's type library declares it.
declare const structuredClone: unknown;

type ProbeCheck = [name: string, run: () => boolean];

function runRuntimeProbe(): string {
  const sample: {a: number; nested?: {list: number[]}; missing?: number | null} = {
    a: 1,
    nested: {list: [1, 2, 3]},
    missing: null,
  };
  const anyObject = Object as unknown as {
    fromEntries?: (entries: Array<[string, number]>) => Record<string, number>;
  };

  const checks: ProbeCheck[] = [
    ['structuredClone', () => {
      if (typeof structuredClone !== 'function') return false;
      const copy = (structuredClone as (v: typeof sample) => typeof sample)(sample);
      return copy !== sample && copy.nested !== sample.nested && copy.nested?.list[2] === 3;
    }],
    ['jsonClone', () => {
      const copy = JSON.parse(JSON.stringify(sample)) as typeof sample;
      return copy.nested !== sample.nested && copy.nested?.list.length === 3;
    }],
    ['optionalChaining', () => sample.nested?.list[0] === 1 && sample.missing?.toFixed === undefined],
    ['nullish', () => (sample.missing ?? 7) === 7],
    ['spread', () => {
      const merged = {...sample, a: 2};
      const list = [...(sample.nested?.list ?? []), 4];
      return merged.a === 2 && list.length === 4;
    }],
    ['Map', () => {
      const m = new Map<string, number>([['x', 1]]);
      m.set('y', 2);
      return m.get('y') === 2 && m.size === 2 && [...m.keys()].join('') === 'xy';
    }],
    ['Set', () => {
      const s = new Set<number>([1, 1, 2]);
      return s.has(2) && s.size === 2 && [...s].length === 2;
    }],
    ['Object.entries', () => Object.entries({p: 1, q: 2}).length === 2],
    ['Object.values', () => Object.values({p: 1, q: 2}).reduce((t, v) => t + v, 0) === 3],
    ['Object.fromEntries', () => {
      if (typeof anyObject.fromEntries !== 'function') return false;
      return anyObject.fromEntries([['p', 1], ['q', 2]]).q === 2;
    }],
    ['Math.imul', () => Math.imul(0x7fffffff, 3) === 2147483645 && (-1 >>> 0) === 4294967295],
    ['Array.from', () => Array.from({length: 3}, (_, i) => i * 2).join(',') === '0,2,4'],
    ['flatMap', () => [1, 2].flatMap((n) => [n, n]).length === 4],
    ['includes', () => [1, 2, 3].includes(2) && 'siege'.includes('ie')],
  ];

  const passed: string[] = [];
  const failed: string[] = [];
  for (const [name, run] of checks) {
    let ok = false;
    try {
      ok = run();
    } catch (e) {
      ok = false;
    }
    (ok ? passed : failed).push(name);
  }
  return `pass=${passed.length}/${checks.length} FAILED=[${failed.join(', ')}] ok=[${passed.join(', ')}]`;
}

@component()
export class DcGameComponent extends Component {
  @subscribe(OnEntityStartEvent, {execution: ExecuteOn.Everywhere})
  onStart(): void {
    if (NetworkingService.get().isServerContext()) return;
    console.log(`[DcProbe] ${runRuntimeProbe()}`);
  }
}
