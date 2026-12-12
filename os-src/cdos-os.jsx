/* ============================================================
   CurrencyDesk OS — desktop shell
   Window manager (drag / focus / minimise / resize), lock + 2FA
   login, menu bar, app sub-bar, and the shared data model that
   every module window reads from.
   ============================================================ */
(function () {
  const { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } = React;
  const {
    CD, Ic, STAFF, ROLE_CAPS, ROLE_SCOPE, seedRows, seedClients, perCadLive, crossRate, TODAY, fmt,
    computeFlags, computeAlerts, publishedBook, applyBook, bookSig,
    Ledger, Clients, Dashboard, TillDrawer, Audit, SettingsView, Calc, ReceiptModal, Tagged,
    Assistant, LoanCalc, AppStore, COMING, STORE_DESC, Reports, Vault, Transfers, Cheques, Compliance, Branches, APP_ACCENT, Pricing, Rates, Telegraph, SignIn, LockDesk, Handover
  } = window.CDOS;

  /* Standing and a PEP review are read from the server on each visit.
     They are not written into cdos_clients_v1. A cached pass would
     outlive a failed read. */
  function clientsForDisk(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out = {};
    Object.keys(raw).forEach((name) => {
      const rec = raw[name];
      if (!rec || typeof rec !== 'object') { out[name] = rec; return; }
      const next = { ...rec };
      delete next.idStanding;
      delete next.pepReview;
      delete next.idCheckError;
      delete next.idCheckTries;
      out[name] = next;
    });
    return out;
  }

  /* How the public site hands off into the product. The marketing front door
     serves at "/" and sends people here two ways: "/signup" opens the new-desk
     wizard (add "?plan=pro" to preselect one), "/login" lands on sign-in. Both
     are served the same file as "/app", which still accepts "?signup=1" and
     "#signup" so older links keep working. */
  const ENTRY = (function () {
    try {
      const q = new URLSearchParams(window.location.search);
      const plan = q.get('plan');
      const path = String(window.location.pathname || '').replace(/\/+$/, '').toLowerCase();
      return {
        signup: path === '/signup' || q.get('signup') !== null ||
                String(window.location.hash || '').toLowerCase() === '#signup',
        plan: ['basic', 'pro', 'premium'].indexOf(plan) >= 0 ? plan : null,
      };
    } catch (e) {
      return { signup: false, plan: null };
    }
  })();

  const APPMETA = {
    rates:     { title: 'Rates',           icon: 'rateboard', w: 1180, h: 720 },
    telegraph: { title: 'Texts',           icon: 'telegraphbubble', w: 1120, h: 700 },
    ledger:    { title: 'Ledger',          icon: 'ledgerbook', w: 1040, h: 600 },
    transfers: { title: 'Transfers',       icon: 'transferarrows', w: 1040, h: 660 },
    cheques:   { title: 'Cheques',         icon: 'cheque', w: 940, h: 640 },
    compliance:{ title: 'Compliance',      icon: 'complianceshield', w: 960, h: 660 },
    clients:   { title: 'Clients · KYC',   icon: 'clientskyc',  w: 760,  h: 560 },
    dashboard: { title: 'Dashboard',       icon: 'dashboardgrid',   w: 900,  h: 560 },
    till:      { title: 'Cash Drawer', icon: 'tilldrawer', w: 900, h: 580 },
    vault:     { title: 'Cash on Hand · Vault', icon: 'vaultsafe', w: 1000, h: 680 },
    branches:  { title: 'Branch Network',  icon: 'branchnet', w: 1040, h: 660 },
    audit:     { title: 'Audit Trail',     icon: 'audittrail', w: 860,  h: 580 },
    calc:      { title: 'Calculator',      icon: 'calcdevice',   w: 340,  h: 560 },
    loan:      { title: 'Loan Centre', icon: 'loancentre', w: 780, h: 600 },
    reports:   { title: 'Reports',         icon: 'reportsdoc', w: 920, h: 680 },
    pricing:   { title: 'Pricing & Rates', icon: 'pricingpercent', w: 1000, h: 700 },
    assistant: { title: 'AI Assistant',    icon: 'aispark', w: 560, h: 660 },
    tagged:    { title: 'Tagged',          icon: 'taggedbookmark', w: 720, h: 560 },
    settings:  { title: 'Settings',        icon: 'gearsettings',   w: 640,  h: 520 }
  };
  const APP_ORDER = ['rates', 'telegraph', 'ledger', 'transfers', 'cheques', 'clients', 'compliance', 'reports', 'pricing', 'dashboard', 'assistant', 'till', 'vault', 'branches', 'audit', 'calc', 'loan', 'tagged', 'settings'];
  /* Phone bottom bar. The four desks open the apps the dock already
     calls by these ids. More is every other app the role can open. */
  /* Bar icons are one colour, the tab colour. The desktop icons
     keep their two-tone drawing. Ledger's green ribbon and Till's
     green circle are that drawing: neither one is a live state. */
  const PHONE_TABS = [
    { id: 'rates', label: 'Rates', icon: 'rateboardbar' },
    { id: 'ledger', label: 'Ledger', icon: 'ledgerbookbar' },
    { id: 'clients', label: 'Clients', icon: 'clientskycbar' },
    { id: 'till', label: 'Till', icon: 'tilldrawerbar' },
  ];
  const PHONE_MORE = [
    { id: 'telegraph', label: 'Texts' },
    { id: 'transfers', label: 'Transfers' },
    { id: 'cheques', label: 'Cheques' },
    { id: 'compliance', label: 'Compliance' },
    { id: 'reports', label: 'Reports' },
    { id: 'vault', label: 'Vault' },
    { id: 'branches', label: 'Branches' },
    { id: 'audit', label: 'Audit trail' },
    { id: 'calc', label: 'Calculator' },
    { id: 'loan', label: 'Loan centre' },
    { id: 'tagged', label: 'Tagged' },
    { id: 'settings', label: 'Settings' },
  ];
  // the storefront opens as a window
  APPMETA.store = { title: 'Store', icon: 'storefront', w: 860, h: 640 };
  const AUTH_KEY = 'yorkfx_staff_auth';

  /* ====================== WINDOW ====================== */
  /* Window geometry. Every rule about where a window may be lives here.
     The desk is a desktop: windows overlap, sit behind each other and may
     hang off the left, right or bottom edge. Two things never happen: a
     title bar is never out of reach, and a window is never too small to use. */
  const WIN_MIN_W = 320, WIN_MIN_H = 240, WIN_EDGE = 8, WIN_KEEP = 96, WIN_BAR = 40;
  const deskSize = () => {
    const el = document.getElementById('desktop');
    return { dw: el ? el.clientWidth : window.innerWidth, dh: el ? el.clientHeight : (window.innerHeight - 96) };
  };
  /* Where a window may rest. Its title bar stays on the desk and at least
     WIN_KEEP px of its width stays in view, so it can always be grabbed again. */
  const reachBox = (b) => {
    const { dw, dh } = deskSize();
    const keep = Math.min(WIN_KEEP, b.w);
    const x = Math.max(keep - b.w, Math.min(b.x, dw - keep));
    const y = Math.max(0, Math.min(b.y, dh - WIN_BAR));
    return (x === b.x && y === b.y) ? b : { ...b, x, y };
  };
  /* The corner, half or whole of the desk a window is tiled to. */
  const snapRect = (region) => {
    const { dw, dh } = deskSize();
    const hw = Math.floor(dw / 2), hh = Math.floor(dh / 2);
    return ({
      tl: { x: 0, y: 0, w: hw, h: hh }, tr: { x: dw - hw, y: 0, w: hw, h: hh },
      bl: { x: 0, y: dh - hh, w: hw, h: hh }, br: { x: dw - hw, y: dh - hh, w: hw, h: hh },
      left: { x: 0, y: 0, w: hw, h: dh }, right: { x: dw - hw, y: 0, w: hw, h: dh },
      top: { x: 0, y: 0, w: dw, h: hh }, bottom: { x: 0, y: dh - hh, w: dw, h: hh },
      full: { x: 0, y: 0, w: dw, h: dh },
    })[region] || null;
  };
  /* A new window opens large, because the work is tables. Each one steps
     down and right of the last, so every window behind keeps a top and a
     left edge to click. A small tool (the calculator) keeps its own size. */
  const openBox = (meta, ws) => {
    const { dw, dh } = deskSize();
    if (dw <= 430) return { x: 0, y: 0, w: dw, h: dh };   // a phone has no spare desktop: fill the desk
    const tool = meta.w < 600;
    const stepX = dw >= 1200 ? 28 : 12, stepY = dh >= 640 ? 22 : 10;
    const roomX = stepX * 5, roomY = stepY * 5;
    const wantW = tool ? meta.w : Math.min(Math.max(meta.w, Math.round(dw * 0.86)), Math.max(meta.w, 1680));
    const wantH = tool ? meta.h : Math.min(Math.max(meta.h, Math.round(dh * 0.9)), Math.max(meta.h, 1000));
    /* Room is kept for the steps, but a window never opens smaller than its
       own size would have fitted: on a short or narrow screen the height and
       width matter more than the stagger, so the steps close up instead. */
    const w = Math.max(WIN_MIN_W, Math.min(wantW, dw - 2 * WIN_EDGE - roomX), Math.min(meta.w, dw - 2 * WIN_EDGE));
    const h = Math.max(WIN_MIN_H, Math.min(wantH, dh - 2 * WIN_EDGE - roomY), Math.min(meta.h, dh - 2 * WIN_EDGE));
    const x0 = Math.max(WIN_EDGE, Math.round((dw - w - roomX) / 2));
    const y0 = Math.max(WIN_EDGE, Math.round((dh - h - roomY) / 2));
    const fit = (v, size, span) => Math.max(Math.min(WIN_EDGE, span - size), Math.min(v, span - WIN_EDGE - size));
    /* The first step no window is still standing on. A window keeps its step
       until it is moved, resized or tiled by hand. */
    const taken = (ws || []).filter(v => v.slot != null).map(v => v.slot);
    let k = 0;
    while (k < 6 && taken.indexOf(k) >= 0) k++;
    if (k === 6) k = (ws || []).length % 6;
    return { x: fit(x0 + k * stepX, w, dw), y: fit(y0 + k * stepY, h, dh), w, h, slot: k };
  };
  /* The box a resize handle gives. `s` is the box when the handle was taken.
     The edge opposite the handle does not move. A handle stops at the desk's
     own edge and at the smallest usable window. */
  const resizeBox = (dir, s, dx, dy) => {
    const { dw, dh } = deskSize();
    let x = s.ox, y = s.oy, w = s.ow, h = s.oh;
    if (dir.indexOf('e') >= 0) w = Math.max(WIN_MIN_W, Math.min(s.ow + dx, Math.max(s.ow, dw - s.ox)));
    if (dir.indexOf('s') >= 0) h = Math.max(WIN_MIN_H, Math.min(s.oh + dy, Math.max(s.oh, dh - s.oy)));
    if (dir.indexOf('w') >= 0) { const right = s.ox + s.ow; x = Math.max(Math.min(0, s.ox), Math.min(s.ox + dx, right - WIN_MIN_W)); w = right - x; }
    if (dir.indexOf('n') >= 0) { const bottom = s.oy + s.oh; y = Math.max(Math.min(0, s.oy), Math.min(s.oy + dy, bottom - WIN_MIN_H)); h = bottom - y; }
    return { x, y, w, h };
  };

  function Win({ win, meta, active, nav, onFocus, onClose, onMin, onZoom, onDrag, onResize, onRestore, onSnap, onAdd, children }) {
    const elRef = useRef(null);
    /* While a drag or a resize runs the box is painted straight to the DOM and
       kept here. React hears about it once, on release. The desk re-renders
       every second for its clock, and a render in the middle of a drag reads
       this box, not the stored one, so the window never jumps back. */
    const live = useRef(null);
    const [busy, setBusy] = useState(null);   // 'dragging' | 'resizing' | null
    const [shown, setShown] = useState(false);
    const [barHidden, setBarHidden] = useState(false);
    const [tileMenu, setTileMenu] = useState(false);
    const [menuPos, setMenuPos] = useState(null);
    const tileRef = useRef(null);
    const menuRef = useRef(null);
    useEffect(() => { const r = requestAnimationFrame(() => setShown(true)); return () => cancelAnimationFrame(r); }, []);
    // show the title bar on launch, then let it retract to a sliver after a beat
    useEffect(() => { const t = setTimeout(() => setBarHidden(true), 2600); return () => clearTimeout(t); }, []);
    useEffect(() => { if (!tileMenu) return; const h = (e) => { if (tileRef.current && tileRef.current.contains(e.target)) return; if (menuRef.current && menuRef.current.contains(e.target)) return; setTileMenu(false); }; document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h); }, [tileMenu]);
    const openTile = (e) => {
      e.stopPropagation(); onFocus(win.id);
      if (tileMenu) { setTileMenu(false); return; }
      const r = e.currentTarget.getBoundingClientRect();
      setMenuPos({ top: Math.round(r.bottom + 6), right: Math.round(window.innerWidth - r.right) });
      setTileMenu(true);
    };
    const snap = (region) => { onSnap(win.id, region); setTileMenu(false); };
    const paint = (b) => {
      live.current = b;
      const el = elRef.current;
      if (el) { el.style.left = b.x + 'px'; el.style.top = b.y + 'px'; el.style.width = b.w + 'px'; el.style.height = b.h + 'px'; }
    };
    /* One gesture, start to finish. The pointer is captured, so a window body
       or an iframe under it cannot swallow the moves, and the gesture ends on
       release, on a cancelled touch, or when the capture is lost. */
    const gesture = (e, kind, move, done) => {
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch (err) {}
      document.body.classList.add('win-busy');
      setBusy(kind);
      const up = () => {
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up);
        document.body.classList.remove('win-busy');
        setBusy(null);
        const b = live.current; live.current = null;
        if (b) done(b);
      };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
    };
    const startDrag = (e) => {
      if (e.button != null && e.button !== 0) return;   // the main button only
      if (e.target.closest('.win-tb-btn') || e.target.closest('.win-back') || e.target.closest('.win-rtools')) return;
      onFocus(win.id);
      const s = { sx: e.clientX, sy: e.clientY, ox: win.x, oy: win.y, w: win.w, h: win.h, max: !!win.max, moved: false };
      const move = (ev) => {
        const dx = Math.round(ev.clientX - s.sx), dy = Math.round(ev.clientY - s.sy);   // whole pixels: a window never rests on half of one
        if (!s.moved) {
          if (Math.abs(dx) < 4 && Math.abs(dy) < 4) return;   // a click on the bar is not a drag
          s.moved = true;
          if (s.max) {
            /* A full-size window pulled by its bar comes off full size and
               follows the pointer, held at the same place along its bar. */
            const desk = document.getElementById('desktop');
            const left = desk ? desk.getBoundingClientRect().left : 0;
            const { dw } = deskSize();
            const p = win.prev || openBox(meta, []);   // only its size is used
            const at = dw > 0 ? Math.max(0, Math.min(1, (s.sx - left) / dw)) : 0.5;
            const x = Math.round((ev.clientX - left) - p.w * at);
            s.ox = x - dx; s.oy = -dy; s.w = p.w; s.h = p.h; s.max = false;
            onRestore(win.id, { x, y: 0, w: p.w, h: p.h });
          }
        }
        paint(reachBox({ x: s.ox + dx, y: s.oy + dy, w: s.w, h: s.h }));
      };
      gesture(e, 'dragging', move, (b) => onDrag(win.id, b.x, b.y));
    };
    const startResize = (dir) => (e) => {
      if (e.button != null && e.button !== 0) return;
      e.stopPropagation(); e.preventDefault(); onFocus(win.id);
      const s = { sx: e.clientX, sy: e.clientY, ox: win.x, oy: win.y, ow: win.w, oh: win.h };
      const move = (ev) => paint(resizeBox(dir, s, Math.round(ev.clientX - s.sx), Math.round(ev.clientY - s.sy)));
      gesture(e, 'resizing', move, (b) => onResize(win.id, b));
    };
    const box = live.current || win;
    return (
      <div ref={elRef} className={'win' + (shown ? ' show' : '') + (active ? ' active' : '') + (win.max ? ' max' : '') + (barHidden ? ' bar-hidden' : '') + (busy ? ' ' + busy : '')} onPointerDown={() => onFocus(win.id)}
        style={{ left: box.x, top: box.y, width: box.w, height: box.h, zIndex: win.z, '--c': meta.accent || 'var(--cd-ink)', '--ft': meta.accent || 'var(--cd-ink)' }}>
        <div className="win-bar" onPointerDown={startDrag} onDoubleClick={(e) => { if (!e.target.closest('.win-tb-btn') && !e.target.closest('.win-back') && !e.target.closest('.win-rtools')) onZoom(win.id); }}>
          <div className="win-lights">
            <button className="win-tb-btn win-close" title="Close" onClick={() => onClose(win.id)}></button>
            <button className="win-tb-btn win-min" title="Minimise" onClick={() => onMin(win.id)}></button>
            <button className="win-tb-btn win-zoom" title={win.max ? 'Restore' : 'Zoom'} onClick={() => onZoom(win.id)}></button>
          </div>
          {nav && nav.canBack && <button className="win-back" title="Back" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); nav.back(); }}><Ic n="arrowleft" s={14} c="currentColor" /></button>}
          <span className="win-title"><i className="win-dot" style={{ background: meta.accent || 'var(--ink)' }}></i>{meta.title}</span>
          <div className="win-rtools">
            <button className="win-tool" title="Open another window of this app (a live mirror)" onClick={(e) => { e.stopPropagation(); onAdd(win.id); }}><Ic n="plus" s={15} c="currentColor" /></button>
            <div className="win-tile-wrap" ref={tileRef}>
              <button className="win-tile" title="Tile window — snap to a corner or half" onClick={openTile}><Ic n="grid4" s={14} c="currentColor" /></button>
            </div>
          </div>
        </div>
        {tileMenu && menuPos && ReactDOM.createPortal(
          <div className="win-tile-menu" ref={menuRef} style={{ position: 'fixed', top: menuPos.top, right: menuPos.right, zIndex: 100000 }} onPointerDown={(e) => e.stopPropagation()}>
            <div className="wt-cap">Tile window</div>
            <div className="wt-grid">
              {[['tl', 'Top left'], ['tr', 'Top right'], ['bl', 'Bottom left'], ['br', 'Bottom right']].map(([r, l]) => (
                <button key={r} className={'wt-cell wt-' + r} title={l} onClick={() => snap(r)}></button>
              ))}
            </div>
            <div className="wt-row">
              <button className="wt-btn" title="Left half" onClick={() => snap('left')}>Left</button>
              <button className="wt-btn" title="Right half" onClick={() => snap('right')}>Right</button>
              <button className="wt-btn" title="Fill desktop" onClick={() => snap('full')}>Full</button>
            </div>
          </div>, document.body)}
        <div className="win-body" data-screen-label={meta.title}>{children}</div>
        {!win.max && <>
          <div className="win-rz win-rz-n" onPointerDown={startResize('n')}></div>
          <div className="win-rz win-rz-e" onPointerDown={startResize('e')}></div>
          <div className="win-rz win-rz-w" onPointerDown={startResize('w')}></div>
          <div className="win-rz win-rz-s" onPointerDown={startResize('s')}></div>
          <div className="win-rz win-rz-nw" onPointerDown={startResize('nw')}></div>
          <div className="win-rz win-rz-ne" onPointerDown={startResize('ne')}></div>
          <div className="win-rz win-rz-sw" onPointerDown={startResize('sw')}></div>
          <div className="win-resize" onPointerDown={startResize('se')}></div>
        </>}
      </div>
    );
  }

  /* ====================== LOCK + 2FA ======================
     One door for the whole business (§04 of the Branch & Access Model spec):
     the staff ID resolves a real employee record, and role + assignments —
     not the person — decide where they land after 2FA. */
  function Lock({ employees, onNext, onSignup }) {
    const [u, setU] = useState(''); const [p, setP] = useState(''); const [err, setErr] = useState('');
    const dir = (employees || []).filter(e => e.active !== false);
    const resolve = (raw) => { const q = raw.trim().toLowerCase(); return dir.find(e => (e.code || '').toLowerCase() === q) || dir.find(e => e.name.toLowerCase() === q) || null; };
    const submit = async (e) => {
      e.preventDefault(); if (!u.trim()) { setErr('Enter your staff ID.'); return; }
      let rec = resolve(u);
      if (!p) { setErr('Enter your password.'); return; }
      // backend auth: when the API is reachable it is the door — each person
      // signs in with their OWN password (set by a manager in Settings →
      // Employees). Standalone (no backend at all) keeps the offline demo
      // flow so the prototype still works from a static server.
      setErr('Checking\u2026 (first sign-in of the day can take ~30s while the server wakes)');
      let mustChange = false;
      let srvPlan = null;   // the tenant's purchased tier, from the server
      let srvUser = null;   // the server user record — carries the tenantId
      try {
        const res = await fetch('/api/auth/login', {
          method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin',
          body: JSON.stringify({ staffId: rec ? (rec.code || rec.name) : u.trim().toLowerCase(), password: p }),
        });
        if (res && res.status === 401) { setErr('Wrong staff ID or password' + (rec ? ' for ' + (rec.code || rec.name) : '') + '. Check both and try again \u2014 or ask a manager to reset your password.'); return; }
        if (res && !res.ok) { setErr('Sign-in service error (' + res.status + ') \u2014 try again in a moment.'); return; }
        if (res && res.ok) {
          const data = await res.json().catch(() => null);
          mustChange = !!(data && data.user && data.user.mustChangePassword);
          srvPlan = (data && data.user && data.user.plan) || null;
          srvUser = (data && data.user) || null;
          // the server vouches for this person even when this device's local
          // directory doesn't know them yet (account created on another
          // terminal) — adopt a local record so the OS can route them
          if (!rec && data && data.user) {
            const SRV2OS = { administrator: 'Owner', branch_manager: 'Manager', supervisor: 'Senior teller', compliance_officer: 'Manager', teller: 'Cashier', auditor: 'Trainee' };
            rec = { id: 'e_' + Date.now(), code: data.user.id, name: data.user.name || data.user.id, role: SRV2OS[data.user.role] || 'Cashier', active: true, branches: [], home: null, _adopted: true };
          }
        }
      } catch (_) { /* no backend at all — standalone demo continues */ }
      if (!rec) { setErr('No staff record for that ID — pick one from the directory below.'); return; }
      setErr('');
      // a manager-issued temporary password must be replaced before the desk opens
      onNext(rec, mustChange ? { current: p } : null, srvPlan, srvUser);
    };
    return (<div id="lock"><div className="lock-card">
      <div className="lock-mark"><span className="yk">CurrencyDesk</span><span className="sub">Operating System</span></div>
      <h1>Staff sign-in</h1>
      <div className="station">One door for everyone — who you are decides where you land</div>
      <form onSubmit={submit}>
        <div><div className="lbl">Staff ID</div><input value={u} onChange={e => setU(e.target.value)} placeholder="e.g. a.singh" autoComplete="username" /></div>
        <div><div className="lbl">Password</div><input type="password" value={p} onChange={e => setP(e.target.value)} placeholder="••••••••" autoComplete="current-password" /></div>
        <div className="lock-err">{err}</div>
        <button className="go" type="submit">Continue →</button>
      </form>
      {onSignup && <div style={{ textAlign: 'center', marginTop: 4, marginBottom: 14, fontSize: 12.5, color: 'var(--soft)' }}>New to CurrencyDesk? <button type="button" onClick={onSignup} style={{ background: 'none', border: 'none', padding: 0, color: 'var(--ink)', fontWeight: 700, cursor: 'pointer', textDecoration: 'underline' }}>Create your desk →</button></div>}
      <div className="lock-hint" style={{ textAlign: 'left' }}>
        <div style={{ marginBottom: 7 }}>Staff directory — each ID routes to its own workspace:</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
          {dir.map(e => (
            <button key={e.code || e.name} type="button" onClick={() => { setU(e.code || e.name); setErr(''); }}
              style={{ fontFamily: 'var(--f-mono)', fontSize: 10, padding: '4px 8px', border: `1px solid var(--hair)`, borderRadius: 6, background: 'rgba(255,255,255,0.55)', color: 'var(--soft)', cursor: 'pointer' }}>
              <b style={{ color: 'var(--ink)' }}>{e.code}</b> · {e.role.toLowerCase()}
            </button>))}
        </div>
      </div>
    </div></div>);
  }

  /* ====================== FIRST-SIGN-IN PASSWORD ======================
     A manager-issued password is temporary: the server flags it
     (mustChangePassword) and the desk won't open until the person picks
     their own. The change also signs out every other device. */
  function SetPassword({ staffId, current, onDone, onBack }) {
    const [a, setA] = useState(''); const [b, setB] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
    const submit = async (e) => {
      e.preventDefault();
      if (a.length < 8) { setErr('Pick at least 8 characters.'); return; }
      if (a !== b) { setErr('The two entries don\u2019t match \u2014 type the same password twice.'); return; }
      setBusy(true); setErr('Saving\u2026');
      try {
        const res = await fetch('/api/auth/change-password', {
          method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin',
          body: JSON.stringify({ currentPassword: current, newPassword: a }),
        });
        if (!res.ok) { setErr('Couldn\u2019t save the new password (' + res.status + ') \u2014 try again.'); setBusy(false); return; }
      } catch (_) { setErr('Network error \u2014 try again in a moment.'); setBusy(false); return; }
      setErr(''); onDone();
    };
    return (<div id="lock"><div className="lock-card">
      <div className="lock-mark"><span className="yk">CurrencyDesk</span><span className="sub">First sign-in</span></div>
      <h1>Set your own password</h1>
      <div className="station">The password you signed in with was temporary — pick your own to continue. Only you will know it.</div>
      <form onSubmit={submit}>
        <div><div className="lbl">New password</div><input type="password" value={a} onChange={e => setA(e.target.value)} placeholder="at least 8 characters" autoComplete="new-password" autoFocus /></div>
        <div><div className="lbl">Repeat it</div><input type="password" value={b} onChange={e => setB(e.target.value)} placeholder="••••••••" autoComplete="new-password" /></div>
        <div className="lock-err">{err}</div>
        <button className="go" type="submit" disabled={busy} style={{ opacity: busy ? 0.5 : 1 }}>Save &amp; continue →</button>
      </form>
      <div className="lock-hint">Signed in as <b>{staffId}</b>. Changing the password signs out every other device on this account.</div>
      <button className="lock-back" onClick={onBack}><Ic n="arrowleft" s={13} c="currentColor" /> Back</button>
    </div></div>);
  }

  /* ====================== GUIDED ONBOARDING ======================
     The official 4-phase setup: Business -> Money -> Rules -> Launch.
     Collects the desk's regulator, identity, plan and compliance rules,
     then creates the tenant (POST /api/signup) and emails a code. */
  function OnboardWizard({ onBack, onSent, plan }) {
    const ACC = '#1D6B45';
    const REG = [
      { c: 'Canada', flag: '🇨🇦', reg: 'FINTRAC', cur: 'CAD', th: 10000 },
      { c: 'United States', flag: '🇺🇸', reg: 'FinCEN', cur: 'USD', th: 10000 },
      { c: 'United Kingdom', flag: '🇬🇧', reg: 'HMRC', cur: 'GBP', th: 0 },
      { c: 'Australia', flag: '🇦🇺', reg: 'AUSTRAC', cur: 'AUD', th: 10000 },
      { c: 'United Arab Emirates', flag: '🇦🇪', reg: 'CBUAE', cur: 'AED', th: 0 },
      { c: 'European Union', flag: '🇪🇺', reg: 'National FIU', cur: 'EUR', th: 0 },
      { c: 'Serbia', flag: '🇷🇸', reg: 'NBS / APML', cur: 'RSD', th: 0, follow: true },
      { c: 'Somewhere else', flag: '🌐', reg: 'your regulator', cur: 'USD', th: 10000 },
    ];
    const PLANS = [
      { id: 'basic', name: 'Basic', price: 199, tag: 'Live rate board + customer Texts' },
      { id: 'pro', name: 'Pro', price: 499, tag: 'The full platform — ledger, transfers, compliance' },
      { id: 'premium', name: 'Premium', price: 749, tag: 'Everything, plus the AI desk assistant' },
    ];
    const THRESH = [
      { v: 10000, t: 'Only at 10,000', d: 'The legal minimum — nothing extra.' },
      { v: 5000, t: 'At 5,000', d: 'A cautious middle ground.' },
      { v: 3000, t: 'At 3,000', d: 'Careful — ID on most larger deals.' },
      { v: 1000, t: 'At 1,000', d: 'Strictest — ID on almost every deal.' },
    ];
    const PHASES = ['Business', 'Money', 'Rules', 'Launch'];
    const STEP_PHASE = [0, 0, 0, 1, 2, 3];
    // how full each phase's bar is (0–1): past phases full, future empty, the
    // current phase fills by how far through its sub-steps you are — so the
    // progress reads as a percentage that climbs with every Continue.
    const phaseFill = (i) => {
      const cur = STEP_PHASE[step];
      if (cur > i) return 1;
      if (cur < i) return 0;
      const stepsIn = STEP_PHASE.map((p, idx) => (p === i ? idx : -1)).filter((x) => x >= 0);
      return (stepsIn.indexOf(step) + 1) / stepsIn.length;
    };
    const [step, setStep] = useState(0);
    const [d, setD] = useState({ country: '', businessName: '', ownerName: '', email: '', password: '', slug: '', msbNumber: '', plan: plan || 'pro', idThreshold: 10000 });
    const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
    const set = (k, v) => setD(s => ({ ...s, [k]: k === 'slug' ? v.toLowerCase().replace(/[^a-z0-9-]/g, '') : v }));
    const reg = REG.find(r => r.c === d.country) || {};
    const canNext = () => {
      if (step === 0) return !!d.country;
      if (step === 1) return d.businessName.trim().length > 0;
      if (step === 2) return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d.email) && d.password.length >= 8 && d.slug.length >= 2 && !!d.ownerName.trim();
      if (step === 3) return !!d.plan;
      if (step === 4) return !!reg.follow || d.idThreshold > 0;
      return true;
    };
    const back = () => { setErr(''); step === 0 ? onBack() : setStep(s => s - 1); };
    const advance = () => {
      if (!canNext()) { setErr(step === 2 ? 'Fill in your name, a valid email, an 8+ character password and a desk address.' : 'Pick an option to continue.'); return; }
      setErr('');
      if (step === 0 && reg.th) set('idThreshold', reg.th);
      if (step < 5) setStep(s => s + 1); else create();
    };
    const create = async () => {
      setBusy(true); setErr('Creating your desk…');
      const body = { businessName: d.businessName, ownerName: d.ownerName, email: d.email, password: d.password, slug: d.slug,
        onboarding: { country: d.country, regulator: reg.reg, homeCurrency: reg.cur, msbNumber: d.msbNumber, plan: d.plan, ...(reg.follow ? {} : { idThreshold: d.idThreshold }) } };
      try {
        const res = await fetch('/api/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body) });
        const j = await res.json().catch(() => null);
        if (!res.ok) { setErr((j && j.detail) || ('Couldn’t create your desk (' + res.status + ').')); setBusy(false); return; }
        setErr(''); onSent(d.email);
      } catch (_) { setErr('Network error — try again.'); setBusy(false); }
    };
    const inSty = { border: `1px solid var(--hair)`, borderRadius: 9, background: 'var(--cd-panel, #fff)' };
    const optRow = (on, main, sub, onClick, left) => (
      <button type="button" onClick={onClick} style={{ display: 'flex', alignItems: 'center', gap: 12, width: '100%', textAlign: 'left', padding: '13px 15px', marginBottom: 8, borderRadius: 12, cursor: 'pointer', background: on ? 'var(--green-soft, #dcefe4)' : 'var(--cd-panel, #fff)', border: `1.5px solid ${on ? ACC : 'var(--hair)'}` }}>
        {left != null && <span style={{ fontSize: 20, flex: 'none', width: 26, textAlign: 'center' }}>{left}</span>}
        <span style={{ flex: 1, minWidth: 0 }}><span style={{ display: 'block', fontSize: 14, fontWeight: 700, color: 'var(--ink)' }}>{main}</span>{sub && <span style={{ display: 'block', fontSize: 12, color: 'var(--mute)', marginTop: 1 }}>{sub}</span>}</span>
        {on ? <Ic n="check" s={17} c={ACC} /> : <span style={{ width: 17, height: 17, borderRadius: '50%', border: `1.5px solid var(--hair)`, flex: 'none' }} />}
      </button>
    );
    const field = (label, k, ph, type) => (
      <div style={{ marginBottom: 12 }}><div style={{ fontSize: 11, color: 'var(--mute)', marginBottom: 4 }}>{label}</div>
        <input type={type || 'text'} value={d[k]} onChange={e => set(k, e.target.value)} placeholder={ph} style={{ ...inSty, width: '100%', padding: '9px 11px', fontSize: 14, outline: 'none', fontFamily: k === 'slug' || k === 'msbNumber' ? 'var(--f-mono)' : 'inherit' }} /></div>
    );
    return (<div id="lock"><div className="lock-card" style={{ width: 460, maxWidth: 'calc(100vw - 40px)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 9, marginBottom: 18 }}>
        <svg viewBox="0 0 200 140" width="32" height="22" aria-hidden="true" style={{ display: 'block', flex: 'none' }}>
          <mask id="onbCdSlot"><rect x="0" y="0" width="200" height="140" fill="#fff" /><rect x="60" y="64.5" width="92" height="11" fill="#000" /></mask>
          <g mask="url(#onbCdSlot)"><circle cx="60" cy="70" r="48" fill="var(--ink)" /><path d="M116,22 H136 A48,48 0 0 1 136,118 H116 Z" fill="var(--ink)" /></g>
          <circle cx="112" cy="70" r="6.5" fill={ACC} />
        </svg>
        <span style={{ fontWeight: 800, fontSize: 18, letterSpacing: '-0.01em', color: 'var(--ink)' }}>CurrencyDesk</span>
        <span style={{ marginLeft: 'auto', fontFamily: 'var(--f-mono)', fontSize: 9, letterSpacing: '0.14em', color: 'var(--faint)', border: `1px solid var(--hair)`, borderRadius: 6, padding: '3px 8px' }}>SETUP</span>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 20 }}>
        <button type="button" onClick={back} title="Back" style={{ background: 'none', border: `1px solid var(--hair)`, borderRadius: 8, width: 28, height: 28, display: 'grid', placeItems: 'center', cursor: 'pointer', color: 'var(--mute)', flex: 'none' }}><Ic n="arrowleft" s={13} c="currentColor" /></button>
        {PHASES.map((ph, i) => { const active = i <= STEP_PHASE[step]; const pct = Math.round(phaseFill(i) * 100); return (
          <span key={ph} style={{ flex: 1 }}>
            <span style={{ display: 'block', fontFamily: 'var(--f-mono)', fontSize: 8.5, letterSpacing: '0.1em', color: active ? ACC : 'var(--faint)', marginBottom: 4 }}>{ph.toUpperCase()}</span>
            <span style={{ display: 'block', height: 4, borderRadius: 3, background: 'var(--hair)', overflow: 'hidden' }}>
              <span style={{ display: 'block', height: '100%', width: pct + '%', background: ACC, borderRadius: 3, transition: 'width .45s cubic-bezier(.2,.8,.2,1)' }} />
            </span>
          </span>); })}
      </div>

      {step === 0 && (<div>
        <div style={{ fontFamily: 'var(--f-mono)', fontSize: 10, letterSpacing: '0.12em', color: ACC, marginBottom: 6 }}>WHERE YOU OPERATE</div>
        <h1 style={{ marginBottom: 6 }}>Which country are you licensed in?</h1>
        <div className="station" style={{ marginBottom: 14 }}>This sets your regulator, home currency and reporting thresholds — so the desk fits your rules.</div>
        {REG.map(r => optRow(d.country === r.c, r.c, r.reg + ' · home currency ' + r.cur, () => setD(s => ({
          ...s,
          country: r.c,
          idThreshold: r.c === 'European Union'
            ? (s.country === 'European Union' ? s.idThreshold : 3000)
            : (s.country === 'European Union' ? 10000 : s.idThreshold),
        })), r.flag))}
      </div>)}

      {step === 1 && (<div>
        <div style={{ fontFamily: 'var(--f-mono)', fontSize: 10, letterSpacing: '0.12em', color: ACC, marginBottom: 6 }}>YOUR BUSINESS</div>
        <h1 style={{ marginBottom: 6 }}>Tell us about your desk</h1>
        <div className="station" style={{ marginBottom: 14 }}>Your legal name and registration go on receipts and reports.</div>
        {field('Business name', 'businessName', 'Maple Currency Exchange')}
        {field(reg.reg ? (reg.reg + ' registration number') : 'MSB registration number', 'msbNumber', 'M21-0000000')}
      </div>)}

      {step === 2 && (<div>
        <div style={{ fontFamily: 'var(--f-mono)', fontSize: 10, letterSpacing: '0.12em', color: ACC, marginBottom: 6 }}>YOUR ACCOUNT</div>
        <h1 style={{ marginBottom: 6 }}>Create your owner login</h1>
        <div className="station" style={{ marginBottom: 14 }}>You’ll verify this email with a code, then it’s your sign-in.</div>
        {field('Your name', 'ownerName', 'Dana Kim')}
        {field('Work email', 'email', 'you@business.com', 'email')}
        {field('Password', 'password', 'at least 8 characters', 'password')}
        {field('Desk address', 'slug', 'maplefx')}
        <div style={{ fontSize: 10.5, color: 'var(--faint)', marginTop: -6 }}>{(d.slug || 'yourshop')}.currencydesk — where your desk lives</div>
      </div>)}

      {step === 3 && (<div>
        <div style={{ fontFamily: 'var(--f-mono)', fontSize: 10, letterSpacing: '0.12em', color: ACC, marginBottom: 6 }}>YOUR PLAN</div>
        <h1 style={{ marginBottom: 6 }}>Pick a plan</h1>
        <div className="station" style={{ marginBottom: 14 }}>Start free — no card today. You won’t be charged during your trial.</div>
        {PLANS.map(pl => optRow(d.plan === pl.id, pl.name + ' · $' + pl.price + '/mo', pl.tag, () => set('plan', pl.id)))}
      </div>)}

      {step === 4 && (<div>
        <div style={{ fontFamily: 'var(--f-mono)', fontSize: 10, letterSpacing: '0.12em', color: ACC, marginBottom: 6 }}>YOUR RULES</div>
        <h1 style={{ marginBottom: 6 }}>When should the desk ask for ID?</h1>
        <div className="station" style={{ marginBottom: 14 }}>{d.country === 'European Union'
          ? 'Cash at or above 3,000 EUR needs identification. A transfer at or above 1,000 EUR, and any deal at or above 10,000 EUR, needs full customer due diligence. Suspicious activity is reported at any amount. These rules apply from 10 July 2027. You can ask for ID sooner.'
          : reg.follow
            ? 'Exchange offices identify at 5,000 EUR or more. Cash of 15,000 EUR or more is reported to APML. Those euro lines need the National Bank of Serbia middle rate for the day. A tighter dinar line is set in Settings.'
            : <>{reg.reg || 'Your regulator'} sets the legal minimum. Many shops ask earlier, to be safe — you can change this later.</>}</div>
        {reg.follow ? null : (d.country === 'European Union' ? [
          { v: 3000, t: 'Only at 3,000', d: 'Cash identification. The 2027 minimum.' },
          { v: 1500, t: 'At 1,500', d: 'Ask sooner than the cash line.' },
          { v: 1000, t: 'At 1,000', d: 'The same amount as a transfer of funds.' },
        ] : THRESH).map(x => optRow(d.idThreshold === x.v, x.t + ' ' + (reg.cur || 'CAD'), x.d, () => set('idThreshold', x.v)))}
      </div>)}

      {step === 5 && (<div>
        <div style={{ fontFamily: 'var(--f-mono)', fontSize: 10, letterSpacing: '0.12em', color: ACC, marginBottom: 6 }}>LAUNCH</div>
        <h1 style={{ marginBottom: 6 }}>Ready to open {d.businessName || 'your desk'}?</h1>
        <div className="station" style={{ marginBottom: 14 }}>We’ll email a code to <b style={{ color: 'var(--ink)' }}>{d.email}</b> to verify it, then your desk is live.</div>
        <div style={{ ...inSty, padding: '12px 14px', fontSize: 12.5, color: 'var(--mute)', lineHeight: 1.7 }}>
          <div><b style={{ color: 'var(--ink)' }}>{d.country}</b> · {reg.reg} · {reg.cur}</div>
          <div>{d.plan.charAt(0).toUpperCase() + d.plan.slice(1)} plan · free trial · {reg.follow ? 'ID at 5,000 EUR' : ('ID at ' + Number(d.idThreshold).toLocaleString() + ' ' + reg.cur)}</div>
          <div>{(d.slug || 'yourshop')}.currencydesk</div>
        </div>
      </div>)}

      {err && <div className="lock-err" style={{ marginTop: 12 }}>{err}</div>}
      <button className="go" onClick={advance} disabled={busy} style={{ width: '100%', marginTop: 16, background: ACC, opacity: busy ? 0.5 : 1 }}>{step < 5 ? 'Continue →' : 'Create my desk →'}</button>
    </div></div>);
  }

  function VerifySignup({ email, onVerified, onBack }) {
    const [code, setCode] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false); const [note, setNote] = useState('');
    const submit = async (e) => {
      e.preventDefault();
      if (code.trim().length < 4) { setErr('Enter the code from your email.'); return; }
      setBusy(true); setErr('Checking\u2026');
      try {
        const res = await fetch('/api/signup/verify', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ email, code: code.trim() }) });
        const d = await res.json().catch(() => null);
        if (!res.ok) { setErr((d && d.detail) || ('That code didn\u2019t work (' + res.status + ').')); setBusy(false); return; }
        setErr(''); onVerified(d);
      } catch (_) { setErr('Network error \u2014 try again.'); setBusy(false); }
    };
    const resend = async () => { setNote('Sending\u2026'); try { await fetch('/api/signup/resend', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ email }) }); setNote('A new code is on its way.'); } catch (_) { setNote('Couldn\u2019t resend \u2014 try again.'); } };
    return (<div id="lock"><div className="lock-card">
      <div className="lock-mark"><span className="yk">CurrencyDesk</span><span className="sub">Verify your email</span></div>
      <h1>Enter your code</h1>
      <div className="station">We emailed a 6-digit code to <b style={{ color: 'var(--ink)' }}>{email}</b>. It expires in 10 minutes.</div>
      <form onSubmit={submit}>
        <div><input value={code} onChange={e => setCode(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))} inputMode="numeric" placeholder="000000" autoFocus style={{ textAlign: 'center', letterSpacing: '0.4em', fontFamily: 'var(--f-mono)', fontSize: 22 }} /></div>
        <div className="lock-err">{err}</div>
        <button className="go" type="submit" disabled={busy} style={{ opacity: busy ? 0.5 : 1 }}>Verify &amp; open my desk →</button>
      </form>
      <div style={{ textAlign: 'center', marginTop: 10, fontSize: 12, color: 'var(--soft)' }}>Didn’t get it? <button type="button" onClick={resend} style={{ background: 'none', border: 'none', color: 'var(--ink)', fontWeight: 700, cursor: 'pointer', textDecoration: 'underline', padding: 0 }}>Resend code</button>{note && <span style={{ marginLeft: 6, color: 'var(--faint)' }}>{note}</span>}</div>
      <button className="lock-back" onClick={onBack}><Ic n="arrowleft" s={13} c="currentColor" /> Back</button>
    </div></div>);
  }

  function DeskCreated({ desk, onEnter }) {
    const t = (desk && desk.tenant) || {};
    return (<div id="lock"><div className="lock-card" style={{ textAlign: 'center' }}>
      <div className="lock-mark"><span className="yk">CurrencyDesk</span><span className="sub">Welcome aboard</span></div>
      <div style={{ width: 56, height: 56, borderRadius: '50%', background: 'var(--green-soft, #dcefe4)', display: 'grid', placeItems: 'center', margin: '6px auto 14px' }}><Ic n="check" s={26} c="var(--green, #1f8a4c)" /></div>
      <h1 style={{ textAlign: 'center' }}>Your desk is ready</h1>
      <div className="station" style={{ textAlign: 'center' }}><b style={{ color: 'var(--ink)' }}>{t.name || 'Your desk'}</b> is created and you’re signed in as the owner. Your address is <b style={{ color: 'var(--ink)', fontFamily: 'var(--f-mono)' }}>{t.slug}</b>.</div>
      <button className="go" onClick={onEnter} style={{ width: '100%' }}>Enter CurrencyDesk →</button>
    </div></div>);
  }

  /* The two-step screen that used to live here is gone.

     It was from before there was a backend: six boxes, a hardcoded
     '000000', and a banner reading "Simulated: demo code is 000000. Real
     SMS needs a backend + provider." The real second factor arrived — a
     six-digit code emailed by /api/auth/login/start and checked by
     /api/auth/login/verify, in SignIn (cdos-signin.jsx) — and this was left
     behind.

     Nothing ever reached it: no code path set stage to 'otp'. But it was
     still compiled into the bundle every customer downloads, which means a
     security product was shipping a screen that accepts a code of all
     zeroes. Unreachable is not the same as absent, and the difference
     matters to whoever reads this next looking for how sign-in works. */

  /* ====================== STATION PICKER (sign-in) ======================
     Scoped per the spec's routing table (§04): owners see every branch;
     everyone else sees only their assigned branches. Selecting a branch
     expands its open tills — the employee's default till (the one they're
     posted to) is pre-selected. Single-destination cases never reach this
     screen at all (routeAfterAuth skips it). */
  function StationPicker({ branches, station, rec, onBack, onPick }) {
    const isOwner = !rec || rec.role === 'Owner' || rec.branches === '*';
    const allowedIds = isOwner ? branches.map(b => b.id) : (Array.isArray(rec.branches) ? rec.branches : []);
    const list = branches.filter(b => allowedIds.includes(b.id));
    const defTill = (b) => {
      if (!b) return null;
      const mine = rec && (b.tills || []).find(t => t.teller === rec.name && t.status !== 'closed');
      const t = mine || (b.tills || []).find(x => x.status !== 'closed') || (b.tills || [])[0];
      return t ? t.id : null;
    };
    const [selId, setSelId] = useState(() => {
      const home = rec && rec.home && list.find(b => b.id === rec.home && b.status === 'open');
      if (home) return home.id;
      const prev = list.find(b => b.id === station.branchId && b.status === 'open');
      const open = prev || list.find(b => b.status === 'open') || list[0];
      return open ? open.id : null;
    });
    const [tillSel, setTillSel] = useState({});   // branchId -> tillId (explicit picks)
    const selB = list.find(b => b.id === selId);
    const effTill = selB ? (tillSel[selId] || defTill(selB)) : null;
    const confirm = () => { if (selB && effTill) onPick({ branchId: selB.id, tillId: effTill }); };
    return (<div id="lock"><div className="lock-card" style={{ maxWidth: 444 }}>
      <div className="lock-mark"><span className="yk">CurrencyDesk</span><span className="sub">Choose your station</span></div>
      <h1>Where are you working?</h1>
      <div className="station">{isOwner ? 'Owner access — every branch, any till' : (list.length > 1 ? 'Your assigned branches — pick one, then your till' : 'Your branch — pick a till')}</div>
      <div className="sp-list">
        {list.map(b => {
          const closed = b.status === 'closed';
          const openTills = (b.tills || []).filter(t => t.status !== 'closed');
          const sel = selId === b.id;
          return (
            <div key={b.id}>
              <button disabled={closed} onClick={() => setSelId(b.id)} className={'sp-branch' + (sel ? ' sel' : '')} style={{ width: '100%' }}>
                <span className="sp-ico"><Ic n="building" s={19} c="var(--cd-on-ink)" /></span>
                <span className="sp-info">
                  <span className="sp-name">{b.name} <i>{b.code}</i>{rec && rec.home === b.id && !isOwner ? <i style={{ color: 'var(--faint)' }}>· home</i> : null}</span>
                  <span className="sp-city">{b.city}</span>
                  <span className="sp-meta">{closed ? 'Closed today' : openTills.length + (openTills.length === 1 ? ' till open' : ' tills open')}</span>
                </span>
                {closed ? <span className="sp-tag">Closed</span> : <span className="sp-radio">{sel && <Ic n="check" s={14} c="var(--cd-on-ink)" />}</span>}
              </button>
              {sel && !closed && openTills.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, padding: '8px 10px 10px 56px' }}>
                  {openTills.map(t => { const on = effTill === t.id; return (
                    <button key={t.id} type="button" onClick={() => setTillSel(m => ({ ...m, [b.id]: t.id }))}
                      style={{ fontFamily: 'var(--f-mono)', fontSize: 10, padding: '5px 9px', borderRadius: 7, cursor: 'pointer', border: `1px solid ${on ? 'var(--ink)' : 'var(--hair)'}`, background: on ? 'var(--ink)' : 'rgba(255,255,255,0.55)', color: on ? '#fff' : 'var(--soft)' }}>
                      {t.name.replace(/\s+—.*/, '')}{rec && t.teller === rec.name ? ' · yours' : (t.operator ? ' · ' + t.operator + ' on now' : (t.teller ? ' · ' + t.teller : ' · free'))}
                    </button>); })}
                </div>)}
            </div>);
        })}
      </div>
      <button className="go" disabled={!effTill} style={{ width: '100%', opacity: effTill ? 1 : 0.4, cursor: effTill ? 'pointer' : 'not-allowed' }} onClick={confirm}>Open workspace</button>
      <button className="lock-back" onClick={onBack}><Ic n="arrowleft" s={13} c="currentColor" /> Back</button>
    </div></div>);
  }

  /* ====================== NO-ASSIGNMENT STOP SCREEN (rule R1) ====================== */
  function NoAssign({ rec, manager, onBack }) {
    return (<div id="lock"><div className="lock-card">
      <div className="lock-mark"><span className="yk">CurrencyDesk</span><span className="sub">Signed in · no station</span></div>
      <h1>You're not assigned to a branch yet</h1>
      <div className="station">Hi {rec ? rec.name : 'there'} — your account works, but it isn't posted anywhere</div>
      <div style={{ background: 'rgba(255,255,255,0.6)', border: '1px solid var(--hair)', borderRadius: 10, padding: '12px 14px', fontSize: 12.5, lineHeight: 1.6, color: 'var(--soft)', textAlign: 'left', marginBottom: 14 }}>
        Every employee works out of at least one branch. Ask <b style={{ color: 'var(--ink)' }}>{manager || 'your manager'}</b> to add you to a location in <b style={{ color: 'var(--ink)' }}>Branch Network → Team</b>, then sign in again.
      </div>
      <button className="lock-back" onClick={onBack} style={{ marginTop: 0 }}><Ic n="arrowleft" s={13} c="currentColor" /> Back to sign-in</button>
    </div></div>);
  }

  /* ====================== DESK SEARCH (the tools bar's Search) ======================
     Built to the search in the design file: one box for customers, deals,
     apps and actions. Deals are read with the Ledger's own search
     (window.CDOS.makeSearch), over the same rows the Ledger shows this
     person, and only when their dock has the Ledger; customers only when
     it has Clients. The summary row adds them up with the Ledger's own
     sumDealHome, so its total is the Ledger's for the same deals.
     "Needs attention" is the list Home and the bell show, nothing new.
     Before anything is typed it lists the customers of the newest deals.
     Not here yet, from the design file: totals by teller and by kind. */
  function DeskSearch({ rows, flags, clients, apps, seeDeals, seeClients, actions, onApp, onClient, onClientDeals, onNewDealFor, onDeals, onClose, attention, onAttention }) {
    const [q, setQ] = useState('');
    const [scope, setScope] = useState('all');
    const [sel, setSel] = useState(0);
    const SCOPES = [['all', 'All'], ['customer', 'Customers'], ['deal', 'Deals'], ['need', 'Needs attention']];
    /* The examples are the Ledger search's own, so every one of them reads. */
    const TRY = (window.CDOS.SEARCH_EXAMPLES || []).slice(0, 5).map(x => x[0]);
    const inits = (nm) => String(nm || '').split(/[ .]+/).filter(Boolean).map(x => x[0]).join('').slice(0, 2).toUpperCase();
    const amt = (v, c) => (v == null || v === '' ? '' : Number(v).toLocaleString(undefined, { maximumFractionDigits: 3 }) + (c ? ' ' + c : ''));
    const day = (d) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d || ''); return m ? new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : (d || ''); };
    const found = useMemo(() => {
      const words = q.toLowerCase().split(/\s+/).filter(Boolean);
      const has = (hay) => { const h = String(hay || '').toLowerCase(); return words.every(w => h.indexOf(w) > -1); };
      const search = window.CDOS.makeSearch(q);
      const want = (k) => scope === 'all' || scope === k;
      const live = seeDeals ? rows.filter(r => r.status !== 'void') : [];
      const deals = seeDeals && words.length ? live.filter(r => search.match(r, (flags || {})[r.id] || {})).sort((a, b) => String(b.date + (b.time || '')).localeCompare(String(a.date + (a.time || '')))) : [];
      const custs = seeClients && words.length ? Object.keys(clients || {}).filter(n => has(n)) : [];
      const out = [];
      /* Before anything is typed: the customers of the newest deals, so the
         person who was just here is one key away. Only customers on file,
         and only for someone who has both the Ledger and Clients. */
      if (!words.length && seeDeals && seeClients && (scope === 'all' || scope === 'customer')) {
        const seen = [];
        live.slice().sort((a, b) => String(b.date + (b.time || '')).localeCompare(String(a.date + (a.time || '')))).forEach(r => { if (r.customer && (clients || {})[r.customer] && !seen.includes(r.customer) && seen.length < 5) seen.push(r.customer); });
        seen.forEach((n, i) => { const c = live.filter(r => r.customer === n).length; out.push({ k: 'customer', name: n, title: n, sub: c === 1 ? '1 deal' : c + ' deals', group: i ? '' : 'Recent customers' }); });
      }
      /* The total is the Ledger's own (window.CDOS.sumDealHome): the home
         leg of each deal, in the desk's money. A deal with no home leg is
         counted apart, never guessed. */
      const home = deskHome() || 'CAD';
      const vol = deals.length && window.CDOS.sumDealHome ? window.CDOS.sumDealHome(deals, home) : null;
      const totalText = vol && vol.total != null ? home + ' ' + Number(vol.total).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '';
      if (deals.length && want('deal')) out.push({ k: 'sum', title: deals.length === 1 ? '1 deal matches' : deals.length + ' deals match', sub: totalText ? totalText + ' paid in' + (vol.unvalued ? ' \u00b7 ' + vol.unvalued + ' with no ' + home + ' leg' : '') : 'See them in the Ledger', total: totalText, unvalued: vol ? vol.unvalued : 0, group: 'Summary' });
      if (want('customer')) custs.slice(0, 5).forEach((n, i) => { const c = live.filter(r => r.customer === n).length; out.push({ k: 'customer', name: n, title: n, sub: seeDeals ? (c === 1 ? '1 deal' : c + ' deals') : 'Customer', group: i ? '' : 'Customers' }); });
      if (want('deal')) deals.slice(0, 8).forEach((d, i) => out.push({ k: 'deal', d, title: (d.type || 'Deal') + ', ' + amt(d.inAmt, d.inCcy), sub: (d.customer || 'Walk-in') + ' \u00b7 ' + day(d.date), right: d.ref || '', group: i ? '' : 'Deals \u00b7 ' + deals.length, more: i === 7 && deals.length > 8 ? deals.length - 8 : 0 }));
      /* What needs attention is the same list Home and the bell show: one
         row for each record that needs someone. On its own chip it lists
         them all before anything is typed. */
      const needs = (attention || []).filter(c => (scope === 'need' && !words.length) || (words.length && has(c.title + ' ' + c.tag + ' ' + c.body)));
      if (scope === 'need' || (scope === 'all' && words.length)) needs.slice(0, 8).forEach((c, i) => out.push({ k: 'need', c, icon: c.icon, title: c.title, sub: c.tag, group: i ? '' : 'Needs attention \u00b7 ' + needs.length }));
      if (scope === 'all' && words.length) apps.filter(a => has(a.title + ' app')).slice(0, 6).forEach((a, i) => out.push({ k: 'app', id: a.id, icon: a.icon, title: a.title, sub: 'App', group: i ? '' : 'Apps' }));
      if (scope === 'all') actions.filter(a => has(a.title + ' ' + a.sub + ' action')).forEach((a, i) => out.push({ k: 'action', title: a.title, sub: a.sub, run: a.run, group: i ? '' : 'Actions' }));
      return { list: out, chips: words.length ? search.chips : [], deals, empty: !words.length && scope !== 'need' };
    }, [q, scope, rows, clients, seeDeals, seeClients, attention]);
    const list = found.list;
    const at = Math.min(sel, Math.max(0, list.length - 1));
    const cur = list[at];
    const run = (r) => {
      if (!r) return;
      onClose();
      if (r.k === 'customer') onClient(r.name);
      else if (r.k === 'deal') onClientDeals(r.d.customer);
      else if (r.k === 'sum') onDeals(q);
      else if (r.k === 'app') onApp(r.id);
      else if (r.k === 'need') onAttention(r.c);
      else if (r.run) r.run();
    };
    const key = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); setSel(Math.min(list.length - 1, at + 1)); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setSel(Math.max(0, at - 1)); }
      else if (e.key === 'Enter') { e.preventDefault(); run(cur); }
      else if (e.key === 'Tab') { e.preventDefault(); const i = SCOPES.findIndex(x => x[0] === scope); setScope(SCOPES[(i + (e.shiftKey ? SCOPES.length - 1 : 1)) % SCOPES.length][0]); setSel(0); }
    };
    const row = (a, b) => <div className="row"><span>{a}</span><b>{b}</b></div>;
    const preview = () => {
      if (!cur) return <div className="pv-empty">Names, amounts, dates, currencies and apps all work here, in any mix.</div>;
      if (cur.k === 'customer') { const ds = rows.filter(r => seeDeals && r.status !== 'void' && r.customer === cur.name).slice(-4).reverse(); return (<>
        <div className="pv-s"><div className="head"><span className="av">{inits(cur.name)}</span><div><b>{cur.name}</b><i>{cur.sub}</i></div></div>
          {ds.length > 0 && <div className="k">Deals</div>}{ds.map(d => <div key={d.id}>{row(day(d.date) + ' \u00b7 ' + (d.type || 'Deal'), amt(d.inAmt, d.inCcy))}</div>)}</div>
        <div className="acts"><button type="button" className="pri" onClick={() => run(cur)}>Open in Clients</button>{seeDeals && onNewDealFor && <button type="button" onClick={() => { onClose(); onNewDealFor(cur.name); }}>New deal</button>}{seeDeals && <button type="button" onClick={() => { onClose(); onClientDeals(cur.name); }}>All their deals</button>}</div></>); }
      if (cur.k === 'deal') { const d = cur.d; return (<>
        <div className="pv-s"><div className="big">{amt(d.inAmt, d.inCcy)}</div><div className="bsub">{d.type || 'Deal'}</div><div className="k">Details</div>
          {row('Customer', d.customer || 'Walk-in')}{row('When', day(d.date) + (d.time ? ' \u00b7 ' + d.time : ''))}{d.outAmt != null && row('Paid out', amt(d.outAmt, d.outCcy))}{d.ref && row('Reference', d.ref)}</div>
        <div className="acts"><button type="button" className="pri" onClick={() => run(cur)}>Open in Ledger</button></div></>); }
      if (cur.k === 'sum') return (<>
        <div className="pv-s"><div className="big">{found.deals.length}</div><div className="bsub">{found.deals.length === 1 ? 'deal matches' : 'deals match'}{found.chips.length ? ' \u00b7 ' + found.chips.join(' \u00b7 ') : ''}</div>
          {cur.total && <><div className="k">Paid in</div>{row('Total', cur.total)}{cur.unvalued > 0 && row('Not in the total', cur.unvalued === 1 ? '1 deal' : cur.unvalued + ' deals')}</>}
          <div className="k">Newest</div>{found.deals.slice(0, 4).map(d => <div key={d.id}>{row((d.customer || 'Walk-in') + ' \u00b7 ' + day(d.date), amt(d.inAmt, d.inCcy))}</div>)}</div>
        <div className="acts"><button type="button" className="pri" onClick={() => run(cur)}>Open in Ledger</button></div></>);
      if (cur.k === 'need') return (<>
        <div className="pv-s"><div className="big sm">{cur.c.title}</div><div className="bsub">{cur.c.tag}</div><p className="pv-body">{cur.c.body}</p></div>
        <div className="acts"><button type="button" className="pri" onClick={() => run(cur)}>{cur.c.cta}</button></div></>);
      return (<>
        <div className="pv-s">{cur.k === 'app' && <div className="appbig"><Ic n={cur.icon} s={32} /></div>}<div className="big sm">{cur.title}</div><div className="bsub">{cur.k === 'app' ? 'App on this desk' : cur.sub}</div></div>
        <div className="acts"><button type="button" className="pri" onClick={() => run(cur)}>{cur.k === 'app' ? 'Open' : 'Go'}</button></div></>);
    };
    return (
      <div className="spot" role="dialog" aria-label="Search this desk" data-desk-search onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
        <div className="box">
          <div className="hd"><Ic n="search" s={22} c="var(--mute)" /><input type="text" autoFocus autoComplete="off" spellCheck="false" value={q} placeholder="Search customers, deals, dates, apps" aria-label="Search this desk" onChange={e => { setQ(e.target.value); setSel(0); }} onKeyDown={key} /><kbd>esc</kbd></div>
          <div className="sc" role="group" aria-label="Search in">{SCOPES.map(x => <button key={x[0]} type="button" className={scope === x[0] ? 'on' : ''} aria-pressed={scope === x[0]} onClick={() => { setScope(x[0]); setSel(0); }}>{x[1]}</button>)}</div>
          <div className="rd">{found.empty ? <><span className="lb">Try</span>{TRY.map(x => <button key={x} type="button" onClick={() => { setQ(x); setSel(0); }}>{x}</button>)}</>
            : found.chips.length ? <><span className="lb">Read as</span>{found.chips.map((c, i) => <span key={i} className="chip">{c}</span>)}</> : <span className="lb">{list.length === 1 ? '1 result' : list.length + ' results'}</span>}</div>
          <div className="bd">
            <div className="ls">{list.length ? list.map((r, i) => (<div key={i}>
              {r.group && <div className="g">{r.group}</div>}
              <button type="button" className={'r' + (r.k === 'sum' ? ' sumr' : '') + (i === at ? ' on' : '')} onMouseEnter={() => setSel(i)} onClick={() => run(r)}>
                {r.k === 'customer' ? <span className="av">{inits(r.name)}</span> : <span className="ic"><Ic n={r.k === 'app' || r.k === 'need' ? r.icon : r.k === 'deal' ? 'swap' : r.k === 'sum' ? 'search' : 'chev'} s={16} /></span>}
                <span className="tx"><b>{r.title}</b><i>{r.sub}</i></span>{r.right && <span className="amt">{r.right}</span>}
              </button>
              {r.more > 0 && <div className="more">and {r.more} more. Narrow it with a date, an amount or a name.</div>}
            </div>)) : <div className="none">{scope === 'need' && !q.trim() ? 'Nothing needs you right now.' : found.empty ? 'Type a name, an amount, a date or an app.' : 'Nothing on this desk matches that. Try a name, an amount like \u201cfee > 50\u201d, or a day like \u201ctoday\u201d.'}</div>}</div>
            <div className="pv">{preview()}</div>
          </div>
          <div className="ft"><span><kbd>{'\u2191'}</kbd><kbd>{'\u2193'}</kbd>move</span><span><kbd>tab</kbd>narrow</span><span><kbd>{'\u21b5'}</kbd>open</span></div>
        </div>
      </div>
    );
  }

  /* ====================== DESK HOME (what the desk shows when no window is open) ======================
     Built to the Home part of the design file: the date, a greeting, and
     "Everything on the desk": one card for each thing that needs someone.
     Every card comes from a record the desk already holds. Nothing here is
     a sample, and a card goes when its record is dealt with in its app:
       a report waiting to be filed      one card each, opens its worksheet
       a rule the desk's settings break  one card
       a customer on structuring watch   one card each
       a customer whose deals need ID    one card each
       customer IDs that lapse in a week one card
       a cheque returned in the last week one card each
       a closed day, locked rates        one card each
     A card only shows when this person can open the app it leads to: what
     you see follows your role. Compliance cards stay until they are done.
     The rest (a returned cheque, a closed day, locked rates) can be put
     off until later today or tomorrow, here or from the bell.
     Not here, each from the design file, because the desk holds no record
     to build it from yet: float running low, a till count to sign off, a
     stale rate board, registration renewal, replies to rate alerts, and
     signing a card off as done from Home. */
  /* A small card flies from one place on the desk to another, as the design
     file draws a deal going on hold and Home's cards going to the bell.
     Only transform and opacity move; reduced motion skips it. The
     element it copies is not touched. */
  function flyTo(fromRect, toEl, label) {
    try {
      if (!fromRect || !toEl || (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)) return;
      const to = toEl.getBoundingClientRect();
      if (!to.width) return;
      const g = document.createElement('div');
      g.className = 'cd-fly';
      g.setAttribute('aria-hidden', 'true');
      g.textContent = label || '';
      const w = Math.min(260, Math.max(120, fromRect.width * 0.4));
      const x0 = fromRect.left + fromRect.width / 2 - w / 2, y0 = fromRect.top + fromRect.height / 2 - 22;
      g.style.cssText = 'left:' + x0 + 'px;top:' + y0 + 'px;width:' + w + 'px;';
      document.body.appendChild(g);
      const dx = to.left + to.width / 2 - (x0 + w / 2), dy = to.top + to.height / 2 - (y0 + 22);
      const a = g.animate([
        { transform: 'translate(0,0) scale(1)', opacity: 1 },
        { transform: 'translate(' + dx * 0.55 + 'px,' + (dy * 0.55 - 40) + 'px) scale(0.6)', opacity: 0.95, offset: 0.6 },
        { transform: 'translate(' + dx + 'px,' + dy + 'px) scale(0.18)', opacity: 0 },
      ], { duration: 620, easing: 'cubic-bezier(.5,0,.2,1)' });
      a.onfinish = () => { g.remove(); toEl.animate && toEl.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.12)' }, { transform: 'scale(1)' }], { duration: 300 }); };
    } catch (e) {}
  }
  window.CDOS.flyTo = flyTo;

  function buildHomeCards(x) {
    const out = [];
    const n = (k, one, many) => (k === 1 ? one : k + ' ' + many);
    const list = (names) => names.length < 3 ? names.join(' and ') : names.slice(0, 2).join(', ') + ' and ' + (names.length - 2) + ' more';
    const A = x.alertList || { rpt: [], str: [], kyc: [] };
    A.rpt.forEach(it => out.push({ id: 'rpt:' + it.id, tone: 'alert', icon: 'shield', app: 'compliance', open: 'filing', obligation: it.obligation, keep: true,
      tag: 'Filing · ' + (it.kind || x.largeCode || 'report'), cta: 'Review and file',
      title: it.kind && it.kind === x.wireCode ? 'A transfer needs a report' : (it.agg ? 'Cash deals in 24 hours need a report' : 'File a large cash report'),
      body: (it.customer || 'A customer') + '’s ' + (it.agg ? 'deals added up past' : 'deal ' + it.ref + ' crossed') + ' the reporting line. The filing worksheet is ready for your review.' }));
    const jv = x.jViol || [];
    if (jv.length > 0) out.push({ id: 'rules', tone: 'alert', icon: 'alert', app: 'compliance', keep: true, tag: jv[0].authority + ' · rules', cta: 'See what is missing',
      title: n(jv.length, jv[0].label, 'rule settings need attention'), body: jv.length === 1 && jv[0].detail ? jv[0].detail : 'The desk is set up in a way the rules do not allow. Compliance shows each one and where to fix it.' });
    A.str.forEach(it => out.push({ id: 'str:' + it.customer, tone: 'due', icon: 'alert', app: 'compliance', keep: true, tag: 'Compliance · structuring', cta: 'Review',
      title: it.customer + ' is on structuring watch', body: n(it.count, 'One deal is', 'deals are') + ' adding up toward a reporting line. Review them and record what you decide.' }));
    A.kyc.forEach(it => out.push({ id: 'id:' + it.customer, tone: 'due', icon: 'id', app: 'clients', open: 'client', customer: it.customer, keep: true, tag: 'Clients · KYC', cta: 'Open their file',
      title: it.customer + ' needs ID on file', body: 'Their deals are large enough to need identification, and what is on file does not cover it.' }));
    /* IDs that lapse within seven days, counted from the desk's business date. */
    const day0 = Date.parse((x.today || '') + 'T00:00:00Z');
    const lapsing = Object.keys(x.clients || {}).filter(name => { const t = Date.parse(((x.clients[name] || {}).idExpiry || '') + 'T00:00:00Z'); return !isNaN(t) && !isNaN(day0) && t >= day0 && t - day0 <= 7 * 86400000; });
    if (lapsing.length > 0) out.push({ id: 'idexp', tone: 'due', icon: 'id', app: 'clients', keep: true, open: lapsing.length === 1 ? 'client' : 'app', customer: lapsing[0], tag: 'Clients · KYC', cta: lapsing.length === 1 ? 'Open their file' : 'Open clients',
      title: n(lapsing.length, 'A client ID expires this week', 'client IDs expire this week'), body: list(lapsing) + (lapsing.length === 1 ? ' has' : ' have') + ' identification that lapses within seven days. Ask for new ID at their next visit.' });
    (x.cheques || []).forEach(c => {
      if (c.status !== 'returned') return;
      const last = (c.timeline || []).filter(t => t.status === 'returned').slice(-1)[0];
      const t = last ? Date.parse(String(last.ts || '').slice(0, 10) + 'T00:00:00Z') : NaN;
      if (isNaN(t) || isNaN(day0) || day0 - t > 7 * 86400000 || t > day0 + 86400000) return;
      out.push({ id: 'chq:' + (c.ref || c.id), tone: 'due', icon: 'alert', app: 'cheques', tag: 'Cheques · returned', cta: 'Open cheques',
        facts: [['Customer', c.customer || c.maker || ''], ['Cheque', c.ref || ''], ['Returned', String(last.ts || '').slice(0, 10)]].filter(f => f[1]),
        title: 'A cheque came back unpaid', body: (c.customer || c.maker || 'A customer') + '’s cheque ' + (c.ref || '') + ' was returned. Cheques has what was paid out and what to recover.' });
    });
    if (x.dayClosed) out.push({ id: 'day', tone: 'info', icon: 'tilldrawer', app: 'till', tag: 'Cash drawer', cta: 'Open cash drawer', title: 'The day is closed', body: 'Nothing can be posted until the day is reopened in the Cash Drawer.' });
    if (x.ratesLocked) out.push({ id: 'rates', tone: 'info', icon: 'lock', app: 'rates', tag: 'Rates · locked', cta: 'Open rates', title: 'Rates are locked for this branch', body: 'Nobody can change the board until they are unlocked.' });
    /* Cash running low: the ledger's position against the reorder points
       the shop set (Settings, Cash on hand, vault floors), the same test
       the Rates app's stock tab makes. */
    const pos = x.position && x.position.byCode;
    if (pos) Object.keys(x.floors || {}).forEach(code => {
      const floor = Number((x.floors || {})[code]);
      const h = pos[code];
      if (!(floor > 0) || !h || !(h.qty < floor) || code === x.homeCcy) return;
      const fmt = (v) => Number(v).toLocaleString(undefined, { maximumFractionDigits: 2 });
      out.push({ id: 'float:' + code, tone: 'due', icon: 'coins', app: 'vault', tag: 'Cash \u00b7 running low', cta: 'Open the vault',
        title: code + ' is running low', body: 'The desk holds ' + fmt(h.qty) + ' ' + code + ', under the reorder point of ' + fmt(floor) + '. Order more before it runs out.',
        facts: [['Held', fmt(h.qty) + ' ' + code], ['Reorder at', fmt(floor) + ' ' + code], ['In the vault', fmt(h.vault) + ' ' + code], ['In the till', fmt(h.till) + ' ' + code]] });
    });
    /* A board left behind: not following the market, not locked, last
       published over a day ago while the market has been pulled since. */
    const pubAt = x.board && x.board.publishedAt, mktAt = x.marketAt;
    if (pubAt && mktAt && !x.ratesLocked && !x.autoPublish && mktAt > pubAt && x.now - pubAt > 86400000) {
      out.push({ id: 'board', tone: 'due', icon: 'percent', app: 'rates', tag: 'Rates \u00b7 board', cta: 'Open rates',
        title: 'The rate board is out of date', body: 'It was last published ' + (x.dayText ? x.dayText(pubAt) : '') + '. The market has moved since, and customers still see the old rates.',
        facts: [['Published', x.dayText ? x.dayText(pubAt) : ''], ['Market pulled', x.dayText ? x.dayText(mktAt) : '']].filter(f => f[1]) });
    }
    /* MSB registration renewal, from the expiry the owner keeps in
       Settings, Business profile. Sixty days out it shows; a compliance
       item, so it cannot be put off. */
    const exp = Date.parse(String(x.msbExpiry || '') + 'T00:00:00Z');
    if (x.isOwner && !isNaN(exp) && !isNaN(day0) && exp - day0 <= 60 * 86400000) {
      const left = Math.round((exp - day0) / 86400000);
      out.push({ id: 'reg', tone: 'alert', icon: 'shield', app: 'settings', open: 'settings', tab: 'business', keep: true, tag: 'Registration', cta: 'Open business profile',
        title: left < 0 ? 'Your MSB registration has expired' : 'Renew your MSB registration',
        body: left < 0 ? 'The registration on file lapsed ' + (-left === 1 ? 'yesterday' : -left + ' days ago') + '. Renew it with the regulator, then update the date here.' : 'The registration on file runs out ' + (left === 0 ? 'today' : left === 1 ? 'tomorrow' : 'in ' + left + ' days') + '. Renew it with the regulator, then update the date here.',
        facts: [['Registration', x.msbNumber || ''], ['Expires', x.msbExpiry]].filter(f => f[1]) });
    }
    /* Two signals, as the design file draws them. Compliance is the
       triangle: it cannot be put off. Everything else is the bell. */
    out.forEach(c => { c.ch = c.keep ? 'alert' : 'bell'; });
    return out.filter(c => !x.can || x.can(c.app));
  }
  window.CDOS = Object.assign(window.CDOS || {}, { buildHomeCards });

  /* One person's desk layout, read from their profile in the shop's
     settings, with the defaults the desk has always had. Anything not
     one of the known choices falls back to its default. */
  function deskLayoutOf(settings, name) {
    const d = (((settings || {}).staff || {})[name] || {}).desk || {};
    const one = (v, list) => list.includes(v) ? v : list[0];
    return { dock: one(d.dock, ['top', 'left', 'bottom']), tick: one(d.tick, ['half', 'off', 'full']), text: one(d.text, ['m', 'l', 'xl']), shows: one(d.shows, ['spot', 'sell', 'buy']), fold: d.fold !== false, chip: d.chip !== false };
  }
  window.CDOS.deskLayoutOf = deskLayoutOf;

  function DeskHome({ who, role, place, now, tz, cards, onOpen, isSkipped, onSkip, onRestore, onSettled }) {
    const [page, setPage] = useState(0);
    const dayKey = window.CDOS.deskDay(now, tz);
    const live = cards.filter(c => !isSkipped(c));
    const skipped = cards.length - live.length;
    /* A skipped card slides out to the right, toward the bell, before it
       leaves the list. */
    const [leaving, setLeaving] = useState([]);
    const skipOut = (ids) => {
      let reduce = false;
      try { reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}
      if (reduce) { onSkip(ids, 0); return; }
      if (ids.length > 1) {
        /* Skip all: each card flies up into the bell, as the design draws it. */
        const bell = document.querySelector('.mb-today');
        ids.forEach((id, i) => { const el = document.querySelector('[data-home-card="' + CSS.escape(id) + '"]'); if (el) { const r = el.getBoundingClientRect(); const t = el.querySelector('h3'); setTimeout(() => flyTo(r, bell, t ? t.textContent : ''), i * 60); } });
      }
      setLeaving(ids);
      setTimeout(() => { setLeaving([]); onSkip(ids, 0); }, 300);
    };
    const skippable = live.filter(c => !c.keep);
    const per = 4;
    const pages = Math.max(1, Math.ceil(live.length / per));
    const at = Math.min(page, pages - 1);
    const shown = live.slice(at * per, at * per + per);
    /* The first time Home shows in a day it plays the morning intro from
       the design file: the date, the greeting large, one line on what is
       waiting, then the cards are dealt. After that the cards are just
       there. Only opacity and transform move (Head of Design's motion
       checks on CD-92), and nothing in the intro takes a click. */
    const [firstOfDay] = useState(() => {
      try {
        const mark = who + '|' + dayKey;
        const seen = sessionStorage.getItem('cdos_home_seen') === mark;
        sessionStorage.setItem('cdos_home_seen', mark);
        return !seen;
      } catch (e) { return false; }
    });
    const [first] = useState(() => { try { return firstOfDay && !(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return firstOfDay; } });
    /* Once the cards have settled on that first showing, the shell is told,
       so Compliance can show itself for a moment. Leaving Home first
       cancels it. */
    useEffect(() => {
      if (!firstOfDay || !onSettled) return;
      const t = setTimeout(onSettled, first ? 3700 : 700);
      return () => clearTimeout(t);
    }, []);
    let hour = 12;
    try { hour = Number(new Intl.DateTimeFormat('en-CA', { hour: 'numeric', hourCycle: 'h23', timeZone: tz }).format(now)); } catch (e) {}
    const part = hour < 12 ? 'morning' : (hour < 18 ? 'afternoon' : 'evening');
    let dateLine = '';
    try { dateLine = now.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', timeZone: tz }); } catch (e) {}
    /* "J. Masri" has no first name to greet by, so the whole name is said. */
    const firstName = String(who || '').split(/\s+/)[0] || '';
    const greet = firstName.replace(/\./g, '').length > 1 ? firstName : (who || '');
    const scope = (role === 'Owner' ? 'Everything on the desk' : 'What a ' + String(role || 'teller').toLowerCase() + ' handles') + (place ? ' · ' + place : '');
    const arrow = (d) => <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>;
    return (
      <div className={'dhome' + (first ? ' first' : '')} data-desk-home>
        {first && <div className="dhome-intro" data-home-intro aria-hidden="true">
          <span className="dhome-bloom"></span>
          <div className="dhome-hero">
            <div className="dhome-hero-date"><i></i><span>{dateLine}</span><i></i></div>
            <h1><span>Good</span><span>{part + ','}</span><span>{greet + '.'}</span></h1>
            <i className="dhome-hero-rule"></i>
            <p>{live.length ? (live.length === 1 ? '1 thing needs you today.' : live.length + ' things need you today.') + ' Everything else is running.' : 'Nothing needs you this ' + part + '. The desk is running.'}</p>
          </div>
        </div>}
        <div className="dhome-in">
          <div className="dhome-hdr">
            <span className="dhome-date">{dateLine}</span>
            <span className="dhome-greet"><b>{'Good ' + part + (greet ? ', ' + greet : '')}</b><i>{role}</i></span>
          </div>
          <div className="dhome-scope">
            <span className="dhome-scope-l"><span className="d"></span>{scope}</span>
            <span className="dhome-rule"></span>
            {live.length > 0 && <span className="dhome-range">{(shown.length > 1 ? (at * per + 1) + ' to ' + (at * per + shown.length) : String(at * per + 1)) + ' of ' + live.length}</span>}
            {pages > 1 && <span className="dhome-pg">
              <button type="button" aria-label="Earlier cards" disabled={at === 0} onClick={() => setPage(at - 1)}>{arrow('M15 6l-6 6 6 6')}</button>
              <button type="button" aria-label="More cards" disabled={at >= pages - 1} onClick={() => setPage(at + 1)}>{arrow('M9 6l6 6-6 6')}</button>
            </span>}
          </div>
          <div className="dhome-cards">
            {shown.map((c, i) => (
              <div className={'dhome-card' + (leaving.includes(c.id) ? ' out' : '')} key={c.id} data-home-card={c.id} style={{ animationDelay: ((first ? 2.6 : 0) + (first ? 0.08 : 0.05) * i) + 's' }}>
                <div className="dhome-card-top"><span className={'dhome-ico ' + c.tone}><Ic n={c.icon} s={21} c="#fff" /></span><span className={'dhome-tag ' + c.tone}>{c.tag}</span></div>
                <h3 title={c.title}>{c.title}</h3>
                <p title={c.body}>{c.body}</p>
                <div className="dhome-card-foot">
                  <button type="button" className={'dhome-btn' + (c.tone === 'alert' ? ' dark' : '')} onClick={() => onOpen(c)}>{c.cta}{arrow('M5 12h14M13 6l6 6-6 6')}</button>
                  {!c.keep && <button type="button" className="dhome-skip" onClick={() => skipOut([c.id])}>Skip for today</button>}
                </div>
              </div>
            ))}
            {live.length === 0 && <div className="dhome-empty"><b>{skipped ? 'Nothing else needs you today.' : 'Nothing needs you right now.'}</b><span>The desk is running. Anything held or due lands here.</span></div>}
          </div>
          {(skipped > 0 || skippable.length > 1) && <div className="dhome-foot">
            {skipped > 0 && <span className="dhome-skipped">{skipped === 1 ? '1 skipped for today' : skipped + ' skipped for today'}<button type="button" onClick={onRestore}>Undo</button></span>}
            <span style={{ flex: 1 }}></span>
            {skippable.length > 1 && <button type="button" className="dhome-all" onClick={() => skipOut(skippable.map(c => c.id))}>Skip all for today</button>}
          </div>}
        </div>
      </div>
    );
  }

  /* A menu that drops from the top bar while a deal is open. The deal
     pop-up is drawn on the page itself, over the whole desk, so a menu left
     inside the bar opened behind it. While a deal is open the menu is drawn
     on a layer of its own, over the pop-up, at the same place under the bar
     it always opens at. With no deal open nothing changes. */
  const overDeal = (t) => !!(t && t.closest && t.closest('.mb-over-deal'));
  function OverDeal({ from, children }) {
    const spot = useRef(null);
    const os = document.getElementById('os');
    const lift = !!(os && os.classList.contains('deal-open'));
    const [box, setBox] = useState(null);
    useLayoutEffect(() => {
      if (!lift) return;
      const put = () => {
        const el = spot.current && spot.current.closest(from);
        if (!el) return;
        const r = el.getBoundingClientRect();
        setBox({ left: r.left, top: r.top, width: r.width, height: r.height });
      };
      put();
      window.addEventListener('resize', put);
      return () => window.removeEventListener('resize', put);
    }, [lift, from]);
    if (!lift) return children;
    const ts = os.classList.contains('ts-on');
    return (<>
      <span ref={spot} hidden></span>
      {box && ReactDOM.createPortal(
        <div className={'mb-over-deal' + (ts ? ' ts-on' : '')} style={{ left: box.left, top: box.top, width: box.width, height: box.height, '--ts': os.style.getPropertyValue('--ts') || 1 }}>{children}</div>,
        document.body)}
    </>);
  }
  /* ====================== TODAY (the bell and its tray) ======================
     Built to the bell in the design file. Two signals sit in the top bar
     with a line between them: the triangle is compliance, the bell is
     everything else. The bell's tray lists the same routine cards Home
     shows. A row opens in place with what it is and one way in; it can be
     put off until later today (three hours) or tomorrow. Skipped rows
     stay in the list, greyed, with when they come back. Compliance is not
     listed here: it has its own menu under the triangle and cannot be put
     off. The bell swings once when something new lands on it. */
  function TodayBell({ cards, isSkipped, backAt, dateText, onOpen, onSkip, onRestore, onShowCards }) {
    const [on, setOn] = useState(false);
    const [open, setOpen] = useState(null);
    const ref = useRef(null);
    useEffect(() => {
      if (!on) return;
      const h = (e) => { if (ref.current && !ref.current.contains(e.target) && !overDeal(e.target)) setOn(false); };
      const k = (e) => { if (e.key === 'Escape') setOn(false); };
      document.addEventListener('mousedown', h); document.addEventListener('keydown', k);
      return () => { document.removeEventListener('mousedown', h); document.removeEventListener('keydown', k); };
    }, [on]);
    /* Done here today: what a quick decision did, kept for this tab. */
    const [done, setDone] = useState([]);
    const [busy, setBusy] = useState(null);
    const [err, setErr] = useState(null);
    const runQuick = async (c) => {
      if (busy) return;
      setBusy(c.id); setErr(null);
      const ok = await c.quick.run().catch(() => false);
      setBusy(null);
      if (ok) { setDone(d => d.concat({ id: c.id, title: c.title, note: c.quick.done })); setOpen(null); }
      else setErr(c.id);
    };
    const left = cards.filter(c => !isSkipped(c)).length;
    const seen = useRef(left);
    const [ring, setRing] = useState(0);
    useEffect(() => { if (left > seen.current) setRing(n => n + 1); seen.current = left; }, [left]);
    const rows = cards.slice().sort((p, q) => (isSkipped(p) ? 1 : 0) - (isSkipped(q) ? 1 : 0));
    const anySkipped = left < cards.length;
    return (
      <div className="mb-today-wrap" ref={ref}>
        <button type="button" className={'mb-op mb-today' + (left > 0 ? ' has' : '') + (on ? ' on-bell' : '')} aria-expanded={on} aria-label="Notifications"
          title={left > 0 ? (left === 1 ? '1 thing waiting today' : left + ' things waiting today') : 'Nothing waiting today'} onClick={() => setOn(o => !o)}>
          <svg key={'r' + ring} className={ring ? 'ring' : ''} viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" /></svg>
          {left > 0 && <span className="mb-today-count" key={'c' + left}>{left}</span>}
        </button>
        {on && <OverDeal from="#menubar"><div className="tray" role="dialog" aria-label="Today" data-today-tray>
          <div className="tray-hd"><b>Today</b><span>{dateText}</span><i style={{ flex: 1 }}></i><em className={left ? '' : 'done'}>{left ? left + ' left' : (cards.length ? 'All done' : 'All clear')}</em></div>
          {cards.length === 0 && <div className="tray-empty"><span><Ic n="check" s={13} c="#fff" /></span><p>Nothing routine today.</p></div>}
          <div className="tray-list">
            {rows.map((c) => {
              const sk = isSkipped(c), isOpen = open === c.id && !sk;
              return (
                <div key={c.id} className={'tray-row' + (isOpen ? ' open' : '') + (sk ? ' later' : '')} data-tray-row={c.id}>
                  <button type="button" className="tray-row-hd" aria-expanded={isOpen} disabled={sk} onClick={() => setOpen(isOpen ? null : c.id)}>
                    <span className="tray-ico"><Ic n={c.icon} s={14} c="#fff" /></span>
                    <span className="tray-tt"><b>{c.title}</b><i>{sk ? backAt(c) : c.tag}</i></span>
                    <span className="tray-pill">{sk ? 'Later' : 'Waiting'}</span>
                  </button>
                  {isOpen && <div className="tray-body">
                    <p>{c.body}</p>
                    {c.facts && c.facts.length > 0 && <div className="tray-facts">{c.facts.map(f => <div key={f[0]}><i>{f[0]}</i><b>{f[1]}</b></div>)}</div>}
                    <div className="tray-acts">{c.quick && <button type="button" className="tray-go" disabled={busy === c.id} onClick={() => runQuick(c)}>{c.quick.label}</button>}<button type="button" className={c.quick ? 'tray-b' : 'tray-go'} onClick={() => { setOn(false); onOpen(c); }}>{c.cta}</button></div>
                    {err === c.id && <div className="tray-err" role="alert">That did not go through. Nothing changed; try it from the app.</div>}
                    <div className="tray-later"><i>Remind me</i><button type="button" onClick={() => { setOpen(null); onSkip([c.id], 3); }}>Later today</button><button type="button" onClick={() => { setOpen(null); onSkip([c.id], 0); }}>Tomorrow</button></div>
                  </div>}
                </div>
              );
            })}
          </div>
          {done.length > 0 && <div className="tray-list tray-done" data-tray-done>
            {done.map(d => (<div key={d.id + d.note} className="tray-row done"><div className="tray-row-hd"><span className="tray-ico"><Ic n="check" s={14} c="#fff" /></span><span className="tray-tt"><b>{d.title}</b><i>{d.note}</i></span><span className="tray-pill">Done</span></div></div>))}
          </div>}
          <div className="tray-ft">
            <button type="button" className="tray-cards" onClick={() => { setOn(false); onShowCards(); }}>Show as cards</button>
            <i style={{ flex: 1 }}></i>
            {anySkipped && <button type="button" className="tray-restore" onClick={onRestore}>Restore skipped</button>}
          </div>
        </div></OverDeal>}
      </div>
    );
  }

  /* ====================== DESK TOOLS (the floating bar) ======================
     Built to the main screen in the design file: a bar at the bottom of the
     desk that folds to a dot. A deal starts here, with the money tools
     beside it. It is open by default. The fold is kept for this tab only,
     in sessionStorage: localStorage keys named cdos_ are saved to the
     shop's state and handed to every other computer, and one teller
     folding the bar is not the shop's business.
     Not here yet: deals on hold (CD-317) and search. */
  function DeskTools({ dayClosed, can, onNewDeal, onContact, onOpen, onSearch, held, onPickUp, onDrop, till, heldKeep }) {
    /* Cash drawer opens a short menu above the bar, as the design file
       draws it: the till this desk is on, the things a person does with a
       drawer, and Open Cash drawer last. Every row is something the desk
       already does; the menu only gets there faster. */
    const [tillOpen, setTillOpen] = useState(false);
    const heldN = (held || []).length;
    const [heldOpen, setHeldOpen] = useState(false);
    useEffect(() => { if (!heldN) setHeldOpen(false); }, [heldN]);
    /* The list closes on Escape or a click anywhere else, like a menu. */
    useEffect(() => {
      if (!heldOpen) return undefined;
      const k = (e) => { if (e.key === 'Escape') setHeldOpen(false); };
      const h = (e) => { if (barRef.current && !barRef.current.contains(e.target)) setHeldOpen(false); };
      document.addEventListener('keydown', k); document.addEventListener('mousedown', h);
      return () => { document.removeEventListener('keydown', k); document.removeEventListener('mousedown', h); };
    }, [heldOpen]);
    useEffect(() => {
      if (!tillOpen) return undefined;
      const k = (e) => { if (e.key === 'Escape') setTillOpen(false); };
      const h = (e) => { if (barRef.current && !barRef.current.contains(e.target)) setTillOpen(false); };
      document.addEventListener('keydown', k); document.addEventListener('mousedown', h);
      return () => { document.removeEventListener('keydown', k); document.removeEventListener('mousedown', h); };
    }, [tillOpen]);
    const [folded, setFolded] = useState(() => { try { return sessionStorage.getItem('cdos_tools_folded') === '1'; } catch (e) { return false; } });
    const fold = (on) => { setFolded(on); try { if (on) sessionStorage.setItem('cdos_tools_folded', '1'); else sessionStorage.removeItem('cdos_tools_folded'); } catch (e) {} };
    /* Left alone for twelve seconds, the open bar folds itself so it never
       sits on a window for long. The pointer over it starts the count again.
       Only a fold the person asked for is kept over a reload. */
    const barRef = useRef(null);
    /* The grip moves the bar. Let go and it docks to the nearest edge of
       the desk: bottom, top, left or right, upright on the sides. Where
       it sits is kept for this tab, like the fold. */
    const [dock, setDock] = useState(() => { try { const d = sessionStorage.getItem('cdos_tools_dock'); return ['top', 'left', 'right'].includes(d) ? d : 'bottom'; } catch (e) { return 'bottom'; } });
    const [drag, setDrag] = useState(null);
    const startDrag = (e) => {
      if (e.button != null && e.button !== 0) return;
      e.preventDefault();
      const x0 = e.clientX, y0 = e.clientY;
      const nearOf = (ev, r) => [['left', ev.clientX - r.left], ['right', r.right - ev.clientX], ['top', ev.clientY - r.top], ['bottom', r.bottom - ev.clientY]].sort((p, q) => p[1] - q[1])[0][0];
      /* While it moves, a green outline shows the edge it will dock to, as
         the design file draws it. A small nudge is not a move and shows none. */
      const move = (ev) => {
        const desk = document.getElementById('desktop');
        const moved = Math.abs(ev.clientX - x0) >= 6 || Math.abs(ev.clientY - y0) >= 6;
        const r = desk ? desk.getBoundingClientRect() : null;
        setDrag({ dx: ev.clientX - x0, dy: ev.clientY - y0, near: r && moved ? nearOf(ev, r) : null, rect: r ? { l: r.left, t: r.top, r: r.right, b: r.bottom } : null });
      };
      const up = (ev) => {
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
        setDrag(null);
        const desk = document.getElementById('desktop');
        if (!desk || (Math.abs(ev.clientX - x0) < 6 && Math.abs(ev.clientY - y0) < 6)) return;
        const r = desk.getBoundingClientRect();
        const near = nearOf(ev, r);
        setDock(near);
        try { if (near === 'bottom') sessionStorage.removeItem('cdos_tools_dock'); else sessionStorage.setItem('cdos_tools_dock', near); } catch (err) {}
      };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
    };
    const upright = dock === 'left' || dock === 'right';
    const target = drag && drag.near && drag.rect ? (() => {
      const R = drag.rect, pad = 12, w = 58;
      const at = drag.near === 'bottom' ? { left: R.l + pad, width: R.r - R.l - pad * 2, top: R.b - pad - w, height: w }
        : drag.near === 'top' ? { left: R.l + pad, width: R.r - R.l - pad * 2, top: R.t + pad, height: w }
        : drag.near === 'left' ? { left: R.l + pad, width: w, top: R.t + pad, height: R.b - R.t - pad * 2 }
        : { left: R.r - pad - w, width: w, top: R.t + pad, height: R.b - R.t - pad * 2 };
      return ReactDOM.createPortal(<div className="fb-target" data-dock-target={drag.near} aria-hidden="true" style={at}></div>, document.body);
    })() : null;
    const lift = drag ? { transition: 'none', animation: 'none', transform: upright ? 'translate(' + drag.dx + 'px, calc(-50% + ' + drag.dy + 'px))' : 'translate(calc(-50% + ' + drag.dx + 'px), ' + drag.dy + 'px)' } : undefined;
    useEffect(() => {
      /* An open list or menu keeps the bar open. */
      if (folded || heldOpen || tillOpen) return undefined;
      let t = setTimeout(() => setFolded(true), 12000);
      const again = () => { clearTimeout(t); t = setTimeout(() => setFolded(true), 12000); };
      const el = barRef.current;
      if (el) { el.addEventListener('pointermove', again); el.addEventListener('pointerdown', again); el.addEventListener('focusin', again); }
      return () => { clearTimeout(t); if (el) { el.removeEventListener('pointermove', again); el.removeEventListener('pointerdown', again); el.removeEventListener('focusin', again); } };
    }, [folded, heldOpen, tillOpen]);
    /* The name a screen reader and a test use stays the same; only the
       hover text changes when the day is closed. */
    const tool = (label, icon, onClick, cls, hover) => (
      <button type="button" className={'fb' + (cls ? ' ' + cls : '')} title={hover || label} aria-label={label} onClick={onClick}><Ic n={icon} s={18} /></button>
    );
    if (folded) return (
      <div className={'fbar folded' + (upright ? ' v' : '')} data-desk-tools="folded" data-dock={dock}>
        <button type="button" className="peek" title={heldN ? (heldN === 1 ? 'Tools · 1 deal on hold' : 'Tools · ' + heldN + ' deals on hold') : 'Tools'} aria-label="Open the tools bar" onClick={() => fold(false)}><span className="dotc"></span>{heldN > 0 && <span className="peek-n" data-held-count>{heldN}</span>}</button>
      </div>
    );
    return (
      <div ref={barRef} className={'fbar' + (upright ? ' v' : '') + (drag ? ' dragging' : '')} data-desk-tools="open" data-dock={dock} style={lift} role="toolbar" aria-label="Desk tools" aria-orientation={upright ? 'vertical' : 'horizontal'}>
        {target}
        <span className="grip" title="Move" aria-hidden="true" onPointerDown={startDrag}>
          <svg viewBox="0 0 12 20" width="8" height="14" fill="currentColor"><circle cx="3" cy="4" r="1.4" /><circle cx="9" cy="4" r="1.4" /><circle cx="3" cy="10" r="1.4" /><circle cx="9" cy="10" r="1.4" /><circle cx="3" cy="16" r="1.4" /><circle cx="9" cy="16" r="1.4" /></svg>
        </span>
        <div className="money">
          {tool('New deal', 'plus', onNewDeal, 'deal' + (dayClosed ? ' off' : ''), dayClosed ? 'Day is closed. Reopen to post' : '')}
          {tool('Add a verified contact', 'id', onContact)}
          {heldN > 0 && <button type="button" className={'fb fbhold' + (heldOpen ? ' on' : '')} aria-expanded={heldOpen} aria-label={heldN === 1 ? '1 deal on hold' : heldN + ' deals on hold'} title="Deals on hold" onClick={() => setHeldOpen(o => !o)}><span className="lb"><b>{heldN}</b>&nbsp;on hold</span></button>}
        </div>
        {heldOpen && heldN > 0 && <div className="fb-held" role="dialog" aria-label="Deals on hold" data-held-list>
          <div className="fb-held-hd"><b>On hold</b><span>{heldN === 1 ? '1 deal' : heldN + ' deals'}</span></div>
          <div className="fb-held-list">
            {held.map(h => (
              <div key={h.id} className="fb-held-row" data-held-row>
                <span className="hav">{h.customer ? String(h.customer).split(/[ .]+/).filter(Boolean).map(x => x[0]).join('').slice(0, 2).toUpperCase() : '··'}</span>
                <span className="hm"><b>{h.customer || 'No customer yet'}</b><small>{h.label}</small></span>
                <button type="button" className="hgo" onClick={() => { setHeldOpen(false); onPickUp(h.id); }}>Pick up</button>
                <button type="button" className="hx" aria-label={'Drop the deal for ' + (h.customer || 'no customer yet')} title="Drop this deal" onClick={() => onDrop(h.id)}><Ic n="x" s={13} /></button>
              </div>
            ))}
          </div>
          <div className="fb-held-note">Nothing moves in the till until a deal is posted. {heldKeep ? 'Each one is kept for ' + (heldKeep % 10080 === 0 ? (heldKeep / 10080 === 1 ? 'a week' : heldKeep / 10080 + ' weeks') : heldKeep % 1440 === 0 ? (heldKeep / 1440 === 1 ? 'a day' : heldKeep / 1440 + ' days') : heldKeep + ' minutes') + ', then it goes.' : 'Kept on this computer until you sign out.'} Picked up, it is priced afresh.</div>
        </div>}
        <span className="fsep big"></span>
        {can('till') && <button type="button" className={'fb' + (tillOpen ? ' on' : '')} title="Cash drawer" aria-label="Cash drawer" aria-haspopup="true" aria-expanded={tillOpen} onClick={() => { setHeldOpen(false); if (till && till.rows.length) setTillOpen(o => !o); else onOpen('till'); }}><Ic n="tilldrawer" s={18} /></button>}
        {tillOpen && till && <div className="fb-held fb-till" role="menu" aria-label="Cash drawer" data-till-menu>
          <div className="fb-held-hd"><b>{till.name || 'Cash drawer'}</b>{till.place && <span>{till.place}</span>}</div>
          {till.rows.map(r => <button type="button" role="menuitem" key={r.label} className="fb-it" onClick={() => { setTillOpen(false); r.run(); }}>{r.label}{r.hint && <small>{r.hint}</small>}</button>)}
          <div className="fb-sep"></div>
          <button type="button" role="menuitem" className="fb-it open" onClick={() => { setTillOpen(false); onOpen('till'); }}><Ic n="tilldrawer" s={15} />Open Cash drawer</button>
        </div>}
        {tool('Calculator', 'calcmono', () => onOpen('calc'))}
        <span className="fsep"></span>
        <button type="button" className="fb fbsearch" title="Search (Ctrl K)" aria-label="Search" onClick={onSearch}><Ic n="search" s={14} /><span className="lb">SEARCH</span></button>
        {can('assistant') && <span className="fsep"></span>}
        {can('assistant') && tool('Ask the desk', 'aispark', () => onOpen('assistant'))}
        <button type="button" className="fold" title="Fold" aria-label="Fold the tools bar" onClick={() => fold(true)}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      </div>
    );
  }

  /* ====================== STATION SWITCHER (header) ======================
     You sign in to ONE store, so the header shows that branch and lets you
     hop between the TILLS at THIS location only. Changing store means signing
     out and back in — there is deliberately no cross-store switch here.
     lockTill (rule R5): till-scope roles (cashier/trainee) can't self-serve
     a till switch — their drawer is their assignment.

     ON A SERVER-BACKED DESK THIS SWITCHES THE LEDGER, NOT A LABEL.
     The tills it offers are the ones the ledger has for this branch, named
     the way the ledger names them, and picking one re-points every subsequent
     read and write. It used to offer the browser's own demo tills instead:
     the header changed to "Till 2 — Express" while the workspace header on
     every request stayed on Till 1, so a count saved afterwards was written
     against the drawer the teller had just left. The local list is still what
     a desk with no ledger sees — there, those tills are the only book there
     is — but nothing in either mode claims an operator the server has not
     named. See tillOccupant in cdos-backend.js. */
  function StationSwitcher({ branches, station, setStation, log, lockTill, me, myId, gate, ledgerScope, onSelectLedgerTill, onHandover, onOpenDrawer, chip, openRef }) {
    const [open, setOpen] = useState(false);
    if (openRef) openRef.current = () => setOpen(true);
    const [pending, setPending] = useState(null);   // option key awaiting confirmation
    const [err, setErr] = useState('');
    const ref = useRef(null);
    useEffect(() => { if (!open) return; const h = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); }; document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h); }, [open]);
    const ab = branches.find(b => b.id === station.branchId) || branches[0];
    const occupantOf = (session) => (window.CDOS.Backend && window.CDOS.Backend.tillOccupant ? window.CDOS.Backend.tillOccupant(session) : '');
    /* One list, whichever book is in charge. `onLedger` says which, because a
       key from the local list must never be handed to the server as a
       workspace and a workspace id means nothing to the local station. */
    const onLedger = !!(ledgerScope && (ledgerScope.workspaces || []).length && onSelectLedgerTill);
    const options = onLedger
      ? ledgerScope.workspaces.map(w => ({
          key: w.workspaceId,
          name: w.tillId,
          occupant: occupantOf(w.session),
          // no session on the ledger means the book cannot say who is there
          note: w.session && w.session.status === 'open' ? '' : (w.session ? 'not open' : 'never opened'),
          on: !!(ledgerScope.active && ledgerScope.active.workspaceId === w.workspaceId),
        }))
      : ((ab && ab.tills) || []).filter(t => t.status !== 'closed').map(t => ({
          key: t.id,
          name: t.name,
          // the desk's own record of who is POSTED here, said as that and not
          // as a live session — this browser cannot know who is sitting down
          occupant: '',
          note: t.teller ? 'posted to ' + t.teller : '',
          on: station.tillId === t.id,
        }));
    const isMine = (who) => { const w = String(who || '').toLowerCase(); return !!w && [myId, me && me.staffId, me && me.name].some(x => x && String(x).split(':').pop().toLowerCase() === w); };
    const at = options.find(o => o.on) || null;
    const canSwitch = !lockTill && options.length >= 1;
    const pick = (key) => { setOpen(false); setErr(''); if (!at || key !== at.key) setPending(key); };
    const confirmPick = () => {
      const key = pending; setPending(null);
      if (!key) return;
      (gate || ((fn) => fn()))(() => {
        if (onLedger) { onSelectLedgerTill(key).catch(error => setErr(error.message || 'The ledger refused the switch.')); return; }
        setStation({ branchId: ab.id, tillId: key });
        const t = (ab.tills || []).find(x => x.id === key) || {};
        log && log('Till switched', (ab.name || '') + ' · ' + (t.name || ''));
      });
    };
    const pendingOption = pending ? options.find(o => o.key === pending) : null;
    const listOf = (pos) => (<div data-till-list style={{ position: 'absolute', top: '100%', left: 0, ...pos, marginTop: 7, width: 250, background: 'var(--cd-panel)', border: `1px solid ${CD.line}`, borderRadius: 12, boxShadow: '0 16px 44px var(--cd-shade)', zIndex: 9999, overflow: 'hidden' }}>
        <div style={{ padding: '9px 12px', fontSize: 10, textTransform: 'uppercase', letterSpacing: '0.08em', color: CD.faint, fontFamily: 'Space Mono, monospace', borderBottom: `1px solid ${CD.lineSoft}` }}>{(onLedger && ledgerScope.active && ledgerScope.active.branchName) || (ab ? ab.name : '')} · switch till</div>
        {options.map(o => (
          <button key={o.key} onClick={() => pick(o.key)} style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', background: o.on ? CD.brassSoft : 'transparent', border: 0, cursor: 'pointer', textAlign: 'left' }}>
            <Ic n="wallet" s={13} c={o.on ? CD.ink : CD.mute} />
            {/* "you" only when the ledger's open session is this person's, or
                nobody's. Staging walk, 12 Dec: Till 1 read "· you" for the
                owner while m.costa had held it open since Dec 9, and the deal
                pop-up and the drawer both named m.costa. The picker now says
                who the ledger says is on it, the same as the other two. */}
            <span style={{ flex: 1, fontSize: 12, color: CD.ink }}>{o.name}<span style={{ color: CD.faint }}>{o.occupant && !isMine(o.occupant) ? ' · ' + o.occupant + ' on now' + (o.on ? ', you are pointed here' : '') : o.on ? ' · you' : (o.note ? ' · ' + o.note : '')}</span></span>
            {o.on && <Ic n="check" s={13} c={CD.ink} />}
          </button>))}
        {/* The design file's till drop-down: the tills and who is on each,
            then hand over this one or open another, each through what the
            desk already has (the hand-over PIN step, the Cash drawer app),
            then the one line about changing location. */}
        {(onHandover && at) || onOpenDrawer ? <div data-till-actions style={{ borderTop: `1px solid ${CD.lineSoft}`, padding: '4px 0' }}>
          {onHandover && at && <button type="button" data-till-handover onClick={() => { setOpen(false); onHandover(); }} style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', background: 'transparent', border: 0, cursor: 'pointer', textAlign: 'left', fontSize: 12, color: CD.ink }}><Ic n="users" s={13} c={CD.mute} /> Hand {at.name.replace(/\s+—.*/, '')} over<span style={{ marginLeft: 'auto', color: CD.faint, fontSize: 10.5 }}>PIN</span></button>}
          {onOpenDrawer && <button type="button" data-till-open onClick={() => { setOpen(false); onOpenDrawer(); }} style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', background: 'transparent', border: 0, cursor: 'pointer', textAlign: 'left', fontSize: 12, color: CD.ink }}><Ic n="plus" s={13} c={CD.mute} /> Open a till<span style={{ marginLeft: 'auto', color: CD.faint, fontSize: 10.5 }}>Cash drawer</span></button>}
        </div> : null}
        <div style={{ padding: '8px 12px', borderTop: `1px solid ${CD.lineSoft}`, fontSize: 10.5, color: CD.faint, display: 'flex', alignItems: 'center', gap: 6 }}><Ic n="logout" s={11} c={CD.faint} /> To change store, sign out &amp; back in.</div>
      </div>);
    const confirmOf = () => (window.CDOS._stations && window.CDOS._stations.ConfirmStationModal && React.createElement(window.CDOS._stations.ConfirmStationModal, { branch: { name: (onLedger && ledgerScope.active && ledgerScope.active.branchName) || (ab && ab.name) }, till: { name: pendingOption.name, operator: pendingOption.occupant }, me, onClose: () => setPending(null), onConfirm: confirmPick }));
    /* `chip`: the same switcher as the till in the top bar, beside the bell,
       shown when the second bar no longer says which till this is (the
       ticker at full length, or More room). Same list, same rules; only the
       trigger and the side the list opens from change. */
    if (chip) {
      if (!at) return null;
      return (<div ref={ref} className="mb-till" data-till-chip style={{ position: 'relative', padding: 0 }}>
        <button type="button" onClick={() => canSwitch && setOpen(o => !o)} aria-haspopup={canSwitch ? 'menu' : undefined} aria-expanded={canSwitch ? open : undefined} title={canSwitch ? 'Switch till' : (lockTill ? 'Your assigned till — ask a manager to move you' : (ab ? ab.name : 'Your station'))} style={{ display: 'inline-flex', alignItems: 'center', gap: 7, height: 30, padding: '0 6px', border: 0, borderRadius: 8, background: open ? 'var(--hair)' : 'transparent', font: 'inherit', color: 'inherit', cursor: canSwitch ? 'pointer' : 'default' }}>
          <i className="d"></i>{at.name.replace(/\s+—.*/, '')}
          {canSwitch && <span style={{ display: 'inline-flex', transform: open ? 'rotate(-90deg)' : 'rotate(90deg)' }}><Ic n="chev" s={10} c={CD.faint} /></span>}
        </button>
        {open && canSwitch && listOf({ right: 0, left: 'auto' })}
        {pendingOption && confirmOf()}
      </div>);
    }
    return (<div ref={ref} style={{ position: 'relative' }}>
      <button onClick={() => canSwitch && setOpen(o => !o)} title={canSwitch ? 'Switch till at this location' : (lockTill ? 'Your assigned till — ask a manager to move you' : 'Your station')} style={{ display: 'flex', alignItems: 'center', gap: 6, background: open ? 'var(--cd-hover)' : 'transparent', border: 0, padding: '2px 6px', margin: '0 -6px', borderRadius: 7, cursor: canSwitch ? 'pointer' : 'default', color: 'inherit' }}>
        <span style={{ width: 6, height: 6, borderRadius: 999, background: ab && ab.status === 'open' ? CD.green : CD.faint, flex: 'none' }}></span>
        {/* The place is said quietly and the till in bold: the till is what a
            teller changes, and the place only changes by signing out. */}
        <span data-station-place style={{ fontSize: 12, fontWeight: at ? 500 : 600, color: at ? CD.mute : 'inherit', whiteSpace: 'nowrap' }}>{ab ? ab.name : 'Station'}</span>
        {at && <span data-station-till style={{ fontSize: 12, fontWeight: 700, color: 'inherit', whiteSpace: 'nowrap' }}>· {at.name.replace(/\s+—.*/, '')}</span>}
        {canSwitch && <span style={{ display: 'inline-flex', transform: 'rotate(90deg)' }}><Ic n="chev" s={11} c={CD.faint} /></span>}
      </button>
      {open && canSwitch && listOf({})}
      {err && <div style={{ position: 'absolute', top: '100%', left: 0, marginTop: 7, width: 250, background: CD.flagSoft, color: CD.flag, border: `1px solid ${CD.flag}`, borderRadius: 10, padding: '8px 10px', fontSize: 11, zIndex: 9999 }} onClick={() => setErr('')}>{err}</div>}
      {pendingOption && confirmOf()}
    </div>);
  }


  /* ====================== LOCATIONS (the owner) ======================
     The design file's "places": for the owner the logo and the shop name
     open Locations, a small map with a pin per branch (green and pulsing
     where you are) and a row per branch with its address, the tills open
     and who is on. Everyone else gets Tills at this branch from the same
     click. Going to another branch is what the app already does for a
     change of location: one location per sign-in, so it asks, then signs
     you out to choose it when you sign back in.
     No branch record carries a map position, so the map is a plan of the
     network, not a street map: pins keep their order and spacing, and the
     map says it is not to scale. */
  const LOC_SPOTS = [[62, 62], [46, 24], [20, 56], [82, 30], [34, 82], [78, 80], [14, 22], [56, 44]];
  function LocationsPop({ branches, station, onClose, onGo, onTills }) {
    const ref = useRef(null);
    useEffect(() => {
      const away = (e) => { if (ref.current && !ref.current.contains(e.target) && !(e.target.closest && e.target.closest('.tenant-brand'))) onClose(); };
      const esc = (e) => { if (e.key === 'Escape') onClose(); };
      document.addEventListener('mousedown', away); document.addEventListener('keydown', esc);
      return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
    }, []);
    const list = branches || [];
    const openTills = (b) => (b.tills || []).filter(t => t.status !== 'closed');
    const whoOn = (b) => openTills(b).map(t => t.operator || t.teller).filter(Boolean);
    const place = (b) => String(b.city || '').replace(/^[^—]*—\s*/, '') || b.code || '';
    const lineOf = (b) => {
      if (b.status === 'closed') return 'Closed';
      const n = openTills(b).length, w = whoOn(b);
      return n + (n === 1 ? ' till open' : ' tills open') + (w.length ? ' · ' + (w.length > 2 ? w.length + ' on' : w.join(', ')) : '');
    };
    const here = list.find(b => b.id === station.branchId);
    return (<div ref={ref} className="loc-pop" data-locations role="dialog" aria-label="Locations">
      <div className="loc-th"><b>Locations</b><small>{list.filter(b => b.status !== 'closed').length} open</small></div>
      <div className="loc-map" data-loc-map>
        <svg viewBox="0 0 100 60" preserveAspectRatio="none" aria-hidden="true">
          <path d="M0 44 C 18 40, 30 50, 52 46 S 86 38, 100 42" className="loc-water" />
          <path d="M0 18 L100 22 M0 34 L100 30 M24 0 L28 60 M58 0 L54 60 M80 0 L84 60" className="loc-road" />
          <path d="M8 0 L44 60 M100 8 L64 60" className="loc-road thin" />
        </svg>
        {list.map((b, i) => { const [x, y] = LOC_SPOTS[i % LOC_SPOTS.length]; const on = b.id === station.branchId; return (
          <button key={b.id} type="button" className={'loc-pin' + (on ? ' here' : '') + (b.status === 'closed' ? ' shut' : '')} data-loc-pin={b.id} style={{ left: x + '%', top: y + '%' }} title={b.name + (place(b) ? ' · ' + place(b) : '')} onClick={() => (on ? onTills() : onGo(b))}>
            <span className="pd"><i></i></span><span className="pl">{b.name}</span>
          </button>); })}
        <span className="loc-scale">Not to scale</span>
      </div>
      {list.map(b => { const on = b.id === station.branchId; return (
        <button key={b.id} type="button" className={'loc-row' + (on ? ' on' : '')} data-loc-row={b.id} onClick={() => (on ? onTills() : onGo(b))}>
          <span className={'lav' + (on ? '' : ' off')}>{(b.code || b.name || '?').slice(0, 1).toUpperCase()}</span>
          <span className="ltwo"><span>{b.name}</span><i>{[place(b), lineOf(b)].filter(Boolean).join(' · ')}</i></span>
          <small>{on ? 'here' : (b.status === 'closed' ? 'closed' : 'go')}</small>
        </button>); })}
      <div className="loc-note">Signed in at {here ? here.name : 'this location'}. Going to another location signs you out; you choose it when you sign back in.</div>
    </div>);
  }

  /* ====================== LIVE RATE TICKER ====================== */
  // A Canada desk reads the published board as CAD per unit. Any other
  // home currency is quoted by /api/rates/ticker, which has already
  // crossed the market snapshot into that currency. The home currency
  // itself is not a row.
  function deskHome() {
    const pack = window.CDOS && window.CDOS.deskPack && window.CDOS.deskPack();
    const code = pack && pack.homeCurrency;
    return code ? String(code).toUpperCase() : null;
  }
  function curOf(code) {
    return (typeof BY !== 'undefined' && BY[code]) || (typeof CUR !== 'undefined' ? CUR.find(c => c.code === code) : null) || {};
  }
  function readBoard() {
    let cfg = null;
    try { const raw = localStorage.getItem('yorkfx_rates_v1'); cfg = raw ? JSON.parse(raw) : null; } catch (e) {}
    const list = (typeof CUR !== 'undefined' ? CUR : []).filter(c => c.code !== 'CAD');
    return list.map(c => {
      const r = cfg && cfg.rows && cfg.rows[c.code];
      const mid = r && typeof r.mid === 'number' && r.mid > 0 ? r.mid : (1 / c.perCadDefault);
      const show = r ? r.show !== false : true;
      return { code: c.code, name: c.name, flag: c.flag, mid, show, chg: c.chg };
    }).filter(x => x.show);
  }
  /* No fresh rate for the home currency: the published board is already
     in that currency. Catalog fallbacks are CAD per unit, so they stay off. */
  function boardTape(home) {
    let cfg = null;
    try { cfg = JSON.parse(localStorage.getItem('yorkfx_rates_v1') || 'null'); } catch (e) {}
    const rows = (cfg && cfg.rows) || {};
    return Object.keys(rows).filter(code => code !== home && rows[code] && typeof rows[code].mid === 'number' && rows[code].mid > 0 && rows[code].show !== false).map(code => {
      const c = curOf(code);
      return { code, name: c.name || code, flag: c.flag || '', mid: rows[code].mid, show: true, chg: null };
    });
  }
  function quoteTape(quotes, home) {
    return (quotes || []).filter(q => q && q.code && q.code !== home && q.mid != null).map(q => {
      const c = curOf(q.code);
      const chg = q.chg == null || q.chg === '' ? null : Number(q.chg);
      return { code: q.code, name: c.name || q.code, flag: c.flag || '', mid: Number(q.mid), show: true, chg: Number.isFinite(chg) ? chg : null };
    });
  }
  function tkMid(v) { const dp = v >= 100 ? 2 : v >= 1 ? 4 : 5; return v.toLocaleString('en-CA', { minimumFractionDigits: dp, maximumFractionDigits: dp }); }
  function boardSig(items) { return items.map(i => i.code + ':' + i.mid).join('|'); }

  // when locked, render the frozen snapshot instead of the live published board
  function readFrozen(book) {
    const list = (typeof CUR !== 'undefined' ? CUR : []).filter(c => c.code !== 'CAD');
    return list.map(c => ({ code: c.code, name: c.name, flag: c.flag, mid: book[c.code] ? 1 / book[c.code] : 1 / c.perCadDefault, show: true, chg: c.chg }));
  }
  function Ticker({ locked, cfg, book, canLock, onSetLock, onOpenRates, lockUntil, shows, onShows, feedLine, timeText }) {
    /* The badge is the control, as the design file draws it. It rolls
       quietly between how rates update (HOURLY, or LOCKED) and what the
       ticker is showing, and a click opens what the desk can do about
       rates today: who may hold them at the last pull does it here, and
       margins are one click away. The ticker shows the spot rate; our own
       buy and sell rates on the ticker are not built, so they are not
       offered. */
    const [menu, setMenu] = useState(false);
    const [flip, setFlip] = useState(false);
    const wrapRef = useRef(null);
    useEffect(() => {
      let reduce = false;
      try { reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}
      if (reduce) return undefined;
      const t = setTimeout(() => setFlip(f => !f), flip ? 3200 : 7000);
      return () => clearTimeout(t);
    }, [flip]);
    useEffect(() => {
      if (!menu) return undefined;
      const h = (e) => { if (wrapRef.current && !wrapRef.current.contains(e.target)) setMenu(false); };
      const k = (e) => { if (e.key === 'Escape') setMenu(false); };
      document.addEventListener('mousedown', h); document.addEventListener('keydown', k);
      return () => { document.removeEventListener('mousedown', h); document.removeEventListener('keydown', k); };
    }, [menu]);
    const c0 = cfg || { speed: 'medium', direction: 'left', metric: 'cadPerUnit', showFlags: true, showChange: true, hidden: [] };
    const hidden = c0.hidden || [];
    const [home, setHome] = useState(deskHome);
    const [tape, setTape] = useState(null);
    useEffect(() => {
      const sync = () => setHome(deskHome());
      window.addEventListener('cdos-jurisdiction', sync);
      sync();
      return () => window.removeEventListener('cdos-jurisdiction', sync);
    }, []);
    const foreign = !!(home && home !== 'CAD');
    useEffect(() => {
      if (!foreign) return undefined;
      let stop = false;
      const pull = () => {
        fetch('/api/rates/ticker', { credentials: 'same-origin' })
          .then(r => r.ok ? r.json() : null)
          .then(d => {
            if (stop || !d) return;
            setTape(d);
            if (window.CDOS) window.CDOS._tickerQuotes = d;
          })
          .catch(() => {});
      };
      pull();
      const t = setInterval(pull, 15000);
      return () => { stop = true; clearInterval(t); };
    }, [foreign, home]);
    const frozen = locked && book && !foreign;
    const frozenSig = frozen ? bookSig(book) : '';
    const [items, setItems] = useState(() => frozen ? readFrozen(book) : readBoard());
    useEffect(() => {
      if (foreign) {
        setItems((tape && tape.priced) ? quoteTape(tape.quotes, home) : boardTape(home));
        return;
      }
      if (frozen) { setItems(readFrozen(book)); return; }   // held at last pull — no polling
      let next0 = readBoard(); setItems(next0);
      let last = boardSig(next0);
      const t = setInterval(() => { const next = readBoard(); const s = boardSig(next); if (s !== last) { last = s; setItems(next); } }, 4000);
      return () => clearInterval(t);
    }, [foreign, frozen, frozenSig, tape, home]);
    const shown = items.filter(it => !hidden.includes(it.code) && it.code !== home);
    if (!shown.length) return <div className="mb-ticker-wrap" />;
    /* What the ticker shows: the board's mid (spot), or the shop's own sell
       or buy rate, priced the way the Rates app prices a published row
       (window.CDOS.ratesBoard.deskPair over the row's spread or the board's
       margin). Sell and buy need a published board in this shop's own
       currency; without one, only spot is offered. */
    const B = window.CDOS.ratesBoard;
    const boardCfg = (() => { try { const r = JSON.parse(localStorage.getItem('yorkfx_rates_v1') || 'null'); return r && r.rows && r.buyMargin != null ? r : null; } catch (e) { return null; } })();
    const canPrice = !foreign && !!boardCfg && !!(B && B.deskPair);
    const want = canPrice && (shows === 'sell' || shows === 'buy') ? shows : 'spot';
    const SHOWS = { spot: ['SPOT RATE', 'the spot rate', 'Mid-market, straight from the Rate Board. No margin on it.'], sell: ['WE SELL', 'our sell rate', 'What a customer pays for one unit: the published rate with your margin on it.'], buy: ['WE BUY', 'our buy rate', 'What you pay out for one unit: the published rate less your margin.'] };
    const pairOf = (it) => {
      const r = boardCfg && boardCfg.rows[it.code];
      if (!r || !(r.mid > 0)) return null;
      const pct = (m) => (r.spread != null ? r.spread : m) * 100;
      return B.deskPair(r.mid, pct(boardCfg.buyMargin), pct(boardCfg.sellMargin));
    };
    const say = 'Rates ' + (locked ? 'held at the last pull' : 'update hourly') + ', showing ' + SHOWS[want][1] + '. Change';
    const SPEED = { slow: 5.2, medium: 3.4, fast: 2.0 };
    const dur = Math.max(20, shown.length * (SPEED[c0.speed] || 3.4));
    const price = (it) => {
      if (want !== 'spot') { const p = pairOf(it); return p ? tkMid(p[want]) : '\u00b7'; }
      return (!foreign && c0.metric === 'perCad') ? tkMid(1 / it.mid) : tkMid(it.mid);
    };
    const showChg = foreign ? !!(tape && tape.priced && c0.showChange) : c0.showChange;
    const cell = (it, i, k) => (
      <span className="tk-item" key={k + it.code + i}>
        {c0.showFlags && <span className="tk-flag">{it.flag}</span>}
        <span className="tk-code">{it.code}</span>
        <span className="tk-price">{price(it)}</span>
        {showChg && it.chg != null && <span className={'tk-chg ' + (it.chg >= 0 ? 'up' : 'down')}>{it.chg >= 0 ? '▲' : '▼'}{Math.abs(it.chg).toFixed(2)}%</span>}
      </span>
    );
    return (
      <div ref={wrapRef} className={'mb-ticker-wrap' + (locked ? ' locked' : '')}>
        <button type="button" className={'tk-badge' + (locked ? ' locked' : '') + (menu ? ' open' : '')} title={say} aria-label={say} aria-haspopup="true" aria-expanded={menu} data-rate-badge onClick={() => setMenu(o => !o)}>
          {locked ? <Ic n="lock" s={10} /> : <span className="tk-pulse"></span>}
          <span className={'tk-roll' + (flip ? ' flip' : '')}><span className="tk-word a">{locked ? 'LOCKED' : 'HOURLY'}</span><span className="tk-word b" aria-hidden="true">{SHOWS[want][0]}</span></span>
        </button>
        {menu && <div className="mb-menu mb-menu-solid rate-menu" role="menu" aria-label="Rates on this desk" data-rate-menu>
          <div className="rm-hd">Rates on this desk</div>
          <div className="rm-lab">The ticker shows</div>
          <div className="dm-seg rm-seg" role="group" aria-label="The ticker shows">
            {['spot', 'sell', 'buy'].map(v => <button type="button" key={v} aria-pressed={want === v} className={want === v ? 'on' : ''} disabled={v !== 'spot' && !canPrice} onClick={() => onShows(v)}>{v === 'spot' ? 'Spot' : v === 'sell' ? 'We sell' : 'We buy'}</button>)}
          </div>
          <div className="rm-note">{SHOWS[want][2]}{!canPrice ? ' Sell and buy show once a board is published in this shop\u2019s own currency.' : ''} Kept for you.</div>
          <div className="rm-lab">Updates</div>
          {[['open', 'Hourly, from the Rate Board', null], ['hold', 'Hold at the last pull', null], ['hour', 'Lock for a busy hour', 60]].map(([k, label, mins]) => {
            const on = k === 'open' ? !locked : k === 'hold' ? (locked && !lockUntil) : (locked && !!lockUntil);
            return (
            <button type="button" key={k} role="menuitemradio" aria-checked={on} disabled={!canLock || (on && k !== 'hour')} className={'mb-menu-row rm-opt' + (on ? ' on' : '')} onClick={() => onSetLock(k !== 'open', mins)}>
              <span className="mb-menu-lbl">{label}</span><small>{on ? (k === 'hour' && lockUntil ? 'until ' + timeText(lockUntil) : 'now') : (k === 'hour' ? '60 min' : '')}</small>
            </button>);
          })}
          {!canLock && <div className="rm-note">Only the owner and managers can hold rates.</div>}
          {feedLine && <><div className="mb-menu-div"></div><div className="rm-prov" data-rate-feed><span>Provider</span><b>{feedLine.provider}</b><i>{feedLine.text}</i></div></>}
          <div className="mb-menu-div"></div>
          <button type="button" role="menuitem" className="mb-menu-row" onClick={() => { setMenu(false); onOpenRates(); }}><Ic n="percent" s={16} /> <span className="mb-menu-lbl">Open Pricing &amp; Rates</span><small>margins</small></button>
        </div>}
        <div className="mb-ticker">
          <div className="mb-ticker-track" style={{ animationDuration: dur + 's', animationDirection: c0.direction === 'right' ? 'reverse' : 'normal' }}>
            {shown.map((it, i) => cell(it, i, 'a'))}
            {shown.map((it, i) => cell(it, i, 'b'))}
          </div>
        </div>
      </div>
    );
  }

  /* ====================== ROOT ====================== */
  function App() {
    const [stage, setStage] = useState(window.CDOS._bootStage || (ENTRY.signup ? 'signup' : 'lock'));
    const [user, setUser] = useState('');
    const [authRec, setAuthRec] = useState(null);   // employee record resolved at the lock screen
    const [pwTemp, setPwTemp] = useState(null);     // {current} while a temporary password must be replaced
    const [signup, setSignup] = useState(null);     // { email } while verifying a new-desk signup
    const [newDesk, setNewDesk] = useState(null);   // { user, tenant } after a signup verifies
    const [srvUser, setSrvUser] = useState(null);   // server user (carries tenantId) — drives per-tenant persistence
    const [stagingOn, setStagingOn] = useState(false); const [stagingDoor, setStagingDoor] = useState(false);
    /* The X hides the staging bar for ten minutes. It is read again only on
       page load and on a screen change, so the bar never pops in while a
       screen sits still. */
    const bannerStore = () => { try { return window.localStorage; } catch (e) { return null; } };   // no storage: the bar shows
    const bannerHiddenNow = () => window.CDOS.stagingBanner.hiddenNow(bannerStore(), Date.now());
    const [bannerHidden, setBannerHidden] = useState(bannerHiddenNow);
    const [tourArrival, setTourArrival] = useState('signin');
    const srvUserRef = useRef(null);                // synchronous mirror so hydrate reads it before state settles
    /* Same trick, for the two things the session-resume below has to read
       from inside an effect that only runs once. A setState callback looks
       like a way to peek at current state and is not one — React is free to
       defer it, and the peek silently reads nothing. */
    const stageRef = useRef('lock');
    const settingsRef = useRef(null);
    const hydratedRef = useRef(false);              // per-tenant state loaded once per sign-in
    const [me, setMe] = useState(STAFF[0]);

    /* The book and the client roster. There is no seed any more: a desk that
       has posted nothing shows nothing, rather than 38 invented deals and 18
       invented customers that a new owner has to recognise as fiction before
       they can trust anything else on the screen. What is here is filled from
       the ledger — see `loadLedger` in cdos-backend.js, called by the Ledger app. */
    const [rows, setRows] = useState(() => { try { const r = JSON.parse(localStorage.getItem('cdos_rows_v1') || 'null'); return Array.isArray(r) ? r : []; } catch (e) { return []; } });
    const [clients, setClients] = useState(() => { try { const r = JSON.parse(localStorage.getItem('cdos_clients_v1') || 'null'); return r && typeof r === 'object' && !Array.isArray(r) ? clientsForDisk(r) : {}; } catch (e) { return {}; } });
    useEffect(() => { try { localStorage.setItem('cdos_rows_v1', JSON.stringify(rows)); } catch (e) {} }, [rows]);
    useEffect(() => { try { localStorage.setItem('cdos_clients_v1', JSON.stringify(clientsForDisk(clients))); } catch (e) {} }, [clients]);
    useEffect(() => { if (window.CDOS) window.CDOS.clientRoster = clients; });
    const [standingPulse, setStandingPulse] = useState(0);
    useEffect(() => {
      const onStanding = () => setStandingPulse((n) => n + 1);
      window.addEventListener("cdos-id-standing", onStanding);
      return () => window.removeEventListener("cdos-id-standing", onStanding);
    }, []);
    useEffect(() => {
      const api = window.CDOS.Backend && window.CDOS.Backend.IdCheck;
      if (!api || !api.checks) return undefined;
      const ids = [];
      Object.keys(clients).forEach((name) => {
        const id = clients[name] && clients[name].clientId;
        if (id && ids.indexOf(id) < 0) ids.push(id);
      });
      if (!ids.length) return undefined;
      let live = true;
      let retryTimer = 0;
      const pull = () => {
        Promise.all(ids.map((id) => api.checks(id).then((body) => ({ id, body, failed: false })).catch(() => ({ id, body: null, failed: true })))).then((pairs) => {
          if (!live) return;
          let retry = false;
          setClients((prev) => {
            let changed = false;
            const next = { ...prev };
            pairs.forEach(({ id, body, failed }) => {
              Object.keys(next).forEach((name) => {
                const rec = next[name];
                if (!rec || rec.clientId !== id) return;
                if (failed) {
                  const tries = rec.idCheckTries || 0;
                  if (tries < 3) retry = true;
                  if (!rec.idStanding && !rec.pepReview && rec.idCheckError === 'Could not read the ID check. Try again.' && tries >= 3) return;
                  const cleared = { ...rec, idCheckTries: tries + 1 };
                  delete cleared.idStanding;
                  delete cleared.pepReview;
                  cleared.idCheckError = 'Could not read the ID check. Try again.';
                  next[name] = cleared;
                  changed = true;
                  return;
                }
                const standing = body && body.standing;
                if (!standing) {
                  if (rec.idCheckError || rec.idCheckTries) {
                    const stored = { ...rec, idCheckTries: 0 };
                    delete stored.idCheckError;
                    delete stored.idStanding;
                    delete stored.pepReview;
                    next[name] = stored;
                    changed = true;
                  }
                  return;
                }
                const pepReview = body && body.pepReview === "open" ? "open" : null;
                const cur = rec.idStanding;
                const sameStanding = cur && cur.onFile === !!standing.onFile && cur.chip === standing.chip && cur.line === standing.line && cur.gap === standing.gap;
                const samePep = (rec.pepReview || null) === pepReview;
                if (sameStanding && samePep && !rec.idCheckError) return;
                const stored = { ...rec, pepReview, idStanding: { onFile: !!standing.onFile, chip: standing.chip, title: standing.title, line: standing.line, gap: standing.gap } };
                delete stored.idCheckError;
                next[name] = stored;
                changed = true;
              });
            });
            return changed ? next : prev;
          });
          if (retry && live) retryTimer = window.setTimeout(pull, 2000);
        });
      };
      const onReread = (event) => {
        const id = event.detail && event.detail.clientId;
        if (!id) return;
        setClients((prev) => {
          let touched = false;
          const next = { ...prev };
          Object.keys(next).forEach((name) => {
            const rec = next[name];
            if (!rec || rec.clientId !== id || !(rec.idCheckTries >= 3)) return;
            next[name] = { ...rec, idCheckTries: 0 };
            touched = true;
          });
          return touched ? next : prev;
        });
      };
      window.addEventListener("cdos-id-reread", onReread);
      pull();
      return () => { live = false; window.clearTimeout(retryTimer); window.removeEventListener("cdos-id-reread", onReread); };
    }, [clients, standingPulse]);
    // backfill contacts from completed Persona verifications, app-wide (even when no profile is open)
    useEffect(() => {
      if (window.CDOS.KYC && window.CDOS.KYC.setProvider && settings.kycProvider) window.CDOS.KYC.setProvider(settings.kycProvider);
      if (!(window.CDOS.KYC && window.CDOS.KYC.setContactSink)) return;
      window.CDOS.KYC.setContactSink((name, ex, at) => setClients(c => {
        const cur = c[name] || {}; const next = { ...cur };
        ['email', 'dob', 'address', 'city', 'province', 'postal', 'country', 'idType', 'idNum', 'idIssued', 'idExpiry'].forEach(k => { if (ex[k] && !String(next[k] || '').trim()) next[k] = ex[k]; });
        next.idVerifiedAt = at || next.idVerifiedAt;
        return { ...c, [name]: next };
      }));
    }, []);
    const [settings, setSettings] = useState(() => {
      const def = {
        // compliance
        requireIdPhoto: false, idExpiryWarnDays: 30, largeTxCheck: 'off', structuringDays: 7, threshold: 10000, idRequiredOver: 3000, retentionYears: 5, screenSanctions: true, aggWindowStart: '00:00',
        // identity verification cadence — house parameters for the VerificationNudge engine (cdos-kyc.jsx)
        recheckDays: 180, reverifyDays: 365, escalateHighRisk: true,
        // business profile
        bizName: 'York Foreign Exchange Inc.', operatingName: 'York Currency Exchange', msbNumber: 'M21-0098765',
        deskName: 'Desk 1', bizPhone: '(416) 555-0100', bizEmail: 'desk@yorkfx.ca',
        bizAddress: '120 Adelaide St W', bizCity: 'Toronto', bizRegion: 'ON', bizPostal: 'M5H 1T1', bizCountry: 'Canada', logo: null,
        // FINTRAC reporting identity (set once on FWR enrolment)
        reportingEntityNumber: '8847213', locationNumber: '00001', activitySector: 'Foreign exchange dealer', fintracContactName: 'J. Masri',
        // localization
        baseCurrency: 'CAD', timezone: 'America/Toronto', dateFormat: 'YYYY-MM-DD', timeFormat: '12h',
        // rates & fees
        defaultSpread: 1.5, defaultFee: 0, rateRounding: '4dp',
        // receipts
        receiptHeader: 'York Currency Exchange', receiptFooter: 'Thank you — keep for your records',
        receiptDisclaimer: 'All sales final. Rates as quoted at time of transaction.', showLogoOnReceipt: true, showMsbOnReceipt: true,
      };
      try { const raw = localStorage.getItem('cdos_settings'); const merged = raw ? { ...def, ...JSON.parse(raw) } : def; if (merged.deskName === 'Front Desk 01') merged.deskName = 'Desk 1'; if (!merged.employees || !merged.employees.length) merged.employees = STAFF.map(s => ({ id: 'e_' + s.name.replace(/[^A-Za-z]/g, ''), name: s.name, role: s.role, email: '', phone: '', code: s.staffId || s.name.toLowerCase().replace(/[^a-z]+/g, '.').replace(/^\.|\.$/g, ''), active: true, requirePin: true, caps: { ...(ROLE_CAPS[s.role] || {}) }, apps: null, branches: s.branches, home: s.home, demo: s.demo }));
      // migration: employees saved before the Branch & Access Model gain assignments (spec §06)
      merged.employees = merged.employees.map(e => { if (e.branches !== undefined) { if (Array.isArray(e.branches)) { const fb = e.branches.filter(id => id !== 'b03' && id !== 'b04'); if (fb.length !== e.branches.length) return { ...e, branches: fb, home: (e.home === 'b03' || e.home === 'b04') ? (fb[0] || null) : e.home }; } return e; } const seed = STAFF.find(s => s.name === e.name); if (e.role === 'Owner') return { ...e, branches: '*', home: null }; return { ...e, branches: seed ? seed.branches : ['b01'], home: seed ? seed.home : 'b01' }; });
      /* PINs are not kept here any more — they live on the staff record,
         hashed, and only the server says whether one is right. Settings saved
         before that carry a plaintext `pin`; drop it on the way in, the same
         way the server drops it on the way up. What stays is the flag for
         whether this account is asked for one at all. */
      merged.employees = merged.employees.map(({ pin, ...e }) => ({ ...e, requirePin: e.requirePin !== false }));
      return merged; } catch (e) { return def; }
    });
    const [perms, setPerms] = useState(() => {
      const def = { Teller: { canDelete: true, canExport: true, canViewReports: true, canEditKYC: true, canSettings: false, canCloseDay: false } };
      try { const raw = localStorage.getItem('cdos_perms'); const p = raw ? JSON.parse(raw) : null; return p && p.Teller ? { Teller: { ...def.Teller, ...p.Teller } } : def; } catch (e) { return def; }
    });
    // ---- legacy opening baseline + wholesale-receipts stores ----
    // Both are empty now and nothing reads cash from them: cash comes from the
    // ledger (see the headstone above `defaultBaseline` in cdos-base.jsx).
    const [baseline, setBaseline] = useState(() => { try { const r = localStorage.getItem('cdos_baseline_v1'); return r ? JSON.parse(r) : window.CDOS.defaultBaseline(); } catch (e) { return window.CDOS.defaultBaseline(); } });
    const [receipts, setReceipts] = useState(() => { try { const r = localStorage.getItem('cdos_receipts_v1'); return r ? JSON.parse(r) : window.CDOS.defaultReceipts(); } catch (e) { return window.CDOS.defaultReceipts(); } });
    useEffect(() => { try { localStorage.setItem('cdos_baseline_v1', JSON.stringify(baseline)); } catch (e) {} }, [baseline]);
    useEffect(() => { try { localStorage.setItem('cdos_receipts_v1', JSON.stringify(receipts)); } catch (e) {} }, [receipts]);
    // ---- multi-branch / multi-till: the STATION model is the OS backbone.
    // Branches (each holding tills), inter-branch/till movements, and the
    // active station (branch + till) all live here so the shell chrome, the
    // Till drawer, and the Branch Network module read one source of truth. ----
    const _ST = window.CDOS._stations;
    const [branches, setBranches] = useState(() => { try { const r = JSON.parse(localStorage.getItem(_ST.SKEY) || 'null'); let base = (Array.isArray(r) && r.length && r[0].tills) ? r : _ST.defaultBranches(); base = base.filter(b => b.id !== 'b03' && b.id !== 'b04'); /* network trimmed to the two real locations */ const DEFV = _ST.defaultBranches(); const migrated = base.map(b => { const dv = DEFV.find(d => d.id === b.id); return { ...b, main: b.main !== undefined ? b.main : !!(dv && dv.main), vault: b.vault || (dv ? dv.vault : { CAD: 0 }), tills: (b.tills || []).map(t => t.operator !== undefined ? t : { ...t, operator: t.teller || '' }) }; }); if (!migrated.some(b => b.main)) migrated[0] = { ...migrated[0], main: true }; return migrated; } catch (e) { return _ST.defaultBranches(); } });
    const [branchMoves, setBranchMoves] = useState(() => { try { const r = JSON.parse(localStorage.getItem(_ST.MKEY) || 'null'); return Array.isArray(r) ? r : []; } catch (e) { return []; } });
    const [station, setStation] = useState(() => { try { const r = JSON.parse(localStorage.getItem('cdos_station_v1') || 'null'); return r && r.branchId ? r : _ST.defaultStation(_ST.defaultBranches()); } catch (e) { return _ST.defaultStation(_ST.defaultBranches()); } });
    useEffect(() => { try { localStorage.setItem(_ST.SKEY, JSON.stringify(branches)); } catch (e) {} }, [branches]);
    // if the station points at a branch/till that no longer exists, snap to a live one
    useEffect(() => {
      const b = branches.find(x => x.id === station.branchId);
      if (b && (b.tills || []).some(t => t.id === station.tillId)) return;
      const nb = branches.find(x => x.status === 'open') || branches[0];
      const nt = nb && ((nb.tills || []).find(t => t.status !== 'closed') || (nb.tills || [])[0]);
      if (nb && nt) setStation({ branchId: nb.id, tillId: nt.id });
    }, [branches]);
    // live operator sessions: whoever is signed in at a station OWNS that till
    // until they sign out or move — one operator per till. Claims the active
    // till for `me` and releases any other till `me` was on. Covers sign-in
    // routing, header till switches, Operate/Take over, and account switching.
    useEffect(() => {
      if (stage !== 'desktop' || !station || !station.tillId) return;
      setBranches(list => {
        let changed = false;
        const next = list.map(b => ({ ...b, tills: (b.tills || []).map(t => {
          const mine = b.id === station.branchId && t.id === station.tillId;
          const want = mine ? me.name : ((t.operator || '') === me.name ? '' : (t.operator || ''));
          if ((t.operator || '') === want) return t;
          changed = true; return { ...t, operator: want };
        }) }));
        return changed ? next : list;
      });
    }, [stage, station, me.name]);
    useEffect(() => { try { localStorage.setItem(_ST.MKEY, JSON.stringify(branchMoves)); } catch (e) {} }, [branchMoves]);
    // OS-level Move cash: one modal, one rail — openable from the Vault, the
    // Cash Drawer, or the Branch Network with a preset (kind/branch/till).
    const [moveCash, setMoveCash] = useState(null);
    // bumped whenever cash actually moves on the server, so the Cash Drawer
    // re-reads its authoritative balance instead of showing a stale float
    const [cashVersion, setCashVersion] = useState(0);

    /* WHICH TILL THE LEDGER IS ANSWERING FOR.
       `station` is this desk's own idea of where you are sitting, and its ids
       ("b01", "b01t1") were invented in the browser long before the server had
       any — they are not the ledger's workspace ids and cannot be matched to
       them. The server picks the till from the x-workspace-id header, which the
       browser never sent; it got away with that only because it then fell back
       to "the branch's only workspace". So switching to Till 2 in the Cash
       Drawer renamed the header and nothing else: the balances, the counts and
       the close all stayed on the one workspace the server chose, and a close
       wrote your count onto that other drawer's balance.

       This asks the server what tills the branch actually has and names one on
       every subsequent call, and the till switcher moves THIS pointer rather
       than a local label. The server's tills are the only ones offered: the
       list is scoped to the branch this session is posted at, so a drawer the
       signed-in person is not authorized for never appears in the menu.

       The choice is remembered (wkey below) because losing it on reload put a
       teller back on Till 1 without a word — they had said where they were
       sitting and the desk quietly disagreed. It is a POINTER, not money: what
       is stored is which drawer to ask about, and every figure still comes from
       the server. A stored id that is no longer in the list (a till removed, or
       somebody moved to another branch) falls back to the first and says so
       rather than carrying a stale scope into a count.

       Keyed by the signed-in staff id, because a shared machine is the normal
       case at a counter: the next person to sign in gets their own last
       drawer rather than whoever used this browser before them. And
       deliberately outside the `cdos_`/`yorkfx_` prefixes that CDOS_PERSIST
       replicates to the tenant's saved state — which drawer somebody is
       standing at is a fact about this machine, not something head office
       should be told and certainly not something another terminal's copy
       should merge back over. */
    const wkey = (user) => 'cdesk.ledger.till.' + ((user && user.id) || 'anon');
    const [ledgerScope, setLedgerScope] = useState(null);
    const [ledgerSwitching, setLedgerSwitching] = useState(false);
    useEffect(() => {
      if (stage !== 'desktop' || !srvUser || !window.CDOS.Backend) {
        if (window.CDOS.Backend) window.CDOS.Backend.setWorkspace(null);
        setLedgerScope(null);
        return;
      }
      let cancelled = false;
      window.CDOS.Backend.loadWorkspaces()
        .then(result => {
          if (cancelled) return;
          const list = (result && result.workspaces) || [];
          let remembered = null;
          try { remembered = localStorage.getItem(wkey(srvUser)); } catch (e) {}
          const held = remembered ? list.find(w => w.workspaceId === remembered) : null;
          const active = held || list[0] || null;
          if (remembered && !held && list.length) {
            log('Till selection reset', `The ledger no longer offers ${remembered} at this branch — the desk is on ${active.tillId}.`);
          }
          window.CDOS.Backend.setWorkspace(active ? active.workspaceId : null);
          try {
            if (active) localStorage.setItem(wkey(srvUser), active.workspaceId); else localStorage.removeItem(wkey(srvUser));
          } catch (e) {}
          setLedgerScope({ workspaces: list, active, ambiguous: list.length > 1 });
        })
        .catch(error => {
          if (cancelled) return;
          window.CDOS.Backend.setWorkspace(null);
          setLedgerScope(null);
          // a plan without the ledger has no tills to report — that is the plan
          // working, not a fault, and does not belong in the audit trail
          if (error.code !== 'PLAN_NOT_ENTITLED') log('Ledger tills unavailable', error.message || 'Could not read this branch’s tills from the server');
        });
      return () => { cancelled = true; };
    }, [stage, srvUser]);

    /* MOVING TO ANOTHER DRAWER.

       The order here is the whole point. The server is asked first, naming the
       target workspace on that one request only; the desk's own pointer moves
       afterwards, in the same tick as the state that renames the screen. So
       there is no moment in which the header says one till and the requests
       carry another — which is exactly what used to happen, for as long as the
       teller stayed on the wrong screen, and is how a count saved after a
       switch landed on the till they had just left.

       If the server refuses, nothing on screen moves. A switch that was not
       agreed to is not a switch. */
    const selectLedgerTill = async (workspaceId) => {
      if (!window.CDOS.Backend || !ledgerScope || ledgerSwitching) return null;
      const target = (ledgerScope.workspaces || []).find(w => w.workspaceId === workspaceId);
      if (!target || (ledgerScope.active && ledgerScope.active.workspaceId === workspaceId)) return null;
      setLedgerSwitching(true);
      try {
        const resolved = await window.CDOS.Backend.selectWorkspace(workspaceId);
        window.CDOS.Backend.setWorkspace(resolved.workspaceId);
        try { localStorage.setItem(wkey(srvUser), resolved.workspaceId); } catch (e) {}
        const next = { ...target, session: resolved.session || null };
        setLedgerScope(scope => scope && ({
          ...scope,
          workspaces: (scope.workspaces || []).map(w => w.workspaceId === next.workspaceId ? next : w),
          active: next,
        }));
        // every screen that reads server money re-reads against the new till
        setCashVersion(v => v + 1);
        log('Till switched', `Ledger till ${resolved.tillId}${target.branchName ? ' · ' + target.branchName : ''}`);
        return resolved;
      } catch (error) {
        log('Till switch refused', error.message || 'The ledger would not move this session to that till.');
        throw error;
      } finally {
        setLedgerSwitching(false);
      }
    };
    // the id the header carries; screens that fetch server money key their
    // refetch on it so they re-read once the workspace is known
    const ledgerWorkspaceId = (ledgerScope && ledgerScope.active && ledgerScope.active.workspaceId) || null;

    /* A till balance moves for four reasons, and only one of them starts here:
         · the vault issues or takes back a float   → postTillMovement, below
         · a deal posts against the drawer          → the ledger moves it alone
         · a reversal unwinds one                   → likewise
         · the close writes the counted figure back → likewise
       The last three happen entirely on the server, so the local rail would sit
       at yesterday's figure while the ledger moved underneath it. Rather than
       recompute the same arithmetic in the browser and hope the two agree, this
       pulls the authoritative balances and writes them onto the active till.

       Only the currencies the ledger carries are overwritten — a drawer holding
       PHP keeps its PHP, which the server has no opinion about. */
    const syncTillFromServer = async () => {
      if (!srvUser || !window.CDOS.Backend || !station || !station.tillId) return;
      try {
        const result = await window.CDOS.Backend.loadTillBalances();
        const ledger = Object.fromEntries(
          Object.entries(result.balances || {}).map(([ccy2, value]) => [ccy2, Number(value)]));
        setBranches(list => list.map(b => b.id !== station.branchId ? b : {
          ...b,
          tills: (b.tills || []).map(t => t.id !== station.tillId ? t
            : { ...t, cash: { ...(t.cash || {}), ...ledger } }),
        }));
        setCashVersion(v => v + 1);
      } catch (error) {
        log('Till balance sync failed', error.message || 'Server till balances unavailable');
      }
    };

    /* The vault is the same story one box up. Every screen that shows a
       strong room — the Vault app, the Branch Network, the Move cash modal's
       "holds now" — reads branches[].vault, so mirroring the ledger onto that
       one store makes all of them right at once, rather than teaching each
       screen to fetch. Untracked branches are left exactly as they are: a
       desk that has not stated its opening position keeps its own figures
       until somebody does. */
    const [vaultTracked, setVaultTracked] = useState(false);
    /* The branch you are signed in at, as the LEDGER names it. The desk's own
       branch records were invented client-side long before the server had any
       ("b01", "b02"), so the two id spaces do not line up and cannot be joined
       by matching them. What is unambiguous is the branch this session is at:
       the ledger's answer is about that one, so that is the one it is written
       onto. Other branches keep their local figures until the desk's branch
       records carry their server ids — see the note in postTillMovement. */
    const [serverBranchId, setServerBranchId] = useState(null);
    const applyVaultResult = (result) => {
      if (!result) return null;
      setVaultTracked(!!result.tracked);
      setServerBranchId(result.branchId || null);
      const ledger = result.balances || {};
      if (Object.keys(ledger).length) {
        const numeric = Object.fromEntries(
          Object.entries(ledger).map(([ccy2, value]) => [ccy2, Number(value)]));
        /* REPLACE, never merge. Spreading the ledger's balances OVER the
           branch record's kept every currency the ledger had never heard of:
           a desk that recorded CAD, USD and EUR into its safe came back with
           INR, PHP, CNY and GBP still standing underneath, under a header
           reading "on the ledger". Six invented figures and three real ones,
           indistinguishable, on the screen that says what is in the safe.
           What the ledger returns is the whole of what the safe holds. */
        setBranches(list => list.map(b => b.id !== (station && station.branchId) ? b
          : { ...b, vault: numeric }));
      }
      return result;
    };
    const syncVaultFromServer = async () => {
      if (!srvUser || !window.CDOS.Backend) return null;
      try {
        return applyVaultResult(await window.CDOS.Backend.loadVault());
      } catch (error) {
        log('Vault sync failed', error.message || 'Server vault unavailable');
        return null;
      }
    };
    // both boxes, one pull — a float changes each of them
    const syncCashFromServer = async () => {
      await syncTillFromServer();
      await syncVaultFromServer();
    };
    useEffect(() => {
      if (stage !== 'desktop' || !srvUser || !window.CDOS.Backend) { setVaultTracked(false); return; }
      let cancelled = false;
      window.CDOS.Backend.loadVault()
        .then(result => { if (!cancelled) applyVaultResult(result); })
        .catch(() => {});
      return () => { cancelled = true; };
      // the workspace id joins the deps because the first paint can fetch before
      // the header is known; once it is, the vault is re-read for that till
    }, [stage, srvUser, station && station.branchId, ledgerWorkspaceId]);

    /* ===================== THE CASH RAIL, SERVER-FIRST =====================
       Money reaches a till exactly two ways — the vault issues it, or a deal
       posts against it — and there is one door for the first: this function.
       Every caller (the Vault's Assign flow, the Move cash modal, the Cash
       Drawer's own button) goes through it, so the server ledger and the local
       rail can never tell two different stories about the same drawer.

       On a server-backed desk the server moves first. If it refuses, the local
       rail is left untouched and the caller is told why — a movement that only
       happened in this browser is worse than one that did not happen at all. */
    /* `LEDGER_CCYS = ['CAD','USD','EUR','GBP']` stood here, and it was
       checked BEFORE the server was called — so a shop holding pesos was
       refused by its own screen, in words that blamed the ledger:
       "PHP is not carried by the server ledger yet". The ledger held no
       such opinion. A four-way enum on the route did, and the two stayed
       in step only because somebody maintained both by hand.

       Whether this desk deals in a currency is the ledger's answer now,
       and it arrives with the jurisdiction. `deskTrades` is true where
       nobody has restricted anything, which is the honest default — and
       where the desk HAS stated a set, the server's refusal names it. */
    const postTillMovement = async ({ kind, fromB, toB, tId, ccy, amt, fromLabel, toLabel, idempotencyKey }) => {
      if (!srvUser || !window.CDOS.Backend) return { ok: true };
      /* Asked, not assumed. The screen can say so early where the desk
         has named its currencies; where it has not, the request goes and
         the ledger answers. */
      if (!window.CDOS.deskTrades(ccy)) {
        return { ok: false, message: `This desk does not trade ${ccy}. Add it in Settings › Compliance & jurisdiction if it should.` };
      }
      try {
        if (kind === 'vault') {
          /* An armoured run names the receiving branch as the LEDGER knows it.
             This desk's branch records are its own invention and carry no
             server id, so the only run that can be addressed today is one
             leaving the branch this session is signed in at — and there is
             nowhere truthful to send it until branch records carry their
             ledger id. Refusing is the honest answer; moving the money in
             this browser alone is not. */
          return {
            ok: false,
            message: 'Vault runs between branches are on the ledger, but this desk’s branch records don’t carry their ledger ids yet, so the receiving vault can’t be named. Record it at the receiving branch for now.',
          };
        } else {
          // the ledger tracks ONE till — the one this session is signed in at
          if (!station || tId !== station.tillId || fromB !== station.branchId) {
            return { ok: false, message: 'The server ledger can only move cash for the till you are signed in at. Switch to that till first.' };
          }
          /* The opened form owns the key. Minting one here, from the
             clock, made a retry a second movement. */
          if (!idempotencyKey) {
            return { ok: false, message: 'This movement has no key. Close the form and open it again.' };
          }
          await window.CDOS.Backend.moveTillCash({
            idempotencyKey,
            direction: kind === 'issue' ? 'in' : 'out',
            currency: ccy,
            amount: Number(amt).toFixed(2),
            counterpartyType: 'vault',
            counterpartyRef: `${fromB}:vault`,
            reason: `${fromLabel} → ${toLabel}`,
          });
        }
        setCashVersion(v => v + 1);
        return { ok: true };
      } catch (error) {
        return { ok: false, message: error.message || 'The ledger server rejected this cash movement. Nothing moved.' };
      }
    };

    // vault → till: issue a multi-currency float on the rail (from the Vault's
    // Assign flow — owner/manager hands money to a drawer, all recorded).
    // Each currency is its own ledger movement, so a rejected one stops the run
    // rather than leaving the drawer half-floated on one side only.
    const issueToTill = async (tId, amounts, keys) => {
      const b = branches.find(x => x.id === station.branchId); if (!b) return { ok: false, message: 'No active branch.' };
      const t = (b.tills || []).find(x => x.id === tId); if (!t) return { ok: false, message: 'No such till at this branch.' };
      const fromLabel = b.code + ' · Vault', toLabel = b.code + ' · ' + t.name.replace(/\s+—.*/, '');
      let list = branches, mv = branchMoves; const parts = [];
      for (const ccy2 of Object.keys(amounts || {})) {
        const amt = +amounts[ccy2] || 0; if (amt <= 0) continue;
        const idempotencyKey = keys && keys[ccy2];
        if (!idempotencyKey) {
          return { ok: false, message: 'This float has no key. Close the form and open it again.' };
        }
        const posted = await postTillMovement({ kind: 'issue', fromB: b.id, tId, ccy: ccy2, amt, fromLabel, toLabel, idempotencyKey });
        if (!posted.ok) {
          // commit whatever already cleared the server, then report the stop
          if (parts.length) { setBranches(list); setBranchMoves(mv); log('Float issued', `${parts.join(' + ')} · ${fromLabel} → ${toLabel}`); }
          log('Float issue stopped', `${ccy2} · ${posted.message}`);
          return { ok: false, message: posted.message };
        }
        const r = _ST.applyMove(list, mv, { kind: 'issue', fromB: b.id, tId, ccy: ccy2, amt, fromLabel, toLabel }, me.name);
        list = r.branches; mv = r.moves; parts.push(`${amt.toLocaleString()} ${ccy2}`);
      }
      if (!parts.length) return { ok: false, message: 'Nothing to issue.' };
      setBranches(list); setBranchMoves(mv);
      log('Float issued', `${parts.join(' + ')} · ${fromLabel} → ${toLabel}`);
      await syncCashFromServer();
      return { ok: true };
    };
    // wholesale orders land in THIS branch's vault — other locations fill their
    // own sub-vaults by ordering; the main vault stays the network's cash root
    /* A wholesale delivery is money crossing the desk's outer boundary into
       the strong room — the one direction where nothing else on the ledger
       balances against it. It is recorded server-first like every other
       movement, so a delivery that the ledger refused never shows up as
       stock the desk does not have. */
    /* costHome: what the delivery cost in the shop's own currency, from the
       Vault's receive form. Without it the delivery took the vault's old
       average, or no cost at all, and the desk's cost was not what was paid. */
    const creditVault = async (ccy2, units, supplier, idempotencyKey, costHome) => {
      const b = branches.find(x => x.id === station.branchId);
      if (!b || !units) return { ok: false, message: 'Nothing to receive.' };
      if (srvUser && window.CDOS.Backend && vaultTracked) {
        if (!window.CDOS.deskTrades(ccy2)) {
          return { ok: false, message: `This desk does not trade ${ccy2}. Add it in Settings › Compliance & jurisdiction if it should.` };
        }
        try {
          if (!idempotencyKey) {
            return { ok: false, message: 'This delivery has no key. Close the form and open it again.' };
          }
          await window.CDOS.Backend.receiveVaultCash({
            idempotencyKey,
            direction: 'in',
            currency: ccy2,
            amount: Number(units).toFixed(2),
            counterpartyType: 'supplier',
            counterpartyRef: supplier || 'Wholesale order',
            reason: `Wholesale delivery into ${b.code} vault`,
            ...(Number(costHome) > 0 ? { costHome: Number(costHome).toFixed(2) } : {}),
          });
        } catch (error) {
          log('Order receipt failed', error.message || 'The ledger refused the delivery');
          return { ok: false, message: error.message || 'The ledger refused the delivery. Nothing was received.' };
        }
      } else {
        setBranches(list => list.map(x => x.id === b.id ? { ...x, vault: { ...(x.vault || {}), [ccy2]: (((x.vault || {})[ccy2]) || 0) + units } } : x));
      }
      setBranchMoves(list => [{ id: 'm' + Date.now(), ref: 'RC-' + String(TODAY).slice(2).replace(/-/g, '') + '-' + (list.filter(m => m.date === TODAY).length + 1).toString().padStart(2, '0'), kind: 'order', from: supplier || 'Wholesale order', to: b.code + ' · Vault', ccy: ccy2, amount: units, cadVal: +((ccy2 === 'CAD' ? units : units * (crossRate(ccy2, 'CAD') || 0))).toFixed(2), date: TODAY, by: me.name }, ...list]);
      await syncVaultFromServer();
      return { ok: true };
    };
    // stating what is in the safe, once, so the ledger can police it after that
    const openVaultPosition = async (balances) => {
      if (!srvUser || !window.CDOS.Backend) return { ok: false, message: 'Not signed in to a server desk.' };
      try {
        await window.CDOS.Backend.openVaultPosition(balances);
        await syncVaultFromServer();
        log('Vault opening position', Object.entries(balances).map(([c, v]) => `${v} ${c}`).join(' · '));
        return { ok: true };
      } catch (error) {
        return { ok: false, message: error.message || 'The ledger would not accept that opening position.' };
      }
    };
    const doOsMove = async (payload) => {
      const posted = await postTillMovement(payload);
      if (!posted.ok) {
        log('Cash movement blocked', posted.message);
        return posted;                       // the modal stays open and says why
      }
      const r = _ST.applyMove(branches, branchMoves, payload, me.name);
      setBranches(r.branches); setBranchMoves(r.moves);
      log(r.verb, r.detail);
      setMoveCash(null);
      // applyMove did the arithmetic; this replaces it with the server's answer,
      // so a box that had drifted comes back into line on the next movement
      // rather than carrying the drift forward forever
      await syncCashFromServer();
      return { ok: true };
    };
    useEffect(() => { try { localStorage.setItem('cdos_station_v1', JSON.stringify(station)); } catch (e) {} }, [station]);
    // ---- beneficiaries + corridors: shared so Clients nests beneficiaries under
    // each contact AND Transfers reads the same store (one source of truth) ----
    const _T = window.CDOS._transfers;
    const [beneficiaries, setBeneficiaries] = useState(() => { try { const r = localStorage.getItem(_T.BKEY); return r ? JSON.parse(r) : _T.defaultBeneficiaries(); } catch (e) { return _T.defaultBeneficiaries(); } });
    const [corridors, setCorridors] = useState(() => { try { const r = localStorage.getItem(_T.CKEY); return r ? JSON.parse(r) : _T.defaultCorridors(); } catch (e) { return _T.defaultCorridors(); } });
    useEffect(() => { try { localStorage.setItem(_T.BKEY, JSON.stringify(beneficiaries)); } catch (e) {} }, [beneficiaries]);
    useEffect(() => { try { localStorage.setItem(_T.CKEY, JSON.stringify(corridors)); } catch (e) {} }, [corridors]);
    // ---- cheques + fee schedule: shared so the Ledger's "Cheque Cashing" opens
    // the SAME capture/clearance system the Cheques desk uses (one source of truth) ----
    const _K = window.CDOS._cheques;
    /* A desk with a ledger starts with NOTHING here and waits for the
       register. The four seeded cheques below it are a demonstration, and
       a demonstration in this particular store is not harmless: the
       Cheques desk and the Dashboard both total "cash at risk" off it, so
       a real desk would open on $9,300 of exposure it does not have — the
       same shape of defect as the thirty-eight demo deals the Dashboard
       used to announce. See docs/CASH_OWNERSHIP_INVARIANTS.md. */
    const [cheques, setCheques] = useState(() => {
      let cached = null;
      try { const r = localStorage.getItem(_K.KKEY); cached = r ? JSON.parse(r) : null; } catch (e) {}
      if (!_K.ledger()) return cached || _K.defaultCheques();
      /* With a ledger, the only cache worth trusting is one that CAME from
         the ledger — `server: true` is stamped on every cheque read back
         from the register. Anything else in this store is either the
         demonstration set or cheques a browser cashed for itself before
         this was a server call, and rendering either would put exposure on
         screen that the book has never heard of. Empty until the register
         lands, and the register is re-read on every desktop mount. */
      return (cached || []).filter(c => c && c.server);
    });
    const [chequeSchedule, setChequeSchedule] = useState(() => { try { const r = localStorage.getItem(_K.SKEY); return r ? JSON.parse(r) : _K.defaultSchedule(); } catch (e) { return _K.defaultSchedule(); } });
    const [chequeCaptureSig, setChequeCaptureSig] = useState(0);
    /* The register, read from the book. What is kept in `cdos_cheques_v1`
       afterwards is a cache of it, the way `cdos_submissions_v1` caches
       the filed reports — so a desk that loses its ledger connection can
       still SEE what it is carrying, and can post nothing. */
    const refreshCheques = React.useCallback(async () => {
      const book = _K.ledger();
      if (!book) return;
      try {
        const answer = await book.loadCheques();
        setCheques((answer.cheques || []).map(c => _K.fromServer(c)));
      } catch (error) {
        log('Cheque register unavailable', error.message || 'The desk cannot read its cheques from the ledger');
      }
    }, []);
    useEffect(() => {
      if (stage !== 'desktop' || !srvUser) return;
      refreshCheques();
    }, [stage, srvUser, ledgerWorkspaceId, refreshCheques]);
    useEffect(() => { try { localStorage.setItem(_K.KKEY, JSON.stringify(cheques)); } catch (e) {} }, [cheques]);
    useEffect(() => { try { localStorage.setItem(_K.SKEY, JSON.stringify(chequeSchedule)); } catch (e) {} }, [chequeSchedule]);
    useEffect(() => { try { localStorage.setItem('cdos_settings', JSON.stringify(settings)); } catch (e) {} }, [settings]);
    useEffect(() => { try { localStorage.setItem('cdos_perms', JSON.stringify(perms)); } catch (e) {} }, [perms]);
    const [tickerCfg, setTicker] = useState(() => {
      const def = { speed: 'medium', direction: 'left', metric: 'cadPerUnit', showFlags: true, showChange: true, hidden: [] };
      try { const raw = localStorage.getItem('cdos_ticker'); return raw ? { ...def, ...JSON.parse(raw) } : def; } catch (e) { return def; }
    });
    useEffect(() => { try { localStorage.setItem('cdos_ticker', JSON.stringify(tickerCfg)); } catch (e) {} }, [tickerCfg]);
    const [audit, setAudit] = useState([
      { ts: '2026-06-18 15:02', user: 'A. Singh', action: 'Transaction posted', detail: 'LT-260618-010 · Remittance — $4,100.00' },
      { ts: '2026-06-18 13:25', user: 'A. Singh', action: 'Transaction tagged', detail: 'LT-260618-006 · flagged for follow-up' },
      { ts: '2026-06-18 13:20', user: 'M. Costa', action: 'Transaction posted', detail: 'LT-260618-006 · Currency Exchange — $9,200.00' },
      { ts: '2026-06-18 12:48', user: 'M. Costa', action: 'Transaction posted', detail: 'LT-260618-009 · Remittance — $4,300.00' },
      { ts: '2026-06-18 11:14', user: 'A. Singh', action: 'Transaction posted', detail: 'LT-260618-008 · Remittance — $4,200.00' },
      { ts: '2026-06-18 10:36', user: 'A. Singh', action: 'Transaction posted', detail: 'LT-260618-011 · Currency Exchange — $4,300.00' },
      { ts: '2026-06-18 10:12', user: 'M. Costa', action: 'Transaction posted', detail: 'LT-260618-002 · Remittance — $600.00' },
      { ts: '2026-06-18 09:48', user: 'R. Haddad', action: 'KYC updated', detail: 'Northbridge Imports · source of funds verified' },
      { ts: '2026-06-18 09:41', user: 'A. Singh', action: 'Transaction posted', detail: 'LT-260618-001 · Currency Exchange — $2,400.00' },
      { ts: '2026-06-18 09:12', user: 'J. Masri', action: 'Rates published', detail: 'Rate board pushed live to all branches' },
      { ts: '2026-06-18 09:05', user: 'J. Masri', action: 'Signed in', detail: 'J. Masri · Owner' },
      { ts: '2026-06-18 09:02', user: 'System', action: 'Day opened', detail: 'Drawer floats loaded' },
    ]);
    const [receipt, setReceipt] = useState(null);
    const [addContactOpen, setAddContactOpen] = useState(false);   // quick "add a verified contact" flow, launched from the edge-rail
    const [ledgerClient, setLedgerClient] = useState(null);
    const [searchOpen, setSearchOpen] = useState(false);          // the tools bar's Search
    const [ledgerSearch, setLedgerSearch] = useState(null);       // {q, n}: words the search hands to the Ledger
    useEffect(() => {
      const h = (e) => { if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && String(e.key).toLowerCase() === 'k') { e.preventDefault(); setSearchOpen(o => !o); } };
      document.addEventListener('keydown', h);
      return () => document.removeEventListener('keydown', h);
    }, []);
    const [newDealSignal, setNewDealSignal] = useState(null);   // {n} — request the Ledger to open a fresh New-Transaction modal
    const [reportOpen, setReportOpen] = useState(null);   // {id, n} — open the Reports app focused on a specific report
    const openReport = (id) => { openApp('reports'); setReportOpen({ id, n: Date.now() }); };
    const [txToOpen, setTxToOpen] = useState(null);   // {id, n} — opens a record's detail in the Ledger
    const [ledgerView, setLedgerView] = useState(null);   // {view, n} — opens the Ledger pre-filtered (alerts jump)
    const [clientToOpen, setClientToOpen] = useState(null);   // {name, n} — opens the Clients app to a profile
    const [settingsJump, setSettingsJump] = useState(null);   // {t, n} — opens Settings to a specific section
    const [ledgerFocus, setLedgerFocus] = useState(null);   // {refs, label, n} — focus the Ledger on a specific set of records
    const [ledgerParams, setLedgerParams] = useState({});   // per-instance ledger window params: { [winId]: { client } }
    const [complianceFiling, setComplianceFiling] = useState(null);   // {report, n} — open the LCTR worksheet for a specific report

    // ---- live rate book (Rate Board → Ledger) + lock-to-freeze ----
    const [liveBook, setLiveBook] = useState(publishedBook);
    const [lockedBook, setLockedBook] = useState(() => { try { const r = localStorage.getItem('cdos_locked_book'); return r ? JSON.parse(r) : null; } catch (e) { return null; } });
    const [rateVersion, setRateVersion] = useState(0);
    const lockedBookRef = useRef(lockedBook);
    useEffect(() => { lockedBookRef.current = lockedBook; }, [lockedBook]);

    // ---- day state (Day Close finalises the book) ----
    const [day, setDay] = useState(() => { try { const r = localStorage.getItem('cdos_day'); return r ? JSON.parse(r) : { closed: false, closedAt: null, closedBy: null, summary: null, num: 1 }; } catch (e) { return { closed: false, closedAt: null, closedBy: null, summary: null, num: 1 }; } });
    useEffect(() => { try { localStorage.setItem('cdos_day', JSON.stringify(day)); } catch (e) {} }, [day]);
    /* The day IS the server's till session on a server-backed desk. No open
       session means the book is shut — the ledger will refuse to post anyway,
       so the desk must show that rather than let a teller start a deal that
       cannot land. The till is opened deliberately, in the Cash Drawer; this
       only reads what the server says. */
    const syncDayFromSession = (session) => {
      if (!session) { setDay(current => ({ ...current, closed: true })); return; }
      setDay(current => ({
        ...current,
        num: session.sessionNumber,
        closed: session.status === 'closed',
        closedAt: session.closedAt,
        closedBy: session.closedBy,
      }));
    };
    const syncDayRef = useRef(syncDayFromSession);
    syncDayRef.current = syncDayFromSession;
    // the close writes the counted figures back as the till's balances, so the
    // local rail has to be re-read from the server or it keeps the pre-count
    // numbers and every screen outside the drawer disagrees with the drawer
    const onTillSession = (session) => {
      syncDayFromSession(session);
      if (session && session.status === 'closed') syncTillFromServer();
    };
    useEffect(() => {
      if (stage !== 'desktop' || !srvUser || !station || !station.tillId || !window.CDOS.Backend) return;
      let active = true;
      window.CDOS.Backend.loadTillSession()
        .then(result => { if (active) syncDayRef.current((result && result.session) || null); })
        .catch(error => {
          if (active && error.code !== 'AUTHORIZATION_DENIED') log('Till session sync failed', error.message || 'Server till session unavailable');
        });
      return () => { active = false; };
    }, [stage, srvUser, station && station.tillId, ledgerWorkspaceId]);

    // customizable dock: order + hidden + edit (jiggle) mode
    const [appOrder, setAppOrder] = useState(() => { try { const s = JSON.parse(localStorage.getItem('cdos_app_order')); if (Array.isArray(s)) return s; } catch (e) {} return APP_ORDER.slice(); });
    const [hiddenApps, setHiddenApps] = useState(() => { try { const s = JSON.parse(localStorage.getItem('cdos_app_hidden')); if (Array.isArray(s)) return s; } catch (e) {} return []; });
    const [removingApps, setRemovingApps] = useState([]);
    const [editApps, setEditApps] = useState(false);
    const [chromeCollapsed, setChromeCollapsed] = useState(false);   // click the CurrencyDesk logo to hide the tenant + app rows for more desktop room
    const [phoneMore, setPhoneMore] = useState(false);
    const [dragApp, setDragApp] = useState(null);
    const appbarRef = useRef(null);
    const orderedRef = useRef([]);
    const dragRef = useRef(null);
    const autoScroll = useRef(0);
    const autoRunning = useRef(false);
    const pointerX = useRef(0);
    useEffect(() => { try { localStorage.setItem('cdos_app_order', JSON.stringify(appOrder)); } catch (e) {} }, [appOrder]);
    useEffect(() => { try { localStorage.setItem('cdos_app_hidden', JSON.stringify(hiddenApps)); } catch (e) {} }, [hiddenApps]);

    const [wins, setWins] = useState(window.CDOS._bootWins || []);
    // per-window navigation registry: winId -> { canBack, back } so the window
    // title bar can render a Back control next to the traffic lights.
    const [winNav, setWinNav] = useState({});
    const registerWinNav = useCallback((winId, state) => {
      setWinNav(n => {
        if (state === null) { if (!(winId in n)) return n; const c = { ...n }; delete c[winId]; return c; }
        const cur = n[winId];
        if (cur && cur.canBack === state.canBack && cur.back === state.back) return n;
        return { ...n, [winId]: state };
      });
    }, []);
    /* When the browser changes size every open window follows the desk.
       A full-size window stays full size and a tiled one keeps its corner or
       half. A window that was wholly on the desk stays wholly on it. One the
       user had parked over an edge stays parked, with its bar in reach. */
    const lastDesk = useRef(null);
    useEffect(() => {
      lastDesk.current = deskSize();
      const onResize = () => {
        const was = lastDesk.current || deskSize();
        const { dw, dh } = deskSize();
        lastDesk.current = { dw, dh };
        setWins(ws => ws.map(w => {
          if (w.max) return (w.w === dw && w.h === dh && w.x === 0 && w.y === 0) ? w : { ...w, w: dw, h: dh, x: 0, y: 0 };
          const tiled = w.snap ? snapRect(w.snap) : null;
          if (tiled) return (tiled.x === w.x && tiled.y === w.y && tiled.w === w.w && tiled.h === w.h) ? w : { ...w, ...tiled };
          const W = Math.max(WIN_MIN_W, Math.min(w.w, dw - 2 * WIN_EDGE));
          const H = Math.max(WIN_MIN_H, Math.min(w.h, dh - 2 * WIN_EDGE));
          const inside = w.x >= 0 && w.y >= 0 && w.x + w.w <= was.dw && w.y + w.h <= was.dh;
          const b = inside
            ? { x: Math.max(0, Math.min(w.x, dw - W)), y: Math.max(0, Math.min(w.y, dh - H)), w: W, h: H }
            : reachBox({ x: w.x, y: w.y, w: W, h: H });
          return (b.w === w.w && b.h === w.h && b.x === w.x && b.y === w.y) ? w : { ...w, ...b };
        }));
      };
      window.addEventListener('resize', onResize);
      return () => window.removeEventListener('resize', onResize);
    }, []);
    const zTop = useRef(10);
    const [clock, setClock] = useState(() => new Date());
    const [locked, setLocked] = useState(() => { try { return localStorage.getItem('yorkfx_rates_locked') === '1'; } catch (e) { return false; } });
    const [opMenu, setOpMenu] = useState(false);
    /* B · session lock (PIN unlock). The lock is kept under the name of
       the person who set it, so a reload comes back locked and nobody
       else inherits it. Sign out and a switch to another person clear it.
       It sits in sessionStorage beside the sign-in marker: localStorage
       keys named cdos_ are saved to the shop's state on the server and
       handed to every other computer, and a lock belongs to this one. */
    const [deskLock, setDeskLock] = useState(() => { try { return sessionStorage.getItem('cdos_desk_locked') || ''; } catch (e) { return ''; } });
    /* The lock is also the server's (CD-319): Lock desk marks the session,
       and until this person's right PIN the server refuses its work. The
       PIN check clears that mark, so unlocking needs no second call here.
       Without a server (a preview) the screen still locks. */
    const setDeskLocked = (on) => {
      const who = on ? me.name : '';
      setDeskLock(who);
      try { if (who) sessionStorage.setItem('cdos_desk_locked', who); else sessionStorage.removeItem('cdos_desk_locked'); } catch (e) {}
      if (on && srvUserRef.current) fetch('/api/desk/lock', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
    };
    const deskLocked = !!deskLock && deskLock === me.name;
    const [handover, setHandover] = useState(false);        // C · operator handover
    const opMenuRef = useRef(null);
    useEffect(() => {
      if (!opMenu) return;
      const h = (e) => { if (opMenuRef.current && !opMenuRef.current.contains(e.target)) setOpMenu(false); };
      document.addEventListener('mousedown', h);
      return () => document.removeEventListener('mousedown', h);
    }, [opMenu]);
    const [bellMenu, setBellMenu] = useState(!!window.CDOS._bootBell);
    const bellRef = useRef(null);
    useEffect(() => {
      if (!bellMenu) return;
      const h = (e) => { if (bellRef.current && !bellRef.current.contains(e.target) && !overDeal(e.target)) setBellMenu(false); };
      document.addEventListener('mousedown', h);
      return () => document.removeEventListener('mousedown', h);
    }, [bellMenu]);
    /* What has been put off on Home or in the Today tray. Kept for this
       tab under the person and the desk's date, so it is per computer, it
       is not part of the shop's saved state, and the next day or the next
       person starts with everything showing. 0 means the rest of the day;
       a time means back then. */
    const homeDay = window.CDOS.deskDay(clock, settings.timezone || 'America/Toronto');
    const readHomeSkips = () => {
      try {
        const v = JSON.parse(sessionStorage.getItem('cdos_home_skipped') || 'null');
        if (!v || v.who !== me.name || v.day !== homeDay || !v.ids) return {};
        if (Array.isArray(v.ids)) { const o = {}; v.ids.forEach(id => { o[id] = 0; }); return o; }
        return typeof v.ids === 'object' ? v.ids : {};
      } catch (e) { return {}; }
    };
    const [homeSkips, setHomeSkipsState] = useState(readHomeSkips);
    useEffect(() => { setHomeSkipsState(readHomeSkips()); }, [me.name, homeDay]);
    const saveHomeSkips = (ids) => {
      setHomeSkipsState(ids);
      try { if (Object.keys(ids).length) sessionStorage.setItem('cdos_home_skipped', JSON.stringify({ who: me.name, day: homeDay, ids })); else sessionStorage.removeItem('cdos_home_skipped'); } catch (e) {}
    };
    const homeSkipped = (c) => !c.keep && Object.prototype.hasOwnProperty.call(homeSkips, c.id) && (homeSkips[c.id] === 0 || homeSkips[c.id] > clock.getTime());
    const skipHome = (ids, hours) => { const o = { ...homeSkips }; ids.forEach(id => { o[id] = hours ? clock.getTime() + hours * 3600000 : 0; }); saveHomeSkips(o); };
    const homeBackAt = (c) => homeSkips[c.id] ? 'Back at ' + window.CDOS.deskTime(new Date(homeSkips[c.id]), settings.timeFormat, settings.timezone || 'America/Toronto') : 'Back tomorrow morning';
    /* The CurrencyDesk mark is a button, as the design file draws it: the
       wordmark shows for a few seconds, folds into the mark, and a click
       opens it back up with the desk menu (Home, the App Store, More
       room). Closing the menu folds it again. */
    /* New deal is a pop-up over the desk, and a started deal that is left
       goes on hold: its form stays as it stands, out of sight, until it
       is picked up. Each entry is one mounted form. Held deals live in
       this tab only: they are not on the server yet (CD-317), so a reload
       or a sign-out drops them, and sign-out says so first. */
    const [dealPops, setDealPops] = useState([]);
    const [tillTab, setTillTab] = useState(null);   // {tab, n}: the tools bar asks the Cash Drawer for a tab
    const [dropAsk, setDropAsk] = useState(false);
    const [deskMenu, setDeskMenu] = useState(false);
    const [deskDrop, setDeskDrop] = useState(null);
    useEffect(() => { if (!deskMenu) setDeskDrop(null); }, [deskMenu]);
    const [brandFolded, setBrandFolded] = useState(false);
    const brandRef = useRef(null);
    /* Desk layout: where the dock sits, how long the rate ticker runs, how
       big the words are, whether the logo folds and whether the till shows
       beside the clock. Kept for each person in their own profile inside
       the shop's settings (settings.staff[name].desk), so it follows them
       to any till and two people on one computer each get their own. More
       room is not kept: it lasts until the desk is left. */
    const lay = window.CDOS.deskLayoutOf(settings, me.name);
    const setLay = (k, v) => setSettings(s0 => { const st = s0.staff || {}; const mine = st[me.name] || {}; return { ...s0, staff: { ...st, [me.name]: { ...mine, desk: { ...(mine.desk || {}), [k]: v } } } }; });
    useEffect(() => {
      if (stage !== 'desktop' || deskMenu || !lay.fold) { setBrandFolded(false); return; }
      const t = setTimeout(() => setBrandFolded(true), 4200);
      return () => clearTimeout(t);
    }, [stage, deskMenu, lay.fold]);
    /* A dock down the left hangs beside the desktop, so it needs to know
       where the desktop starts; and every open window follows the desk
       when the desk changes shape. */
    useEffect(() => {
      const os = document.getElementById('os'), d = document.getElementById('desktop');
      if (os && d) os.style.setProperty('--desk-top', d.offsetTop + 'px');
    });
    const layFirst = useRef(true);
    useEffect(() => {
      /* Not on the first paint: nothing has changed shape yet. */
      if (layFirst.current) { layFirst.current = false; return undefined; }
      const t = setTimeout(() => { try { window.dispatchEvent(new Event('resize')); } catch (e) {} }, 60);
      return () => clearTimeout(t);
    }, [lay.dock, lay.tick, lay.text, chromeCollapsed]);
    useEffect(() => {
      if (!deskMenu) return;
      const h = (e) => { if (brandRef.current && !brandRef.current.contains(e.target)) setDeskMenu(false); };
      const k = (e) => { if (e.key === 'Escape') setDeskMenu(false); };
      document.addEventListener('mousedown', h); document.addEventListener('keydown', k);
      return () => { document.removeEventListener('mousedown', h); document.removeEventListener('keydown', k); };
    }, [deskMenu]);
    /* What Home reads from the server beyond the shell's own state: the
       ledger's position (for cash running low), the board and its
       publish time, and when the market was last pulled. Read on the
       desktop, again every five minutes. A read that fails leaves its
       card out; it never guesses. */
    const [homeFeeds, setHomeFeeds] = useState({});
    useEffect(() => {
      if (stage !== 'desktop' || !srvUser) return undefined;
      let stop = false;
      const get = (u) => fetch(u, { credentials: 'same-origin' }).then(r => r.ok ? r.json() : null).catch(() => null);
      const pull = async () => {
        const [pos, rates, market] = await Promise.all([get('/api/ledger/position'), get('/api/rates'), get('/api/rates/market')]);
        if (stop) return;
        const read = window.CDOS.ratesReadPosition;
        setHomeFeeds({
          position: pos && read ? read(pos) : null,
          board: rates && rates.board ? { publishedAt: rates.board.publishedAt } : null,
          autoPublish: !!(rates && rates.autoPublish),
          marketAt: market && market.fetchedAt ? market.fetchedAt : null,
          provider: market && market.provider ? market.provider : null,
        });
      };
      pull();
      const t = setInterval(pull, 300000);
      return () => { stop = true; clearInterval(t); };
    }, [stage, srvUser]);
    const peekTimer = useRef(null);
    useEffect(() => () => clearTimeout(peekTimer.current), []);
    const [acctMenu, setAcctMenu] = useState(false);
    const acctRef = useRef(null);
    useEffect(() => {
      if (!acctMenu) return;
      const h = (e) => { if (e.target && e.target.closest && e.target.closest('.mb-acct-wrap')) return; if (overDeal(e.target)) return; setAcctMenu(false); };
      document.addEventListener('mousedown', h);
      return () => document.removeEventListener('mousedown', h);
    }, [acctMenu]);
    const inits = (nm) => nm.split(/[ .]+/).filter(Boolean).map(x => x[0]).join('').slice(0, 2).toUpperCase();

    const log = (action, detail) => { setAudit(a => [{ ts: new Date().toLocaleString('en-CA', { hour12: false }).replace(',', ''), user: me.name, action, detail }, ...a].slice(0, 300)); try { window.CDOS.auditFx && window.CDOS.auditFx.fire(); } catch (e) {} };
    const can = (k) => me.role === 'Owner' ? true : !!perms.Teller[k];
    const SRV2OS = { administrator: 'Owner', branch_manager: 'Manager', supervisor: 'Senior teller', compliance_officer: 'Manager', teller: 'Cashier', auditor: 'Trainee' };
    // The role on screen is the role on the session. Owner = all access.
    const [meApps, setMeApps] = useState(null);   // null = all apps; array = allowlist for the signed-in employee
    const [pinGate, setPinGate] = useState(null);   // { title, sub, name, onOk } when a PIN is being asked
    /* The bridge must know the role before hydrate, because the first
       save can run inside it. A missing bridge is a boot failure. */
    const markPersistRole = (role) => {
      if (!window.CDOS_PERSIST || !window.CDOS_PERSIST.setOwner) throw new Error('desk save bridge is not loaded');
      window.CDOS_PERSIST.setOwner(role === 'Owner');
    };
    const applyRole = (s) => {
      markPersistRole(s.role);
      setMe({ name: s.name, role: s.role });
      if (s.role === 'Owner') { setMeApps(null); }
      else { const caps = s.caps || ROLE_CAPS[s.role] || {}; setPerms(p => ({ ...p, Teller: { ...caps } })); setMeApps(Array.isArray(s.apps) ? s.apps : null); }
      // scope guard: switching to a non-owner whose assignments don't include the
      // current station snaps the station to their home branch / default till (R2/R3)
      if (s.role !== 'Owner' && Array.isArray(s.branches)) {
        setStation(st => {
          if (s.branches.includes(st.branchId)) return st;
          const b = branches.find(x => s.branches.includes(x.id) && x.status === 'open') || branches.find(x => s.branches.includes(x.id));
          if (!b) return st;
          const t = (b.tills || []).find(x => x.teller === s.name && x.status !== 'closed') || (b.tills || []).find(x => x.status !== 'closed') || (b.tills || [])[0];
          return { branchId: b.id, tillId: t && t.id };
        });
      }
      log('Signed in as', `${s.name} · ${s.role}`);
    };
    /* ---- transaction PIN gates (rules set in Settings › Employees) ----
       PINs are checked by the server only. There is no local fallback. */
    const reqPin = (nm) => { const e = (settings.employees || []).find(x => x.name === nm); return e ? e.requirePin !== false : true; };
    const askPin = (opts) => setPinGate(opts);
    /* The menu used to call applyRole and stop. The cookie, and therefore
       every deal, stayed with whoever had signed in. Switching now asks
       the server to revoke that session and open one for this person.
       There is no path that skips the PIN: a local "0000" is not a session. */
    const finishSwitch = async (switched, arrival) => {
      let res;
      try {
        res = await fetch('/api/auth/me', { credentials: 'same-origin' });
      } catch (e) {
        log('Account switch failed', 'The desk could not be reached after the switch.');
        setStage('lock');
        return;
      }
      if (!res.ok) {
        log('Account switch failed', 'The session did not come back as the person who just took the desk.');
        setStage('lock');
        return;
      }
      let data;
      try { data = await res.json(); }
      catch (e) {
        log('Account switch failed', 'The desk did not say who is signed in.');
        setStage('lock');
        return;
      }
      const u = data && data.user;
      if (!u || !u.id) {
        log('Account switch failed', 'The desk did not name who is signed in.');
        setStage('lock');
        return;
      }
      const how = arrival === 'handover' ? 'handover' : 'switch';
      setTourArrival(how);
      srvUserRef.current = u;
      setSrvUser(u);
      setUser(u.id);
      const pickTill = !!(switched && switched.pickTill);
      if (window.CDOS.Backend) {
        try {
          if (pickTill) window.CDOS.Backend.setWorkspace(null);
          else if (switched && switched.workspaceId) window.CDOS.Backend.setWorkspace(switched.workspaceId);
          const tills = await window.CDOS.Backend.loadWorkspaces();
          const list = (tills && tills.workspaces) || [];
          const wanted = !pickTill && switched && switched.workspaceId;
          const active = wanted ? (list.find(w => w.workspaceId === switched.workspaceId) || null) : (list[0] || null);
          if (!pickTill && active) {
            window.CDOS.Backend.setWorkspace(active.workspaceId);
            await window.CDOS.Backend.loadTillSession();
          }
        } catch (e) {
          log('Ledger tills unavailable', (e && e.message) || 'Could not read this branch’s tills after the switch.');
        }
      }
      const local = (settings.employees || []).find(e => e.code === u.id);
      applyRole({
        name: u.name || (local && local.name) || u.id,
        role: SRV2OS[u.role] || 'Cashier',
        apps: local && Array.isArray(local.apps) ? local.apps : null,
      });
      if (pickTill) { setStage('station'); return; }
      setCashVersion(v => v + 1);
    };
    /* Switching and handing over start with the person at the desk
       proving who they are: their own PIN, then the list of people, then
       the next person's PIN. The list is not shown to someone who only
       walked up to an open desk. The lock screen is the one way in that
       skips this step, because the person who locked it is not there. */
    const [peopleOk, setPeopleOk] = useState(false);
    useEffect(() => { if (!acctMenu) setPeopleOk(false); }, [acctMenu, me.name]);
    /* Locations (the owner) or Tills at this branch (everyone else), from
       the logo and the shop name in the tenant bar. */
    const [placesOpen, setPlacesOpen] = useState(false);
    const [placeAsk, setPlaceAsk] = useState(null);
    const tillsOpenRef = useRef(null);
    const openPlaces = () => {
      if (stage === 'signup-welcome') return;
      if (me.role === 'Owner') { setPlacesOpen(o => !o); return; }
      tillsOpenRef.current && tillsOpenRef.current();
    };
    const proveMe = (then) => askPin({ title: 'Confirm it’s you', sub: 'Step 1 of 2 · your PIN', name: me.name, onOk: then });
    const switchTo = (s) => {
      setAcctMenu(false);
      if (s.name === me.name) return;
      askPin({
        title: 'Switch account',
        sub: 'Step 2 of 2 · enter ' + s.name + '’s PIN',
        name: s.name,
        staffId: s.code,
        purpose: 'switch',
        onOk: (switched) => { finishSwitch(switched, 'switch'); },
      });
    };
    const tillGate = (fn) => { const need = settings.pinOnTill !== false && reqPin(me.name); if (need) askPin({ title: 'Confirm it’s you', sub: 'Enter your PIN to take this drawer', name: me.name, onOk: fn }); else fn(); };

    /* Routing per §04 of the Branch & Access Model spec — a pure function of
       role + assignments. Owner → full picker. One branch + a posted till →
       straight to the desktop (the single-shop base case, rule R10). One
       branch, no till → till pick. Multiple → filtered picker. None → stop. */
    useEffect(() => { stageRef.current = stage; }, [stage]);
    useEffect(() => { settingsRef.current = settings; }, [settings]);
    const signupHomeRef = useRef(null);
    const meRef = useRef(me);
    useEffect(() => { meRef.current = me; }, [me]);

    const routeAfterAuth = (rec) => {
      if (!rec) { setStage('lock'); return; }
      applyRole(rec);
      const isOwner = rec.role === 'Owner' || rec.branches === '*';
      const allowed = isOwner ? branches : branches.filter(b => Array.isArray(rec.branches) && rec.branches.includes(b.id));
      if (!allowed.length) { setStage('noassign'); return; }
      if (!isOwner && allowed.length === 1) {
        const b = allowed[0];
        const mine = b.status === 'open' && (b.tills || []).find(t => t.teller === rec.name && t.status !== 'closed');
        if (mine) { setStation({ branchId: b.id, tillId: mine.id }); enterDesktop(); return; }
      }
      setStage('station');
    };

    useEffect(() => { const t = setInterval(() => { setClock(new Date()); }, 1000); return () => clearInterval(t); }, []);

    /* A label, not a permission. It lives on document.body so the lock,
       the station picker, and the desktop all show it. A password
       sign-in, a sign-out, and a 401 take it down. It takes its own space:
       --cdos-banner moves #os and #lock down by its height, which a
       ResizeObserver keeps true when the words wrap to two lines. */
    useEffect(() => { setBannerHidden(bannerHiddenNow()); }, [stage]);
    useEffect(() => {
      const id = 'cdos-staging-banner'; const onDoor = () => setStagingDoor(true); document.addEventListener('cdos-staging-door', onDoor);
      if (!(stagingOn || (stagingDoor && stage === 'lock'))) {
        const gone = document.getElementById(id);
        if (gone) gone.remove();
        document.documentElement.style.removeProperty('--cdos-banner');
        return () => document.removeEventListener('cdos-staging-door', onDoor);
      }
      let node = document.getElementById(id);
      if (!node) {
        node = document.createElement('div');
        node.id = id;
        node.setAttribute('role', 'status');
        node.innerHTML = '<div class="cdos-staging-row"><span data-staging-words>Staging. Demo data only. Never enter a real customer.</span>'
          + '<button type="button" class="cdos-staging-x" aria-label="Hide staging notice"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 3l10 10M13 3L3 13"/></svg></button></div>';
        node.toggleAttribute('data-hidden', bannerHidden);
        document.body.appendChild(node);
      }
      node.toggleAttribute('data-hidden', bannerHidden);
      node.querySelector('.cdos-staging-x').onclick = () => { window.CDOS.stagingBanner.hide(bannerStore(), Date.now()); setBannerHidden(true); };
      const fit = () => document.documentElement.style.setProperty('--cdos-banner', bannerHidden ? '0px' : node.offsetHeight + 'px');
      fit();
      const watch = window.ResizeObserver ? new ResizeObserver(fit) : null;
      if (watch) watch.observe(node);
      return () => { if (watch) watch.disconnect(); document.removeEventListener('cdos-staging-door', onDoor); };
    }, [stagingOn, stagingDoor, stage, bannerHidden]);

    /* The desk is only signed in if the SERVER says so. Without this the shell
       restores from saved state and looks signed in while the session cookie is
       long gone — so the header greets you by name and then every app that asks
       the server is refused. The embedded Rate Board hit exactly that and put a
       second sign-in box inside the desk.

       So: ask the server on boot, whenever the tab comes back, and when an app
       reports it was refused. If there is no session, go back to the lock
       screen — one door, one sign-in. A network failure is not an answer and
       must not lock anyone out of a desk they are working at. */
    useEffect(() => {
      let alive = true;
      const relock = () => {
        if (!alive) return;
        setStagingOn(false);
        setStage(cur => (cur === 'lock' || cur === 'signup' || cur === 'verify' ? cur : 'lock'));
      };
      /* The server says this session is locked: a reload, or another tab
         that locked it. Show the lock screen, not the desk. */
      const adoptLock = (name) => {
        if (!alive || !name) return;
        setDeskLock(name);
        try { sessionStorage.setItem('cdos_desk_locked', name); } catch (e) {}
      };
      const check = () => {
        if (typeof fetch !== 'function') return;
        fetch('/api/auth/me', { credentials: 'same-origin' })
          .then(r => {
            if (r.status === 401) { relock(); return null; }
            if (!r.ok) return null;
            return r.json();
          })
          .then(d => {
            if (!alive || !d || !d.user || !d.user.id) return;
            setStagingOn(d.staging === true);
            /* The header has to name whoever the cookie is now. A switch,
               or a change of role, does not reload the desk. The open Fee
               schedule follows that role, so a cashier sees the lock and
               the read-only figures, with no inputs. */
            if (stageRef.current !== 'desktop') return;
            const u = d.user;
            if (d.deskLocked === true) adoptLock(u.name || u.id);
            const role = SRV2OS[u.role] || 'Cashier';
            const name = u.name || u.id;
            const cur = meRef.current;
            if (cur && cur.name === name && cur.role === role) return;
            srvUserRef.current = u;
            setSrvUser(u);
            setUser(u.id);
            setMe({ name, role });
            /* The save bridge follows the same role, so an owner's save
               keeps the role presets and a teller's leaves them out. */
            markPersistRole(role);
          })
          .catch(() => {});   // offline: leave the desk alone
      };

      /* PICK UP A SESSION THAT ALREADY EXISTS.
         Finishing setup signs the new owner in — the server sets the cookie
         as part of opening the desk. Without this the OS still opened on its
         own sign-in screen, so the very last thing that happened to somebody
         who had just typed a password was being asked for it again, for an
         account thirty seconds old. That is where the loop was breaking.

         Only ever on the way IN. The relock check above still owns going the
         other way, so an expired session drops to the lock screen exactly as
         before, and a desk left open does not resume itself. */
      const resume = () => {
        if (typeof fetch !== 'function') return;
        fetch('/api/auth/me', { credentials: 'same-origin' })
          .then(r => (r.ok ? r.json() : null))
          .then(async (d) => {
            if (!alive || !d || !d.user) return;
            setStagingOn(d.staging === true);
            /* Never yank somebody out of a screen they are mid-way through.
               Read the live stage rather than the one this effect closed over
               on mount — by the time the request comes back they may have
               started signing in by hand. */
            if (stageRef.current !== 'lock') return;
            const u = d.user;
            if (u.mustChangePassword) return;   // that has its own screen, and a password we do not have
            const known = ((settingsRef.current || {}).employees || []).find(e => e.code === u.id || e.name === u.id);
            const rec = known || { id: 'e_' + Date.now(), code: u.id, name: u.name || u.id, role: SRV2OS[u.role] || 'Cashier', active: true, branches: [], home: null, _adopted: true };
            if (!known) setSettings(s => ({ ...s, employees: [...(s.employees || []), { ...rec, _adopted: undefined }] }));
            /* The plan is the owner's field. Copying it for anyone else is a settings write. */
            if (u.plan && rec.role === 'Owner') setSettings(s => ({ ...s, billingPlan: u.plan }));
            markPersistRole(rec.role);
            srvUserRef.current = u; setSrvUser(u);
            setUser(rec.code || rec.name); setAuthRec(rec);
            await hydrateTenant();
            const welcome = window.CDOS.signupHomeFromSession && await window.CDOS.signupHomeFromSession(u);
            if (welcome) { signupHomeRef.current = welcome; applyRole(rec); setWins([]); setStage('signup-welcome'); return; }
            if (d.deskLocked === true) adoptLock(rec.name);
            routeAfterAuth(rec);
          })
          .catch(() => {});
      };
      resume();
      const onFocus = () => { if (document.visibilityState === 'visible') check(); };
      const onMessage = (e) => {
        if (e.origin !== window.location.origin) return;
        if (e.data && e.data.type === 'cdos:session-expired') relock();
      };
      check();
      document.addEventListener('visibilitychange', onFocus);
      window.addEventListener('message', onMessage);
      return () => {
        alive = false;
        document.removeEventListener('visibilitychange', onFocus);
        window.removeEventListener('message', onMessage);
      };
    }, []);

    // react to the staff Rate Board republishing (storage events fire from the
    // embedded board iframe) and to an external lock toggle
    useEffect(() => {
      const sync = () => {
        const nb = publishedBook();
        setLiveBook(prev => bookSig(prev) === bookSig(nb) ? prev : nb);
        try {
          const ext = localStorage.getItem('yorkfx_rates_locked') === '1';
          setLocked(cur => {
            if (ext && !cur && !lockedBookRef.current) { const s = publishedBook(); setLockedBook(s); try { localStorage.setItem('cdos_locked_book', JSON.stringify(s)); } catch (e) {} }
            return ext;
          });
        } catch (e) {}
      };
      const onStorage = (e) => { if (!e || !e.key || /yorkfx_rates/.test(e.key)) sync(); };
      window.addEventListener('storage', onStorage);
      const t = setInterval(sync, 3000);
      return () => { window.removeEventListener('storage', onStorage); clearInterval(t); };
    }, []);

    // the active book is the live board, or the frozen snapshot while locked.
    // Push it into the rate engine so crossRate()/perCadLive() reflect it, and
    // bump rateVersion so any open New-Transaction modal re-prices.
    const activeBook = (locked && lockedBook) ? lockedBook : liveBook;
    const activeSig = bookSig(activeBook);
    useEffect(() => { applyBook(activeBook); setRateVersion(v => v + 1); }, [activeSig]);

    // Sealed compliance filings — owned here so the menu-bar badge reflects a seal
    // the instant it happens (Compliance seals through setSubs; both persist the key).
    const [subs, setSubs] = useState(() => { try { return JSON.parse(localStorage.getItem('cdos_submissions_v1') || '{}') || {}; } catch (e) { return {}; } });
    useEffect(() => { try { localStorage.setItem('cdos_submissions_v1', JSON.stringify(subs)); } catch (e) {} }, [subs]);

    /* The desk's own reporting and ID lines come from the server, and they
       arrive a moment after the first render. Both memos below judge against
       them, so both have to re-run when they land — otherwise the bell and
       the flags keep answering from the browser's fallback, which marks
       every line "following" and therefore never raises the one alarm that
       matters: a desk sitting looser than its regulator requires. */
    const deskFacts = window.CDOS.useDeskFacts();
    const flags = useMemo(() => computeFlags(rows, clients, settings), [rows, clients, settings, deskFacts]);
    // A sealed cash filing is "welded to the records that triggered it" — mirror that
    // onto the ledger rows so the ledger flags, dashboard and this badge all agree on
    // what's filed. Wire/EFT filings reference transfers, not ledger rows, so are skipped.
    useEffect(() => {
      const _c = window.CDOS._compliance; if (!_c) return;
      const sealed = new Set(Object.keys(subs).filter(id => subs[id] && subs[id].status === 'submitted'));
      if (!sealed.size) return;
      const reg = window.CDOS.getRegime(settings);
      const filedRefs = new Set();
      rows.forEach(r => { if (sealed.has('L-' + r.ref)) filedRefs.add(r.ref); });
      (_c.aggClusters(rows, reg, settings) || []).forEach(c => { if (sealed.has(c.id)) (c.txs || []).forEach(t => filedRefs.add(t.ref)); });
      if (!rows.some(r => filedRefs.has(r.ref) && !r.filed && r.status !== 'void')) return;
      const at = new Date().toLocaleString('en-CA', { hour12: false }).replace(',', '');
      setRows(rs => rs.map(r => (filedRefs.has(r.ref) && !r.filed && r.status !== 'void')
        ? { ...r, filed: true, filedInfo: r.filedInfo || { ref: (subs['L-' + r.ref] && subs['L-' + r.ref].ackNo) ? ('FWR ' + subs['L-' + r.ref].ackNo) : 'Filed · Compliance', by: me.name, at } }
        : r));
    }, [subs, rows, settings]);
    // Open reportable OBLIGATIONS not yet sealed — the identical canonical list the
    // Compliance ▸ Filings page shows, so the badge and that page can never disagree.
    const openObligations = useMemo(() => {
      const fn = window.CDOS.openReportables;
      return fn ? fn(rows, clients, settings, beneficiaries, subs) : [];
    }, [rows, clients, settings, beneficiaries, subs]);
    // computeAlerts still supplies the (row-based) structuring + KYC tallies; the
    // reportable count comes from the obligation list above.
    const alerts = useMemo(() => ({ ...computeAlerts(rows, flags), rpt: openObligations.length }), [rows, flags, openObligations]);
    if (window.CDOS._captureAlerts) window.CDOS._deskAlerts = alerts;
    // house settings that break the active regulator's hard rules — persistent until fixed
    const jViol = useMemo(() => (window.CDOS.jurisdictionViolations ? window.CDOS.jurisdictionViolations(settings) : []), [settings, deskFacts]);
    // per-item breakdown for the bell preview dropdown
    const alertList = useMemo(() => {
      const strM = new Map(), kycM = new Map();
      rows.forEach(r => {
        const f = flags[r.id]; if (!f || f.void) return;
        if (f.str && !r.ackStr) {
          const e = strM.get(r.customer) || { customer: r.customer, id: r.id, count: 0, agg: 0 };
          e.count += 1; e.agg = Math.max(e.agg, f.agg || 0);
          strM.set(r.customer, e);
        }
        if (f.kyc !== 'ok' && f.idNeeded && !kycM.has(r.customer)) kycM.set(r.customer, { customer: r.customer, reason: f.kyc });
      });
      const rpt = openObligations.map(o => ({ id: o.id, ref: (o.refs && o.refs[0]) || o.reportRef || o.id, customer: o.subject, agg: /^AGG/.test(String(o.id)), kind: o.kind, obligation: o }));
      return { rpt, str: [...strM.values()], kyc: [...kycM.values()] };
    }, [rows, flags, openObligations]);

    const baseApp = (id) => String(id).split('~')[0];
    const ledgerSeq = useRef(0);
    const winSeq = useRef(0);
    function focusWin(id) { setWins(ws => ws.map(w => w.id === id ? { ...w, z: ++zTop.current, min: false } : w)); }
    function openApp(id) {
      setPhoneMore(false); setBannerHidden(bannerHiddenNow());
      if (id !== 'settings' && id !== 'store' && !planAllows(id)) { openSettingsTab('billing'); return; }
      setWins(ws => {
        const ex = ws.find(w => w.id === id);
        /* Opening an app that is already open brings its window forward, and
           back into reach if it was left where its bar cannot be taken. */
        if (ex) return ws.map(w => w.id === id ? { ...(w.max ? w : reachBox(w)), z: ++zTop.current, min: false } : w);
        const box = openBox(APPMETA[baseApp(id)], ws);
        return [...ws, { id, ...box, z: ++zTop.current, min: false }];
      });
    }
    /* The seam test opens a window the dock hides, so a withheld
       figure can be read on the sheet itself. The dock gate is
       unchanged: a cashier still has no Reports icon. */
    window.CDOS.openApp = openApp;
    const closeWin = (id) => { if (id === 'store') setEditApps(false); setWins(ws => ws.filter(w => w.id !== id)); };
    const minWin = (id) => setWins(ws => ws.map(w => w.id === id ? { ...w, min: true } : w));
    const zoomWin = (id) => {
      const { dw, dh } = deskSize();
      setWins(ws => ws.map(w => {
        if (w.id !== id) return w;
        /* Back from full size: a tiled window returns to its tile as the desk
           is now, any other to the box it had, kept in reach. */
        if (w.max) { const p = (w.snap && snapRect(w.snap)) || reachBox(w.prev || openBox(APPMETA[baseApp(id)], ws.filter(v => v.id !== id))); return { ...w, x: p.x, y: p.y, w: p.w, h: p.h, max: false, z: ++zTop.current }; }
        return { ...w, prev: { x: w.x, y: w.y, w: w.w, h: w.h }, x: 0, y: 0, w: dw, h: dh, max: true, z: ++zTop.current };
      }));
    };
    /* A window moved or resized by hand is no longer tiled. */
    const moveWin = (id, x, y) => setWins(ws => ws.map(w => w.id === id ? { ...w, x, y, snap: null, slot: null } : w));
    const sizeWin = (id, box) => setWins(ws => ws.map(x => x.id === id ? { ...x, ...box, snap: null, slot: null } : x));
    /* A full-size window pulled by its bar: it takes the box the drag gives it. */
    const restoreWin = (id, box) => setWins(ws => ws.map(w => w.id === id ? { ...w, ...box, max: false, snap: null, slot: null } : w));
    // open ANOTHER window of the same app — a live mirror. Every instance reads
    // the one shared data model, so a change made in any copy shows in them all.
    const duplicateWin = (id) => {
      const base = baseApp(id);
      const nid = base + '~' + (++winSeq.current);
      const meta = APPMETA[base] || APPMETA.ledger;
      setWins(ws => { const box = openBox(meta, ws); return [...ws, { id: nid, ...box, z: ++zTop.current, min: false }]; });
    };
    // snap a window to a quadrant / half / full of the desktop so several apps
    // can be arranged side-by-side (top-left, top-right, bottom-left, …).
    const snapWin = (id, region) => {
      const R = snapRect(region);
      if (!R) return;
      /* The tile is remembered, so the window keeps its corner or half when
         the browser changes size. */
      setWins(ws => ws.map(w => w.id === id ? { ...w, ...R, snap: region, slot: null, max: false, min: false, z: ++zTop.current } : w));
    };
    const openLedgerForClient = (name) => {
      if (!name) { openApp('ledger'); return; }
      // one ledger window per account — open a new numbered window, or focus its existing one
      const ex = wins.find(w => baseApp(w.id) === 'ledger' && ledgerParams[w.id] && ledgerParams[w.id].client === name);
      if (ex) { focusWin(ex.id); return; }
      const id = 'ledger~' + (++ledgerSeq.current);
      setLedgerParams(p => ({ ...p, [id]: { client: name } }));
      setWins(ws => { const box = openBox(APPMETA.ledger, ws); return [...ws, { id, ...box, z: ++zTop.current, min: false }]; });
    };
    // open a NEW numbered ledger window focused on a specific set of records (an aggregate, a flag set, etc.)
    const openLedgerForRefs = (refs, label) => {
      if (!refs || !refs.length) return;
      const id = 'ledger~' + (++ledgerSeq.current);
      setLedgerParams(p => ({ ...p, [id]: { focusRefs: refs, focusLabel: label || 'Records' } }));
      setWins(ws => { const box = openBox(APPMETA.ledger, ws); return [...ws, { id, ...box, z: ++zTop.current, min: false }]; });
    };
    // open the Clients/KYC app straight to a client's full profile
    const openClientProfile = (name, txRef) => { setClientToOpen({ name, txRef: txRef || null, n: Date.now() }); openApp('clients'); };
    const openTransaction = (id) => { setTxToOpen({ id, n: Date.now() }); openApp('ledger'); };
    const openSettingsTab = (t) => { setSettingsJump({ t, n: Date.now() }); openApp('settings'); };
    /* Rates' "See Full System" opens Settings on Billing. */
    window.CDOS.openSettingsTab = openSettingsTab;
    const openLedgerRefs = (refs, label) => { setLedgerFocus({ refs, label, n: Date.now() }); openApp('ledger'); };
    // open the Compliance app straight into the LCTR/EFTR filing worksheet for one report
    const openComplianceFiling = (report) => { setComplianceFiling({ report, n: Date.now() }); openApp('compliance'); };
    // quick actions executed straight from the compliance bell
    const ackStructuringFor = (customer) => {
      const at = new Date().toLocaleString('en-CA', { hour12: false }).replace(',', '');
      setRows(rs => rs.map(r => (r.customer === customer && (flags[r.id] || {}).str && !r.ackStr) ? { ...r, ackStr: true, ackStrInfo: { by: me.name, at } } : r));
      log && log('Structuring acknowledged', `${customer} reviewed from alerts`);
    };
    const fileReportableRow = (id) => {
      const r = rows.find(x => x.id === id); if (!r) { openApp('compliance'); return; }
      const reg = window.CDOS.getRegime(settings);
      openComplianceFiling({ id: 'L-' + r.ref, kind: reg.largeCode, subject: r.customer, beneficiary: r.beneficiary, amount: (r.inCcy === 'CAD' ? (+r.inAmt || 0) : (+r.inAmt || 0) / (crossRate('CAD', r.inCcy) || 1)), refs: [r.ref], basis: null });
    };

    // ---- customizable dock helpers ----
    const moveApp = (drag, over) => {
      if (drag === over) return;
      setAppOrder(() => {
        const cur = orderedRef.current.slice();
        const from = cur.indexOf(drag), to = cur.indexOf(over);
        if (from < 0 || to < 0) return cur;
        cur.splice(to, 0, cur.splice(from, 1)[0]);
        return cur;
      });
    };
    const removeApp = (id) => { setHiddenApps(h => h.includes(id) ? h : [...h, id]); };
    const restoreApp = (id) => { setHiddenApps(h => h.filter(x => x !== id)); };
    // animate the icon out of the dock, then drop it (so it visibly returns to the store)
    const animateRemove = (id) => {
      setRemovingApps(r => r.includes(id) ? r : [...r, id]);
      setTimeout(() => { removeApp(id); setRemovingApps(r => r.filter(x => x !== id)); }, 300);
    };
    // open the storefront and put the dock into arrange (jiggle) mode
    const toggleStore = () => {
      const open = wins.some(w => w.id === 'store');
      // the check button always tears down: close the store AND stop the jiggle
      if (open || editApps) { if (open) closeWin('store'); setEditApps(false); }
      else { openApp('store'); setEditApps(true); }
    };
    // reorder the icon currently under the pointer past its neighbour
    const swapAtPointer = () => {
      const el = appbarRef.current; if (!el) return;
      const x = pointerX.current;
      const btns = [...el.querySelectorAll('.app-btn[data-app]')];
      for (const b of btns) {
        const id2 = b.getAttribute('data-app'); if (id2 === dragRef.current) continue;
        const br = b.getBoundingClientRect();
        const mid = br.left + br.width / 2;
        // only swap once the pointer has crossed the neighbour's midpoint
        if (x >= br.left && x <= br.right && ((x < mid) || (x >= mid))) { moveApp(dragRef.current, id2); break; }
      }
    };
    // keep nudging scrollLeft while the pointer rests against an edge
    const autoLoop = () => {
      const el = appbarRef.current;
      if (!el || !autoScroll.current) { autoRunning.current = false; return; }
      el.scrollLeft += autoScroll.current;
      swapAtPointer();
      requestAnimationFrame(autoLoop);
    };
    const startAppDrag = (e, id) => {
      if (!editApps) return;
      e.preventDefault(); e.stopPropagation();
      setDragApp(id); dragRef.current = id;
      try { e.target.setPointerCapture && e.target.setPointerCapture(e.pointerId); } catch (er) {}
      const move = (ev) => {
        pointerX.current = ev.clientX;
        const el = appbarRef.current; if (!el) return;
        const r = el.getBoundingClientRect();
        autoScroll.current = ev.clientX > r.right - 70 ? 16 : ev.clientX < r.left + 70 ? -16 : 0;
        if (autoScroll.current && !autoRunning.current) { autoRunning.current = true; requestAnimationFrame(autoLoop); }
        swapAtPointer();
      };
      const up = () => {
        setDragApp(null); dragRef.current = null; autoScroll.current = 0; autoRunning.current = false;
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
      };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
    };
    // wheel over the dock scrolls horizontally through the apps (ticker feel).
    // A regular mouse only sends deltaY, so map whichever axis is larger onto
    // scrollLeft; a Mac trackpad's native deltaX still scrolls on its own. We
    // only intercept when there is actually overflow to scroll.
    useEffect(() => {
      const el = appbarRef.current; if (!el) return;
      const onWheel = (ev) => {
        if (el.scrollWidth <= el.clientWidth + 1) return;       // truly nothing to scroll
        const delta = Math.abs(ev.deltaY) >= Math.abs(ev.deltaX) ? ev.deltaY : ev.deltaX;
        if (!delta) return;
        const before = el.scrollLeft;
        el.scrollLeft += delta;
        if (el.scrollLeft !== before) ev.preventDefault();       // only eat the page-scroll when the row actually moved
      };
      el.addEventListener('wheel', onWheel, { passive: false });
      return () => el.removeEventListener('wheel', onWheel);
    }, [stage]);

    // folder-tab bars auto-hide as you read down a report and slide back on scroll-up /
    // cursor-near-top. Ledger's bar is .fld-pinned so it never hides. One shell-level
    // listener covers every app window (scroll doesn't bubble, so capture phase).
    useEffect(() => {
      if (stage !== 'desktop') return;
      const lastY = new WeakMap();
      const onScroll = (e) => {
        const sc = e.target;
        if (!(sc instanceof HTMLElement) || !sc.classList || !sc.classList.contains('overflow-auto')) return;
        const body = sc.closest('.win-body'); if (!body) return;
        const bar = body.querySelector('.fld-bar'); if (!bar || bar.classList.contains('fld-pinned')) return;
        const y = sc.scrollTop, prev = lastY.get(sc) || 0;
        if (y <= 4 || y < prev - 4) bar.classList.remove('fld-hidden');
        else if (y > prev + 4 && y > 44) bar.classList.add('fld-hidden');
        lastY.set(sc, y);
      };
      const onMove = (e) => {
        const t = e.target; if (!(t instanceof Element)) return;
        const body = t.closest('.win-body'); if (!body) return;
        const bar = body.querySelector('.fld-bar'); if (!bar || !bar.classList.contains('fld-hidden')) return;
        const r = body.getBoundingClientRect();
        if (e.clientY - r.top < 62) bar.classList.remove('fld-hidden');
      };
      document.addEventListener('scroll', onScroll, true);
      document.addEventListener('pointermove', onMove, true);
      return () => { document.removeEventListener('scroll', onScroll, true); document.removeEventListener('pointermove', onMove, true); };
    }, [stage]);

    // quick-access operations (top-right cohesive section)
    const myHeld = dealPops.filter(p => p.held && p.by === me.name);
    const dealOpen = dealPops.some(p => !p.held && p.by === me.name);
    const dealLabel = (h) => {
      /* The amount as typed, with separators when it is a plain number. No
         arithmetic is done on it: it is a label. */
      const typed = String(h.amount || '').replace(/,/g, '');
      const num = /^(\d+)(\.\d+)?$/.exec(typed);
      const shown = num ? num[1].replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (num[2] || '') : String(h.amount || '');
      const exchange = !h.type || h.type === 'Currency Exchange';
      if (!shown) return exchange ? 'No amount yet' : h.type + ' \u00b7 no amount yet';
      return h.from + ' ' + shown + (exchange ? (h.to ? ' for ' + h.to : '') : ' \u00b7 ' + h.type);
    };
    /* The server keeps each hold (GET/POST/DELETE /api/held-deals), so a
       hold survives a reload and ends by itself when the shop's keep time
       runs out. The open form stays in this tab as well, so picking it up
       here brings it back exactly as it was; after a reload it comes back
       with what the server kept (customer, type, currencies, amount) and
       is priced afresh. */
    const [heldKeep, setHeldKeep] = useState(null);
    const heldApi = (method, url, body) => fetch(url, { method, credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
      .then(r => r.ok ? r.json().catch(() => ({})) : null).catch(() => null);
    const dealShape = (sum) => {
      const deal = { type: sum.type || 'Currency Exchange' };
      if (/^[A-Z]{3}$/.test(sum.from || '')) deal.from = sum.from;
      if (/^[A-Z]{3}$/.test(sum.to || '')) deal.to = sum.to;
      if (/^[0-9][0-9,]*(\.[0-9]+)?$/.test(String(sum.amount || ''))) deal.amount = String(sum.amount);
      return deal;
    };
    useEffect(() => {
      if (stage !== 'desktop' || !srvUser || window.innerWidth <= 430) return undefined;
      let stop = false;
      const pull = async () => {
        const got = await heldApi('GET', '/api/held-deals');
        if (stop || !got) return;
        setHeldKeep(got.keepMinutes || null);
        const ids = new Set((got.deals || []).map(d => d.id));
        setDealPops(ps => {
          /* A hold the server no longer has (its time ran out, or it ended
             elsewhere) leaves this tab too. */
          const kept = ps.filter(p => !(p.held && p.serverId && !ids.has(p.serverId)));
          const have = new Set(kept.map(p => p.serverId).filter(Boolean));
          const back = (got.deals || []).filter(d => !have.has(d.id)).map(d => ({
            id: 'deal' + d.id, by: me.name, serverId: d.id, prefill: d.customer || '', prefillDeal: d.deal,
            held: { customer: d.customer || '', type: d.deal.type, amount: d.deal.amount || '', from: d.deal.from || '', to: d.deal.to || '', at: d.heldAt },
          }));
          return kept.concat(back);
        });
      };
      pull();
      const t = setInterval(pull, 300000);
      return () => { stop = true; clearInterval(t); };
    }, [stage, srvUser && srvUser.staffId]);
    const holdDeal = (id, sum) => {
      const form = document.querySelector('.cd-tx-overlay.desk-pop .cd-tx');
      const from = form ? form.getBoundingClientRect() : null;
      setDealPops(ps => ps.map(p => p.id === id ? { ...p, held: { ...sum, at: Date.now() } } : p));
      if (srvUser) heldApi('POST', '/api/held-deals', { ...(sum.customer ? { customer: String(sum.customer).slice(0, 200) } : {}), deal: dealShape(sum) })
        .then(r => { if (r && r.deal) setDealPops(ps => ps.map(p => p.id === id ? { ...p, serverId: r.deal.id } : p)); });
      log('Deal put on hold', (sum.customer || 'No customer yet') + ' · ' + dealLabel(sum));
      /* The tools bar comes back once the form is gone; the card flies to it. */
      requestAnimationFrame(() => requestAnimationFrame(() => flyTo(from, document.querySelector('[data-desk-tools] .fbhold') || document.querySelector('[data-desk-tools]'), (sum.customer || 'Deal') + ' \u00b7 on hold')));
    };
    const pickUpDeal = (id) => {
      const p = dealPops.find(x => x.id === id); if (!p || dealOpen) return;
      if (p.serverId) heldApi('DELETE', '/api/held-deals/' + encodeURIComponent(p.serverId), { reason: 'picked_up' });
      setDealPops(ps => ps.map(x => x.id === id ? { ...x, held: null, serverId: null } : x));
      log('Held deal picked up', (p.held.customer || 'No customer yet') + ' · ' + dealLabel(p.held));
    };
    const dropDeal = (id, why) => {
      const p = dealPops.find(x => x.id === id);
      if (p && p.held && p.serverId) heldApi('DELETE', '/api/held-deals/' + encodeURIComponent(p.serverId), { reason: 'dropped' });
      setDealPops(ps => ps.filter(x => x.id !== id));
      if (p && p.held && why) log('Held deal dropped', (p.held.customer || 'No customer yet') + ' · ' + dealLabel(p.held));
    };
    const refreshLedgerFromServer = async () => {
      if (!srvUser || !window.CDOS.Backend) return;
      const serverRows = await window.CDOS.Backend.loadLedger();
      setRows(current => window.CDOS.Backend.mergeRows(current, serverRows));
      await syncTillFromServer();
    };
    /* Search reads the deals this desk already has. Until the Ledger had
       been opened that was none, so a deal searched for straight after
       sign-in was "not found" (staging walk, 12 Dec). Opening search
       fetches the book once, the same call the Ledger makes; the rows it
       already shows stay while it loads. */
    useEffect(() => {
      if (!searchOpen || !srvUser || !window.CDOS.Backend || !window.CDOS.Backend.loadLedger) return;
      let gone = false;
      window.CDOS.Backend.loadLedger()
        .then(serverRows => { if (!gone && Array.isArray(serverRows)) setRows(current => window.CDOS.Backend.mergeRows(current, serverRows)); })
        .catch(() => {});
      return () => { gone = true; };
    }, [searchOpen, srvUser && srvUser.staffId]);
    const quickNewDeal = (forName) => {
      /* A button hands its click event here; only a name is a name. */
      const prefill = typeof forName === 'string' ? forName : '';
      if (day.closed) { openApp('till'); log('New transaction blocked', 'Day is closed — reopen to post'); return; }
      /* A phone keeps the Ledger's own sheet. */
      if (window.innerWidth <= 430) {
        setLedgerClient(null);
        openApp('ledger');
        // timestamped intent so a freshly-mounted Ledger also opens the modal
        setNewDealSignal({ n: Date.now() });
        return;
      }
      if (dealOpen || myHeld.length >= 8) return;
      setDealPops(ps => ps.concat({ id: 'deal' + Date.now(), held: null, by: me.name, prefill }));
    };
    /* Lock rates is the branch's, kept by the server (PUT /api/rates/lock,
       Rates v2.5): while it is on nobody publishes the board and the
       market leaves it alone. This button and the Rates app's button are
       the same lock. The desk still holds its prices at the last publish
       while it is on, and tells the Rates app (a storage event) when it
       changes here. */
    const canLock = !!srvUser && ['branch_manager', 'administrator'].includes(srvUser.role);
    /* Lock with an end time (Lock for a busy hour): the server ends it by
       itself; the desk drops its own hold when the time passes and reads
       the server again. */
    const [lockUntil, setLockUntil] = useState(null);
    useEffect(() => {
      if (!lockUntil) return undefined;
      const t = setTimeout(() => {
        setLockUntil(null);
        fetch('/api/rates', { credentials: 'same-origin' }).then(r => (r.ok ? r.json() : null)).then(b => { if (b && b.locked !== undefined) { holdRates(!!b.locked, true); setLockUntil(b.locked && b.locked.until ? b.locked.until : null); } }).catch(() => {});
      }, Math.max(1000, lockUntil - Date.now() + 1500));
      return () => clearTimeout(t);
    }, [lockUntil]);
    const setRatesLock = async (want, minutes) => {
      if (!canLock) { log('Rates not ' + (want ? 'locked' : 'unlocked'), 'Only the owner and managers can lock rates'); return; }
      let res = null;
      try {
        res = await fetch('/api/rates/lock', { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(minutes && want ? { locked: true, minutes } : { locked: want }) });
      } catch (e) { log('Rates not ' + (want ? 'locked' : 'unlocked'), 'The server could not be reached'); return; }
      if (!res.ok) { log('Rates not ' + (want ? 'locked' : 'unlocked'), 'The server answered ' + res.status); return; }
      const body = await res.json().catch(() => ({}));
      setLockUntil(body.locked && body.locked.until ? body.locked.until : null);
      if (want !== locked) holdRates(want);
      else if (minutes) log('Rates locked', 'For ' + minutes + ' minutes');
    };
    /* Quick decisions in the bell's tray, as the design draws them: one
       piece of work done from the row. Only where the desk already does
       that work and this person may do it: unlocking rates, and putting
       the board back on the market (PUT /api/rates/auto-publish). Each
       says what happened and stays in the tray, struck through. */
    const quickFor = (c) => {
      if (c.id === 'rates' && canLock) return { label: 'Unlock rates', done: 'Rates unlocked. The board follows the Rate Board again.', run: async () => { await setRatesLock(false); return true; } };
      if (c.id === 'board' && canLock) return { label: 'Follow the market', done: 'The board now follows the market and publishes at the next pull.', run: async () => {
        let ok = false;
        try { const r = await fetch('/api/rates/auto-publish', { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ on: true }) }); ok = r.ok; } catch (e) {}
        if (ok) { setHomeFeeds(f => ({ ...f, autoPublish: true })); log('Rates follow the market', 'Auto-publish on, from the bell'); }
        return ok;
      } };
      return null;
    };
    const toggleLock = async () => {
      const next = !locked;
      if (!canLock) { log('Rates not ' + (next ? 'locked' : 'unlocked'), 'Only the owner and managers can lock rates'); return; }
      let res = null;
      try {
        res = await fetch('/api/rates/lock', { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ locked: next }) });
      } catch (e) { log('Rates not ' + (next ? 'locked' : 'unlocked'), 'The server could not be reached'); return; }
      if (!res.ok) { log('Rates not ' + (next ? 'locked' : 'unlocked'), 'The server answered ' + res.status); return; }
      holdRates(next);
    };
    const holdRates = (next, quiet) => {
      const was = (() => { try { return localStorage.getItem('yorkfx_rates_locked') === '1'; } catch (e) { return locked; } })();
      try { localStorage.setItem('yorkfx_rates_locked', next ? '1' : '0'); } catch (e) {}
      if (was !== next) { try { window.dispatchEvent(new StorageEvent('storage', { key: 'yorkfx_rates_locked', newValue: next ? '1' : '0' })); } catch (e) { console.warn('[desk] the Rates app was not told about the lock', e); } }
      if (next) {
        const snap = publishedBook();
        setLockedBook(snap);
        try { localStorage.setItem('cdos_locked_book', JSON.stringify(snap)); } catch (e) {}
      } else {
        setLockedBook(null);
        try { localStorage.removeItem('cdos_locked_book'); } catch (e) {}
      }
      setLocked(next);
      if (!quiet) log(next ? 'Rates locked' : 'Rates unlocked', next ? 'Held at last published pull' : 'Following the live board');
    };
    /* The lock as the server has it, once the desk knows who is signed in. */
    useEffect(() => {
      if (!srvUser) return;
      fetch('/api/rates', { credentials: 'same-origin' }).then(r => (r.ok ? r.json() : null)).then(b => {
        if (b && b.locked !== undefined) { holdRates(!!b.locked, true); setLockUntil(b.locked && b.locked.until ? b.locked.until : null); }
      }).catch(e => console.warn('[desk] the rates lock could not be read', e));
    }, [srvUser && srvUser.staffId]);
    // alerts → open the Ledger pre-filtered to the most urgent flag bucket
    const openLedgerFiltered = (view) => { setLedgerView({ view, n: Date.now() }); openApp('ledger'); };
    const jumpAlerts = () => {
      const v = alerts.rpt > 0 ? 'RPT' : alerts.str > 0 ? 'STR' : alerts.id > 0 ? 'ID' : 'open';
      openLedgerFiltered(v);
      return v;
    };
    window.CDOS.jumpAlerts = jumpAlerts;
    // Day Close finalises the book; reopening starts the next day
    const closeDay = (summary) => {
      setDay(d => ({ ...d, closed: true, closedAt: new Date().toLocaleString('en-CA', { hour12: false }).replace(',', ''), closedBy: me.name, summary }));
      log('Day closed', summary && summary.note ? summary.note : 'Drawer reconciled — book locked');
    };
    const openNextDay = async () => {
      if (srvUser && window.CDOS.Backend) {
        try {
          const result = await window.CDOS.Backend.openTillSession();
          const session = result.session;
          setDay({ closed: false, closedAt: null, closedBy: null, summary: null, num: session.sessionNumber });
          log('Day opened', `Server till session ${session.sessionNumber} — book unlocked`);
          return session;
        } catch (error) {
          log('Day open failed', error.message || 'Server till session unavailable');
          throw error;                       // the Cash Drawer shows this on screen
        }
      }
      setDay(d => ({ closed: false, closedAt: null, closedBy: null, summary: null, num: (d.num || 1) + 1 }));
      log('Day opened', 'New trading day — book unlocked');
      return null;
    };

    // ---- Per-tenant persistence (Phase B) --------------------------------
    // Re-apply the top-level stores from localStorage after the persistence
    // bridge has hydrated it. Sub-apps mount later and read localStorage on
    // their own, so only the always-mounted stores need reseating here.
    const reseatFromStorage = () => {
      const rd = (k, f) => { try { const v = localStorage.getItem(k); return v == null ? f : JSON.parse(v); } catch (e) { return f; } };
      /* The saved blob is a THIRD copy of the transaction list, behind the
         ledger and the Ledger app's own fetch of it. Reseating it wholesale
         raced that fetch and won: the Ledger showed one record while the
         ledger held two. So anything already carrying a server id is kept —
         the book is the book — and the blob supplies only rows the ledger has
         never heard of (a desk with no ledger). Every deal type now posts —
         docs/CASH_OWNERSHIP_INVARIANTS.md, Known scope limits. */
      setRows(current => {
        const saved = rd('cdos_rows_v1', []);
        if (!Array.isArray(saved)) return current;
        const fromLedger = (current || []).filter(r => r && r.serverTransactionId);
        if (!fromLedger.length) return saved;
        const known = new Set(fromLedger.map(r => r.serverTransactionId));
        return fromLedger.concat(saved.filter(r => !r || !known.has(r.serverTransactionId)));
      });
      setClients(clientsForDisk(rd('cdos_clients_v1', {})));
      const svS = rd('cdos_settings', null);
      if (svS) setSettings(s => ({ ...s, ...svS, billingPlan: s.billingPlan || svS.billingPlan }));
      const svP = rd('cdos_perms', null); if (svP) setPerms(svP);
      setBaseline(rd('cdos_baseline_v1', window.CDOS.defaultBaseline()));
      setReceipts(rd('cdos_receipts_v1', window.CDOS.defaultReceipts()));
      const svB = rd(_ST.SKEY, null); if (Array.isArray(svB) && svB.length) setBranches(svB);
      setBranchMoves(rd(_ST.MKEY, []));
      const svSt = rd('cdos_station_v1', null); if (svSt && svSt.branchId) setStation(svSt);
      setSubs(rd('cdos_submissions_v1', {}));
      setTimeout(() => { try { window.dispatchEvent(new StorageEvent('storage', { key: 'yorkfx_rates_v1' })); } catch (e) {} }, 0);
    };
    useEffect(() => {
      if (!window.CDOS_PERSIST || !window.CDOS_PERSIST.onReloaded) return;
      return window.CDOS_PERSIST.onReloaded(function () { reseatFromStorage(); });
    }, []);
    // A brand-new desk starts CLEAN (no demo transactions/clients), seeded from
    // the onboarding answers: business identity, home currency, ID threshold,
    // one branch named for the business, the owner as the sole employee.
    /* `served` is the tenant record from the server, for the case this was
       written without: somebody arriving on an existing session rather than
       straight out of the OS's own signup wizard. Without it `newDesk` is
       null, the business name falls back to whatever the demo ships with,
       and a brand-new owner's first screen offers them a branch belonging
       to another company. */
    const freshDeskSlate = (served) => {
      const su = srvUserRef.current || srvUser;
      const t = served || (newDesk && newDesk.tenant) || {};
      const setup = t.setup || (su && su.setup) || {};
      const ownerName = (su && su.name) || (newDesk && newDesk.user && newDesk.user.name) || 'Owner';
      const ownerId = (su && su.id) || (newDesk && newDesk.user && newDesk.user.id) || ownerName;
      const bizName = t.name || settings.bizName || 'Your Desk';
      /* Setup stores the address as the shape the form collected — street,
         city, region, postal, country — and these fields each want one line
         of it. Reading `setup.address` straight put the whole object where a
         string belonged, which React refuses to render: the desk came up
         blank the first time a real setup reached this. */
      const a0 = setup.address;
      const addr = (a0 && typeof a0 === 'object') ? a0
        : { street: typeof a0 === 'string' ? a0 : '', city: setup.city || '', region: setup.region || '', postal: setup.postal || '' };
      const homeCcy = setup.homeCurrency || (setup.baselineRules ? 'USD' : 'CAD');
      const namedCountry = String(setup.country || '').trim();
      const namedCanada = /^(ca|canada)$/i.test(namedCountry);
      /* Two different numbers, and they were being crossed.
         `reportThreshold` is the REGULATOR'S line — onboarding shows it as
         derived, "not ours to move". `idThreshold` is the shop's own, tighter,
         policy: "when should the desk ask for ID?".

         This read idThreshold into `threshold` (the reporting line), so a desk
         that chose to ask for ID at 5,000 came up claiming deals were
         reportable to FINTRAC at 5,000. Then `idRequiredOver` was set to
         min(3000, that) — a hardcoded 3,000 against the wrong number, so no
         answer on the ID screen except the lowest could ever survive.

         The one real constraint between them is that the desk may ask for ID
         sooner than the regulator requires a report, never later. */
      const num = (v, fallback) => (typeof v === 'number' && v > 0 ? v : fallback);
      /* A baseline desk's 10,000 is US dollars. Do not store it as the
         home-currency line. The ledger converts it, and the screen reads that. */
      /* An explicit null is "this pack has no amount report". A missing
         field on an older setup still falls back to 10,000. A line
         written in another currency, such as Serbia's euros on a dinar
         book, is not stored as the home-currency line. A United Kingdom
         desk has no large-cash report. A UAE desk has no cash report
         either. Do not fill the blank with 10,000. */
      const foreignRules = setup.reportCurrency && homeCcy && String(setup.reportCurrency).toUpperCase() !== String(homeCcy).toUpperCase();
      const noCashReport = setup.noCashReport === true;
      const reportOver = setup.baselineRules || foreignRules || noCashReport || setup.reportThreshold === null
        ? null
        : num(setup.reportThreshold, 10000);
      /* A blank identification field is not the report line. The pack's
         own identification line is what provision stored when it had one.
         A baseline desk follows the pack, so a blank box stays blank. */
      const typedId = (typeof setup.idThreshold === 'number' && setup.idThreshold >= 0) ? setup.idThreshold : null;
      const legacyPause = setup.rulesUnavailable && !setup.baselineRules;
      const idOver = typedId === 0 ? 0 : legacyPause || foreignRules || typedId == null ? null
        : reportOver == null ? typedId
        : Math.min(typedId, reportOver);
      const reportLine = legacyPause ? null : reportOver;
      const owner = { id: 'e_owner', name: ownerName, role: 'Owner', email: ownerId, phone: '', code: ownerId, active: true, requirePin: true, caps: {}, apps: null, branches: '*', home: null };
      const nextSettings = { ...settings,
        bizName: bizName, operatingName: bizName, msbNumber: setup.msbNumber || '',
        bizPhone: '', bizEmail: ownerId, bizAddress: addr.street || '', bizCity: addr.city || '', bizRegion: addr.region || '', bizPostal: addr.postal || '',
        bizCountry: namedCanada ? 'Canada' : (setup.baselineRules ? '' : (namedCountry || '')),
        regime: setup.baselineRules ? '' : (setup.regulator || ''),
        baseCurrency: homeCcy, threshold: reportLine, idRequiredOver: idOver,
        rulesUnavailable: !!legacyPause,
        baselineRules: !!setup.baselineRules,
        receiptHeader: bizName, fintracContactName: ownerName, reportingEntityNumber: '', locationNumber: '',
        employees: [owner] };
      // a fresh desk holds NO cash — zero every vault/till balance and clear the
      // posted teller/live operator, so nothing reads as York's demo float
      const zero = (obj) => { const o = {}; Object.keys(obj || {}).forEach(k => o[k] = 0); return o; };
      let oneBranches = null, oneStation = null;
      try {
        const b0 = _ST.defaultBranches()[0];
        const t0 = (b0.tills || [])[0] || {};
        const branch = { ...b0, name: bizName + ' — Main', code: 'MAIN', city: addr.city, status: 'open', main: true, dealsToday: 0, volToday: 0,
          vault: zero(b0.vault),
          tills: [{ ...t0, name: 'Till 1', teller: '', operator: '', status: 'open', cash: zero(t0.cash) }] };
        oneBranches = [branch];
        oneStation = { branchId: branch.id, tillId: (branch.tills[0] || {}).id };
      } catch (e) {}
      // opening position starts at zero units (keep the cost/rate map for display)
      const emptyBaseline = (() => { const b = window.CDOS.defaultBaseline(); return { ...b, units: zero(b.units) }; })();
      // write every persisted key synchronously so the first snapshot is complete
      try {
        localStorage.setItem('cdos_rows_v1', '[]');
        localStorage.setItem('cdos_clients_v1', '{}');
        localStorage.setItem('cdos_settings', JSON.stringify(nextSettings));
        localStorage.setItem('cdos_baseline_v1', JSON.stringify(emptyBaseline));
        localStorage.setItem('cdos_receipts_v1', '[]');
        localStorage.setItem('cdos_submissions_v1', '{}');
        if (oneBranches) localStorage.setItem(_ST.SKEY, JSON.stringify(oneBranches));
        if (oneStation) localStorage.setItem('cdos_station_v1', JSON.stringify(oneStation));
        [_ST.MKEY, 'cdos_transfers_v1', 'cdos_till_history_v2', 'cdos_calc_v1'].forEach(k => { try { localStorage.removeItem(k); } catch (e) {} });
      } catch (e) {}
      // mirror into React state so the desktop shows the clean desk immediately
      setRows([]); setClients({}); setSettings(nextSettings);
      setBaseline(emptyBaseline); setReceipts([]); setSubs({}); setBranchMoves([]);
      if (oneBranches) setBranches(oneBranches);
      if (oneStation) setStation(oneStation);
    };
    // Load (or initialize) this tenant's saved desk. Runs once per sign-in.
    const hydrateTenant = async () => {
      if (hydratedRef.current) return;
      const su = srvUserRef.current || srvUser;
      const tid = su && su.tenantId;
      // No server tenant, or the seeded demo tenant → run on the front-end demo
      // (localStorage) exactly as before. York FX stays the pristine showcase;
      // real per-tenant persistence is for businesses that sign up.
      if (!tid || tid === 'tnt-yorkfx') { hydratedRef.current = true; return; }
      hydratedRef.current = true;
      let status = 'offline';
      try { status = await window.CDOS_PERSIST.begin(tid); } catch (e) {}
      if (status === 'restored') reseatFromStorage();
      else if (status === 'empty') {
        // their name, their city, their thresholds — before anything is drawn
        let served = null;
        try {
          const r = await fetch('/api/tenant', { credentials: 'same-origin' });
          if (r.ok) served = (await r.json()).tenant || null;
        } catch (e) {}
        freshDeskSlate(served);
      }
      if (status !== 'offline') window.CDOS_PERSIST.startAutosave();
    };

    async function enterDesktop() {
      await hydrateTenant();
      try { sessionStorage.setItem(AUTH_KEY, '1'); sessionStorage.setItem('yorkfx_staff_user', user || 'staff'); } catch (e) {}
      setStage('desktop');
      /* A desktop lands on Home, as the design file draws the main screen:
         the greeting and what needs the person, with the apps one click
         away on the dock. A phone has no Home yet (CD-95), so it still
         opens the Ledger, with the desktop and not a moment later: a
         deferred open used to land on top of whatever had just been
         clicked. */
      if (window.innerWidth <= 430) openApp(planAllows('ledger') ? 'ledger' : 'rates');
    }
    function logout() {
      /* The cookie is httpOnly, so clearing this browser does not end the
         session. Flush while it can still save, then revoke it. keepalive
         sends the revoke if the tab closes. A save that never returns must
         not leave the session open, so the revoke also runs on a timer. */
      let sent = false;
      const revoke = () => {
        if (sent) return;
        sent = true;
        try { fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin', keepalive: true }); } catch (e) {}
      };
      try {
        const ending = window.CDOS_PERSIST && window.CDOS_PERSIST.end();
        if (ending && typeof ending.then === 'function') ending.then(revoke, revoke);
        else revoke();
      } catch (e) { revoke(); }
      setTimeout(revoke, 2500);
      setStagingOn(false);
      try { sessionStorage.removeItem(AUTH_KEY); } catch (e) {}
      hydratedRef.current = false; srvUserRef.current = null; setSrvUser(null);
      // sign-out frees the till — the operator session ends with the person
      setBranches(list => list.map(b => ({ ...b, tills: (b.tills || []).map(t => t.operator === me.name ? { ...t, operator: '' } : t) })));
      setWins([]); setStage('lock');
    }

    // plan gating: which apps the active subscription unlocks. Defined BEFORE the
    // stage early-returns so closures created on the lock/station screens
    // (e.g. enterDesktop's deferred openApp) capture an initialized binding
    // rather than hitting the temporal dead zone.
    const activePlan = (settings && settings.billingPlan) || 'premium';
    /* Transfers are off unless the server explicitly allows this shop
       (CD-111). Missing or malformed capability data never enables the UI;
       the server remains authoritative and also refuses the routes. */
    const transfersOn = srvUser?.transfersAvailable === true;
    useEffect(() => { window.CDOS.transfersAvailable = transfersOn; }, [transfersOn]);
    const planAllows = (id) => {
      if (id === 'settings' || id === 'store') return true;
      if (activePlan === 'premium') return true;
      if (activePlan === 'pro') return id !== 'assistant';
      return id === 'rates' || id === 'telegraph'; // basic — rate board + Texts
    };

    if (stage === 'lock') return <SignIn
      employees={settings.employees || []}
      onSignup={() => setStage('signup')}
      onMustChange={(rec, temp, srvPlan, srvUser) => {
        if (rec._adopted) setSettings(s => ({ ...s, employees: [...(s.employees || []), { ...rec, _adopted: undefined }] }));
        if (srvPlan && rec.role === 'Owner') setSettings(s => ({ ...s, billingPlan: srvPlan }));
        markPersistRole(rec.role);
        srvUserRef.current = srvUser || null; setSrvUser(srvUser || null);
        setUser(rec.code || rec.name); setAuthRec(rec); setPwTemp(temp || null); setStage('setpass');
      }}
      onComplete={async (rec, srvPlan, srvUser) => {
        setStagingOn(!!(srvUser && srvUser.staging === true));
        if (rec._adopted) setSettings(s => ({ ...s, employees: [...(s.employees || []), { ...rec, _adopted: undefined }] }));
        if (srvPlan && rec.role === 'Owner') setSettings(s => ({ ...s, billingPlan: srvPlan }));
        markPersistRole(rec.role);
        srvUserRef.current = srvUser || null; setSrvUser(srvUser || null);
        setUser(rec.code || rec.name); setAuthRec(rec);
        await hydrateTenant(); routeAfterAuth(rec);
      }}
    />;
    if (stage === 'signup') return <OnboardWizard plan={ENTRY.plan} onBack={() => setStage('lock')} onSent={(email) => { setSignup({ email }); setStage('verify'); }} />;
    if (stage === 'verify') return <VerifySignup email={signup && signup.email} onBack={() => setStage('signup')} onVerified={(d) => { setNewDesk(d); setStage('created'); }} />;
    if (stage === 'created') return <DeskCreated desk={newDesk} onEnter={async () => {
      // adopt the new owner locally, then hydrate their brand-new (clean) desk
      // from the server before routing in — so the OS opens as THEIR instance.
      const u = (newDesk && newDesk.user) || {};
      const rec = { id: 'e_owner_' + Date.now(), code: u.id, name: u.name || 'Owner', role: 'Owner', active: true, branches: '*', home: null };
      setSettings(s => ({ ...s, employees: [...(s.employees || []).filter(e => e.code !== rec.code), rec] }));
      markPersistRole('Owner');
      srvUserRef.current = (u && u.tenantId) ? u : null; setSrvUser(u && u.tenantId ? u : null); setUser(rec.code); setAuthRec(rec);
      await hydrateTenant(); routeAfterAuth(rec);
    }} />;
    if (stage === 'setpass') return <SetPassword staffId={user} current={pwTemp && pwTemp.current} onDone={async () => { setPwTemp(null); markPersistRole(authRec && authRec.role); await hydrateTenant(); routeAfterAuth(authRec); }} onBack={() => { setPwTemp(null); setStage('lock'); }} />;
    if (stage === 'noassign') { const mgr = (settings.employees || []).find(e => e.role === 'Manager' && e.active !== false) || (settings.employees || []).find(e => e.role === 'Owner'); return <NoAssign rec={authRec} manager={mgr && mgr.name} onBack={() => setStage('lock')} />; }
    if (stage === 'station') return <StationPicker branches={branches} station={station} rec={authRec} onBack={() => setStage('lock')} onPick={(st) => { setStation(st); enterDesktop(); }} />;

    const topWin = wins.filter(w => !w.min).sort((a, b) => b.z - a.z)[0];
    const activeId = topWin ? topWin.id : null;
    const activeBase = topWin ? baseApp(topWin.id) : null;   // focused app — the one nav item allowed to show its identity colour
    const ledgerOrder = wins.filter(w => baseApp(w.id) === 'ledger');
    const metaFor = (w) => {
      const baseId = baseApp(w.id);
      const base = APPMETA[baseId] || APPMETA.ledger;
      const accent = APP_ACCENT[baseId] || CD.ink;
      const group = wins.filter(x => baseApp(x.id) === baseId);
      if (group.length > 1) {
        const idx = group.findIndex(x => x.id === w.id) + 1;
        const lp = ledgerParams[w.id];
        const extra = (baseId === 'ledger' && lp && (lp.client || lp.focusLabel)) ? ' · ' + (lp.client || lp.focusLabel) : '';
        return { ...base, accent, title: base.title + ' ' + idx + extra };
      }
      return { ...base, accent };
    };
    const canSettings = me.role === 'Owner' || perms.Teller.canSettings;
    const alertCount = alerts.str + alerts.id + alerts.rpt + jViol.length;
    const initials = me.name.split(/[ .]+/).filter(Boolean).map(x => x[0]).join('').slice(0, 2).toUpperCase();
    const _activeBranch = branches.find(b => b.id === station.branchId) || branches[0];
    const _activeTill = _activeBranch && (_activeBranch.tills || []).find(t => t.id === station.tillId);
    const stationName = _activeBranch ? _activeBranch.name : 'Front Desk 01';
    const stationTill = _activeTill ? _activeTill.name : '';
    const permsOk = (id) => {
      if (meApps && id !== 'settings' && !meApps.includes(id)) return false;
      if (id === 'dashboard' || id === 'reports' || id === 'vault' || id === 'branches') return can('canViewReports');
      if (id === 'till') return can('canViewReports') || can('canCloseDay');
      /* Settings stays off a teller's dock. They open Rates & fees from
         their profile. The panel locks what they cannot change. */
      if (id === 'settings') return me.role === 'Owner' || perms.Teller.canSettings;
      return true;
    };
    // plan gating: which apps the active subscription unlocks. Locked apps drop
    // off the dock and sit in the Store behind an upgrade paywall — the OS shell
    // is identical regardless of plan. settings/store are always reachable.
    // (activePlan / planAllows are defined above the stage early-returns.)
    // merge saved order with any apps added in code; keep only valid + permitted
    const orderedApps = (() => {
      const out = appOrder.filter((id, i) => APP_ORDER.includes(id) && appOrder.indexOf(id) === i);
      APP_ORDER.forEach(id => { if (!out.includes(id)) out.push(id); });
      return out.filter(permsOk);
    })();
    orderedRef.current = orderedApps;
    /* Home's cards are built by a plain function of what the desk already
       holds, so a test can hand it records and read the cards back. */
    const homeCards = buildHomeCards({ alertList, jViol, clients, cheques, dayClosed: !!day.closed, ratesLocked: !!locked,
      position: homeFeeds.position, floors: settings.vaultFloors, homeCcy: deskHome(), board: homeFeeds.board, autoPublish: homeFeeds.autoPublish, marketAt: homeFeeds.marketAt,
      now: clock.getTime(), dayText: (t) => { try { return new Date(t).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone: settings.timezone || 'America/Toronto' }); } catch (e) { return new Date(t).toLocaleDateString(); } },
      msbExpiry: settings.msbExpiry, msbNumber: settings.msbNumber, isOwner: me.role === 'Owner' || (srvUser && srvUser.role === 'administrator'),
      today: window.CDOS.deskDay(clock, settings.timezone || 'America/Toronto'),
      wireCode: (window.CDOS.getRegime ? window.CDOS.getRegime(settings) : {}).wireCode, largeCode: (window.CDOS.getRegime ? window.CDOS.getRegime(settings) : {}).largeCode,
      can: (id) => orderedApps.includes(id) && planAllows(id) });
    /* On the first landing of the day, once Home's cards have settled,
       Compliance opens itself for five seconds so nothing red waits
       unseen, then tucks away. It stays if the pointer is on it. */
    const peekCompliance = () => {
      if (alerts.str + alerts.id + alerts.rpt + jViol.length <= 0) return;
      setBellMenu(true);
      clearTimeout(peekTimer.current);
      peekTimer.current = setTimeout(() => { if (!(bellRef.current && bellRef.current.matches(':hover'))) setBellMenu(false); }, 5000);
    };
    const openHomeCard = (c) => {
      if (c.open === 'filing') openComplianceFiling(c.obligation);
      else if (c.open === 'client') openClientProfile(c.customer);
      else if (c.open === 'settings') openSettingsTab(c.tab || 'business');
      else openApp(c.app);
    };
    // the dock only ever shows installed apps; removed ones live in the store now
    const visibleApps = orderedApps.filter(id => (!hiddenApps.includes(id) || removingApps.includes(id)) && planAllows(id) && (id !== 'transfers' || transfersOn));

    // ---- Store sections ----
    const mkApp = (id) => ({ id, title: APPMETA[id].title, icon: APPMETA[id].icon, desc: (STORE_DESC && STORE_DESC[id]) || '' });
    const storeInstalled = orderedApps.filter(id => !hiddenApps.includes(id) && planAllows(id)).map(mkApp);
    const storeAvailable = orderedApps.filter(id => hiddenApps.includes(id) && planAllows(id)).map(mkApp);
    const storeLocked = orderedApps.filter(id => !planAllows(id)).map(mkApp);

    function renderApp(id) {
      switch (baseApp(id)) {
        /* Rates v2.5: the desk's own Rates app replaces the York FX Rate
           Board page that was framed here. The page itself stays until the
           old apps are retired. */
        case 'rates': return <Rates settings={settings} setSettings={setSettings} me={me} log={log} serverRole={srvUser ? srvUser.role : null} deals={rows} />;
        case 'telegraph': return <Telegraph settings={settings} me={me} log={log} openSettings={() => openSettingsTab('texts')} onStartTx={planAllows('ledger') ? ((tref) => { window.__cdosTqPrefill = tref; openApp('ledger'); setNewDealSignal({ n: Date.now() }); }) : null} />;
        case 'ledger': return id !== 'ledger'
          ? <Ledger {...{ rows, setRows, clients, setClients, settings, subs, beneficiaries, me, perms, log, setReceipt, client: (ledgerParams[id] || {}).client || null, setClient: () => {}, onNewDeal: quickNewDeal, openLedgerForClient, openLedgerForRefs, openClientProfile, focusSignal: ((ledgerParams[id] || {}).focusRefs) ? { refs: ledgerParams[id].focusRefs, label: ledgerParams[id].focusLabel, n: id } : undefined, rateVersion, dayClosed: day.closed, onOpenDayClose: () => openApp('till'), cheques, setCheques, chequeSchedule, onOpenCheques: () => { setChequeCaptureSig(Date.now()); openApp('cheques'); }, onOpenCompliance: () => openApp('compliance'), registerNav: registerWinNav, winId: id, onFileLCTR: openComplianceFiling, serverBacked: !!srvUser, onTillChanged: syncTillFromServer }} />
          : <Ledger {...{ rows, setRows, clients, setClients, settings, subs, beneficiaries, me, perms, log, setReceipt, client: ledgerClient, setClient: setLedgerClient, onNewDeal: quickNewDeal, newSignal: newDealSignal, searchSignal: ledgerSearch, onNewConsumed: () => setNewDealSignal(null), openLedgerForClient, openLedgerForRefs, openClientProfile, txToOpen, viewSignal: ledgerView, focusSignal: ledgerFocus, rateVersion, dayClosed: day.closed, onOpenDayClose: () => openApp('till'), cheques, setCheques, chequeSchedule, onOpenCheques: () => { setChequeCaptureSig(Date.now()); openApp('cheques'); }, onOpenCompliance: () => openApp('compliance'), registerNav: registerWinNav, winId: id, onFileLCTR: openComplianceFiling, serverBacked: !!srvUser, onTillChanged: syncTillFromServer }} />;
        case 'transfers': if (!transfersOn) return (<div style={{ padding: 28, maxWidth: 560 }} role="status">
          <h2 style={{ margin: 0, fontSize: 20, fontWeight: 800, color: CD.ink }}>Transfers are off for this shop</h2>
          <p style={{ margin: '10px 0 0', fontSize: 14, lineHeight: 1.6, color: CD.mute }}>{window.CDOS.TRANSFERS_OFF_NOTE} Nothing already recorded on this computer has been removed.</p>
        </div>); return <Transfers {...{ rows, setRows, clients, setClients, settings, me, log, beneficiaries, setBeneficiaries, corridors, setCorridors, serverBacked: !!srvUser, onTillChanged: syncTillFromServer }} />;
        case 'cheques': return <Cheques {...{ rows, setRows, clients, settings, me, log, cheques, setCheques, schedule: chequeSchedule, setSchedule: setChequeSchedule, captureSignal: chequeCaptureSig, serverBacked: !!srvUser, onTillChanged: syncTillFromServer, onRefreshCheques: refreshCheques }} />;
        case 'compliance': return <Compliance {...{ rows, setRows, clients, setClients, beneficiaries, settings, setSettings, me, serverRole: srvUser && srvUser.role, log, baseline, receipts, day, station, branches, subs, setSubs, onOpenSettings: () => openSettingsTab('compliance'), onOpenTransaction: openTransaction, onOpenClient: openClientProfile, onOpenRefs: openLedgerRefs, onOpenTransfers: () => openApp('transfers'), fileSignal: complianceFiling }} />;
        case 'clients': return <Clients {...{ rows, clients, setClients, settings, me, perms, log, openLedgerForClient, openProfileSignal: clientToOpen, beneficiaries, setBeneficiaries, corridors }} />;
        case 'dashboard': return <Dashboard serverBacked={!!srvUser} cashVersion={cashVersion} rows={rows} clients={clients} settings={settings} me={me} subs={subs} beneficiaries={beneficiaries} onOpenLedger={() => openApp('ledger')} onOpenClient={openClientProfile} openFiltered={openLedgerFiltered} onOpenApp={openApp} />;
        case 'till': return <TillDrawer rows={rows} log={log} day={day} onCloseDay={closeDay} onOpenNextDay={openNextDay} me={me} myId={srvUser && srvUser.id} canCloseDay={can('canCloseDay')} baseline={baseline} setBaseline={setBaseline} receipts={receipts} stationName={stationName} stationTill={stationTill} branches={branches} station={station} setStation={setStation} onOpenReport={openReport} settings={settings} onMoveCash={setMoveCash} onOpenVault={() => openApp('vault')} openTab={tillTab} moves={branchMoves} serverBacked={!!srvUser} cashVersion={cashVersion} onSessionSync={onTillSession} ledgerScope={ledgerScope} onSelectLedgerTill={selectLedgerTill} />;
        case 'vault': return <Vault rows={rows} me={me} log={log} baseline={baseline} receipts={receipts} setReceipts={setReceipts} settings={settings} setSettings={setSettings} branches={branches} station={station} onMoveCash={setMoveCash} onOpenBranches={() => openApp('branches')} moves={branchMoves} onOrderReceived={creditVault} onIssueTill={issueToTill} serverBacked={!!srvUser} vaultTracked={vaultTracked} onOpenVaultPosition={openVaultPosition} cashVersion={cashVersion} />;
        case 'branches': return <Branches me={me} log={log} branches={branches} setBranches={setBranches} moves={branchMoves} setMoves={setBranchMoves} station={station} setStation={setStation} gate={tillGate} settings={settings} setSettings={setSettings} onOpenTill={() => openApp('till')} onMove={srvUser ? doOsMove : null} />;
        case 'audit': return <Audit audit={audit} settings={settings} serverBacked={!!srvUser} />;
        case 'settings': return <SettingsView {...{ perms, setPerms, settings, setSettings, me, transfersOn, moreRoom: chromeCollapsed, setMoreRoom: setChromeCollapsed, serverRole: srvUser && srvUser.role, serverStaffId: srvUser && srvUser.staffId, log, tickerCfg, setTicker, branches, setBranches, branchMoves, setBranchMoves, jump: settingsJump, rows, setRows, clients, setClients, onOpenLedger: () => openApp('ledger'), askPin, reqPin, station, onSignOut: logout }} />;
        case 'calc': return <Calc settings={settings} />;
        case 'loan': return <LoanCalc />;
        case 'assistant': return <Assistant me={me} />;
        case 'reports': return <Reports rows={rows} clients={clients} settings={settings} me={me} baseline={baseline} receipts={receipts} day={day} station={station} branches={branches} openSignal={reportOpen} />;
        case 'pricing': return <Pricing settings={settings} setSettings={setSettings} me={me} log={log} serverRole={srvUser ? srvUser.role : null} />;
        case 'store': return <AppStore installed={storeInstalled} available={storeAvailable} locked={storeLocked} plan={activePlan} coming={COMING || []} onAdd={restoreApp} onRemove={removeApp} onOpen={openApp} onUpgrade={() => openSettingsTab('billing')} />;
        case 'tagged': return <Tagged {...{ rows, clients, settings, onOpen: openTransaction }} />;
        default: return null;
      }
    }

    const phonePrimary = new Set(PHONE_TABS.map(t => t.id));
    const phoneMoreNamed = new Set(PHONE_MORE.map(t => t.id));
    const phoneMoreApps = PHONE_MORE.filter(t => visibleApps.includes(t.id)).concat(
      visibleApps.filter(id => !phonePrimary.has(id) && !phoneMoreNamed.has(id)).map(id => ({ id, label: (APPMETA[id] && APPMETA[id].title) || id }))
    );
    const phoneOn = phoneMore ? 'more' : (phonePrimary.has(activeBase) ? activeBase : (activeBase ? 'more' : ''));
    /* The selected tab borrows the app's existing accent (--c on the
       dock). More has none of its own: the sheet uses the same ink as
       Till (#17140F), and an app opened from More lends More that
       app's accent. --cd-ink is #0A0A0A, which is not that ink. */
    const phoneTabColour = (id) => {
      if (id === 'more') {
        if (!phoneMore && activeBase && !phonePrimary.has(activeBase)) return APP_ACCENT[activeBase] || '#17140F';
        return '#17140F';
      }
      return APP_ACCENT[id] || '#17140F';
    };
    /* The header dot is the window-title dot. The title bar is hidden
       on a phone, so the dot sits by the shop name and follows the
       full-screen app. More's own sheet has no accent, so it uses the ink. */
    const phoneChrome = (phoneMore || !activeBase) ? 'var(--cd-ink)' : (APP_ACCENT[activeBase] || 'var(--cd-ink)');
    const shopName = settings.operatingName || settings.bizName || 'Exchange house';
    const profileButton = (slot) => (
      <div className="mb-acct-wrap" ref={slot === 'desk' ? acctRef : undefined}>
        <button className={'mb-acct' + (acctMenu ? ' on' : '')} aria-expanded={acctMenu} title="Account & profile" onClick={() => setAcctMenu(o => !o)}>
          <span className="mb-acct-av">{inits(me.name)}</span>
          <span className="mb-acct-id"><b>{me.name}</b><i>{me.role}</i></span>
          <Ic n="chev" s={13} />
        </button>
        {acctMenu && (<OverDeal from=".mb-acct-wrap">
          <div className="mb-menu acct-menu mb-menu-solid" role="menu">
            <div className="mb-menu-head">
              <span className="mb-menu-av">{inits(me.name)}</span>
              <span className="mb-menu-id"><b>{me.name}</b><span>{me.role} · {stationName}{stationTill ? ' · ' + stationTill.replace(/\s+—.*/, '') : ''}</span></span>
            </div>
            <button className="mb-menu-row" onClick={() => { openSettingsTab('account'); setAcctMenu(false); }}><Ic n="id" s={16} /> <span className="mb-menu-lbl">View profile</span></button>
            {canSettings && <button className="mb-menu-row" onClick={() => { openApp('settings'); setAcctMenu(false); }}><Ic n="gear" s={16} /> <span className="mb-menu-lbl">Account settings</span></button>}
            <div className="mb-menu-div"></div>
            {!peopleOk && <button className="mb-menu-row" onClick={() => { setAcctMenu(false); proveMe(() => { setPeopleOk(true); setAcctMenu(true); }); }}><Ic n="users" s={16} /> <span className="mb-menu-lbl">Switch person</span></button>}
            {peopleOk && <div className="mb-menu-cap">Switch account</div>}
            {peopleOk && (settings.employees && settings.employees.length ? settings.employees : STAFF).filter(s => s.active !== false).map(s => {
              /* Where a person is comes from the ledger's open till sessions
                 and nothing else. No session, no till shown: the desk does
                 not guess who is on a drawer. */
              const ids = [s.code, s.staffId, s.name].filter(Boolean).map(x => String(x).toLowerCase());
              const occ = (w) => String((window.CDOS.Backend && window.CDOS.Backend.tillOccupant ? window.CDOS.Backend.tillOccupant(w.session) : '') || '').toLowerCase();
              const on = ((ledgerScope && ledgerScope.workspaces) || []).find(w => { const o = occ(w); return o && ids.includes(o); });
              return (
              <button key={s.name} className={'mb-menu-row' + (s.name === me.name ? ' active' : '')} data-who={s.name} onClick={() => switchTo(s)}>
                <span className="mb-menu-dot">{inits(s.name)}</span>
                <span className="mb-menu-lbl">{s.name} <i>· {s.role}</i></span>
                {on && <small className="mb-who-at" data-who-till><i className="d"></i>{String(on.tillId || '')}</small>}
                {s.name === me.name && <Ic n="chev" s={13} />}
              </button>);
            })}
            {/* The design file's "Add someone to today". Adding a person,
                and their first sign-in, is what Settings, Employees already
                does, so this goes there rather than growing a second form. */}
            {(me.role === 'Owner' || me.role === 'Manager') && <div className="mb-menu-div"></div>}
            {(me.role === 'Owner' || me.role === 'Manager') && <button className="mb-menu-row" data-who-add onClick={() => { openSettingsTab('employees'); setAcctMenu(false); }}><Ic n="plus" s={16} /> <span className="mb-menu-lbl">Add someone to today <i>· Employees</i></span></button>}
          </div>
        </OverDeal>)}
      </div>
    );

    return (<div id="os" className={[lay.dock === 'left' ? 'apps-left' : '', lay.dock === 'bottom' ? 'apps-bottom' : '', lay.tick === 'off' ? 'no-ticker' : '', lay.tick === 'full' ? 'tick-full' : '', chromeCollapsed ? 'bars-off' : '', dealOpen ? 'deal-open' : '', lay.chip ? '' : 'no-till-chip', lay.text !== 'm' ? 'ts-on' : ''].filter(Boolean).join(' ')}
      style={{ '--ts': lay.text === 'xl' ? 1.18 : lay.text === 'l' ? 1.09 : 1 }} inert={stage === 'signup-welcome' ? '' : undefined} data-signup-welcome={stage === 'signup-welcome' ? 'true' : undefined}>
      {/* B · desk lock — session stays live behind a PIN. Portalled to body
          so the fixed overlay escapes the desktop's stacking context. */}
      {/* Switch person opens the hand-over on top and leaves the lock
          set. It used to clear the lock first, so "Keep the desk with me"
          opened a locked desk with no PIN. */}
      {deskLocked && !handover && ReactDOM.createPortal(<LockDesk operator={me}
        time={window.CDOS.deskTime(clock, settings.timeFormat, settings.timezone || 'America/Toronto')}
        onUnlock={() => setDeskLocked(false)}
        onSwitch={() => setHandover(true)}
        onSignout={() => { setDeskLocked(false); logout(); }} />, document.body)}
      {/* C · operator handover — pass the desk to a colleague, on the record */}
      {handover && ReactDOM.createPortal(<Handover operators={(settings.employees && settings.employees.length ? settings.employees : STAFF)} current={me}
        onCancel={() => setHandover(false)}
        onConfirm={(op, switched) => { setHandover(false); setDeskLocked(false); finishSwitch(switched, 'handover'); log && log('operator.handover', { to: op.name }); }} />, document.body)}
      {/* MENU BAR */}
      <div id="menubar">
        <div className="mb-brand-wrap" ref={brandRef}>
          <button type="button" className={'mb-brand' + (brandFolded ? ' folded' : '') + (deskMenu ? ' open' : '')} title={canSettings ? 'Settings and layout' : 'Home and layout'} aria-label={canSettings ? 'CurrencyDesk OS: settings and layout' : 'CurrencyDesk OS: home and layout'} aria-haspopup="true" aria-expanded={deskMenu} onClick={() => setDeskMenu(o => !o)}>
          <svg viewBox="12 22 172 96" style={{ height: 24, width: 'auto', display: 'block' }} aria-hidden="true">
            <mask id="mbLogoSlot"><rect x="12" y="22" width="172" height="96" fill="#fff"></rect><rect x="60" y="64.5" width="92" height="11" fill="#000"></rect></mask>
            <g mask="url(#mbLogoSlot)" fill="currentColor"><circle cx="60" cy="70" r="48"></circle><path d="M116,22 H136 A48,48 0 0 1 136,118 H116 Z"></path></g>
            <circle cx="112" cy="70" r="6.5" fill="var(--cd-green)"></circle>
          </svg>
            <span className="mb-word" aria-hidden="true">
              <span style={{ fontSize: 13.5, fontWeight: 800, letterSpacing: '0.02em' }}>CURRENCYDESK</span>
              <span style={{ fontFamily: "'Space Mono', monospace", fontSize: 9.5, fontWeight: 700, letterSpacing: '0.14em', color: 'var(--cd-green)', transform: 'translateY(-4px)', display: 'inline-block' }}>OS</span>
            </span>
          </button>
          {deskMenu && (() => {
            const ab = branches.find(b => b.id === station.branchId);
            const at = ab && (ab.tills || []).find(t => t.id === station.tillId);
            const place = ab ? ab.name : '';
            const storeOn = editApps || wins.some(w => w.id === 'store');
            return (
              <div className="mb-menu mb-menu-solid desk-menu" role="menu" aria-label={canSettings ? 'Settings and layout' : 'Home and layout'} data-desk-menu>
                <div className="dm-shop">
                  <span className="dm-av">{(place || settings.operatingName || 'D').charAt(0).toUpperCase()}</span>
                  <span className="dm-two"><b>{settings.operatingName || settings.bizName || 'This desk'}</b><i>{[place, at ? at.name.replace(/\s+\u2014.*/, '') : ''].filter(Boolean).join(' \u00b7 ')}</i></span>
                </div>
                <div className="mb-menu-div"></div>
                {/* Jakob, 11 Dec: the mark opens Settings in place of Home for
                    anyone who may open Settings. Home stays for a person who
                    cannot, so the menu never offers a door that is shut. */}
                {canSettings ? (
                <button type="button" role="menuitem" className="mb-menu-row" data-desk-settings onClick={() => { setDeskMenu(false); openApp('settings'); }}>
                  <Ic n="gear" s={16} /> <span className="mb-menu-lbl">Settings</span><small>shop &amp; desk</small>
                </button>
                ) : (
                  <button type="button" role="menuitem" className="mb-menu-row" onClick={() => { setDeskMenu(false); setWins(ws => ws.map(w => w.min ? w : { ...w, min: true })); }}>
                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.5V21h14V9.5" /><path d="M10 21v-6h4v6" /></svg>
                    <span className="mb-menu-lbl">Home</span><small>desktop</small>
                  </button>
                )}
                <div className="mb-menu-div"></div>
                <button type="button" role="menuitem" className="mb-menu-row" onClick={() => { setDeskMenu(false); toggleStore(); }}>
                  <Ic n={storeOn ? 'check' : 'storefront'} s={16} /> <span className="mb-menu-lbl">{storeOn ? 'Done arranging' : 'App Store'}</span><small>{storeOn ? 'close' : 'add & remove'}</small>
                </button>
                <div className="mb-menu-div"></div>
                {[['dock', 'Dock', { top: 'Top', left: 'Left', bottom: 'Bottom' }, 'grid4'], ['tick', 'Rate ticker', { off: 'Off', half: 'Half', full: 'Full length' }, 'swap'], ['text', 'Text size', { m: 'Standard', l: 'Large', xl: 'Larger' }, 'scroll']].map(([k, label, opts, icon]) => (
                  <React.Fragment key={k}>
                    <button type="button" role="menuitem" className={'mb-menu-row dm-dd' + (deskDrop === k ? ' open' : '')} aria-expanded={deskDrop === k} onClick={() => setDeskDrop(d => d === k ? null : k)}>
                      <Ic n={icon} s={16} /> <span className="mb-menu-lbl">{label}</span><small>{opts[lay[k]]}</small><span className="dm-chv" aria-hidden="true"><Ic n="chev" s={11} /></span>
                    </button>
                    {deskDrop === k && <div className={'dm-seg' + (k === 'dock' ? ' pics' : '')} role="group" aria-label={label}>
                      {Object.keys(opts).map(v => (
                        <button type="button" key={v} aria-pressed={lay[k] === v} className={lay[k] === v ? 'on' : ''} onClick={() => { if (chromeCollapsed && !(k === 'tick' && v === 'off')) setChromeCollapsed(false); setLay(k, v); }}>
                          {k === 'dock' && <span className={'dm-mini ' + v} aria-hidden="true"></span>}{opts[v]}
                        </button>
                      ))}
                    </div>}
                    {deskDrop === k && k === 'tick' && lay.tick !== 'off' && <><div className="dm-lab">Shows</div><div className="dm-seg" role="group" aria-label="Shows">
                      {[['spot', 'Spot'], ['sell', 'We sell'], ['buy', 'We buy']].map(([v, l]) => <button type="button" key={v} aria-pressed={lay.shows === v} className={lay.shows === v ? 'on' : ''} onClick={() => setLay('shows', v)}>{l}</button>)}
                    </div></>}
                  </React.Fragment>
                ))}
                <button type="button" role="menuitemcheckbox" aria-checked={chromeCollapsed} className="mb-menu-row" onClick={() => setChromeCollapsed(c => !c)}>
                  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3" /><path d="M21 8V5a2 2 0 0 0-2-2h-3" /><path d="M3 16v3a2 2 0 0 0 2 2h3" /><path d="M16 21h3a2 2 0 0 0 2-2v-3" /></svg>
                  <span className="mb-menu-lbl">More room</span><small>{chromeCollapsed ? 'on \u00b7 bars hidden' : 'off'}</small>
                </button>
                <div className="dm-note">Kept for each person. The same choices sit in Settings.</div>
              </div>
            );
          })()}
        </div>
        <span className="mb-sep"></span>
        <span className="mb-active">{topWin ? metaFor(topWin).title : stage === 'signup-welcome' ? 'Home' : 'Desktop'}</span>
        <div className="mb-right" style={{ marginLeft: 'auto' }}>
          <div className="mb-ops">
            <div className="mb-bell-wrap" ref={bellRef}>
              <button className={'mb-op mb-bell' + (alertCount > 0 ? ' has' : '') + (bellMenu ? ' on-bell' : '')} aria-expanded={bellMenu} title={alertCount > 0 ? `${alertCount} compliance item${alertCount === 1 ? '' : 's'} flagged` : 'No open compliance flags'} onClick={() => setBellMenu(o => !o)}>
                <Ic n="alert" s={17} />
                {alertCount > 0 && <span className="mb-bell-count">{alertCount}</span>}
              </button>
              {bellMenu && (<OverDeal from="#menubar">
                <div className="mb-menu bell-menu mb-menu-solid" role="menu">
                  <div className="bell-head">
                    <div className="bell-head-l">
                      <span className="bell-head-ic"><Ic n={alertCount > 0 ? 'alert' : 'shield'} s={16} c={alertCount > 0 ? CD.flag : CD.ink} /></span>
                      <span><b>Compliance</b><i>{alertCount > 0 ? `${alertCount} item${alertCount === 1 ? '' : 's'} need attention` : 'All clear'}</i></span>
                    </div>
                    {alertCount > 0 && <button className="bell-head-all" onClick={() => { setBellMenu(false); openApp('compliance'); }}>View all</button>}
                  </div>
                  {alertCount === 0 ? (
                    <div className="bell-empty"><Ic n="check" s={22} c={CD.green} /><span>No open flags. Reportables filed, IDs current, no structuring watch.</span></div>
                  ) : (
                    <div className="bell-body">
                      {jViol.length > 0 && (
                        <div className="bell-sec">
                          <div className="bell-cap"><span className="bell-dot sig-hi"></span>{jViol[0].authority} rules violated<i>{jViol.length}</i></div>
                          {jViol.map(v => (
                            <div key={v.id} className="bell-row tall" onClick={() => { setBellMenu(false); openSettingsTab('compliance'); }}>
                              <div className="bell-row-main">
                                <span className="bell-row-name" style={{ color: CD.flag }}>{v.label}</span>
                                <span className="bell-row-sub">{v.detail}</span>
                              </div>
                              <button className="bell-act" title="Open Compliance settings to fix this" onClick={(e) => { e.stopPropagation(); setBellMenu(false); openSettingsTab('compliance'); }}>Fix →</button>
                            </div>
                          ))}
                        </div>
                      )}
                      {alertList.rpt.length > 0 && (
                        <div className="bell-sec">
                          <div className="bell-cap"><span className="bell-dot sig-hi"></span>Unfiled reportables<i>{alertList.rpt.length}</i></div>
                          {alertList.rpt.slice(0, 4).map(it => (
                            <div key={it.id} className="bell-row" onClick={() => { setBellMenu(false); openApp('compliance'); }}>
                              <span className="bell-row-ref">{it.ref}</span>
                              <span className="bell-row-name">{it.customer}</span>
                              <span className="bell-row-tag">{it.agg ? '24h agg' : (it.kind === window.CDOS.getRegime(settings).wireCode ? 'wire' : 'over threshold')}</span>
                              <button className="bell-act" title="Open the filing worksheet" onClick={(e) => { e.stopPropagation(); setBellMenu(false); openComplianceFiling(it.obligation); }}>File {it.kind || window.CDOS.getRegime(settings).largeCode} →</button>
                            </div>
                          ))}
                          {alertList.rpt.length > 4 && <button className="bell-more" onClick={() => { setBellMenu(false); openApp('compliance'); }}>+{alertList.rpt.length - 4} more reportable{alertList.rpt.length - 4 === 1 ? '' : 's'} →</button>}
                        </div>
                      )}
                      {alertList.str.length > 0 && (
                        <div className="bell-sec">
                          <div className="bell-cap"><span className="bell-dot sig-mid"></span>Structuring watch<i>{alertList.str.length}</i></div>
                          {alertList.str.slice(0, 3).map(it => (
                            <div key={it.customer} className="bell-row tall" onClick={() => { setBellMenu(false); openApp('compliance'); }}>
                              <div className="bell-row-main">
                                <span className="bell-row-name">{it.customer}</span>
                                <span className="bell-row-sub">{it.count} just-under deal{it.count === 1 ? '' : 's'} · {fmt(it.agg, deskHome() || 'CAD')} over {settings.structuringDays}d</span>
                              </div>
                              <button className="bell-act ghost lg" title="Mark this watch reviewed — the menu stays open so you can clear several in a row" onClick={(e) => { e.stopPropagation(); ackStructuringFor(it.customer); }}>Acknowledge</button>
                            </div>
                          ))}
                          {alertList.str.length > 3 && <button className="bell-more" onClick={() => { setBellMenu(false); openApp('compliance'); }}>+{alertList.str.length - 3} more →</button>}
                        </div>
                      )}
                      {alertList.kyc.length > 0 && (
                        <div className="bell-sec">
                          <div className="bell-cap"><span className="bell-dot sig-lo"></span>KYC / ID gaps<i>{alertList.kyc.length}</i></div>
                          {alertList.kyc.slice(0, 3).map(it => (
                            <div key={it.customer} className="bell-row" onClick={() => { setBellMenu(false); openApp('compliance'); }}>
                              <span className="bell-row-name">{it.customer}</span>
                              <span className="bell-row-tag">{it.reason}</span>
                              <button className="bell-act ghost" title="Open this client to fix the ID" onClick={(e) => { e.stopPropagation(); setBellMenu(false); openClientProfile(it.customer); }}>Open client →</button>
                            </div>
                          ))}
                          {alertList.kyc.length > 3 && <button className="bell-more" onClick={() => { setBellMenu(false); openApp('compliance'); }}>+{alertList.kyc.length - 3} more →</button>}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </OverDeal>)}
            </div>
            <span className="mb-sig-sep" aria-hidden="true"></span>
            <TodayBell cards={homeCards.filter(c => c.ch === 'bell').map(c => ({ ...c, quick: quickFor(c) }))} isSkipped={homeSkipped} backAt={homeBackAt}
              dateText={(() => { const o = { weekday: 'short', day: 'numeric', month: 'short' }; try { return clock.toLocaleDateString(undefined, { ...o, timeZone: settings.timezone || 'America/Toronto' }); } catch (e) { return clock.toLocaleDateString(undefined, o); } })()}
              onOpen={openHomeCard} onSkip={skipHome} onRestore={() => saveHomeSkips({})}
              onShowCards={() => setWins(ws => ws.map(w => w.min ? w : { ...w, min: true }))} />
            <button className={'mb-op mb-op-tool' + (day.closed ? ' mb-op-off' : '')} title={day.closed ? 'Day is closed — reopen to post' : 'New transaction'} onClick={quickNewDeal}><Ic n="plus" s={17} /></button>
            <button className="mb-op mb-op-tool" title="Calculator" onClick={() => openApp('calc')}><Ic n="calcmono" s={17} /></button>
            <button className={'mb-op mb-op-tool' + (locked ? ' on' : '')} title={locked ? 'Unlock rates for this branch' : 'Lock rates for this branch'} onClick={toggleLock}><Ic n="lock" s={17} /></button>
            <button className="mb-op mb-op-tool" title="Settings" onClick={() => openApp('settings')}><Ic n="gear" s={17} /></button>
            <span className="mb-op-div"></span>
            {/* Same clock as the Audit Trail, in the desk's timezone.
                The hidden sizer is the widest reading for this mode, so
                the box does not change through the morning and a 24-hour
                desk stays the width of 23:59. */}
            {(() => {
              /* With the ticker at full length, or with More room on, the second
                 bar no longer says which till this is, so the till goes up beside
                 the clock. The stylesheet shows it only then. */
              if (stage === 'signup-welcome') return null;
              return <React.Fragment><StationSwitcher chip branches={branches} station={station} setStation={setStation} log={log} me={me} myId={srvUser && srvUser.staffId} gate={tillGate} lockTill={(ROLE_SCOPE[me.role] || 'till') === 'till' && me.role !== 'Owner'} ledgerScope={ledgerScope} onSelectLedgerTill={selectLedgerTill} onHandover={() => proveMe(() => setHandover(true))} onOpenDrawer={() => openApp('till')} /><span className="mb-till-div" aria-hidden="true"></span></React.Fragment>;
            })()}
            <span className="mb-clock"><Ic n="clock" s={12} /> <b><span className="mb-clock-face">{window.CDOS.deskTime(clock, settings.timeFormat, settings.timezone || 'America/Toronto')}</span><span className="mb-clock-sizer" aria-hidden="true">{(settings.timeFormat || '12h') === '24h' ? '23:59' : '12:45 pm'}</span></b></span>
            <span className="mb-op-div"></span>
            {profileButton('desk')}
            <div className="mb-power-wrap" ref={opMenuRef}>
              <button className={'mb-op mb-op-power' + (opMenu ? ' on' : '')} aria-expanded={opMenu} title="Session menu" onClick={() => setOpMenu(o => !o)}><Ic n="power" s={16} /></button>
              {opMenu && (
                <div className="mb-menu mb-menu-solid" role="menu">
                  {(() => {
                    const ab = branches.find(b => b.id === station.branchId);
                    const at = ab && (ab.tills || []).find(t => t.id === station.tillId);
                    return (<div className="pm-who" data-power-who>
                      <span className="dm-av round">{String(me.name || '').split(/[ .]+/).filter(Boolean).map(x => x[0]).join('').slice(0, 2).toUpperCase()}</span>
                      <span className="dm-two"><b>{me.name}</b><i>{[me.role, ab ? ab.name : '', at ? at.name.replace(/\s+\u2014.*/, '') : ''].filter(Boolean).join(' \u00b7 ')}</i></span>
                    </div>);
                  })()}
                  <div className="mb-menu-div"></div>
                  {canSettings && <button className="mb-menu-row" onClick={() => { openApp('settings'); setOpMenu(false); }}><Ic n="gear" s={16} /> <span className="mb-menu-lbl">Settings</span> <span className="mb-menu-k">⌘,</span></button>}
                  {can('canCloseDay') && <button className="mb-menu-row" onClick={() => { openApp('till'); setOpMenu(false); }}><Ic n="coins" s={16} /> <span className="mb-menu-lbl">Close out the day</span></button>}
                  <button className="mb-menu-row" onClick={() => { openApp('audit'); setOpMenu(false); }}><Ic n="shield" s={16} /> <span className="mb-menu-lbl">Audit trail</span></button>
                  <button className="mb-menu-row" onClick={() => { toggleLock(); setOpMenu(false); }}><Ic n="lock" s={16} /> <span className="mb-menu-lbl">{locked ? 'Unlock rates' : 'Lock rates'}</span></button>
                  <div className="mb-menu-div"></div>
                  <button className="mb-menu-row" onClick={() => { setOpMenu(false); setDeskLocked(true); }}><Ic n="lock" s={16} /> <span className="mb-menu-lbl">Lock desk</span></button>
                  <button className="mb-menu-row" onClick={() => { setOpMenu(false); proveMe(() => setHandover(true)); }}><Ic n="users" s={16} /> <span className="mb-menu-lbl">Switch operator</span></button>
                  <div className="mb-menu-div"></div>
                  <button className="mb-menu-row danger" onClick={() => { setOpMenu(false); if (myHeld.some(p => !p.serverId)) setDropAsk(true); else logout(); }}><Ic n="logout" s={16} /> <span className="mb-menu-lbl">Sign out</span></button>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* A baseline desk. Sign-in is not blocked. Canada's rules are not applied. */}
      {(() => {
        const disclaimer = (window.CDOS.baselineNotice && window.CDOS.baselineNotice())
          || "We don't have rules for your country yet. These are the international anti-money-laundering rules. Please check they match your country's laws.";
        const notice = (window.CDOS.rulesNotice && window.CDOS.rulesNotice())
          || (settings.baselineRules || settings.rulesUnavailable ? disclaimer : '');
        if (!notice) return null;
        return <div role="status" data-rules-notice style={{ padding: '8px 16px', background: 'var(--cd-brass-soft, #f4efe4)', color: 'var(--cd-ink)', fontSize: 13, borderBottom: '1px solid var(--cd-line)' }}>{notice}</div>;
      })()}

      {/* TENANT BAR — the exchange house using the software */}
      <div id="tenantbar" className={chromeCollapsed ? 'collapsed' : ''}>
        <div className="tenant-brand" style={{ position: 'relative' }}>
          {/* The logo and the shop name: Locations for the owner, Tills at
              this branch for everyone else (the design file's "places"). */}
          <div className="tenant-logo" role="button" tabIndex={0} data-open-places onClick={openPlaces} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openPlaces(); } }} title={me.role === 'Owner' ? 'Locations' : 'Tills at this branch'} style={{ cursor: stage === 'signup-welcome' ? 'default' : 'pointer' }}>
            {settings.logo ? <img src={settings.logo} alt="logo" style={{ maxWidth: 40, maxHeight: 34, objectFit: 'contain' }} /> : <Ic n="building" s={23} c={CD.mute} />}
          </div>
          <div className="tenant-meta">
            <span className="tenant-name" role="button" tabIndex={0} data-open-places onClick={openPlaces} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openPlaces(); } }} title={me.role === 'Owner' ? 'Locations' : 'Tills at this branch'} style={{ cursor: stage === 'signup-welcome' ? 'default' : 'pointer' }}>{settings.operatingName || settings.bizName || 'Exchange house'}</span>
            {stage === 'signup-welcome' ? <span>Open · setting up</span> : <StationSwitcher branches={branches} station={station} setStation={setStation} log={log} me={me} myId={srvUser && srvUser.staffId} gate={tillGate} lockTill={(ROLE_SCOPE[me.role] || 'till') === 'till' && me.role !== 'Owner'} ledgerScope={ledgerScope} onSelectLedgerTill={selectLedgerTill} onHandover={() => proveMe(() => setHandover(true))} onOpenDrawer={() => openApp('till')} openRef={tillsOpenRef} />}
          </div>
          {placesOpen && <LocationsPop branches={branches} station={station} onClose={() => setPlacesOpen(false)} onTills={() => { setPlacesOpen(false); setTimeout(() => tillsOpenRef.current && tillsOpenRef.current(), 0); }} onGo={(b) => { setPlacesOpen(false); setPlaceAsk(b); }} />}
          {placeAsk && window.CDOS.ChangeLocationAsk && React.createElement(window.CDOS.ChangeLocationAsk, { here: (() => { const hb = branches.find(b => b.id === station.branchId); return hb ? hb.name : 'this location'; })(), onCancel: () => setPlaceAsk(null), onSignOut: () => { log && log('Change of location asked', placeAsk.name); setPlaceAsk(null); logout(); } })}
        </div>
        <div className="tenant-right">
          {stage !== 'signup-welcome' && <Ticker locked={locked} cfg={tickerCfg} book={lockedBook} canLock={canLock} onSetLock={setRatesLock} lockUntil={lockUntil}
            shows={lay.shows} onShows={(v) => setLay('shows', v)} timeText={(t) => window.CDOS.deskTime(new Date(t), settings.timeFormat, settings.timezone || 'America/Toronto')}
            feedLine={homeFeeds.marketAt ? { provider: homeFeeds.provider ? String(homeFeeds.provider).replace(/^./, c => c.toUpperCase()) : 'Rate Board feed', text: 'last pull ' + window.CDOS.deskTime(new Date(homeFeeds.marketAt), settings.timeFormat, settings.timezone || 'America/Toronto') + (homeFeeds.autoPublish ? ' \u00b7 the board follows it' : ' \u00b7 the board does not follow it') } : null}
            onOpenRates={() => openApp(planAllows('pricing') ? 'pricing' : 'rates')} />}
        </div>
      </div>

      {/* PHONE HEADER — shop, till, profile. Hidden above 430px.
          It follows the tenant name in the document so a desktop
          lookup of the shop name finds the visible one first. */}
      <header className="phone-head" style={{ '--c': phoneChrome }}>
        <div className="phone-shop"><i className="phone-appdot" aria-hidden="true" /><span className="phone-shop-name">{shopName}</span></div>
        <div className={'phone-till' + (day.closed ? ' is-closed' : '')}>
          <i className="phone-till-dot" />
          <span>{stage === 'signup-welcome' ? 'Open · setting up' : day.closed ? 'Till closed' : 'Till open'}</span>
        </div>
        {profileButton('phone')}
      </header>

      {/* APP SUB-BAR */}
      <div id="appbar" ref={appbarRef} className={(editApps ? 'editing' : '') + (chromeCollapsed ? ' collapsed' : '')}>
        {visibleApps.map(id => {
          const w = wins.find(x => x.id === id);
          const removing = removingApps.includes(id);
          const alertN = alerts.str + alerts.id + alerts.rpt + jViol.length;
          const cls = 'app-btn' + (w ? ' open' : '') + (w && w.min ? ' min' : '')
            + (editApps && !removing ? ' jiggle' : '') + (removing ? ' removing' : '') + (dragApp === id ? ' dragging' : '') + (activeBase === id ? ' is-active' : '');
          return (<div key={id} data-app={id} className={cls}
            style={{ '--c': APP_ACCENT[id] || CD.ink, ...(editApps ? { animationDelay: (APP_ORDER.indexOf(id) % 5) * -0.11 + 's' } : {}) }}
            onClick={() => { if (!editApps) openApp(id); }}>
            {editApps && <button className="app-badge remove" title="Remove from dock — moves to the Store" onClick={(e) => { e.stopPropagation(); animateRemove(id); }}><Ic n="minus" s={13} c="var(--cd-on-ink)" /></button>}
            <span className="ai" style={stage === 'signup-welcome' ? { opacity: .35 } : undefined}><Ic n={stage === 'signup-welcome' ? 'lock' : APPMETA[id].icon} s={22} c={APP_ACCENT[id] || CD.ink} />{id === 'ledger' && alertN > 0 ? <span className="dock-badge" title={`${alertN} flagged — click to view`} onClick={(e) => { if (!editApps) { e.stopPropagation(); jumpAlerts(); } }}>{alertN}</span> : null}</span>
            <span className="al">{APPMETA[id].title}</span>
            {editApps && <span className="app-grip" title="Drag to reorder" onPointerDown={(e) => startAppDrag(e, id)}><Ic n="grip" s={16} c={CD.mute} /></span>}
          </div>);
        })}
        <div className="appbar-spacer"></div>
      </div>

      {/* DESKTOP */}
      <div id="desktop">
        {stage === 'signup-welcome' && signupHomeRef.current ? <window.CDOS.SignupHome tenant={signupHomeRef.current} owner={me.name} /> : <div className="desk-watermark"><div className="big">CD·OS</div>the operating system for exchange houses</div>}
        {stage !== 'signup-welcome' && !wins.some(w => !w.min) && <DeskHome who={me.name} role={me.role} now={clock} tz={settings.timezone || 'America/Toronto'}
          place={(branches.find(b => b.id === station.branchId) || {}).name || ''} cards={homeCards} onOpen={openHomeCard} isSkipped={homeSkipped} onSkip={skipHome} onRestore={() => saveHomeSkips({})} onSettled={peekCompliance} />}
        {wins.map(w => w.min ? null : (
          <Win key={w.id} win={w} meta={metaFor(w)} active={w.id === activeId} nav={winNav[w.id]}
            onFocus={focusWin} onClose={closeWin} onMin={minWin} onZoom={zoomWin} onDrag={moveWin} onResize={sizeWin} onRestore={restoreWin} onSnap={snapWin} onAdd={duplicateWin}>
            {renderApp(w.id)}
          </Win>
        ))}
        {stage !== 'signup-welcome' && <DeskTools dayClosed={!!day.closed} can={(id) => orderedApps.includes(id) && planAllows(id)}
          onNewDeal={quickNewDeal} onContact={() => setAddContactOpen(true)} onOpen={openApp} onSearch={() => setSearchOpen(true)}
          held={myHeld.map(p => ({ id: p.id, customer: p.held.customer, label: dealLabel(p.held) }))} heldKeep={heldKeep} onPickUp={pickUpDeal} onDrop={(id) => dropDeal(id, true)}
          till={(() => {
            const ab = branches.find(b => b.id === station.branchId);
            const at = ab && (ab.tills || []).find(t => t.id === station.tillId);
            const toTab = (tab) => () => { setTillTab({ tab, n: Date.now() }); openApp('till'); };
            const rows2 = [{ label: 'Count the drawer', run: toTab('count') }];
            if (ab && at) rows2.push({ label: 'Move cash from the vault', hint: 'float', run: () => setMoveCash({ kind: 'issue', bId: ab.id, tId: at.id }) });
            rows2.push({ label: 'Hand over to another teller', hint: 'PIN', run: () => proveMe(() => setHandover(true)) });
            if (can('canCloseDay')) rows2.push({ label: day.closed ? 'Reopen or review the day' : 'Reconcile and close the day', run: toTab('reconcile') });
            return { name: at ? at.name.replace(/\s+\u2014.*/, '') : '', place: ab ? ab.name : '', rows: rows2 };
          })()} />}
        {/* One mounted form for each deal, open or on hold. The form is the
            coded New transaction, unchanged in how it prices and posts. */}
        {stage === 'desktop' && window.CDOS.TxModal && dealPops.map(p => React.createElement(window.CDOS.TxModal, {
          key: p.id, rows, clients, setClients, setRows, settings, me, log, rateVersion, cheques, setCheques, chequeSchedule,
          onOpenCheques: () => { setChequeCaptureSig(Date.now()); openApp('cheques'); },
          serverBacked: !!srvUser, onServerPosted: refreshLedgerFromServer,
          prefillClient: p.prefill || undefined, prefillDeal: p.prefillDeal || undefined,
          deskPop: true, parked: !!p.held || p.by !== me.name, onHold: (sum) => holdDeal(p.id, sum),
          onClose: () => dropDeal(p.id), onDone: (txId) => { dropDeal(p.id); openTransaction(txId); },
        }))}
        {dropAsk && <div className="cd-ask-scrim" role="presentation" onMouseDown={() => setDropAsk(false)}>
          <div role="alertdialog" aria-label="Deals on hold" className="cd-ask" onMouseDown={e => e.stopPropagation()} data-held-ask>
            <b>{(n => n === 1 ? 'One deal on hold was not saved' : n + ' deals on hold were not saved')(myHeld.filter(p => !p.serverId).length)}</b>
            <p>The desk could not keep {myHeld.filter(p => !p.serverId).length === 1 ? 'it' : 'them'} on the server, so signing out drops {myHeld.filter(p => !p.serverId).length === 1 ? 'it' : 'them'}. Nothing was posted and no cash moved.</p>
            <div className="cd-ask-row">
              <button type="button" className="cd-ask-no" onClick={() => setDropAsk(false)}>Stay</button>
              <button type="button" className="cd-ask-yes" onClick={() => { setDropAsk(false); myHeld.filter(p => !p.serverId).forEach(p => dropDeal(p.id, true)); logout(); }}>Sign out anyway</button>
            </div>
          </div>
        </div>}
        {searchOpen && stage !== 'signup-welcome' && !deskLocked && <DeskSearch rows={rows} flags={flags} clients={clients}
          seeDeals={orderedApps.includes('ledger') && planAllows('ledger')} seeClients={orderedApps.includes('clients') && planAllows('clients')}
          apps={visibleApps.map(id => ({ id, title: (APPMETA[baseApp(id)] || {}).title || id, icon: (APPMETA[baseApp(id)] || {}).icon || 'grid4' }))}
          actions={[{ title: 'New deal', sub: 'Start an exchange or a transfer', run: quickNewDeal }, { title: 'Add a verified contact', sub: 'Put a customer and their ID on file', run: () => setAddContactOpen(true) }, { title: 'Lock the desk', sub: 'Your PIN brings it back', run: () => setDeskLocked(true) }]}
          onApp={openApp} onClient={openClientProfile} onClientDeals={openLedgerForClient} onNewDealFor={quickNewDeal} attention={homeCards} onAttention={openHomeCard}
          onDeals={(words) => { setLedgerClient(null); setLedgerSearch({ q: words, n: Date.now() }); openApp('ledger'); }}
          onClose={() => setSearchOpen(false)} />}
        {phoneMore && (
          <div id="phone-more" role="dialog" aria-label="More">
            {phoneMoreApps.length === 0 && <p className="phone-more-empty">No other apps for this role.</p>}
            {phoneMoreApps.map(a => (
              <button key={a.id} type="button" className="phone-more-row" data-phone-app={a.id} onClick={() => openApp(a.id)}>
                <span className="phone-more-ico"><Ic n={(APPMETA[a.id] && APPMETA[a.id].icon) || 'grid4'} s={22} /></span>
                <span className="phone-more-name">{a.label}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div id="phone-dock">
        <nav id="phonebar" aria-label="Desk">
          {PHONE_TABS.map(t => (
            <button key={t.id} type="button" className={'phone-tab' + (phoneOn === t.id ? ' is-on' : '')} data-phone-app={t.id} aria-current={phoneOn === t.id ? 'page' : undefined} style={{ '--c': phoneTabColour(t.id), '--brand-primary': phoneTabColour(t.id) }} onClick={() => openApp(t.id)}>
              <Ic n={stage === 'signup-welcome' ? 'lock' : t.icon || APPMETA[t.id].icon} s={22} />
              <span className="lbl">{t.label}</span>
            </button>
          ))}
          <button type="button" className={'phone-tab' + (phoneOn === 'more' ? ' is-on' : '')} data-phone-app="more" aria-current={phoneOn === 'more' ? 'page' : undefined} style={{ '--c': phoneTabColour('more'), '--brand-primary': phoneTabColour('more') }} onClick={() => setPhoneMore(v => !v)}>
            <Ic n="grid4" s={22} />
            <span className="lbl">More</span>
          </button>
        </nav>
      </div>

      {receipt && <ReceiptModal row={receipt} settings={settings} onClose={() => setReceipt(null)} />}
      {pinGate && window.CDOS.PinPrompt && <window.CDOS.PinPrompt {...pinGate} onOk={(result) => { const f = pinGate.onOk; setPinGate(null); if (f) f(result); }} onCancel={() => setPinGate(null)} />}
      {moveCash && _ST.MoveModal && React.createElement(_ST.MoveModal, { branches, station, preset: moveCash, onClose: () => setMoveCash(null), onMove: doOsMove })}
      {addContactOpen && window.CDOS.KYC && window.CDOS.KYC.NewContactFlow &&
        <window.CDOS.KYC.NewContactFlow by={me.name} setClients={setClients} onClose={() => setAddContactOpen(false)} onDone={() => setAddContactOpen(false)} />}
      {/* First sign-in. Mounted only on the desk, after the lock and the
          station picker, so it never talks over a screen the person has
          not reached yet. `paused` hides it under the PIN, the lock, and
          a handover without forgetting the step they were on. A switch
          or a handover passes arrival so the tour stays shut and is not
          marked done. */}
      {stage !== 'signup-welcome' && window.CDOS.FirstRun && <window.CDOS.FirstRun
        role={me.role}
        staffId={(srvUser && srvUser.id) || user || (me && me.name)}
        apps={visibleApps}
        clients={clients}
        openApp={openApp}
        openClient={openClientProfile}
        paused={!!(deskLocked || handover || pinGate)}
        arrival={tourArrival}
      />}
    </div>);
  }

  window.CDOS_App = App;
})();
