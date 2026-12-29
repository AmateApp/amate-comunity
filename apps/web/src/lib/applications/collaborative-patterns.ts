// Complete virtual sources, also available to Amber and MCP through read_application_pattern.
const commonLabels = {
  offline: 'Abre el documento en Amate y pulsa Participar para conectarte.',
  loading: 'Conectando con el grupo…', failed: 'No se pudo sincronizar. Vuelve a intentarlo.',
  conflict: 'La actividad cambió. Revisa el estado actual y vuelve a intentarlo.',
};

const start = `import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { AppLayout, FieldGroup, ResultPanel, Metric, AppMessage, useAppLanguage } from '@/components/ui/composition';

const room = window.amate.shared;

export default function App() {
  const t = labels[useAppLanguage()];
  const [state, setState] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => room?.subscribe(next => {
    setState(next);
    setError(previous => previous === 'failed' ? '' : previous);
  }, () => setError('failed')), []);
  if (!room) return <AppMessage>{t.offline}</AppMessage>;
  if (!state) return <AppMessage error={!!error}>{error ? t[error] : t.loading}</AppMessage>;
  async function save(change) {
    setBusy(true);
    setError('');
    try {
      if (!await room.write(change)) setError('conflict');
    } catch { setError('failed'); }
    finally { setBusy(false); }
  }
`;

export const collaborativePatterns = {
  poll: {
    title: 'Encuesta en vivo',
    labels: { ...commonLabels, title: '¿Cómo vamos?', intro: 'Responde una vez por ronda. Solo tú y quienes editan la página pueden ver tu respuesta.',
      ready: 'Podemos avanzar', example: 'Otro ejemplo', pause: 'Necesito una pausa', vote: 'Tu respuesta', next: 'Nueva ronda',
      results: 'Resultados en vivo', total: 'Respuestas', sent: 'Respuesta registrada', waiting: 'Esperando tu respuesta', round: 'Ronda' },
    code: start + `
  const options = ['ready', 'example', 'pause'];
  const round = state.managed.revision;
  const mine = state.submissions[state.me];
  const selected = mine?.value?.round === round && options.includes(mine.value.choice) ? mine.value.choice : null;
  const votes = Object.values(state.submissions).map(cell => cell.value)
    .filter(vote => vote?.round === round && options.includes(vote.choice));
  return <AppLayout title={t.title} description={t.intro} footer={<>
    <small>{t.round} {round + 1}</small>
    {state.canManage && <Button variant="outline" disabled={busy}
      onClick={() => save({scope: 'managed', expectedRevision: round, value: {}})}>{t.next}</Button>}
  </>}>
    <FieldGroup title={t.vote}>
      {options.map(choice => <Button key={choice} disabled={busy || !!selected}
        variant={selected === choice ? 'default' : 'outline'} aria-pressed={selected === choice}
        onClick={() => save({scope: 'submission', expectedRevision: mine?.revision ?? 0,
          managedRevision: round, value: { round, choice }})}>{t[choice]}</Button>)}
      {error && <AppMessage error>{t[error]}</AppMessage>}
    </FieldGroup>
    <ResultPanel title={t.results}>
      {state.canManage ? <>
        <Metric primary label={t.total} value={votes.length}/>
        {options.map(choice => {
          const n = votes.filter(v => v.choice === choice).length;
          return <div key={choice}><div className="flex justify-between"><span>{t[choice]}</span><strong>{n}</strong></div>
            <div aria-hidden="true" style={{height:8, marginTop:6, background:'var(--amate-border-subtle)', borderRadius:8}}>
              <div style={{height:'100%', width:(100*n/(votes.length || 1))+'%', background:'var(--amate-brand)', borderRadius:8}}/>
            </div></div>;
        })}
      </> : <AppMessage>{selected ? t.sent : t.waiting}</AppMessage>}
    </ResultPanel>
  </AppLayout>;
}`,
  },
  orbit: {
    title: 'Duelo de estrellas',
    labels: { ...commonLabels, title: 'La última estrella', intro: 'Por turnos, recoge de una a tres estrellas. Gana quien tome la última.',
      join: 'Ocupar lugar', waiting: 'Falta otra persona', yourTurn: 'Tu turno', sun: 'Sol', moon: 'Luna', turn: 'Turno', winner: 'Ganador',
      spectator: 'Estás viendo la partida', seat: 'Tu equipo', reset: 'Reiniciar partida', left: 'Estrellas restantes', take: 'Recoger' },
    code: start + `
  const {me, shared} = state;
  const empty = {players: [], moves: []};
  const game = shared.value;
  const valid = Array.isArray(game?.players) && game.players.length <= 2 && game.players.every(p => typeof p === 'string')
    && Array.isArray(game.moves) && game.moves.every(n => [1, 2, 3].includes(n)) && game.moves.reduce((a,b) => a+b, 0) <= 15;
  const {players, moves} = valid ? game : empty;
  const seat = players.indexOf(me), turn = moves.length % 2;
  const left = 15 - moves.reduce((a,b) => a+b, 0);
  const names = [t.sun, t.moon];
  const play = value => save({scope: 'shared', expectedRevision: shared.revision, value});
  return <AppLayout title={t.title} description={t.intro} footer={<>
    <small>{seat < 0 ? t.spectator : t.seat + ' · ' + names[seat]}</small>
    {(seat >= 0 || state.canManage) && players.length > 0 &&
      <Button variant="link" disabled={busy} onClick={() => play(empty)}>{t.reset}</Button>}
  </>}>
    <FieldGroup title={!players.length ? t.join : players.length < 2 ? t.waiting : left === 0 ? t.winner + ' · ' + names[1-turn] :
      seat === turn ? t.yourTurn : t.turn + ' · ' + names[turn]}>
      <div className="flex gap-2">{names.map((name, i) =>
        <strong key={name} style={{opacity: players[i] ? 1 : .5}}>{i ? '☾' : '☀'} {name} {players[i] ? '✓' : ''}</strong>)}</div>
      {players.length < 2 && seat < 0 && <Button disabled={busy}
        onClick={() => play({players: [...players, me], moves: []})}>{t.join}</Button>}
      {players.length === 2 && left > 0 && seat >= 0 && <div className="flex gap-2 flex-wrap">
        {[1,2,3].map(n => <Button key={n} disabled={busy || seat !== turn || n > left}
          aria-label={t.take + ' ' + n} onClick={() => play({players, moves:[...moves, n]})}>{n} ★</Button>)}
      </div>}
      {error && <AppMessage error>{t[error]}</AppMessage>}
    </FieldGroup>
    <ResultPanel title={t.left}>
      <Metric primary label={t.left} value={left}/>
      <div aria-hidden="true" style={{display:'grid', gridTemplateColumns:'repeat(5,1fr)', gap:6,
        background:'#192344', padding:14, borderRadius:12, textAlign:'center', fontSize:24}}>
        {Array.from({length:15}, (_,i) => <span key={i} style={{color:i<left?'#ffda73':'#697395'}}>{i<left?'★':'·'}</span>)}
      </div>
    </ResultPanel>
  </AppLayout>;
}`,
  },
} as const;
export type CollaborativePattern = keyof typeof collaborativePatterns;
