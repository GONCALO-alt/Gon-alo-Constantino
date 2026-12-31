/**
 * Forma de aprender parecida com a do Duolingo:
 * - a maior parte dos exercícios é traduzir frases inteiras tocando em peças (nos dois sentidos);
 * - cada lição normal tem vários níveis: o círculo só fica completo depois de os fazer todos,
 *   e cada nível pede mais produção (escrever em neerlandês) do que o anterior.
 * As frases vêm da própria lição (ouvir, ordenar, completar, traduzir), por isso só usam palavras já ensinadas.
 * Funções puras e determinísticas (semente = ID da lição + nível).
 */
import type { Exercise, PublishedLesson } from '../domain/schemas.ts';
import { expandAnswerPattern, normalize } from './answers.ts';
import { isWordsPrepLesson } from './progression.ts';
import { seededRandom, shuffle } from './session.ts';

/** Número de níveis de uma lição normal. */
export const LESSON_LEVELS = 3;

/** Quantos níveis tem uma lição: as lições normais têm 3; práticas, histórias, desafios e mini-lições têm 1. */
export function lessonLevels(lesson: Pick<PublishedLesson, 'id' | 'title' | 'exercises'>): number {
  if (isWordsPrepLesson(lesson.id) || !/-l0\d\d$/.test(lesson.id)) return 1;
  if (/^(Prática|Desafio|Revisão)/.test(lesson.title)) return 1;
  if (/hist[óo]ria|conto|relato/i.test(lesson.title) || lesson.exercises.some((e) => e.type === 'comprehension')) return 1;
  return LESSON_LEVELS;
}

export interface SentencePair { nl: string; pt: string; nlAnswers: string[]; ptAnswers: string[]; refs: string[] }

const first = (a: string) => expandAnswerPattern(a)[0] ?? a;
const wordCount = (s: string) => s.split(/\s+/).filter((w) => /\p{L}/u.test(w)).length;
/** Frase que se parte bem em peças: 2 a 10 palavras, sem notas, alternativas nem espaços em branco. */
const clean = (s: string | undefined): s is string => !!s && !/[()[\]/|…_—]/.test(s) && wordCount(s) >= 2 && wordCount(s) <= 10;

/** Pares de frases (neerlandês ↔ português) que a lição já usa. */
export function sentencePairs(exercises: readonly Exercise[]): SentencePair[] {
  const out: SentencePair[] = [];
  const seen = new Set<string>();
  const add = (nl: string | undefined, pt: string | undefined, refs: string[], nlAlt: string[] = [], ptAlt: string[] = []) => {
    if (!clean(nl) || !clean(pt)) return;
    const key = normalize(nl);
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ nl, pt, nlAnswers: [...new Set([nl, ...nlAlt])], ptAnswers: [...new Set([pt, ...ptAlt])], refs });
  };
  for (const ex of exercises) {
    if (ex.id.startsWith('intro-') || ex.id.startsWith('review-')) continue;
    switch (ex.type) {
      case 'translate':
        if (ex.direction === 'nl-pt') add(ex.prompt, first(ex.answers[0]!), ex.vocabRefs, [], ex.answers);
        else add(first(ex.answers[0]!), ex.prompt, ex.vocabRefs, ex.answers);
        break;
      case 'listening': add(ex.audioText, ex.translation, ex.vocabRefs, ex.answers); break;
      case 'wordOrder': add(ex.tokens.join(' '), ex.translation, ex.vocabRefs, ex.alternatives); break;
      case 'buildSentence': add(first(ex.answers[0]!), ex.prompt, ex.vocabRefs, ex.answers); break;
      case 'fillBlank':
        add(ex.sentence.replace('___', first(ex.answers[0]!)), ex.translation, ex.vocabRefs);
        break;
      default: break;
    }
  }
  return out;
}

