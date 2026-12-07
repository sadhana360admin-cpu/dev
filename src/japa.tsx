// The Hare Krishna mahamantra guide (open to everyone, including people waiting for approval)
// and the temple president's chanting report.
import React, { useMemo, useState } from 'react';
import { User, fmtDate } from './core';
import * as api from './api';
import { useApp, PageHead, Card, Kpi, fmt1, Empty, Denied } from './ui';
import { ExportButtons, Table } from './misc';
import { buildChantingReport, ChantRow, MANTRAS_PER_ROUND, NAMES_PER_MANTRA, WINDOW_DAYS, GURU_UNKNOWN, windowOf, fmtInt } from './chanting';


// ---------- the mahamantra guide ----------

/** A japa mala: 108 beads in a loop and the larger head bead (the Krishna bead) at the top. */
function MalaPicture() {
  const n = 108, cx = 160, cy = 168, rx = 118, ry = 138;
  const beads = Array.from({ length: n }, (_, i) => {
    // leave a gap at the top for the head bead
    const a = -Math.PI / 2 + ((i + 1) / (n + 1)) * Math.PI * 2;
    return { x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a), i };
  });
  return (
    <svg className="mm-mala" viewBox="0 0 320 330" role="img" aria-label="A japa mala: 108 small beads in a loop with one larger head bead at the top. Start at the bead beside the head bead, chant one mantra on each bead, and turn back at the head bead without crossing it.">
      {beads.map(b => (
        <circle key={b.i} cx={b.x} cy={b.y} r={b.i === 0 || b.i === n - 1 ? 5.4 : 4.4}
          className={b.i === 0 ? 'mm-bead first' : b.i === n - 1 ? 'mm-bead last' : 'mm-bead'} />
      ))}
      <circle cx={cx} cy={cy - ry} r={11} className="mm-head" />
      <text x={cx} y={cy - ry - 16} textAnchor="middle" className="mm-lbl">Head (Krishna) bead</text>
      <text x={cx + 30} y={cy - ry + 36} className="mm-lbl small">bead 1 ↓</text>
      <text x={cx - 30} y={cy - ry + 36} textAnchor="end" className="mm-lbl small">bead 108</text>
      <text x={cx} y={cy - 6} textAnchor="middle" className="mm-big">108</text>
      <text x={cx} y={cy + 14} textAnchor="middle" className="mm-lbl">beads = 1 round</text>
      <text x={cx} y={cy + 32} textAnchor="middle" className="mm-lbl small">one mahamantra on each bead</text>
    </svg>
  );
}

