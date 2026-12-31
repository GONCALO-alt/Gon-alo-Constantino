/**
 * Estilo Duolingo: frases com peças, «Palavra nova» com escolha e vários níveis por lição.
 */
import { describe, expect, it } from 'vitest';
import * as repo from '../src/data/progressRepo.ts';
import { duoExercises, lessonLevels, sentencePairs, LESSON_LEVELS } from '../src/engine/duo.ts';
import { buildGlossary } from '../src/engine/glossary.ts';
import { buildIntroExercise } from '../src/engine/session.ts';
import { ExerciseSchema } from '../src/domain/schemas.ts';
import { realFiles } from './helpers.ts';

const lessons = realFiles().flatMap((f) => f.lessons);
const isTile = (e: { type: string }) => e.type === 'translate';

describe('estilo Duolingo', () => {
  it('em todo o curso, os níveis têm mais frases com peças e mais neerlandês a cada nível', () => {
    let before = 0, l1 = 0, l3 = 0, toNl1 = 0, toNl3 = 0, total = 0;
    for (const l of lessons) {
      const n1 = duoExercises(l.id, l.exercises, 1);
      const n3 = duoExercises(l.id, l.exercises, 3);
      for (const ex of [...n1, ...n3]) expect(ExerciseSchema.safeParse({ ...ex, id: 's1-u01-l001-e01' }).success, `${l.id} ${ex.id}`).toBe(true);
      const ids = n3.map((e) => e.id);
      expect(new Set(ids).size, l.id).toBe(ids.length);
      before += l.exercises.filter(isTile).length;
      l1 += n1.filter(isTile).length;
      l3 += n3.filter(isTile).length;
      toNl1 += n1.filter((e) => e.type === 'translate' && e.direction === 'pt-nl').length;
      toNl3 += n3.filter((e) => e.type === 'translate' && e.direction === 'pt-nl').length;
      total += l.exercises.length;
    }
    expect(l1).toBeGreaterThan(before * 1.5);
    expect(l3).toBeGreaterThan(l1);
    expect(toNl3).toBeGreaterThan(toNl1 * 1.3);
    expect(l3 / total).toBeGreaterThan(0.3);
  });

  it('as frases geradas vêm da própria lição (nenhuma palavra de fora)', () => {
    for (const l of lessons.slice(0, 400)) {
      const pairs = new Set(sentencePairs(l.exercises).map((p) => p.nl));
      for (const ex of duoExercises(l.id, l.exercises, 3)) {
        if (!ex.id.startsWith('duo')) continue;
        const nl = ex.type === 'translate' ? (ex.direction === 'nl-pt' ? ex.prompt : ex.answers[0]!) : '';
        expect(pairs.has(nl), `${l.id} ${ex.id}`).toBe(true);
      }
    }
  });

  it('lições normais têm 3 níveis; práticas, histórias e mini-lições têm 1', () => {
    const byId = (id: string) => lessons.find((l) => l.id === id)!;
    expect(lessonLevels(byId('s1-u01-l001'))).toBe(LESSON_LEVELS);
    expect(lessonLevels(byId('s1-u01-l501'))).toBe(1);
    expect(lessonLevels(byId('s1-u01-l601'))).toBe(1);
  });

  it('a lição só fica completa depois de todos os níveis; registos antigos continuam completos', async () => {
    await repo.deleteAllData();
    await repo.getProfile();
    const base = { unitId: 's1-u01', contentVersion: 1, difficulty: 1, answers: [], newVocabIds: [], xp: 10, startedAt: 0, endedAt: 1000 };
    await repo.recordLessonCompletion({ ...base, lessonId: 's1-u01-l002', levels: 3 });
    expect((await repo.getCompletedLessonIds()).has('s1-u01-l002')).toBe(false);
    expect((await repo.getLessonLevels()).get('s1-u01-l002')).toBe(1);
    await repo.recordLessonCompletion({ ...base, lessonId: 's1-u01-l002', levels: 3 });
    await repo.recordLessonCompletion({ ...base, lessonId: 's1-u01-l002', levels: 3 });
    expect((await repo.getCompletedLessonIds()).has('s1-u01-l002')).toBe(true);
    expect((await repo.getLessonLevels()).has('s1-u01-l002')).toBe(false);
    // Sem níveis (como antes desta versão): completa à primeira.
    await repo.recordLessonCompletion({ ...base, lessonId: 's1-u01-l001' });
    expect((await repo.getCompletedLessonIds()).has('s1-u01-l001')).toBe(true);
    // Repetir uma lição completa não a «descompleta».
    await repo.recordLessonCompletion({ ...base, lessonId: 's1-u01-l001', levels: 3 });
    expect((await repo.getCompletedLessonIds()).has('s1-u01-l001')).toBe(true);
  });

  it('«Palavra nova»: a palavra em destaque e três significados diferentes para escolher', () => {
    const pool = lessons.flatMap((l) => l.newVocabulary).slice(0, 60);
    const ex = buildIntroExercise(pool[5]!, pool);
    expect(ex.type).toBe('multipleChoice');
    if (ex.type !== 'multipleChoice') return;
    expect(ex.options).toHaveLength(3);
    expect(ex.options.filter((o) => o.correct)).toHaveLength(1);
    expect(new Set(ex.options.map((o) => o.text.toLowerCase())).size).toBe(3);
    // Sem palavras para opções: escrever a tradução (como antes).
    expect(buildIntroExercise(pool[5]!).type).toBe('translate');
  });

  it('tocar numa palavra portuguesa mostra como se diz em neerlandês (de preferência a da resposta)', () => {
    const g = buildGlossary([
      { nl: 'goedemorgen', pt: ['bom dia'] },
      { nl: 'dag', pt: ['olá', 'adeus'] },
      { nl: 'hallo', pt: ['olá'] },
      { nl: 'de man', pt: ['o homem'] },
      { nl: 'man', pt: ['homem'] },
    ]);
    expect(g.lookupPt('Bom dia, senhor!', 1)).toEqual(['goedemorgen']);
    expect(g.lookupPt('Olá, Sanne!', 0, 'Hallo, Sanne!')).toEqual(['hallo']);
    expect(g.lookupPt('Os homens', 1)).toContain('man');
  });
});
