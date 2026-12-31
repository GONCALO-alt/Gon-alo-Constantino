import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Achievement, DailyStat, ExerciseAttempt, ReviewSchedule, StudySession } from '../../domain/progress.ts';
import {
  ACHIEVEMENTS, deleteAllData, exportAllData, getAchievements, getAllReviews, getDailyStats, getRecentAttempts, getSessions, importAllData, saveProfile,
} from '../../data/progressRepo.ts';
import { contentRepo } from '../../data/contentRepo.ts';
import { currentStreak, lastNDays, localDate, longestStreak, orderedUnits } from '../../engine/progression.ts';
import { isMastered } from '../../engine/srs.ts';
import { hasDutchVoice, loadVoices, speak } from '../../services/speech.ts';
import { configureSounds, playSound } from '../../services/sounds.ts';
import { canRecognizeSpeech } from '../../services/speechRecognition.ts';
import { canPromptInstall, getOfflineState, isIOS, isStandalone, promptInstall, subscribeOffline } from '../../services/offline.ts';
import { APP_CONFIG } from '../../config/app.ts';
import { disableReminders, enableReminders, localTestNotification, pushSupport, testReminder, type PushSupport } from '../../services/push.ts';
import { useAppData } from '../AppState.tsx';
import { Card, formatMinutes, Icon } from '../components/common.tsx';
import { href } from '../router.ts';
import { exerciseTypeLabel } from './ReviewScreens.tsx';