export function MahamantraPage() {
  const { me } = useApp();
  const [rounds, setRounds] = useState(Math.max(1, me.targets?.rounds || 16));
  const r = Math.max(0, Math.min(192, Math.floor(rounds) || 0));
  return (
    <div className="page mm">
      <PageHead eyebrow="Japa" title="The Hare Krishna mahamantra" sub="What we chant, how a japa mala works, and what one round means." />

      <Card className="mm-mantra-card">
        <div className="mm-mantra" lang="sa-Latn">
          <p>Hare Krishna Hare Krishna</p>
          <p>Krishna Krishna Hare Hare</p>
          <p>Hare Rama Hare Rama</p>
          <p>Rama Rama Hare Hare</p>
        </div>
        <p className="mm-cap">The mahamantra (the "great mantra for deliverance") has <b>16 names</b> and 32 syllables. Chanting it once, all the way through, is <b>one mantra</b>.</p>
      </Card>

      <div className="kpis mm-facts">
        <Kpi label="Beads on a mala" value="108" note="plus 1 head (Krishna) bead" />
        <Kpi label="One round" value="108" unit=" mantras" note="once around the mala" />
        <Kpi label="Holy names in one round" value={fmtInt(MANTRAS_PER_ROUND * NAMES_PER_MANTRA)} note="108 × 16 names" />
        <Kpi label="Standard daily vow" value="16" unit=" rounds" note="1,728 mantras a day" />
      </div>

      <div className="grid2">
        <Card title="The japa mala">
          <MalaPicture />
          <p className="small faint">The head bead is not counted. It marks where each round begins and ends.</p>
        </Card>
        <Card title="How to chant one round">
          <ol className="mm-steps">
            <li>Hold the mala in your right hand, usually inside a bead bag. Many devotees begin by reciting the Pancha-tattva mantra: <i>jaya sri-krishna-chaitanya prabhu-nityananda sri-advaita gadadhara srivasadi-gaura-bhakta-vrinda</i>.</li>
            <li>Start on the bead next to the head bead. Hold it between your thumb and middle finger (the index finger is traditionally kept out).</li>
            <li>Chant the whole mahamantra once on that bead, clearly enough to hear yourself, then move to the next bead.</li>
            <li>Continue bead by bead. When you reach the head bead you have chanted <b>108 mantras: one round</b>.</li>
            <li>Do not cross the head bead. Turn the mala around and start the next round in the other direction, again from the bead next to the head bead.</li>
          </ol>
        </Card>
      </div>

      <Card title="Counting rounds" sub="What a number of rounds adds up to">
        <div className="mm-calc">
          <label className="inline-f">Rounds a day <input id="mm-rounds" type="number" min={0} max={192} value={rounds} onChange={e => setRounds(Number(e.target.value))} /></label>
          <div className="mm-calc-out">
            <div><b>{fmtInt(r * MANTRAS_PER_ROUND)}</b><span>mahamantras</span></div>
            <div><b>{fmtInt(r * MANTRAS_PER_ROUND * NAMES_PER_MANTRA)}</b><span>holy names</span></div>
            <div><b>about {r * 7 >= 60 ? `${fmt1((r * 7) / 60)} hours` : `${r * 7} minutes`}</b><span>at about 7 minutes a round</span></div>
          </div>
        </div>
        <table className="tbl mm-tbl">
          <thead><tr><th>Rounds</th><th className="num">Mahamantras</th><th className="num">Holy names</th></tr></thead>
          <tbody>{[1, 4, 8, 12, 16].map(n => <tr key={n}><td>{n} {n === 1 ? 'round' : 'rounds'}{n === 16 ? ' (standard vow)' : ''}</td><td className="num">{fmtInt(n * MANTRAS_PER_ROUND)}</td><td className="num">{fmtInt(n * MANTRAS_PER_ROUND * NAMES_PER_MANTRA)}</td></tr>)}</tbody>
        </table>
      </Card>

      <div className="grid2">
        <Card title="16 rounds a day">
          <p>Srila Prabhupada asked his initiated disciples to chant at least <b>16 rounds every day</b>. It is the standard vow taken at initiation, together with following the four regulative principles.</p>
          <p>Many devotees start with fewer rounds, such as 1, 2 or 4 a day, and increase steadily as their practice grows. Your congregation leader can help you set a target that suits you.</p>
        </Card>
        <Card title="Chanting well">
          <ul className="privacy-list">
            <li>Chant early in the day if you can. The morning hours (brahma-muhurta) are the best time for japa.</li>
            <li>Pronounce each name clearly and listen to it. Attentive hearing matters more than speed.</li>
            <li>Choose a quiet place and give japa your full attention, without other activities.</li>
            <li>Record your rounds each day in "Today's Sadhana" by the time of day you chanted them.</li>
          </ul>
        </Card>
      </div>
    </div>
  );
}

// ---------- the president's chanting report ----------

