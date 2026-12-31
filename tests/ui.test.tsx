/**
 * Testes de interface (jsdom): navegação, desbloqueio e uma lição completa
 * respondida como um utilizador, com gravação real do progresso (IndexedDB simulado).
 */
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Exercise } from '../src/domain/schemas.ts';
import { contentRepo } from '../src/data/contentRepo.ts';
import * as repo from '../src/data/progressRepo.ts';
import { expandAnswerPattern } from '../src/engine/answers.ts';
import { App } from '../src/ui/App.tsx';
import { AppProvider } from '../src/ui/AppState.tsx';
import { ExerciseRunner } from '../src/ui/exercises/ExerciseRunner.tsx';
import { parseRoute } from '../src/ui/router.ts';
import { fetcherFor, lessonOf, realFiles, realStructure } from './helpers.ts';

const fetcher = fetcherFor();

beforeEach(async () => {
  try { localStorage.clear(); } catch { /* sem armazenamento */ }
  await repo.deleteAllData();
  // A maior parte dos testes vai direto aos exercícios da lição; o exercício «Palavra nova» tem testes próprios.
  await repo.saveSettings({ ...(await repo.getSettings()), introNewWords: false, duolingoStyle: false });
  contentRepo.clear();
  vi.stubGlobal('fetch', (url: string) => fetcher(url));
  vi.stubGlobal('scrollTo', () => {});
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function go(hash: string) {
  await act(async () => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
}

describe('router', () => {
  it('interpreta as rotas', () => {
    expect(parseRoute('#/')).toEqual({ name: 'home' });
    expect(parseRoute('#/curso/s3')).toEqual({ name: 'course', sectionId: 's3' });
    expect(parseRoute('#/licao/s1-u01-l001')).toEqual({ name: 'lesson', lessonId: 's1-u01-l001' });
    expect(parseRoute('#/revisao/sessao/gramatica')).toEqual({ name: 'reviewSession', mode: 'grammar' });
    expect(parseRoute('#/xpto').name).toBe('notFound');
  });
});

describe('caminho de lições no ecrã inicial', () => {
  it('tocar num círculo mostra a lição; bloqueada não abre', async () => {
    const user = userEvent.setup();
    await go('#/');
    render(<App />);
    const first = await screen.findByRole('button', { name: 'Lição: Olá e adeus — disponível' });
    await user.click(first);
    const pop = screen.getByRole('dialog', { name: 'Olá e adeus' });
    expect(within(pop).getByRole('link', { name: 'Começar' }).getAttribute('href')).toBe('#/licao/s1-u01-l001');
    const locked = screen.getAllByRole('button', { name: /— bloqueada$/ })[0]!;
    await user.click(locked);
    expect(screen.getByRole('dialog').textContent).toMatch(/Conclua as lições anteriores/);
  });
});

describe('ensinar primeiro', () => {
  it('a lição começa logo no primeiro exercício; as palavras novas ficam a roxo', async () => {
    const lesson = lessonOf(realFiles(), 's1-u01-l001');
    await go('#/licao/s1-u01-l001');
    render(<App />);
    expect(await screen.findByRole('heading', { name: lesson.exercises[0]!.instruction })).toBeTruthy();
    expect(screen.queryByText(/Palavra nova/)).toBeNull();
    await waitFor(() => expect(document.querySelectorAll('.new-word').length).toBeGreaterThan(0));
  }, 30_000);

  it('o botão «Traduções» está em todos os exercícios e explica as palavras sem sair', async () => {
    const user = userEvent.setup();
    const lesson = lessonOf(realFiles(), 's1-u01-l001');
    await go('#/licao/s1-u01-l001');
    render(<App />);
    for (const ex of lesson.exercises.slice(0, 6)) {
      await screen.findByRole('heading', { name: ex.instruction });
      await user.click(screen.getByRole('button', { name: 'Traduções e explicações' }));
      const sheet = await screen.findByRole('dialog', { name: 'Traduções e explicações' });
      // Há sempre alguma coisa explicada: uma frase, uma palavra ou as palavras do exercício.
      await waitFor(() => expect(sheet.querySelectorAll('.help-word, .help-sentence').length, ex.id).toBeGreaterThan(0));
      await user.click(within(sheet).getByRole('button', { name: 'Fechar traduções' }));
      if ((await answerCorrectly(user, ex)) !== 'skipped') await user.click(await screen.findByRole('button', { name: 'Continuar' }));
    }
  }, 60_000);
});

describe('tradução sempre acessível em TODOS os tipos de exercício', () => {
  const all = realFiles().flatMap((f) => f.lessons).flatMap((l) => l.exercises);
  const types = [...new Set(all.map((e) => e.type))];
  it.each(types)('%s: o painel «Traduções» explica o exercício sem sair dele', async (type) => {
    const user = userEvent.setup();
    const ex = all.find((e) => e.type === type)!;
    render(
      <AppProvider>
        <ExerciseRunner exercises={[ex]} title="Teste" speechRate={1} audioEnabled lenientAccents onFinish={() => {}} onExit={() => {}} />
      </AppProvider>,
    );
    await screen.findByRole('heading', { name: ex.instruction });
    await user.click(screen.getByRole('button', { name: 'Traduções e explicações' }));
    const sheet = await screen.findByRole('dialog', { name: 'Traduções e explicações' });
    await waitFor(() => expect(sheet.querySelectorAll('.help-word, .help-sentence').length, ex.id).toBeGreaterThan(0));
    // O exercício continua no ecrã por baixo do painel (não se sai do exercício).
    expect(screen.getByRole('heading', { name: ex.instruction })).toBeTruthy();
  }, 20_000);

  it('«Hoe gaat het?»: expressão com significado, palavra a palavra e pronúncia', async () => {
    const user = userEvent.setup();
    const ex: Exercise = { id: 's1-u02-l002-e99', type: 'translate', direction: 'nl-pt', instruction: 'Traduza para português.', explanation: 'x', vocabRefs: [], prompt: 'Hoe gaat het?', answers: ['Como estás?'] };
    render(
      <AppProvider>
        <ExerciseRunner exercises={[ex]} title="Teste" speechRate={1} audioEnabled lenientAccents onFinish={() => {}} onExit={() => {}} />
      </AppProvider>,
    );
    await user.click(await screen.findByRole('button', { name: 'Traduções e explicações' }));
    const sheet = await screen.findByRole('dialog', { name: 'Traduções e explicações' });
    await waitFor(() => expect(within(sheet).getByText('Expressões')).toBeTruthy());
    expect(sheet.textContent).toMatch(/Palavra a palavra: hoe = /);
    expect(sheet.textContent).toMatch(/gaat/);
    expect(sheet.querySelectorAll('.help-pron').length).toBeGreaterThan(0);
    // A tradução da frase é a resposta: está tapada até o aluno pedir.
    expect(within(sheet).getByRole('button', { name: /Mostrar a tradução da frase/ })).toBeTruthy();
  }, 20_000);
});

describe('nunca uma palavra sem a ter visto antes', () => {
  /** Exercício de apresentação em curso? (traduzir uma palavra nova, com tradução ao tocar) */
  const introNow = () => document.querySelector('[data-exercise-id^="intro-"]');
  /** Responde a um exercício de apresentação: toca na palavra (vê o significado) e escreve-o. */
  async function answerIntro(user: ReturnType<typeof userEvent.setup>) {
    const id = introNow()!.getAttribute('data-exercise-id')!.slice('intro-'.length);
    const v = realFiles().flatMap((f) => f.lessons).flatMap((l) => l.newVocabulary).find((x) => x.id === id)!;
    // A palavra está sublinhada: tocar mostra o significado.
    const buttons = await screen.findAllByRole('button', { name: /^Tradução de/ }, { timeout: 5000 });
    // Num nome com artigo («De meneer»), toca-se no nome e não no artigo.
    const word = buttons.find((b) => b.getAttribute('aria-label')!.toLowerCase().includes(v.nl.split(' ')[0]!.toLowerCase())) ?? buttons[0]!;
    await user.click(word);
    expect(document.querySelector('.gloss-card')!.textContent).toContain(v.pt[0]!.replace(/\s*\(.*$/, '').split(' / ')[0]!.trim().slice(0, 4));
    await user.click(word); // tocar outra vez fecha o balão
    if (!screen.queryByRole('textbox')) await user.click(screen.getByRole('button', { name: 'Usar o teclado' }));
    await user.type(screen.getByRole('textbox'), v.pt[0]!.replace(/\s*\([^)]*\)/g, '').split(' / ')[0]!.trim());
    await user.click(screen.getByRole('button', { name: 'Verificar' }));
    expect((await screen.findByRole('status', {}, { timeout: 3000 })).textContent).toMatch(/Certo|Muito bem|Exatamente|Correto|Quase/);
    await user.click(screen.getByRole('button', { name: 'Continuar' }));
  }

  it('antes do primeiro exercício com uma palavra nova há um «traduza esta palavra» com tradução ao tocar', async () => {
    const user = userEvent.setup();
    const lesson = lessonOf(realFiles(), 's1-u01-l001');
    await repo.saveSettings({ ...(await repo.getSettings()), introNewWords: true });
    await go('#/licao/s1-u01-l001');
    render(<App />);
    await screen.findByRole('button', { name: 'Verificar' });
    expect(introNow()).toBeTruthy();
    let intros = 0;
    while (introNow()) { await answerIntro(user); intros++; await waitFor(() => screen.getAllByRole('heading')); }
    expect(intros).toBeGreaterThan(0);
    // Depois vem o exercício da lição, com as palavras novas a roxo.
    expect(await screen.findByRole('heading', { name: lesson.exercises[0]!.instruction })).toBeTruthy();
    expect(screen.queryByRole('note')).toBeNull(); // sem avisos por cima do exercício
  }, 30_000);

  it('lições marcadas como feitas (cópia): as palavras nunca acertadas têm primeiro o «traduza esta palavra»', async () => {
    const user = userEvent.setup();
    const files = realFiles();
    const order = [...files.find((f) => f.unitId === 's1-u01')!.lessons].sort((a, b) => a.order - b.order);
    await repo.getProfile();
    for (const l of order.slice(0, 6)) {
      await repo.recordLessonCompletion({
        lessonId: l.id, unitId: l.unitId, contentVersion: l.version, difficulty: l.difficulty,
        answers: l.exercises.map((e) => ({ exerciseId: e.id, exerciseType: e.type, verdict: 'correct', answer: '', vocabRefs: [] })),
        newVocabIds: l.newVocabulary.map((v) => v.id), xp: 10, startedAt: Date.now() - 2e7, endedAt: Date.now() - 1e7,
      });
    }
    await repo.saveSettings({ ...(await repo.getSettings()), introNewWords: true });
    const next = order[6]!;
    await go('#/licao/' + next.id);
    render(<App />);
    // Cada exercício da lição só aparece depois de as suas palavras terem sido apresentadas.
    await screen.findByRole('button', { name: 'Verificar' });
    let seen = 0;
    while (introNow() && seen < 12) { await answerIntro(user); seen++; await waitFor(() => screen.getAllByRole('heading')); }
    expect(seen).toBeGreaterThan(0);
  }, 30_000);
});

describe('palavras difíceis voltam nas lições', () => {
  it('uma palavra errada antes aparece como «Palavra para rever» na lição seguinte e a revisão mostra o estado', async () => {
    const user = userEvent.setup();
    const l1 = lessonOf(realFiles(), 's1-u01-l001');
    const l2 = lessonOf(realFiles(), 's1-u01-l002');
    await repo.getProfile();
    await repo.recordLessonCompletion({
      lessonId: l1.id, unitId: l1.unitId, contentVersion: l1.version, difficulty: l1.difficulty,
      answers: l1.exercises.map((e) => ({ exerciseId: e.id, exerciseType: e.type, verdict: e.vocabRefs.includes('v-doei') ? 'incorrect' : 'correct', answer: 'x', vocabRefs: e.vocabRefs })),
      newVocabIds: l1.newVocabulary.map((v) => v.id), xp: 10, startedAt: Date.now() - 60_000, endedAt: Date.now(),
    });
    await repo.saveSettings({ ...(await repo.getSettings()), freeNavigation: true });
    await go('#/licao/' + l2.id);
    render(<App />);
    for (const ex of l2.exercises.slice(0, 2)) {
      await screen.findByRole('heading', { name: ex.instruction });
      if ((await answerCorrectly(user, ex)) !== 'skipped') await user.click(await screen.findByRole('button', { name: 'Continuar' }));
    }
    expect(await screen.findByText(/Palavra para rever/)).toBeTruthy();
    cleanup();
    await go('#/revisao');
    render(<App />);
    const tab = await screen.findByRole('tab', { name: /Difíceis/ });
    expect(tab.textContent).toMatch(/[1-9]/);
    expect(screen.getByText('doei')).toBeTruthy();
  }, 30_000);
});

describe('pesquisa e dicionário pessoal', () => {
  it('pesquisar «casa», guardar «huis» e encontrá-lo no dicionário', async () => {
    const user = userEvent.setup();
    await go('#/pesquisa');
    render(<App />);
    await user.type(await screen.findByRole('searchbox'), 'casa');
    const star = await screen.findByRole('button', { name: 'Guardar «het huis» no meu dicionário' });
    await user.click(star);
    expect(await screen.findByRole('button', { name: 'Tirar «het huis» do meu dicionário' })).toBeTruthy();
    await go('#/dicionario');
    expect(await screen.findByText('het huis')).toBeTruthy();
    expect(screen.getByText(/1 palavra guardada/)).toBeTruthy();
  });
});

describe('os meus erros', () => {
  it('um erro numa lição aparece na lista e sai depois de treinado', async () => {
    const user = userEvent.setup();
    const lesson = lessonOf(realFiles(), 's1-u01-l001');
    const wrong = lesson.exercises[1]!;
    await repo.getProfile();
    await repo.recordLessonCompletion({
      lessonId: lesson.id, unitId: lesson.unitId, contentVersion: lesson.version, difficulty: lesson.difficulty,
      answers: lesson.exercises.map((e) => ({ exerciseId: e.id, exerciseType: e.type, verdict: e.id === wrong.id ? 'incorrect' : 'correct', answer: 'x', vocabRefs: e.vocabRefs })),
      newVocabIds: lesson.newVocabulary.map((v) => v.id), xp: 10, startedAt: Date.now() - 60_000, endedAt: Date.now(),
    });
    await go('#/revisao');
    render(<App />);
    await user.click(await screen.findByRole('link', { name: 'Treinar os meus erros (1)' }));
    await screen.findByRole('heading', { name: wrong.instruction });
    await answerCorrectly(user, wrong);
    await user.click(await screen.findByRole('button', { name: 'Continuar' }));
    expect(await screen.findByText('Revisão concluída')).toBeTruthy();
    await go('#/revisao');
    expect(await screen.findByText(/Não há erros por treinar/)).toBeTruthy();
  }, 30_000);
});

describe('mini-jogos', () => {
  it('a lista mostra 4 jogos; a corrida tem 4 opções e pode-se sair', async () => {
    const user = userEvent.setup();
    await go('#/jogos');
    render(<App />);
    const race = await screen.findByRole('button', { name: /Corrida de palavras/ });
    expect(screen.getByRole('button', { name: /Memória/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /De of het/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Ouve e toca/ })).toBeTruthy();
    await user.click(race);
    expect(await screen.findByLabelText(/segundos/)).toBeTruthy();
    expect(document.querySelectorAll('.game-option')).toHaveLength(4);
    await user.click(screen.getByRole('button', { name: 'Sair do jogo' }));
    expect(await screen.findByRole('heading', { name: 'Mini-jogos' })).toBeTruthy();
  });

  it('memória: virar duas cartas iguais encontra um par', async () => {
    const user = userEvent.setup();
    await go('#/jogos');
    render(<App />);
    await user.click(await screen.findByRole('button', { name: /Memória/ }));
    const cards = await screen.findAllByRole('button', { name: 'Carta virada para baixo' });
    expect(cards).toHaveLength(12);
  });
});

describe('navegação', () => {
  it('ecrã inicial e mapa com as 8 secções', async () => {
    await go('#/');
    render(<App />);
    // Caminho da unidade: «Começar» na primeira lição; as seguintes estão bloqueadas.
    const start = await screen.findByRole('link', { name: 'Começar: Olá e adeus' });
    expect(start.getAttribute('href')).toBe('#/licao/s1-u01-l001');
    expect(screen.getAllByText(/Saudações e despedidas/).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('button', { name: /— bloqueada$/ }).length).toBeGreaterThan(3);
    await go('#/curso');
    const items = await screen.findAllByRole('link', { name: /Primeiros passos|essencial|A vida quotidiana|Viver nos|Comunicação|Fluência|avançado|Domínio/ });
    expect(items.length).toBeGreaterThanOrEqual(8);
  });

  it('secção 1: primeira unidade aberta, segunda bloqueada', async () => {
    await go('#/curso/s1');
    render(<App />);
    expect(await screen.findByRole('link', { name: /Olá e adeus — disponível/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Unidade 2: Saudações e despedidas \(2\/3\)/ }).textContent).toMatch(/Bloqueada/);
    expect(screen.getByLabelText(/^Bom dia, boa tarde, boa noite — bloqueada/)).toBeTruthy();
    // Unidades sem conteúdo aparecem como "em preparação" (se ainda houver alguma na secção 1)
    const withContent = new Set(realFiles().map((f) => f.unitId));
    const empty = realStructure().sections[0]!.units.find((u) => !withContent.has(u.id));
    if (empty) expect(screen.getByRole('button', { name: new RegExp(`Unidade ${empty.order}:`) }).textContent).toMatch(/Em preparação/);
  });

  it('uma lição bloqueada não pode ser aberta pelo endereço', async () => {
    await go('#/licao/s1-u02-l001');
    render(<App />);
    expect(await screen.findByText(/ainda está bloqueada/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Verificar' })).toBeNull();
  });
});

/** Responde corretamente a um exercício, interagindo como o utilizador. */
async function answerCorrectly(user: ReturnType<typeof userEvent.setup>, ex: Exercise) {
  const first = (xs: string[]) => expandAnswerPattern(xs[0]!)[0]!;
  switch (ex.type) {
    case 'multipleChoice':
    case 'expression':
    case 'dialogue':
      await user.click(screen.getByRole('radio', { name: new RegExp(`^\\d?${escape(ex.options.find((o) => o.correct)!.text)}$`) }));
      break;
    case 'fillBlank':
      if (ex.choices) await user.click(screen.getByRole('radio', { name: new RegExp(`^\\d?${escape(first(ex.answers))}$`) }));
      else await user.type(screen.getByRole('textbox'), expandAnswerPattern(ex.answers[0]!)[0]!);
      break;
    case 'translate':
      // Por omissão a tradução faz-se com peças; respostas longas ou com notas continuam com teclado.
      if (screen.queryByRole('textbox')) await user.type(screen.getByRole('textbox'), expandAnswerPattern(ex.answers[0]!)[0]!);
      else await clickTokens(user, first(ex.answers));
      break;
    case 'conjugation':
      await user.type(screen.getByRole('textbox'), expandAnswerPattern(ex.answers[0]!)[0]!);
      break;
    case 'buildSentence':
      await clickTokens(user, first(ex.answers));
      break;
    case 'wordOrder':
      for (const t of ex.tokens) await user.click(screen.getByRole('button', { name: `Acrescentar ${t}` }));
      break;
    case 'speaking':
      await user.click(screen.getByRole('button', { name: 'Falar' }));
      await screen.findByText(/^Ouvi:/);
      break;
    case 'articleChoice':
      await user.click(screen.getByRole('radio', { name: new RegExp(`^\\d?${ex.article}$`) }));
      break;
    case 'findError':
      await user.click(screen.getAllByRole('radio')[ex.errorIndex]!);
      break;
    case 'match':
      for (const p of ex.pairs) {
        await user.click(within(screen.getByLabelText('Neerlandês')).getByRole('button', { name: p.nl }));
        await user.click(within(screen.getByLabelText('Português')).getByRole('button', { name: p.pt }));
      }
      break;
    case 'comprehension':
      for (const q of ex.questions) {
        const group = screen.getByRole('group', { name: q.prompt });
        await user.click(within(group).getByRole('radio', { name: new RegExp(`^${escape(q.options.find((o) => o.correct)!.text)}$`) }));
      }
      break;
    case 'listening':
      // jsdom não tem síntese de voz: o exercício oferece saltar sem penalização.
      await user.click(screen.getByRole('button', { name: /Saltar este exercício/ }));
      return 'skipped';
    case 'shortWriting':
      // Escrita livre: confirma-se com Enter.
      await user.type(screen.getByRole('textbox'), first(ex.referenceAnswers));
      await user.keyboard('{Enter}');
      break;
  }
  // Nada é corrigido antes de carregar em «Verificar» (a escrita livre verifica-se com Enter).
  if (ex.type !== 'shortWriting') {
    expect(screen.queryByRole('status')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Verificar' }));
  }
  return 'answered';
}

function escape(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function clickTokens(user: ReturnType<typeof userEvent.setup>, sentence: string) {
  const available = screen.getAllByRole('button', { name: /^Acrescentar / });
  const norm = (s: string) => s.toLowerCase().replace(/[.,!?;:…«»"“”()¿¡]/g, '');
  for (const word of sentence.split(' ').filter((w) => norm(w))) {
    const btn = available.find((b) => !b.hasAttribute('disabled') && norm(b.textContent ?? '') === norm(word) && !(b as HTMLButtonElement).dataset.used);
    if (!btn) throw new Error(`Peça não encontrada: ${word}`);
    (btn as HTMLButtonElement).dataset.used = '1';
    await user.click(btn);
  }
}

describe('lição completa', () => {
  it('responde a todos os exercícios, guarda o progresso e desbloqueia a lição seguinte', async () => {
    const user = userEvent.setup();
    const lesson = lessonOf(realFiles(), 's1-u01-l001');
    await go('#/licao/s1-u01-l001');
    render(<App />);
    // Sem ecrã de apresentação: entra-se logo no primeiro exercício.
    expect(await screen.findByRole('heading', { name: lesson.exercises[0]!.instruction })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Objetivos' })).toBeNull();

    for (const ex of lesson.exercises) {
      await screen.findByRole('heading', { name: ex.instruction });
      const r = await answerCorrectly(user, ex);
      if (r === 'skipped') continue;
      const status = await screen.findByRole('status');
      expect(status.textContent, `${ex.id} (${ex.type})`).not.toMatch(/Ainda não|Não é bem|incorreta/);
      await user.click(screen.getByRole('button', { name: 'Continuar' }));
    }

    expect(await screen.findByText('Lição concluída!')).toBeTruthy();
    expect(await screen.findByText('100%', {}, { timeout: 3000 })).toBeTruthy(); // o número sobe até 100%
    await waitFor(async () => expect((await repo.getCompletedLessonIds()).has('s1-u01-l001')).toBe(true));
    expect((await repo.getProfile()).totalXp).toBeGreaterThan(0);
    expect((await repo.getAllReviews()).length).toBe(lesson.newVocabulary.length);
    expect(await screen.findByRole('link', { name: /Próxima lição/ })).toBeTruthy();
  }, 60_000);

  // Amostra: a primeira lição de cada unidade (todas as lições são verificadas sem interface em content-answers.test.ts),
  // mais duas lições de revisão geradas (ordenar palavras e construir frases passam pela interface real).
  const generatedSample = realFiles()
    .flatMap((f) => f.lessons.filter((l) => (l.provenance.generator ?? '').includes('review_gen')))
    .filter((l) => l.exercises.some((e) => e.type === 'wordOrder'))
    .map((l) => l.id);
  it.each([
    ...realFiles().map((f) => f.lessons.find((l) => l.status === 'published')?.id).filter((x): x is string => !!x).slice(0, 25),
    ...[generatedSample[0], generatedSample.at(-1)].filter((x): x is string => !!x),
  ])(
    'a resposta de referência de cada exercício é aceite pela interface: %s',
    async (id) => {
      const user = userEvent.setup();
      const lesson = lessonOf(realFiles(), id);
      await repo.saveSettings({ ...(await repo.getSettings()), freeNavigation: true });
      await go(`#/licao/${id}`);
      render(<App />);
        for (const ex of lesson.exercises) {
        await screen.findByRole('heading', { name: ex.instruction });
        if ((await answerCorrectly(user, ex)) === 'skipped') continue;
        expect((await screen.findByRole('status')).textContent, `${ex.id} (${ex.type})`).not.toMatch(/Ainda não|Não é bem|incorreta/);
        await user.click(screen.getByRole('button', { name: 'Continuar' }));
      }
      expect(await screen.findByText('Lição concluída!')).toBeTruthy();
    },
    60_000,
  );

  it('uma resposta errada mostra a correção e repete o exercício no fim', async () => {
    const user = userEvent.setup();
    await go('#/licao/s1-u01-l001');
    render(<App />);
    await screen.findByRole('button', { name: 'Verificar' });
    await user.click(screen.getByRole('radio', { name: /doei/ }));
    await user.click(screen.getByRole('button', { name: 'Verificar' }));
    const fb = await screen.findByRole('status');
    expect(fb.textContent).toMatch(/hoi/);
    expect(fb.textContent).toMatch(/despedida/); // feedback específico da opção
    await user.click(screen.getByRole('button', { name: 'Continuar' }));
    expect(await screen.findByRole('heading', { name: 'Traduza para português.' })).toBeTruthy();
  });
});

describe('«Não me lembro»', () => {
  it('mostra a resposta, deixa responder e repete o exercício no fim', async () => {
    const user = userEvent.setup();
    const lesson = lessonOf(realFiles(), 's1-u01-l001');
    const first = lesson.exercises[0]!;
    if (first.type !== 'multipleChoice') throw new Error('o teste espera escolha múltipla no 1.º exercício');
    const correct = first.options.find((o) => o.correct)!;
    await go('#/licao/s1-u01-l001');
    render(<App />);
    await screen.findByRole('button', { name: 'Verificar' });
    await user.click(screen.getByRole('button', { name: 'Não me lembro' }));
    // A resposta aparece antes de responder, e o botão desaparece.
    expect((await screen.findByText('Resposta certa:')).parentElement!.textContent).toContain(correct.text);
    expect(screen.queryByRole('button', { name: 'Não me lembro' })).toBeNull();
    // O aluno responde com a resposta que acabou de ver.
    await user.click(screen.getByRole('radio', { name: new RegExp(correct.text) }));
    await user.click(screen.getByRole('button', { name: 'Verificar' }));
    expect((await screen.findByRole('status')).textContent).toMatch(/volta a aparecer no fim/);
    await user.click(screen.getByRole('button', { name: 'Continuar' }));
    // O botão volta a estar disponível no exercício seguinte.
    expect(await screen.findByRole('button', { name: 'Não me lembro' })).toBeTruthy();
  });
});

describe('botão «Verificar»', () => {
  it('fica desativado sem resposta e só corrige quando se carrega nele', async () => {
    const user = userEvent.setup();
    await go('#/licao/s1-u01-l001');
    render(<App />);
    await screen.findByRole('button', { name: 'Verificar' });
    const btn = screen.getByRole('button', { name: 'Verificar' });
    expect((btn as HTMLButtonElement).disabled).toBe(true);
    await user.click(screen.getByRole('radio', { name: /hoi/ }));
    expect(screen.queryByRole('status')).toBeNull(); // escolher não corrige
    expect((btn as HTMLButtonElement).disabled).toBe(false);
    await user.click(btn);
    expect((await screen.findByRole('status')).textContent).toMatch(/Certo|Muito bem|Exatamente|Correto/);
  });

  it('texto escrito verifica-se com Enter, mesmo quando está certo', async () => {
    const user = userEvent.setup();
    const lesson = lessonOf(realFiles(), 's1-u01-l001');
    const idx = lesson.exercises.findIndex((e) => e.type === 'translate' && !e.wordBank);
    const ex = lesson.exercises[idx]!;
    if (ex.type !== 'translate') throw new Error('o teste espera uma tradução escrita');
    await go('#/licao/s1-u01-l001');
    render(<App />);
    await screen.findByRole('button', { name: 'Verificar' });
    for (const e of lesson.exercises.slice(0, idx)) {
      await screen.findByRole('heading', { name: e.instruction });
      await answerCorrectly(user, e);
      await user.click(await screen.findByRole('button', { name: 'Continuar' }));
    }
    await screen.findByRole('heading', { name: ex.instruction });
    // A tradução começa com peças; o aluno pode escolher escrever.
    await user.click(screen.getByRole('button', { name: 'Usar o teclado' }));
    await user.type(screen.getByRole('textbox'), expandAnswerPattern(ex.answers[0]!)[0]!);
    await new Promise((r) => setTimeout(r, 700));
    expect(screen.queryByRole('status')).toBeNull(); // certo, mas não avança sozinho
    await user.keyboard('{Enter}');
    expect((await screen.findByRole('status')).textContent).toMatch(/Certo|Muito bem|Exatamente|Correto/);
  }, 30_000);
});

describe('traduções com peças', () => {
  it('a tradução mostra peças (resposta + palavras a mais) e aceita a resposta construída', async () => {
    const user = userEvent.setup();
    const lesson = lessonOf(realFiles(), 's1-u01-l001');
    const idx = lesson.exercises.findIndex((e) => e.type === 'translate' && !e.wordBank);
    const ex = lesson.exercises[idx]!;
    if (ex.type !== 'translate') throw new Error('o teste espera uma tradução');
    await go('#/licao/s1-u01-l001');
    render(<App />);
    await screen.findByRole('button', { name: 'Verificar' });
    for (const e of lesson.exercises.slice(0, idx)) {
      await screen.findByRole('heading', { name: e.instruction });
      await answerCorrectly(user, e);
      await user.click(await screen.findByRole('button', { name: 'Continuar' }));
    }
    await screen.findByRole('heading', { name: ex.instruction });
    expect(screen.queryByRole('textbox')).toBeNull();
    const answerWords = expandAnswerPattern(ex.answers[0]!)[0]!.split(' ').length;
    expect(screen.getAllByRole('button', { name: /^Acrescentar / }).length).toBeGreaterThan(answerWords);
    expect(screen.getByRole('button', { name: 'Verificar' })).toHaveProperty('disabled', true);
    await clickTokens(user, expandAnswerPattern(ex.answers[0]!)[0]!);
    await user.click(screen.getByRole('button', { name: 'Verificar' }));
    expect((await screen.findByRole('status')).textContent).toMatch(/Certo|Muito bem|Exatamente|Correto/);
  }, 30_000);
});

describe('feedback e palavras clicáveis', () => {
  it('ao acertar não mostra a explicação; ao errar mostra a resposta, o significado e a explicação', async () => {
    const user = userEvent.setup();
    const lesson = lessonOf(realFiles(), 's1-u01-l001');
    const [ex1, ex2] = lesson.exercises as [Exercise, Exercise];
    await go('#/licao/s1-u01-l001');
    render(<App />);
    await screen.findByRole('button', { name: 'Verificar' });
    await user.click(screen.getByRole('radio', { name: /hoi/ }));
    await user.click(screen.getByRole('button', { name: 'Verificar' }));
    const ok = await screen.findByRole('status');
    expect(ok.textContent).toMatch(/Certo|Muito bem|Exatamente|Correto/);
    expect(ok.textContent).not.toContain(ex1.explanation.slice(0, 20));
    await user.click(screen.getByRole('button', { name: 'Continuar' }));
    // 2.º exercício: errar de propósito.
    await screen.findByRole('heading', { name: ex2.instruction });
    await user.click(screen.getByRole('button', { name: 'Usar o teclado' }));
    await user.type(screen.getByRole('textbox'), 'xyz');
    await user.click(screen.getByRole('button', { name: 'Verificar' }));
    const bad = await screen.findByText('Resposta certa:');
    const panel = bad.closest('.feedback')!;
    expect(panel.textContent).toContain(ex2.explanation.slice(0, 20));
  }, 30_000);

  it('tocar numa palavra neerlandesa mostra a tradução', async () => {
    const user = userEvent.setup();
    const lesson = lessonOf(realFiles(), 's1-u01-l001');
    await go('#/licao/s1-u01-l001');
    render(<App />);
    await screen.findByRole('button', { name: 'Verificar' });
    await user.click(screen.getByRole('radio', { name: /hoi/ }));
    await user.click(screen.getByRole('button', { name: 'Verificar' }));
    await user.click(await screen.findByRole('button', { name: 'Continuar' }));
    await screen.findByRole('heading', { name: lesson.exercises[1]!.instruction });
    const word = await screen.findByRole('button', { name: 'Tradução de «tot»' }, { timeout: 5000 });
    await user.click(word);
    const card = document.querySelector('.gloss-card')!;
    expect(card.textContent).toMatch(/até/);
    // Só a tradução: sem a palavra repetida, sem estrela, sem botão de fechar.
    expect(card.textContent).not.toMatch(/tot|→|☆|×/);
    // Tocar noutro sítio fecha o balão.
    await user.click(document.body);
    expect(document.querySelector('.gloss-card')).toBeNull();
  }, 30_000);
});

describe('leitura em voz alta (microfone simulado)', () => {
  /** Reconhecedor falso: «ouve» exatamente a frase que está no ecrã. */
  class FakeRecognition {
    lang = ''; maxAlternatives = 1; interimResults = false; continuous = false;
    onresult: ((e: unknown) => void) | null = null; onerror: ((e: unknown) => void) | null = null; onend: (() => void) | null = null;
    start() {
      setTimeout(() => {
        const t = document.querySelector('.speak-target [lang="nl"]')?.textContent ?? '';
        this.onresult?.({ results: [[{ transcript: t }]] });
        this.onend?.();
      }, 0);
    }
    stop() {}
    abort() {}
  }
  beforeEach(() => { (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition = FakeRecognition; });
  afterEach(() => { delete (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition; });

  it('a lição inclui exercícios de voz; ler bem a frase dá «Certo»', async () => {
    const user = userEvent.setup();
    const lesson = lessonOf(realFiles(), 's1-u01-l001');
    await go('#/licao/s1-u01-l001');
    render(<App />);
    await screen.findByRole('button', { name: 'Verificar' });
    let spoke = 0;
    const queue = [...lesson.exercises];
    for (let i = 0; i < lesson.exercises.length + 2; i++) {
      const heading = await screen.findByRole('heading', { level: 1 });
      if (heading.textContent === 'Leia em voz alta.') {
        await user.click(screen.getByRole('button', { name: 'Falar' }));
        expect(await screen.findByText(/^Ouvi:/)).toBeTruthy();
        await user.click(screen.getByRole('button', { name: 'Verificar' }));
        expect((await screen.findByRole('status')).textContent).toMatch(/Certo|Muito bem|Exatamente|Correto/);
        spoke++;
      } else {
        const ex = queue.shift()!;
        if ((await answerCorrectly(user, ex)) === 'skipped') continue;
        await screen.findByRole('status');
      }
      await user.click(screen.getByRole('button', { name: 'Continuar' }));
    }
    expect(spoke).toBe(2);
    expect(await screen.findByText('Lição concluída!')).toBeTruthy();
  }, 60_000);
});

describe('sair de uma lição', () => {
  it('pede confirmação dentro da página e permite continuar ou sair', async () => {
    const user = userEvent.setup();
    await go('#/licao/s1-u01-l001');
    render(<App />);
    await screen.findByRole('button', { name: 'Verificar' });
    await user.click(screen.getByRole('button', { name: 'Sair' }));
    expect(screen.getByRole('alertdialog').textContent).toMatch(/não fica guardado/);
    await user.click(screen.getByRole('button', { name: 'Continuar' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Sair' }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Sair' }));
    await waitFor(() => expect(window.location.hash).toBe('#/')); // sair volta ao caminho de lições
  });
});

describe('revisão', () => {
  it('depois de uma lição, a revisão mostra as palavras e corre uma sessão', async () => {
    const user = userEvent.setup();
    const lesson = lessonOf(realFiles(), 's1-u01-l001');
    await repo.getProfile();
    await repo.recordLessonCompletion({
      lessonId: lesson.id, unitId: lesson.unitId, contentVersion: 1, difficulty: 1, xp: 10,
      startedAt: Date.now() - 60 * 60_000, endedAt: Date.now() - 30 * 60_000,
      newVocabIds: lesson.newVocabulary.map((v) => v.id),
      answers: [{ exerciseId: lesson.exercises[0]!.id, exerciseType: 'multipleChoice', verdict: 'incorrect', answer: 'doei', vocabRefs: ['v-hoi'] }],
    });
    await go('#/revisao');
    render(<App />);
    expect(await screen.findByText('Para rever agora')).toBeTruthy();
    expect(screen.getByText(/Os meus erros/)).toBeTruthy();
    await user.click(screen.getByRole('link', { name: /Rever \d+ palavras/ }));
    expect(await screen.findByRole('button', { name: 'Não me lembro' })).toBeTruthy();
    expect(screen.getByRole('progressbar')).toBeTruthy();
  });
});

describe('estilo Duolingo (na interface)', () => {
  it('a lição mostra o nível e a «Palavra nova» tem três significados para escolher', async () => {
    await repo.saveSettings({ ...(await repo.getSettings()), introNewWords: true, duolingoStyle: true });
    await go('#/licao/s1-u01-l001');
    render(<App />);
    await screen.findByRole('button', { name: 'Verificar' }, { timeout: 5000 });
    expect(document.body.innerHTML).toContain('Nível 1/3');
    expect(screen.getByText(/Palavra nova/)).toBeTruthy();
    expect(screen.getAllByRole('radio')).toHaveLength(3);
  }, 30_000);
});