// ---------------------------------------------------------------------------
// Perfil
// ---------------------------------------------------------------------------
export function ProfileScreen() {
  const app = useAppData();
  const { profile, completed } = app;
  const [achievements, setAchievements] = useState<Achievement[]>([]);
  const [reviews, setReviews] = useState<ReviewSchedule[]>([]);
  const [name, setName] = useState(profile.displayName);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    void getAchievements().then(setAchievements);
    void getAllReviews().then(setReviews);
  }, [profile.totalXp]);
  const today = localDate();
  const unlocked = new Map(achievements.map((a) => [a.id, a]));
  const unitsDone = app.countUnits(completed);
  const published = orderedUnits(app.index).reduce((n, u) => n + u.lessonIds.length, 0);

  return (
    <div className="page">
      <h1>Perfil</h1>
      <Card>
        <form className="row" onSubmit={async (e) => {
          e.preventDefault();
          await saveProfile({ ...profile, displayName: name.trim().slice(0, 40) });
          setSaved(true);
          await app.refresh();
        }}>
          <label className="field grow">
            <span>Como quer ser tratado/a? (opcional)</span>
            <input className="text-input" value={name} maxLength={40} onChange={(e) => { setName(e.target.value); setSaved(false); }} placeholder="O seu nome" />
          </label>
          <button className="btn btn-secondary" type="submit">Guardar</button>
          {saved && <span className="small ok-text" role="status">Guardado.</span>}
        </form>
        <p className="muted small">O nome fica apenas neste dispositivo.</p>
      </Card>
      <dl className="stat-grid">
        <div><dt>XP total</dt><dd>{profile.totalXp}</dd></div>
        <div><dt>Lições concluídas</dt><dd>{completed.size}<span className="muted small"> / {published}</span></dd></div>
        <div><dt>Unidades concluídas</dt><dd>{unitsDone}</dd></div>
        <div><dt>Tempo de estudo</dt><dd>{formatMinutes(profile.totalStudySeconds)}</dd></div>
        <div><dt>Palavras praticadas</dt><dd>{reviews.length}</dd></div>
        <div><dt>Palavras consolidadas</dt><dd>{reviews.filter(isMastered).length}</dd></div>
        <div><dt>Sequência atual</dt><dd>{currentStreak(profile.studyDays, today)} d</dd></div>
        <div><dt>Melhor sequência</dt><dd>{longestStreak(profile.studyDays)} d</dd></div>
        <div><dt>Dias com estudo</dt><dd>{profile.studyDays.length}</dd></div>
      </dl>
      <Card>
        <h2>Conquistas</h2>
        <ul className="achievements">
          {ACHIEVEMENTS.map((a) => {
            const u = unlocked.get(a.id);
            return (
              <li key={a.id} className={u ? 'unlocked' : 'locked'}>
                <span className="ach-icon" aria-hidden="true">{u ? a.icon : '·'}</span>
                <span><strong>{a.title}</strong><span className="muted small block">{a.description}</span>
                  {u && <span className="small ok-text block">Desbloqueada em {new Date(u.unlockedAt).toLocaleDateString('pt-PT')}</span>}</span>
              </li>
            );
          })}
        </ul>
      </Card>
      <div className="row">
        <a className="btn btn-secondary" href={href.stats()}><Icon name="chart" size={18} /> Estatísticas</a>
        <a className="btn btn-secondary" href={href.settings()}><Icon name="settings" size={18} /> Definições</a>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Estatísticas
// ---------------------------------------------------------------------------
export function StatsScreen() {
  const app = useAppData();
  const [daily, setDaily] = useState<DailyStat[] | null>(null);
  const [attempts, setAttempts] = useState<ExerciseAttempt[]>([]);
  const [sessions, setSessions] = useState<StudySession[]>([]);
  const today = localDate();
  useEffect(() => {
    void getDailyStats().then(setDaily);
    void getRecentAttempts(lastNDays(today, 90)[0]!).then(setAttempts);
    void getSessions(20).then(setSessions);
  }, [today]);
  if (!daily) return <div className="page"><p className="loading" aria-busy="true">A carregar…</p></div>;

  const byDate = new Map(daily.map((d) => [d.date, d]));
  const days = lastNDays(today, 7);
  const maxXp = Math.max(app.settings.dailyGoalXp, ...days.map((d) => byDate.get(d)?.xp ?? 0));
  const total = daily.reduce((a, d) => ({ answers: a.answers + d.answers, correct: a.correct + d.correctAnswers }), { answers: 0, correct: 0 });

  const byType = groupAccuracy(attempts, (a) => a.exerciseType);
  const unitTitle = new Map(orderedUnits(app.index).map((u) => [u.id, u.title]));
  const byTopic = groupAccuracy(attempts.filter((a) => a.topic), (a) => a.topic!).filter((t) => t.n >= 5);
  const strong = [...byTopic].sort((a, b) => b.acc - a.acc).slice(0, 3);
  const weak = [...byTopic].filter((t) => t.acc < 0.8).sort((a, b) => a.acc - b.acc).slice(0, 3);
  const weekday = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString('pt-PT', { weekday: 'short' });

  return (
    <div className="page">
      <h1>Estatísticas</h1>
      <p className="muted small">Estes números descrevem a sua prática nesta aplicação. Não são uma avaliação certificada de competência.</p>
      <Card>
        <h2>Últimos 7 dias</h2>
        <div className="bars" role="img" aria-label={`XP por dia: ${days.map((d) => `${weekday(d)} ${byDate.get(d)?.xp ?? 0}`).join(', ')}`}>
          {days.map((d) => {
            const xp = byDate.get(d)?.xp ?? 0;
            return (
              <div key={d} className="bar-col">
                <span className="bar-val">{xp || ''}</span>
                <div className={`bar ${xp >= app.settings.dailyGoalXp ? 'goal' : ''}`} style={{ height: `${Math.round((xp / maxXp) * 100)}%` }} />
                <span className="bar-label">{weekday(d)}</span>
              </div>
            );
          })}
        </div>
        <p className="muted small">Linha de objetivo: {app.settings.dailyGoalXp} XP/dia. Barras escuras = objetivo cumprido.</p>
      </Card>
      <dl className="stat-grid">
        <div><dt>Precisão global</dt><dd>{total.answers ? Math.round((total.correct / total.answers) * 100) : 0}%</dd></div>
        <div><dt>Respostas</dt><dd>{total.answers}</dd></div>
        <div><dt>Dias com estudo</dt><dd>{app.profile.studyDays.length}</dd></div>
      </dl>
      <div className="two-col">
        <Card>
          <h2>Temas fortes</h2>
          {strong.length ? <ul>{strong.map((t) => <li key={t.key}>{unitTitle.get(t.key) ?? t.key} — {Math.round(t.acc * 100)}%</li>)}</ul> : <p className="muted small">Precisa de mais respostas para calcular.</p>}
        </Card>
        <Card>
          <h2>Temas a rever</h2>
          {weak.length ? <ul>{weak.map((t) => <li key={t.key}>{unitTitle.get(t.key) ?? t.key} — {Math.round(t.acc * 100)}%</li>)}</ul> : <p className="muted small">Nenhum tema abaixo de 80% (com dados suficientes).</p>}
        </Card>
      </div>
      <Card>
        <h2>Precisão por tipo de exercício (90 dias)</h2>
        {byType.length ? (
          <table className="table">
            <thead><tr><th scope="col">Tipo</th><th scope="col">Respostas</th><th scope="col">Precisão</th></tr></thead>
            <tbody>{byType.map((t) => <tr key={t.key}><td>{exerciseTypeLabel(t.key)}</td><td>{t.n}</td><td>{Math.round(t.acc * 100)}%</td></tr>)}</tbody>
          </table>
        ) : <p className="muted small">Ainda sem dados.</p>}
      </Card>
      <Card>
        <h2>Histórico de sessões</h2>
        {sessions.length ? (
          <ul className="session-list">
            {sessions.map((s) => (
              <li key={s.id}>
                <span>{new Date(s.startedAt).toLocaleString('pt-PT', { dateStyle: 'short', timeStyle: 'short' })}</span>
                <span>{s.kind === 'lesson' ? `Lição ${s.lessonId}` : 'Revisão'}</span>
                <span>+{s.xp} XP · {Math.round(s.accuracy * 100)}%</span>
              </li>
            ))}
          </ul>
        ) : <p className="muted small">Ainda sem sessões.</p>}
      </Card>
    </div>
  );
}

function groupAccuracy<T extends { correct: boolean }>(xs: T[], key: (x: T) => string) {
  const m = new Map<string, { n: number; c: number }>();
  for (const x of xs) {
    const k = key(x);
    const v = m.get(k) ?? { n: 0, c: 0 };
    v.n++;
    if (x.correct) v.c++;
    m.set(k, v);
  }
  return [...m].map(([k, v]) => ({ key: k, n: v.n, acc: v.c / v.n })).sort((a, b) => b.n - a.n);
}

// ---------------------------------------------------------------------------
// Definições
// ---------------------------------------------------------------------------
export function SettingsScreen() {
  const app = useAppData();
  const s = app.settings;
  const [voiceOk, setVoiceOk] = useState<boolean | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [confirmText, setConfirmText] = useState('');
  useEffect(() => { void loadVoices().then(() => setVoiceOk(hasDutchVoice())); }, []);

  const download = async () => {
    const data = await exportAllData();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `dutchpath-copia-${localDate()}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    setMsg('Cópia de segurança descarregada.');
  };

  return (
    <div className="page settings">
      <h1>Definições</h1>
      {msg && <p className="notice" role="status">{msg}</p>}

      <Card>
        <h2>Aprendizagem</h2>
        <label className="field">
          <span>Idioma da interface</span>
          <select className="text-input" value={s.interfaceLanguage} disabled><option value="pt-PT">Português (Portugal)</option></select>
        </label>
        <fieldset className="field">
          <legend>Objetivo diário</legend>
          <div className="row wrap">
            {[10, 20, 30, 50].map((g) => (
              <button key={g} type="button" className={`chip ${s.dailyGoalXp === g ? 'selected' : ''}`} aria-pressed={s.dailyGoalXp === g}
                onClick={() => app.updateSettings({ dailyGoalXp: g })}>
                {g} XP <span className="muted small">{g === 10 ? 'leve' : g === 20 ? 'regular' : g === 30 ? 'sério' : 'intenso'}</span>
              </button>
            ))}
          </div>
        </fieldset>
        <Toggle label="Navegação livre" hint="Desbloqueia todas as unidades (útil se já tem conhecimentos)." checked={s.freeNavigation} onChange={(v) => app.updateSettings({ freeNavigation: v })} />
        <Toggle label="Tolerância a acentos" hint="Aceita respostas sem acentos, com um aviso." checked={s.lenientAccents} onChange={(v) => app.updateSettings({ lenientAccents: v })} />
        <Toggle label="Estilo Duolingo" hint="Mais frases para traduzir com peças, palavras novas com três significados para escolher, e cada lição com 3 níveis (cada nível com mais frases em neerlandês)." checked={s.duolingoStyle !== false} onChange={(v) => app.updateSettings({ duolingoStyle: v })} />
        <Toggle label="Traduzir cada palavra nova antes de a usar" hint="Antes de um exercício com uma palavra que ainda não conhece, aparece «Traduza para português.» com essa palavra: toque nela para ver o significado." checked={s.introNewWords !== false} onChange={(v) => app.updateSettings({ introNewWords: v })} />
        <Toggle label="Reduzir animações" checked={s.reducedMotion} onChange={(v) => app.updateSettings({ reducedMotion: v })} />
        <Toggle label="Decoração das épocas festivas" hint="Halloween (outubro), Natal (novembro a 6 de janeiro), Carnaval e Páscoa: cores, enfeites e a mascote mascarada." checked={s.seasonalThemes} onChange={(v) => app.updateSettings({ seasonalThemes: v })} />
      </Card>

      <OfflineCard />

      <Card>
        <h2>Áudio</h2>
        <Toggle label="Pronúncia e exercícios de áudio" checked={s.audioEnabled} onChange={(v) => app.updateSettings({ audioEnabled: v })} />
        <Toggle label="Exercícios de pronúncia (microfone)" hint={canRecognizeSpeech()
          ? 'Em cada lição, lê uma palavra e uma frase em voz alta e a app diz se percebeu. Usa o reconhecimento de voz do navegador (no Chrome, o áudio é processado pela Google).'
          : 'Este navegador não tem reconhecimento de voz; experimente o Chrome ou o Safari.'}
          checked={s.speakingExercises} onChange={(v) => app.updateSettings({ speakingExercises: v })} />
        <Toggle label="Ler a resposta certa em voz alta" hint="Depois de cada exercício, ouve a frase certa em neerlandês." checked={s.speakAnswers} disabled={!s.audioEnabled} onChange={(v) => app.updateSettings({ speakAnswers: v })} />
        <Toggle label="Efeitos sonoros" hint="Sons para resposta certa, errada, respostas seguidas e fim de lição. No telemóvel, também uma vibração curta." checked={s.soundEffects} onChange={(v) => { app.updateSettings({ soundEffects: v }); if (v) { configureSounds({ enabled: true, volume: s.soundVolume }); playSound('correct'); } }} />
        {s.soundEffects && (
          <>
            <label className="field">
              <span>Volume dos efeitos: {Math.round(s.soundVolume * 100)}%</span>
              <input type="range" min={0.1} max={1} step={0.1} value={s.soundVolume}
                onChange={(e) => { const v = Number(e.target.value); app.updateSettings({ soundVolume: v }); configureSounds({ enabled: true, volume: v }); }}
                onPointerUp={() => playSound('correct')} />
            </label>
            <div className="row wrap" role="group" aria-label="Ouvir os efeitos sonoros">
              {([['correct', 'Certo'], ['incorrect', 'Errado'], ['streak5', 'Sequência'], ['lessonComplete', 'Fim de lição'], ['lessonPerfect', 'Lição perfeita']] as const).map(([name, label]) => (
                <button key={name} type="button" className="chip" onClick={() => playSound(name)}><Icon name="sound" size={16} /> {label}</button>
              ))}
            </div>
          </>
        )}
        <label className="field">
          <span>Velocidade da voz: {s.speechRate.toFixed(2)}×</span>
          <input type="range" min={0.5} max={1.2} step={0.05} value={s.speechRate} onChange={(e) => app.updateSettings({ speechRate: Number(e.target.value) })} />
        </label>
        <button type="button" className="btn btn-secondary" onClick={() => speak('Goedemorgen! Hoe gaat het?', s.speechRate)}><Icon name="sound" size={18} /> Testar voz</button>
        <p className="muted small">
          {voiceOk === null ? 'A verificar vozes…' : voiceOk
            ? 'Foi encontrada uma voz neerlandesa neste dispositivo.'
            : 'Não foi encontrada uma voz neerlandesa. Pode instalá-la nas definições de voz/acessibilidade do sistema; até lá a pronúncia pode não ser fiel.'}
        </p>
      </Card>

      <Reminders />

      <Card>
        <h2>Privacidade e dados</h2>
        <p className="small">Todo o progresso fica guardado <strong>apenas neste navegador</strong> (IndexedDB). Não há conta, nem envio de dados pessoais para servidores. Se ligar os lembretes, a sua conta Cloudflare guarda só a inscrição de notificações, a hora escolhida, o fuso horário e o dia em que estudou pela última vez.</p>
        <div className="row wrap">
          <button type="button" className="btn btn-secondary" onClick={download}>Exportar os meus dados</button>
          <label className="btn btn-secondary">
            Restaurar cópia…
            <input type="file" accept="application/json" className="visually-hidden" onChange={async (e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              try {
                await importAllData(JSON.parse(await f.text()));
                setMsg('Cópia restaurada.');
                await app.refresh();
              } catch (err) { setMsg(`Erro: ${(err as Error).message}`); }
            }} />
          </label>
        </div>
        <details className="danger-zone">
          <summary>Apagar todos os dados</summary>
          <p className="small">Isto apaga definitivamente o progresso, revisões, conquistas e definições deste navegador. Escreva <strong>APAGAR</strong> para confirmar.</p>
          <div className="row">
            <input className="text-input" value={confirmText} onChange={(e) => setConfirmText(e.target.value)} aria-label="Escreva APAGAR para confirmar" />
            <button type="button" className="btn btn-danger" disabled={confirmText !== 'APAGAR'} onClick={async () => {
              await deleteAllData();
              contentRepo.clear();
              setConfirmText('');
              setMsg('Todos os dados foram apagados.');
              await app.refresh();
            }}>Apagar</button>
          </div>
        </details>
      </Card>

      <Card>
        <h2>Sobre</h2>
        <p className="small">{APP_CONFIG.name} · conteúdo {app.index.contentHash} · estrutura v{app.index.structureVersion}</p>
        <p className="small muted">O conteúdo atual é uma amostra inicial redigida com apoio de IA e ainda não revista por um falante nativo. Os níveis QECR são indicativos.</p>
      </Card>
    </div>
  );
}

const UNSUPPORTED_TEXT = {
  file: 'Está a usar o ficheiro DutchPath.html: já funciona sem internet, mas não se instala como aplicação. Para instalar, abra a versão publicada (por exemplo no Netlify).',
  frame: 'Aberta dentro de outra página (como o link do Claude), a app não se pode guardar no dispositivo. Abra a versão publicada (por exemplo no Netlify) para a instalar.',
  browser: 'Este navegador não permite guardar a app para usar sem internet. Experimente o Chrome ou o Safari.',
  dev: 'Disponível apenas na versão publicada da aplicação.',
} as const;

/** Uso sem internet e instalação no ecrã inicial. */
function OfflineCard() {
  const offline = useSyncExternalStore(subscribeOffline, getOfflineState);
  const installable = useSyncExternalStore(subscribeOffline, canPromptInstall);
  const [installMsg, setInstallMsg] = useState('');
  const standalone = isStandalone();
  const pct = offline.kind === 'saving' && offline.total ? Math.round((offline.done / offline.total) * 100) : 0;
  return (
    <Card>
      <h2>Usar sem internet</h2>
      {offline.kind === 'ready' && <p className="small"><strong>✓ Todas as lições estão guardadas neste dispositivo.</strong> Pode estudar sem internet.</p>}
      {offline.kind === 'saving' && (
        <>
          <p className="small" role="status">A guardar as lições para usar sem internet… {offline.total ? `${pct}%` : ''}</p>
          <div className="progress" aria-hidden="true"><div className="progress-fill" style={{ width: `${pct}%` }} /></div>
        </>
      )}
      {offline.kind === 'error' && <p className="small">Não foi possível guardar as lições. Volte a abrir a app com internet para tentar outra vez.</p>}
      {offline.kind === 'unsupported' && <p className="small muted">{UNSUPPORTED_TEXT[offline.reason]}</p>}

      {offline.kind !== 'unsupported' && (
        standalone ? <p className="small">A app está instalada no ecrã inicial.</p>
        : installable ? (
          <button type="button" className="btn btn-primary" onClick={async () => {
            const ok = await promptInstall();
            setInstallMsg(ok ? 'A app foi adicionada ao ecrã inicial.' : '');
          }}><Icon name="download" size={18} /> Instalar no ecrã inicial</button>
        ) : isIOS() ? (
          <p className="small">Para instalar: no Safari, toque em <strong>Partilhar</strong> (o quadrado com a seta) e depois em <strong>«Adicionar ao ecrã principal»</strong>.</p>
        ) : (
          <p className="small">Para instalar: no menu <strong>⋮</strong> do navegador, escolha <strong>«Instalar app»</strong> ou <strong>«Adicionar ao ecrã principal»</strong>.</p>
        )
      )}
      {installMsg && <p className="small" role="status">{installMsg}</p>}
      <p className="small muted">Sem internet, tudo funciona (lições, revisões, efeitos sonoros e progresso), exceto os exercícios de microfone, que ficam desligados. A voz neerlandesa funciona se estiver instalada no telemóvel.</p>
    </Card>
  );
}

/** Lembretes de estudo: uma notificação por dia à hora escolhida, só nos dias em que ainda não estudou. */
function Reminders() {
  const app = useAppData();
  const s = app.settings;
  const [support, setSupport] = useState<PushSupport | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const hour = s.reminderHour ?? 19;
  useEffect(() => { void pushSupport().then(setSupport); }, []);
  const turn = async (on: boolean, h = hour) => {
    setBusy(true);
    setMsg(null);
    try {
      if (on) {
        const err = await enableReminders(h);
        if (err) { setMsg(err); return; }
        await app.updateSettings({ notificationsEnabled: true, reminderHour: h });
        setMsg(`Lembretes ligados: às ${h}h, nos dias em que ainda não estudou.`);
      } else {
        await disableReminders();
        await app.updateSettings({ notificationsEnabled: false });
        setMsg('Lembretes desligados.');
      }
    } catch (e) {
      setMsg(`Não foi possível: ${(e as Error).message}`);
    } finally { setBusy(false); }
  };
  const on = !!s.notificationsEnabled && support === 'ok';
  return (
    <Card>
      <h2>Notificações</h2>
      <p className="small">Receba um lembrete por dia, à hora que escolher, só nos dias em que ainda não estudou — mesmo com a app fechada.</p>
      <div className="row wrap">
        <label className="field-inline">Hora:{' '}
          <select value={hour} disabled={busy} onChange={(e) => {
            const h = Number(e.target.value);
            if (on) void turn(true, h); else void app.updateSettings({ reminderHour: h });
          }}>
            {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>)}
          </select>
        </label>
      </div>
      <div className="row wrap">
        {on ? (
          <>
            <span className="small"><strong>✓ Ativas neste dispositivo</strong></span>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={async () => {
              setMsg((await testReminder()) ? 'Notificação de teste enviada: deve chegar em segundos.' : 'Não foi possível enviar o teste. Desative e volte a ativar as notificações.');
            }}>Teste pelo servidor</button>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void turn(false)}>Desativar</button>
          </>
        ) : (
          <button type="button" className="btn btn-primary" disabled={busy} onClick={async () => {
            // Verifica outra vez (pode ter acabado de instalar a app ou de ficar com internet).
            const now = support === 'ok' ? 'ok' : await pushSupport();
            setSupport(now);
            if (now === 'ok') void turn(true);
            else setMsg(reasonText(now));
          }}>{busy ? 'A ativar…' : 'Ativar notificações'}</button>
        )}
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={async () => {
          try { setMsg(await localTestNotification()); } catch (e) { setMsg(`Não foi possível mostrar a notificação: ${(e as Error).message}`); }
        }}>Testar notificação</button>
      </div>
      {msg && <p className="small" role="status">{msg}</p>}
      <p className="muted small">Fica guardada na sua conta Cloudflare apenas a inscrição de notificações deste dispositivo, a hora e o fuso horário.</p>
    </Card>
  );
}

function reasonText(s: PushSupport): string {
  if (s === 'install') return 'No iPhone, as notificações só funcionam com a app no ecrã principal: no Safari, toque em Partilhar → «Adicionar ao ecrã principal» e abra a app a partir do ícone.';
  if (s === 'browser') return 'Este navegador não suporta notificações.';
  if (s === 'server') return 'Não foi possível falar com o servidor dos lembretes. Confirme que tem internet e que está na app da Cloudflare (o endereço …workers.dev); se acabou de atualizar, feche a app e abra outra vez.';
  return '';
}

function Toggle({ label, hint, checked, onChange, disabled }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className={`toggle ${disabled ? 'disabled' : ''}`}>
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="toggle-track" aria-hidden="true" />
      <span><span className="toggle-label">{label}</span>{hint && <span className="muted small block">{hint}</span>}</span>
    </label>
  );
}
