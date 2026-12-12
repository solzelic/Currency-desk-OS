/* ============================================================
   CurrencyDesk OS — added apps
   • Assistant  : in-OS chat window. Asks the desk's server, which
                  reads the book as the person signed in (CD-326).
   • LoanCalc   : amortised loan / payment calculator.
   Both register on window.CDOS so cdos-os.jsx can mount them.
   ============================================================ */
(function () {
  const { useState, useRef, useEffect, useMemo } = React;
  const { CD, Ic, fmt, num, crossRate, perCadLive } = window.CDOS;

  /* steel-blue identity for the AI feature (kept low-chroma, brand-adjacent) */
  const AI = { ink: '#2f5c8a', soft: '#eaf0f7', line: '#cfdcea', mute: '#5d7a9c' };

  function Bubble({ role, children }) {
    const me = role === 'user';
    return (
      <div style={{ display: 'flex', justifyContent: me ? 'flex-end' : 'flex-start', marginBottom: 12 }}>
        {!me && <div className="ai-av"><Ic n="sparkle" s={15} c="var(--cd-on-ink)" /></div>}
        <div style={{
          maxWidth: '78%', padding: '9px 13px', fontSize: 13.5, lineHeight: 1.5,
          whiteSpace: 'pre-wrap', wordBreak: 'break-word',
          background: me ? CD.ink : 'var(--cd-panel)', color: me ? 'var(--cd-on-ink)' : CD.ink,
          border: me ? 'none' : `1px solid ${AI.line}`,
          borderRadius: me ? '14px 14px 4px 14px' : '14px 14px 14px 4px'
        }}>{children}</div>
      </div>
    );
  }

  /* CD-326. The window asks the desk's server, which reads the book as the
     person signed in and calls the model with a key only the server holds.
     The browser sends the words and shows the answer. It builds no
     snapshot of the desk and does no money arithmetic of its own. */
  const ASK_FAILED = 'I could not answer just now. Nothing on the desk changed. Try again in a minute.';

  function Assistant({ me }) {
    const [msgs, setMsgs] = useState([]);            // {role, content, local?}
    const [draft, setDraft] = useState('');
    const [busy, setBusy] = useState(false);
    /* null while asking the server; then { available, message? } */
    const [status, setStatus] = useState(null);
    const scroller = useRef(null);
    const backend = window.CDOS.Backend;

    useEffect(() => { const el = scroller.current; if (el) el.scrollTop = el.scrollHeight; }, [msgs, busy]);

    useEffect(() => {
      let live = true;
      if (!backend || !backend.assistantStatus) { setStatus({ available: false, message: 'The assistant is not set up on this desk yet.' }); return; }
      backend.assistantStatus()
        .then(s => { if (live) setStatus(s && s.available ? { available: true } : { available: false, message: (s && s.message) || 'The assistant is not set up on this desk yet.' }); })
        .catch(e => { if (live) setStatus({ available: false, message: (e && e.status === 404) ? 'The assistant is not set up on this desk yet.' : (e && e.message) || ASK_FAILED }); });
      return () => { live = false; };
    }, []);

    const CHIPS = [
      'How much have I made so far today?',
      'How much cash is in my till?',
      'What does the vault hold?',
      'Which currencies do we hold the most of?'
    ];

    const ready = !!(status && status.available);

    const send = async (text) => {
      const q = (text != null ? text : draft).trim();
      if (!q || busy || !ready) return;
      const next = [...msgs, { role: 'user', content: q }];
      setMsgs(next); setDraft(''); setBusy(true);
      try {
        /* Only real turns go to the server; a local notice stays on screen. */
        const turns = next.filter(m => !m.local).slice(-20).map(m => ({ role: m.role, content: m.content }));
        const res = await backend.askAssistant(turns);
        const answer = (res && typeof res.answer === 'string' && res.answer.trim()) || ASK_FAILED;
        setMsgs(m => [...m, { role: 'assistant', content: answer, local: !(res && res.answer) }]);
      } catch (e) {
        const said = e && e.message && e.code !== 'NETWORK_ERROR' && e.code !== 'TIMEOUT' && e.code !== 'REQUEST_FAILED' ? e.message : ASK_FAILED;
        /* The question stays on screen, so it is dropped from what is sent
           next time along with this notice. */
        setMsgs(m => [...m.slice(0, -1), { role: 'user', content: q, local: true }, { role: 'assistant', content: said, local: true }]);
        if (e && (e.code === 'ASSISTANT_UNAVAILABLE' || e.code === 'PLAN_NOT_ENTITLED' || e.code === 'ASSISTANT_ROLE_OFF')) setStatus({ available: false, message: said });
      } finally { setBusy(false); }
    };

    return (
      <div className="ai-wrap">
        <div className="ai-head">
          <div className="ai-logo"><Ic n="sparkle" s={20} c="var(--cd-on-ink)" /></div>
          <div className="ai-id">
            <b>AI Assistant</b>
            <span>CurrencyDesk OS · reads your desk</span>
          </div>
          {ready
            ? <span className="ai-status"><span className="ai-dot"></span>Live</span>
            : <span className="ai-status" style={{ opacity: 0.7 }}>{status ? 'Off' : '…'}</span>}
        </div>

        <div className="ai-scroll" ref={scroller}>
          {msgs.length === 0 && (
            <div className="ai-empty">
              <div className="ai-logo big"><Ic n="sparkle" s={30} c="var(--cd-on-ink)" /></div>
              <div className="ai-empty-t">How can I help at the desk?</div>
              <div className="ai-empty-s">
                {status && !status.available
                  ? status.message
                  : 'Ask about your till, the vault, what the desk holds and how the day is going. I read the same figures your screens show you.'}
              </div>
              {ready && (
                <div className="ai-chips">
                  {CHIPS.map(c => <button key={c} className="ai-chip" onClick={() => send(c)}>{c}</button>)}
                </div>
              )}
            </div>
          )}
          {msgs.map((m, i) => <Bubble key={i} role={m.role}>{m.content}</Bubble>)}
          {busy && (
            <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
              <div className="ai-av"><Ic n="sparkle" s={15} c="var(--cd-on-ink)" /></div>
              <div className="ai-typing"><span></span><span></span><span></span></div>
            </div>
          )}
        </div>

        <div className="ai-bar">
          <textarea value={draft} onChange={e => setDraft(e.target.value)} rows={1} disabled={!ready}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }}
            placeholder={ready ? 'Ask the desk assistant…' : 'The assistant is off on this desk'} className="ai-input" />
          <button className="ai-send" disabled={busy || !ready || !draft.trim()} onClick={() => send()} title="Send"><Ic n="send" s={16} c="var(--cd-on-ink)" /></button>
        </div>
      </div>
    );
  }

  /* ============================================================
     LOAN / PAYMENT CALCULATOR
     ============================================================ */
  const FREQ = [['12', 'Monthly'], ['26', 'Bi-weekly'], ['52', 'Weekly']];

  function LField({ label, suffix, children }) {
    return (<div className="ln-field"><div className="ln-lbl">{label}</div><div className="ln-input-wrap">{children}{suffix && <span className="ln-suffix">{suffix}</span>}</div></div>);
  }

  function LoanCalc() {
    const [amount, setAmount] = useState('25000');
    const [rate, setRate] = useState('7.5');
    const [years, setYears] = useState('5');
    const [ppy, setPpy] = useState('12');

    const calc = useMemo(() => {
      const P = parseFloat(amount) || 0;
      const annual = parseFloat(rate) || 0;
      const n = Math.max(1, Math.round((parseFloat(years) || 0) * (+ppy)));
      const i = annual / 100 / (+ppy);
      const pay = i === 0 ? P / n : P * i / (1 - Math.pow(1 + i, -n));
      const total = pay * n;
      const interest = total - P;
      // amortisation
      let bal = P; const sched = [];
      for (let k = 1; k <= n; k++) {
        const intP = bal * i; const prinP = pay - intP; bal = Math.max(0, bal - prinP);
        sched.push({ k, intP, prinP, bal });
      }
      return { P, n, i, pay, total, interest, sched };
    }, [amount, rate, years, ppy]);

    const freqLabel = (FREQ.find(f => f[0] === ppy) || ['', ''])[1].toLowerCase();
    const loanCcy = (window.CDOS.deskHomeCcy && window.CDOS.deskHomeCcy()) || 'CAD';
    const money = (v) => v.toLocaleString('en-CA', { style: 'currency', currency: loanCcy, maximumFractionDigits: 2 });

    return (<div className="ln-wrap">
      <div className="ln-grid">
        {/* inputs */}
        <div className="ln-inputs">
          <div className="ln-title">Loan terms</div>
          <LField label="Loan amount" suffix={loanCcy}><input type="number" value={amount} onChange={e => setAmount(e.target.value)} className="ln-input" /></LField>
          <LField label="Annual interest rate" suffix="%"><input type="number" step="0.01" value={rate} onChange={e => setRate(e.target.value)} className="ln-input" /></LField>
          <LField label="Term" suffix="years"><input type="number" step="0.5" value={years} onChange={e => setYears(e.target.value)} className="ln-input" /></LField>
          <div className="ln-field"><div className="ln-lbl">Payment frequency</div>
            <div className="ln-seg">{FREQ.map(([v, l]) => <button key={v} className={'ln-seg-btn' + (ppy === v ? ' on' : '')} onClick={() => setPpy(v)}>{l}</button>)}</div>
          </div>
          <div className="ln-note">Amortised at a fixed rate. {calc.n} payments over {years || 0} year(s).</div>
        </div>

        {/* results */}
        <div className="ln-results">
          <div className="ln-headline">
            <div className="ln-headline-lbl">{freqLabel} payment</div>
            <div className="ln-headline-val">{money(calc.pay || 0)}</div>
          </div>
          <div className="ln-kpis">
            <div className="ln-kpi"><span>Principal</span><b>{money(calc.P)}</b></div>
            <div className="ln-kpi"><span>Total interest</span><b style={{ color: CD.flag }}>{money(calc.interest || 0)}</b></div>
            <div className="ln-kpi"><span>Total to repay</span><b>{money(calc.total || 0)}</b></div>
          </div>
          {/* principal vs interest bar */}
          <div className="ln-split">
            <div className="ln-split-bar">
              <div style={{ width: (calc.total ? (calc.P / calc.total) * 100 : 0) + '%', background: CD.ink }}></div>
              <div style={{ width: (calc.total ? (calc.interest / calc.total) * 100 : 0) + '%', background: CD.flag }}></div>
            </div>
            <div className="ln-split-leg"><span><i style={{ background: CD.ink }}></i>Principal</span><span><i style={{ background: CD.flag }}></i>Interest</span></div>
          </div>

          <div className="ln-sched-title">Amortisation schedule</div>
          <div className="ln-sched">
            <table>
              <thead><tr><th>#</th><th>Interest</th><th>Principal</th><th>Balance</th></tr></thead>
              <tbody>{calc.sched.map(r => (<tr key={r.k}><td>{r.k}</td><td>{num(r.intP)}</td><td>{num(r.prinP)}</td><td>{num(r.bal)}</td></tr>))}</tbody>
            </table>
          </div>
        </div>
      </div>
    </div>);
  }

  /* ============================================================
     APP STORE  (dynamic — free re-add + premium add-ons)
     ============================================================ */
  const STORE_DESC = {
    rates: 'Live buy/sell rate board, published to your storefront.',
    ledger: 'Immutable deal ledger with receipts and audit trail.',
    transfers: 'Remittance & wires: beneficiaries, corridors, lifecycle tracking and cross-border EFT reports.',
    cheques: 'Cheque cashing: capture, hold-and-clearance lifecycle, NSF/fraud risk and a fee schedule by type.',
    clients: 'Client directory, ID capture and KYC status.',
    dashboard: 'Volume, fees and FX margin at a glance.',
    dayclose: 'Count the till by denomination, reconcile and close the day.',
    till: 'Count the till by denomination, reconcile and close the day.',
    vault: 'Treasury: cash position, FX exposure, shift floats, replenishment and cost-basis P&L.',
    branches: 'Multi-branch network: per-branch cash position, inter-branch cash movement and consolidated reporting.',
    audit: 'Append-only, examiner-ready activity log.',
    calc: 'FX + plain calculator for the front desk.',
    loan: 'Amortised loan and payment calculator.',
    assistant: 'AI desk assistant trained on your live numbers.',
    reports: 'One-touch reports: summary, FINTRAC, revenue, register.',
    compliance: 'Aggregation, fileable submissions and jurisdiction packs. Sanctions screening is not connected yet.',
    tagged: 'Bookmarked transactions flagged for follow-up.',
    settings: 'Permissions, compliance rules and ticker tape.'
  };
  // upcoming modules — informational roadmap, not buyable (mirrors the build plan)
  const COMING = [
    { id: 'compliance_pro', title: 'Compliance AI Pro', icon: 'shield', desc: 'Sanctions and PEP screening, and automatic LCTR filing. Not connected yet.', eta: 'Planned' },
    { id: 'sms', title: 'SMS & 2FA', icon: 'smartphone', desc: 'Real text verification and customer pickup alerts.', eta: 'Soon' },
    { id: 'gold', title: 'Gold & precious metals', icon: 'coins', desc: 'Buy and sell gold at spot, booked to the ledger with the right precious-metals reporting.', eta: 'Next' },
    { id: 'crypto', title: 'Crypto desk', icon: 'globe', desc: 'Virtual-currency trades as a separate plug-in, with their own VCTR reporting.', eta: 'Later' }
  ];

  function StoreRow({ app, action, dim }) {
    return (<div className={'st-card' + (dim ? ' dim' : '')}>
      <div className="st-ico"><Ic n={app.icon} s={26} c="#17140F" /></div>
      <div className="st-meta">
        <div className="st-name">{app.title}</div>
        <div className="st-desc">{app.desc}</div>
        <div className="st-act">{action}</div>
      </div>
    </div>);
  }

  function AppStore({ installed, available, locked, plan, coming, onAdd, onRemove, onOpen, onUpgrade }) {
    const planName = { basic: 'Basic', pro: 'Pro', premium: 'Premium' }[plan] || '';
    return (<div className="st-wrap">
      <div className="st-head">
        <div className="st-logo"><Ic n="storefront" s={22} c="var(--cd-on-ink)" /></div>
        <div className="st-head-id">
          <div className="st-h1">Store</div>
          <div className="st-h2">Customise your dock and see what’s coming</div>
        </div>
        {planName && <div className="st-plan" style={{ marginLeft: 'auto', alignSelf: 'center', fontFamily: 'var(--f-mono, monospace)', fontSize: 11, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--cd-on-ink-soft)', border: '1px solid var(--cd-on-ink-faint)', borderRadius: 999, padding: '5px 12px' }}>{planName} plan</div>}
      </div>
      <div className="st-body">
        {locked && locked.length > 0 && (<div className="st-section">
          <div className="st-sec-t">Unlock with a higher plan <span className="st-cnt">{locked.length}</span></div>
          <div className="st-note-line">These apps aren’t included in your {planName} plan. Upgrade to switch them on — your dock, data and settings stay exactly as they are.</div>
          <div className="st-grid">{locked.map(a => (<StoreRow key={a.id} app={a} dim
            action={<button className="st-btn add" onClick={() => onUpgrade && onUpgrade()}><Ic n="lock" s={14} c="var(--cd-on-ink)" /> Upgrade to unlock</button>} />))}</div>
        </div>)}
        {available.length > 0 && (<div className="st-section">
          <div className="st-sec-t">Add to your board <span className="st-cnt">{available.length}</span></div>
          <div className="st-note-line">Apps you’ve taken off the dock live here — add them back any time.</div>
          <div className="st-grid">{available.map(a => (<StoreRow key={a.id} app={a}
            action={<button className="st-btn add" onClick={() => onAdd(a.id)}><Ic n="download" s={14} c="var(--cd-on-ink)" /> Add to dock</button>} />))}</div>
        </div>)}

        <div className="st-section">
          <div className="st-sec-t">On your dock <span className="st-cnt">{installed.length}</span></div>
          <div className="st-grid">{installed.map(a => (<StoreRow key={a.id} app={a}
            action={<div className="st-row-acts">
              <button className="st-btn open" onClick={() => onOpen(a.id)}>Open</button>
              <button className="st-btn ghost" onClick={() => onRemove(a.id)}>Remove</button>
            </div>} />))}</div>
        </div>

        <div className="st-section">
          <div className="st-sec-t">Coming soon <span className="st-sec-sub">on the roadmap</span></div>
          <div className="st-grid">{coming.map(a => (<StoreRow key={a.id} app={a} dim
            action={<span className="st-soon">{a.eta || 'Soon'}</span>} />))}</div>
        </div>
      </div>
    </div>);
  }

  window.CDOS = Object.assign(window.CDOS || {}, { Assistant, LoanCalc, AppStore, COMING, STORE_DESC });
})();
