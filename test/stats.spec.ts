import { describe, expect, it } from 'vitest';
import { normalCdf, pickWinner, zTwoSample, type ArmStat } from '../shared/stats';
import { channelFor, payloadFor } from '../shared/alert';

describe('stats: normalCdf', () => {
  it('is 0.5 at zero and symmetric', () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 3);
    expect(normalCdf(1.96)).toBeCloseTo(0.975, 2);
    expect(normalCdf(-1.96)).toBeCloseTo(0.025, 2);
  });
});

describe('stats: zTwoSample', () => {
  it('finds a clear separation significant and overlap not', () => {
    const a: ArmStat = { dimension: 'cta', arm: 'save', n: 20, mean: 0.9, stderr: 0.05 };
    const b: ArmStat = { dimension: 'cta', arm: 'follow', n: 20, mean: 0.4, stderr: 0.05 };
    const sep = zTwoSample(a, b);
    expect(sep.z).toBeGreaterThan(3);
    expect(sep.p).toBeLessThan(0.01);

    const c: ArmStat = { dimension: 'cta', arm: 'save', n: 20, mean: 0.5, stderr: 0.2 };
    const d: ArmStat = { dimension: 'cta', arm: 'follow', n: 20, mean: 0.48, stderr: 0.2 };
    const overlap = zTwoSample(c, d);
    expect(overlap.p).toBeGreaterThan(0.05);
  });
});

describe('stats: pickWinner', () => {
  it('declares a winner only with enough data and a real gap', () => {
    const arms: ArmStat[] = [
      { dimension: 'cta', arm: 'save', n: 12, mean: 0.9, stderr: 0.04 },
      { dimension: 'cta', arm: 'follow', n: 12, mean: 0.4, stderr: 0.04 },
      { dimension: 'cta', arm: 'share', n: 3, mean: 0.2, stderr: 0.1 },
    ];
    const w = pickWinner('cta', arms);
    expect(w.best?.arm).toBe('save');
    expect(w.significant).toBe(true);
  });

  it('does not declare a winner when the sample is thin', () => {
    const arms: ArmStat[] = [
      { dimension: 'hook_style', arm: 'stat', n: 2, mean: 0.8, stderr: 0.3 },
      { dimension: 'hook_style', arm: 'story', n: 2, mean: 0.5, stderr: 0.3 },
    ];
    const w = pickWinner('hook_style', arms, 5);
    expect(w.significant).toBe(false);
  });

  it('handles a single arm with no runner-up', () => {
    const w = pickWinner('format', [{ dimension: 'format', arm: 'pov', n: 9, mean: 0.7, stderr: 0.02 }]);
    expect(w.best?.arm).toBe('pov');
    expect(w.runnerUp).toBeNull();
    expect(w.significant).toBe(false);
  });
});

describe('alert: channel detection + payload shape', () => {
  it('detects slack / discord / generic from the url', () => {
    expect(channelFor('https://hooks.slack.com/services/x/y/z')).toBe('slack');
    expect(channelFor('https://discord.com/api/webhooks/1/abc')).toBe('discord');
    expect(channelFor('https://example.com/hook')).toBe('generic');
  });

  it('formats channel-appropriate payloads', () => {
    const slack = payloadFor('slack', 'Title', 'Body', { fields: { a: 1 } }) as { text: string };
    expect(slack.text).toContain('*Title*');
    expect(slack.text).toContain('Body');

    const discord = payloadFor('discord', 'Title', 'Body') as { content: string };
    expect(discord.content).toContain('**Title**');

    const generic = payloadFor('generic', 'Title', 'Body', { priority: 'high' }) as { title: string; priority: string };
    expect(generic.title).toBe('Title');
    expect(generic.priority).toBe('high');
  });
});
