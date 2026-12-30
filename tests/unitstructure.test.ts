/**
 * Estrutura de cada unidade: guia, baú a meio e revisão da unidade.
 */
import { describe, expect, it } from 'vitest';
import * as repo from '../src/data/progressRepo.ts';
import { parseRoute, href } from '../src/ui/router.ts';
import { buildUnitGuide } from '../src/ui/screens/GuideScreen.tsx';
import { lessonOf, realFiles } from './helpers.ts';

describe('guia, baú e revisão da unidade', () => {
  it('rotas do guia e da revisão da unidade', () => {
    expect(parseRoute(href.guide('s1-u01'))).toEqual({ name: 'guide', unitId: 's1-u01' });
    expect(parseRoute(href.unitReview('s1-u02'))).toEqual({ name: 'reviewSession', mode: 'unit', unitId: 's1-u02' });
    expect(parseRoute(href.reviewSession('vocab'))).toEqual({ name: 'reviewSession', mode: 'vocab' });
  });

  it('o guia junta frases-chave, palavras e dicas sem repetir', () => {
    const files = realFiles();
    const ls = ['s1-u01-l001', 's1-u01-l501', 's1-u01-l601', 's1-u01-l002'].map((id) => lessonOf(files, id));
    const g = buildUnitGuide(ls);
    expect(g.phrases.length).toBeGreaterThan(0);
    expect(new Set(g.phrases.map((p) => p.nl.toLowerCase())).size).toBe(g.phrases.length);
    expect(g.words.map((w) => w.nl)).toContain('goedemorgen');
    expect(new Set(g.tips.map((t) => t.id)).size).toBe(g.tips.length);
  });

  it('cada baú dá XP uma única vez', async () => {
    await repo.deleteAllData();
    const before = (await repo.getProfile()).totalXp;
    expect(await repo.openChest('s1-u01-mid', 10)).toBe(true);
    expect(await repo.openChest('s1-u01-mid', 10)).toBe(false);
    expect((await repo.getProfile()).totalXp).toBe(before + 10);
    expect([...(await repo.getOpenedChests())]).toEqual(['s1-u01-mid']);
  });
});
