/* ============================================================
   CurrencyDesk OS — Settings
   The full configuration surface for an exchange house: business
   identity, localization, compliance thresholds, rate/fee defaults,
   receipt content, staff permissions and the ticker tape. Everything
   reads/writes the shared `settings` object (persisted by the shell)
   except permissions (perms), the ticker (tickerCfg), and the rows the
   server owns (cost method, thresholds, currencies, sign-ins).
   ============================================================ */
(function () {
  const { useState, useEffect } = React;
  function NameSelfOfficer() {
    const [self, setSelf] = useState(false);
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState("");
    useEffect(() => {
      if (!window.CDOS.Backend || !window.CDOS.Backend.screeningOfficer) return;
      window.CDOS.Backend.screeningOfficer()
        .then((row) => setSelf(!!(row && row.self)))
        .catch(() => {});
    }, []);
    const nameSelf = () => {
      if (busy || !window.CDOS.Backend || !window.CDOS.Backend.nameSelfOfficer) return;
      setBusy(true);
      window.CDOS.Backend.nameSelfOfficer()
        .then(() => { setSelf(true); setErr(""); })
        .catch(() => setErr("That did not save. Try again."))
        .then(() => setBusy(false));
    };
    return (
      <div id="compliance-officer-field" data-testid="compliance-officer-field" className="mb-4 px-3 py-3" style={{ border: `1px solid ${CD.line}`, borderRadius: 12, background: CD.panel }}>
        <div className="text-sm font-semibold" style={{ color: CD.ink }}>Compliance officer</div>
        <div className="text-[12px] mt-1" style={{ color: CD.mute }}>In most small shops the owner is the compliance officer.</div>
        {self
          ? <div className="text-[13px] mt-2" style={{ color: CD.ink }}>You are the compliance officer.</div>
          : <button type="button" data-testid="name-self-compliance-officer" onClick={nameSelf} disabled={busy} className="mt-2 px-3 py-2 text-[12px] font-semibold" style={{ background: CD.ink, color: "var(--cd-on-ink)", borderRadius: 8 }}>I am the compliance officer</button>}
        {err && <div className="text-[12px] mt-2" role="alert" style={{ color: CD.ink }}>{err}</div>}
      </div>
    );
  }
  function ScreeningGap() {
    const [label, setLabel] = useState("Not screened");
    useEffect(() => {
      if (!window.CDOS.Backend || !window.CDOS.Backend.screeningDesk) return;
      window.CDOS.Backend.screeningDesk()
        .then((desk) => setLabel(desk && desk.openReviews > 0 ? String(desk.openReviews) : "Not screened"))
        .catch(() => setLabel("Not screened"));
    }, []);
    return <span className="text-[12px] px-2.5 py-1.5" data-testid="sanctions-screening-gap" style={{ color: CD.mute }}>{label}</span>;
  }
  const { CD, Ic, fmt, CCY, crossRate, spreadOf, buyUnitCad, sellUnitCad, STAFF, ROLE_CAPS } = window.CDOS;
  const CURX = (typeof CUR !== 'undefined' ? CUR : []).map(c => c.code);
  const BASE_OPTS = ['CAD', 'USD', 'EUR', 'GBP', 'AUD'].filter(c => CURX.includes(c) || ['CAD', 'USD', 'EUR', 'GBP', 'AUD'].includes(c));
  const COUNTRIES = ['Canada', 'United States', 'European Union', 'United Kingdom', 'Australia', 'Other'];
  // country → sub-jurisdiction (state / province / member state) when one applies
  const JURIS_REGIONS = {
    'Canada': { label: 'Province / territory', opts: ['Alberta', 'British Columbia', 'Manitoba', 'New Brunswick', 'Newfoundland and Labrador', 'Northwest Territories', 'Nova Scotia', 'Nunavut', 'Ontario', 'Prince Edward Island', 'Quebec', 'Saskatchewan', 'Yukon'] },
    'United States': { label: 'State', opts: ['Alabama', 'Alaska', 'Arizona', 'Arkansas', 'California', 'Colorado', 'Connecticut', 'Delaware', 'Florida', 'Georgia', 'Hawaii', 'Idaho', 'Illinois', 'Indiana', 'Iowa', 'Kansas', 'Kentucky', 'Louisiana', 'Maine', 'Maryland', 'Massachusetts', 'Michigan', 'Minnesota', 'Mississippi', 'Missouri', 'Montana', 'Nebraska', 'Nevada', 'New Hampshire', 'New Jersey', 'New Mexico', 'New York', 'North Carolina', 'North Dakota', 'Ohio', 'Oklahoma', 'Oregon', 'Pennsylvania', 'Rhode Island', 'South Carolina', 'South Dakota', 'Tennessee', 'Texas', 'Utah', 'Vermont', 'Virginia', 'Washington', 'West Virginia', 'Wisconsin', 'Wyoming', 'District of Columbia'] },
    'European Union': { label: 'Member state', opts: ['Austria', 'Belgium', 'Bulgaria', 'Croatia', 'Cyprus', 'Czechia', 'Denmark', 'Estonia', 'Finland', 'France', 'Germany', 'Greece', 'Hungary', 'Ireland', 'Italy', 'Latvia', 'Lithuania', 'Luxembourg', 'Malta', 'Netherlands', 'Poland', 'Portugal', 'Romania', 'Slovakia', 'Slovenia', 'Spain', 'Sweden'] },
  };
  const TIMEZONES = ['America/Toronto', 'America/Vancouver', 'America/New_York', 'America/Chicago', 'America/Los_Angeles', 'Europe/London', 'Australia/Sydney'];
  // apps an employee can be granted access to (id must match the OS dock app ids)
  const APPS = [['rates', 'Rate Board'], ['ledger', 'Ledger'], ['transfers', 'Transfers'], ['cheques', 'Cheques'], ['clients', 'Clients · KYC'], ['compliance', 'Compliance'], ['dashboard', 'Dashboard'], ['till', 'Till & Drawer'], ['vault', 'Vault'], ['branches', 'Branches'], ['tagged', 'Tagged'], ['audit', 'Audit Trail']];
  const DEF_APPS = ['rates', 'ledger', 'clients', 'till'];
  const EMP_ROLES = ['Owner', 'Manager', 'Senior teller', 'Cashier', 'Trainee'];

  const inSty = { border: `1px solid ${CD.line}`, background: 'var(--cd-panel)', borderRadius: 10 };

  /* FINTRAC is Canada's regulator. A baseline desk, and any desk whose
     pack names somebody else, does not get those labels. The York desk
     still does: its pack says FINTRAC, and the standalone build has no
     pack to ask. */
  function showsFintracIdentity(settings) {
    const pack = window.CDOS.deskPack ? window.CDOS.deskPack() : null;
    if (pack && (pack.baseline === true || pack.kind === 'baseline')) return false;
    if (settings && settings.baselineRules && !(pack && pack.packId)) return false;
    if (pack && pack.packId) return /fintrac/i.test(String(pack.regulator || ''));
    return !(settings && settings.baselineRules);
  }

  /* ---------- shared controls (module scope) ----------
     These MUST live at module scope, not inside SettingsView. Defined inline
     they were rebuilt on every render, so React unmounted and remounted each
     <input> on every keystroke — which stole focus after a single character.
     Value-bearing controls read { settings, set, base } from SettingsCtx so
     the call sites (<Inp k="bizName" />, etc.) stay unchanged. */
  const SettingsCtx = React.createContext({ settings: {}, set: () => {}, base: 'CAD', group: '' });
  /* The controls below follow the Settings design file (Settings.dc.html):
     a 44 by 26 switch that is green when on, a segmented control drawn as a
     grey track with a raised white pill, and rows of label, one-line help
     and a control on the right. Consecutive rows draw as one white card
     (the .cd-srow rules in york-os.css), so a group is a label and the
     rows under it. */
  const Sw = ({ on, click }) => (<button type="button" role="switch" aria-checked={!!on} onClick={click} className="w-11 relative flex-none" style={{ width: 44, height: 26, background: on ? CD.green : 'var(--cd-disabled)', borderRadius: 999, border: 0, padding: 0, transition: 'background .25s cubic-bezier(.22,1,.36,1)', cursor: 'pointer' }}><span className="absolute" style={{ top: 3, left: 3, width: 20, height: 20, background: '#ffffff', borderRadius: 999, boxShadow: '0 1px 3px rgba(0,0,0,0.25)', transform: on ? 'translateX(18px)' : 'none', transition: 'transform .25s cubic-bezier(.22,1,.36,1)' }} /></button>);
  /* The hit area is 44px. The track sits inside it. Ink on the panel clears 4.5:1. */
  const PinSw = ({ on, click, label }) => (
    <button type="button" aria-label={label} onClick={click} className="relative flex-none" style={{ width: 48, height: 48, minWidth: 48, minHeight: 48, background: 'transparent', border: 0, padding: 0, cursor: 'pointer' }}>
      <span className="absolute" style={{ left: 0, top: 10, width: 44, height: 24, background: on ? CD.ink : 'var(--cd-disabled)', borderRadius: 999 }}>
        <span className="absolute" style={{ top: 2, width: 20, height: 20, left: on ? 22 : 2, background: 'var(--cd-panel)', borderRadius: 999 }} />
      </span>
    </button>
  );
  const Seg = ({ value, onPick, opts }) => (
    <div className="cd-seg inline-flex flex-wrap" style={{ gap: 3, padding: 3, borderRadius: 10, background: CD.hover }}>
      {opts.map(([v, label]) => { const on = value === v; return (<button key={v} type="button" aria-pressed={on} onClick={() => onPick(v)} className="text-[12.5px] font-semibold" style={{ padding: '6px 11px', borderRadius: 8, border: 0, background: on ? CD.panel : 'transparent', color: on ? CD.ink : CD.mute, boxShadow: on ? '0 1px 3px rgba(23,20,15,0.14)' : 'none', cursor: 'pointer', transition: 'background .2s ease, color .2s ease, box-shadow .2s ease' }}>{label}</button>); })}
    </div>
  );
  /* One sentence for the 24-hour rule at every width. The phone window
     and the desktop window both read this. There is no second copy. */
  const ROLLING_24H_RULE_DESC = "Cash received in the rolling 24 hours before each deal is added together for the same person, on behalf of the same person, or for the same beneficiary, on this branch's clock. The total does not reset at midnight.";
  const Row = ({ title, desc, children, stack }) => (
    <div className={'cd-srow ' + (stack ? '' : 'flex items-center justify-between flex-wrap')} style={stack ? undefined : { gap: 16 }}>
      <div className="min-w-0" style={stack ? undefined : { flex: '1 1 230px' }}><div className="text-[14px] font-bold" style={{ color: CD.ink }}>{title}</div>{desc && <div className="text-[12.5px] mt-[3px]" style={{ color: CD.mute, lineHeight: 1.5 }}>{desc}</div>}</div>
      <div className={stack ? "mt-2 min-w-0 max-w-full" : "flex-none max-w-full"}>{children}</div>
    </div>
  );
  /* A field is a label over its input. With `row` it is a settings row
     instead: the label and help on the left, the input on the right, the
     way the design draws text fields. It stays a <label>, so the input is
     still found by its name. */
  const Field = ({ label, desc, children, row }) => row
    ? (<label className="cd-srow flex items-center justify-between flex-wrap" style={{ gap: 16 }}>
        <span className="min-w-0 block" style={{ flex: '1 1 200px' }}><span className="block text-[14px] font-bold" style={{ color: CD.ink }}>{label}</span>{desc && <span className="block text-[12.5px] mt-[3px]" style={{ color: CD.mute, lineHeight: 1.5 }}>{desc}</span>}</span>
        <span className="block min-w-0" style={{ flex: '1 1 240px', maxWidth: 360 }}>{children}</span>
      </label>)
    : (<label className="block"><div className="text-[12px] font-semibold mb-1 flex items-center justify-between" style={{ color: CD.ink }}><span>{label}</span></div>{children}{desc && <div className="text-[11.5px] mt-1" style={{ color: CD.mute }}>{desc}</div>}</label>);
  /* The page header: the rail group as a small eyebrow, the section name
     in the serif, and one line on what the section is for. The icon is
     kept as a prop so the call sites do not change; the design draws none. */
  const SectionTitle = ({ title, sub, eyebrow }) => {
    const { group } = React.useContext(SettingsCtx);
    const top = eyebrow || group;
    return (
      <div className="cd-shead mb-6">
        {top && <div className="text-[9.5px] uppercase font-bold" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace', letterSpacing: '0.16em' }}>{top}</div>}
        <h1 style={{ fontFamily: "'Instrument Serif', Georgia, serif", fontWeight: 400, fontSize: 'clamp(28px, 3.2vw, 38px)', lineHeight: 1.04, letterSpacing: '-0.012em', margin: '6px 0 0', color: CD.ink }}>{title}</h1>
        {sub && <p className="text-[14px]" style={{ color: CD.mute, lineHeight: 1.6, margin: '8px 0 0', maxWidth: 620 }}>{sub}</p>}
      </div>);
  };
  /* The small mono label over a group of rows. */
  const GroupLabel = ({ children, note, className }) => (
    <div className={'cd-sglabel flex items-baseline justify-between ' + (className || '')} style={{ gap: 12 }}>
      <span>{children}</span>{note && <span className="cd-sgnote">{note}</span>}
    </div>);
  /* Rail icons. Most are the brand app icons in the shared set; the
     three the set does not have yet are drawn here from the design file
     (a person with a switch, a rate strip, a desk window). Outlines take
     the item colour through currentColor (see .settings-nav in
     york-os.css). */
  const NAV_LOCAL_ICONS = {
    rolepresets: '<g transform="translate(-1.8 -1.8) scale(1.15)" stroke-width="1.74"><circle cx="8.5" cy="7.6" r="3" stroke="#17140F"/><path d="M3.5 19 C3.5 15.3 5.7 13.2 8.5 13.2 C9.8 13.2 10.9 13.6 11.8 14.3" stroke="#17140F"/><path d="M14.5 6.4 H20 M14.5 9.6 H18.2" stroke="#17140F"/><rect x="13.5" y="14" width="7" height="4.6" rx="2.3" stroke="#1D6B45"/><circle cx="18.2" cy="16.3" r="0.9" stroke="#1D6B45"/></g>',
    tickertape: '<g transform="translate(-1.8 -1.8) scale(1.15)" stroke-width="1.74"><rect x="3" y="7.5" width="18" height="9" rx="1.5" stroke="#17140F"/><path d="M5.8 13.2 L7.4 10.8 L9 13.2" stroke="#1D6B45"/><path d="M10.8 12 H12.6" stroke="#17140F"/><path d="M14.4 10.8 L16 13.2 L17.6 10.8" stroke="#17140F"/><path d="M3 19.5 H6 M9 19.5 H15 M18 19.5 H21" stroke="#17140F"/></g>',
    desklayout: '<g transform="translate(-1.8 -1.8) scale(1.15)" stroke-width="1.74"><rect x="3.5" y="4.5" width="17" height="15" rx="2" stroke="#17140F"/><path d="M3.5 8.5 H20.5" stroke="#17140F"/><path d="M7 6.5 H7.02" stroke="#17140F"/><path d="M7.2 15.5 H8.8 M11.2 15.5 H12.8 M15.2 15.5 H16.8" stroke="#1D6B45"/></g>',
  };
  const NavIc = ({ n }) => NAV_LOCAL_ICONS[n]
    ? React.createElement('svg', { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round', strokeLinejoin: 'round', style: { flexShrink: 0 }, dangerouslySetInnerHTML: { __html: NAV_LOCAL_ICONS[n] } })
    : <Ic n={n} s={16} c="currentColor" />;
  const Txt = ({ k, placeholder, w = 220 }) => { const { settings, set } = React.useContext(SettingsCtx); return <input value={settings[k] || ''} onChange={e => set(k, e.target.value)} placeholder={placeholder} className="text-sm px-2.5 py-2 outline-none text-right" style={{ ...inSty, width: w }} />; };
  const Money = ({ k }) => { const { settings, set, base } = React.useContext(SettingsCtx); return (<div className="flex items-center" style={inSty}><span className="px-2 text-[11px]" style={{ color: CD.mute, fontFamily: 'Space Mono, monospace' }}>{base}</span><input type="number" value={settings[k] ?? ''} onChange={e => set(k, +e.target.value)} className="text-sm px-2 py-2 outline-none text-right bg-transparent" style={{ width: 110, fontVariantNumeric: 'tabular-nums', borderLeft: `1px solid ${CD.line}` }} /></div>); };
  const Inp = ({ k, placeholder, type }) => { const { settings, set } = React.useContext(SettingsCtx); return <input type={type || 'text'} value={settings[k] || ''} onChange={e => set(k, e.target.value)} placeholder={placeholder} className="w-full text-sm px-2.5 py-2 outline-none" style={inSty} />; };

  /* ---------- the username (server-picked) ----------
     amir.yorkfx: their first name and the shop. The server picks it, because
     it has to be free on every desk and only the server can see the others
     (server/src/auth/username.ts). While the box holds the server's
     suggestion it follows the name as it is typed. Once the manager types in
     the box it is theirs, and the server is asked whether it is free
     instead. Once the sign-in exists it is fixed: the server knows the
     person by it. Module scope for the same reason as the controls above. */
  const isWorkEmail = (s) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test((s || '').trim());
  function UsernameField({ name, code, typed, email, locked, online, onChange }) {
    const [check, setCheck] = useState(null);   // { available, detail } for what is in the box
    useEffect(() => {
      const n = (name || '').trim();
      if (locked || typed || !online || !n || n === 'New employee') return;
      let live = true;
      const t = setTimeout(() => {
        fetch('/api/staff/username?name=' + encodeURIComponent(n), { credentials: 'same-origin' })
          .then(r => (r.ok ? r.json() : null))
          .then(d => { if (live && d && d.suggestion) { onChange(d.suggestion, false); setCheck({ available: true, detail: null }); } })
          .catch(() => {});
      }, 300);
      return () => { live = false; clearTimeout(t); };
    }, [name, typed, locked, online]);
    useEffect(() => {
      const c = (code || '').trim();
      if (locked || !typed || !online) return;
      if (!c) { setCheck(null); return; }
      let live = true;
      const t = setTimeout(() => {
        fetch('/api/staff/username?check=' + encodeURIComponent(c), { credentials: 'same-origin' })
          .then(r => (r.ok ? r.json() : null))
          .then(d => { if (live && d && d.check) setCheck({ available: d.check.available, detail: d.check.detail }); })
          .catch(() => {});
      }, 300);
      return () => { live = false; clearTimeout(t); };
    }, [code, typed, locked, online]);
    const note = locked
      ? 'What they type to sign in. It stays the same once their sign-in exists.'
      : isWorkEmail(email)
        ? 'We’ll email their username and a temporary password to ' + email.trim() + '.'
        : 'Add a work email and we’ll email them their username and a temporary password.';
    return (<label className="block">
      <div className="text-[11px] mb-1" style={{ color: CD.mute }}>Staff ID / username</div>
      <input value={code || ''} readOnly={locked} onChange={ev => onChange(ev.target.value.toLowerCase().replace(/\s+/g, ''), true)} placeholder="Fills in from their name" autoComplete="off" spellCheck={false} className="w-full text-sm px-2.5 py-2 outline-none" style={{ ...inSty, fontFamily: 'Space Mono, monospace', ...(locked ? { color: CD.mute, background: CD.lineSoft } : {}) }} />
      {!locked && check && <div className="text-[10.5px] mt-1" style={{ color: check.available ? CD.green : CD.flag }}>{check.available ? 'Available' : check.detail}</div>}
      <div className="text-[10.5px] mt-1" style={{ color: CD.faint }}>{note}</div>
    </label>);
  }

  /* ---------- cost basis method (server-backed, NOT a saved preference) ----------
     Every other control on this screen writes the shared `settings` object the
     browser persists. This one does not, and must not: it decides how the
     ledger prices every future sale, so it lives on the legal entity in the
     book and only a manager may change it. Reading and writing it here keeps
     the switch and the number it moves in the same place. */
  function CostMethodRow() {
    const [status, setStatus] = useState('loading');   // loading | ready | offline
    const [setting, setSetting] = useState(null);
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState('');
    /* Through Backend, never a bare fetch. Every ledger route decides which
       till it is answering for from x-workspace-id, and the header is the
       Backend client's job — a raw fetch omits it, so on any branch with more
       than one till the server refuses the scope and this row would have sat
       there reading "unavailable" with nothing wrong with the desk. */
    const api = window.CDOS && window.CDOS.Backend;
    useEffect(() => {
      if (!api || typeof fetch !== 'function' || window.location.protocol === 'file:') { setStatus('offline'); return; }
      let alive = true;
      api.loadCostMethod()
        .then(j => { if (alive) { setSetting(j); setStatus('ready'); } })
        .catch(() => { if (alive) setStatus('offline'); });
      return () => { alive = false; };
    }, []);
    const fifo = !!setting && setting.method === 'fifo';
    const flip = async () => {
      if (busy || status !== 'ready') return;
      setBusy(true); setErr('');
      try {
        setSetting(await api.setCostMethod(fifo ? 'weighted_average' : 'fifo'));
      } catch (e) {
        setErr(e && e.status === 403
          ? 'Only an owner or manager can change how stock is costed.'
          : e && e.code === 'NETWORK_ERROR'
            ? 'Could not reach the desk — nothing was changed.'
            : 'Could not save that — nothing was changed.');
      }
      finally { setBusy(false); }
    };
    const tip = (<window.CDOS.InfoTip
      w={300}
      title="First in, first out"
      body="How the desk values the cash it sells. Today it uses a weighted average: every US dollar in the drawer is treated as having cost the same, whatever you actually paid on the day. FIFO instead treats the dollars you bought first as the ones that just went out the door. The trades are identical either way and so is the money in the bank — what changes is when the profit lands in your books. Both are accepted practice; ask your accountant which one they file you under."
      lines={[
        { k: 'Average', v: 'the 1,000 sold cost 1.38 each — the blend of both buys — so you earned 70' },
        { k: 'FIFO', v: "the 1,000 sold were Monday's, at 1.34, so you earned 110" },
        { k: 'Later', v: "FIFO still holds Wednesday's dearer dollars, so the next sale earns less. Over a few months the two land in the same place." },
      ]}
      example="Buy 2,000 USD at 1.34 on Monday and 2,000 at 1.42 on Wednesday, sell 1,000 at 1.45 on Friday"
    />);
    return (<div>
      <Row
        title={<span className="flex items-center gap-1.5">Cost stock first-in, first-out {tip}</span>}
        desc="Off, the desk costs a sale at the average of everything you paid. On, it costs it against your oldest cash. Changes reported profit, so the change is recorded in the audit trail."
      >
        {status === 'ready'
          ? <Sw on={fifo} click={flip} />
          : <span className="text-[11px]" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>{status === 'loading' ? 'reading…' : 'unavailable'}</span>}
      </Row>
      {status === 'ready' && setting.entityChoice === null && (
        <div className="text-[10.5px] -mt-1.5 mb-1" style={{ color: CD.faint }}>Following your jurisdiction's suggestion ({setting.packDefault === 'fifo' ? 'first in, first out' : 'weighted average'}) until you choose.</div>
      )}
      {status === 'offline' && (
        <div className="text-[10.5px] -mt-1.5 mb-1" style={{ color: CD.faint }}>Available on the hosted desk, where the ledger keeps the books.</div>
      )}
      {err && <div className="text-[10.5px] -mt-1.5 mb-1" style={{ color: CD.flag }}>{err}</div>}
    </div>);
  }

  /* ---------- the desk's compliance thresholds (server-backed) ----------

     These four rows used to write the browser's saved settings and stop
     there. Which meant the reporting line an owner set at sign-up lived in
     one browser profile; the second till at the same desk held its own
     copy; a cleared browser held none; and the ledger — which REFUSES a
     deal when the customer has not been identified — could not see any of
     it and compared against a hardcoded 3,000 instead.

     So they go to the ledger, the same way CostMethodRow does and for the
     same reason: through window.CDOS.Backend, never a bare fetch, because
     every ledger route decides which till it is answering for from a
     header only the Backend client sets.

     The pack proposes and the desk decides. Each row shows what the desk
     operates at, what its regulator requires, and — the part the owner
     asked for — where the first stands against the second, live, as the
     number changes. Tighter than the mandate is a decision, said plainly.
     Looser is a compliance failure and looks like one.

     They are ALSO mirrored back into the saved settings on success. Not
     as a second source of truth — reportingLimit() prefers the server's
     answer — but so the standalone build, which has no ledger to ask,
     keeps working from the last number this desk actually chose. */

  const THRESHOLD_MIRROR = {
    reportThreshold: 'threshold',
    idThreshold: 'idRequiredOver',
    aggregationHours: 'aggHours',
    retentionYears: 'retentionYears',
  };

  /* Where one line stands against the mandate. The whole point of the
     component: "stricter" is a sentence, not a warning. It gets no colour,
     no icon and no bell, because a desk that identifies at 1,000 where its
     regulator asks 3,000 has done something deliberate and usually because
     its bank asked. "Looser" gets all three, because that desk is failing
     to report what it is legally obliged to report. */
  function PostureNote({ p }) {
    if (!p) return null;
    if (p.standing === 'looser') return (
      <div className="text-[11px] mb-2 flex items-start gap-1.5" style={{ color: CD.flag, marginTop: -2 }}>
        <Ic n="alert" s={11} c={CD.flag} />
        <span><b>Not compliant.</b> {p.note}</span>
      </div>);
    const quiet = p.standing === 'stricter';
    return (
      <div className="text-[10.5px] mb-2" style={{ color: quiet ? CD.mute : CD.faint, marginTop: -2 }}>
        {p.note}
      </div>);
  }

  /* A money field that only commits when the owner has finished typing.
     Committed on blur and on Enter rather than per keystroke, because
     every commit is a round trip and an audit row — typing "10000" one
     digit at a time would file five changes to the desk's reporting line,
     four of them nonsense. */
  function ThresholdInput({ value, currency, width, disabled, onCommit }) {
    const [text, setText] = useState(value == null ? '' : String(value));
    useEffect(() => { setText(value == null ? '' : String(value)); }, [value]);
    const commit = () => {
      const clean = String(text).trim().replace(/,/g, '');
      if (!clean || !/^\d+(\.\d{1,2})?$/.test(clean) || +clean <= 0) {
        setText(value == null ? '' : String(value));   // put it back; say nothing
        return;
      }
      if (value != null && +clean === +value) return;
      onCommit(clean);
    };
    return (
      <div className="flex items-center" style={{ ...inSty, opacity: disabled ? 0.55 : 1 }}>
        <span className="px-2 text-[11px]" style={{ color: CD.mute, fontFamily: 'Space Mono, monospace' }}>{currency || '—'}</span>
        <input type="text" inputMode="decimal" value={text} disabled={disabled}
          onChange={e => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={e => { if (e.key === 'Enter') { e.currentTarget.blur(); } }}
          className="text-sm px-2 py-2 outline-none text-right bg-transparent"
          style={{ width: width || 110, fontVariantNumeric: 'tabular-nums', borderLeft: `1px solid ${CD.line}` }} />
      </div>);
  }

  function DeskThresholdRows() {
    const { settings, setSettings, log } = React.useContext(SettingsCtx);
    const [status, setStatus] = useState('loading');   // loading | ready | offline
    const [desk, setDesk] = useState(null);
    const [busy, setBusy] = useState('');
    const [err, setErr] = useState('');
    const api = window.CDOS && window.CDOS.Backend;
    useEffect(() => {
      if (!api || typeof fetch !== 'function' || window.location.protocol === 'file:') { setStatus('offline'); return; }
      let alive = true;
      api.loadDeskThresholds()
        .then(j => {
          if (!alive) return;
          setDesk(j);
          /* Everything else on the desk reads reportingLimit(), which reads
             this cache. Publishing the answer here as well as on first
             render means the Ledger and the Dashboard pick up a change the
             moment it is made, rather than on their next mount. */
          if (window.CDOS.setDeskThresholds) window.CDOS.setDeskThresholds(j);
          setStatus('ready');
        })
        .catch(() => { if (alive) setStatus('offline'); });
      return () => { alive = false; };
    }, []);

    const save = async (field, value, note) => {
      if (busy) return;
      setBusy(field); setErr('');
      try {
        const answer = await api.setDeskThresholds({ [field]: value });
        setDesk(answer);
        if (window.CDOS.setDeskThresholds) window.CDOS.setDeskThresholds(answer);
        const mirror = THRESHOLD_MIRROR[field];
        const landed = answer[field] && answer[field].effective;
        if (mirror && landed != null) setSettings(s => ({ ...s, [mirror]: +landed }));
        log('Compliance threshold changed', note);
      } catch (e) {
        setErr(e && e.status === 403
          ? 'Only the owner can move a reporting line — it is the standing policy of the registered business, not a branch setting.'
          : e && e.code === 'NETWORK_ERROR'
            ? 'Could not reach the desk — nothing was changed.'
            : (e && e.message) || 'Could not save that — nothing was changed.');
      } finally { setBusy(''); }
    };

    const posture = window.CDOS.jurisdictionPosture ? window.CDOS.jurisdictionPosture(settings) : [];
    const standingOf = (settingsField) => posture.find(p => p.field === settingsField) || null;
    const line = (field) => (desk && desk[field]) || null;
    const packNow = window.CDOS.deskPack ? window.CDOS.deskPack() : null;
    const euAmlr = (desk && desk.packId === 'pack-eu-v2') || (packNow && packNow.packId === 'pack-eu-v2');
    const ukV2 = (desk && desk.packId === 'pack-gb-v2') || (packNow && packNow.packId === 'pack-gb-v2');
    const aeV2 = (desk && desk.packId === 'pack-ae-v2') || (packNow && packNow.packId === 'pack-ae-v2');
    const baselineNow = !!(packNow && (packNow.baseline === true || packNow.kind === 'baseline'));
    const currency = (desk && desk.currency) || settings.baseCurrency || '';
    const authority = baselineNow
      ? 'the international baseline'
      : ((desk && desk.regulator) || (packNow && packNow.regulator) || 'your regulator');
    const disabled = status !== 'ready' || !!busy;
    const regimeNow = window.CDOS.getRegime ? window.CDOS.getRegime(settings) : null;
    const monthCash = !!(regimeNow && regimeNow.windowKind === 'calendar_month');
    const bankingDay = !!(regimeNow && regimeNow.windowKind === 'banking_day');
    const lctr = !!(regimeNow && regimeNow.largeCode === 'LCTR');
    const moreThan = !!(regimeNow && regimeNow.comparator === 'gt');
    const phPack = (desk && desk.packId === 'pack-ph-v1') || (packNow && packNow.packId === 'pack-ph-v1');
    const idRows = window.CDOS.deskIdThresholds ? window.CDOS.deskIdThresholds() : [];
    const fxId = idRows.find(r => r && r.dealKind === 'fx');
    const idMoreThan = !!(phPack && fxId && fxId.comparator === 'gt');

    /* Hand a line back to the pack. Offered only where the desk has taken
       one, because "follow the regulator" is not a change a desk already
       following the regulator can make. */
    const Release = ({ field, label }) => (line(field) && line(field).deskChoice != null && status === 'ready')
      ? <button type="button" disabled={disabled}
          onClick={() => save(field, 'pack_default', `${label} · back to ${authority}'s figure`)}
          className="text-[10.5px] mb-2 underline"
          style={{ color: CD.mute, marginTop: -2, cursor: disabled ? 'default' : 'pointer', background: 'none', border: 'none', padding: 0 }}>
          Use {authority}'s figure instead
        </button>
      : null;

    const unavailable = (
      <span className="text-[11px]" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>
        {status === 'loading' ? 'reading…' : 'unavailable'}
      </span>);

    const reportTip = ukV2 ? (<window.CDOS.InfoTip
      w={320}
      title="No UK large-cash report"
      body="UK law does not require a bureau to file a large-cash report. Leave the box blank. A number you type is your own policy, and the desk will ask for purpose and source of funds at or above it. It is not a report the NCA requires."
      lines={[
        { k: 'Following', v: 'blank. There is no amount, and that is the statute' },
        { k: 'Your policy', v: 'a number you typed. The law does not require it' },
      ]}
      example="A transfer of funds of more than £800 still needs customer due diligence. That line is not this box."
    />) : aeV2 ? (<window.CDOS.InfoTip
      w={320}
      title="No UAE cash report"
      body="An exchange house does not file a cash report at AED 55,000. Leave the box blank. A number you type is your own policy, and the desk will ask for purpose and source of funds at or above it. It is not a CBUAE cash report."
      lines={[
        { k: 'Following', v: 'blank. There is no amount, and that is the rule' },
        { k: 'Your policy', v: 'a number you typed. The law does not require it' },
      ]}
      example="A money transfer still needs identification, purpose, and source of funds at any amount. That line is not this box."
    />) : (<window.CDOS.InfoTip
      w={320}
      title="Where your reporting line sits"
      body="Your jurisdiction sets the amount a cash deal has to be reported at, and that figure arrives with your country's pack. You may move the line DOWN — some banks and auditors want to see a desk reporting sooner than the law requires, and a desk is free to do that. You may not move it up: a line above what your regulator requires means deals you are legally obliged to report going unreported, and the desk is told so here and in the notification bell until it is fixed."
      lines={[
        { k: 'Following', v: "you have not chosen; the pack's figure is in force and moves if the pack is corrected" },
        { k: 'Stricter', v: 'your own, lower line. A decision, not a fault — nothing here treats it as one' },
        { k: 'Looser', v: 'above the mandate. A compliance failure, flagged until it is back inside' },
      ]}
      example={baselineNow
        ? "A baseline desk follows 10,000 USD, converted into its own currency, and may choose a lower line — never a higher one"
        : "A Canadian desk follows FINTRAC at 10,000 and may choose 7,500 or 5,000 — never 12,000"}
    />);

    return (<div>
      {ukV2 && (
        <div data-testid="uk-pack-rules" className="text-[12px] mb-3 leading-relaxed" style={{ color: CD.ink }}>
          There is no large-cash report in UK law for a bureau. Customer due diligence applies to an occasional transaction of £12,000 or more, and to a transfer of funds of more than £800. A suspicious activity report goes to the NCA (UKFIU), as soon as is practicable. Records are kept for 5 years. Deals are not added together. The 24 hour figure is stored because the column cannot be empty. It is not the rule.
        </div>
      )}
      {aeV2 && (
        <div data-testid="ae-pack-rules" className="text-[12px] mb-3 leading-relaxed" style={{ color: CD.ink }}>
          There is no cash report at AED 55,000. That figure is not an exchange-house cash report. Foreign exchange identification stays at AED 3,500 or more. A number below 3,500 tightens it. A number of 3,500 or more is not saved. A money transfer is identified at any amount. Purpose and source of funds are required on a foreign exchange of AED 35,000 or more, and on every money transfer. The 90 day totals in the Exchange Business Standards are not added up by this desk.
        </div>
      )}
      {euAmlr ? (
        <Row
          title="Large cash report"
          desc="Regulation 2024/1624 does not set a European Union large-cash report. Suspicious activity is reported to your national financial intelligence unit at any amount, including an attempt.">
          <span className="text-[12px]" style={{ color: CD.mute }} data-testid="eu-no-large-cash">Not required</span>
        </Row>
      ) : (<>
      <Row
        title={<span className="flex items-center gap-1.5">{(ukV2 || aeV2) ? 'Your own reporting line' : 'Large cash / reportable threshold'} {reportTip}</span>}
        desc={ukV2
          ? 'UK law has no large-cash report for a bureau. Leave this blank to follow the pack. A number you type is your own policy: the desk asks for purpose and source of funds at or above it. It is not a filing the law requires.'
          : aeV2
          ? 'UAE exchange houses do not file a cash threshold report. Leave this blank to follow the pack. A number you type is your own policy: the desk asks for purpose and source of funds at or above it. It is not a filing the law requires.'
          : moreThan
          ? 'Deals more than this are reportable, and this is the figure every screen and every report on this desk uses. Kept on the ledger, not in this browser, so every till agrees, and so a change is recorded in the audit trail.'
          : 'Deals at or above this are reportable, and this is the figure every screen and every report on this desk uses. Kept on the ledger, not in this browser, so every till agrees, and so a change is recorded in the audit trail.'}>
        {status === 'ready'
          ? <ThresholdInput value={line('reportThreshold') && line('reportThreshold').effective}
              currency={currency} disabled={disabled}
              onCommit={v => save('reportThreshold', v, `reporting threshold ${fmt(+v, currency)}`)} />
          : unavailable}
      </Row>
      <PostureNote p={standingOf('threshold')} />
      <Release field="reportThreshold" label="Reporting threshold" />
      </>)}

      <Row
        title="Require ID over"
        desc={euAmlr
          ? "This replaces only the cash identification line. A transfer of funds at or above 1,000 EUR, and any occasional transaction at or above 10,000 EUR, still need full customer due diligence. Those two lines are not moved here."
          : ukV2
          ? 'Foreign exchange and virtual currency stay at £12,000 or more. A number below £12,000 tightens that line. A number of £12,000 or more does not raise it. A transfer of funds stays at more than £800 unless your number is below £800.'
          : aeV2
          ? 'Foreign exchange stays at AED 3,500 or more. A lower number tightens that line. A number of 3,500 or more does not raise it. A money transfer stays at any amount, whatever this box says.'
          : idMoreThan
          ? 'Money changing and remittance: more than this, a deal will not post for a customer nobody has identified. Exactly this amount does not. A bill, an electronic transfer, or a cheque uses the higher occasional line. A desk can set a lower line. It cannot set a higher one.'
          : "The line the LEDGER enforces: at or above this, a deal will not post for a customer nobody has identified. Set it below your reporting line to collect identification ahead of the mandatory report."}>
        {status === 'ready'
          ? <ThresholdInput value={line('idThreshold') && line('idThreshold').effective}
              currency={currency} disabled={disabled}
              onCommit={v => save('idThreshold', v, `identification threshold ${fmt(+v, currency)}`)} />
          : unavailable}
      </Row>
      <PostureNote p={standingOf('idRequiredOver')} />
      <Release field="idThreshold" label="Identification threshold" />

      {(monthCash || bankingDay || lctr) ? null : <Row
        title="Aggregation window"
        desc={euAmlr && (line('aggregationHours') || {}).effective == null
          ? "This pack does not add deals together. The draft guidance on linked transactions is not law, so a series of smaller deals is not summed."
          : ukV2
          ? 'UK customer due diligence does not add deals together. Whether several operations appear to be linked is a judgment, not this window. A longer window is still the stricter choice if you use the box.'
          : aeV2
          ? 'The 90 day and 45 day bands in the Exchange Business Standards are not this window. This desk does not add deals together. The 24 hour figure is stored because the column cannot be empty. It is not the rule.'
          : "Same person, cash-in within this window is summed against the reporting threshold — automatically. A longer window catches more, so it is the one setting here where a bigger number is the stricter one."}>
        {status !== 'ready' ? unavailable
          : (line('aggregationHours') || {}).effective == null
            ? (euAmlr
              ? <span className="text-[12px]" style={{ color: CD.mute }} data-testid="eu-no-aggregation">Not stated</span>
              : <span className="text-[12px]" style={{ color: CD.ink }}>Not added together</span>)
            : <Seg value={String((line('aggregationHours') || {}).effective)}
                onPick={v => save('aggregationHours', +v, `aggregation window ${v}h`)}
                opts={[['12', '12h'], ['24', '24h'], ['48', '48h'], ['72', '72h']]} />}
      </Row>}
      {(monthCash || bankingDay || lctr) ? null : <PostureNote p={standingOf('aggHours')} />}
      {(monthCash || bankingDay || lctr) ? null : <Release field="aggregationHours" label="Aggregation window" />}

      <Row
        title="Record retention"
        desc={euAmlr
          ? "Records are kept for 5 years after the relationship ends, or after the occasional transaction. A competent authority may require a further period, case by case."
          : "How long a filed report and the records behind it are kept. Your pack states the minimum your regulator requires; keeping them longer is your own call."}>
        {status === 'ready'
          ? <select value={(line('retentionYears') || {}).effective || 5}
              disabled={disabled}
              onChange={e => save('retentionYears', +e.target.value, `record retention ${e.target.value} years`)}
              className="text-sm px-2.5 py-2 outline-none" style={{ ...inSty, width: 120 }}>
              {[3, 5, 7, 10].map(y => <option key={y} value={y}>{y} years</option>)}
            </select>
          : unavailable}
      </Row>
      <PostureNote p={standingOf('retentionYears')} />
      <Release field="retentionYears" label="Record retention" />

      {status === 'offline' && (
        <div className="text-[10.5px] -mt-1 mb-2" style={{ color: CD.faint }}>Available on the hosted desk, where the ledger keeps the books and enforces these lines.</div>
      )}
      {err && <div className="text-[10.5px] -mt-1 mb-2" style={{ color: CD.flag }}>{err}</div>}
    </div>);
  }

  /* ---------- the currencies this desk deals in (server-backed) ----------

     There was no such setting, and there did not need to be, because the
     answer was a literal in five places: `z.enum(["CAD","USD","EUR","GBP"])`
     on every money route, with a matching list in the browser that was
     checked BEFORE the server was even called. A shop whose whole trade
     is the Philippine corridor was told by its own screen that "PHP is
     not carried by the server ledger yet".

     The ledger carries it. What it needed was for somebody to be able to
     say so — see migration 020 and server/src/ledger/currency-control.ts.

     Two states, and the difference matters. NO SET STATED is the normal
     one and it is not a gap to be filled: the desk may deal in anything
     the ledger carries. A STATED SET is a deliberate narrowing, and the
     refusal a teller then meets at the counter names it. Clearing the
     field returns to the first, which is why "Any currency" is a real
     choice on this panel and not an empty text box.

     Owner-only, on the same permission as the reporting line, and every
     change is an audit row — including which currencies are still SITTING
     IN THE DRAWERS after being dropped from the set. */
  function DeskCurrencyRows() {
    const { log } = React.useContext(SettingsCtx);
    const [status, setStatus] = useState('loading');   // loading | ready | offline
    const [desk, setDesk] = useState(null);
    const [draft, setDraft] = useState('');
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState('');
    const api = window.CDOS && window.CDOS.Backend;
    /* No local role check. The ledger holds the permission and returns
       403, and the error lands in `err` where the person who tried can
       read it. A second copy of the rule here would be a second thing to
       get out of step with the server's answer. */

    useEffect(() => {
      if (!api || typeof fetch !== 'function' || window.location.protocol === 'file:') { setStatus('offline'); return; }
      let alive = true;
      api.loadDeskCurrencies()
        .then(answer => {
          if (!alive) return;
          setDesk(answer);
          setDraft((answer.stated || []).filter(c => c !== answer.home).join(', '));
          setStatus('ready');
        })
        .catch(() => { if (alive) setStatus('offline'); });
      return () => { alive = false; };
    }, []);

    const commit = async (codes) => {
      if (busy) return;
      setBusy(true); setErr('');
      try {
        const answer = await api.setDeskCurrencies(codes);
        setDesk(answer);
        setDraft((answer.stated || []).filter(c => c !== answer.home).join(', '));
        /* Published so the rest of the desk stops offering — and stops
           refusing — the moment this changes, rather than on next mount. */
        if (window.CDOS.refreshJurisdiction) window.CDOS.refreshJurisdiction();
        log && log('Currencies changed', answer.stated ? answer.stated.join(', ') : 'any the ledger carries');
      } catch (error) {
        setErr(error.message || 'The ledger did not accept that.');
      }
      setBusy(false);
    };

    const save = () => {
      const codes = String(draft).split(/[\s,]+/).map(x => x.trim().toUpperCase()).filter(Boolean);
      commit(codes.length ? codes : null);
    };

    const unavailable = <span className="text-[11px]" style={{ color: CD.faint }}>—</span>;
    const restricted = !!(desk && desk.stated);

    return (<div>
      <Row
        title="Currencies this desk deals in"
        desc="Leave empty to deal in any currency the ledger carries. Naming a set is a deliberate narrowing — a teller is refused anything outside it, by name, at the counter.">
        {status === 'ready'
          ? <div className="flex items-center gap-2">
              <input
                value={draft}
                disabled={busy}
                placeholder="Any currency"
                onChange={e => setDraft(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') save(); }}
                onBlur={save}
                className="text-sm px-2.5 py-2 outline-none"
                style={{ ...inSty, width: 230, fontFamily: 'Space Mono, monospace' }} />
            </div>
          : unavailable}
      </Row>
      {status === 'ready' && (
        <div className="text-[10.5px] mb-2" style={{ color: CD.mute, marginTop: -2 }}>
          {restricted
            ? <>Trading <b>{desk.stated.join(', ')}</b>. Anything else is refused at the counter. Clear the field to deal in any currency the ledger carries.</>
            : <>No set stated — this desk may deal in any currency the ledger carries. Its board quotes {(desk.suggested || []).join(', ')}.</>}
        </div>
      )}
      {status === 'ready' && desk && Object.keys(desk.minorUnits || {}).length > 0 && (
        /* The currencies that are NOT paid to two decimal places. Said out
           loud because a teller quoting ¥1,234.56 is quoting money that
           does not exist, and nobody would think to ask. */
        <div className="text-[10.5px] mb-2" style={{ color: CD.faint, marginTop: -2 }}>
          {Object.entries(desk.minorUnits).map(([code, places]) =>
            `${code} is counted in whole units`).join(' · ')}.
        </div>
      )}
      {status === 'offline' && (
        <div className="text-[10.5px] -mt-1 mb-2" style={{ color: CD.faint }}>Available on the hosted desk, where the ledger keeps the books and enforces this.</div>
      )}
      {err && <div className="text-[10.5px] -mt-1 mb-2" style={{ color: CD.flag }}>{err}</div>}
    </div>);
  }

  /* ---------- Accepted IDs (server-backed) ----------

     Which ID types this shop takes, one switch per type. The owner asked
     for exactly this: "accepted IDs, not accepted IDs, within reason".
     Within reason is the pack's: a locked type shows a padlock and the
     legal note, and cannot be switched on. The server also refuses a
     change that leaves no photo ID on. See
     server/src/clients/accepted-id-types.ts.

     Same pattern as DeskCurrencyRows: read from the server, saved to the
     server, never to this browser's settings. Each switch saves on its
     own. A refused save shows the server's sentence and the switches go
     back to what the server holds. "Saved" is said only for a save that
     landed. Whether this person may change it is the server's answer
     (`canChange`); anyone else sees the list read-only. */
  function IdSwitch({ on, label, disabled, onFlip }) {
    return (<button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={onFlip}
      className="w-11 relative flex-none"
      style={{ width: 44, height: 26, background: on ? CD.green : 'var(--cd-disabled)', borderRadius: 999, transition: 'background .15s', cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.55 : 1 }}>
      <span className="absolute w-5 h-5" style={{ top: 3, left: on ? 21 : 3, background: '#ffffff', borderRadius: 999, boxShadow: '0 1px 2px rgba(23,20,15,0.25)', transition: 'left .15s' }} />
    </button>);
  }

  function AcceptedIdRows() {
    const { log } = React.useContext(SettingsCtx);
    const [status, setStatus] = useState('loading');   // loading | ready | offline
    const [shop, setShop] = useState(null);
    const [busy, setBusy] = useState('');
    const [err, setErr] = useState('');
    const [saved, setSaved] = useState(false);
    const api = window.CDOS && window.CDOS.Backend && window.CDOS.Backend.Clients;

    useEffect(() => {
      if (!api || typeof fetch !== 'function' || window.location.protocol === 'file:') { setStatus('offline'); return; }
      let alive = true;
      api.acceptedIdTypes()
        .then(answer => {
          if (!alive) return;
          setShop(answer);
          if (window.CDOS.setAcceptedIdTypes) window.CDOS.setAcceptedIdTypes(answer);
          setStatus('ready');
        })
        .catch(() => { if (alive) setStatus('offline'); });
      return () => { alive = false; };
    }, []);

    const flip = async (type) => {
      if (busy || !shop || !shop.canChange || type.locked) return;
      const next = shop.types.filter(t => t.code === type.code ? !t.on : t.on).map(t => t.code);
      setBusy(type.code); setErr(''); setSaved(false);
      try {
        const answer = await api.setAcceptedIdTypes(next);
        setShop(answer);
        /* Published so every ID picker on the desk follows at once. */
        if (window.CDOS.setAcceptedIdTypes) window.CDOS.setAcceptedIdTypes(answer);
        setSaved(true);
        log && log('Accepted IDs changed', `${type.label} ${type.on ? 'off' : 'on'}`);
      } catch (error) {
        setErr((error && error.message) || 'That was not saved. Nothing was changed.');
      }
      setBusy('');
    };

    if (status !== 'ready') {
      return (<div className="text-[12px] py-3" style={{ color: CD.faint }}>
        {status === 'loading' ? 'Reading this shop’s list…' : 'Available on the hosted desk, where the server keeps the list and checks every ID.'}
      </div>);
    }

    const group = (kind, title) => (
      <div className="mb-4">
        <GroupLabel>{title}</GroupLabel>
        {shop.types.filter(t => t.kind === kind).map(t => (
          <div key={t.code} data-testid={`accepted-id-${t.code}`} className="cd-srow flex items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="text-sm flex items-center gap-1.5" style={{ color: t.locked ? CD.mute : CD.ink }}>
                {t.locked && <Ic n="lock" s={12} c={CD.mute} />}{t.label}
              </div>
              {t.locked && t.note && <div className="text-[11px] mt-0.5" style={{ color: CD.mute }}>{t.note}</div>}
            </div>
            <IdSwitch on={t.on} label={t.label} disabled={t.locked || !shop.canChange || !!busy} onFlip={() => flip(t)} />
          </div>
        ))}
      </div>
    );

    return (<div data-testid="accepted-ids">
      {!shop.canChange && (
        <div className="text-[11px] mb-3 flex items-center gap-1.5 px-3 py-2" style={{ background: CD.brassSoft, color: 'var(--cd-brass-text)', borderRadius: 8 }}>
          <Ic n="lock" s={12} c="var(--cd-brass-text)" /> Only the owner can change which IDs this shop accepts.
        </div>
      )}
      {group('person', 'Person')}
      {group('business', 'Business')}
      <div className="text-[10.5px] mb-2" style={{ color: CD.faint }}>
        {shop.followsPack ? 'These are your jurisdiction pack’s defaults.' : 'Your own list. Your jurisdiction pack’s locks still apply.'} Customers already on file keep their ID. If you switch a type off, their file says to record another ID at the next visit.
      </div>
      {err && <div role="alert" className="text-[11.5px] mb-2" style={{ color: CD.flag }}>{err}</div>}
      {!err && saved && <div role="status" className="text-[11px] mb-2" style={{ color: CD.green }}>Saved</div>}
    </div>);
  }

  // default cards on the account (until the owner edits them); helpers for card display
  const seedCards = (settings) => (settings.cards) || [
    { id: 'card_visa', num: '4242 4242 4242 4242', exp: '04/27', name: (settings.billingName || 'Jordan Masri'), postal: 'M5V 2T6', role: 'primary' },
    { id: 'card_mc', num: '5555 5555 5555 4444', exp: '09/26', name: 'York FX Holdings Inc.', postal: 'M5V 2T6', role: 'backup' },
  ];
  const cardBrand = (num) => { const r = String(num || '').replace(/\D/g, ''); return r[0] === '4' ? 'VISA' : r[0] === '5' ? 'MASTERCARD' : r[0] === '3' ? 'AMEX' : r[0] === '6' ? 'DISCOVER' : 'CARD'; };
  const cardLast4 = (num) => String(num || '').replace(/\D/g, '').slice(-4);
  const CARD_GRAD = { VISA: 'linear-gradient(135deg,#1a3a6b 0%,#264f8f 60%,#3a6fb0 100%)', MASTERCARD: 'linear-gradient(135deg,#3a2a1a 0%,#5c4326 55%,#8a5a1f 100%)', AMEX: 'linear-gradient(135deg,#16505a 0%,#1f7a86 100%)', DISCOVER: 'linear-gradient(135deg,#5a3a16 0%,var(--cd-amber) 100%)', CARD: 'linear-gradient(135deg,#34302a 0%,#4a4034 60%,#5c4a2e 100%)' };

  // ---- identity verification cadence — a compact, always-live picture of the
  // recheck / reverify line the VerificationNudge engine runs on (cdos-kyc.jsx).
  // Built from flex + dashed rules so it can never fall out of sync with the
  // numbers below it — not a static diagram. #2B50E2 is the one sanctioned literal
  // (BRAND.md) for the KYC recommendation accent.
  const KYC_BLUE = '#2B50E2';
  function CadenceLadder({ recheckDays, reverifyDays, escalate }) {
    const Stop = ({ tone, bg, icon, label }) => (
      <div className="flex flex-col items-center gap-1.5 flex-none" style={{ width: 104 }}>
        <span className="grid place-items-center" style={{ width: 32, height: 32, borderRadius: '50%', background: bg }}><Ic n={icon} s={15} c={tone} /></span>
        <span className="text-[10.5px] font-semibold text-center leading-tight" style={{ color: tone }}>{label}</span>
      </div>
    );
    const Link = ({ label }) => (
      <div className="flex-1 flex flex-col items-center gap-1" style={{ minWidth: 36, paddingBottom: 17 }}>
        <span className="text-[9px] font-semibold px-1.5 whitespace-nowrap" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>{label}</span>
        <span style={{ width: '100%', borderTop: `1.5px dashed ${CD.line}` }} />
      </div>
    );
    return (
      <div>
        <div className="flex items-start px-1">
          <Stop tone={CD.green} bg={CD.greenSoft} icon="checkcircle" label="Verified" />
          <Link label={`${recheckDays}d \u2192`} />
          <Stop tone={KYC_BLUE} bg="rgba(43,80,226,.12)" icon="search" label="Quick check suggested" />
          <Link label={`${reverifyDays}d total \u2192`} />
          <Stop tone={CD.flag} bg={CD.flagSoft} icon="alert" label="Re-verify required" />
        </div>
        <div className="flex items-center gap-1.5 mt-1 px-1 text-[10.5px]" style={{ color: escalate ? KYC_BLUE : CD.faint }}>
          <Ic n="shield" s={11} c={escalate ? KYC_BLUE : CD.faint} />
          {escalate ? 'High-risk clients skip straight to Verified Plus at any point on this line.' : 'High-risk escalation is off \u2014 high-risk clients follow this same line.'}
        </div>
      </div>
    );
  }

  // 4-digit transaction PIN. Changing it verifies the current PIN first, then
  // takes the new PIN twice — the standard change-PIN flow.
  /* Your own till PIN. The old version compared your current PIN against a
     copy sitting in the browser — so the check could be skipped and the PIN
     read. It is set on the server now: this screen only collects digits and
     reports what the server says. */
  function PinSetter({ hasPin: hasPinProp, onSave }) {
    const [open, setOpen] = useState(false);
    const [cur, setCur] = useState('');
    const [a, setA] = useState('');
    const [b, setB] = useState('');
    const [err, setErr] = useState('');
    const [done, setDone] = useState(false);
    const [busy, setBusy] = useState(false);
    const [hasPin, setHasPin] = useState(!!hasPinProp);
    const [mustChange, setMustChange] = useState(false);
    // forgotten it: prove yourself with your sign-in password instead of the
    // PIN you can't remember, so nobody has to be told a new one
    const [forgot, setForgot] = useState(false);
    const [pw, setPw] = useState('');
    // a refusal puts focus back on New PIN with its digits selected, ready to retype
    const newPinRef = React.useRef(null);
    useEffect(() => { if (err && newPinRef.current) { newPinRef.current.focus(); newPinRef.current.select(); } }, [err]);
    const load = () => fetch('/api/staff/pin', { credentials: 'same-origin' })
      .then(r => r.ok ? r.json() : null)
      .then(r => { if (r) { setHasPin(!!r.hasPin); setMustChange(!!r.mustChange); } })
      .catch(() => {});
    useEffect(() => { let alive = true; load().then(() => { if (!alive) return; }); return () => { alive = false; }; }, []);
    const clean = (v) => (v || '').replace(/\D/g, '').slice(0, 4);
    const close = () => { setOpen(false); setForgot(false); setCur(''); setPw(''); setA(''); setB(''); setErr(''); };
    const save = async () => {
      if (a.length !== 4) { setErr('New PIN must be 4 digits.'); return; }
      if (a !== b) { setErr('The two new PINs don’t match.'); return; }
      if (hasPin && !forgot && cur.length !== 4) { setErr('Enter your current PIN.'); return; }
      if (hasPin && forgot && !pw) { setErr('Enter your sign-in password.'); return; }
      setBusy(true); setErr('');
      try {
        const res = await fetch(forgot ? '/api/staff/pin/reset' : '/api/staff/pin', {
          method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin',
          body: JSON.stringify(forgot ? { pin: a, password: pw } : (hasPin ? { pin: a, currentPin: cur } : { pin: a })),
        });
        if (!res.ok) {
          setBusy(false);
          if (res.status === 401) { setErr(forgot ? 'That’s not your sign-in password.' : 'Your current PIN isn’t right.'); return; }
          if (res.status === 429) { setErr('Too many wrong tries. Wait a few minutes.'); return; }
          // the server says why a PIN is refused (#615): a repeat, a run, a missing current PIN
          const why = await res.json().catch(() => null);
          if (why && why.detail && (why.error === 'weak_pin' || why.error === 'current_required')) { setErr(why.detail); return; }
          setErr('That didn’t save. Try again.'); return;
        }
      } catch (e) { setBusy(false); setErr('No connection. The PIN was not changed.'); return; }
      setBusy(false); setHasPin(true); setMustChange(false);
      onSave && onSave();
      close();
      setDone(true); setTimeout(() => setDone(false), 1800);
    };
    const fld = { border: `1px solid ${CD.line}`, background: 'var(--cd-panel)', borderRadius: 8, width: 128, letterSpacing: '0.4em', textAlign: 'center', fontFamily: 'Space Mono, monospace', fontSize: 15, padding: '8px 10px', outline: 'none' };
    if (!open) {
      /* A PIN somebody else issued is a way back in, not an identity — say so
         plainly until they've picked their own. */
      const tone = done ? CD.green : mustChange ? CD.amber : hasPin ? CD.green : CD.mute;
      const label = done ? 'PIN updated' : mustChange ? 'Issued to you. Pick your own.' : hasPin ? 'PIN set' : 'No PIN yet';
      const toneInk = !hasPin && !done && !mustChange;
      return (
        <div className="flex items-center gap-2" style={{ flexWrap: 'wrap' }}>
          <span className="text-[12px] flex items-center gap-1.5" style={{ color: toneInk ? CD.ink : tone }}><Ic n={mustChange ? 'alert' : (done || hasPin) ? 'checkcircle' : 'lock'} s={13} c={toneInk ? CD.ink : (done ? CD.green : mustChange ? CD.amber : hasPin ? CD.green : CD.ink)} />{label}</span>
          <button type="button" onClick={() => { setDone(false); setOpen(true); }} className="text-[13px] font-semibold" style={{ minHeight: 44, padding: '0 14px', border: `1px solid ${mustChange ? CD.amber : CD.line}`, borderRadius: 8, color: CD.ink, background: CD.panel }}>{hasPin ? 'Change PIN' : 'Set PIN'}</button>
        </div>
      );
    }
    return (
      <div className="p-3.5" style={{ border: `1px solid ${CD.ink}`, borderRadius: 12, background: 'var(--cd-panel)', width: 300 }}>
        <div className="text-[10px] uppercase tracking-widest mb-2.5" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>{forgot ? 'Reset your PIN' : hasPin ? 'Change your PIN' : 'Set your PIN'}</div>
        {forgot && <div className="text-[11px] mb-2.5" style={{ color: CD.mute, lineHeight: 1.5 }}>Your sign-in password proves it’s you. The new PIN is yours alone — nobody here is told it.</div>}
        <div className="flex flex-col gap-2">
          {hasPin && !forgot && <label className="flex items-center justify-between gap-3"><span className="text-[12px]" style={{ color: CD.mute }}>Current PIN</span><input value={cur} onChange={e => { setCur(clean(e.target.value)); setErr(''); }} onKeyDown={e => e.key === 'Enter' && save()} inputMode="numeric" type="password" placeholder="••••" autoFocus style={fld} /></label>}
          {hasPin && forgot && <label className="flex items-center justify-between gap-3"><span className="text-[12px]" style={{ color: CD.mute }}>Your password</span><input value={pw} onChange={e => { setPw(e.target.value); setErr(''); }} onKeyDown={e => e.key === 'Enter' && save()} type="password" autoComplete="current-password" placeholder="••••••••" autoFocus style={{ ...fld, letterSpacing: 'normal', width: 150 }} /></label>}
          <label className="flex items-center justify-between gap-3"><span className="text-[12px]" style={{ color: CD.mute }}>New PIN</span><input ref={newPinRef} value={a} aria-describedby={err ? 'pin-set-err' : undefined} aria-invalid={err ? 'true' : undefined} onChange={e => { setA(clean(e.target.value)); setErr(''); }} onKeyDown={e => e.key === 'Enter' && save()} inputMode="numeric" type="password" placeholder="••••" autoFocus={!hasPin} style={fld} /></label>
          <label className="flex items-center justify-between gap-3"><span className="text-[12px]" style={{ color: CD.mute }}>Confirm new PIN</span><input value={b} aria-describedby={err ? 'pin-set-err' : undefined} aria-invalid={err ? 'true' : undefined} onChange={e => { setB(clean(e.target.value)); setErr(''); }} onKeyDown={e => e.key === 'Enter' && save()} inputMode="numeric" type="password" placeholder="••••" style={fld} /></label>
        </div>
        {err && <div id="pin-set-err" role="alert" className="text-[11px] mt-2 flex items-center gap-1.5" style={{ color: CD.flag }}><Ic n="alert" s={12} c={CD.flag} /> {err}</div>}
        {hasPin && <button onClick={() => { setForgot(f => !f); setErr(''); setCur(''); setPw(''); }} className="text-[11px] mt-2" style={{ color: CD.mute, textDecoration: 'underline' }}>
          {forgot ? 'I remember it after all' : 'I’ve forgotten my PIN'}</button>}
        <div className="flex items-center justify-end gap-2 mt-3">
          <button onClick={close} className="text-[12px] px-3 py-2" style={{ color: CD.mute }}>Cancel</button>
          <button disabled={busy} onClick={save} className="text-[12px] px-3.5 py-2 font-semibold text-white flex items-center gap-1.5" style={{ background: CD.ink, borderRadius: 8, opacity: busy ? 0.5 : 1 }}><Ic n="check" s={13} c="var(--cd-on-ink)" /> {busy ? 'Saving…' : 'Save PIN'}</button>
        </div>
      </div>
    );
  }

  /* Rates & fees. A default spread from anyone but a manager or the owner
     is refused, so that box is not offered to them. Every other price on
     this panel is the owner's on screen: a grey pill and a lock, not a
     field they type and then get refused. A manager still edits the
     default spread. Save is absent when nothing here is editable. A save
     the server still refuses keeps the typed numbers and repeats that
     person's line above Save. No toast, no error code. */
  const RATES_TELLER_LINE = 'Only the owner can change rates and fees. Ask the owner or a manager.';
  const RATES_MANAGER_LINE = 'Only the owner can change most of these. You can change the default spread.';
  const RATES_FIELD = 'Only the owner can change this.';
  const RATES_SPREAD = 'A manager or the owner can change this.';
  const rates2 = (n) => (Number.isFinite(+n) ? (+n).toFixed(2) : '0.00');
  function LockedValue({ field, children }) {
    /* Pill text uses the body ink. Mute grey on the disabled chip is under 4.5:1. */
    return (
      <span data-rates-locked="1" data-rates-field={field} className="inline-flex items-center gap-1.5 text-sm px-2 py-1.5" style={{ color: CD.text, background: 'var(--cd-disabled)', borderRadius: 8 }}>
        <Ic n="lock" s={12} c={CD.text} /><span style={{ fontVariantNumeric: 'tabular-nums' }}>{children}</span>
      </span>
    );
  }
  function RatesFees({ me, serverRole, settings, setSettings }) {
    const owner = serverRole ? serverRole === 'administrator' : me.role === 'Owner';
    const spreadOn = owner || (serverRole ? serverRole === 'branch_manager' : me.role === 'Manager');
    const [draft, setDraft] = useState(null);
    const [note, setNote] = useState('');
    const rates = draft || settings;
    const quoteHome = (() => { const p = window.CDOS.deskPack && window.CDOS.deskPack(); return (p && p.homeCurrency) || 'CAD'; })();
    useEffect(() => {
      const onRefuse = () => setNote('refused');
      window.addEventListener('cdos-rates-refused', onRefuse);
      return () => window.removeEventListener('cdos-rates-refused', onRefuse);
    }, []);
    const setKey = (k, v) => { setDraft({ ...rates, [k]: v }); setNote(''); };
    const save = async () => {
      const next = { ...settings, ...rates };
      setSettings(next);
      try { localStorage.setItem('cdos_settings', JSON.stringify(next)); }
      catch (e) { throw e; }
      const bridge = window.CDOS_PERSIST;
      if (!bridge || !bridge.save) throw new Error('desk save bridge is not loaded');
      setNote((await bridge.save({ keepTyped: true })) === 'refused' ? 'refused' : 'saved');
    };
    const num = (field, value, unit, onChange) => (
      <span data-rates-field={field} className="flex items-center" style={inSty}>
        <input type="number" step="0.1" value={value ?? ''} onChange={e => onChange(+e.target.value)} className="text-sm px-2.5 py-2 outline-none text-right bg-transparent" style={{ width: 90, fontVariantNumeric: 'tabular-nums' }} />
        {unit && <span className="px-2 text-[11px]" style={{ color: CD.mute }}>{unit}</span>}
      </span>
    );
    const pick = (field, value, onChange, opts, width) => (
      <span data-rates-field={field}>
        <select value={value} onChange={e => onChange(e.target.value)} className="text-sm px-2.5 py-2 outline-none" style={{ ...inSty, width }}>{opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
      </span>
    );
    const shown = (field, text) => <LockedValue field={field}>{text}</LockedValue>;
    const providers = ['OANDA · fxTrade rates', 'XE Currency Data', 'Refinitiv (Reuters) FX', 'European Central Bank', 'Wise rates'];
    const roundTo = [['0.01', '0.01'], ['0.05', '0.05'], ['0.25', '0.25'], ['1', '1'], ['5', '5'], ['10', '10']];
    const canSave = owner || spreadOn;
    const line = owner ? '' : (spreadOn ? RATES_MANAGER_LINE : RATES_TELLER_LINE);
    return (<div data-rates-panel>
      <SectionTitle icon="coins" title="Rate board" sub="Two-sided pricing. The desk buys under mid and sells over mid. The gap is your margin." />
      {!owner && <div data-rates-owner-line className="text-[12.5px] mb-4" style={{ color: CD.ink }}>{line}</div>}
      <GroupLabel note="The base your spread sits on">Market rates</GroupLabel>
      <Row title="Rate feed" desc={owner ? "Where the desk's live spot prices stream from. Shown on the Rate Board; your spreads and margins are applied on top." : RATES_FIELD}>
        {owner ? pick('rateProvider', rates.rateProvider || providers[0], (v) => { setKey('rateProvider', v); try { localStorage.setItem('yorkfx_rate_provider', v); } catch (e) { throw e; } }, providers.map(p => [p, p]), 230) : shown('rateProvider', rates.rateProvider || providers[0])}
      </Row>
      <GroupLabel>Pricing</GroupLabel>
      <Row title="Default spread" desc={RATES_SPREAD}>
        {spreadOn ? num('defaultSpread', rates.defaultSpread, '%', v => setKey('defaultSpread', v)) : shown('defaultSpread', rates2(rates.defaultSpread) + '%')}
      </Row>
      <Row title="Default commission" desc={owner ? 'Suggested flat fee pre-filled on a new deal.' : RATES_FIELD}>
        {owner ? num('defaultFee', rates.defaultFee, settings.baseCurrency || 'CAD', v => setKey('defaultFee', v)) : shown('defaultFee', rates2(rates.defaultFee) + ' ' + (settings.baseCurrency || 'CAD'))}
      </Row>
      {/* CD-14: the server prices the fee; staff may still change it on a
          deal. A cut past this line asks at Post: a warning the teller
          confirms, or a supervisor's PIN. Raising the fee never asks. */}
      <Row title="Fee discount warning" desc={owner ? 'A fee cut by more than this, against the shop fee, shows a warning before the deal posts. Every change is in the audit trail.' : RATES_FIELD}>
        {owner ? num('feeDiscountWarnPct', rates.feeDiscountWarnPct ?? 50, '%', v => setKey('feeDiscountWarnPct', v)) : shown('feeDiscountWarnPct', rates2(rates.feeDiscountWarnPct ?? 50) + '%')}
      </Row>
      <Row title="Past the warning" desc={owner ? 'Warn lets the teller post after they confirm (logged). Supervisor approves asks a supervisor, a manager or the owner for their PIN at the same till.' : RATES_FIELD}>
        {owner ? <span data-rates-field="feeDiscountApproval"><Seg value={rates.feeDiscountApproval === 'approve' ? 'approve' : 'warn'} onPick={v => setKey('feeDiscountApproval', v)} opts={[['warn', 'Warn only'], ['approve', 'Supervisor approves']]} /></span> : shown('feeDiscountApproval', rates.feeDiscountApproval === 'approve' ? 'Supervisor approves' : 'Warn only')}
      </Row>
      <GroupLabel note="Blank uses the default">Spread by currency</GroupLabel>
      <div className="text-[12.5px] mb-2" style={{ color: owner ? CD.mute : CD.ink, padding: '0 4px' }}>{owner ? 'Tight on liquid pairs, wider on exotics. We buy and sell are previewed live.' : RATES_FIELD}</div>
      <div className="overflow-hidden" style={{ border: `1px solid ${CD.line}`, borderRadius: 14, background: CD.panel }}>
        <table className="w-full text-sm border-collapse">
          <thead><tr style={{ background: CD.hover, color: CD.mute, fontFamily: 'Space Mono, monospace', letterSpacing: '0.12em' }} className="text-[9.5px] uppercase text-left">
            <th className="px-4 py-2.5 font-normal">Currency</th><th className="px-3 py-2.5 text-right font-normal">Spot · {quoteHome}</th><th className="px-3 py-2.5 text-right font-normal">Spread</th><th className="px-3 py-2.5 text-right font-normal">We buy</th><th className="px-4 py-2.5 text-right font-normal">We sell</th>
          </tr></thead>
          <tbody>{(CCY || []).filter(c => c !== quoteHome).map(c => {
            const spreads = rates.spreads || {};
            const mid = quoteHome === 'CAD' ? crossRate(c, 'CAD') : ((window.CDOS.homePerUnit && window.CDOS.homePerUnit(c)) || 0);
            const custom = spreads[c] != null && spreads[c] !== '';
            return (<tr key={c} style={{ borderTop: `1px solid ${CD.lineSoft}` }}>
              <td className="px-4 py-2 font-bold" style={{ color: CD.ink, fontFamily: 'Space Mono, monospace', fontSize: 13 }}>{c}</td>
              <td className="px-3 py-2 text-right" style={{ fontFamily: 'Space Mono, monospace', fontVariantNumeric: 'tabular-nums', fontSize: 12.5, color: CD.mute }}>{mid.toFixed(4)}</td>
              <td className="px-3 py-2 text-right">
                {owner ? <span data-rates-field={'spread-' + c} className="inline-flex items-center" style={{ border: `1px solid ${custom ? CD.ink : CD.line}`, borderRadius: 8, overflow: 'hidden', background: CD.panel }}>
                  <input type="number" step="0.1" value={spreads[c] ?? ''} onChange={e => { const v = e.target.value; setDraft({ ...rates, spreads: { ...(rates.spreads || {}), [c]: v === '' ? '' : +v } }); setNote(''); }} placeholder={String(+rates.defaultSpread || 1.5)} className="px-1.5 py-1.5 outline-none text-right bg-transparent" style={{ width: 56, fontFamily: 'Space Mono, monospace', fontSize: 12.5, fontVariantNumeric: 'tabular-nums' }} />
                  <span className="pr-2 text-[10.5px]" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>%</span>
                </span> : shown('spread-' + c, rates2(custom ? spreads[c] : (+rates.defaultSpread || 1.5)) + '%')}
              </td>
              <td className="px-3 py-2 text-right" style={{ fontFamily: 'Space Mono, monospace', fontVariantNumeric: 'tabular-nums', fontSize: 13, color: CD.flag }}>{buyUnitCad(c, rates).toFixed(4)}</td>
              <td className="px-4 py-2 text-right font-bold" style={{ fontFamily: 'Space Mono, monospace', fontVariantNumeric: 'tabular-nums', fontSize: 13, color: CD.green }}>{sellUnitCad(c, rates).toFixed(4)}</td>
            </tr>); })}</tbody>
        </table>
      </div>
      <GroupLabel note="Checked on every new deal">Margin guardrails</GroupLabel>
      <div className="text-[12.5px] mb-2" style={{ color: CD.mute, padding: '0 4px' }}>The New Transaction screen shows a live margin meter (FX spread + fee as a % of pay-in). Set the healthy target and the floor below which a teller must override.</div>
      <Row title="Healthy target" desc={owner ? 'At or above this, the meter reads green.' : RATES_FIELD}>
        {owner ? num('marginTargetPct', rates.marginTargetPct ?? 1, '%', v => setKey('marginTargetPct', v)) : shown('marginTargetPct', rates2(rates.marginTargetPct ?? 1) + '%')}
      </Row>
      <Row title="Minimum floor" desc={owner ? 'Below this, the deal is flagged red.' : RATES_FIELD}>
        {owner ? num('marginFloorPct', rates.marginFloorPct ?? 0.5, '%', v => setKey('marginFloorPct', v)) : shown('marginFloorPct', rates2(rates.marginFloorPct ?? 0.5) + '%')}
      </Row>
      <Row title="Below the floor" desc={owner ? 'Warn lets the teller post anyway (logged). Require override blocks the post until they confirm with a reason.' : RATES_FIELD}>
        {owner ? <span data-rates-field="marginEnforce"><Seg value={rates.marginEnforce || 'block'} onPick={v => setKey('marginEnforce', v)} opts={[['warn', 'Warn only'], ['block', 'Require override']]} /></span> : shown('marginEnforce', (rates.marginEnforce || 'block') === 'warn' ? 'Warn only' : 'Require override')}
      </Row>
      <GroupLabel>Pay-out</GroupLabel>
      <Row title="Round the customer pay-out" desc={owner ? 'Cash desks rarely hand out odd cents. Applied to the amount the customer receives.' : RATES_FIELD}>
        {owner ? <span data-rates-field="payoutRound" className="flex items-center gap-2 flex-wrap">
          <Seg value={rates.payoutRoundMode || 'nearest'} onPick={v => setKey('payoutRoundMode', v)} opts={[['down', 'Down'], ['nearest', 'Nearest'], ['up', 'Up']]} />
          {pick('payoutRoundTo', rates.payoutRoundTo ?? 0.01, v => setKey('payoutRoundTo', +v), roundTo, 116)}
        </span> : shown('payoutRound', (rates.payoutRoundMode || 'nearest') + ' ' + rates2(rates.payoutRoundTo ?? 0.01))}
      </Row>
      <Row title="Rate-lock duration" desc={owner ? 'How long a customer quote holds the quoted rate before it must be re-priced.' : RATES_FIELD}>
        {owner ? pick('rateLockMins', rates.rateLockMins || 15, v => setKey('rateLockMins', +v), [5, 10, 15, 30, 60].map(m => [m, m + ' minutes']), 130) : shown('rateLockMins', (rates.rateLockMins || 15) + ' minutes')}
      </Row>
      <div className="mt-4 p-3 text-[12px] leading-relaxed flex items-start gap-2" style={{ background: CD.panel, border: `1px solid ${CD.line}`, color: CD.mute, borderRadius: 12 }}><Ic n="coins" s={13} c={CD.mute} /><span>These prices drive every new deal in the Ledger. The spread booked at the counter is the spread that lands in <b style={{ color: CD.ink }}>Revenue &amp; Earnings</b>. Mid rates come from the <b style={{ color: CD.ink }}>Rate Board</b>.</span></div>
      {/* Save sits in a bar that stays in view at the foot of the panel,
          the way the design keeps its save bar. Every field above waits
          for it. A refused save shows its sentence above the button. */}
      {canSave && <div className="cd-rates-savebar" style={{ position: 'sticky', bottom: 16, zIndex: 5, marginTop: 18 }}>
        {note === 'refused' && line && <div data-rates-refusal role="status" className="mb-2 p-3 text-[12.5px]" style={{ background: 'var(--cd-chip)', color: CD.ink, border: `1px solid ${CD.line}`, borderRadius: 10 }}>{line}</div>}
        <div className="flex items-center justify-between" style={{ gap: 12, padding: '9px 9px 9px 16px', borderRadius: 13, background: CD.ink, color: 'var(--cd-on-ink)', boxShadow: '0 22px 50px -18px rgba(23,20,15,0.6)' }}>
          {note === 'saved' ? <span data-rates-saved className="text-[13px]">Saved</span> : <span className="text-[13px]" style={{ opacity: 0.75 }}>Changes on this page wait for Save.</span>}
          <button type="button" data-rates-save onClick={save} className="uppercase font-bold" style={{ background: '#1D6B45', color: '#ffffff', borderRadius: 9, border: 0, padding: '9px 15px', fontFamily: 'Space Mono, monospace', fontSize: 10.5, letterSpacing: '0.12em', cursor: 'pointer' }}>Save</button>
        </div>
      </div>}
    </div>);
  }

  function SettingsView({ perms, setPerms, settings, setSettings, me, transfersOn, serverRole, serverStaffId, log, tickerCfg, setTicker, branches, setBranches, branchMoves, setBranchMoves, jump, rows, setRows, clients, setClients, onOpenLedger, askPin, reqPin, station, onSignOut , moreRoom, setMoreRoom}) {
    const idvShop = window.CDOS.useIdvShop();
    const idvLeadText = window.CDOS.idvLead(idvShop);
    /* Re-render when the ledger's pack and lines arrive. Without this the
       compliance tab paints Canada's names and never replaces them. */
    const deskFacts = window.CDOS.useDeskFacts ? window.CDOS.useDeskFacts() : 0;
    /* A teller sign-in rewrites the shared preset. The rail follows the
       signed-in role, so a manager still sees their tabs after that. */
    const canSys = me.role === 'Owner' || me.role === 'Manager' || perms.Teller.canSettings;
    const pinOwner = serverRole ? serverRole === 'administrator' : me.role === 'Owner';
    const [tab, setTab] = useState(canSys ? 'business' : 'account');
    /* Where this session is signed in, for My account. An owner may sign
       in at any location; anyone else only at the ones on their record. */
    const [locAsk, setLocAsk] = useState(false);
    const hereBranch = station && (branches || []).find(b => b.id === station.branchId);
    const hereTill = hereBranch && (hereBranch.tills || []).find(t => t.id === station.tillId);
    const hereText = hereBranch ? hereBranch.name + (hereTill ? ' · ' + String(hereTill.name || '').replace(/\s+—.*/, '') : '') : '';
    const myRecord = (settings.employees || []).find(e => e.name === me.name);
    const myPlaces = me.role === 'Owner' ? (branches || []) : (branches || []).filter(b => myRecord && Array.isArray(myRecord.branches) && myRecord.branches.includes(b.id));
    const canChangeLocation = myPlaces.length > 1;
    const [packRev, setPackRev] = useState(0);
    const [addingLoc, setAddingLoc] = useState(false);   // enterprise Add-location modal (shared with Branch Network's rail)
    const [importing, setImporting] = useState(false);
    const [expOpts, setExpOpts] = useState({ range: 'all', includeVoid: false, cols: 'all' });
    const [exported, setExported] = useState(false);
    // nav search — filters the settings rail by label + per-tab keywords
    const [navQ, setNavQ] = useState('');
    const [empSel, setEmpSel] = useState(null);   // selected employee id — master/detail view
    // a PIN the owner has just issued, shown once so it can be read out
    const [newPin, setNewPin] = useState({});         // employee id → { pin } | { err }
    // what creating a sign-in did: where it was sent, or a temporary password to read out once
    const [newSignIn, setNewSignIn] = useState({});   // employee id → { detail, temp }
    // ---- server sign-in accounts (per-employee credentials) ----
    const [srvStaff, setSrvStaff] = useState(null);       // staffId → server account
    const [srvState, setSrvState] = useState('loading');  // loading | ok | offline | forbidden
    const [srvPw, setSrvPw] = useState('');               // temp-password draft in the open profile
    const [srvMsg, setSrvMsg] = useState('');
    const [srvBusy, setSrvBusy] = useState(false);
    const [pwForm, setPwForm] = useState(null);           // my own password change {cur,a,b,msg,busy}
    const [airside, setAirside] = useState(false);
    const [airsideMsg, setAirsideMsg] = useState('');
    useEffect(() => {
      let live = true;
      fetch('/api/ledger/branch-location', { credentials: 'same-origin' })
        .then((r) => (r.ok ? r.json() : null))
        .then((body) => { if (live && body) setAirside(!!body.airsideOrCasino); })
        .catch(() => {});
      return () => { live = false; };
    }, []);
    const saveAirside = async (next) => {
      setAirside(next);
      setAirsideMsg('');
      const res = await fetch('/api/ledger/branch-location', {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ airsideOrCasino: next }),
      });
      if (!res.ok) {
        setAirside(!next);
        setAirsideMsg('Could not save this counter.');
        return;
      }
      setAirsideMsg(next ? 'Every buy and sell at this counter needs ID.' : 'Saved.');
    };
    const SRV_ROLE = { 'Owner': 'administrator', 'Manager': 'branch_manager', 'Senior teller': 'supervisor', 'Cashier': 'teller', 'Trainee': 'teller' };
    const srvReload = () => {
      if (typeof fetch !== 'function' || window.location.protocol === 'file:') { setSrvState('offline'); return; }
      fetch('/api/staff', { credentials: 'same-origin' })
        .then(r => { if (r.status === 401 || r.status === 403) { setSrvState('forbidden'); return null; } if (!r.ok) { setSrvState('offline'); return null; } return r.json(); })
        .then(d => { if (!d) return; const m = {}; (d.staff || []).forEach(a => { m[a.staffId] = a; }); setSrvStaff(m); setSrvState('ok'); })
        .catch(() => setSrvState('offline'));
    };
    useEffect(() => { srvReload(); }, []);
    useEffect(() => { setSrvPw(''); setSrvMsg(''); setSrvBusy(false); }, [empSel]);
    const srvCall = async (method, url, body) => {
      const res = await fetch(url, { method, headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: body ? JSON.stringify(body) : undefined });
      const d = await res.json().catch(() => null);
      if (!res.ok) throw new Error((d && (d.detail || d.error)) || ('HTTP ' + res.status));
      return d;
    };
    // blocking or removing a person locally also shuts their server sign-in
    const srvSetActive = (code, active) => {
      const sid = (code || '').trim(); if (!sid || !srvStaff || !srvStaff[sid]) return;
      srvCall('PATCH', '/api/staff/' + encodeURIComponent(sid), { active }).then(srvReload).catch(() => {});
    };
    const [planMsg, setPlanMsg] = useState('');
    // Stripe is the commercial system of record. Card details never touch
    // CurrencyDesk; selecting a plan opens Stripe-hosted Checkout instead.
    const pickPlan = async (id) => {
      if ((settings.billingPlan || 'premium') === id) return;
      setPlanMsg('');
      if (typeof fetch !== 'function' || window.location.protocol === 'file:') { setPlanMsg('Billing is available in the hosted CurrencyDesk app.'); return; }
      try {
        const res = await fetch('/api/billing/checkout', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ plan: id, cycle: (settings.billingCycle || 'monthly'), idempotencyKey: crypto.randomUUID() }) });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data || !data.url) throw new Error((data && (data.detail || data.error)) || ('HTTP ' + res.status));
        window.location.assign(data.url);
      } catch (err) {
        setPlanMsg(err && err.message === 'billing_not_configured'
          ? 'Billing is being configured. Please contact CurrencyDesk support to change plans.'
          : 'Could not open secure checkout. Please try again or contact CurrencyDesk support.');
      }
    };
    const openBillingPortal = async () => {
      setPlanMsg('');
      try {
        const res = await fetch('/api/billing/portal', { method: 'POST', credentials: 'same-origin' });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data || !data.url) throw new Error((data && (data.detail || data.error)) || ('HTTP ' + res.status));
        window.location.assign(data.url);
      } catch (err) {
        setPlanMsg(err && err.message === 'no_billing_customer'
          ? 'Choose a plan first to begin secure billing setup.'
          : 'Could not open the secure billing portal. Please try again or contact CurrencyDesk support.');
      }
    };
    // ---- hosted public site (server-side tenant: slug + custom domain) ----
    const [siteInfo, setSiteInfo] = useState(null);    // { siteSlug, siteDomain } | null = unavailable
    const [siteDraft, setSiteDraft] = useState('');
    const [siteMsg, setSiteMsg] = useState('');
    const [siteBusy, setSiteBusy] = useState(false);
    const [pubMsg, setPubMsg] = useState('');
    const [pubBusy, setPubBusy] = useState(false);
    /* Read again each time Business profile is opened, so a change made
       on the rate page while this desk was open shows here. */
    useEffect(() => {
      if (tab !== 'business') return;
      if (typeof fetch !== 'function' || window.location.protocol === 'file:') return;
      fetch('/api/tenant', { credentials: 'same-origin' })
        .then(r => r.ok ? r.json() : null)
        .then(d => {
          if (!d || !d.tenant) return;
          setSiteInfo(d.tenant);
          setSiteDraft(d.tenant.siteDomain || '');
          // adopt whatever this tenant already published so switching shops
          // (York FX this week, another next week) shows THEIR live details,
          // not a stale local copy. Only fill blanks \u2014 never clobber unsaved edits.
          const cfg = d.tenant.siteConfig;
          /* Filling a blank shop field from the public site is a settings
             write. Only the owner may do that. */
          if (cfg && me.role === 'Owner') setSettings(s => {
            const patch = {};
            ['phone:bizPhone', 'email:bizEmail', 'address:bizAddress', 'city:bizCity', 'region:bizRegion', 'postal:bizPostal'].forEach(pair => {
              const [src, dst] = pair.split(':');
              if (cfg[src] && !s[dst]) patch[dst] = cfg[src];
            });
            if (Array.isArray(cfg.hours) && cfg.hours.length && !(Array.isArray(s.hours) && s.hours.length)) patch.hours = cfg.hours;
            /* Rates v2.5: the week (hours by day), into a blank like the
               rest, and when this desk first saw the published profile
               (siteConfigAt). After that, siteConfigAt moves only when this
               desk publishes or takes the profile, so a later change from
               the rate page editor shows as newer. */
            if (Array.isArray(cfg.week) && !Array.isArray(s.hoursWeek)) patch.hoursWeek = cfg.week;
            if (cfg.updatedAt && !s.siteConfigAt) patch.siteConfigAt = cfg.updatedAt;
            return Object.keys(patch).length ? { ...s, ...patch } : s;
          });
        });
    }, [tab]);
    // business hours: a template until the shop edits them; the editor and the
    // publisher both read this fallback so a fresh shop still ships sane hours
    /* Rates v2.5: hours by day are the source (the rate page's week:
       seven days, Sunday first, [opens, closes] in hours or null). The
       server makes the storefront's lines from them when they are
       published (server/src/rates/rate-page.ts hoursFromWeek), the same
       lines shown below. The template week is the old two template rows:
       Monday to Friday 9:30 am to 6 pm, Saturday and Sunday 10 am to 5 pm. */
    const WEEK_SEED = [[10, 17], [9.5, 18], [9.5, 18], [9.5, 18], [9.5, 18], [9.5, 18], [10, 17]];
    const week = Array.isArray(settings.hoursWeek) && settings.hoursWeek.length === 7 ? settings.hoursWeek
      : (siteInfo && siteInfo.siteConfig && Array.isArray(siteInfo.siteConfig.week) ? siteInfo.siteConfig.week : WEEK_SEED);
    const setWeek = (next) => setSettings(s => ({ ...s, hoursWeek: next }));
    /* A shop from before hours by day has its hours as text lines only.
       Until someone sets a day here, publishing keeps those lines rather
       than replacing them with the template week. */
    const weekKnown = (Array.isArray(settings.hoursWeek) && settings.hoursWeek.length === 7)
      || !!(siteInfo && siteInfo.siteConfig && Array.isArray(siteInfo.siteConfig.week));
    const textLines = (Array.isArray(settings.hours) && settings.hours.length ? settings.hours
      : (siteInfo && siteInfo.siteConfig && Array.isArray(siteInfo.siteConfig.hours) ? siteInfo.siteConfig.hours : []))
      .filter(h => h && String(h.days || '').trim() && String(h.hours || '').trim());
    const keepText = !weekKnown && textLines.length > 0;
    const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const clockOf = (v) => { const h = Math.floor(v), m = Math.round((v - h) * 60), h12 = h % 12 || 12; return h12 + (m ? ':' + String(m).padStart(2, '0') : '') + (h < 12 || h === 24 ? ' am' : ' pm'); };
    const weekLines = (w) => { const order = [1, 2, 3, 4, 5, 6, 0], key = (d) => (d ? d[0] + '-' + d[1] : 'closed'), out = []; let i = 0;
      while (i < 7) { let j = i; while (j + 1 < 7 && key(w[order[j + 1]]) === key(w[order[i]])) j++; const d = w[order[i]];
        out.push({ days: i === j ? DAY_NAMES[order[i]] : DAY_SHORT[order[i]] + ' to ' + DAY_SHORT[order[j]], hours: d ? clockOf(d[0]) + ' to ' + clockOf(d[1]) : 'Closed' }); i = j + 1; }
      return out; };
    const TIME_OPTS = []; for (let t = 6; t <= 23.5; t += 0.5) TIME_OPTS.push(t);
    /* The rate page editor published newer contact details or hours than
       this desk last took or published (a manager's change, or another
       desk's): say so, and ask before publishing over them. */
    const published = siteInfo && siteInfo.siteConfig;
    const serverNewer = !!(published && published.updatedAt && settings.siteConfigAt && published.updatedAt > settings.siteConfigAt);
    const usePublished = () => {
      if (!published) return;
      setSettings(s => ({ ...s,
        bizPhone: published.phone || '', bizEmail: published.email || '', bizAddress: published.address || '', bizCity: published.city || '',
        bizRegion: published.region || '', bizPostal: published.postal || '',
        ...(Array.isArray(published.hours) ? { hours: published.hours } : {}),
        ...(Array.isArray(published.week) ? { hoursWeek: published.week } : {}),
        siteConfigAt: published.updatedAt }));
      log('Public site', 'took the published contact & hours');
    };
    // one source of truth: the same phone/email/address/hours the desk shows
    // are what the public site publishes
    const publishSiteConfig = () => {
      if (serverNewer && !window.confirm('Your rate page has newer contact details or hours than these. Publish these over them?')) return;
      setPubBusy(true); setPubMsg('');
      /* The week goes, and the server makes the hours lines from it; a
         shop that has only text lines keeps them until a day is set. */
      const body = { siteConfig: {
        phone: settings.bizPhone || '', email: settings.bizEmail || '',
        address: settings.bizAddress || '', city: settings.bizCity || '', region: settings.bizRegion || '', postal: settings.bizPostal || '',
        ...(keepText ? { hours: textLines } : { week }),
      } };
      fetch('/api/tenant', { method: 'PATCH', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body) })
        .then(async r => {
          const d = await r.json().catch(() => null);
          if (r.ok) {
            setSiteInfo(d.tenant ? { ...siteInfo, ...d.tenant } : siteInfo);
            const cfg = d.tenant && d.tenant.siteConfig;
            if (cfg) setSettings(s => ({ ...s, hours: cfg.hours || s.hours, ...(keepText ? {} : { hoursWeek: week }), siteConfigAt: cfg.updatedAt }));
            setPubMsg('Published \u2014 the site shows this now.'); log('Public site', 'contact & hours published');
          }
          else if (r.status === 401 || r.status === 403) setPubMsg('Only a manager or the owner can publish site details.');
          else setPubMsg((d && d.detail) || 'Couldn\u2019t publish (' + r.status + ').');
        })
        .catch(() => setPubMsg('Server unreachable \u2014 publish from the live desk.'))
        .then(() => setPubBusy(false));
    };
    const saveSiteDomain = () => {
      const domain = siteDraft.trim().toLowerCase() || null;
      setSiteBusy(true); setSiteMsg('');
      fetch('/api/tenant', { method: 'PATCH', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ siteDomain: domain }) })
        .then(async r => {
          const d = await r.json().catch(() => null);
          if (r.ok) { setSiteInfo(d.tenant); setSiteDraft(d.tenant.siteDomain || ''); setSiteMsg(d.tenant.siteDomain ? 'Saved — point your DNS and the site answers on it.' : 'Domain disconnected.'); log('Public site', d.tenant.siteDomain ? 'domain ' + d.tenant.siteDomain : 'domain disconnected'); }
          else if (r.status === 401 || r.status === 403) setSiteMsg('Only the owner account can change the site domain.');
          else setSiteMsg((d && d.detail) || 'Couldn\u2019t save (' + r.status + ').');
        })
        .catch(() => setSiteMsg('Server unreachable \u2014 try again on the live desk.'))
        .then(() => setSiteBusy(false));
    };
    const changeMyPassword = async () => {
      if (!pwForm) return;
      if (pwForm.a.length < 8) { setPwForm(f => ({ ...f, msg: 'New password needs at least 8 characters.' })); return; }
      if (pwForm.a !== pwForm.b) { setPwForm(f => ({ ...f, msg: 'The two new entries don\u2019t match.' })); return; }
      setPwForm(f => ({ ...f, busy: true, msg: 'Saving\u2026' }));
      try {
        const res = await fetch('/api/auth/change-password', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ currentPassword: pwForm.cur, newPassword: pwForm.a }) });
        if (res.status === 401) { setPwForm(f => ({ ...f, busy: false, msg: 'Current password is wrong.' })); return; }
        if (!res.ok) { setPwForm(f => ({ ...f, busy: false, msg: 'Couldn\u2019t save (' + res.status + ') \u2014 try again.' })); return; }
      } catch (e2) { setPwForm(f => ({ ...f, busy: false, msg: 'Server unreachable \u2014 password changes need the live desk.' })); return; }
      log('Password changed', 'sign-in password');
      setPwForm({ cur: '', a: '', b: '', msg: 'Password changed.', busy: false });
      setTimeout(() => setPwForm(null), 1600);
    };
    const NAV_KEYWORDS = { account: 'profile password pin two-step notifications theme appearance dark light', desk: 'dock ticker length text size more room logo', deals: 'hold held rate lock keep', 'signin-methods': 'passkey sign-in login', business: 'logo msb fintrac reporting entity name address', locations: 'locations tills branch till teller station', localization: 'currency timezone date time format region', compliance: 'kyc verification threshold lctr aggregation structuring sanctions retention nudge quick check reverify escalate jurisdiction fintrac fincen partner code', 'accepted-ids': 'kyc identification documents passport driver licence photo id national card health card business number', billing: 'billing plan subscription invoice provider kyc partner code seats stripe', payment: 'card visa mastercard billing email', ledger: 'import csv excel duplicate', till: 'cash drawer count denomination variance tolerance reconcile blind handoff close day float', transfers: 'remittance corridor beneficiary eft eftr threshold cross-border reporting settlement purpose', cheques: 'cheque check clearing hold fee schedule nsf risk minimum days', clients: 'kyc risk id expiry email phone contact', rates: 'rates fees spread margin fee floor rounding rate lock provider commission', vault: 'cash floor reserve stock low valuation cost', receipts: 'print header footer disclaimer logo', tagged: 'auto tag follow-up review', ticker: 'tape scroll speed flags', employees: 'staff team seats accounts apps roles', permissions: 'roles presets permissions staff teller handoff drawer count' };
    const navMatch = (id, label) => { const q = navQ.trim().toLowerCase(); if (!q) return true; return (label + ' ' + (NAV_KEYWORDS[id] || '')).toLowerCase().includes(q); };
    /* "Reset demo data" IS GONE, and it is worth saying why rather than
       leaving a gap somebody fills back in.

       It cleared every cdos_ key and called location.reload(). The reload
       fires beforeunload, and the persistence bridge flushes on
       beforeunload with keepalive:true — so the now-empty snapshot raced
       the navigation to the server. One of two things happened, decided by
       a race nobody could see: the flush landed and the tenant's server
       document was erased — clients, filings, settings, all of it,
       permanently — or the flush lost and the button appeared to do
       nothing at all.

       So it was a non-deterministic wipe of real customer data behind a
       word that said "demo". And there is no demo data left to reset: the
       seeded book, clients, baseline and shifts were deleted when the
       screens moved onto the ledger.

       A desk that genuinely wants a shop full of believable data for a
       sales demo needs a DEMO TENANT — provisioned server-side, with real
       ledger rows somebody can post against and void — not a button that
       stuffs fiction into a real desk's browser and calls the difference a
       reset. That is a feature, and it belongs to whoever runs the
       platform, not to a shop's Settings screen. */
    // appearance (light / dark / auto) — persisted per device by the theme controller
    const [appearance, setAppearance] = useState(() => (window.CDOS.theme ? window.CDOS.theme.get() : 'light'));
    const pickAppearance = (v) => { if (window.CDOS.theme) window.CDOS.theme.set(v); setAppearance(v); log('Appearance changed', v === 'auto' ? 'auto (follow system)' : v + ' mode'); };
    const [addingCard, setAddingCard] = useState(false);
    const [cardDraft, setCardDraft] = useState({ num: '', exp: '', cvc: '', name: '', postal: '' });
    const [icfg, setIcfg] = useState(() => (window.CDOS.importCfg ? window.CDOS.importCfg.load() : {}));
    const setIc = (patch, note) => { const next = window.CDOS.importCfg ? window.CDOS.importCfg.save(patch) : Object.assign({}, icfg, patch); setIcfg(next); if (note) log('Import setting changed', note); };
    useEffect(() => { if (jump && jump.t) setTab(jump.t); }, [jump && jump.n]);
    useEffect(() => {
      if (tab !== "compliance") return;
      const field = document.getElementById("compliance-officer-field");
      if (field) field.scrollIntoView({ block: "center" });
    }, [tab, jump && jump.n]);
    // jurisdiction follows Localization: when the operating country resolves to exactly
    // one regulator pack, apply it automatically so the picker, threshold and codes agree.
    useEffect(() => {
      const pack = window.CDOS.deskPack ? window.CDOS.deskPack() : null;
      const baseline = !!(pack && (pack.baseline === true || pack.kind === 'baseline')) || !!(settings.baselineRules && !pack);
      /* A desk the ledger has already named does not get Canada's pack
         written over it because the country field was blank. */
      if (pack && pack.packId) return;
      if (baseline) return;
      const REG = ((window.CDOS._compliance || {}).REGIMES) || {};
      const mc = settings.bizCountry || '';
      if (!mc) return;
      const match = Object.values(REG).filter(r => r.country === mc);
      if (match.length === 1 && settings.regime !== match[0].id) {
        const r = match[0];
        setSettings(s => ({ ...s, regime: r.id, threshold: r.threshold, baseCurrency: r.currency, idRequiredOver: r.idAt, aggHours: r.aggHours }));
      }
    }, [settings.bizCountry, settings.baselineRules, deskFacts]);
    // ---- ledger export (moved out of the Ledger toolbar; full-book download with options) ----
    const cadOfX = (a, c) => {
      const home = (window.CDOS.deskHomeCcy && window.CDOS.deskHomeCcy()) || 'CAD';
      if (home === 'CAD') return c === 'CAD' ? (+a || 0) : (+a || 0) / (crossRate('CAD', c) || 1);
      if (c === home) return +a || 0;
      const per = window.CDOS.homePerUnit ? window.CDOS.homePerUnit(c) : 0;
      return per ? (+a || 0) * per : 0;
    };
    const expList = (() => { const list = rows || []; const today = window.CDOS.deskDay(Date.now(), (window.CDOS.branchZone && window.CDOS.branchZone()) || 'America/Toronto'); const ym = today.slice(0, 7), yy = today.slice(0, 4); let l = expOpts.range === 'month' ? list.filter(r => String(r.date || '').slice(0, 7) === ym) : expOpts.range === 'year' ? list.filter(r => String(r.date || '').slice(0, 4) === yy) : list.slice(); if (!expOpts.includeVoid) l = l.filter(r => r.status !== 'void'); return l; })();
    const exportLedger = () => {
      const esc = (v) => { const s = String(v == null ? '' : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
      const full = expOpts.cols === 'all';
      const valueHead = ((window.CDOS.deskHomeCcy && window.CDOS.deskHomeCcy()) || 'CAD') + ' value';
      const head = full ? ['Ref', 'Date', 'Time', 'Customer', 'Type', 'InCcy', 'InAmt', 'Rate', 'OutCcy', 'OutAmt', 'Fee', valueHead, 'Teller', 'Status', 'Filed', 'Notes'] : ['Ref', 'Date', 'Customer', 'Type', 'Pay-in', 'Pay-out', 'Fee', valueHead];
      const lines = expList.map(x => { const cad = cadOfX(x.inAmt, x.inCcy).toFixed(2); return (full
        ? [x.ref, x.date, x.time, x.customer, x.type, x.inCcy, x.inAmt, x.rate, x.outCcy, x.outAmt, x.fee, cad, x.teller, x.status, x.filed ? (x.filedInfo && x.filedInfo.ref || 'yes') : '', x.notes]
        : [x.ref, x.date, x.customer, x.type, (x.inAmt + ' ' + x.inCcy), (x.outAmt + ' ' + x.outCcy), x.fee, cad]).map(esc).join(','); });
      const blob = new Blob([[head.join(','), ...lines].join('\n')], { type: 'text/csv' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'ledger-' + window.CDOS.deskDay(Date.now(), (window.CDOS.branchZone && window.CDOS.branchZone()) || 'America/Toronto') + '.csv'; a.click();
      log && log('Ledger exported', expList.length + ' rows · ' + expOpts.range + (expOpts.includeVoid ? ' · incl. voided' : ''));
      setExported(true); setTimeout(() => setExported(false), 1800);
    };
    // exporting the whole book is a sensitive action — gate it behind the operator's PIN
    const exportLedgerGated = () => {
      const need = askPin && (!reqPin || reqPin(me.name));
      if (need) askPin({ title: 'Confirm export', sub: 'Enter your PIN to download the ledger', name: me.name, onOk: exportLedger });
      else exportLedger();
    };
    const inits = (n) => (n || '?').split(/[ .]+/).filter(Boolean).map(x => x[0]).join('').slice(0, 2).toUpperCase();
    // a staff member can ALWAYS manage their own profile; system + app settings need canSettings
    const myProf = (settings.staff && settings.staff[me.name]) || {};
    const setProf = (k, v) => setSettings(s => ({ ...s, staff: { ...(s.staff || {}), [me.name]: { ...((s.staff || {})[me.name] || {}), [k]: v } } }));
    // the signed-in user's own account record — holds their transaction PIN
    const myEmp = (settings.employees || []).find(e => e.name === me.name) || null;
    // the PIN itself is set on the server; this only writes the line in the log
    const setMyPin = () => log('Transaction PIN', 'PIN set');

    const set = (k, v, note) => { setSettings(s => ({ ...s, [k]: v })); if (note) log('Setting changed', note); };
    const toggleSet = (k, label) => { setSettings(s => ({ ...s, [k]: !s[k] })); log('Setting changed', `${label} · ${!settings[k] ? 'on' : 'off'}`); };
    const togglePerm = (k) => { setPerms(p => ({ ...p, Teller: { ...p.Teller, [k]: !p.Teller[k] } })); log('Permission changed', `Teller · ${k}`); };
    const base = settings.baseCurrency || 'CAD';
    /* The logo goes on every receipt and into the desk's saved state on
       every write, so a full-resolution upload is a second standing
       contributor to the four-megabyte ceiling after ID scans. Same
       intake, same refusal. */
    const [logoErr, setLogoErr] = useState('');
    const uploadLogo = async (file) => {
      const taken = await window.CDOS.intakeIdImage(file);
      if (!taken.ok) { setLogoErr(taken.why); return; }
      setLogoErr(''); set('logo', taken.dataUrl, 'business logo');
    };
    // ---- locations / tills / people setup (single source: branches) ----
    const setBranchF = (id, patch) => setBranches && setBranches(list => list.map(b => b.id === id ? { ...b, ...patch } : b));
    const removeBranchF = (id) => setBranches && setBranches(list => list.length > 1 ? list.filter(b => b.id !== id) : list);
    const addBranchF = () => setBranches && setBranches(list => [...list, { id: 'b' + Date.now(), name: 'New location', code: 'LOC-' + ((list ? list.length : 0) + 1), city: '', status: 'open', dealsToday: 0, volToday: 0, tills: [{ id: 't' + Date.now(), name: 'Till 1', teller: '', status: 'open', cash: { [(window.CDOS.deskHomeCcy && window.CDOS.deskHomeCcy()) || 'CAD']: 0 } }] }]);
    const setTillF = (bId, tId, patch) => setBranches && setBranches(list => list.map(b => b.id === bId ? { ...b, tills: (b.tills || []).map(t => t.id === tId ? { ...t, ...patch } : t) } : b));
    const removeTillF = (bId, tId) => setBranches && setBranches(list => list.map(b => b.id === bId ? { ...b, tills: (b.tills || []).length > 1 ? b.tills.filter(t => t.id !== tId) : b.tills } : b));
    const addTillF = (bId) => setBranches && setBranches(list => list.map(b => { if (b.id !== bId) return b; const n = (b.tills || []).length + 1; return { ...b, tills: [...(b.tills || []), { id: 't' + Date.now(), name: 'Till ' + n, teller: '', status: 'open', cash: { [(window.CDOS.deskHomeCcy && window.CDOS.deskHomeCcy()) || 'CAD']: 0 } }] }; }));

    /* shared controls live at module scope (stable identity → inputs keep
       focus). Value-bearing ones read this via SettingsCtx, provided below. */
    /* `setSettings` and `log` ride along for DeskThresholdRows, which
       writes the LEDGER and only mirrors the result here — see its
       header. Everything else in the context is unchanged. */

    const CAPS = [['canDelete', 'Void transactions', 'Reverse a posted record (with a reason).'], ['canExport', 'Export & generate reports', 'CSV export and printable reports.'], ['canViewReports', 'View Dashboard, Reports & Vault', 'Access aggregated figures.'], ['canCloseDay', 'Close out the day', 'Reconcile the drawers and lock / open the trading day.'], ['canEditKYC', 'Edit clients & KYC', 'Create contacts and edit ID details.'], ['canSettings', 'Open Settings', 'Change this configuration.']];
    const quoteHome = (() => { const p = window.CDOS.deskPack && window.CDOS.deskPack(); return (p && p.homeCurrency) || 'CAD'; })();
    const FXC = (typeof CUR !== 'undefined' ? CUR : []).filter(c => c.code !== 'CAD' && c.code !== quoteHome);
    const hidden = tickerCfg.hidden || [];
    const setT = (patch, note) => { setTicker(t => ({ ...t, ...patch })); if (note) log('Ticker updated', note); };
    const toggleCcy = (code) => setT({ hidden: hidden.includes(code) ? hidden.filter(c => c !== code) : [...hidden, code] }, code);

    /* Shop, compliance, localization, billing, payment, and role presets
       are the owner's. Search does not offer them to anyone else. The
       server still refuses the write. */
    const ownerDesk = me.role === 'Owner';
    const ownerOnlyTab = { business: 1, localization: 1, compliance: 1, billing: 1, payment: 1, permissions: 1, 'signin-methods': 1 };
    const signInOn = !!(window.CDOS.signInAdapter && window.CDOS.signInAdapter.anyOn(window.CDOS.signInAdapter.flagsFromWindow(window)));
    /* The rail follows the Settings design file: most-used first, Rate
       board at the top, your own account and desk at the bottom. Accepted
       IDs, Payment methods and Sign-in methods are not in the design's
       rail; they stay, each beside the section it belongs with. */
    const NAV_GROUPS = canSys ? [
      ['Pricing', [
        ['rates', 'Rate board', 'rateboard'],
        ['ticker', 'Ticker tape', 'tickertape'],
      ]],
      ['At the counter', [
        ['deals', 'Deals', 'coins'],
        ['till', 'Cash drawer', 'tilldrawer'],
        ['vault', 'Cash on hand · Vault', 'vaultsafe'],
        ['receipts', 'Receipts', 'receipt'],
        ['transfers', 'Transfers', 'transferarrows'],
        ['cheques', 'Cheques', 'cheque'],
      ]],
      ['Clients & compliance', [
        ['clients', 'Clients · KYC', 'clientskyc'],
        ['compliance', 'Compliance & jurisdiction', 'complianceshield'],
        /* Not owner-only: a manager sees the list read-only, because
           the pickers they use follow it. Only the owner can switch. */
        ['accepted-ids', 'Accepted IDs', 'id'],
        ['tagged', 'Tagged', 'taggedbookmark'],
      ]],
      ['Branches & team', [
        ['locations', 'Branch network', 'branchnet'],
        ['employees', 'Employees', 'users'],
        ['permissions', 'Role presets', 'rolepresets'],
        ...(signInOn ? [['signin-methods', 'Sign-in methods', 'lock']] : []),
      ]],
      ['Reports & tools', [
        ['ledger', 'Ledger', 'ledgerbook'],
        ['texts', 'Texts · SMS', 'telegraphbubble'],
      ]],
      ['Business', [
        ['business', 'Business profile', 'storefront'],
        ['localization', 'Localization', 'globe'],
        ['billing', 'Billing & payment', 'card'],
        ['payment', 'Payment methods', 'wallet'],
      ]],
      ['You', [
        ['desk', 'Desk layout', 'desklayout'],
        ['account', 'My account', 'id'],
      ]],
    ] : [
      /* A cashier does not get the rest of this rail. They can open
         Rate board and read the locked prices. */
      ['Pricing', [
        ['rates', 'Rate board', 'rateboard'],
      ]],
      ['You', [
        ['desk', 'Desk layout', 'desklayout'],
        ['account', 'My account', 'id'],
      ]],
    ];
    const visibleNav = NAV_GROUPS
      .map(([group, items]) => [group, items.filter(([id]) => ownerDesk || !ownerOnlyTab[id])])
      .filter(([, items]) => items.length);
    useEffect(() => { if (!ownerDesk && ownerOnlyTab[tab]) setTab('account'); }, [tab, ownerDesk]);
    /* The page header's eyebrow is the rail group of the open section. */
    const tabGroup = ((NAV_GROUPS.find(([, items]) => items.some(([id]) => id === tab)) || [])[0]) || '';
    const ctxVal = { settings, set, base, setSettings, log, group: tabGroup };
    /* My account opens from the card at the top of the rail, so in the
       list it shows only when a search finds it. */
    const inList = (id, label) => navMatch(id, label) && (id !== 'account' || !!navQ.trim());
    const anyHit = visibleNav.some(([, items]) => items.some(([id, label]) => inList(id, label)));

    return (<SettingsCtx.Provider value={ctxVal}><div className="flex settings-shell" style={{ height: '100%' }}>
      {/* nav rail */}
      <div className="flex-none overflow-auto settings-nav" style={{ width: 262, padding: '14px 12px 20px', borderRight: `1px solid ${CD.line}`, background: 'var(--cd-paper)' }}>
        <div className="relative">
          <span className="absolute grid place-items-center pointer-events-none" style={{ left: 11, top: 0, bottom: 0 }}><Ic n="search" s={15} c={CD.faint} /></span>
          <input value={navQ} onChange={e => setNavQ(e.target.value)} placeholder="Search settings…" aria-label="Search settings" className="w-full outline-none text-[13.5px]" style={{ padding: '10px 32px 10px 33px', borderRadius: 11, border: `1px solid ${CD.line}`, background: CD.panel, color: CD.ink }} />
          {navQ && <button onClick={() => setNavQ('')} aria-label="Clear search" className="absolute grid place-items-center" style={{ right: 8, top: 0, bottom: 0, color: CD.faint }}><Ic n="x" s={13} c={CD.faint} /></button>}
        </div>
        <button onClick={() => setTab('account')} className="w-full flex items-center text-left" style={{ gap: 10, marginTop: 10, padding: '10px 11px', borderRadius: 12, background: CD.panel, border: `1px solid ${tab === 'account' ? CD.green : CD.line}`, boxShadow: tab === 'account' ? '0 0 0 3px var(--cd-green-soft)' : 'none', transition: 'border-color .18s ease, box-shadow .18s ease' }}>
          <span className="grid place-items-center flex-none" style={{ width: 34, height: 34, borderRadius: '50%', background: CD.ink, color: 'var(--cd-on-ink)', fontSize: 11, fontWeight: 700, fontFamily: 'Space Mono, monospace' }}>{inits(me.name)}</span>
          <span className="min-w-0 flex-1">
            <span className="block text-[13.5px] font-bold truncate" style={{ color: CD.ink }}>{me.name}</span>
            <span className="block text-[11.5px] truncate" style={{ color: CD.mute, marginTop: 1 }}>{me.role} · My account</span>
          </span>
          <Ic n="chev" s={14} c={CD.faint} />
        </button>
        <div className="flex flex-col" style={{ gap: 1, marginTop: 12 }}>
        {visibleNav.map(([group, items], gi) => {
          const shownItems = items.filter(([id, label]) => inList(id, label));
          if (!shownItems.length) return null;
          return (
          <div key={group}>
            <div className="uppercase font-bold" style={{ fontFamily: 'Space Mono, monospace', fontSize: 9, letterSpacing: '0.16em', color: CD.faint, padding: gi ? '14px 10px 6px' : '2px 10px 6px' }}>{group}</div>
            {shownItems.map(([id, label, icon]) => { const on = tab === id; return (
              <button key={id} onClick={() => setTab(id)} {...(id === 'desk' ? { 'data-settings-desk': true } : {})} className={'cd-snav-item w-full flex items-center text-left' + (on ? ' is-active' : '')} style={{ gap: 10, padding: '8px 10px', marginBottom: 1, border: 0, borderRadius: 10, fontSize: 13.5, fontWeight: on ? 700 : 500, lineHeight: 1.25, background: on ? CD.ink : 'transparent', color: on ? 'var(--cd-on-ink)' : CD.ink, transition: 'background .18s ease, color .18s ease' }}>
                <span className="grid place-items-center flex-none" style={{ width: 20 }}><NavIc n={icon} /></span>
                <span className="flex-1 min-w-0">{label}</span>
              </button>); })}
          </div>
        ); })}
        {navQ.trim() && !anyHit && <div className="text-[13px]" style={{ padding: '16px 10px', color: CD.faint }}>Nothing matches “{navQ.trim()}”.</div>}
        </div>
      </div>

      {/* panels */}
      <div className="flex-1 overflow-auto settings-panel" style={{ minWidth: 0 }}>
        <div className="settings-panel-in" style={{ maxWidth: 820, padding: '26px 32px 110px' }}>

        {tab === 'deals' && <DealsPanel settings={settings} owner={pinOwner} onRates={() => setTab('rates')} />}
        {tab === 'desk' && <DeskLayoutPanel settings={settings} setSettings={setSettings} me={me} moreRoom={!!moreRoom} setMoreRoom={setMoreRoom} onTicker={canSys ? () => setTab('ticker') : null} />}

        {tab === 'account' && (<div>
          <SectionTitle icon="id" title="My account" sub="Just you. Your sign-in, your PIN and what you get told about. Everyone on the desk has their own copy of this page." />
          <GroupLabel>Profile</GroupLabel>
          <Field row label="Full name" desc="Your sign-in identity, set by the owner."><input value={me.name} disabled className="w-full text-[13.5px] px-3 py-2 outline-none" style={{ ...inSty, background: CD.lineSoft, color: CD.mute }} /></Field>
          <Field row label="Role" desc="Set by the owner."><input value={me.role} disabled className="w-full text-[13.5px] px-3 py-2 outline-none" style={{ ...inSty, background: CD.lineSoft, color: CD.mute }} /></Field>
          <Field row label="Work email"><input value={myProf.email || ''} onChange={e => setProf('email', e.target.value)} placeholder="you@business.com" className="w-full text-[13.5px] px-3 py-2 outline-none" style={inSty} /></Field>
          <Field row label="Mobile phone"><input value={myProf.phone || ''} onChange={e => setProf('phone', e.target.value)} placeholder="(416) 555-0000" className="w-full text-[13.5px] px-3 py-2 outline-none" style={inSty} /></Field>
          {hereText && <div data-signed-in-at className="cd-srow flex items-center justify-between flex-wrap" style={{ gap: 16 }}>
            <div className="min-w-0" style={{ flex: '1 1 230px' }}>
              <div className="text-[14px] font-bold" style={{ color: CD.ink }}>Signed in at</div>
              <div className="text-[12.5px] mt-[3px]" style={{ color: CD.mute, lineHeight: 1.5 }}>{canChangeLocation ? 'One location per sign-in. To work from another, you sign out and choose it when you sign back in.' : (me.role === 'Owner' ? 'This business has one location.' : 'This is the one location you are assigned to.')}</div>
            </div>
            <div className="flex items-center flex-wrap justify-end" style={{ gap: 12 }}>
              <span className="text-[13.5px]" style={{ color: CD.mute }}>{hereText}</span>
              {canChangeLocation && onSignOut && <button type="button" onClick={() => setLocAsk(true)} className="text-[12.5px] font-semibold flex-none" style={{ minHeight: 36, padding: '0 13px', borderRadius: 9, border: `1px solid ${CD.line}`, background: 'var(--cd-panel)', color: CD.mute, cursor: 'pointer' }}>Change location…</button>}
            </div>
          </div>}
          {locAsk && <ChangeLocationAsk here={hereText} onCancel={() => setLocAsk(false)} onSignOut={() => { setLocAsk(false); onSignOut(); }} />}

          <GroupLabel>Security</GroupLabel>
          <div className="cd-srow flex items-start justify-between flex-wrap" style={{ gap: 16 }}>
            <div className="min-w-0" style={{ flex: '1 1 230px' }}><div className="text-[14px] font-bold" style={{ color: CD.ink }}>Sign-in password</div><div className="text-[12.5px] mt-[3px]" style={{ color: CD.mute, lineHeight: 1.5 }}>Only you know it. Changing it signs out your other devices.</div></div>
            <div className="flex justify-end" style={{ flex: pwForm ? '1 1 240px' : 'none' }}>
              {!pwForm ? (
                <button onClick={() => setPwForm({ cur: '', a: '', b: '', msg: '', busy: false })} className="text-[12.5px] font-semibold" style={{ minHeight: 36, padding: '0 13px', borderRadius: 9, border: `1px solid ${CD.line}`, background: 'var(--cd-panel)', color: CD.mute, cursor: 'pointer' }}>Change password…</button>
              ) : (
                <div className="w-full" style={{ maxWidth: 300 }}>
                  <input type="password" autoComplete="current-password" value={pwForm.cur} onChange={ev => setPwForm(f => ({ ...f, cur: ev.target.value }))} placeholder="Current password" className="w-full text-[12.5px] px-3 py-2 outline-none mb-1.5" style={inSty} />
                  <input type="password" autoComplete="new-password" value={pwForm.a} onChange={ev => setPwForm(f => ({ ...f, a: ev.target.value }))} placeholder="New password · min 8 chars" className="w-full text-[12.5px] px-3 py-2 outline-none mb-1.5" style={inSty} />
                  <input type="password" autoComplete="new-password" value={pwForm.b} onChange={ev => setPwForm(f => ({ ...f, b: ev.target.value }))} placeholder="Repeat new password" className="w-full text-[12.5px] px-3 py-2 outline-none mb-1.5" style={inSty} />
                  {pwForm.msg && <div className="text-[11.5px] mb-1.5" style={{ color: pwForm.msg === 'Password changed.' ? CD.green : CD.flag }}>{pwForm.msg}</div>}
                  <div className="flex gap-2 justify-end">
                    <button onClick={() => setPwForm(null)} className="text-[12.5px] font-semibold" style={{ minHeight: 36, padding: '0 13px', borderRadius: 9, border: `1px solid ${CD.line}`, background: 'var(--cd-panel)', color: CD.mute, cursor: 'pointer' }}>Cancel</button>
                    <button disabled={pwForm.busy} onClick={changeMyPassword} className="text-[12.5px] font-semibold" style={{ minHeight: 36, padding: '0 13px', borderRadius: 9, background: CD.ink, color: 'var(--cd-on-ink)', opacity: pwForm.busy ? 0.5 : 1 }}>Save</button>
                  </div>
                </div>
              )}
            </div>
          </div>
          <Row title="Two-step verification" desc="Require an SMS code when you sign in."><Sw on={myProf.twoFA !== false} click={() => setProf('twoFA', !(myProf.twoFA !== false))} /></Row>
          <div className="cd-srow pin-issue-row">
            <div className="pin-issue-copy"><div className="text-[14px] font-bold" style={{ color: CD.ink }}>Transaction PIN</div><div className="text-[12.5px] mt-[3px]" style={{ color: CD.mute, lineHeight: 1.5 }}>A 4-digit PIN to take a till, switch accounts, and void a deal. It is separate from your sign-in password. A manager issues your first one. You change it the first time you use it.</div></div>
            <div className="pin-issue-actions">{myEmp ? <PinSetter onSave={setMyPin} /> :<span className="text-[12.5px]" style={{ color: CD.mute }}>Available once your account is set up</span>}</div>
          </div>
          <Row title="Ask for my PIN before a void" desc="Extra confirmation before reversing a record."><Sw on={!!myProf.pinOnVoid} click={() => setProf('pinOnVoid', !myProf.pinOnVoid)} /></Row>

          <GroupLabel>Notifications</GroupLabel>
          <Row title="Compliance alerts" desc="Flagged deals, screening hits and filings."><Sw on={myProf.notifyCompliance !== false} click={() => setProf('notifyCompliance', !(myProf.notifyCompliance !== false))} /></Row>
          <Row title="Daily summary" desc="End-of-day volume and earnings recap."><Sw on={!!myProf.notifyDaily} click={() => setProf('notifyDaily', !myProf.notifyDaily)} /></Row>

          <GroupLabel>Appearance</GroupLabel>
          <Row title="Theme" desc="How CurrencyDesk looks on this workstation, the lock screen included. Receipts and filed reports always print on paper white. Match system follows your computer's setting."><Seg value={appearance} onPick={pickAppearance} opts={[['light', 'Light'], ['dark', 'Dark'], ['auto', 'Match system']]} /></Row>
          <p className="mt-4 text-[11px]" style={{ color: CD.faint }}>To sign in as a different staff member, use the avatar menu in the top bar.{!canSys && ' System & app settings are managed by an owner.'}</p>
        </div>)}

        {tab === 'billing' && (() => {
          const PLANS = [
            { id: 'basic', name: 'Rates', price: 299, tag: 'Rate board only', feat: ['Live buy/sell Rate Board', 'Published customer storefront', 'Scrolling ticker tape', 'Single location', 'Email support'], excl: ['Ledger, Transfers & Cheques', 'Compliance & KYC', 'AI Assistant'] },
            { id: 'pro', name: 'Full System', price: 599, tag: 'The full platform', feat: ['Everything in Rates', 'Ledger, Transfers, Cheques & bill pay', 'Clients · KYC + Compliance filings', 'Dashboard, Reports & Vault', 'Till, Branch network & multi-location', 'Unlimited staff seats'], excl: ['AI Assistant'] },
            { id: 'premium', name: 'AI Bundle', price: 749, tag: 'Everything, incl. AI', best: true, feat: ['Everything in Full System', 'AI desk Assistant on your live numbers', 'Priority phone & email support', 'Early access to new tools'], excl: [] },
          ];
          const plan = settings.billingPlan || 'premium';
          const cycle = settings.billingCycle || 'monthly';
          const price = (pl) => pl == null ? null : (cycle === 'annual' ? pl.price * 12 * 0.9 : pl.price);
          const cur = PLANS.find(p => p.id === plan) || PLANS[2];
          const seats = (window.CDOS.STAFF || []).length;
          const locs = (branches || []).length;
          const tills = (branches || []).reduce((s, b) => s + ((b.tills || []).length), 0);
          const INV = [];
          const invPDF = (ref, date) => {
            const esc = (s) => String(s == null ? '' : s).replace(/[&<>]/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[m]));
            const biz = settings.operatingName || settings.bizName || 'CurrencyDesk';
            const amt = price(cur) || 0; const tax = +(amt * 0.13).toFixed(2); const total = +(amt + tax).toFixed(2);
            const addr = [settings.bizAddress, [settings.bizCity, settings.bizRegion, settings.bizPostal].filter(Boolean).join(' '), settings.bizCountry].filter(Boolean).join('<br/>');
            const w = window.open('', '_blank', 'width=720,height=900'); if (!w) { log('Invoice blocked', 'Allow pop-ups to download the invoice'); return; }
            w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(ref)}</title>
<style>*{box-sizing:border-box}body{font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:#1a1a1a;margin:0;padding:48px}
.hd{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #0a0a0a;padding-bottom:18px;margin-bottom:24px}
.h1{font-size:26px;font-weight:800;margin:0}.mut{color:#777;font-size:12px;line-height:1.7}
.mono{font-family:'Space Mono',ui-monospace,monospace}.lbl{font-size:10px;letter-spacing:.08em;text-transform:uppercase;color:#999;margin-bottom:4px}
table{width:100%;border-collapse:collapse;margin:8px 0 4px}th,td{text-align:left;padding:10px 8px;font-size:13px}thead th{border-bottom:1px solid #ddd;font-size:10px;letter-spacing:.06em;text-transform:uppercase;color:#999}
td.r,th.r{text-align:right;font-variant-numeric:tabular-nums}tbody tr{border-bottom:1px solid #f0f0f0}
.tot{display:flex;justify-content:flex-end;margin-top:10px}.tot table{width:auto;min-width:240px}.tot td{padding:5px 8px}.grand td{border-top:2px solid #0a0a0a;font-weight:800;font-size:15px}
.paid{display:inline-flex;align-items:center;gap:6px;background:#e7f3ec;color:#1f8a5b;font-weight:700;font-size:11px;padding:4px 10px;border-radius:999px;font-family:'Space Mono',monospace}
.ft{margin-top:30px;border-top:1px solid #eee;padding-top:12px;font-size:10.5px;color:#999}@page{margin:14mm}</style></head><body>
<div class="hd"><div><div class="h1">Invoice</div><div class="mut mono">${esc(ref)}</div></div>
<div style="text-align:right"><div style="font-weight:800;font-size:15px">${esc(biz)}</div><div class="mut">${addr || ''}</div></div></div>
<div style="display:flex;justify-content:space-between;margin-bottom:22px">
<div><div class="lbl">Billed to</div><div style="font-size:13px">${esc(settings.billingName || biz)}<br/><span class="mut">${esc(settings.billingEmail || settings.bizEmail || '')}</span></div></div>
<div style="text-align:right"><div class="lbl">Issued</div><div class="mono" style="font-size:13px">${esc(date)}</div><div class="paid" style="margin-top:8px">● PAID</div></div></div>
<table><thead><tr><th>Description</th><th class="r">Qty</th><th class="r">Amount</th></tr></thead><tbody>
<tr><td>CurrencyDesk OS — ${esc(cur.name)} plan<br/><span class="mut">${cycle === 'annual' ? 'Annual' : 'Monthly'} subscription</span></td><td class="r">1</td><td class="r">${fmt(amt, 'USD')}</td></tr>
</tbody></table>
<div class="tot"><table><tr><td class="mut">Subtotal</td><td class="r">${fmt(amt, 'USD')}</td></tr>
<tr><td class="mut">Tax (13%)</td><td class="r">${fmt(tax, 'USD')}</td></tr>
<tr class="grand"><td>Total</td><td class="r">${fmt(total, 'USD')}</td></tr></table></div>
<div class="ft">Paid via card on file · ${esc(biz)} · ${esc(settings.msbNumber || '')}<br/>Thank you for your business.</div>
<script>setTimeout(function(){window.focus();window.print();},350)<\/script></body></html>`);
            w.document.close(); log && log('Invoice downloaded', ref);
          };
          return (<div>
            <SectionTitle icon="coins" title="Billing & payment" sub="Your CurrencyDesk OS subscription, usage and how it is paid. Card details live in Stripe, never on the desk." />
            <details style={{ margin: '4px 0 8px' }}>
            <summary style={{ cursor: 'pointer', fontSize: 12.5, color: CD.mute, listStyle: 'none', userSelect: 'none' }}>Have a partner authorization code?</summary>
            <div className="flex items-center gap-2 mt-2 p-3" style={{ border: `1px solid ${CD.line}`, borderRadius: 10, background: 'var(--cd-panel)' }}>
              <input defaultValue="" placeholder="e.g. YFX-XXXXXX" onKeyDown={e => { if (e.key === 'Enter') { const r = window.CDOS.KYC.applyPartnerCode(e.target.value); log(r.ok ? 'Partner rate activated' : 'Partner code rejected', r.ok ? (r.pct + '% applied to all checks') : e.target.value); } }} className="text-sm px-2.5 py-2 outline-none" style={{ ...inSty, width: 180, fontFamily: 'Space Mono, monospace' }} />
              {(() => { const rate = (window.CDOS.KYC && window.CDOS.KYC.getPartnerRate && window.CDOS.KYC.getPartnerRate()) || 0; return rate > 0 ? <span className="text-[11px] font-semibold flex items-center gap-1" style={{ color: CD.green }}><Ic n="checkcircle" s={13} c={CD.green} /> {Math.round(rate * 100)}% partner rate active</span> : null; })()}
            </div>
          </details>
          
            <div className="flex items-center justify-between p-4 mb-4" style={{ border: `1.5px solid ${CD.ink}`, borderRadius: 14, background: 'var(--cd-chip)' }}>
              <div><div className="text-[10px] uppercase tracking-widest" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>Current plan</div><div className="text-xl font-bold" style={{ color: CD.ink }}>{cur.name}</div><div className="text-[12px]" style={{ color: CD.mute }}>{cur.tag} · renews {cycle === 'annual' ? 'annually · 10% annual savings' : 'monthly'} · next invoice 2026-07-01</div></div>
              <div className="text-right"><div className="text-2xl font-bold" style={{ color: CD.ink, fontFamily: 'Space Mono, monospace' }}>{fmt(price(cur), 'USD')}</div><div className="text-[11px]" style={{ color: CD.mute }}>per {cycle === 'annual' ? 'year' : 'month'}</div></div>
            </div>
            <Row title="Billing cycle" desc="Pay yearly and save 10% across every CurrencyDesk plan."><Seg value={cycle} onPick={v => set('billingCycle', v, `cycle ${v}`)} opts={[['monthly', 'Monthly'], ['annual', 'Annual']]} /></Row>
            <div className="grid grid-cols-3 gap-2.5 my-4">
              {PLANS.map(pl => { const on = plan === pl.id; return (
                <button key={pl.id} onClick={() => pickPlan(pl.id)} className="text-left p-3.5 relative flex flex-col" style={{ border: `1.5px solid ${on ? CD.ink : (pl.best ? CD.brass : CD.line)}`, borderRadius: 13, background: on ? 'var(--cd-chip)' : CD.panel }}>
                  {pl.best && <span className="absolute" style={{ top: -9, right: 12, background: CD.brass, color: 'var(--cd-on-ink)', fontSize: 9, fontWeight: 700, letterSpacing: '.05em', padding: '2px 7px', borderRadius: 999, fontFamily: 'Space Mono, monospace' }}>BEST VALUE</span>}
                  <div className="flex items-center justify-between"><span className="text-[14px] font-bold" style={{ color: CD.ink }}>{pl.name}</span>{on ? <span className="text-[9px] px-1.5 py-0.5 font-semibold flex items-center gap-1" style={{ background: CD.ink, color: 'var(--cd-on-ink)', borderRadius: 999 }}><Ic n="check" s={10} c="var(--cd-on-ink)" /> CURRENT</span> : null}</div>
                  <div className="mt-1"><span className="text-xl font-bold" style={{ color: CD.ink, fontFamily: 'Space Mono, monospace' }}>{fmt(price(pl), 'USD')}</span><span className="text-[11px]" style={{ color: CD.mute }}>/{cycle === 'annual' ? 'yr' : 'mo'}</span></div>
                  <div className="text-[10.5px] mb-2" style={{ color: cycle === 'annual' ? CD.green : CD.mute }}>{cycle === 'annual' ? `${fmt(pl.price * 0.9, 'USD')}/mo equivalent · 10% annual savings` : pl.tag}</div>
                  <div className="space-y-1 flex-1">
                    {pl.feat.map((f, i) => <div key={i} className="flex items-start gap-1.5 text-[11px]" style={{ color: CD.text }}><Ic n="check" s={12} c={CD.green} /><span>{f}</span></div>)}
                    {pl.excl.map((f, i) => <div key={'x' + i} className="flex items-start gap-1.5 text-[11px]" style={{ color: CD.faint }}><Ic n="x" s={12} c={CD.faint} /><span style={{ textDecoration: 'line-through' }}>{f}</span></div>)}
                  </div>
                  <div className="mt-2.5 text-center text-[11px] font-semibold py-1.5" style={on ? { color: CD.mute } : { background: pl.best ? CD.ink : 'transparent', color: pl.best ? 'var(--cd-on-ink)' : CD.ink, border: pl.best ? 'none' : `1px solid ${CD.line}`, borderRadius: 8 }}>{on ? 'Your plan' : 'Switch to ' + pl.name}</div>
                </button>); })}
            </div>
            {planMsg && <div className="text-[11.5px] mb-3 px-3 py-2" style={{ color: CD.flag, background: CD.flagSoft, borderRadius: 8 }}>{planMsg}</div>}
            <GroupLabel>Usage this period</GroupLabel>
            <div className="grid grid-cols-3 gap-2 mb-4">
              {[['Locations', locs], ['Tills', tills], ['Staff seats', seats]].map(([l, v], i) => (<div key={i} className="p-3" style={{ border: `1px solid ${CD.line}`, borderRadius: 10, background: CD.panel }}><div className="text-[10px] uppercase tracking-wide" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>{l}</div><div className="text-xl font-bold mt-0.5" style={{ color: CD.ink, fontVariantNumeric: 'tabular-nums' }}>{v}</div></div>))}
            </div>
            <GroupLabel>Verification & add-ons · pay-as-you-go</GroupLabel>
            {(() => {
              const PROVIDERS = ['Persona', 'Onfido', 'Sumsub', 'Trulioo', 'Veriff'];
              const cur = settings.kycProvider || (window.CDOS.KYC && window.CDOS.KYC.getProvider ? window.CDOS.KYC.getProvider() : 'Persona');
              const setProv = (v) => { set('kycProvider', v); if (window.CDOS.KYC && window.CDOS.KYC.setProvider) window.CDOS.KYC.setProvider(v); };
              return (<div className="flex items-center justify-between p-3 mb-2.5" style={{ border: `1px solid ${CD.line}`, borderRadius: 12, background: CD.panel }}>
                <div className="flex items-center gap-2.5">
                  <span className="grid place-items-center flex-none" style={{ width: 34, height: 34, borderRadius: 9, background: CD.lineSoft }}><Ic n="shield" s={16} c={CD.mute} /></span>
                  <div><div className="text-[13px] font-semibold flex items-center gap-1.5" style={{ color: CD.ink }}>Verification provider <window.CDOS.InfoTip title="Verification provider" body={idvLeadText + " This setting does not send a check."} /></div><div className="text-[11px]" style={{ color: CD.mute }}>{idvLeadText} No check is sent.</div></div>
                </div>
                <div className="relative flex items-center">
                  <select value={cur} onChange={e => setProv(e.target.value)} className="text-[13px] font-semibold outline-none appearance-none cursor-pointer" style={{ background: CD.paper, border: `1px solid ${CD.line}`, borderRadius: 9, color: CD.ink, padding: '8px 30px 8px 12px' }}>
                    {PROVIDERS.map(p => <option key={p} value={p}>{p}</option>)}
                  </select>
                  <span className="absolute pointer-events-none" style={{ right: 10, display: 'inline-flex' }}><Ic n="chev" s={13} c={CD.mute} /></span>
                </div>
              </div>); })()}
            {(() => { return (
              <div className="flex items-center justify-between p-3 mb-4" style={{ border: `1px solid ${CD.line}`, borderRadius: 12, background: CD.panel }}>
                <div className="flex items-center gap-2.5">
                  <span className="grid place-items-center flex-none" style={{ width: 34, height: 34, borderRadius: 9, background: CD.lineSoft }}><Ic n="id" s={16} c={CD.mute} /></span>
                  <div><div className="text-[13px] font-semibold flex items-center gap-1.5" style={{ color: CD.ink }}>Identity verifications <window.CDOS.InfoTip title="Identity verifications" body={idvLeadText + " This setting does not send a check."} /></div><div className="text-[11px]" style={{ color: CD.mute }}>{idvLeadText} Nothing is charged.</div></div>
                </div>
                <div className="text-right"><div className="text-[13px] font-semibold" style={{ color: CD.mute }}>Not connected</div></div>
              </div>); })()}

            <GroupLabel>Payment</GroupLabel>
            <button onClick={openBillingPortal} className="w-full flex items-center gap-3 p-3 mb-4 text-left" style={{ border: `1px solid ${CD.line}`, borderRadius: 12, background: CD.panel }}>
              <span className="grid place-items-center flex-none" style={{ width: 40, height: 27, borderRadius: 5, background: CD.ink }}><Ic n="lock" s={14} c="var(--cd-on-ink)" /></span>
              <div className="flex-1 min-w-0"><div className="text-[13px] font-semibold flex items-center gap-1.5" style={{ color: CD.ink }}>Secure billing <span className="text-[9px] px-1.5 py-0.5" style={{ background: CD.lineSoft, color: CD.mute, borderRadius: 999, fontFamily: 'Space Mono, monospace' }}>STRIPE</span></div><div className="text-[11px]" style={{ color: CD.mute }}>Payment methods and invoices are managed in Stripe</div></div>
              <span className="flex items-center gap-1 text-[12px] font-medium flex-none" style={{ color: CD.ink }}>Manage <Ic n="chev" s={13} c={CD.mute} /></span>
            </button>
            <div className="text-[11px] mt-4" style={{ color: CD.mute }}>Invoices, receipts and tax details are available from the secure Stripe billing portal.</div>
          </div>); })()}

        {tab === 'payment' && (() => {
          return (<div>
            <SectionTitle icon="card" title="Payment methods" sub="Payment methods, invoices and subscription changes are securely managed by Stripe." />
            <div className="p-4" style={{ border: `1px solid ${CD.line}`, borderRadius: 14, background: CD.panel }}>
              <div className="text-[13px] font-semibold" style={{ color: CD.ink }}>Secure billing portal</div>
              <p className="text-[12px] mt-1.5" style={{ color: CD.mute }}>CurrencyDesk never collects or stores card numbers, CVCs or billing addresses. Stripe securely manages your payment methods, tax invoices and subscription.</p>
              <button onClick={openBillingPortal} className="mt-3 flex items-center gap-1.5 px-3.5 py-2 text-sm font-semibold text-white" style={{ background: CD.ink, borderRadius: 9 }}><Ic n="card" s={15} c="var(--cd-on-ink)" /> Manage billing in Stripe</button>
            </div>
          </div>);
          /* A local mock of card management used to live here — add a card,
             pick a primary, store the digits in settings. It was retired when
             Stripe-hosted Checkout and the Customer Portal became the only
             production payment surfaces, and it is deleted rather than
             commented out: the comment that retired it closed on its own
             second line, so fifty lines of it stayed live, cdos-settings.jsx
             stopped parsing, and the entire Settings app failed to load. Git
             remembers it; this file does not need to. */
        })()}

        {tab === 'texts' && (<div>
          <SectionTitle icon="smartphone" title="Texts · SMS" sub="Your dedicated number, connected websites and messaging defaults. The Texts app runs on these." />
          {window.CDOS.TextsSettings ? React.createElement(window.CDOS.TextsSettings) : <div className="text-[12px]" style={{ color: CD.mute }}>The Texts app is not loaded.</div>}
        </div>)}

        {tab === 'ledger' && (<div>
          <SectionTitle icon="scroll" title="Ledger" sub="How transactions come into the ledger from a file, and how they go out again as an export." />

          {/* bulk import launcher */}
          <div className="flex items-center gap-3 p-4 mb-5" style={{ border: `1px solid ${CD.line}`, borderRadius: 14, background: CD.panel }}>
            <span className="grid place-items-center flex-none" style={{ width: 44, height: 44, borderRadius: 12, background: CD.lineSoft }}><Ic n="download" s={22} c={CD.ink} /></span>
            <div className="flex-1 min-w-0">
              <div className="text-sm font-semibold" style={{ color: CD.ink }}>Import transactions</div>
              <div className="text-[11.5px] mt-0.5" style={{ color: CD.mute }}>Bring deals in from a CSV or Excel export — we map the columns, validate every row, then post them into the ledger.</div>
            </div>
            <button onClick={() => setImporting(true)} className="flex items-center gap-1.5 px-3.5 py-2 text-sm font-semibold text-white flex-none" style={{ background: CD.ink, borderRadius: 9 }}><Ic n="upload" s={15} c="var(--cd-on-ink)" /> Import from file →</button>
          </div>

          {/* import defaults — these drive the importer's column reading + posting */}
          <GroupLabel>Import defaults</GroupLabel>
          <Row title="Date format in your files" desc="How dates are written in the file you upload. Auto handles most exports."><Seg value={icfg.dateFormat || 'auto'} onPick={v => setIc({ dateFormat: v }, `import date ${v}`)} opts={[['auto', 'Auto'], ['YYYY-MM-DD', 'Y-M-D'], ['DD/MM/YYYY', 'D/M/Y'], ['MM/DD/YYYY', 'M/D/Y']]} /></Row>
          <Row title="Default pay-in currency" desc="Used when a row doesn't name a currency."><select value={icfg.defaultInCcy || quoteHome} onChange={e => setIc({ defaultInCcy: e.target.value }, `import ccy ${e.target.value}`)} className="text-sm px-2.5 py-2 outline-none" style={{ ...inSty, width: 120 }}>{CCY.map(c => <option key={c}>{c}</option>)}</select></Row>
          <Row title="Default transaction type" desc="Used when a row's type is blank or unrecognised."><select value={icfg.defaultType || 'Currency Exchange'} onChange={e => setIc({ defaultType: e.target.value }, `import type ${e.target.value}`)} className="text-sm px-2.5 py-2 outline-none" style={{ ...inSty, width: 200 }}>{(window.CDOS.TYPES || []).map(t => <option key={t}>{t}</option>)}</select></Row>
          <Row title="Auto-create unknown customers" desc="New names become client records (flagged for KYC follow-up)."><Sw on={icfg.autoCreateClients !== false} click={() => setIc({ autoCreateClients: !(icfg.autoCreateClients !== false) }, 'import auto-create clients')} /></Row>
          <Row title="Skip rows whose reference already exists" desc="Avoids importing the same deal twice."><Sw on={icfg.skipDuplicateRefs !== false} click={() => setIc({ skipDuplicateRefs: !(icfg.skipDuplicateRefs !== false) }, 'import skip duplicates')} /></Row>

          <div className="mt-4 p-3 text-[11px] leading-relaxed flex items-start gap-2" style={{ background: CD.lineSoft, color: CD.mute, borderRadius: 9 }}><Ic n="scroll" s={13} c={CD.mute} /><span>Imported deals are permanent ledger records — they run through the same compliance flags (reportable, structuring, KYC) as anything booked at the counter. Missing rate or pay-out is computed at the live mid.</span></div>

          {/* export the whole book — lives here now, not in the Ledger toolbar */}
          <GroupLabel>Export</GroupLabel>
          <div className="p-4 cd-sflat" style={{ border: `1px solid ${CD.line}`, borderRadius: 14, background: CD.panel }}>
            <div className="flex items-center gap-3 mb-3">
              <span className="grid place-items-center flex-none" style={{ width: 44, height: 44, borderRadius: 12, background: CD.lineSoft }}><Ic n="download" s={22} c={CD.ink} /></span>
              <div className="flex-1 min-w-0">
                <div className="text-sm font-semibold" style={{ color: CD.ink }}>Export the ledger</div>
                <div className="text-[11.5px] mt-0.5" style={{ color: CD.mute }}>Download your transactions as a CSV. It opens in Excel, Google Sheets or Numbers.</div>
              </div>
            </div>
            <Row title="Date range" desc="Which transactions to include in the file."><Seg value={expOpts.range} onPick={v => setExpOpts(o => ({ ...o, range: v }))} opts={[['all', 'All time'], ['month', 'This month'], ['year', 'This year']]} /></Row>
            <Row title="Columns" desc="Full detail, or a compact summary of the essentials."><Seg value={expOpts.cols} onPick={v => setExpOpts(o => ({ ...o, cols: v }))} opts={[['all', 'Full detail'], ['compact', 'Summary']]} /></Row>
            <Row title="Include voided transactions" desc="Reversed records are left out unless you switch this on."><Sw on={expOpts.includeVoid} click={() => setExpOpts(o => ({ ...o, includeVoid: !o.includeVoid }))} /></Row>
            <div className="flex items-center justify-between mt-3 pt-3" style={{ borderTop: `1px solid ${CD.lineSoft}` }}>
              <span className="text-[11.5px]" style={{ color: CD.mute, fontVariantNumeric: 'tabular-nums' }}><b style={{ color: CD.ink }}>{expList.length}</b> transaction{expList.length === 1 ? '' : 's'} ready</span>
              <button onClick={exportLedgerGated} disabled={!expList.length} className="flex items-center gap-1.5 px-3.5 py-2 text-sm font-semibold text-white" style={{ background: !expList.length ? 'var(--cd-disabled)' : exported ? CD.green : CD.ink, borderRadius: 9, cursor: expList.length ? 'pointer' : 'not-allowed' }}><Ic n={exported ? 'check' : 'lock'} s={15} c="var(--cd-on-ink)" /> {exported ? 'Downloaded' : 'Export CSV'}</button>
            </div>
          </div>
        </div>)}

        {tab === 'clients' && (<div>
          <SectionTitle icon="users" title="Clients · KYC" sub="Defaults and identity checks for the Clients app. These drive the KYC status badges on every contact." />
          {window.CDOS.IdCheck ? <window.CDOS.IdCheck.Settings /> : null}
          <GroupLabel>New contacts</GroupLabel>
          <Row title="Default risk for new contacts" desc="Pre-set on contacts created at the desk or through a KYC flow."><select value={(window.CDOS.normalizeRisk ? window.CDOS.normalizeRisk(settings.defaultClientRisk) : (settings.defaultClientRisk || 'Normal'))} onChange={e => set('defaultClientRisk', e.target.value, `default risk ${e.target.value}`)} className="text-sm px-2.5 py-2 outline-none" style={{ ...inSty, width: 150 }}>{(window.CDOS.RISK_TIERS || ['Normal', 'Low', 'Medium', 'High']).map(r => <option key={r}>{r}</option>)}</select></Row>
          <Row title="Warn when ID expires within" desc="Contacts get an amber 'ID expiring' badge inside this window."><select value={settings.idExpiryWarnDays ?? 30} onChange={e => set('idExpiryWarnDays', +e.target.value, `id expiry warn ${e.target.value}d`)} className="text-sm px-2.5 py-2 outline-none" style={{ ...inSty, width: 150 }}>{[[0, 'Off'], [30, '30 days'], [60, '60 days'], [90, '90 days']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Row>
          <GroupLabel>Risk tiers</GroupLabel>
          <div className="text-[11px] mb-2" style={{ color: CD.mute, maxWidth: 620 }}>Your own client risk ratings. Staff set a tier on each contact's profile, so you can show regulators you run your own risk model. Add a short note describing what each tier means at your desk. High-risk automatically deepens the recommended ID check.</div>
          <div className="space-y-2">
            {(window.CDOS.RISK_TIERS || ['Normal', 'Low', 'Medium', 'High']).map(r => { const tn = window.CDOS.riskTone(r); const notes = settings.riskTierNotes || {}; const esc = r === 'High' || (r === 'Medium' && !!settings.escalateMediumRisk); return (
              <div key={r} className="flex items-center gap-3 p-2.5" style={{ border: `1px solid ${CD.line}`, borderRadius: 10, background: CD.panel }}>
                <span className="grid place-items-center flex-none text-[11px] font-semibold" style={{ minWidth: 72, padding: '4px 10px', borderRadius: 999, background: tn.bg, color: tn.c }}>{r}</span>
                <input value={notes[r] || ''} onChange={e => set('riskTierNotes', { ...notes, [r]: e.target.value }, `risk tier note ${r}`)} placeholder={({ Normal: 'Standard walk-in activity', Low: 'Known, established, low-risk', Medium: 'Elevated, enhanced due diligence', High: 'High-risk, deepest checks and monitoring' })[r]} className="flex-1 text-[12.5px] px-2.5 py-1.5 outline-none" style={{ border: `1px solid ${CD.line}`, borderRadius: 7, background: 'var(--cd-panel)', color: CD.ink }} />
                <span className="text-[10px] flex-none uppercase tracking-widest" style={{ color: esc ? CD.flag : CD.faint, fontFamily: 'Space Mono, monospace' }}>{esc ? 'escalates' : 'Not set'}</span>
              </div>); })}
          </div>
          <div className="mt-2"><Row title="Also escalate Medium-risk to a full check" desc="Off by default. Medium stays a lighter, recommended check. High always escalates."><Sw on={!!settings.escalateMediumRisk} click={() => toggleSet('escalateMediumRisk', 'Escalate medium-risk')} /></Row></div>

          <GroupLabel>File completeness</GroupLabel>
          <Row title="Require ID scan on file" desc="Moved to Compliance & jurisdiction, alongside the rest of the verification policy."><button onClick={() => setTab('compliance')} className="flex items-center gap-1 text-[12.5px] font-semibold" style={{ color: CD.ink }}>Open <Ic n="chev" s={13} c={CD.mute} /></button></Row>
          <Row title="Accepted IDs" desc="Which ID types your staff can record."><button onClick={() => setTab('accepted-ids')} className="flex items-center gap-1 text-[12.5px] font-semibold" style={{ color: CD.ink }}>Open <Ic n="chev" s={13} c={CD.mute} /></button></Row>
          <Row title="Require email on file" desc="Contacts missing an email get an amber 'email required' chip on their profile."><Sw on={!!settings.requireClientEmail} click={() => toggleSet('requireClientEmail', 'Require client email')} /></Row>
          <Row title="Require phone on file" desc="Contacts missing a phone number get an amber 'phone required' chip on their profile."><Sw on={!!settings.requireClientPhone} click={() => toggleSet('requireClientPhone', 'Require client phone')} /></Row>
          <div className="mt-4 p-3 text-[11px] leading-relaxed flex items-start gap-2" style={{ background: CD.lineSoft, color: CD.mute, borderRadius: 9 }}><Ic n="users" s={13} c={CD.mute} /><span>These feed the KYC status on every profile and the <b style={{ color: CD.ink }}>ID / KYC issues</b> queue in the Ledger's Compliance workspace.</span></div>
        </div>)}

        {tab === 'vault' && (<div>
          <SectionTitle icon="building" title="Cash on hand · Vault" sub="Stock floors and reserves the Vault and Till watch for." />
          <Row title="Low-stock alerts" desc="Raise a Vault notification when a currency drops below its floor."><Sw on={settings.vaultLowAlert !== false} click={() => set('vaultLowAlert', !(settings.vaultLowAlert !== false), 'Vault low-stock alert')} /></Row>
          <Row title={`${base} reserve floor`} desc="Keep at least this much base currency on hand at all times."><Money k="vaultReserveCad" /></Row>
          <Row title="Valuation basis" desc="How the Vault values its holdings."><Seg value={settings.vaultBasis || 'cost'} onPick={v => set('vaultBasis', v, `vault basis ${v}`)} opts={[['cost', 'At cost'], ['mid', 'At mid']]} /></Row>
          <CostMethodRow />
          <div className="mt-4">
            <div className="text-sm font-medium mb-1" style={{ color: CD.ink }}>Per-currency low-stock floor</div>
            <div className="text-[11px] mb-2" style={{ color: CD.mute }}>Units of each currency to keep on hand. Blank = no floor, so nothing is flagged.</div>
            <div className="grid grid-cols-3 gap-2">
              {(CCY || []).filter(c => c !== base).map(c => { const floors = settings.vaultFloors || {}; return (
                <div key={c} className="flex items-center gap-2 px-2.5 py-1.5" style={{ border: `1px solid ${CD.line}`, borderRadius: 9, background: CD.panel }}>
                  <span className="text-[12px] font-medium flex-none" style={{ color: CD.ink, width: 34, fontFamily: 'Space Mono, monospace' }}>{c}</span>
                  <input type="number" value={floors[c] ?? ''} onChange={e => { const v = e.target.value; setSettings(s => ({ ...s, vaultFloors: { ...(s.vaultFloors || {}), [c]: v === '' ? '' : +v } })); }} placeholder="Not set" className="text-sm px-1.5 py-1 outline-none text-right w-full bg-transparent" style={{ fontVariantNumeric: 'tabular-nums' }} />
                </div>); })}
            </div>
          </div>
          <div className="mt-4 p-3 text-[11px] leading-relaxed flex items-start gap-2" style={{ background: CD.lineSoft, color: CD.mute, borderRadius: 9 }}><Ic n="building" s={13} c={CD.mute} /><span>The <b style={{ color: CD.ink }}>Cash on Hand · Vault</b> app derives live positions from posted records; these floors decide when it warns you to reorder.</span></div>
        </div>)}

        {tab === 'till' && (<div>
          <SectionTitle icon="wallet" title="Cash drawer" sub="How tellers count, reconcile and hand off the drawer. Every control here changes the Till app directly." />
          <GroupLabel>Counting</GroupLabel>
          <Row title="Default count method" desc="How a drawer opens for counting — by denomination, or one quick total. Tellers can still switch per currency.">
            <Seg value={settings.tillCountMode || 'denom'} onPick={v => set('tillCountMode', v, `count method · ${v}`)} opts={[['denom', 'Denominations'], ['total', 'Quick total']]} />
          </Row>
          <Row title="Blind count" desc="Hide the expected float until the teller reveals it, so a count isn't anchored to what the drawer 'should' hold.">
            <Sw on={settings.tillBlindCount !== false} click={() => toggleSet('tillBlindCount', 'Blind count')} />
          </Row>
          <GroupLabel>Reconcile & close</GroupLabel>
          <Row title="Variance tolerance" desc="A drawer counted within this of expected reads as balanced; beyond it, it's flagged off on the reconcile and at close.">
            <div className="flex items-center" style={inSty}><span className="px-2 text-[11px]" style={{ color: CD.mute, fontFamily: 'Space Mono, monospace' }}>{base}</span><input type="number" min="0" step="1" value={settings.tillVarianceTol ?? 0} onChange={e => set('tillVarianceTol', Math.max(0, +e.target.value), `variance tolerance ${e.target.value}`)} className="text-sm px-2 py-2 outline-none text-right bg-transparent" style={{ width: 90, fontVariantNumeric: 'tabular-nums', borderLeft: `1px solid ${CD.line}` }} /></div>
          </Row>
          <Row title="Require a count before closing the day" desc="Every currency drawer must be counted before the trading day can be locked.">
            <Sw on={!!settings.requireCountOnClose} click={() => toggleSet('requireCountOnClose', 'Require count on close')} />
          </Row>
          {ownerDesk && <GroupLabel>Handoffs</GroupLabel>}
          {ownerDesk && <Row title="Require a count when the drawer changes hands" desc="When one teller hands the drawer to another, count it first and record any variance against the outgoing operator. The owner sets this.">
            <Sw on={!!settings.requireCountOnHandoff} click={() => toggleSet('requireCountOnHandoff', 'Require count on handoff')} />
          </Row>}
          <p className="mt-6 text-[11px]" style={{ color: CD.faint }}>The opening float is issued by the vault and is never editable in the Till — these settings govern only how the physical count is taken and checked against it.</p>
        </div>)}

        {tab === 'transfers' && (<div>
          <SectionTitle icon="globe" title="Transfers" sub="Cross-border money movement. The reporting line and desk defaults for the Transfers app." />
          {/* Transfers are off for a real shop (CD-111); the server refuses them. */}
          {transfersOn === false && <div role="status" className="flex items-start gap-2 mb-3 px-3 py-2.5" style={{ background: 'var(--cd-chip)', borderRadius: 10, fontSize: 12.5, color: CD.ink }}>
            <Ic n="globe" s={14} c={CD.mute} /><span>{window.CDOS.TRANSFERS_OFF_NOTE} The settings below stay for when they are.</span>
          </div>}
          <GroupLabel>Regulatory reporting</GroupLabel>
          <Row title="Cross-border reporting threshold" desc={`International transfers at or above this are flagged in the pipeline and listed in the EFT report. Follows your jurisdiction (${(window.CDOS.getRegime ? window.CDOS.getRegime(settings).authority : '') || 'your regulator'}).`}><Money k="threshold" /></Row>
          <div className="flex items-start gap-2 mt-3 px-3 py-2.5" style={{ background: 'var(--cd-chip)', borderRadius: 10 }}>
            <Ic n="shield" s={14} c={CD.mute} /><span className="text-[11px]" style={{ color: CD.mute }}>One threshold drives both the pipeline flag and the qualifying list in Settlement → EFT report. Change the jurisdiction it follows under <b>Compliance & jurisdiction</b>.</span>
          </div>
          <GroupLabel>Desk defaults</GroupLabel>
          <Row title="Require a purpose on every transfer" desc="Ask the teller to record why funds are moving — the backbone of a defensible audit trail on high-risk corridors.">
            <Sw on={settings.transferRequirePurpose !== false} click={() => toggleSet('transferRequirePurpose', 'Require transfer purpose')} />
          </Row>
          <p className="mt-6 text-[11px]" style={{ color: CD.faint }}>Corridors, partners and beneficiaries are operational records — set them up in the Transfers app under <b>Corridors</b> and <b>Beneficiaries</b>.</p>
        </div>)}

        {tab === 'cheques' && (<div>
          <SectionTitle icon="receipt" title="Cheques" sub="Risk controls for cheque cashing. These govern how long fronted cash stays at risk in the Cheques app." />
          <GroupLabel>Holds</GroupLabel>
          <Row title="Minimum hold on every cheque" desc="A floor applied on top of each cheque type's own hold — raise it in stricter jurisdictions or after a loss.">
            <div className="flex items-center" style={inSty}><input type="number" min="0" step="1" value={settings.chequeMinHoldDays ?? 0} onChange={e => set('chequeMinHoldDays', Math.max(0, +e.target.value), `min cheque hold ${e.target.value}d`)} className="text-sm px-2.5 py-2 outline-none text-right bg-transparent" style={{ width: 70, fontVariantNumeric: 'tabular-nums' }} /><span className="px-2 text-[11px]" style={{ color: CD.mute, fontFamily: 'Space Mono, monospace', borderLeft: `1px solid ${CD.line}` }}>days</span></div>
          </Row>
          <div className="flex items-start gap-2 mt-3 px-3 py-2.5" style={{ background: 'var(--cd-chip)', borderRadius: 10 }}>
            <Ic n="clock" s={14} c={CD.mute} /><span className="text-[11px]" style={{ color: CD.mute }}>Applied at capture: a cheque's hold becomes the greater of this floor and its type's scheduled hold — so government and certified cheques still clear on their faster schedule unless you raise the floor.</span>
          </div>
          <p className="mt-6 text-[11px]" style={{ color: CD.faint }}>Per-type fees and standard hold days are an operational table — edit them in the Cheques app under <b>Fee schedule</b>.</p>
        </div>)}

        {tab === 'tagged' && (<div>
          <SectionTitle icon="bookmark" title="Tagged" sub="Which deals land in the Tagged list for a second look. They show up in the Tagged app and as a badge in the Ledger." />
          <Row title="Auto-tag deals at or over" desc="Large single deals are tagged for owner review."><Money k="autoTagOver" /></Row>
          <Row title="Auto-tag Medium / High-risk clients" desc="Any deal by a client rated Medium or High risk."><Sw on={!!settings.autoTagRisk} click={() => toggleSet('autoTagRisk', 'Auto-tag risk clients')} /></Row>
          <Row title="Auto-tag a new client's first deal" desc="The first transaction for a brand-new contact."><Sw on={!!settings.autoTagNew} click={() => toggleSet('autoTagNew', 'Auto-tag new client')} /></Row>
          <div className="mt-4 p-3 text-[11px] leading-relaxed flex items-start gap-2" style={{ background: CD.lineSoft, color: CD.mute, borderRadius: 9 }}><Ic n="bookmark" s={13} c={CD.mute} /><span>Rules run as each new deal is posted — existing records aren't retagged. Tagging never blocks a deal; it just routes it to the <b style={{ color: CD.ink }}>Tagged</b> review queue so nothing important slips by.</span></div>
        </div>)}

        {tab === 'employees' && (() => {
          const emps = settings.employees || [];
          const ROLE_APPS = { 'Manager': ['rates', 'ledger', 'transfers', 'cheques', 'clients', 'compliance', 'dashboard', 'till', 'vault', 'branches', 'tagged', 'audit'], 'Senior teller': ['rates', 'ledger', 'transfers', 'cheques', 'clients', 'till', 'vault', 'dashboard'], 'Cashier': ['rates', 'ledger', 'clients', 'till'], 'Trainee': ['rates', 'ledger', 'clients'] };
          const setEmps = (fn) => setSettings(s => ({ ...s, employees: fn(s.employees || []) }));
          const setEmp = (id, patch, note) => { setEmps(list => list.map(e => e.id === id ? { ...e, ...patch } : e)); if (note) log('Employee updated', note); };
          const addEmp = () => { const id = 'e_' + Date.now(); setEmps(list => [...list, { id, name: 'New employee', role: 'Cashier', email: '', phone: '', code: '', active: true, caps: { ...(ROLE_CAPS.Cashier || {}) }, apps: DEF_APPS.slice(), branches: [], home: null }]); log('Employee added', 'New account'); return id; };
          const removeEmp = (id, name) => { setEmps(list => list.filter(e => e.id !== id)); setBranches && setBranches(list => list.map(b => ({ ...b, tills: (b.tills || []).map(t => (t.teller === name || t.operator === name) ? { ...t, teller: t.teller === name ? '' : t.teller, operator: t.operator === name ? '' : t.operator } : t) }))); log('Employee removed', name); };
          const toggleCap = (e, k) => setEmp(e.id, { caps: { ...(e.caps || {}), [k]: !(e.caps || {})[k] } });
          const toggleApp = (e, id) => { const cur = Array.isArray(e.apps) ? e.apps : DEF_APPS.slice(); setEmp(e.id, { apps: cur.includes(id) ? cur.filter(x => x !== id) : [...cur, id] }); };
          const assignmentOf = (name) => { for (const b of (branches || [])) for (const t of (b.tills || [])) if (t.teller === name) return { bId: b.id, tId: t.id, b, t }; return null; };
          const assignEmp = (name, bId, tId) => setBranches && setBranches(list => list.map(b => ({ ...b, tills: (b.tills || []).map(t => { let teller = t.teller === name ? '' : t.teller; if (b.id === bId && t.id === tId) teller = name; return { ...t, teller }; }) })));
          // apply a role preset in one move: role + capability defaults + a sensible app set
          const applyPreset = (e, role) => setEmp(e.id, { role, caps: { ...(ROLE_CAPS[role] || {}) }, apps: (ROLE_APPS[role] || DEF_APPS).slice() }, `${e.name} → ${role}`);
          // assign the person to branches (★ home) directly from their profile
          const toggleBranch = (e, bId) => { const cur = Array.isArray(e.branches) ? e.branches : []; const next = cur.includes(bId) ? cur.filter(x => x !== bId) : [...cur, bId]; const home = next.includes(e.home) ? e.home : (next[0] || null); setEmp(e.id, { branches: next, home }, `${e.name} · ${next.length} branch(es)`); const a = assignmentOf(e.name); if (a && !next.includes(a.bId)) assignEmp(e.name, null, null); };
          const isCustom = (e) => { const rc = ROLE_CAPS[e.role] || {}; const capsMatch = CAPS.every(([k]) => !!(e.caps || {})[k] === !!rc[k]); const ra = ROLE_APPS[e.role] || DEF_APPS; const apps = Array.isArray(e.apps) ? e.apps : DEF_APPS; const appsMatch = apps.length === ra.length && ra.every(a => apps.includes(a)); return !(capsMatch && appsMatch); };

          // ---- roster row: click to open the account ----
          const empRow = (e) => {
            const asg = assignmentOf(e.name); const blocked = e.active === false;
            return (<button key={e.id} onClick={() => setEmpSel(e.id)} className="w-full flex items-center gap-3 px-3 py-2.5 text-left" style={{ border: `1px solid ${CD.line}`, borderRadius: 11, background: CD.panel, marginBottom: 8, opacity: blocked ? 0.62 : 1 }}>
              <span className="grid place-items-center flex-none" style={{ width: 34, height: 34, borderRadius: '50%', background: blocked ? CD.lineSoft : CD.ink, color: blocked ? CD.mute : 'var(--cd-on-ink)', fontSize: 11.5, fontWeight: 700, fontFamily: 'Space Mono, monospace' }}>{inits(e.name)}</span>
              <span className="flex-1 min-w-0"><span className="block text-[13.5px] font-semibold truncate" style={{ color: CD.ink }}>{e.name}</span><span className="block text-[11px] truncate" style={{ color: CD.faint }}>{e.role}{e.email ? ' · ' + e.email : ''}</span></span>
              {blocked ? <span className="text-[9px] px-1.5 py-0.5 font-semibold flex-none" style={{ background: CD.flagSoft, color: CD.flag, borderRadius: 999, fontFamily: 'Space Mono, monospace' }}>BLOCKED</span> : asg ? <span className="text-[10px] px-1.5 py-0.5 flex-none" style={{ background: CD.lineSoft, color: CD.mute, borderRadius: 6 }}>{asg.t.name.replace(/\s+—.*/, '')}</span> : <span className="text-[10px] px-1.5 py-0.5 flex-none" style={{ color: CD.faint }}>No till</span>}
              <Ic n="chev" s={15} c={CD.faint} />
            </button>);
          };

          // ---- full account / profile editor ----
          const empDetail = (e) => {
            const asg = assignmentOf(e.name); const apps = Array.isArray(e.apps) ? e.apps : null; const isOwner = e.role === 'Owner'; const blocked = e.active === false;
            /* Their server sign-in. A profile finds its account by username, so a
               username typed here that already belongs to somebody else would read
               as this person's — with that person's reset, disable, block and PIN
               buttons. It is theirs only once the sign-in was created from this
               profile (codeLinked), or when the profile predates the username
               flow (codeAuto was never set). From then on the username is fixed. */
            const loginId = (e.code || '').trim(); const found = loginId && srvStaff ? srvStaff[loginId] : null;
            const loginAcct = found && (e.codeAuto === undefined || e.codeLinked === true) ? found : null;
            const hideStaffBtn = pinIssueAbove(serverRole || me.role, (loginAcct && loginAcct.role) || e.role, !!(serverStaffId && loginId === serverStaffId));
            // a work email edited after the sign-in exists goes to the server, which is where the next invitation is sent from
            const syncEmail = () => {
              if (!loginAcct) return;
              const v = (e.email || '').trim();
              if (v === (loginAcct.email || '') || (v && !isWorkEmail(v))) return;
              srvCall('PATCH', '/api/staff/' + encodeURIComponent(loginId), { email: v })
                .then(() => { log('Work email', e.name + ' · ' + (v || 'cleared')); srvReload(); })
                .catch(err => setSrvMsg(String(err.message || err)));
            };
            const worksAt =e.branches === '*' || isOwner ? 'Whole network' : (Array.isArray(e.branches) && e.branches.length ? e.branches.map(id => { const b = (branches || []).find(x => x.id === id); return (b ? b.code : id) + (e.home === id ? ' ★' : ''); }).join(' · ') : 'Not assigned yet');
            return (<div>
              <button onClick={() => setEmpSel(null)} className="flex items-center gap-1.5 text-[12px] mb-3" style={{ color: CD.mute }}><span style={{ transform: 'rotate(180deg)', display: 'inline-flex' }}><Ic n="chev" s={14} c={CD.mute} /></span> All employees</button>
              <div className="flex items-center gap-3.5 mb-4 p-4" style={{ border: `1px solid ${CD.line}`, borderRadius: 14, background: CD.panel }}>
                <span className="grid place-items-center flex-none" style={{ width: 52, height: 52, borderRadius: '50%', background: blocked ? CD.lineSoft : CD.ink, color: blocked ? CD.mute : 'var(--cd-on-ink)', fontSize: 17, fontWeight: 700, fontFamily: 'Space Mono, monospace' }}>{inits(e.name)}</span>
                <div className="flex-1 min-w-0"><div className="text-[17px] font-bold leading-tight" style={{ color: CD.ink }}>{e.name || 'New employee'}</div><div className="text-[12px] mt-0.5" style={{ color: CD.mute }}>{e.role}{asg ? ' · posted → ' + asg.t.name.replace(/\s+—.*/, '') : ''}</div></div>
                {blocked ? <span className="text-[10px] px-2 py-1 font-semibold flex-none" style={{ background: CD.flagSoft, color: CD.flag, borderRadius: 999, fontFamily: 'Space Mono, monospace' }}>BLOCKED</span> : <span className="text-[10px] px-2 py-1 font-semibold flex-none" style={{ background: CD.greenSoft, color: CD.green, borderRadius: 999, fontFamily: 'Space Mono, monospace' }}>ACTIVE</span>}
              </div>

              <div className="text-[10px] uppercase tracking-widest mb-1.5" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>Profile</div>
              <div className="grid grid-cols-2 gap-2.5">
                <Field label="Full name"><input value={e.name} onChange={ev => setEmp(e.id, { name: ev.target.value })} className="w-full text-sm px-2.5 py-2 outline-none" style={inSty} /></Field>
                <Field label="Role"><select value={e.role} onChange={ev => applyPreset(e, ev.target.value)} className="w-full text-sm px-2.5 py-2 outline-none" style={inSty}>{EMP_ROLES.map(r => <option key={r}>{r}</option>)}</select></Field>
                <Field label="Work email"><input value={e.email || ''} onChange={ev => setEmp(e.id, { email: ev.target.value })} onBlur={syncEmail} placeholder="name@business.com" className="w-full text-sm px-2.5 py-2 outline-none" style={inSty} /></Field>
                <Field label="Mobile phone"><input value={e.phone || ''} onChange={ev => setEmp(e.id, { phone: ev.target.value })} placeholder="(416) 555-0000" className="w-full text-sm px-2.5 py-2 outline-none" style={inSty} /></Field>
                {/* codeAuto marks a username the server suggested; anything else in the box (typed, or saved before this existed) is never replaced */}
                <UsernameField key={e.id} name={e.name} code={e.code} typed={e.codeAuto === false || (!!e.code && e.codeAuto !== true)} email={e.email} locked={!!loginAcct || isOwner} online={srvState === 'ok'}
                  onChange={(v, typed) => setEmp(e.id, { code: v, codeAuto: !typed })} />
                <div className="col-span-2"><div className="text-[11px] mb-1" style={{ color: CD.mute }}>Works at</div>
                  {isOwner ? <div className="text-sm px-2.5 py-2" style={{ ...inSty, color: CD.mute }}>Whole network — every branch &amp; till</div> : (
                  <div className="p-2.5" style={{ ...inSty }}>
                    <div className="flex flex-wrap gap-1.5 items-center">
                      {(branches || []).map(b => { const on = Array.isArray(e.branches) && e.branches.includes(b.id); const home = e.home === b.id; return (
                        <span key={b.id} className="flex items-center" style={{ border: `1px solid ${on ? CD.ink : CD.line}`, borderRadius: 8, overflow: 'hidden' }}>
                          <button type="button" onClick={() => toggleBranch(e, b.id)} className="text-[11.5px] px-2 py-1 font-medium" style={{ background: on ? CD.ink : 'transparent', color: on ? 'var(--cd-on-ink)' : CD.mute }}>{b.code}</button>
                          {on && <button type="button" onClick={() => setEmp(e.id, { home: b.id }, `${e.name} · home ${b.code}`)} title="Set as home branch" className="px-1.5 py-1" style={{ background: CD.ink, color: home ? '#f5c451' : 'var(--cd-on-ink-soft)' }}>★</button>}
                        </span>); })}
                      {!(Array.isArray(e.branches) && e.branches.length) && <span className="text-[11px]" style={{ color: CD.faint }}>Pick a branch — ★ marks their home</span>}
                    </div>
                    <div className="flex items-center gap-2 mt-2.5">
                      <span className="text-[11px] flex-none" style={{ color: CD.mute }}>Posted to</span>
                      <select value={asg ? asg.b.id + '|' + asg.t.id : ''} onChange={ev => { if (!ev.target.value) { assignEmp(e.name, null, null); log(`${e.name} · no till`, ''); return; } const parts = ev.target.value.split('|'); assignEmp(e.name, parts[0], parts[1]); log(`${e.name} · posted`, ev.target.options[ev.target.selectedIndex].text); }} className="flex-1 text-sm px-2.5 py-1.5 outline-none" style={{ border: `1px solid ${CD.line}`, borderRadius: 8, background: 'var(--cd-panel)' }}>
                        <option value="">Not posted to a till</option>
                        {(branches || []).filter(b => Array.isArray(e.branches) && e.branches.includes(b.id)).map(b => (b.tills || []).map(t => <option key={b.id + t.id} value={b.id + '|' + t.id}>{b.code} · {t.name.replace(/\s+—.*/, '')}</option>))}
                      </select>
                    </div>
                    <div className="text-[10.5px] mt-1.5" style={{ color: CD.faint }}>Posting sets their default drawer — the same as dragging them on the team board.</div>
                  </div>)}
                </div>
              </div>

              {isOwner ? (
                <div className="mt-4 text-[12px] px-3 py-3 flex items-start gap-2" style={{ color: CD.mute, background: CD.lineSoft, borderRadius: 10 }}><Ic n="shield" s={14} c={CD.mute} /><span><b style={{ color: CD.ink }}>Owner</b> — full access to every app and function across the whole network. This can't be reduced.</span></div>
              ) : (<>
                <div className="flex items-center justify-between mt-5 mb-2">
                  <div className="text-[10px] uppercase tracking-widest" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>Role preset</div>
                  {isCustom(e) && <span className="text-[9.5px] px-1.5 py-0.5 font-semibold" style={{ background: CD.brassSoft, color: 'var(--cd-brass-text)', borderRadius: 999 }}>CUSTOMIZED</span>}
                </div>
                <div className="grid grid-cols-4 gap-1.5">
                  {['Manager', 'Senior teller', 'Cashier', 'Trainee'].map(r => { const on = e.role === r && !isCustom(e); return (<button key={r} onClick={() => applyPreset(e, r)} className="px-2 py-2 text-[11.5px] font-semibold text-center" style={{ border: `1px solid ${on ? CD.ink : CD.line}`, background: on ? CD.ink : CD.panel, color: on ? 'var(--cd-on-ink)' : CD.ink, borderRadius: 9 }}>{r}</button>); })}
                </div>
                <div className="text-[10.5px] mt-1.5" style={{ color: CD.faint }}>A preset sets the functions and apps below in one move — tweak anything after and it reads “customized”.</div>

                <div className="text-[10px] uppercase tracking-widest mb-1.5 mt-5" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>Functions they can perform</div>
                <div className="grid grid-cols-2 gap-x-4">{CAPS.map(([k, label, desc]) => <label key={k} className="flex items-center justify-between gap-2 py-1.5" style={{ borderTop: `1px solid ${CD.lineSoft}` }} title={desc}><span className="text-[12px]" style={{ color: CD.ink }}>{label}</span><Sw on={!!(e.caps || {})[k]} click={() => toggleCap(e, k)} /></label>)}</div>

                <div className="text-[10px] uppercase tracking-widest mb-1.5 mt-5" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>Apps in their dock</div>
                <div className="flex flex-wrap gap-1.5">{APPS.map(([id, label]) => { const on = apps ? apps.includes(id) : true; return <button key={id} onClick={() => toggleApp(e, id)} className="text-[11px] px-2 py-1" style={{ borderRadius: 7, border: `1px solid ${on ? CD.ink : CD.line}`, background: on ? CD.ink : 'transparent', color: on ? 'var(--cd-on-ink)' : CD.faint }}>{label}</button>; })}</div>
                <div className="text-[10.5px] mt-1.5" style={{ color: CD.faint }}>Only the highlighted apps appear in their dock.</div>
              </>)}

              <div className="text-[10px] uppercase tracking-widest mb-1.5 mt-5" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>Security</div>
              {(() => {
                const sid = loginId;
                const acct = loginAcct;
                const mailTo = isWorkEmail(e.email) ? e.email.trim() : null;
                /* No password from the manager: the server issues a temporary one
                   and emails it to the work email, or hands it back to be read out
                   once when there is no address. They pick their own on the way in. */
                const doCreate = () => {
                  setSrvBusy(true); setSrvMsg(''); setNewSignIn(m => ({ ...m, [e.id]: null }));
                  srvCall('POST', '/api/staff', { staffId: sid, name: e.name, role: SRV_ROLE[e.role] || 'teller', ...(mailTo ? { email: mailTo } : {}) })
                    .then(d => {
                      const s = (d && d.signIn) || {};
                      setNewSignIn(m => ({ ...m, [e.id]: { detail: s.detail || '', temp: s.tempPassword || null } }));
                      setEmp(e.id, { codeLinked: true });
                      log('Sign-in created', e.name + ' \u00b7 ' + sid + (s.delivered === 'sent' ? ' \u00b7 emailed' : ''));
                      srvReload();
                    })
                    .catch(err => setSrvMsg(String(err.message || err)))
                    .then(() => setSrvBusy(false));
                };
                const doReset = () => {
                  if (srvPw.length < 8) { setSrvMsg('Temporary password needs at least 8 characters.'); return; }
                  setSrvBusy(true); setSrvMsg('');
                  srvCall('POST', '/api/staff/' + encodeURIComponent(sid) + '/password', { password: srvPw })
                    .then(() => { log('Password reset', e.name + ' \u00b7 temporary issued'); setSrvPw(''); srvReload(); })
                    .catch(err => setSrvMsg(String(err.message || err)))
                    .then(() => setSrvBusy(false));
                };
                const doToggle = () => {
                  setSrvBusy(true); setSrvMsg('');
                  srvCall('PATCH', '/api/staff/' + encodeURIComponent(sid), { active: !acct.active })
                    .then(() => { log(acct.active ? 'Sign-in disabled' : 'Sign-in enabled', e.name + ' \u00b7 ' + sid); srvReload(); })
                    .catch(err => setSrvMsg(String(err.message || err)))
                    .then(() => setSrvBusy(false));
                };
                return (
                  <div className="p-3 mb-1" style={{ border: `1px solid ${CD.line}`, borderRadius: 11, background: CD.panel }}>
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-sm font-medium" style={{ color: CD.ink }}>Sign-in password</div>
                        <div className="text-[11px] mt-0.5" style={{ color: CD.mute }}>
                          {srvState === 'offline' ? 'Server unavailable. Passwords are managed on the live desk.' :
                            srvState === 'forbidden' ? 'Only a manager or the owner can manage sign-ins.' :
                            srvState === 'loading' ? 'Checking the server…' :
                            !sid ? 'Type their name above. Their username fills in by itself.' :
                            !acct ? (mailTo ? 'No sign-in yet. Create it and we’ll email their username and a temporary password to ' + mailTo + '.' : 'No sign-in yet. Create it and you’ll get a temporary password to give them in person.') :
                            !acct.active ? 'Sign-in disabled — they can’t get in until it’s re-enabled.' :
                            acct.mustChangePassword ? 'Temporary password issued — they’ll set their own at first sign-in.' :
                            'Password set by the employee. Only they know it. Reset issues a new temporary one.'}
                        </div>
                      </div>
                      {acct && <span className="text-[9px] px-1.5 py-0.5 font-semibold flex-none" style={{ background: acct.active ? CD.greenSoft : CD.flagSoft, color: acct.active ? CD.green : CD.flag, borderRadius: 999, fontFamily: 'Space Mono, monospace' }}>{acct.active ? (acct.mustChangePassword ? 'TEMP ISSUED' : 'ACTIVE') : 'DISABLED'}</span>}
                    </div>
                    {srvState === 'ok' && sid && (
                      <div className="flex items-center gap-2 mt-2.5" style={{ opacity: srvBusy ? 0.5 : 1, pointerEvents: srvBusy ? 'none' : 'auto' }}>
                        {!acct
                          ? <button onClick={doCreate} className="text-[11.5px] px-2.5 py-1.5 font-semibold flex-none" style={{ background: CD.ink, color: 'var(--cd-on-ink)', borderRadius: 8 }}>{mailTo ? 'Create sign-in & email it' : 'Create sign-in'}</button>
                          : (<React.Fragment>
                              <input type="text" value={srvPw} onChange={ev => setSrvPw(ev.target.value)} placeholder="temporary password · min 8 chars" className="flex-1 text-[12px] px-2.5 py-1.5 outline-none" style={{ ...inSty, fontFamily: 'Space Mono, monospace' }} />
                              <button onClick={doReset} className="text-[11.5px] px-2.5 py-1.5 font-semibold flex-none" style={{ background: CD.ink, color: 'var(--cd-on-ink)', borderRadius: 8 }}>Reset password</button>
                              <button onClick={doToggle} className="text-[11.5px] px-2.5 py-1.5 flex-none" style={{ border: `1px solid ${acct.active ? CD.flagSoft : CD.line}`, background: acct.active ? CD.flagSoft : 'transparent', color: acct.active ? CD.flag : CD.ink, borderRadius: 8 }}>{acct.active ? 'Disable' : 'Enable'}</button>
                            </React.Fragment>)}
                      </div>
                    )}
                    {srvMsg && <div className="text-[11px] mt-1.5" style={{ color: CD.flag }}>{srvMsg}</div>}
                    {newSignIn[e.id] && (<div className="text-[11px] mt-2" style={{ color: CD.mute }}>
                      {newSignIn[e.id].detail}
                      {newSignIn[e.id].temp && <div className="mt-1.5 text-[15px] font-bold tracking-[0.12em]" style={{ fontFamily: 'Space Mono, monospace', color: CD.green }}>{newSignIn[e.id].temp}</div>}
                      {newSignIn[e.id].temp && <div className="mt-1" style={{ color: CD.faint }}>Shown once — it can’t be looked up again.</div>}
                    </div>)}
                  </div>
                );
              })()}
            {/* The PIN is held on the server, hashed. Nobody can read it back,
                not even here. Forgotten means reissued: one fresh code, shown
                once, which also clears any lockout. They change it on first use. */}
            <div className="py-3" style={{ borderTop: `1px solid ${CD.lineSoft}` }}>
              <div className="pin-issue-row">
                <div className="pin-issue-copy">
                  <div className="text-sm" style={{ color: CD.ink }}>Transaction PIN</div>
                  <div className="text-[12px] mt-0.5" style={{ color: CD.ink, lineHeight: 1.45 }}>The 4-digit PIN this person enters to take a till, switch accounts, and void a deal. It cannot be looked up. Issue a new one if they have forgotten it.</div>
                </div>
                <div className="pin-issue-actions">
                  {newPin[e.id] && newPin[e.id].pin
                    ? <span className="text-[15px] font-bold tracking-[0.3em]" style={{ fontFamily: 'Space Mono, monospace', color: CD.ink }}>{newPin[e.id].pin}</span>
                    : <span className="text-[13px] font-bold tracking-[0.3em]" style={{ fontFamily: 'Space Mono, monospace', color: CD.faint }}>••••</span>}
                  {loginAcct && !hideStaffBtn ? <button type="button" disabled={!!(newPin[e.id] && newPin[e.id].busy)} onClick={async () => {
                    setNewPin(m => ({ ...m, [e.id]: { busy: true } }));
                    const out = await issueStaffPin(loginId);
                    if (!out.ok) { setNewPin(m => ({ ...m, [e.id]: { err: out.err } })); return; }
                    setNewPin(m => ({ ...m, [e.id]: { pin: out.pin } }));
                    log('Transaction PIN', e.name + ' · new PIN issued');
                  }} className="text-[13px] font-semibold" style={{ minHeight: 44, padding: '0 14px', border: `1px solid ${CD.line}`, borderRadius: 8, color: CD.ink, background: CD.panel }}>{newPin[e.id] && newPin[e.id].busy ? 'Issuing…' : 'Issue a new PIN'}</button>
                    : loginAcct ? null
                    : <span className="text-[12px]" style={{ color: CD.ink }}>Create their sign-in first</span>}
                </div>
              </div>
              {loginAcct && hideStaffBtn && pinIssueRank(serverRole || me.role) >= pinIssueRank("branch_manager") && !(serverStaffId && loginId === serverStaffId) && <div className="text-[13px] mt-2" style={{ color: CD.ink, lineHeight: 1.45 }}>{PIN_ISSUE_COPY.role_exceeds_yours}</div>}
              {newPin[e.id] && newPin[e.id].err && <div className="text-[13px] mt-2" style={{ color: CD.flag }}>{newPin[e.id].err}</div>}
              {newPin[e.id] && newPin[e.id].pin && <div className="text-[13px] mt-2" style={{ color: CD.ink, lineHeight: 1.45 }}>Read this to {e.name} now. It is shown once and cannot be looked up again. They change it the first time they use it.</div>}
            </div>
              {pinOwner ? <Row title="Require PIN" desc="When on, this person enters their PIN to switch to their account, take a till, and void a deal."><PinSw label={'Require PIN for ' + e.name} on={e.requirePin !== false} click={() => setEmp(e.id, { requirePin: e.requirePin === false }, `${e.name} · PIN ${e.requirePin === false ? 'required' : 'optional'}`)} /></Row> : <div className="flex items-center justify-between gap-3 py-3" style={{ borderTop: `1px solid ${CD.lineSoft}`, minHeight: 44 }}><span className="min-w-0"><span className="block text-sm" style={{ color: CD.ink }}>Require PIN</span><span data-pin-locked="require" className="block text-[12px]" style={{ color: CD.pinNote }}>Only the owner can change this.</span></span><span data-pin-state="require" className="inline-flex items-center flex-none text-[12px]" style={{ color: CD.ink, minHeight: 44 }}>{e.requirePin === false ? 'Off' : 'On'}</span></div>}

              <div className="flex items-center justify-between mt-5 pt-4" style={{ borderTop: `1px solid ${CD.line}` }}>
                {isOwner ? <span className="text-[11px]" style={{ color: CD.faint }}>The owner account can’t be blocked or removed here.</span> : (<>
                  <label className="flex items-center gap-2 text-[12px]" style={{ color: CD.ink }}><Sw on={blocked} click={() => { setEmp(e.id, { active: blocked }, `${e.name} · ${blocked ? 'unblocked' : 'blocked'}`); if (loginAcct) srvSetActive(e.code, blocked); }} /> Block this account</label>
                  <button onClick={() => { if (loginAcct) srvSetActive(e.code, false); removeEmp(e.id, e.name); setEmpSel(null); }} className="flex items-center gap-1.5 text-[12px] px-2.5 py-1.5" style={{ border: `1px solid ${CD.flagSoft}`, background: CD.flagSoft, color: CD.flag, borderRadius: 8 }}><Ic n="trash" s={13} c={CD.flag} /> Remove</button>
                </>)}
              </div>
            </div>);
          };
          const sel = empSel && emps.find(e => e.id === empSel);
          if (sel) return empDetail(sel);
          return (<div>
            <SectionTitle icon="users" title="Employees" sub="Everyone with an account. Click a person to open their profile, set what they can do, and manage access." />
            <div className="mb-4 p-3.5" style={{ border: `1px solid ${CD.line}`, borderRadius: 12, background: 'var(--cd-chip)' }}>
              <div className="text-[10px] uppercase tracking-widest mb-1.5 flex items-center gap-1.5" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}><Ic n="lock" s={11} c={CD.faint} /> PIN security</div>
              <div className="text-[12px] mb-1" style={{ color: CD.ink, lineHeight: 1.45 }}>The PIN is a quick in-app check. Sign-in still uses each person's password. A manager issues a PIN, and that person changes it the first time they use it.</div>
              <div className="flex items-center justify-between gap-3" style={{ borderTop: `1px solid ${CD.lineSoft}`, minHeight: 44 }}><span className="min-w-0"><span className="block text-[13px]" style={{ color: CD.ink }}>Require PIN to switch account</span>{pinOwner ? <span className="block text-[12px]" style={{ color: CD.ink }}>Prove it’s them before loading another person’s desk.</span> : <span data-pin-locked="switch" className="block text-[12px]" style={{ color: CD.pinNote }}>Only the owner can change this.</span>}</span>{pinOwner ? <PinSw label="Require PIN to switch account" on={settings.pinOnSwitch !== false} click={() => toggleSet('pinOnSwitch', 'PIN on account switch')} /> : <span data-pin-state="switch" className="inline-flex items-center flex-none text-[12px]" style={{ color: CD.ink, minHeight: 44 }}>{settings.pinOnSwitch === false ? 'Off' : 'On'}</span>}</div>
              <div className="flex items-center justify-between gap-3" style={{ borderTop: `1px solid ${CD.lineSoft}`, minHeight: 44 }}><span className="min-w-0"><span className="block text-[13px]" style={{ color: CD.ink }}>Require PIN to take a till</span>{pinOwner ? <span className="block text-[12px]" style={{ color: CD.ink }}>Entering or taking over a drawer asks for the operator’s PIN.</span> : <span data-pin-locked="till" className="block text-[12px]" style={{ color: CD.pinNote }}>Only the owner can change this.</span>}</span>{pinOwner ? <PinSw label="Require PIN to take a till" on={settings.pinOnTill !== false} click={() => toggleSet('pinOnTill', 'PIN on till switch')} /> : <span data-pin-state="till" className="inline-flex items-center flex-none text-[12px]" style={{ color: CD.ink, minHeight: 44 }}>{settings.pinOnTill === false ? 'Off' : 'On'}</span>}</div>
              <div className="flex items-center justify-between gap-3" style={{ borderTop: `1px solid ${CD.lineSoft}`, minHeight: 44 }}><span className="min-w-0"><span className="block text-[13px]" style={{ color: CD.ink }}>Require PIN to void a transaction</span>{pinOwner ? <span className="block text-[12px]" style={{ color: CD.ink }}>Reversing a posted deal asks the operator to confirm with their PIN.</span> : <span data-pin-locked="void" className="block text-[12px]" style={{ color: CD.pinNote }}>Only the owner can change this.</span>}</span>{pinOwner ? <PinSw label="Require PIN to void a transaction" on={settings.pinOnVoid !== false} click={() => toggleSet('pinOnVoid', 'PIN on void')} /> : <span data-pin-state="void" className="inline-flex items-center flex-none text-[12px]" style={{ color: CD.ink, minHeight: 44 }}>{settings.pinOnVoid === false ? 'Off' : 'On'}</span>}</div>
              {pinOwner && <div className="text-[12px] mt-1.5" style={{ color: CD.ink }}>Exempt one person from these prompts with Require PIN in their profile.</div>}
            </div>
            {window.CDOS.TeamBoard && (branches || []).length > 0 && (<div className="mb-5">
              <div className="text-[10px] uppercase tracking-widest mb-1.5" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>Who works where</div>
              {React.createElement(window.CDOS.TeamBoard, { me, log, branches, setBranches, settings, setSettings })}
            </div>)}
            <div className="text-[10px] uppercase tracking-widest mb-1.5" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>Accounts · {emps.length}</div>
            {emps.map(empRow)}
            <button onClick={() => setEmpSel(addEmp())} className="flex items-center gap-1.5 px-3 py-2 mt-1 text-[13px] font-semibold text-white" style={{ background: CD.ink, borderRadius: 9 }}><Ic n="plus" s={15} c="var(--cd-on-ink)" /> Add employee</button>
          </div>);
        })()}

        {tab === 'business' && (<div>
          <SectionTitle icon="building" title="Business profile" sub={showsFintracIdentity(settings) ? "Identity for receipts, reports and the desk header. The FINTRAC fields must match your enrolment exactly." : "Identity for receipts, reports and the desk header."} />
          <GroupLabel>Identity</GroupLabel>
          <div className="cd-srow flex items-center justify-between flex-wrap" style={{ gap: 16 }}>
            <div className="min-w-0" style={{ flex: '1 1 200px' }}>
              <div className="text-[14px] font-bold" style={{ color: CD.ink }}>Business logo</div>
              <div className="text-[12.5px] mt-[3px]" style={{ color: CD.mute, lineHeight: 1.5 }}>Shown in the desk header and on receipts.</div>
            </div>
            <div className="flex items-center gap-3 flex-none">
              <div className="grid place-items-center flex-none" style={{ width: 44, height: 44, borderRadius: 10, background: settings.logo ? 'transparent' : CD.lineSoft, overflow: 'hidden' }}>
                {settings.logo ? <img src={settings.logo} alt="logo" style={{ width: 44, height: 44, objectFit: 'contain' }} /> : <Ic n="building" s={20} c={CD.faint} />}
              </div>
              <label className="text-xs px-2.5 py-1.5 cursor-pointer flex items-center gap-1.5" style={{ background: CD.ink, color: 'var(--cd-on-ink)', borderRadius: 7 }}><Ic n="upload" s={12} c="var(--cd-on-ink)" /> Upload<input type="file" accept="image/*" className="hidden" onChange={e => e.target.files[0] && uploadLogo(e.target.files[0])} /></label>{logoErr && <span className="text-[11px]" style={{ color: CD.flag }}>{logoErr}</span>}
              {settings.logo && <button onClick={() => set('logo', null, 'logo removed')} className="text-xs px-2.5 py-1.5" style={{ border: `1px solid ${CD.line}`, borderRadius: 7, color: CD.mute }}>Remove</button>}
            </div>
          </div>
          <Field row label="Legal business name"><Inp k="bizName" placeholder="York Foreign Exchange Inc." /></Field>
          <Field row label="Operating / trade name"><Inp k="operatingName" placeholder="York Currency Exchange" /></Field>
          <Field row label={showsFintracIdentity(settings) ? "FINTRAC MSB registration #" : "MSB registration #"} desc="Your money-services-business registration number."><Inp k="msbNumber" placeholder="M21-0000000" /></Field>
          <Field row label="Registration expires" desc="When the registration runs out. Home reminds you sixty days before."><Inp k="msbExpiry" type="date" /></Field>
          <Field row label="Desk name" desc="The desk shown under your branch in the header, for example Desk 1."><Inp k="deskName" placeholder="Desk 1" /></Field>
          <GroupLabel>Contact</GroupLabel>
          <Field row label="Phone"><Inp k="bizPhone" placeholder="(416) 555-0100" /></Field>
          <Field row label="Email"><Inp k="bizEmail" placeholder="desk@business.com" /></Field>
          <Field row label="Street address"><Inp k="bizAddress" placeholder="120 Adelaide St W" /></Field>
          <Field row label="City"><Inp k="bizCity" placeholder="Toronto" /></Field>
          <Field row label="Region"><Inp k="bizRegion" placeholder="ON" /></Field>
          <Field row label="Postal / ZIP"><Inp k="bizPostal" placeholder="M5H 1T1" /></Field>
          <Field row label="Country"><select value={settings.bizCountry || ''} onChange={e => set('bizCountry', e.target.value)} className="w-full text-sm px-2.5 py-2 outline-none" style={inSty}><option value="">Select a country…</option>{COUNTRIES.map(c => <option key={c}>{c}</option>)}</select></Field>

          <div>
            <GroupLabel>Business hours</GroupLabel>
            <div className="text-[11px] mb-3" style={{ color: CD.mute, maxWidth: 560 }}>When you're open, day by day. Shown on your public site's Visit page and your rate page, which says open or closed from it. The same hours as Rates → Website &amp; window.</div>
            {serverNewer && <div role="status" className="flex items-center gap-2 flex-wrap p-2.5 mb-3 text-[11.5px]" style={{ border: `1px solid ${CD.line}`, borderRadius: 10, background: 'var(--cd-paper-soft)', color: CD.ink }}>
              <span className="flex-1" style={{ minWidth: 220 }}>Your rate page has newer contact details or hours than these (changed in Rates → Website &amp; window).</span>
              <button onClick={usePublished} className="text-[12px] px-2.5 py-1.5 font-semibold" style={{ background: CD.ink, color: 'var(--cd-on-ink)', borderRadius: 8 }}>Use the published details</button>
            </div>}
            {keepText && <div className="p-2.5 mb-3 text-[11.5px]" style={{ border: `1px solid ${CD.line}`, borderRadius: 10, background: 'var(--cd-paper-soft)', color: CD.mute, lineHeight: 1.6 }}>
              <div style={{ color: CD.ink }}>Your hours are published as text:</div>
              {textLines.map((h, i) => <div key={i}>{h.days} {h.hours}</div>)}
              <div className="mt-1">Set them day by day below so your rate page can say open or closed. Until you change a day, publishing keeps these lines.</div>
            </div>}
            <div role="group" aria-label="Opening hours by day">
              {[1, 2, 3, 4, 5, 6, 0].map(di => { const d = week[di]; return (
                <div key={di} className="flex items-center gap-2.5 mb-1.5 flex-wrap">
                  <span className="text-[13px] font-semibold" style={{ width: 96, color: CD.ink }}>{DAY_NAMES[di]}</span>
                  <IdSwitch on={!!d} label={'Open on ' + DAY_NAMES[di]} onFlip={() => setWeek(week.map((x, j) => (j === di ? (x ? null : [9.5, 18]) : x)))} />
                  {d ? (<span className="flex items-center gap-1.5">
                    <select aria-label={DAY_NAMES[di] + ' opens'} value={String(d[0])} onChange={ev => { const v = +ev.target.value; setWeek(week.map((x, j) => (j === di ? [v, Math.max(v + 0.5, d[1])] : x))); }} className="text-[12.5px] px-2 py-1.5 outline-none" style={{ ...inSty, fontFamily: 'Space Mono, monospace' }}>{TIME_OPTS.map(t => <option key={t} value={String(t)}>{clockOf(t)}</option>)}</select>
                    <span className="text-[12px]" style={{ color: CD.faint }}>to</span>
                    <select aria-label={DAY_NAMES[di] + ' closes'} value={String(d[1])} onChange={ev => { const v = +ev.target.value; setWeek(week.map((x, j) => (j === di ? [Math.min(d[0], v - 0.5), v] : x))); }} className="text-[12.5px] px-2 py-1.5 outline-none" style={{ ...inSty, fontFamily: 'Space Mono, monospace' }}>{TIME_OPTS.map(t => <option key={t} value={String(t)}>{clockOf(t)}</option>)}</select>
                  </span>) : <span className="text-[12.5px]" style={{ color: CD.faint }}>Closed</span>}
                </div>); })}
            </div>
          </div>

          {siteInfo && siteInfo.siteSlug && (() => {
            const siteUrl = window.location.origin + '/sites/' + siteInfo.siteSlug + '/';
            return (
              <div>
                <GroupLabel>Your public site</GroupLabel>
                <div className="text-[11px] mb-3" style={{ color: CD.mute, maxWidth: 560 }}>CurrencyDesk hosts your customer-facing website — rate board, converter and all — and it always shows whatever you publish from the desk.</div>
                <div className="flex items-center gap-2 mb-3 p-2.5" style={{ border: `1px solid ${CD.line}`, borderRadius: 10, background: CD.panel }}>
                  <span className="text-[11px] flex-none" style={{ color: CD.faint }}>Hosted at</span>
                  <a href={siteUrl} target="_blank" rel="noreferrer" className="text-[12.5px] font-semibold truncate" style={{ color: CD.ink, fontFamily: 'Space Mono, monospace' }}>{siteUrl.replace(/^https?:\/\//, '')}</a>
                  <span className="text-[10px] px-1.5 py-0.5 font-semibold flex-none ml-auto" style={{ background: CD.greenSoft, color: CD.green, borderRadius: 999, fontFamily: 'Space Mono, monospace' }}>LIVE</span>
                </div>
                <Field label="Your own domain" desc="When you're ready, point your domain's DNS (CNAME or ALIAS) at this server and add it in the hosting dashboard for HTTPS — the same site answers on it automatically. Clear the field to disconnect.">
                  <div className="flex items-center gap-2">
                    <input value={siteDraft} onChange={ev => setSiteDraft(ev.target.value)} placeholder="e.g. yorkfx.ca" className="flex-1 text-sm px-2.5 py-2 outline-none" style={{ ...inSty, fontFamily: 'Space Mono, monospace' }} />
                    <button onClick={saveSiteDomain} disabled={siteBusy} className="text-[12px] px-3 py-2 font-semibold flex-none" style={{ background: CD.ink, color: 'var(--cd-on-ink)', borderRadius: 8, opacity: siteBusy ? 0.5 : 1 }}>{(siteInfo.siteDomain || '') === siteDraft.trim().toLowerCase() ? 'Saved' : 'Save'}</button>
                  </div>
                </Field>
                {siteInfo.siteDomain && <div className="text-[11px] mt-1.5" style={{ color: CD.green }}>Connected: <b style={{ fontFamily: 'Space Mono, monospace' }}>{siteInfo.siteDomain}</b> serves your site the moment DNS points here.</div>}
                <div className="mt-4 pt-3" style={{ borderTop: `1px solid ${CD.lineSoft}` }}>
                  <div className="text-[11px] mb-1.5" style={{ color: CD.mute }}>Push contact &amp; hours to the site</div>
                  <div className="text-[10.5px] mb-2.5" style={{ color: CD.faint }}>Publishes the phone, email, address and business hours from above — the site updates the moment you do.</div>
                  <div className="p-2.5 mb-2.5 text-[11px]" style={{ border: `1px solid ${CD.line}`, borderRadius: 10, background: 'var(--cd-paper-soft)', color: CD.mute, lineHeight: 1.7 }}>
                    <div><b style={{ color: CD.ink }}>{settings.bizPhone || '—'}</b>{settings.bizEmail ? ' · ' + settings.bizEmail : ''}</div>
                    {settings.bizAddress && <div>{settings.bizAddress}{settings.bizCity ? ', ' + settings.bizCity : ''}</div>}
                    {(keepText ? textLines : weekLines(week)).map((h, i) => <div key={i}>{h.days} {h.hours}</div>)}
                  </div>
                  <button onClick={publishSiteConfig} disabled={pubBusy} className="text-[12px] px-3 py-2 font-semibold" style={{ background: CD.ink, color: 'var(--cd-on-ink)', borderRadius: 8, opacity: pubBusy ? 0.5 : 1 }}>Publish contact &amp; hours →</button>
                  {siteInfo.siteConfig && siteInfo.siteConfig.updatedAt && <span className="text-[10.5px] ml-2.5" style={{ color: CD.faint }}>Last published {new Date(siteInfo.siteConfig.updatedAt).toLocaleString()}</span>}
                  {pubMsg && <div className="text-[11px] mt-1.5" style={{ color: pubMsg.startsWith('Published') ? CD.green : CD.flag }}>{pubMsg}</div>}
                </div>
                {siteMsg && <div className="text-[11px] mt-1.5" style={{ color: siteMsg.startsWith('Saved') || siteMsg.startsWith('Domain') ? CD.green : CD.flag }}>{siteMsg}</div>}
              </div>
            );
          })()}
          {showsFintracIdentity(settings) ? (<div>
            <GroupLabel>FINTRAC reporting identity</GroupLabel>
            <div className="text-[11px] mb-3" style={{ color: CD.mute }}>Set once per business when you enrol in the FINTRAC Web Reporting System (FWR). These pre-fill Section 1 of every LCTR / EFTR, so the desk never asks for them again.</div>
            <Field row label="Reporting entity number" desc="7-digit ID FINTRAC assigns on enrolment."><Inp k="reportingEntityNumber" placeholder="1234567" /></Field>
            <Field row label="Reporting entity location #" desc="Branch / location ID from FWR."><Inp k="locationNumber" placeholder="00001" /></Field>
            <Field row label="Activity sector"><select value={settings.activitySector || 'Money services business'} onChange={e => set('activitySector', e.target.value)} className="w-full text-sm px-2.5 py-2 outline-none" style={inSty}>{['Money services business', 'Foreign exchange dealer', 'Remittance / funds transfer', 'Dealer in precious metals'].map(c => <option key={c}>{c}</option>)}</select></Field>
            <Field row label="FINTRAC contact name" desc="Compliance contact; must match FWR."><Inp k="fintracContactName" placeholder="Compliance officer name" /></Field>
          </div>) : null}
        </div>)}

        {tab === 'locations' && (<div>
          <SectionTitle icon="wallet" title="Branch network" sub="Set up each branch, add its tills, then assign a staff member to each till. The header station switcher, the Till and the Branch Network all read this one list." />
          <div className="flex justify-end mb-2">
            <button onClick={() => setAddingLoc(true)} className="text-xs px-2.5 py-1.5 flex items-center gap-1.5" style={{ background: CD.ink, color: 'var(--cd-on-ink)', borderRadius: 7 }} title="Enterprise · $699/mo per location"><Ic n="plus" s={12} c="var(--cd-on-ink)" /> Add location</button>
          </div>
          <div className="space-y-3">
            {(branches || []).map(b => (
              <div key={b.id} style={{ border: `1px solid ${CD.line}`, borderRadius: 12, background: CD.panel, overflow: 'hidden' }}>
                <div className="flex items-center gap-2 p-2.5" style={{ borderBottom: `1px solid ${CD.lineSoft}`, background: 'var(--cd-paper-soft)' }}>
                  <span className="grid place-items-center flex-none" style={{ width: 26, height: 26, borderRadius: 7, background: CD.lineSoft }}><Ic n="building" s={14} c={CD.ink} /></span>
                  <input value={b.name} onChange={e => setBranchF(b.id, { name: e.target.value })} className="text-sm font-medium px-2 py-1 outline-none" style={{ ...inSty, width: 168 }} />
                  <input value={b.code} onChange={e => setBranchF(b.id, { code: e.target.value })} className="text-[11px] px-2 py-1 outline-none" style={{ ...inSty, width: 84, fontFamily: 'Space Mono, monospace' }} />
                  <input value={b.city || ''} placeholder="City / address" onChange={e => setBranchF(b.id, { city: e.target.value })} className="text-[11px] px-2 py-1 outline-none flex-1 min-w-0" style={inSty} />
                  <button onClick={() => setBranchF(b.id, { status: b.status === 'open' ? 'closed' : 'open' })} className="text-[10.5px] px-2 py-1 flex-none" style={{ borderRadius: 6, border: `1px solid ${CD.line}`, color: b.status === 'open' ? CD.green : CD.faint }}>{b.status}</button>
                  <button onClick={() => removeBranchF(b.id)} title="Remove location" className="grid place-items-center flex-none" style={{ width: 28, height: 28, borderRadius: 6, color: CD.faint }}><Ic n="trash" s={14} /></button>
                </div>
                <div className="p-2.5 space-y-1.5">
                  {(b.tills || []).map(t => (
                    <div key={t.id} className="flex items-center gap-2 flex-wrap">
                      <Ic n="wallet" s={13} c={CD.mute} />
                      <input value={t.name} onChange={e => setTillF(b.id, t.id, { name: e.target.value })} className="text-[12px] px-2 py-1 outline-none" style={{ ...inSty, width: 150 }} />
                      <span className="text-[10.5px]" style={{ color: CD.faint }}>assigned to</span>
                      <select value={t.teller || ''} onChange={e => setTillF(b.id, t.id, { teller: e.target.value })} className="text-[12px] px-1.5 py-1 outline-none" style={inSty}>
                        <option value="">unassigned</option>
                        {STAFF.map(s => <option key={s.name} value={s.name}>{s.name} · {s.role}</option>)}
                      </select>
                      <button onClick={() => setTillF(b.id, t.id, { status: t.status === 'open' ? 'closed' : 'open' })} className="text-[10.5px] px-2 py-1" style={{ borderRadius: 6, border: `1px solid ${CD.line}`, color: t.status === 'open' ? CD.green : CD.faint }}>{t.status}</button>
                      <button onClick={() => removeTillF(b.id, t.id)} title="Remove till" className="grid place-items-center ml-auto" style={{ width: 26, height: 26, borderRadius: 6, color: CD.faint }}><Ic n="trash" s={13} /></button>
                    </div>
                  ))}
                  <button onClick={() => addTillF(b.id)} className="text-[11px] px-2.5 py-1.5 flex items-center gap-1.5 mt-1" style={{ border: `1px dashed ${CD.line}`, borderRadius: 7, color: CD.mute }}><Ic n="plus" s={12} /> Add till</button>
                </div>
              </div>
            ))}
            {!(branches && branches.length) && <div className="text-[12px] text-center py-8" style={{ color: CD.faint, border: `1px dashed ${CD.line}`, borderRadius: 12 }}>No locations yet — add your first.</div>}
          </div>
          <p className="mt-3 text-[11px]" style={{ color: CD.faint }}>One source of truth for your network. The <b>Branch Network</b> app uses this for daily cash movements; here is where you set it up — adding a location updates the plan ($699/mo each) and can fund the new sub-vault from the main vault.</p>
          {addingLoc && window.CDOS._stations && window.CDOS._stations.AddBranchModal && React.createElement(window.CDOS._stations.AddBranchModal, {
            branches: branches || [], employees: settings.employees || [], mainB: (branches || []).find(b => b.main) || (branches || [])[0],
            onClose: () => setAddingLoc(false),
            onCreate: ({ name, code, city, managerId, fund }) => {
              const id = 'b' + Date.now();
              const homeKey = quoteHome || 'CAD';
              const nb = { id, name, code, city, status: 'open', main: false, dealsToday: 0, volToday: 0, vault: { [homeKey]: 0 }, tills: [{ id: id + 't1', name: 'Till 1', teller: '', operator: '', status: 'open', cash: { [homeKey]: 0 } }] };
              let list = [...(branches || []), nb];
              const mainB = list.find(b => b.main);
              if (fund > 0 && mainB && setBranchMoves && window.CDOS._stations.applyMove) {
                const r = window.CDOS._stations.applyMove(list, branchMoves || [], { kind: 'vault', fromB: mainB.id, toB: id, ccy: homeKey, amt: fund, fromLabel: mainB.code + ' · Vault', toLabel: code + ' · Vault' }, me.name);
                list = r.branches; setBranchMoves(r.moves); log(r.verb, r.detail);
              }
              setBranches(list);
              if (managerId) setSettings(s => ({ ...s, employees: (s.employees || []).map(e => e.id === managerId ? { ...e, branches: e.branches === '*' ? '*' : [...(Array.isArray(e.branches) ? e.branches : []), id], home: e.home || id } : e) }));
              log('Location added', `${name} · ${code} — plan now ${list.length} × $699/mo`);
              setAddingLoc(false);
            }
          })}
        </div>)}

        {tab === 'localization' && (<div>
          <SectionTitle icon="globe" title="Localization" sub="Region, formats and the currency your books are kept in." />
          <GroupLabel>Region</GroupLabel>
          <Row title="Base currency" desc="Thresholds, drawer totals and reports are expressed in this currency. Changing it converts your thresholds at the live rate."><select value={base} onChange={e => { const nb = e.target.value; const ob = base; if (nb === ob) return; const conv = (v) => { const n = +v || 0; if (!n) return v; const cad = ob === 'CAD' ? n : n / (crossRate('CAD', ob) || 1); const out = nb === 'CAD' ? cad : cad * (crossRate('CAD', nb) || 1); return Math.round(out); }; setSettings(s => ({ ...s, baseCurrency: nb, threshold: conv(s.threshold), idRequiredOver: conv(s.idRequiredOver) })); log('Base currency changed', `${ob} → ${nb} · thresholds converted`); }} className="text-sm px-2.5 py-2 outline-none" style={{ ...inSty, width: 120 }}>{[...new Set(['CAD', 'USD', 'EUR', 'GBP', 'AUD', ...CURX])].map(c => <option key={c}>{c}</option>)}</select></Row>
          <Row title="Operating country / jurisdiction" desc="Where this desk operates — pick the country, then the state or province when one applies."><select value={settings.bizCountry || ''} onChange={e => setSettings(s => ({ ...s, bizCountry: e.target.value, bizRegion: '' }))} className="text-sm px-2.5 py-2 outline-none" style={{ ...inSty, width: 200 }}><option value="">Select a country…</option>{COUNTRIES.map(c => <option key={c}>{c}</option>)}</select></Row>
          {JURIS_REGIONS[settings.bizCountry || ''] && (() => { const jr = JURIS_REGIONS[settings.bizCountry || '']; return (
            <Row title={jr.label} desc={`The ${jr.label.toLowerCase()} your licence is held in — shown on reports and used for jurisdiction rules.`}><select value={settings.bizRegion || ''} onChange={e => set('bizRegion', e.target.value, `${jr.label} ${e.target.value}`)} className="text-sm px-2.5 py-2 outline-none" style={{ ...inSty, width: 240 }}><option value="">Select {jr.label.toLowerCase()}…</option>{jr.opts.map(o => <option key={o}>{o}</option>)}</select></Row>); })()}
          <Row title="Timezone"><select value={settings.timezone || 'America/Toronto'} onChange={e => set('timezone', e.target.value)} className="text-sm px-2.5 py-2 outline-none" style={{ ...inSty, width: 220 }}>{TIMEZONES.map(t => <option key={t}>{t}</option>)}</select></Row>
          <GroupLabel>Formats</GroupLabel>
          <Row title="Date format"><Seg value={settings.dateFormat || 'YYYY-MM-DD'} onPick={v => set('dateFormat', v, `date ${v}`)} opts={[['YYYY-MM-DD', 'YYYY-MM-DD'], ['DD/MM/YYYY', 'DD/MM/YYYY'], ['MM/DD/YYYY', 'MM/DD/YYYY']]} /></Row>
          <Row title="Time format" desc="How times read across the desk — e.g. the Audit Trail."><Seg value={settings.timeFormat || '12h'} onPick={v => set('timeFormat', v, `time ${v}`)} opts={[['12h', '12-hour'], ['24h', '24-hour']]} /></Row>
          <div className="mt-4 p-3 text-[11px] leading-relaxed flex items-start gap-2" style={{ background: CD.brassSoft, color: 'var(--cd-brass-text)', borderRadius: 9 }}><Ic n="alert" s={13} c="var(--cd-brass-text)" /><span>The live rate engine settles cash in CAD. Switching the base currency converts and relabels your thresholds and reported totals at the current mid-rate; live drawer counts stay in the currency held.</span></div>
        </div>)}

        {tab === 'compliance' && (() => {
          const describeEuLine = (line) => {
            if (!line) return '';
            const how = line.comparator === 'gt' ? 'more than' : 'at or above';
            const amount = line.threshold == null ? 'every deal' : `${how} ${line.threshold} ${line.currency || ''}`.trim();
            if (line.lineId === 'cash_identify') return `Cash identification ${amount}`;
            if (line.lineId === 'occasional_cdd') return `Full customer due diligence ${amount}`;
            if (line.lineId === 'transfer_cdd') return `Transfer customer due diligence ${amount} (${line.dealKind === 'eft' ? 'electronic transfer' : 'remittance'})`;
            return `${line.diligence || 'identify'} ${amount}`;
          };
          const REGIMES = (window.CDOS._compliance || {}).REGIMES || {};
          const pack = window.CDOS.deskPack ? window.CDOS.deskPack() : null;
          const baseline = !!(pack && (pack.baseline === true || pack.kind === 'baseline')) || !!(settings && settings.baselineRules && !(pack && pack.packId));
          const regime = window.CDOS.getRegime ? window.CDOS.getRegime(settings) : null;
          const isOwner = me.role === 'Owner';
          const recheckDays = +settings.recheckDays || 180;
          const reverifyDays = +settings.reverifyDays || 365;
          const escalateHighRisk = settings.escalateHighRisk !== false;
          const paused = window.CDOS.rulesMissing && window.CDOS.rulesMissing(settings);
          const disclaimer = (window.CDOS.baselineNotice && window.CDOS.baselineNotice())
            || "We don't have rules for your country yet. These are the international anti-money-laundering rules. Please check they match your country's laws.";
          const rulesNotice = (window.CDOS.rulesNotice && window.CDOS.rulesNotice())
            || ((settings && settings.baselineRules) || paused ? disclaimer : '');
          const jv = window.CDOS.jurisdictionViolations ? window.CDOS.jurisdictionViolations(settings) : [];
          const reportLine = window.CDOS.reportingLimit ? window.CDOS.reportingLimit(settings) : null;
          const aeV2Pack = !!(pack && pack.packId === 'pack-ae-v2');
          const reportLabel = aeV2Pack && !(reportLine && reportLine.amount != null)
            ? 'No cash report'
            : (reportLine && reportLine.amount != null ? reportLine.label : (baseline || (pack && pack.packId) ? '—' : fmt(+settings.threshold || 10000, base)));
          const baselineReports = (regime && regime.reports && regime.reports.length) ? regime.reports : [
            { code: 'CASH-RECORD', name: 'Large cash record' },
            { code: 'SUSPICIOUS', name: 'Suspicious transaction' },
            { code: 'SANCTIONS-STOP', name: 'Terrorist or sanctioned property' },
          ];
          /* The standalone build still offers the two browser packs. A desk
             the ledger has named shows that pack, and nothing else. */
          const standalone = !paused && !baseline && !(pack && pack.packId);
          const myCountry = settings.bizCountry || '';
          const matched = Object.values(REGIMES).filter(r => r.country === myCountry);
          const shownRegimes = matched.length ? matched : Object.values(REGIMES);
          const activeRid = settings.regime || '';
          const applyRegime = (id) => { const r = REGIMES[id]; if (!r) return; setSettings(s => ({ ...s, regime: id, threshold: r.threshold, baseCurrency: r.currency, idRequiredOver: r.idAt, aggHours: r.aggHours })); log('Jurisdiction pack applied', `${r.authority} · ${r.country}`); };
          return (<div data-testid="compliance-jurisdiction" data-facts={deskFacts}>
          <SectionTitle icon="shield" title="Compliance & jurisdiction" sub={baseline ? "These are the international rules. Check they match your country's laws." : "Set your regulator once and the whole rulebook fills in. Changing the pack is owner-only; the Compliance desk only reads it."} />
          {isOwner && <NameSelfOfficer />}

          {/* one-click jurisdiction packs. Hidden when this country has no pack,
              so the desk is not offered Canada's rules to apply instead. */}
          {rulesNotice ? <div role="status" data-rules-notice className="mb-4 px-3 py-2 text-[13px]" style={{ background: 'var(--cd-brass-soft, #f4efe4)', color: CD.ink, borderRadius: 9 }}>{rulesNotice}</div> : null}
          {!paused && <GroupLabel>Your jurisdiction</GroupLabel>}
          {!paused && baseline && (
            <div data-testid="baseline-pack" className="text-left p-3 mb-2" style={{ background: 'var(--cd-chip)', border: `1.5px solid ${CD.ink}`, borderRadius: 12 }}>
              <div className="flex items-center justify-between mb-1.5">
                <div>
                  <div className="text-[14px] font-semibold" style={{ color: CD.ink }}>International baseline (FATF)</div>
                  <div className="text-[11px]" style={{ color: CD.mute }}>Your country's financial intelligence unit</div>
                  <div className="text-[11px]" style={{ color: CD.faint }}>No named regulator</div>
                </div>
                <span className="text-[9px] px-2 py-0.5 font-semibold flex items-center gap-1" style={{ background: CD.ink, color: 'var(--cd-on-ink)', borderRadius: 999 }}><Ic n="check" s={10} c="var(--cd-on-ink)" /> ACTIVE</span>
              </div>
              <div className="text-[12px] mt-2" style={{ color: CD.ink }}>
                {baselineReports.map(r => (
                  <div key={r.code} className="mt-1">{r.name} <span style={{ color: CD.mute, fontFamily: 'Space Mono, monospace' }}>{r.code}</span></div>
                ))}
              </div>
            </div>
          )}
          {!paused && !baseline && pack && pack.packId && (
            <div data-testid="country-pack" className="text-left p-3 mb-2" style={{ background: 'var(--cd-chip)', border: `1.5px solid ${CD.ink}`, borderRadius: 12 }}>
              <div className="flex items-center justify-between mb-1.5">
                <div>
                  <div className="text-[14px] font-semibold" style={{ color: CD.ink }}>{pack.regulator || pack.name}</div>
                  <div className="text-[11px]" style={{ color: CD.mute }}>{pack.name}</div>
                </div>
                <span className="text-[9px] px-2 py-0.5 font-semibold flex items-center gap-1" style={{ background: CD.ink, color: 'var(--cd-on-ink)', borderRadius: 999 }}><Ic n="check" s={10} c="var(--cd-on-ink)" /> ACTIVE</span>
              </div>
              {pack.reportName ? <div className="text-[11px]" style={{ color: CD.mute }}>{pack.reportName}</div> : null}
              {pack.packId === 'pack-eu-v2' && (
                <div className="text-[12px] mt-2" style={{ color: CD.ink }} data-testid="eu-amlr-lines">
                  {(pack.idThresholds || []).map(line => (
                    <div key={(line.lineId || '') + (line.dealKind || '')} className="mt-1">{describeEuLine(line)}</div>
                  ))}
                  <div className="mt-1">Suspicious Transaction Report to your national financial intelligence unit, at any amount. No large-cash report.</div>
                </div>
              )}
              {pack.packId === 'pack-eu-v1' && isOwner && (
                <button type="button" data-testid="eu-amlr-opt-in" className="mt-3 text-[12px] font-semibold px-3 py-1.5"
                  style={{ background: CD.ink, color: 'var(--cd-on-ink)', borderRadius: 8, border: 'none', cursor: 'pointer' }}
                  onClick={async () => {
                    const api = window.CDOS && window.CDOS.Backend;
                    if (!api || !api.optInEuAmlr) return;
                    await api.optInEuAmlr();
                    if (window.CDOS.refreshJurisdiction) await window.CDOS.refreshJurisdiction();
                    if (window.CDOS.refreshDeskThresholds) await window.CDOS.refreshDeskThresholds();
                    setSettings(s => ({ ...s }));
                  }}>Use the 2027 EU rules</button>
              )}
              {pack.packId === 'pack-gb-v2' && (
                <div data-testid="uk-pack-v2" className="text-[12px] mt-2 leading-relaxed" style={{ color: CD.ink }}>
                  <div>No large-cash report. UK law does not require one for a bureau.</div>
                  <div className="mt-1">Customer due diligence: an occasional transaction of £12,000 or more, and a transfer of funds of more than £800.</div>
                  <div className="mt-1">Suspicious Activity Report (SAR) to the NCA (UKFIU), as soon as is practicable. This till does not file it.</div>
                  <div className="mt-1">Records kept for 5 years. HMRC supervises the business.</div>
                </div>
              )}
              {pack.packId === 'pack-ae-v2' && (
                <div data-testid="ae-pack-v2" className="text-[12px] mt-2 leading-relaxed" style={{ color: CD.ink }}>
                  <div>There is no cash threshold report for an exchange house.</div>
                  <div className="mt-1">Foreign exchange: identification at AED 3,500 or more. A single deal of AED 35,000 or more also asks for purpose and source of funds.</div>
                  <div className="mt-1">A money transfer asks for identification, purpose, and source of funds at any amount.</div>
                  <div className="mt-1">STR and SAR go to the UAE FIU through goAML. This till does not file them.</div>
                  <div className="mt-1">Fund Freeze Report and Partial Name Match Report (PMNR) are catalogue items. This till does not file them.</div>
                  <div className="mt-1">Records are kept for 5 years. Deals are not added up over 90 days.</div>
                </div>
              )}
            </div>
          )}
          {!paused && pack && pack.packId === 'pack-rs-v1' && (
            <div data-testid="serbia-airside" className="mb-3 p-3" style={{ border: `1px solid ${CD.line}`, borderRadius: 12, background: CD.panel }}>
              <label className="flex items-start gap-2 text-[12.5px]" style={{ color: CD.ink }}>
                <input type="checkbox" checked={airside} onChange={(e) => saveAirside(e.target.checked)} />
                <span>This counter is airside or inside a casino. Every buy and sell needs the customer's name and their JMBG or passport number.</span>
              </label>
              {airsideMsg ? <div className="text-[11px] mt-1" style={{ color: CD.mute }}>{airsideMsg}</div> : null}
            </div>
          )}
          {isOwner && pack && pack.packId === 'pack-gb-v1' && (
            <button type="button" data-testid="adopt-uk-pack" className="mb-3 text-left px-3 py-2 text-[12.5px] font-semibold"
              style={{ background: CD.ink, color: 'var(--cd-on-ink)', borderRadius: 9, border: 'none', cursor: 'pointer' }}
              onClick={async () => {
                try {
                  const api = window.CDOS && window.CDOS.Backend;
                  if (!api || !api.adoptUkPack) return;
                  await api.adoptUkPack();
                  if (window.CDOS.refreshJurisdiction) await window.CDOS.refreshJurisdiction();
                  if (window.CDOS.refreshDeskThresholds) await window.CDOS.refreshDeskThresholds();
                  log('United Kingdom pack', 'Moved to pack-gb-v2. Posted deals keep the pack they were stamped with.');
                  setPackRev((n) => n + 1);
                } catch (e) {
                  log('United Kingdom pack', (e && e.message) || 'Could not move this desk.');
                }
              }}>
              Move this desk to the current United Kingdom pack
            </button>
          )}
          {isOwner && pack && pack.packId === 'pack-ae-v1' && (
            <button type="button" data-testid="adopt-ae-pack" className="mb-3 text-left px-3 py-2 text-[12.5px] font-semibold"
              style={{ background: CD.ink, color: 'var(--cd-on-ink)', borderRadius: 9, border: 'none', cursor: 'pointer' }}
              onClick={async () => {
                try {
                  const api = window.CDOS && window.CDOS.Backend;
                  if (!api || !api.adoptAePack) return;
                  await api.adoptAePack();
                  if (window.CDOS.refreshJurisdiction) await window.CDOS.refreshJurisdiction();
                  if (window.CDOS.refreshDeskThresholds) await window.CDOS.refreshDeskThresholds();
                  log('United Arab Emirates pack', 'Moved to pack-ae-v2. Posted deals keep the pack they were stamped with.');
                  setPackRev((n) => n + 1);
                } catch (e) {
                  log('United Arab Emirates pack', (e && e.message) || 'Could not move this desk.');
                }
              }}>
              Move this desk to the current United Arab Emirates pack
            </button>
          )}
          {standalone && <div className="grid gap-2.5 mb-2" style={{ gridTemplateColumns: shownRegimes.length > 1 ? 'repeat(2, 1fr)' : '1fr' }}>
            {shownRegimes.map(r => { const on = activeRid === r.id; return (
              <button key={r.id} onClick={() => isOwner && applyRegime(r.id)} className="text-left p-3" style={{ background: on ? 'var(--cd-chip)' : CD.panel, border: `1.5px solid ${on ? CD.ink : CD.line}`, borderRadius: 12, cursor: isOwner ? 'pointer' : 'default' }}>
                <div className="flex items-center justify-between mb-1.5">
                  <div className="flex items-center gap-2"><span style={{ fontSize: 22 }}>{r.flag}</span><div><div className="text-[14px] font-semibold" style={{ color: CD.ink }}>{r.authority}</div><div className="text-[11px]" style={{ color: CD.mute }}>{r.country}</div></div></div>
                  {on ? <span className="text-[9px] px-2 py-0.5 font-semibold flex items-center gap-1" style={{ background: CD.ink, color: 'var(--cd-on-ink)', borderRadius: 999 }}><Ic n="check" s={10} c="var(--cd-on-ink)" /> ACTIVE</span> : <span className="text-[11px] px-2 py-1" style={{ border: `1px solid ${CD.line}`, borderRadius: 7, color: CD.ink }}>Use this</span>}
                </div>
                <div className="text-[11px]" style={{ color: CD.mute }}>{fmt(r.threshold, r.currency)} · {r.aggHours}h rule · {r.largeCode}/{r.wireCode}/{r.strCode}</div>
              </button>); })}
          </div>}
          {!paused && !isOwner && <div className="text-[11px] mb-2 flex items-center gap-1.5 px-3 py-2" style={{ background: CD.brassSoft, color: 'var(--cd-brass-text)', borderRadius: 8 }}><Ic n="lock" s={12} c="var(--cd-brass-text)" /> Only the owner can change the jurisdiction pack — you can view it here.</div>}
          {!paused && !baseline && <div className="text-[11px] mb-5 flex items-start gap-1.5" style={{ color: CD.faint }}><Ic n="info" s={12} c={CD.faint} /><span>{regime && regime.largeCode === 'LCTR' ? 'Your jurisdiction follows the operating country set in Localization. The large cash total is the rolling 24 hours before each deal. That window is not a setting.' : regime && regime.windowKind === 'calendar_month' ? 'Your jurisdiction follows the operating country set in Localization. A single cash deal over the reporting line is flagged. Connected deals in a calendar month in India are not summed yet. The desk must check them.' : regime && regime.windowKind === 'banking_day' ? 'Your jurisdiction follows the operating country set in Localization. A single deal over the reporting line is flagged. Deals in one banking day are not summed. The desk must check them. The desk does not file to the AMLC.' : 'Your jurisdiction follows the operating country set in Localization — switching a pack rewrites the threshold, base currency, aggregation window and report codes below, which you can then tune by hand.'}</span></div>}
          {jv.length > 0 && <div className="mb-5 flex items-start gap-2.5 px-3.5 py-3" style={{ background: CD.flagSoft, border: `1px solid ${CD.flag}`, borderRadius: 11 }}><Ic n="alert" s={16} c={CD.flag} /><div className="min-w-0"><div className="text-[12.5px] font-semibold" style={{ color: CD.flag }}>{jv[0].authority} rules violated · {jv.length}</div><div className="text-[11px] mt-0.5" style={{ color: CD.flag }}>{jv.map(v => v.detail).join(' ')}</div><div className="text-[10.5px] mt-1.5" style={{ color: CD.mute }}>This stays flagged in the notification bell at the top of the app until every value is back within {jv[0].authority} limits.</div></div></div>}

          {/* ---- reporting & thresholds ----
              Hidden only when even the baseline pack is missing. A
              baseline desk keeps these editors: it is operating. */}
          {paused ? null : <GroupLabel>Reporting & thresholds</GroupLabel>}
          {paused ? null : <DeskThresholdRows key={`${(pack && pack.packId) || 'pack'}-${packRev}`} />}
          {/* Which currencies this desk may hold at all — the setting the
              refusal messages point at. See DeskCurrencyRows above. */}
          <DeskCurrencyRows />
          {paused || (pack && pack.packId === 'pack-eu-v2') || (regime && regime.windowKind === 'calendar_month') || (regime && regime.windowKind === 'banking_day') ? null : <Row stack title="24-hour rule" desc={ROLLING_24H_RULE_DESC}><span data-testid="rolling-24h-rule" className="text-[12px] px-2.5 py-1.5" style={{ color: CD.ink, fontFamily: 'Space Mono, monospace', whiteSpace: 'normal' }}>Rolling 24 hours</span></Row>}
          {paused || !(regime && regime.windowKind === 'calendar_month') ? null : <Row title="Cash report window" desc="A single cash deal over the line is flagged. Connected deals in a calendar month in India (Asia/Kolkata) are not summed yet. The desk must check them. A report is due by the 15th of the next month. The desk does not file it to FIU-IND."><span className="text-[12px] px-2.5 py-1.5" style={{ color: CD.mute }}>Calendar month</span></Row>}
          {paused || !(regime && regime.windowKind === 'banking_day') ? null : <Row title="Cash report window" desc="A single deal over the line is flagged. Deals in one banking day are not summed. The desk must check them. A covered transaction is due within 5 working days. The desk does not file it to the AMLC."><span className="text-[12px] px-2.5 py-1.5" style={{ color: CD.mute }}>Banking day</span></Row>}
          {paused ? null : <Row title="Structuring watch window" desc="Longer window scanned for patterns of just-under-threshold deals."><select value={settings.structuringDays} onChange={e => set('structuringDays', +e.target.value, `structuring ${e.target.value}d`)} className="text-sm px-2.5 py-2 outline-none" style={{ ...inSty, width: 120 }}>{[1, 7, 14, 30].map(d => <option key={d} value={d}>{d} days</option>)}</select></Row>}
          {/* sanctionsListShips is false for every pack, including PH, SG and HK. */}
          {(window.CDOS._compliance && window.CDOS._compliance.sanctionsListShips(pack))
            ? <Row title="Sanctions screening" desc="Names are matched against the list this pack loaded."><span className="text-[12px] px-2.5 py-1.5" style={{ color: CD.mute }}>List loaded</span></Row>
            : <Row title="Sanctions screening" desc={(window.CDOS._compliance && window.CDOS._compliance.screeningNote(pack)) || "Not screened"}><ScreeningGap /></Row>}

          {/* ---- identity verification policy — one engine, everywhere the nudge appears ---- */}
          <div className="mt-6 mb-5" style={{ border: `1.5px solid ${CD.ink}`, borderRadius: 14, background: 'var(--cd-chip)', padding: '16px 18px' }}>
            <div className="flex items-center gap-2 font-semibold mb-0.5" style={{ color: CD.ink }}><Ic n="id" s={16} /> Identity verification policy</div>
            <div className="text-[11px] mb-3" style={{ color: CD.mute, maxWidth: 520 }}>{idvLeadText} No check is sent. A reminder can still appear inside New Transaction. The client file does not offer one.</div>

            <div className="p-3 mb-3" style={{ background: 'var(--cd-panel)', border: `1px solid ${CD.line}`, borderRadius: 11 }}>
              <CadenceLadder recheckDays={recheckDays} reverifyDays={reverifyDays} escalate={escalateHighRisk} />
            </div>

            <Row title="Suggest a quick re-screen after" desc={idvLeadText + " This reminder does not screen a list. It only appears inside New Transaction after this many days."}><select value={recheckDays} onChange={e => set('recheckDays', +e.target.value, `re-screen nudge ${e.target.value}d`)} className="text-sm px-2.5 py-2 outline-none" style={{ ...inSty, width: 140 }}>{[90, 180, 270, 365].map(d => <option key={d} value={d}>{d} days</option>)}</select></Row>
            <Row title="Require full re-verification after" desc="Past this many days — or sooner if the ID on file expires — the nudge becomes a hard stop until a full Verified check runs."><select value={reverifyDays} onChange={e => set('reverifyDays', +e.target.value, `re-verify required ${e.target.value}d`)} className="text-sm px-2.5 py-2 outline-none" style={{ ...inSty, width: 140 }}>{[180, 365, 545, 730].map(d => <option key={d} value={d}>{d} days</option>)}</select></Row>
            <Row title="Escalate high-risk clients to Verified Plus" desc="When a client is flagged high-risk, upgrade any recommended check to the deepest tier automatically."><Sw on={escalateHighRisk} click={() => toggleSet('escalateHighRisk', 'Escalate high-risk to Plus')} /></Row>
            <Row title="Mandatory check on large deals" desc={`Every deal at or above your reportable threshold (${reportLabel}) requires this check before committing — even on a verified profile.`}><Seg value={settings.largeTxCheck || 'off'} onPick={v => set('largeTxCheck', v, `large-deal check ${v}`)} opts={[['off', 'Off'], ['quick', 'Quick'], ['verify', 'Verified'], ['plus', 'Verified Plus']]} /></Row>
            <Row title="Require ID photo on file" desc="Contacts without a stored ID scan are flagged — in Clients · KYC and here."><Sw on={settings.requireIdPhoto} click={() => toggleSet('requireIdPhoto', 'Require ID photo')} /></Row>

            <details style={{ margin: '10px 0 0' }}>
              <summary style={{ cursor: 'pointer', fontSize: 12.5, color: CD.mute, listStyle: 'none', userSelect: 'none' }}>Have a partner authorization code?</summary>
              <div className="flex items-center gap-2 mt-2 p-3" style={{ border: `1px solid ${CD.line}`, borderRadius: 10, background: 'var(--cd-panel)' }}>
                <input defaultValue="" placeholder="e.g. YFX-XXXXXX" onKeyDown={e => { if (e.key === 'Enter') { const r = window.CDOS.KYC.applyPartnerCode(e.target.value); log(r.ok ? 'Partner rate activated' : 'Partner code rejected', r.ok ? (r.pct + '% applied to all checks') : e.target.value); } }} className="text-sm px-2.5 py-2 outline-none" style={{ ...inSty, width: 180, fontFamily: 'Space Mono, monospace' }} />
                {(() => { const rate = (window.CDOS.KYC && window.CDOS.KYC.getPartnerRate && window.CDOS.KYC.getPartnerRate()) || 0; return rate > 0 ? <span className="text-[11px] font-semibold flex items-center gap-1" style={{ color: CD.green }}><Ic n="checkcircle" s={13} c={CD.green} /> {Math.round(rate * 100)}% partner rate active</span> : null; })()}
              </div>
            </details>
          </div>

          <div className="mt-4 p-3 text-[11px] leading-relaxed flex items-start gap-2" style={{ background: CD.lineSoft, color: CD.mute, borderRadius: 9 }}><Ic n="shield" s={13} c={CD.mute} /><span>{pack && pack.packId === 'pack-eu-v2' ? 'These rules drive the live flags in the Ledger and the Compliance desk. This pack has no large-cash report and does not state an aggregation window.' : regime && regime.windowKind === 'calendar_month' ? 'A single cash deal over the line is flagged. Connected deals in a calendar month in India (Asia/Kolkata) are not summed yet. The desk must check them. A report is due by the 15th of the next month. The desk does not file it to FIU-IND.' : regime && regime.windowKind === 'banking_day' ? 'A single deal over the line is flagged. Deals in one banking day are not summed. The desk must check them. A covered transaction is due within 5 working days. The desk does not file it to the AMLC.' : <>These rules drive the live flags in the Ledger and the <b style={{ color: CD.ink }}>Compliance</b> desk. Sanctions screening is not connected yet. Aggregation and fileable submissions follow the active pack.</>}</span></div>
        </div>); })()}

        {tab === 'accepted-ids' && (<div>
          <SectionTitle icon="id" title="Accepted IDs" sub="The ID types your staff can record for a customer. Switch off any your shop doesn’t take. Every till’s ID picker follows this list." />
          <AcceptedIdRows />
        </div>)}

        {tab === 'rates' && <RatesFees me={me} serverRole={serverRole} settings={settings} setSettings={setSettings} />}

        {tab === 'receipts' && (<div>
          <SectionTitle icon="receipt" title="Receipts" sub="What every receipt says and what it shows." />
          <GroupLabel>Content</GroupLabel>
          <Field row label="Receipt header"><Inp k="receiptHeader" placeholder="York Currency Exchange" /></Field>
          <Field row label="Footer line"><Inp k="receiptFooter" placeholder="Thank you — keep for your records" /></Field>
          <Field row label="Disclaimer" desc="Small print at the bottom of every receipt."><textarea value={settings.receiptDisclaimer || ''} onChange={e => set('receiptDisclaimer', e.target.value)} rows={2} className="w-full text-sm px-2.5 py-2 outline-none" style={{ ...inSty, resize: 'vertical' }} placeholder="All sales final. Rates as quoted at time of transaction." /></Field>
          <GroupLabel>Print</GroupLabel>
          <Row title="Show logo on receipt"><Sw on={settings.showLogoOnReceipt} click={() => toggleSet('showLogoOnReceipt', 'Receipt logo')} /></Row>
          <Row title="Show MSB registration #"><Sw on={settings.showMsbOnReceipt} click={() => toggleSet('showMsbOnReceipt', 'Receipt MSB #')} /></Row>
        </div>)}

        {tab === 'permissions' && (() => {
          const PRESETS = {
            manager:  { canDelete: true,  canExport: true,  canViewReports: true,  canEditKYC: true,  canSettings: true,  canCloseDay: true },
            full:     { canDelete: true,  canExport: true,  canViewReports: true,  canEditKYC: true,  canSettings: false, canCloseDay: true },
            cashier:  { canDelete: false, canExport: false, canViewReports: false, canEditKYC: true,  canSettings: false, canCloseDay: false },
            trainee:  { canDelete: false, canExport: false, canViewReports: false, canEditKYC: false, canSettings: false, canCloseDay: false },
          };
          const matches = (p) => Object.keys(PRESETS[p]).every(k => !!perms.Teller[k] === PRESETS[p][k]);
          const activePreset = ['manager', 'full', 'cashier', 'trainee'].find(matches);
          const applyPreset = (p) => { setPerms(prev => ({ ...prev, Teller: { ...PRESETS[p] } })); log('Permission preset', `Teller · ${p}`); };
          const PMETA = [['cashier', 'Cashier', 'Process deals & KYC. No voids, reports or settings.'], ['full', 'Senior teller', 'Everything except settings.'], ['manager', 'Manager', 'Full access including settings.'], ['trainee', 'Trainee', 'Process deals only — locked down.']];
          return (<div>
          <SectionTitle icon="shield" title="Role presets" sub="These apply to everyone who isn’t the Owner. Pick a role preset or fine-tune a capability. A change here applies to all tellers at once. Owner always has everything." />
          <GroupLabel>Quick presets</GroupLabel>
          <div className="grid grid-cols-2 gap-2 mb-4">
            {PMETA.map(([id, label, desc]) => { const on = activePreset === id; return (
              <button key={id} onClick={() => applyPreset(id)} className="text-left p-3" style={{ background: on ? 'var(--cd-chip)' : CD.panel, border: `1.5px solid ${on ? CD.ink : CD.line}`, borderRadius: 11 }}>
                <div className="flex items-center justify-between"><span className="text-[13px] font-semibold" style={{ color: CD.ink }}>{label}</span>{on && <span className="text-[9px] px-1.5 py-0.5 font-semibold" style={{ background: CD.ink, color: 'var(--cd-on-ink)', borderRadius: 999 }}>SET</span>}</div>
                <div className="text-[11px] mt-0.5" style={{ color: CD.mute }}>{desc}</div>
              </button>); })}
          </div>
          <div className="text-sm font-medium mb-1" style={{ color: CD.ink }}>Individual permissions</div>
          {CAPS.map(([k, label, desc]) => <Row key={k} title={label} desc={desc}><Sw on={perms.Teller[k]} click={() => togglePerm(k)} /></Row>)}
          <div className="text-sm font-medium mb-1 mt-5" style={{ color: CD.ink }}>Shift &amp; drawer handoff</div>
          <Row title="Require a drawer count at handoff" desc="When the till changes hands, force a count before the new person takes over. Off (typical for a single-operator shop) lets them hand off as-is with one tap — the handoff is still recorded either way."><Sw on={!!settings.requireCountOnHandoff} click={() => toggleSet('requireCountOnHandoff', 'Require count at handoff')} /></Row>
        </div>); })()}

        {signInOn && tab === 'signin-methods' && window.CDOS.SignInMethodsSettings
          ? React.createElement(window.CDOS.SignInMethodsSettings, { owner: serverRole === 'administrator' })
          : null}

        {tab === 'ticker' && (<div>
          <SectionTitle icon="bars" title="Ticker tape" sub="The scrolling rate strip in the desk header. Rates come from the Rate Board — these control how it looks." />
          <Row title="Scroll speed"><Seg value={tickerCfg.speed} onPick={v => setT({ speed: v }, `speed ${v}`)} opts={[['slow', 'Slow'], ['medium', 'Medium'], ['fast', 'Fast']]} /></Row>
          <Row title="Direction"><Seg value={tickerCfg.direction} onPick={v => setT({ direction: v }, `direction ${v}`)} opts={[['left', '← Left'], ['right', 'Right →']]} /></Row>
          <Row title="Price shown" desc="How each rate is quoted."><Seg value={quoteHome === 'CAD' ? tickerCfg.metric : 'cadPerUnit'} onPick={v => setT({ metric: v }, `metric ${v}`)} opts={quoteHome === 'CAD' ? [['cadPerUnit', 'CAD / unit'], ['perCad', 'Per CAD']] : [['cadPerUnit', quoteHome + ' / unit']]} /></Row>
          <Row title="Show flags"><Sw on={tickerCfg.showFlags} click={() => setT({ showFlags: !tickerCfg.showFlags })} /></Row>
          <Row title="Show % change"><Sw on={tickerCfg.showChange} click={() => setT({ showChange: !tickerCfg.showChange })} /></Row>
          <div className="pt-4">
            <div className="flex items-center justify-between mb-2">
              <div><div className="text-sm" style={{ color: CD.ink }}>Currencies in ticker</div><div className="text-[11px] mt-0.5" style={{ color: CD.mute }}>{FXC.length - hidden.length} of {FXC.length} shown.</div></div>
              <div className="flex gap-2">
                <button onClick={() => setT({ hidden: [] }, 'all currencies')} className="text-[11px] px-2 py-1" style={{ border: `1px solid ${CD.line}`, borderRadius: 6, color: CD.mute }}>All</button>
                <button onClick={() => setT({ hidden: FXC.map(c => c.code) }, 'no currencies')} className="text-[11px] px-2 py-1" style={{ border: `1px solid ${CD.line}`, borderRadius: 6, color: CD.mute }}>None</button>
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {FXC.map(c => { const on = !hidden.includes(c.code); return (
                <button key={c.code} onClick={() => toggleCcy(c.code)} className="flex items-center gap-1.5 px-2 py-1.5 text-xs" style={{ borderRadius: 7, border: `1px solid ${on ? CD.ink : CD.line}`, background: on ? CD.ink : 'transparent', color: on ? 'var(--cd-on-ink)' : CD.faint, fontFamily: 'Space Mono, monospace', opacity: on ? 1 : 0.6 }}>
                  <span style={{ fontFamily: 'system-ui' }}>{c.flag}</span>{c.code}
                </button>); })}
            </div>
          </div>
        </div>)}

        </div>
      </div>

      {importing && window.CDOS.LedgerImport && (
        <div className="fixed inset-0" style={{ zIndex: 70, background: 'var(--cd-scrim)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }} onMouseDown={() => setImporting(false)}>
          <div onMouseDown={e => e.stopPropagation()} style={{ width: '100%', maxWidth: 880, height: '88%', background: CD.paper, borderRadius: 16, overflow: 'hidden', position: 'relative', boxShadow: '0 30px 80px -20px var(--cd-scrim)' }}>
            <button onClick={() => setImporting(false)} title="Close" className="grid place-items-center" style={{ position: 'absolute', top: 12, right: 12, zIndex: 3, width: 30, height: 30, borderRadius: 8, background: 'var(--cd-on-ink-soft)' }}><Ic n="x" s={18} c={CD.mute} /></button>
            <window.CDOS.LedgerImport rows={rows} setRows={setRows} clients={clients} setClients={setClients} settings={settings} me={me} log={log} onOpenLedger={() => { setImporting(false); onOpenLedger && onOpenLedger(); }} />
          </div>
        </div>
      )}
    </div></SettingsCtx.Provider>);
  }

  /* Changing location is not a switch. A person signs in to one location
     (the Branch and Access Model in cdos-os.jsx), so the way to another
     one is to sign out and choose it at sign-in. This says so before it
     happens. Cancel and Escape leave the session alone. */
  /* Desk layout. Built to the Desk layout section in the Settings design
     file. Just you: where the dock sits, how long the rate ticker runs,
     how big the words are. The same choices sit under the CurrencyDesk
     mark on the desk, and both read and write one place: this person's
     own profile in the shop's settings (settings.staff[name].desk), so
     the layout follows them to any till. More room is the one that is
     not kept; it lasts until the desk is left. */
  const DeskGroup = ({ title, children }) => (<div className="mb-5"><GroupLabel>{title}</GroupLabel>{children}</div>);
  function DeskLayoutPanel({ settings, setSettings, me, moreRoom, setMoreRoom, onTicker }) {
    const lay = window.CDOS.deskLayoutOf(settings, me.name);
    const setLay = (k, v) => setSettings(s0 => { const st = s0.staff || {}; const mine = st[me.name] || {}; return { ...s0, staff: { ...st, [me.name]: { ...mine, desk: { ...(mine.desk || {}), [k]: v } } } }; });
    return (<div data-desk-layout>
      <SectionTitle icon="grid4" title="Desk layout" sub="Just you. Where things sit on your home screen and how big the words are. It follows you to any till you sign in at, and the same choices sit under the CurrencyDesk logo on the desk." />
      <DeskGroup title="Dock">
        <Row title="Dock position" desc="Where your apps sit. Left or Bottom leaves two bars across the top instead of three."><Seg value={lay.dock} onPick={v => setLay('dock', v)} opts={[['top', 'Top'], ['left', 'Left'], ['bottom', 'Bottom']]} /></Row>
      </DeskGroup>
      <DeskGroup title="Rate ticker">
        <Row title="Length" desc="Half shares the second bar with your shop name. Full length gives rates the whole bar, and your till moves up beside the clock."><Seg value={lay.tick} onPick={v => setLay('tick', v)} opts={[['off', 'Off'], ['half', 'Half'], ['full', 'Full length']]} /></Row>
        <Row title="Shows" desc="The spot rate from the Rate Board, or your own sell or buy rate as published. Also one click away on the rate badge."><Seg value={lay.shows} onPick={v => setLay('shows', v)} opts={[['spot', 'Spot'], ['sell', 'We sell'], ['buy', 'We buy']]} /></Row>
        {onTicker && <Row title="What the ticker shows" desc="Which currencies, the speed and the direction, for the whole shop."><button type="button" onClick={onTicker} className="text-xs px-2.5 py-1.5" style={{ border: `1px solid ${CD.line}`, borderRadius: 7, color: CD.ink }}>Ticker tape</button></Row>}
      </DeskGroup>
      <DeskGroup title="Top of the screen">
        <Row title="Fold the CurrencyDesk logo to its mark" desc="The full name shows for a few seconds, then tucks away. Click the mark for Home, the App Store and this layout."><Sw on={lay.fold} click={() => setLay('fold', !lay.fold)} /></Row>
        <Row title="Show my till beside the clock" desc="Whenever the second bar is not showing it: with the ticker at full length, or with More room on."><Sw on={lay.chip} click={() => setLay('chip', !lay.chip)} /></Row>
        <Row title="More room" desc="Hides the shop bar and the dock until you bring them back from the logo. Lasts until you leave the desk."><Sw on={moreRoom} click={() => setMoreRoom && setMoreRoom(!moreRoom)} /></Row>
      </DeskGroup>
      <DeskGroup title="Reading">
        <Row title="Text size" desc="Makes the words bigger across your desk: the bars, menus, search, cards and alerts. The bars keep their height."><Seg value={lay.text} onPick={v => setLay('text', v)} opts={[['m', 'Standard'], ['l', 'Large'], ['xl', 'Larger']]} /></Row>
      </DeskGroup>
      <DeskGroup title="Search">
        <Row title="Open search" desc="From anywhere on the desk. Names, amounts, dates, currencies and tellers all work."><span className="text-xs" style={{ fontFamily: 'Space Mono, monospace', color: CD.ink }}>Ctrl or ⌘ + K</span></Row>
      </DeskGroup>
    </div>);
  }

  /* Deals. Built to Settings, Deals in the design file (CD-318): how long a
     held deal is kept, and the rate lock a deal is priced under. The keep
     time is the server's (PUT /api/held-deals/settings, the owner only,
     audited), and the server ends a hold when it passes. The rate lock
     time is a pricing setting the server guards with the others on the Rate
     board, so it is shown here and set there. */
  function DealsPanel({ settings, owner, onRates }) {
    const [keep, setKeep] = useState(null);
    const [note, setNote] = useState('');
    useEffect(() => {
      let stop = false;
      fetch('/api/held-deals', { credentials: 'same-origin' }).then(r => r.ok ? r.json() : null).then(d => { if (!stop && d) setKeep(d.keepMinutes); }).catch(() => {});
      return () => { stop = true; };
    }, []);
    const CHOICES = [[1440, '1 day'], [4320, '3 days'], [10080, '1 week'], [20160, '2 weeks'], [43200, '30 days']];
    const pick = async (v) => {
      const was = keep; setKeep(v); setNote('');
      let ok = false;
      try { const r = await fetch('/api/held-deals/settings', { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ keepMinutes: v }) }); ok = r.ok; } catch (e) {}
      if (!ok) { setKeep(was); setNote('That did not save. Nothing changed.'); } else setNote('Saved.');
    };
    const label = (v) => (CHOICES.find(c => c[0] === v) || [0, v == null ? '\u00b7' : v + ' minutes'])[1];
    return (<div data-deals-settings>
      <SectionTitle icon="swap" title="Deals" sub="How a deal waits. A deal someone leaves before posting goes on hold; it is kept for the time below, then it goes. Picked up, it is priced afresh." />
      <DeskGroup title="On hold">
        <Row title="Keep a held deal for" desc={owner ? 'For the whole shop. Each hold ends by itself when this runs out.' : 'Set by the owner.'}>
          {owner && keep != null ? <select data-deals-keep value={keep} onChange={e => pick(+e.target.value)} className="text-sm px-2.5 py-2 outline-none" style={inSty}>{CHOICES.map(c => <option key={c[0]} value={c[0]}>{c[1]}</option>)}</select>
            : <span className="text-sm" data-deals-keep-read style={{ color: CD.ink }}>{label(keep)}</span>}
        </Row>
        {note && <div className="text-[11.5px] pb-2" role="status" style={{ color: note === 'Saved.' ? CD.green : CD.flag }}>{note}</div>}
        <Row title="Rate stays locked for" desc="A quote holds its rate this long, then the deal re-prices at the current board. Set with the other prices on the Rate board.">
          <button type="button" onClick={onRates} className="text-xs px-2.5 py-1.5" style={{ border: `1px solid ${CD.line}`, borderRadius: 7, color: CD.ink }}>{(settings.rateLockMins || 15) + ' minutes \u00b7 Rate board'}</button>
        </Row>
      </DeskGroup>
      <DeskGroup title="Always on">
        <Row title="Nothing moves in the till on a hold" desc="Cash moves only when a deal is posted." />
        <Row title="Every hold is in the audit trail" desc="Who held it, picked it up, dropped it or let it run out." />
        <Row title="A held deal is its maker's" desc="Nobody else sees it on their tools bar or ends it." />
      </DeskGroup>
    </div>);
  }

  function ChangeLocationAsk({ here, onSignOut, onCancel }) {
    React.useEffect(() => {
      const h = (e) => { if (e.key === 'Escape') onCancel(); };
      document.addEventListener('keydown', h);
      return () => document.removeEventListener('keydown', h);
    }, []);
    return ReactDOM.createPortal(
      <div data-change-location="ask" onMouseDown={onCancel} style={{ position: 'fixed', inset: 0, zIndex: 100000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20, background: 'var(--cd-scrim)', backdropFilter: 'blur(3px)', WebkitBackdropFilter: 'blur(3px)' }}>
        <div role="alertdialog" aria-modal="true" aria-labelledby="cd-loc-title" onMouseDown={e => e.stopPropagation()} style={{ width: '100%', maxWidth: 380, background: CD.paper, border: `1px solid ${CD.ink}`, borderRadius: 18, boxShadow: '0 30px 70px var(--cd-scrim)', padding: '22px 22px 18px' }}>
          <div id="cd-loc-title" className="text-[17px] font-bold" style={{ color: CD.ink }}>You will be signed out</div>
          <div className="text-[12.5px] mt-2" style={{ color: CD.mute, lineHeight: 1.5 }}>You are signed in at {here}. To work from another location, sign out and choose it when you sign back in.</div>
          <div className="flex gap-2 mt-5">
            <button type="button" autoFocus onClick={onCancel} className="flex-1 text-sm font-semibold" style={{ minHeight: 44, borderRadius: 12, border: `1px solid ${CD.line}`, background: 'var(--cd-panel)', color: CD.ink, cursor: 'pointer' }}>Stay here</button>
            <button type="button" onClick={onSignOut} className="flex-1 text-sm font-semibold" style={{ minHeight: 44, borderRadius: 12, border: `1px solid ${CD.ink}`, background: CD.ink, color: 'var(--cd-on-ink)', cursor: 'pointer' }}>Sign out</button>
          </div>
        </div>
      </div>, document.body);
  }

  window.CDOS = Object.assign(window.CDOS || {}, { SettingsView, ChangeLocationAsk });
})();
