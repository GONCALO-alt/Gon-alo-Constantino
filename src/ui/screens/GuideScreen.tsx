/**
 * Guia da unidade: frases-chave, palavras e dicas de gramática da unidade, para ler
 * antes ou depois das lições (com áudio). Tudo vem das próprias lições da unidade.
 */
import { useEffect, useMemo, useState } from 'react';
import type { GrammarNote, PublishedLesson, VocabularyItem } from '../../domain/schemas.ts';
import { contentRepo } from '../../data/contentRepo.ts';
import { approxPronunciation } from '../../engine/teach.ts';
import { useAppData } from '../AppState.tsx';
import { EmptyState, Icon, RichText, SpeakButton } from '../components/common.tsx';
import { href } from '../router.ts';
import { kindOf } from './HomeScreen.tsx';

export interface UnitGuide {
  phrases: { nl: string; pt: string }[];
  words: VocabularyItem[];
  tips: GrammarNote[];
}

const key = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Junta o material da unidade: frases das lições escritas, palavras novas e notas de gramática (sem repetições). */
export function buildUnitGuide(lessons: readonly PublishedLesson[]): UnitGuide {
  const seen = new Set<string>();
  const phrases: UnitGuide['phrases'] = [];
  const written = lessons.filter((l) => kindOf(l) === 'lesson' || kindOf(l) === 'story');
  for (const l of written.length ? written : lessons) {
    for (const e of [...l.examples, ...l.grammar.flatMap((g) => g.examples)]) {
      const k = key(e.nl);
      // Frases-chave: frases inteiras (pelo menos duas palavras), sem repetir.
      if (!k || seen.has(k) || e.nl.trim().split(/\s+/).length < 2) continue;
      seen.add(k);
      phrases.push({ nl: e.nl, pt: e.pt });
    }
  }
  const words = lessons.flatMap((l) => l.newVocabulary);
  const tipIds = new Set<string>();
  const tips = lessons.flatMap((l) => l.grammar).filter((g) => (tipIds.has(g.id) ? false : (tipIds.add(g.id), true)));
  return { phrases: phrases.slice(0, 12), words, tips };
}

export function GuideScreen({ unitId }: { unitId: string }) {
  const { index, settings, completed } = useAppData();
  const found = useMemo(() => {
    for (const s of index.sections) for (const u of s.units) if (u.id === unitId) return { s, u };
    return null;
  }, [index, unitId]);
  const [lessons, setLessons] = useState<PublishedLesson[] | null>(null);
  useEffect(() => {
    if (!found) return;
    let alive = true;
    contentRepo.loadLessons(found.u.lessonIds).then((ls) => { if (alive) setLessons(ls); }, () => { if (alive) setLessons([]); });
    return () => { alive = false; };
  }, [found]);
  const guide = useMemo(() => (lessons ? buildUnitGuide(lessons) : null), [lessons]);

  if (!found) return <div className="page"><EmptyState title="Unidade não encontrada."><a className="btn btn-primary" href={href.home()}>Voltar ao início</a></EmptyState></div>;
  const { s, u } = found;
  const speak = (t: string) => settings.audioEnabled && <SpeakButton text={t} rate={settings.speechRate} />;
  const started = u.lessonIds.some((id) => completed.has(id));

  return (
    <div className="page guide">
      <a className="link-btn" href={href.home()}>← Voltar ao percurso</a>
      <header className={`unit-banner banner-s${s.order} guide-banner`}>
        <div className="unit-banner-text">
          <p className="unit-banner-eyebrow">Guia · Secção {s.order}, unidade {u.order}</p>
          <h1 className="unit-banner-title">{u.title}</h1>
        </div>
        <Icon name="book" size={30} />
      </header>
      {!guide ? <p className="loading" aria-busy="true">A carregar o guia…</p> : (
        <>
          {guide.phrases.length > 0 && (
            <section className="guide-section">
              <h2>Frases-chave</h2>
              <ul className="guide-phrases">
                {guide.phrases.map((p, i) => (
                  <li key={i}>{speak(p.nl)}<div><p lang="nl"><strong>{p.nl}</strong></p><p className="muted">{p.pt}</p></div></li>
                ))}
              </ul>
            </section>
          )}
          {guide.words.length > 0 && (
            <section className="guide-section">
              <h2>Palavras da unidade</h2>
              <ul className="guide-words">
                {guide.words.map((w) => {
                  const head = w.article ? `${w.article} ${w.nl}` : w.nl;
                  return (
                    <li key={w.id}>{speak(head)}<div><p><strong lang="nl">{head}</strong> <span className="help-pron">[{approxPronunciation(w.nl)}]</span></p><p className="muted">{w.pt.slice(0, 3).join(', ')}</p></div></li>
                  );
                })}
              </ul>
            </section>
          )}
          {guide.tips.length > 0 && (
            <section className="guide-section">
              <h2>Dicas</h2>
              {guide.tips.map((g) => (
                <details key={g.id} className="help-grammar">
                  <summary>{g.title}</summary>
                  <p><RichText text={g.body} /></p>
                  {g.examples.length > 0 && <ul className="examples">{g.examples.map((x, i) => <li key={i}>{speak(x.nl)}<span lang="nl">{x.nl}</span> <span className="muted">— {x.pt}</span></li>)}</ul>}
                  {g.contrastWithPt && <p className="contrast"><strong>Comparação com o português:</strong> {g.contrastWithPt}</p>}
                </details>
              ))}
            </section>
          )}
          {!guide.phrases.length && !guide.words.length && !guide.tips.length && <p className="muted">Esta unidade é de prática: revê o que aprendeu nas unidades anteriores.</p>}
          {started && <a className="btn btn-go btn-wide" href={href.unitReview(u.id)}>Rever esta unidade</a>}
        </>
      )}
    </div>
  );
}