export function ChantingReportPage() {
  const { me, today, go, rev } = useApp();
  const temple = api.templeById(me.templeId);
  const people = useMemo(() => [me, ...api.visibleDevotees(me.id)].filter(u => u.active && u.role !== 'admin' && !api.isPending(u) && u.templeId === me.templeId), [me, rev]);
  const report = useMemo(() => {
    const m = api.entriesFor(me.id, people.map(p => p.id), windowOf(today).from, today);
    return buildChantingReport(people, uid => m.get(uid) ?? [], today, api.displayName);
  }, [people, today, rev]);
  const [open, setOpen] = useState<string | null>(null);
  if (!api.managesTemple(me) || !temple) return <div className="page"><Denied why="Only the temple president or a temple coordinator can see the chanting report" /></div>;

  const leader = (u: User) => api.displayName(api.userById(u.leaderId));
  const daily = (r: ChantRow) => (r.daily == null ? '—' : String(r.daily));
  const period = `${fmtDate(report.from)} to ${fmtDate(report.to, true)}`;
  const sixteen = report.bands[0].rows.length + report.initiated.reduce((a, g) => a + g.rows.filter(r => (r.daily ?? 0) >= 16).length, 0);

  const table: Table = {
    title: `Chanting report · ${temple.name}`,
    meta: [`Active devotees: ${report.total} · Initiated: ${report.initiatedCount} · Not initiated: ${report.nonInitiatedCount}`,
      `Rounds a day = average rounds on the days each devotee submitted Sadhana, ${period} (last ${WINDOW_DAYS} days), rounded to the nearest round.`],
    head: ['Section', 'Category', 'Devotee', 'Legal name', 'Guru Maharaj', 'Leader', 'Group', `Days submitted (of ${WINDOW_DAYS})`, 'Rounds a day'],
    body: [
      ...report.initiated.flatMap(g => g.rows.map(r => ['Initiated', `${g.guru} (${g.rows.length})`, api.displayName(r.user), r.user.name, r.user.deekshaGuru || '', leader(r.user), api.groupById(r.user.groupId)?.name || '', r.days, daily(r)])),
      ...report.bands.flatMap(b => b.rows.map(r => ['Not initiated', `${b.label} (${b.rows.length})`, api.displayName(r.user), r.user.name, '', leader(r.user), api.groupById(r.user.groupId)?.name || '', r.days, daily(r)])),
    ],
  };

  const Rows = ({ rows, guru }: { rows: ChantRow[]; guru?: boolean }) => (
    <div className="tbl-wrap">
      <table className="tbl ch-tbl">
        <thead><tr><th>Devotee</th>{guru && <th>Legal name</th>}<th>Leader</th><th className="num">Days submitted</th><th className="num">Rounds a day</th></tr></thead>
        <tbody>{rows.map(r => (
          <tr key={r.user.id} className="clickable" onClick={() => r.user.id !== me.id && go('devotee', { uid: r.user.id })}>
            <td>{api.displayName(r.user)}{r.user.id === me.id && <span className="faint small"> (you)</span>}{!guru && r.user.initiationAnswered === false && <span className="pill p-missing" title="This devotee has not yet said whether they are initiated">initiation not stated</span>}</td>
            {guru && <td>{r.user.name}</td>}
            <td>{leader(r.user)}</td>
            <td className="num">{r.days} / {WINDOW_DAYS}</td>
            <td className="num">{r.daily == null ? <span className="faint">—</span> : <b>{r.daily}</b>}{r.daily != null && Math.abs(r.avg - r.daily) >= 0.05 && <span className="faint small"> ({fmt1(r.avg)})</span>}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
  const Section = ({ id, title, count, children }: { id: string; title: string; count: number; children: React.ReactNode }) => (
    <div className={'ch-sec' + (count ? '' : ' empty')}>
      <button className="ch-h" id={'ch-' + id} aria-expanded={open === id} disabled={!count} onClick={() => setOpen(open === id ? null : id)}>
        <span>{title}</span><b className="ch-n">{count}</b><span className="ch-chev" aria-hidden="true">{count ? (open === id ? '▾' : '▸') : ''}</span>
      </button>
      {open === id && count > 0 && children}
    </div>
  );

  return (
    <div className="page">
      <PageHead eyebrow="Temple" title="Chanting report" sub={<>Initiated devotees by Guru Maharaj, and everyone else by how many rounds they chant a day. Tap a line to see who is in it.</>}
        actions={<ExportButtons table={table} filename={`chanting-report-${today}`} />} />
      <div className="kpis">
        <Kpi label="Active devotees" value={report.total} />
        <Kpi label="Initiated" value={report.initiatedCount} note={`${report.initiated.filter(g => g.guru !== GURU_UNKNOWN).length} Guru Maharajs`} />
        <Kpi label="Not initiated" value={report.nonInitiatedCount} />
        <Kpi label="Chanting 16 rounds or more" value={sixteen} note="initiated and not initiated" />
      </div>
      <p className="small faint mt" id="ch-rule"><b>How "rounds a day" is worked out:</b> the average number of rounds on the days a devotee submitted Sadhana in the last {WINDOW_DAYS} days ({period}), rounded to the nearest whole round. Days with nothing submitted are left out, not counted as zero. Inactive accounts and sign-ups still waiting for approval are not included.</p>
      {report.total === 0 ? <Empty title="No active devotees yet" /> : (
        <div className="ch-grid">
          <Card title="Initiated devotees" sub={`${report.initiatedCount} in all, by Guru Maharaj`}>
            {report.initiated.length === 0 ? <p className="faint">No initiated devotees are recorded yet.</p> :
              report.initiated.map(g => <Section key={g.guru} id={'g-' + g.guru} title={g.guru} count={g.rows.length}><Rows rows={g.rows} guru /></Section>)}
          </Card>
          <Card title="Not initiated" sub={`${report.nonInitiatedCount} in all, by rounds a day`}>
            {report.bands.map(b => <Section key={b.key} id={'b-' + b.key} title={b.label} count={b.rows.length}><Rows rows={b.rows} /></Section>)}
          </Card>
        </div>
      )}
    </div>
  );
}