function translateFrom(p: SentencePair, toNl: boolean, id: string): Exercise {
  return toNl
    ? { id, type: 'translate', direction: 'pt-nl', instruction: 'Escreva esta frase em neerlandês.', prompt: p.pt, answers: p.nlAnswers, vocabRefs: p.refs, explanation: `${p.pt} = ${p.nl}` }
    : { id, type: 'translate', direction: 'nl-pt', instruction: 'Escreva esta frase em português.', prompt: p.nl, answers: p.ptAnswers, vocabRefs: p.refs, explanation: `${p.nl} = ${p.pt}` };
}

function seedOf(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
  return h;
}

/** Exercícios que podem dar lugar a uma frase com peças (escolha múltipla «o que significa…»). */
const replaceable = (ex: Exercise) => ex.type === 'multipleChoice' && !ex.id.startsWith('intro-') && !ex.id.startsWith('review-');

/**
 * Exercícios de uma lição no nível `level` (1 = primeira vez):
 * - nível 1: as perguntas de escolha múltipla passam a frases com peças (mais do neerlandês para português);
 * - nível 2: todas, com mais frases para escrever em neerlandês e outra ordem;
 * - nível 3: quase tudo em neerlandês (produção) e mais duas frases no fim.
 */
export function duoExercises(lessonId: string, exercises: readonly Exercise[], level = 1): Exercise[] {
  const pairs = sentencePairs(exercises);
  if (!pairs.length) return [...exercises];
  const rnd = seededRandom(seedOf(`${lessonId}#${level}`));
  const order = level === 1 ? pairs : shuffle(pairs, rnd);
  // Frases que a lição já pede para traduzir nesse sentido não se repetem.
  const existing = new Set(exercises.filter((e) => e.type === 'translate').map((e) => `${e.direction}|${normalize(e.direction === 'nl-pt' ? e.prompt : first(e.answers[0]!))}`));
  const toNlShare = level === 1 ? 0.4 : level === 2 ? 0.65 : 0.9;
  let n = 0;
  let k = 0;
  const next = (): Exercise | null => {
    while (k < order.length) {
      const p = order[k++]!;
      const toNl = ((n * 7919 + level) % 100) / 100 < toNlShare;
      const dir = toNl ? 'pt-nl' : 'nl-pt';
      const alt = toNl ? 'nl-pt' : 'pt-nl';
      const pick = !existing.has(`${dir}|${normalize(p.nl)}`) ? toNl : !existing.has(`${alt}|${normalize(p.nl)}`) ? !toNl : null;
      if (pick === null) continue;
      existing.add(`${pick ? 'pt-nl' : 'nl-pt'}|${normalize(p.nl)}`);
      return translateFrom(p, pick, `duo${level}-${n++}`);
    }
    return null;
  };
  const mcCount = exercises.filter(replaceable).length;
  const budget = mcCount;
  let used = 0;
  let out: Exercise[] = exercises.map((ex) => {
    if (!replaceable(ex) || used >= budget) return ex;
    const t = next();
    if (!t) return ex;
    used++;
    return t;
  });
  if (level >= 2) {
    // Outra ordem (o primeiro exercício fica: costuma apresentar o tema).
    const [head, ...rest] = out;
    out = head ? [head, ...shuffle(rest, rnd)] : out;
  }
  if (level >= 3) {
    // As frases já em neerlandês → português passam a português → neerlandês; e mais duas no fim.
    out = out.map((ex) => {
      if (ex.type !== 'translate' || ex.direction !== 'nl-pt' || ex.id.startsWith('intro-')) return ex;
      const p = pairs.find((q) => normalize(q.nl) === normalize(ex.prompt));
      if (!p || existing.has(`pt-nl|${normalize(p.nl)}`)) return ex;
      existing.add(`pt-nl|${normalize(p.nl)}`);
      return translateFrom(p, true, `${ex.id}-nl`);
    });
    for (let i = 0; i < 2; i++) { const t = next(); if (t) out.push(t); }
  }
  return out;
}
