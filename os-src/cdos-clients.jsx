/* ============================================================
   CurrencyDesk OS — Clients & KYC
   A proper contact book for a money-services business. Each client
   is an individual or a corporation with full KYC: ID, contact,
   date of birth / incorporation, address, occupation / nature of
   business, a contact photo (separate from the ID document image),
   a photo gallery, notes and risk rating.

   Interaction:
     • single click  → QuickCard popup (key info, update ID, view txns)
     • double click  → full Profile page (everything + transaction
                        history + one-touch printable client report)

   Clients created inline from the Ledger's New-Transaction flow show
   up here automatically (records are merged with the contact store).
   ============================================================ */
(function () {
  const { useState, useMemo, useRef, useEffect } = React;
  const { CD, Ic, fmt, num, crossRate, businessDate, deskPack, reportingLimit } = window.CDOS;
  /* THE DESK'S OWN MONEY.

     Every money figure in this file — a client's lifetime volume, the fees
     they have paid, the structuring aggregate on a compliance banner, and
     the printed client report's four headline tiles — was formatted as
     Canadian dollars. Home currency belongs to the jurisdiction pack.

     `homeOf` returns NULL rather than a number when the desk's books are
     kept in a currency the browser's rate board cannot convert into: the
     board is quoted in units per CANADIAN dollar (`PER_CAD`), so it can
     only produce this total for a Canadian desk. Elsewhere the figure is
     absent and says so — see docs/ABSENT_FIGURES.md. */
  const homeCcy = () => { const p = deskPack(); return (p && p.homeCurrency) || (reportingLimit(null) || {}).currency || null; };
  const computeFlags = window.CDOS.computeFlags;
  /* The ID-type catalogue the server also checks against. A health card
     is in it so a stored one can be named, and is never accepted as ID:
     its number is not shown, searched, or sent. */
  const IDT = window.CDOS.idTypes();
  const isHealthType = (type) => IDT.isHealthCardType(type);
  // render overlays at the document root so the window's stacking context
  // (and the rate ticker at z-360) can never occlude them
  const Portal = ({ children }) => ReactDOM.createPortal(children, document.body);

  /* ============================================================
     THE CUSTOMER FILE IS NOT IN THIS BROWSER ANY MORE

     It used to be. `cdos_clients_v1`, in localStorage, keyed BY THE
     CUSTOMER'S NAME — which meant two people called David Chen were one
     file, correcting a spelling orphaned a person's history, the second
     till was a different shop, and the passport scans inside it were the
     largest single contributor to a four-megabyte saving ceiling that,
     when reached, stopped this desk saving ANYTHING.

     The record now lives on the server, keyed by an id that is never a
     name, scoped to the legal entity so every counter and every branch
     sees it. See server/src/clients/records.ts and
     docs/CLIENT_RECORDS.md.

     WHAT THE OLD `clients` OBJECT IS NOW. It is a PROJECTION of what the
     server holds, in the shape the screens that have not moved yet still
     read — the Ledger, the transaction modal, compliance, reports, the
     dashboard. Those files are not being rewritten in this change and
     must not break, so the server record is flattened back into the old
     name-keyed form on every load and handed to `setClients`.

     Two rules that projection obeys, and both matter:

       • It never DELETES anything it did not put there. A record the
         server has never heard of — created on a desk with no ledger
         database, or before this change — stays exactly where it is.
       • It drops a scan only when the SERVER holds that scan. That is
         the byte weight that was breaking saving, and it is the one
         thing this projection is allowed to take away.

     A desk that cannot reach these routes keeps the browser-only store
     it has always had, silently, because that is what it had yesterday.
     A desk that reaches them and gets a fault says so, because a shared
     record quietly falling back to a private one is the failure nobody
     notices until two tills disagree.
     ============================================================ */
  const ClientRecords = (function () {
    const api = () => (window.CDOS.Backend && window.CDOS.Backend.Clients) || null;
    let records = null;          // server records, or null before any answer
    let mode = 'unknown';        // 'unknown' | 'server' | 'local'
    let trouble = '';            // a fault worth a sentence on screen
    let inflight = null;
    let listeners = [];

    const key = (name) => String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();
    const announce = () => listeners.slice().forEach(fn => { try { fn(); } catch (e) {} });

    function load(force) {
      const client = api();
      if (!client) { mode = 'local'; announce(); return Promise.resolve(null); }
      if (inflight && !force) return inflight;
      inflight = client.list().then(body => {
        records = body.clients || [];
        mode = 'server';
        trouble = '';
        return records;
      }).catch(err => {
        records = null;
        mode = 'local';
        /* 401 / 403 / a route that is not there are all "this desk is
           not server-backed", which is an ordinary state. A 5xx is a
           fault, and a fault that silently degrades to a private store
           is how two tills come to hold different customers without
           anybody being told. */
        trouble = (err && err.status >= 500)
          ? 'CurrencyDesk could not load this desk’s customer records from the server. What is on screen is this browser’s own copy, and it is not shared with the other tills.'
          : '';
        return null;
      }).then(result => { inflight = null; announce(); return result; });
      return inflight;
    }

    const all = () => records || [];
    const byId = (clientId) => all().filter(r => r.clientId === clientId)[0] || null;
    /* Every client whose CURRENT name or any ALIAS matches. More than
       one is a legitimate answer — two people share a name — and the
       caller is expected to say so rather than silently pick one. */
    const byName = (name) => {
      const want = key(name);
      return all().filter(r => key(r.legalName) === want
        || (r.aliases || []).some(a => key(a.alias) === want));
    };

    /* An identity document, where one was described. The desk's flat
       `idType` / `idNum` / `photo` fields are three different things now
       — a document, its number and a picture of it — and this is where a
       caller who still holds them as one object gets them filed
       correctly. */
    async function applyDocument(clientId, rec) {
      const client = api();
      if (!client || !clientId) return;
      if (!rec || (!rec.idType && !rec.idNum && !rec.photo)) return;
      /* A health card is not ID and the server refuses one. A copy this
         browser still holds is not sent. */
      if (isHealthType(rec.idType)) return;
      await client.addDocument(clientId, {
        docType: rec.idType || 'Not stated',
        docNumber: rec.idNum || null,
        issuedOn: rec.idIssued || null,
        expiresOn: rec.idExpiry || null,
        isPrimary: true,
        scanDataUrl: rec.photo || null,
      });
    }

    /* The server's records, flattened into the old name-keyed shape and
       laid over whatever the browser already had. */
    function project(previous) {
      const client = api();
      if (mode !== 'server' || !client || !records) return previous;
      const next = Object.assign({}, previous || {});
      /* A record that was renamed on the server leaves a stale entry
         under its old name here. The alias rows are exactly what
         identifies it, which is the reason they exist. */
      records.forEach(record => {
        (record.aliases || []).forEach(alias => {
          if (key(alias.alias) !== key(record.legalName)) delete next[alias.alias];
        });
      });
      records.forEach(record => {
        next[record.legalName] = client.toDeskRecord(record, (previous || {})[record.legalName] || {});
      });
      return next;
    }

    return {
      load,
      all,
      byId,
      byName,
      project,
      key,
      mode: () => mode,
      trouble: () => trouble,
      serverBacked: () => mode === 'server',
      subscribe(fn) { listeners.push(fn); return () => { listeners = listeners.filter(f => f !== fn); }; },
      /* Open a file on somebody, from a screen that is not this one —
         the new-contact flow in cdos-kyc.jsx runs at the till and from
         the transaction modal, and a contact made there used to exist in
         one browser and nowhere else.

         It ALWAYS creates. It deliberately does not attach to an
         existing record with the same name, and that is the whole
         subject of this change: silently folding a second David Chen
         into the first one's file is precisely the defect being
         removed. Somebody who reaches for "add a new contact" is saying
         this is a new person; the record comes back knowing who else
         shares the name and the profile says so on screen. Choosing an
         EXISTING customer is what the picker is for.

         Returns the created record, or null when this desk is not
         server-backed. */
      async open(name, deskRecord, opts) {
        const client = api();
        if (!client || mode === 'local') return null;
        const rec = deskRecord || {};
        const created = await client.create(Object.assign(
          { legalName: String(name).trim(), kind: rec.kind === 'corporate' ? 'business' : 'individual' },
          client.fromDeskFields(rec)));
        /* Add contact closes as soon as create answers. Record the ID
           still waits, and the document is stored before the list is read. */
        if (opts && opts.wait === false) {
          void applyDocument(created.clientId, rec).then(() => load(true)).catch((err) => {
            trouble = (err && err.message) || "The ID was not saved on this contact.";
            announce();
          });
          return created;
        }
        await applyDocument(created.clientId, rec);
        await load(true);
        return created;
      },
      /* Fold what a verification read off the document into a file that
         already exists — the same record, not a second one. */
      async record(clientId, deskRecord) {
        const client = api();
        if (!client || mode === 'local' || !clientId) return null;
        const rec = deskRecord || {};
        const changes = client.fromDeskFields(rec);
        const updated = Object.keys(changes).length ? await client.update(clientId, changes) : null;
        await applyDocument(clientId, rec);
        await load(true);
        return updated;
      },
    };
  })();

  /* Redraw whenever the server record changes under us. */
  function useClientRecords() {
    const [, bump] = useState(0);
    useEffect(() => ClientRecords.subscribe(() => bump(n => n + 1)), []);
    return ClientRecords;
  }

  /* ---- changing a customer file --------------------------------------

     One object, so that every editor on this screen writes through the
     same place and none of them has to know whether this desk is
     server-backed.

     The routing is the interesting part, and it is the identifying /
     signal split showing through into the UI. The old editors treat a
     customer as ONE flat object — `idType` sits next to `occupation`
     next to `photo` — because the blob was one flat object. It is not
     one thing any more: the person, their identity DOCUMENTS and the
     PICTURES of those documents are three tables with three different
     retention answers, and `field()` below is where a screen that has
     not caught up gets sent to the right one.

     What is deliberately still local: the extra photo gallery and the
     ledger ids the till caches. Supporting files (proof of address,
     source of funds, corporate filings) go to the server. A gallery
     picture is not a paper filed for the customer, and it is not this
     change. */
  const stampToday = () => window.CDOS.deskDay(Date.now(), (window.CDOS.branchZone && window.CDOS.branchZone()) || 'America/Toronto');
  function clientWriter({ name, rec, setClients, reload, onError }) {
    const api = (window.CDOS.Backend && window.CDOS.Backend.Clients) || null;
    rec = rec || {};
    const clientId = rec.clientId;
    const onServer = !!(api && clientId && ClientRecords.serverBacked());
    const localSet = (k, v) => setClients(c => ({ ...c, [name]: { ...(c[name] || {}), [k]: v, updatedAt: stampToday() } }));
    /* Every server write refreshes and every failure is SAID. A save
       that failed into a swallowed catch, while the screen went on
       showing the new value, is the shape of defect this project keeps
       finding — the teller believes the file is updated and the next
       till sees the old one. */
    const send = (run) => Promise.resolve()
      .then(run)
      .then(() => reload(true))
      .catch(e => onError((e && e.message) || 'CurrencyDesk could not save that change. Nothing was saved.'));

    const extraDoc = (i) => (rec.ids || [])[i] || {};
    /* A health card as the primary is not edited: the server refuses
       that. Typing an ID on such a file adds a new primary document and
       the health card stays on the file beside it, not accepted. */
    const healthPrimary = isHealthType(rec.idType);
    const primaryId = healthPrimary ? null : rec.primaryDocumentId;
    const typeOnFile = healthPrimary ? '' : rec.idType;

    function field(k, v) {
      if (!onServer) return localSet(k, v);
      const DOC = api.DOCUMENT_FIELDS;
      if (DOC[k]) {
        const patch = {}; patch[DOC[k]] = v || null;
        if (primaryId) return send(() => api.updateDocument(clientId, primaryId, patch));
        /* Typing a document's details when the file has none is how a
           document gets created — the same gesture the old flat editor
           made, landing in the right table. */
        return send(() => api.addDocument(clientId, Object.assign(
          { docType: k === 'idType' ? (v || 'Not stated') : (typeOnFile || 'Not stated'), isPrimary: true },
          k === 'idType' ? {} : patch)));
      }
      if (k === 'photo') {
        if (!v) return rec.primaryDocumentId && rec.primaryHasScan
          ? send(() => api.removeDocumentScan(clientId, rec.primaryDocumentId))
          : localSet(k, null);
        return scan(v);
      }
      if (k === 'avatar') {
        return v ? send(() => api.setPhotograph(clientId, v)) : localSet(k, null);
      }
      const changes = api.fromDeskFields({ [k]: v });
      /* Nothing this record has a column for — the gallery, cached
         ledger ids. Still the browser's. A supporting file is not a
         field of the person; it has its own calls below. */
      if (!Object.keys(changes).length) return localSet(k, v);
      return send(() => api.update(clientId, changes));
    }

    function addFile(file) {
      const stamp = stampToday();
      return Promise.resolve(window.CDOS.intakeAttachment(file)).then(taken => {
        if (!taken.ok) { onError(taken.why); return; }
        const label = (file.name || 'Document').replace(/\.[^.]+$/, '') || 'Document';
        if (!onServer) {
          setClients(c => {
            const cur = c[name] || {};
            const docs = (cur.docs || []).concat({
              label, fileName: file.name || '', mime: file.type || '', file: taken.dataUrl, addedAt: stamp,
            });
            return { ...c, [name]: { ...cur, docs, updatedAt: stamp } };
          });
          return;
        }
        return send(() => api.addFile(clientId, { label, fileName: file.name || '', dataUrl: taken.dataUrl }));
      });
    }

    /* A paper that is still only in this browser — the migration could
       not read it, or it was added before this screen talked to the
       server. Posting it is what puts it on the customer's file. */
    function keepFile(doc) {
      if (!onServer || !doc || !doc.file) return;
      return send(() => api.addFile(clientId, {
        label: doc.label || 'Document',
        fileName: doc.fileName || '',
        dataUrl: doc.file,
      }));
    }

    function renameFile(doc, label) {
      const next = String(label || '').trim();
      if (!next || next === (doc.label || '')) return;
      if (!onServer || !doc.fileId) {
        const i = (rec.docs || []).indexOf(doc);
        if (i < 0) return;
        return setClients(c => {
          const cur = c[name] || {};
          const docs = (cur.docs || []).slice();
          docs[i] = { ...(docs[i] || {}), label: next };
          return { ...c, [name]: { ...cur, docs, updatedAt: stampToday() } };
        });
      }
      return send(() => api.renameFile(clientId, doc.fileId, next));
    }

    function removeFile(doc) {
      if (!onServer || !doc.fileId) {
        const i = (rec.docs || []).indexOf(doc);
        if (i < 0) return;
        return setClients(c => {
          const cur = c[name] || {};
          const docs = (cur.docs || []).slice();
          docs.splice(i, 1);
          return { ...c, [name]: { ...cur, docs, updatedAt: stampToday() } };
        });
      }
      return send(() => api.removeFile(clientId, doc.fileId));
    }

    function scan(dataUrl) {
      if (!onServer) return localSet('photo', dataUrl);
      if (primaryId)
        return send(() => api.updateDocument(clientId, primaryId, { scanDataUrl: dataUrl }));
      return send(() => api.addDocument(clientId, {
        docType: typeOnFile || 'Not stated', isPrimary: true, scanDataUrl: dataUrl,
      }));
    }

    function addId() {
      if (!onServer) return setClients(c => { const cur = c[name] || {}; return { ...c, [name]: { ...cur, ids: (cur.ids || []).concat({ type: '', num: '', issued: '', expiry: '', photo: null }), updatedAt: stampToday() } }; });
      /* 'Not stated' rather than a guessed type. A document this desk
         has asserted is a passport, because the form needed a default,
         is a worse record than one that says nobody has said yet. */
      return send(() => api.addDocument(clientId, { docType: 'Not stated', isPrimary: false }));
    }

    function setId(i, k, v) {
      if (!onServer) return setClients(c => { const cur = c[name] || {}; const ids = (cur.ids || []).slice(); ids[i] = { ...(ids[i] || {}), [k]: v }; return { ...c, [name]: { ...cur, ids, updatedAt: stampToday() } }; });
      const document = extraDoc(i);
      if (!document.documentId) return;
      const columns = { type: 'docType', num: 'docNumber', issued: 'issuedOn', expiry: 'expiresOn' };
      if (k === 'photo') {
        return v
          ? send(() => api.updateDocument(clientId, document.documentId, { scanDataUrl: v }))
          : send(() => api.removeDocumentScan(clientId, document.documentId));
      }
      if (!columns[k]) return;
      const patch = {}; patch[columns[k]] = v || null;
      return send(() => api.updateDocument(clientId, document.documentId, patch));
    }

    function rmId(i) {
      if (!onServer) return setClients(c => { const cur = c[name] || {}; const ids = (cur.ids || []).slice(); ids.splice(i, 1); return { ...c, [name]: { ...cur, ids, updatedAt: stampToday() } }; });
      const document = extraDoc(i);
      if (!document.documentId) return;
      return send(() => api.removeDocument(clientId, document.documentId));
    }

    return { onServer, clientId, field, scan, addId, setId, rmId, addFile, keepFile, renameFile, removeFile, localSet };
  }

  /* Photo affordance — a badge that opens a small menu: take a photo (live
     camera) or upload one. onPhoto receives a data-URL string either way. */
  function PhotoCaptureMenu({ onPhoto, badge, title }) {
    const [menu, setMenu] = useState(false);
    const [cam, setCam] = useState(false);
    const [camErr, setCamErr] = useState('');
    const videoRef = useRef(null);
    const streamRef = useRef(null);
    const wrapRef = useRef(null);
    const btnRef = useRef(null);
    const menuRef = useRef(null);
    const [pos, setPos] = useState(null);
    const openMenu = () => { const r = btnRef.current && btnRef.current.getBoundingClientRect(); if (r) setPos({ left: r.left + r.width / 2, top: r.bottom + 6 }); setMenu(m => !m); };
    const closeCamera = () => { if (streamRef.current) { streamRef.current.getTracks().forEach(t => t.stop()); streamRef.current = null; } setCam(false); };
    const openCamera = async () => {
      setMenu(false); setCamErr(''); setCam(true);
      try {
        const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 1280 } }, audio: false });
        streamRef.current = s;
        const attach = () => { if (videoRef.current) { videoRef.current.srcObject = s; videoRef.current.play().catch(() => {}); } else setTimeout(attach, 30); };
        attach();
      } catch (e) { setCamErr(e && e.name === 'NotAllowedError' ? 'Camera access was blocked. Allow it in your browser, or upload a photo instead.' : 'No camera available on this device. Upload a photo instead.'); }
    };
    /* Both ways in go through the same ceiling. A camera frame is already
       a data URL and still wants downscaling — a 1280-wide sensor frame is
       not small — and an uploaded phone photo is the case that could stop
       the whole desk saving. See intakeIdImage in cdos-base.jsx. */
    const capture = async () => {
      const v = videoRef.current; if (!v || !v.videoWidth) return;
      const cv = document.createElement('canvas'); cv.width = v.videoWidth; cv.height = v.videoHeight;
      cv.getContext('2d').drawImage(v, 0, 0);
      onPhoto(await window.CDOS.shrinkDataUrl(cv.toDataURL('image/jpeg', 0.85)));
      closeCamera();
    };
    const onFile = async (file) => {
      if (!file) return;
      setMenu(false);
      const taken = await window.CDOS.intakeIdImage(file);
      if (!taken.ok) { setCamErr(taken.why); return; }
      onPhoto(taken.dataUrl);
    };
    useEffect(() => () => closeCamera(), []);
    useEffect(() => { if (!menu) return; const h = (e) => { if (wrapRef.current && wrapRef.current.contains(e.target)) return; if (menuRef.current && menuRef.current.contains(e.target)) return; setMenu(false); }; window.addEventListener('mousedown', h); return () => window.removeEventListener('mousedown', h); }, [menu]);
    return (<span ref={wrapRef} className="relative" style={{ lineHeight: 0 }}>
      <button ref={btnRef} onClick={openMenu} title={title || 'Set photo'} className="grid place-items-center cursor-pointer" style={badge}><Ic n="camera" s={12} c="var(--cd-on-ink)" /></button>
      {menu && pos && <Portal><div ref={menuRef} style={{ position: 'fixed', top: pos.top, left: pos.left, transform: 'translateX(-50%)', zIndex: 10001, background: CD.paper, border: `1px solid ${CD.line}`, borderRadius: 10, boxShadow: '0 14px 34px -10px var(--cd-scrim)', padding: 4, width: 172 }}>
        <button onClick={openCamera} className="w-full flex items-center gap-2 px-2.5 py-2 text-[12.5px] text-left" style={{ borderRadius: 7, color: CD.ink }} onMouseEnter={e => e.currentTarget.style.background = CD.panel} onMouseLeave={e => e.currentTarget.style.background = 'transparent'}><Ic n="camera" s={14} c={CD.mute} /> Take a photo</button>
        <label className="w-full flex items-center gap-2 px-2.5 py-2 text-[12.5px] text-left cursor-pointer" style={{ borderRadius: 7, color: CD.ink }} onMouseEnter={e => e.currentTarget.style.background = CD.panel} onMouseLeave={e => e.currentTarget.style.background = 'transparent'}><Ic n="upload" s={14} c={CD.mute} /> Upload a photo<input type="file" accept="image/*" className="hidden" onChange={e => onFile(e.target.files[0])} /></label>
      </div></Portal>}
      {cam && <Portal><div className="fixed inset-0 flex items-center justify-center p-4" style={{ background: 'var(--cd-scrim)', zIndex: 10000 }}>
        <div className="w-full flex flex-col" style={{ maxWidth: 460, background: 'var(--cd-ink)', borderRadius: 16, overflow: 'hidden', boxShadow: '0 30px 70px -20px rgba(0,0,0,0.7)' }}>
          <div className="flex items-center justify-between px-4 py-3" style={{ borderBottom: '1px solid var(--cd-on-ink-faint)' }}>
            <div className="flex items-center gap-2 text-[13px] font-semibold" style={{ color: 'var(--cd-on-ink)' }}><Ic n="camera" s={15} c="var(--cd-on-ink)" /> Take a photo</div>
            <button onClick={closeCamera} className="grid place-items-center" style={{ width: 28, height: 28, borderRadius: 8 }}><Ic n="x" s={16} c="var(--cd-on-ink-soft)" /></button>
          </div>
          <div style={{ position: 'relative', background: 'var(--cd-ink-strong)', aspectRatio: '4 / 3', display: 'grid', placeItems: 'center' }}>
            {camErr ? <div className="text-center px-6" style={{ color: 'var(--cd-on-ink-soft)' }}><Ic n="alert" s={22} c="#e7b34a" /><div className="text-[13px] mt-2">{camErr}</div></div>
              : <video ref={videoRef} playsInline muted style={{ width: '100%', height: '100%', objectFit: 'cover' }} />}
          </div>
          <div className="flex items-center justify-center gap-3 px-4 py-4">
            {camErr ? <button onClick={closeCamera} className="px-5 py-2.5 text-sm font-semibold" style={{ background: 'var(--cd-panel)', color: 'var(--cd-ink)', borderRadius: 9 }}>Close</button>
              : <><button onClick={closeCamera} className="px-4 py-2.5 text-sm font-medium" style={{ color: 'var(--cd-on-ink-soft)', border: '1px solid var(--cd-on-ink-faint)', borderRadius: 9 }}>Cancel</button>
                <button onClick={capture} className="flex items-center gap-2 px-5 py-2.5 text-sm font-semibold" style={{ background: 'var(--cd-panel)', color: 'var(--cd-ink)', borderRadius: 9 }}><span style={{ width: 12, height: 12, borderRadius: '50%', background: 'var(--cd-ink)', display: 'inline-block' }} /> Capture</button></>}
          </div>
        </div>
      </div></Portal>}
    </span>);
  }


  /* The pickers offer the types THIS SHOP accepts: the catalogue's
     (shared/id-document-types.js) less what the owner switched off in
     Settings → Accepted IDs. The server checks a save against the same
     list. A health card is never offered. Read at render, so a screen
     that subscribes with useAcceptedIdTypes() redraws when it changes;
     until the server answers, every catalogue type is offered. */
  const idTypesFor = (kind) => window.CDOS.acceptedHere(IDT.pickerLabels(kind === 'corporate' ? 'business' : 'person'));
  /* A type already on the file that the picker does not offer stays
     visible in the select. A health card says it is not accepted, and
     neither it nor a type this shop has switched off can be chosen
     again. */
  function keptTypeOption(current, types) {
    if (!current || types.indexOf(current) >= 0) return null;
    if (isHealthType(current)) return <option key={current} value={current} disabled>{IDT.HEALTH_CARD_SHOWN}</option>;
    if (window.CDOS.isSwitchedOffHere(current)) return <option key={current} value={current} disabled>{current}</option>;
    return <option key={current} value={current}>{current}</option>;
  }
  /* Said under a health card wherever it is edited. */
  const HealthCardNote = () => <div className="text-[12px] mt-1.5" style={{ color: CD.flag }}>{IDT.HEALTH_CARD_REFUSAL}</div>;
  /* Said, quietly, under an ID this shop no longer accepts. The server
     writes the sentence. The document still counts. */
  const SwitchedOffNote = ({ text }) => text
    ? <div data-testid="id-no-longer-accepted" className="text-[11.5px] mt-1.5 flex items-start gap-1.5" style={{ color: CD.mute }}><Ic n="info" s={12} c={CD.mute} /><span>{text}</span></div>
    : null;
  const PROVINCES = ['', 'AB', 'BC', 'MB', 'NB', 'NL', 'NS', 'NT', 'NU', 'ON', 'PE', 'QC', 'SK', 'YT'];
  const US_STATES = ['', 'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY', 'DC'];
  const COUNTRIES = ['Canada', 'United States', 'Other'];
  // join an address, including the country only when it isn't the default (Canada)
  const fullAddr = (rec) => [rec.address, rec.city, rec.province, rec.postal, (rec.country && rec.country !== 'Canada') ? rec.country : ''].filter(Boolean).join(', ');
  const RISK = window.CDOS.RISK_TIERS || ['Normal', 'Low', 'Medium', 'High'];
  const normalizeRisk = window.CDOS.normalizeRisk, riskTone = window.CDOS.riskTone;
  const homeOf = (a, ccy) => { const home = homeCcy(); if (!home) return null; if (ccy === home) return +a || 0; if (home !== 'CAD') return null; const r = crossRate('CAD', ccy); return r ? (+a || 0) / r : null; };
  /* A total across currencies, or nothing. One leg this desk cannot price
     makes the whole total unknown; a sum quietly missing a currency looks
     complete and is the shape of wrong this project keeps finding. */
  const fmtHome = (v) => v == null ? 'None yet' : fmt(v, homeCcy());
  const initials = (n) => (n || '?').split(/[\s.]+/).filter(Boolean).map(x => x[0]).join('').slice(0, 2).toUpperCase();
  const ageFrom = (dob) => { if (!dob) return null; const d = new Date(dob); if (isNaN(d)) return null; const t = new Date(window.CDOS.wallClock()); let a = t.getFullYear() - d.getFullYear(); const m = t.getMonth() - d.getMonth(); if (m < 0 || (m === 0 && t.getDate() < d.getDate())) a--; return a; };

  // Highest approved check on file for this name, read from the KYC
  // history, never from typed-in ID fields. Nothing here approves a
  // check: the store is wiped on load and resolve() leaves the decision
  // at not_run. These branches still return a tier if an approved check
  // is already on the file.
  //   plus   → Verified Plus
  //   verify → Verified
  //   quick  → Screened
  function kycTier(name) {
    if (!name) return null;
    try {
      const checks = (window.CDOS.KYC && window.CDOS.KYC.checksFor(name)) || [];
      const ok = (t) => checks.some(c => c.template === t && c.status === 'completed' && c.result && c.result.decision === 'approved');
      if (ok('plus')) return 'plus';
      if (ok('verify')) return 'verify';
      if (ok('quick')) return 'quick';
    } catch (e) {}
    return null;
  }
  // Badge ladder: Missing ID → ID on hand → Screened → Verified → Verified Plus.
  // With no approved check, the badge is the ID the desk is holding
  // (Missing ID, ID expired, ID expiring, or ID on hand).
  // Screened, Verified, and Verified Plus are returned only when kycTier
  // finds a completed approved check. Nothing writes one now.
  function kycStatus(rec) {
    if (rec && rec.idCheckError) return [rec.idCheckError, CD.mute, CD.lineSoft];
    const state = window.CDOS.idFileKyc ? window.CDOS.idFileKyc(rec) : 'Checking ID';
    if (state === 'ok') { const tone = window.CDOS.idBadgeTone('checked'); return [(rec.idStanding && rec.idStanding.chip) || 'ID on file', tone.c, tone.bg]; }
    if (state === 'ID expired') return ['ID expired', CD.flag, CD.flagSoft];
    if (state === 'Checking ID') return ['Checking ID', CD.mute, CD.lineSoft];
    const chip = rec && rec.idStanding && rec.idStanding.chip;
    if (chip === 'ID typed by hand, not checked') { const tone = window.CDOS.idBadgeTone('hand'); return [chip, tone.c, tone.bg]; }
    if (chip && chip !== 'Missing ID') return [chip, CD.flag, CD.flagSoft];
    return [chip || 'Missing ID', CD.flag, CD.flagSoft];
  }
  const isVerified = (s) => s === 'Verified' || s === 'Verified Plus';
  function clientStats(rows, name) {
    const mine = rows.filter(r => r.customer === name && r.status !== 'void');
    let fees = 0, last = '';
    mine.forEach(r => { fees += (+r.fee || 0); if (r.date > last) last = r.date; });
    /* The leg that IS the desk's own currency, which is what the book
       counts — not the in-leg re-priced at today's mid. dealHome in
       cdos-base.jsx, and the note there on why the two differ. */
    const vol = window.CDOS.sumDealHome(mine, homeCcy()).total;
    return { n: mine.length, vol, fees, last };
  }

  /* ---------- atoms ---------- */
  /* A photograph the desk took of the customer, cached for as long as
     this component is mounted. Deliberately NOT audited the way an
     identity document is: it is a different thing for a different
     purpose — recognising a regular at the counter — and treating a face
     the desk photographed itself as equivalent to a government document
     would fill the ID trail with noise and make the rows that matter
     harder to find. See docs/CLIENT_RECORDS.md. */
  const photoCache = {};
  function Avatar({ rec, name, size = 44, ring }) {
    const corp = rec && rec.kind === 'corporate';
    const st = { width: size, height: size, borderRadius: corp ? Math.round(size * 0.22) : '50%', flex: 'none' };
    const clientId = rec && rec.clientId;
    const wanted = !!(rec && rec.hasPhotograph && !rec.avatar && clientId);
    const [fetched, setFetched] = useState(() => (clientId && photoCache[clientId]) || null);
    useEffect(() => {
      if (!wanted || fetched) return;
      const api = (window.CDOS.Backend && window.CDOS.Backend.Clients) || null;
      if (!api) return;
      let live = true;
      api.photograph(clientId)
        .then(body => { photoCache[clientId] = body.dataUrl; if (live) setFetched(body.dataUrl); })
        .catch(() => {});
      return () => { live = false; };
    }, [clientId, wanted]);
    const picture = (rec && rec.avatar) || fetched;
    if (picture) return <img src={picture} alt={name} style={{ ...st, objectFit: 'cover', boxShadow: ring ? `0 0 0 2px ${CD.panel}, 0 0 0 3px ${CD.line}` : 'none' }} />;
    return (<div className="grid place-items-center" style={{ ...st, background: corp ? CD.inkSoft : CD.ink, color: 'var(--cd-on-ink)' }}>
      {corp ? <Ic n="building" s={size * 0.42} c="var(--cd-on-ink)" /> : <span style={{ fontFamily: 'Space Mono, monospace', fontWeight: 700, fontSize: size * 0.34 }}>{initials(name)}</span>}
    </div>);
  }
  function Pill({ text, c, bg }) { return <span className="text-[11px] px-2 py-0.5 font-medium" style={{ background: bg, color: c, borderRadius: 999, whiteSpace: 'nowrap' }}>{text}</span>; }
  function KV({ icon, label, value, mono }) {
    return (<div className="flex items-start gap-2.5 py-1.5">
      {icon && <span className="grid place-items-center flex-none mt-0.5" style={{ width: 24, height: 24, borderRadius: 7, background: CD.lineSoft }}><Ic n={icon} s={13} c={CD.mute} /></span>}
      <div className="min-w-0 flex-1">
        <div className="text-[10px] uppercase tracking-wide" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>{label}</div>
        <div className="text-[13px] break-words" style={{ color: value ? CD.ink : CD.faint, fontVariantNumeric: mono ? 'tabular-nums' : 'normal' }}>{value || 'Not set'}</div>
      </div>
    </div>);
  }
  /* An ID number on the profile shows its last 4 until someone asks to
     see it, the same way the scan beside it stays covered. The number is
     already in this browser (the edit form needs it), so this is about
     the screen a client or a passer-by can read over the counter, not
     about where the number is kept. Opening it adds a line to the
     desk's activity list. Walk of 12 Dec: the profile showed the whole
     number while the ID check card said only the last 4 are shown. */
  function IdNumber({ num, who, what, log }) {
    const [shown, setShown] = useState(false);
    const raw = String(num || '').trim();
    if (!raw) return null;
    const tail = raw.replace(/\s+/g, '').slice(-4);
    const short = raw.replace(/\s+/g, '').length <= 4;
    if (shown || short) {
      return (<span className="inline-flex items-center gap-2"><span style={{ fontFamily: 'Space Mono, monospace' }}>{raw}</span>
        {!short && <button type="button" onClick={() => setShown(false)} className="text-[11px] underline" style={{ color: CD.mute }}>Hide</button>}</span>);
    }
    return (<span className="inline-flex items-center gap-2">
      <span style={{ fontFamily: 'Space Mono, monospace' }} aria-label={`ID number ending ${tail}`}>{'\u2022\u2022\u2022\u2022 ' + tail}</span>
      <button type="button" title="Shows the whole number. The desk notes that it was opened."
        onClick={() => { setShown(true); log && log('ID number viewed', `${who || ''}${what ? ' · ' + what : ''}`.trim()); }}
        className="text-[11px] underline" style={{ color: CD.mute }}>Show</button>
    </span>);
  }
  function EditField({ label, children, full }) { return (<label className={'block' + (full ? ' col-span-2' : '')}><div className="text-[11px] mb-1" style={{ color: CD.mute }}>{label}</div>{children}</label>); }
  const inCls = "w-full text-sm px-2.5 py-2 outline-none";
  const inSty = { border: `1px solid ${CD.line}`, background: 'var(--cd-panel)', borderRadius: 8 };

  /* ---------- shared editors ---------- */
  function ContactEditor({ rec, set, kind }) {
    const corp = kind === 'corporate';
    const country = rec.country || 'Canada';
    const isCA = country === 'Canada', isUS = country === 'United States';
    const regionLabel = isUS ? 'State' : isCA ? 'Province' : 'State / Region';
    const postalLabel = isUS ? 'ZIP code' : 'Postal code';
    return (<div className="grid grid-cols-2 gap-3">
      <EditField label="Email"><input value={rec.email || ''} onChange={e => set('email', e.target.value)} className={inCls} style={inSty} placeholder="name@email.com" /></EditField>
      <EditField label="Phone"><input value={rec.phone || ''} onChange={e => set('phone', e.target.value)} className={inCls} style={inSty} placeholder="(416) 555-0100" /></EditField>
      {corp ? (<>
        <EditField label="Incorporation date"><input type="date" value={rec.incorpDate || ''} onChange={e => set('incorpDate', e.target.value)} className={inCls} style={inSty} /></EditField>
        <EditField label="Jurisdiction"><input value={rec.jurisdiction || ''} onChange={e => set('jurisdiction', e.target.value)} className={inCls} style={inSty} placeholder="Ontario, Canada" /></EditField>
        <EditField label="Nature of business" full><input value={rec.business || ''} onChange={e => set('business', e.target.value)} className={inCls} style={inSty} placeholder="Import / export of goods" /></EditField>
        <EditField label="Primary contact"><input value={rec.contactName || ''} onChange={e => set('contactName', e.target.value)} className={inCls} style={inSty} placeholder="Full name" /></EditField>
        <EditField label="Contact title"><input value={rec.contactTitle || ''} onChange={e => set('contactTitle', e.target.value)} className={inCls} style={inSty} placeholder="Director" /></EditField>
      </>) : (<>
        <EditField label="Date of birth"><input type="date" value={rec.dob || ''} onChange={e => set('dob', e.target.value)} className={inCls} style={inSty} /></EditField>
        <EditField label="Occupation"><input value={rec.occupation || ''} onChange={e => set('occupation', e.target.value)} className={inCls} style={inSty} placeholder="e.g. Nurse" /></EditField>
      </>)}
      <EditField label="Country"><select value={country} onChange={e => set('country', e.target.value)} className={inCls} style={inSty}>{COUNTRIES.map(c => <option key={c}>{c}</option>)}</select></EditField>
      <EditField label="Street address" full><input value={rec.address || ''} onChange={e => set('address', e.target.value)} className={inCls} style={inSty} placeholder="123 Main St" autoComplete="street-address" /></EditField>
      <EditField label="City"><input value={rec.city || ''} onChange={e => set('city', e.target.value)} className={inCls} style={inSty} autoComplete="address-level2" /></EditField>
      <div className="grid grid-cols-2 gap-3">
        <EditField label={regionLabel}>{isCA || isUS
          ? <select value={rec.province || ''} onChange={e => set('province', e.target.value)} className={inCls} style={inSty} autoComplete="address-level1">{(isUS ? US_STATES : PROVINCES).map(p => <option key={p} value={p}>{p || '—'}</option>)}</select>
          : <input value={rec.province || ''} onChange={e => set('province', e.target.value)} className={inCls} style={inSty} autoComplete="address-level1" placeholder="State / region" />}</EditField>
        <EditField label={postalLabel}><input value={rec.postal || ''} onChange={e => set('postal', e.target.value)} className={inCls} style={inSty} placeholder={isUS ? '90210' : 'M5V 2T6'} autoComplete="postal-code" /></EditField>
      </div>
    </div>);
  }
  /* `who` and `log` are threaded in rather than closed over. They used to
     be neither: this component referenced a bare `name` (which resolved
     to `window.name` — the empty string) and a bare `log` (which was not
     defined at all, so rendering a client who had a scan on file threw).
     A covered ID that crashes the profile is the worst of both. */
  function KycEditor({ rec, set, kind, onUpload, canEdit, who, log }) {
    const types = idTypesFor(kind);
    /* A health card on file: no number, nothing to edit on it. Picking a
       type records a new ID. */
    const health = isHealthType(rec.idType);
    const editDoc = canEdit && !health;
    return (<div className="grid grid-cols-2 gap-3">
      <EditField label={kind === 'corporate' ? 'Document type' : 'ID type'}><select disabled={!canEdit} value={rec.idType || ''} onChange={e => set('idType', e.target.value)} className={inCls} style={inSty}><option value="">—</option>{keptTypeOption(rec.idType, types)}{types.map(t => <option key={t}>{t}</option>)}</select>{health && <HealthCardNote />}<SwitchedOffNote text={rec.idNotice} /></EditField>
      {!health && <EditField label={kind === 'corporate' ? 'Business / document #' : 'ID number'}><input disabled={!canEdit} value={rec.idNum || ''} onChange={e => set('idNum', e.target.value)} className={inCls} style={inSty} /></EditField>}
      <EditField label="Issued"><input disabled={!editDoc} type="date" value={rec.idIssued || ''} onChange={e => set('idIssued', e.target.value)} className={inCls} style={inSty} /></EditField>
      <EditField label="Expiry"><input disabled={!editDoc} type="date" value={rec.idExpiry || ''} onChange={e => set('idExpiry', e.target.value)} className={inCls} style={inSty} /></EditField>
      <EditField label="ID document scan" full>
        {(rec.photo || rec.primaryHasScan)
          ? <div className="flex items-center gap-3"><IdScan src={rec.photo} clientId={rec.clientId} documentId={rec.primaryDocumentId} hasScan={rec.primaryHasScan} height={64} who={who} what={IDT.shownIdType(rec.idType) || 'primary ID'} log={log} />{canEdit && <button onClick={() => set('photo', null)} className="text-xs font-medium" style={{ color: CD.flag }}>Remove scan</button>}</div>
          : <label className="flex items-center justify-center gap-1.5 text-xs px-3 py-4 cursor-pointer" style={{ border: `1px dashed ${CD.line}`, color: CD.mute, borderRadius: 8 }}><Ic n="upload" s={14} /> Upload ID document<input type="file" accept="image/*" className="hidden" disabled={!editDoc} onChange={e => e.target.files[0] && onUpload('photo', e.target.files[0])} /></label>}
      </EditField>
    </div>);
  }

  // one ADDITIONAL identity document (the primary ID stays top-level and drives KYC status)
  function IdEditorRow({ doc, i, kind, setId, rmId, uploadId, canEdit, clientId, who, log }) {
    const types = idTypesFor(kind);
    /* A health card can be removed. It cannot be edited or retyped. */
    const health = isHealthType(doc.type);
    const editDoc = canEdit && !health;
    return (<div className="p-3" style={{ border: `1px solid ${CD.line}`, borderRadius: 10, background: 'var(--cd-panel)' }}>
      <div className="flex items-center justify-between mb-2"><div className="text-[10px] uppercase tracking-widest" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>Additional ID {i + 1}</div>{canEdit && <button type="button" onClick={() => rmId(i)} className="text-[11px] font-medium" style={{ color: CD.flag }}>Remove</button>}</div>
      <div className="grid grid-cols-2 gap-3">
        <EditField label={kind === 'corporate' ? 'Document type' : 'ID type'}><select disabled={!editDoc} value={doc.type || ''} onChange={e => setId(i, 'type', e.target.value)} className={inCls} style={inSty}><option value="">—</option>{keptTypeOption(doc.type, types)}{types.map(t => <option key={t}>{t}</option>)}</select>{health && <HealthCardNote />}<SwitchedOffNote text={doc.notice} /></EditField>
        {!health && <EditField label={kind === 'corporate' ? 'Document #' : 'ID number'}><input disabled={!canEdit} value={doc.num || ''} onChange={e => setId(i, 'num', e.target.value)} className={inCls} style={inSty} /></EditField>}
        <EditField label="Issued"><input disabled={!editDoc} type="date" value={doc.issued || ''} onChange={e => setId(i, 'issued', e.target.value)} className={inCls} style={inSty} /></EditField>
        <EditField label="Expiry"><input disabled={!editDoc} type="date" value={doc.expiry || ''} onChange={e => setId(i, 'expiry', e.target.value)} className={inCls} style={inSty} /></EditField>
        <EditField label="Document scan" full>
          {(doc.photo || doc.hasScan)
            ? <div className="flex items-center gap-3"><IdScan src={doc.photo} clientId={clientId} documentId={doc.documentId} hasScan={doc.hasScan} height={64} who={who} what={IDT.shownIdType(doc.type) || "additional ID"} log={log} />{canEdit && <button type="button" onClick={() => setId(i, 'photo', null)} className="text-xs font-medium" style={{ color: CD.flag }}>Remove scan</button>}</div>
            : <label className="flex items-center justify-center gap-1.5 text-xs px-3 py-4 cursor-pointer" style={{ border: `1px dashed ${CD.line}`, color: CD.mute, borderRadius: 8 }}><Ic n="upload" s={14} /> Upload document<input type="file" accept="image/*" className="hidden" disabled={!editDoc} onChange={e => e.target.files[0] && uploadId(i, e.target.files[0])} /></label>}
        </EditField>
      </div>
    </div>);
  }

  /* ---------- transaction history table ---------- */
  function TxnList({ rows, flags, onOpen, compact, highlightRef }) {
    if (!rows.length) return <div className="text-[12px] py-6 text-center" style={{ color: CD.faint }}>No transactions on record yet.</div>;
    const hlRow = React.useRef(null);
    React.useEffect(() => {
      if (!highlightRef) return;
      let n = 0;
      const tick = () => { n++; if (hlRow.current) { try { hlRow.current.scrollIntoView({ block: 'center', behavior: n > 1 ? 'smooth' : 'auto' }); } catch (e) {} } if (n < 4) setTimeout(tick, 180); };
      const t = setTimeout(tick, 160);
      return () => clearTimeout(t);
    }, [highlightRef]);
    return (<div className="overflow-hidden" style={{ border: `1px solid ${CD.line}`, borderRadius: 9 }}>
      <table className="w-full border-collapse text-sm" style={{ background: CD.panel }}>
        <thead><tr style={{ background: 'var(--cd-chip)', color: CD.mute }} className="text-left text-[10px] uppercase tracking-wide">
          <th className="px-3 py-2 font-medium">Ref</th><th className="px-3 py-2 font-medium">Date</th><th className="px-3 py-2 font-medium">Type</th>
          <th className="px-3 py-2 font-medium text-right">Pay-in</th><th className="px-3 py-2 font-medium text-right">Pay-out</th>{!compact && <th className="px-3 py-2 font-medium text-right">Fee</th>}<th className="px-3 py-2 font-medium text-center">Flags</th>
        </tr></thead>
        <tbody>{rows.map(x => { const f = flags[x.id] || {}; const v = x.status === 'void'; const hl = highlightRef && x.ref === highlightRef; return (
          <tr key={x.id} ref={hl ? hlRow : null} onClick={() => onOpen && onOpen(x.id)} className={onOpen ? 'cursor-pointer' : ''} style={{ borderTop: `1px solid ${CD.lineSoft}`, opacity: v ? 0.5 : 1, background: hl ? CD.brassSoft : 'transparent', boxShadow: hl ? `inset 3px 0 0 ${CD.brass}` : 'none' }}
            onMouseEnter={e => onOpen && (e.currentTarget.style.background = hl ? CD.brassSoft : 'var(--cd-paper-soft)')} onMouseLeave={e => e.currentTarget.style.background = hl ? CD.brassSoft : 'transparent'}>
            <td className="px-3 py-2" style={{ fontFamily: 'Space Mono, monospace', fontSize: 11, color: hl ? 'var(--cd-brass-text)' : CD.mute, fontWeight: hl ? 700 : 400, textDecoration: v ? 'line-through' : 'none' }}>{x.ref}</td>
            <td className="px-3 py-2 whitespace-nowrap" style={{ color: CD.text }}>{x.date}</td>
            <td className="px-3 py-2" style={{ color: CD.mute }}>{x.type}</td>
            <td className="px-3 py-2 text-right whitespace-nowrap" style={{ fontVariantNumeric: 'tabular-nums', color: CD.ink }}>{num(x.inAmt)} <span style={{ color: CD.faint }}>{x.inCcy}</span></td>
            <td className="px-3 py-2 text-right whitespace-nowrap" style={{ fontVariantNumeric: 'tabular-nums', color: CD.green, fontWeight: 600 }}>{x.outAmt === '' ? 'Not set' : num(x.outAmt)} <span style={{ color: CD.faint, fontWeight: 400 }}>{x.outCcy}</span></td>
            {!compact && <td className="px-3 py-2 text-right whitespace-nowrap" style={{ fontVariantNumeric: 'tabular-nums', color: CD.mute }}>{fmtHome(x.fee)}</td>}
            <td className="px-3 py-2 text-center" style={{ fontFamily: 'Space Mono, monospace', fontSize: 10, color: CD.mute }}>{v ? 'VOID' : ([f.single ? 'RPT' : '', f.str ? 'STR' : '', (f.kyc && f.kyc !== 'ok') ? 'ID' : ''].filter(Boolean).join(' ') || 'Not set')}</td>
          </tr>); })}</tbody>
      </table>
    </div>);
  }

  /* ---------- printable client report ---------- */
  function exportClientReport(name, rec, rows, flags, settings) {
    /* The letterhead, the regulator and the reporting line all belong to
       the desk, not to this file. "York Currency Exchange · MSB" was
       printed on every client report every customer of this product
       generated, and the footer asserted FINTRAC record-keeping and a
       ten-thousand-dollar line under any flag. */
    const pack = deskPack();
    const bizName = (settings && (settings.operatingName || settings.bizName)) || (pack && pack.name ? pack.name + ' desk' : 'This desk');
    const bizLine = (settings && settings.reportFootLine) || 'Registered Money Services Business';
    const authority = (pack && pack.regulator) || null;
    const limit = reportingLimit(settings);
    rec = rec || {};
    const mine = rows.filter(r => r.customer === name).sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
    const st = clientStats(rows, name);
    const [stat] = kycStatus(rec, {}, name);
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>]/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[m]));
    const corp = rec.kind === 'corporate';
    const reportable = mine.filter(r => (flags[r.id] || {}).single).length;
    const row = (l, v) => v ? `<tr><td class="k">${esc(l)}</td><td>${esc(v)}</td></tr>` : '';
    const body = mine.map(r => { const f = flags[r.id] || {}; const v = r.status === 'void'; return `<tr${v ? ' class="void"' : ''}><td class="mono">${esc(r.ref)}</td><td>${esc(r.date)}</td><td class="mut">${esc(r.type)}</td><td class="r">${num(r.inAmt)} ${esc(r.inCcy)}</td><td class="r grn">${r.outAmt === '' ? '—' : num(r.outAmt)} ${esc(r.outCcy)}</td><td class="r">${esc(fmtHome(r.fee))}</td><td class="c mono">${v ? 'VOID' : ([f.single ? 'RPT' : '', f.str ? 'STR' : '', (f.kyc && f.kyc !== 'ok') ? 'ID' : ''].filter(Boolean).join(' ') || '—')}</td></tr>`; }).join('');
    const addr = fullAddr(rec);
    const w = window.open('', '_blank', 'width=920,height=1100');
    if (!w) return;
    w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(name)} — client report</title>
<link href="https://fonts.googleapis.com/css2?family=Archivo:wght@400;500;600;700;800&family=Space+Mono:wght@400;700&display=swap" rel="stylesheet">
<style>*{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact;}body{font-family:'Archivo',system-ui,sans-serif;margin:0;padding:34px 40px;color:#0a0a0a;}
.hd{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #0a0a0a;padding-bottom:15px;margin-bottom:18px;}
.bd{display:flex;align-items:center;gap:9px;}.logo{width:30px;height:30px;background:#0a0a0a;color:#fff;border-radius:7px;display:grid;place-items:center;font-family:'Space Mono',monospace;font-weight:700;font-size:13px;}
.wm{font-family:'Space Mono',monospace;font-weight:700;font-size:12px;letter-spacing:.04em;}.h1{font-size:23px;font-weight:800;margin-top:11px;}.sub{font-size:12px;color:#666;margin-top:2px;}
.meta{text-align:right;font-size:11px;color:#666;line-height:1.7;}.meta b{color:#0a0a0a;font-family:'Space Mono',monospace;}
.badge{display:inline-block;font-size:10px;font-weight:700;font-family:'Space Mono',monospace;padding:3px 9px;border-radius:999px;border:1px solid #999;margin-top:8px;}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:18px;margin-bottom:18px;}
.card{border:1px solid #e2e0d9;border-radius:10px;padding:14px 16px;}
.ct{font-size:10px;text-transform:uppercase;letter-spacing:.1em;color:#888;font-family:'Space Mono',monospace;margin-bottom:8px;}
.kv{width:100%;border-collapse:collapse;}.kv td{font-size:12.5px;padding:4px 0;vertical-align:top;}.kv td.k{color:#888;width:42%;}
.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:1px;background:#e2e0d9;border:1px solid #e2e0d9;margin-bottom:18px;}
.kpi{background:#fff;padding:11px 14px;}.kpi .l{font-size:10px;text-transform:uppercase;letter-spacing:.05em;color:#888;}.kpi .v{font-size:18px;font-weight:700;font-variant-numeric:tabular-nums;margin-top:2px;}
table.tx{border-collapse:collapse;width:100%;}table.tx th{text-align:left;font-size:9.5px;text-transform:uppercase;letter-spacing:.05em;color:#888;padding:7px 9px;background:#f1f0ec;border-bottom:1px solid #ddd;}
table.tx td{font-size:11.5px;padding:6px 9px;border-bottom:1px solid #f0efe9;}.r{text-align:right;font-variant-numeric:tabular-nums;}.c{text-align:center;}.mono{font-family:'Space Mono',monospace;font-size:10px;color:#666;}.mut{color:#999;}.grn{color:#1f8a4c;}tr.void td{opacity:.5;text-decoration:line-through;}
.ft{margin-top:14px;font-size:10px;color:#999;}@page{margin:13mm;}</style></head><body>
<div class="hd"><div><div class="bd"><span class="logo">CD</span><span class="wm">CURRENCYDESK OS</span></div><div class="h1">${esc(name)}</div><div class="sub">${corp ? 'Corporate client' : 'Individual client'} · KYC file</div><span class="badge">${esc(stat).toUpperCase()}</span></div>
<div class="meta"><b>CLIENT REPORT</b><div>Generated ${esc(window.CDOS.deskStampNow())}</div><div>${esc(bizName)} · ${esc(bizLine)}</div></div></div>
<div class="kpis"><div class="kpi"><div class="l">Transactions</div><div class="v">${st.n}</div></div><div class="kpi"><div class="l">Lifetime volume${homeCcy() ? ' (' + esc(homeCcy()) + ')' : ''}</div><div class="v">${esc(fmtHome(st.vol))}</div></div><div class="kpi"><div class="l">Fees paid</div><div class="v">${esc(fmtHome(st.fees))}</div></div><div class="kpi"><div class="l">Reportable deals</div><div class="v">${reportable}</div></div></div>
<div class="grid">
<div class="card"><div class="ct">${corp ? 'Corporate details' : 'Identity'}</div><table class="kv">${row(corp ? 'Legal name' : 'Full name', name)}${corp ? row('Incorporated', rec.incorpDate) + row('Jurisdiction', rec.jurisdiction) + row('Nature of business', rec.business) + row('Primary contact', [rec.contactName, rec.contactTitle].filter(Boolean).join(' · ')) : row('Date of birth', rec.dob ? rec.dob + (ageFrom(rec.dob) != null ? ' (age ' + ageFrom(rec.dob) + ')' : '') : '') + row('Occupation', rec.occupation)}</table></div>
<div class="card"><div class="ct">Contact</div><table class="kv">${row('Email', rec.email)}${row('Phone', rec.phone)}${row('Address', addr)}</table></div>
<div class="card"><div class="ct">Identification (KYC)</div><table class="kv">${row(corp ? 'Document' : 'ID type', IDT.shownIdType(rec.idType))}${row('Number', isHealthType(rec.idType) ? '' : rec.idNum)}${row('Issued', rec.idIssued)}${row('Expiry', rec.idExpiry)}${row('Risk rating', rec.risk)}</table></div>
<div class="card"><div class="ct">Activity</div><table class="kv">${row('First seen', mine.length ? mine[mine.length - 1].date : '')}${row('Last seen', st.last)}${row('Status', stat)}</table>${rec.notes ? `<div style="margin-top:8px;font-size:11.5px;color:#555;"><b>Notes:</b> ${esc(rec.notes)}</div>` : ''}</div>
</div>
<div class="ct" style="margin-bottom:6px;">Transaction history (${mine.length})</div>
<table class="tx"><thead><tr><th>Ref</th><th>Date</th><th>Type</th><th class="r">Pay-in</th><th class="r">Pay-out</th><th class="r">Fee</th><th class="c">Flags</th></tr></thead><tbody>${body || '<tr><td colspan="7" style="padding:14px;color:#999;">No transactions.</td></tr>'}</tbody></table>
<div class="ft">RPT = reportable${limit.amount == null ? ' — no reporting line is set for this desk, so nothing here is flagged' : ` ≥ ${esc(limit.label)}`} · STR = structuring watch · ID = KYC exception.${authority ? ` Prepared for ${esc(authority)} record-keeping.` : ' This desk\'s regulator is not stated on its jurisdiction pack, so none is named here.'} ${homeCcy() ? `Volumes in ${esc(homeCcy())}-equivalent at the desk's live mid; a client whose deals include a currency this branch has never published a rate for shows no total.` : 'This desk has no home currency on file, so no cross-currency total is shown.'}</div>
</body></html>`);
    w.document.close();
    setTimeout(() => { w.focus(); w.print(); }, 400);
  }

  /* Sample beneficiaries (Maria Carter, Rohan Miller, Lin Wei) share the
     store with people a teller actually added. A client file lists only
     the latter. */
  function bookBeneficiaries(list) {
    const book = window.CDOS._transfers && window.CDOS._transfers.bookBeneficiaries;
    return book ? book(list) : (list || []);
  }

  /* ---------- QUICK CARD (single click) ---------- */
  function QuickCard({ name, rec, rows, flags, settings, me, canEdit, beneficiaries, corridors, setField, onUpload, onExpand, onOpenLedger, onClose }) {
    const st = clientStats(rows, name);
    const [stat, col, bg] = kycStatus(rec, settings, name);
    const corp = rec.kind === 'corporate';
    const myBens = bookBeneficiaries(beneficiaries).filter(b => b.sender === name);
    return (<div className="fixed inset-0 flex items-center justify-center p-4" style={{ background: 'var(--cd-scrim)', zIndex: 8000 }} onClick={onClose}>
      <div onClick={e => e.stopPropagation()} onDoubleClick={onExpand} className="w-full" style={{ maxWidth: 420, background: CD.panel, borderRadius: 16, boxShadow: '0 24px 60px -16px var(--cd-scrim)', overflow: 'hidden' }}>
        <div className="p-5" style={{ background: 'var(--cd-paper-soft)', borderBottom: `1px solid ${CD.line}` }}>
          <div className="flex items-start gap-3.5">
            <Avatar rec={rec} name={name} size={56} />
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2"><button onClick={onExpand} className="text-[17px] font-semibold truncate text-left hover:underline" style={{ color: CD.ink }} title="Open full KYC profile">{name}</button></div>
              <div className="flex items-center gap-2 mt-1"><Pill text={corp ? 'Corporate' : 'Individual'} c={CD.mute} bg={CD.lineSoft} /><Pill text={stat} c={col} bg={bg} /></div>
            </div>
            <button onClick={onClose} className="grid place-items-center flex-none" style={{ width: 28, height: 28, borderRadius: 8, color: CD.mute }}><Ic n="x" s={16} /></button>
          </div>
          <div className="grid grid-cols-3 gap-2 mt-4">
            <div><div className="text-[10px] uppercase tracking-wide" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>Txns</div><div className="text-[15px] font-semibold" style={{ color: CD.ink, fontVariantNumeric: 'tabular-nums' }}>{st.n}</div></div>
            <div><div className="text-[10px] uppercase tracking-wide" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>Volume</div><div className="text-[15px] font-semibold" style={{ color: CD.ink, fontVariantNumeric: 'tabular-nums' }}>{fmtHome(st.vol)}</div></div>
            <div><div className="text-[10px] uppercase tracking-wide" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>Last seen</div><div className="text-[15px] font-semibold" style={{ color: CD.ink, fontVariantNumeric: 'tabular-nums' }}>{st.last || 'Not set'}</div></div>
          </div>
        </div>
        <div className="p-5">
          {(rec.email || rec.phone) && <div className="flex flex-wrap gap-x-5 gap-y-1 mb-3">
            {rec.email && <span className="flex items-center gap-1.5 text-[12.5px]" style={{ color: CD.text }}><Ic n="mail" s={13} c={CD.mute} /> {rec.email}</span>}
            {rec.phone && <span className="flex items-center gap-1.5 text-[12.5px]" style={{ color: CD.text }}><Ic n="phone" s={13} c={CD.mute} /> {rec.phone}</span>}
          </div>}
          <div className="text-[10px] uppercase tracking-widest mb-1.5" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>{corp ? 'Document' : 'Identification'}</div>
          <div className="grid grid-cols-2 gap-2.5">
            <EditField label={corp ? 'Doc type' : 'ID type'}><select disabled={!canEdit} value={rec.idType || ''} onChange={e => setField('idType', e.target.value)} className={inCls} style={inSty}><option value="">—</option>{keptTypeOption(rec.idType, idTypesFor(rec.kind))}{idTypesFor(rec.kind).map(t => <option key={t}>{t}</option>)}</select>{isHealthType(rec.idType) && <HealthCardNote />}<SwitchedOffNote text={rec.idNotice} /></EditField>
            {!isHealthType(rec.idType) && <EditField label={corp ? 'Number' : 'ID number'}><input disabled={!canEdit} value={rec.idNum || ''} onChange={e => setField('idNum', e.target.value)} className={inCls} style={inSty} /></EditField>}
            <EditField label="Expiry"><input disabled={!canEdit || isHealthType(rec.idType)} type="date" value={rec.idExpiry || ''} onChange={e => setField('idExpiry', e.target.value)} className={inCls} style={inSty} /></EditField>
            <EditField label="ID scan">{(rec.photo || rec.primaryHasScan) ? <div className="flex items-center gap-2"><IdScan src={rec.photo} clientId={rec.clientId} documentId={rec.primaryDocumentId} hasScan={rec.primaryHasScan} height={36} who={name} what={rec.idType || 'primary ID'} log={log} />{canEdit && <button onClick={() => setField('photo', null)} className="text-[11px]" style={{ color: CD.flag }}>Remove</button>}</div> : <label className="flex items-center gap-1.5 text-[11px] px-2 py-2 cursor-pointer justify-center" style={{ border: `1px dashed ${CD.line}`, color: CD.mute, borderRadius: 8 }}><Ic n="upload" s={12} /> Upload<input type="file" accept="image/*" className="hidden" disabled={!canEdit} onChange={e => e.target.files[0] && onUpload('photo', e.target.files[0])} /></label>}</EditField>
          </div>
          <div className="flex items-center gap-2 mt-4">
            <button onClick={() => onOpenLedger(name)} className="flex-1 flex items-center justify-center gap-1.5 py-2.5 text-sm font-semibold text-white" style={{ background: CD.ink, borderRadius: 9 }}><Ic n="scroll" s={15} c="var(--cd-on-ink)" /> View {st.n} transactions</button>
            <button onClick={onExpand} title="Open full profile (or double-click the card)" className="flex items-center justify-center gap-1.5 px-3.5 py-2.5 text-sm font-semibold" style={{ border: `1px solid ${CD.line}`, borderRadius: 9, color: CD.ink }}><Ic n="userplus" s={15} /> Full profile</button>
          </div>
          {myBens.length > 0 && <div className="mt-3 pt-3" style={{ borderTop: `1px solid ${CD.lineSoft}` }}><div className="text-[10px] uppercase tracking-widest mb-1.5" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>Sends money to</div><div className="flex flex-wrap gap-1.5">{myBens.slice(0, 4).map(b => { const cor = (corridors || []).find(c => c.id === b.corridor) || {}; return <span key={b.id} className="inline-flex items-center gap-1.5 px-2 py-1 text-[11px]" style={{ background: 'var(--cd-chip)', borderRadius: 7, color: CD.ink }}>{cor.flag || '🌐'} {b.name} <span style={{ color: CD.faint }}>· {b.relationship}</span></span>; })}{myBens.length > 4 && <span className="text-[11px] px-1.5 py-1" style={{ color: CD.faint }}>+{myBens.length - 4}</span>}</div></div>}
          <div className="text-[10.5px] text-center mt-2.5" style={{ color: CD.faint }}>Double-click anywhere on this card to expand the full contact</div>
        </div>
      </div>
    </div>);
  }

  /* ---------- client beneficiaries (nested under each contact) ---------- */
  function ClientBeneficiaries({ name, beneficiaries, setBeneficiaries, corridors, canEdit, log }) {
    const Tx = window.CDOS._transfers || {};
    const [edit, setEdit] = useState(null);   // 'new' | beneficiary object
    const mine = bookBeneficiaries(beneficiaries).filter(b => b.sender === name);
    const corOf = (id) => (corridors || []).find(c => c.id === id) || {};
    const first = (name || '').split(/\s+/)[0];
    const save = (b) => { setBeneficiaries(list => { const ex = list.find(x => x.id === b.id); return ex ? list.map(x => x.id === b.id ? b : x) : [b, ...list]; }); setEdit(null); log && log('Beneficiary saved', `${b.name} · for ${name}`); };
    const remove = (id) => setBeneficiaries(list => list.filter(x => x.id !== id));
    if (!Tx.BeneficiaryModal) return null;
    return (<div className="p-4" style={{ background: CD.panel, border: `1px solid ${CD.line}`, borderRadius: 12 }}>
      <div className="flex items-center justify-between mb-2.5">
        <div className="flex items-center gap-2"><span className="grid place-items-center" style={{ width: 24, height: 24, borderRadius: 7, background: CD.lineSoft }}><Ic n="send" s={13} c={CD.mute} /></span><div className="text-sm font-semibold" style={{ color: CD.ink }}>Sends money to <span style={{ color: CD.faint, fontWeight: 400 }}>· {mine.length}</span></div></div>
        {canEdit && <button onClick={() => setEdit('new')} className="flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium" style={{ border: `1px solid ${CD.line}`, borderRadius: 8, color: CD.ink }}><Ic n="userplus" s={13} /> Add beneficiary</button>}
      </div>
      {mine.length ? (
        <div className="grid sm:grid-cols-2 gap-2">
          {mine.map(b => { const cor = corOf(b.corridor); return (
            <div key={b.id} className="p-2.5 flex items-start gap-2.5" style={{ border: `1px solid ${CD.lineSoft}`, borderRadius: 10 }}>
              <span className="grid place-items-center flex-none" style={{ width: 32, height: 32, borderRadius: '50%', background: CD.lineSoft, fontSize: 15 }}>{cor.flag || '🌐'}</span>
              <div className="flex-1 min-w-0">
                <div className="text-[13px] font-medium" style={{ color: CD.ink }}>{b.name} <span className="text-[11px]" style={{ color: CD.faint }}>· {b.relationship}</span></div>
                <div className="text-[11px] mt-0.5" style={{ color: CD.mute }}>{cor.country} · {Tx.methodLabel(b.method)} · {b.partner}</div>
                {b.method === 'bank' && b.account && <div className="text-[10.5px]" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>{b.bank} · {b.account}</div>}
                {b.method === 'cash' && b.pickupCity && <div className="text-[10.5px]" style={{ color: CD.faint }}>Pickup · {b.pickupCity}</div>}
                {b.method === 'wallet' && b.walletId && <div className="text-[10.5px]" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>{b.walletId}</div>}
              </div>
              {canEdit && <div className="flex flex-col gap-0.5 flex-none">
                <button onClick={() => setEdit(b)} title="Edit" className="p-1" style={{ borderRadius: 6 }}><Ic n="pencil" s={13} c={CD.mute} /></button>
                <button onClick={() => remove(b.id)} title="Remove" className="p-1" style={{ borderRadius: 6 }}><Ic n="trash" s={13} c={CD.faint} /></button>
              </div>}
            </div>); })}
        </div>
      ) : (
        <div className="text-[12px] py-4 text-center" style={{ color: CD.faint }}>No beneficiaries on file. {canEdit ? `Add who ${first} sends money to. It will be ready at the counter.` : ''}</div>
      )}
      {edit && <Portal><Tx.BeneficiaryModal init={edit === 'new' ? null : edit} sender={name} lockSender corridors={corridors} onClose={() => setEdit(null)} onSave={save} /></Portal>}
    </div>);
  }

  /* ---------- CLIENT COMPLIANCE SUMMARY (top of profile) ---------- */
  /* mirrors the bell / computeAlerts logic exactly so what's flagged at the
     menu bar is the same thing surfaced here on the contact. */
  function CompRow({ tone, soft, icon, title, sub, actionLabel, onAction }) {
    return (<div className="flex items-center gap-3 px-3.5 py-3" style={{ background: soft, borderRadius: 10 }}>
      <span className="grid place-items-center flex-none" style={{ width: 30, height: 30, borderRadius: 8, background: 'var(--cd-panel)' }}><Ic n={icon} s={16} c={tone} /></span>
      <div className="flex-1 min-w-0">
        <div className="text-[13px] font-semibold" style={{ color: CD.ink }}>{title}</div>
        <div className="text-[11.5px] mt-0.5" style={{ color: CD.mute }}>{sub}</div>
      </div>
      {actionLabel && <button onClick={onAction} className="flex items-center gap-1 text-[12px] font-medium flex-none px-2.5 py-1.5" style={{ color: tone, border: `1px solid ${tone}`, borderRadius: 7, background: 'var(--cd-panel)', whiteSpace: 'nowrap' }}>{actionLabel} <Ic n="chev" s={12} c={tone} /></button>}
    </div>);
  }
  function ClientCompliance({ name, rec, mine, flags, settings, canEdit, onOpenLedger, onFixId, standing }) {
    const live = mine.filter(r => r.status !== 'void');
    const rpt = live.filter(r => { const f = flags[r.id] || {}; return (f.single || f.agg24) && !r.filed; });
    const strRows = live.filter(r => { const f = flags[r.id] || {}; return f.str && !r.ackStr; });
    const kycRow = live.find(r => { const f = flags[r.id] || {}; return f.kyc && f.kyc !== 'ok'; });
    const idState = window.CDOS.idFileKyc ? window.CDOS.idFileKyc(rec) : 'Checking ID';
    const papers = !!(rec && rec.idType && rec.idNum);
    const handTyped = standing && standing.chip === 'ID typed by hand, not checked' && !(rec && rec.idCheckError);
    const fromCheck = (rec && rec.idCheckError) ? rec.idCheckError : handTyped ? 'ID typed by hand, not checked' : standing ? standing.gap : (idState === 'ok' ? null : idState);
    const kycReason = kycRow ? (flags[kycRow.id] || {}).kyc : fromCheck;
    const strAgg = strRows.reduce((m, r) => Math.max(m, (flags[r.id] || {}).agg || 0), 0);
    const win = (settings && +settings.structuringDays) || 7;
    const open = rpt.length + (strRows.length ? 1 : 0) + (kycReason ? 1 : 0);
    return (<div className="mb-5 p-4" style={{ background: CD.panel, border: `1px solid ${open ? CD.flag : CD.line}`, borderRadius: 12 }}>
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2 text-[10px] uppercase tracking-widest" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}><Ic n="shield" s={13} c={open ? CD.flag : CD.green} /> Compliance</div>
        {open ? <Pill text={`${open} open`} c={CD.flag} bg={CD.flagSoft} /> : <Pill text="All clear" c={CD.green} bg={CD.greenSoft} />}
      </div>
      {open === 0 ? (
        <div className="flex items-center gap-2 text-[12.5px] px-1 py-1" style={{ color: CD.mute }}><Ic n="checkcircle" s={15} c={CD.green} /> No open flags. Reportables filed, ID on file, no structuring pattern.</div>
      ) : (
        <div className="space-y-2">
          {rpt.length > 0 && <CompRow tone={CD.flag} soft={CD.flagSoft} icon="alert" title="Reportable, not yet filed" sub={`${rpt.length} transaction${rpt.length === 1 ? '' : 's'} over the reporting threshold awaiting a report.`} actionLabel="Review & file" onAction={() => onOpenLedger(name)} />}
          {strRows.length > 0 && <CompRow tone={CD.amber} soft={CD.amberSoft} icon="alert" title="Structuring watch" sub={`${win}-day cash-in ${fmtHome(strAgg)} across ${strRows.length} just-under deal${strRows.length === 1 ? '' : 's'}.`} actionLabel="Review in ledger" onAction={() => onOpenLedger(name)} />}
          {kycReason && <CompRow tone={CD.flag} soft={CD.flagSoft} icon="id" title="KYC / ID gap" sub={`Identification issue: ${kycReason}${/[.!?]$/.test(String(kycReason)) ? '' : '.'}`} actionLabel={canEdit ? 'Fix ID' : null} onAction={onFixId} />}
        </div>
      )}
    </div>);
  }


  /* ---- an identity document on screen ------------------------------------

     A scan of somebody's passport is the most sensitive thing this desk
     holds, and it used to sit rendered on any screen that happened to show
     the client — over the shoulder of whoever is at the counter, on a
     monitor a customer can see, for as long as the tab is open.

     So it is obscured until somebody asks for it, and asking is recorded.
     Not a permission — anybody who can open the client file can already
     see this if they want to, and pretending otherwise would be theatre.
     What it changes is that looking becomes deliberate and leaves a trace,
     which is the honest control: "who looked at this customer's passport,
     and when" is a question a regulator asks, and the answer used to be
     that nobody could say.

     WHAT CHANGED. That trace used to be a line in the browser's own audit
     list, which is a place a disclosure record cannot live: it dies with
     the browser profile, and — worse — the bytes were sitting in
     localStorage the whole time, so "recorded" was a promise this file
     made and any reader of the JSON could decline.

     Now the picture is on the server and there is no other copy. Clicking
     asks for it; the server writes who asked, when, at which till, and
     about which document, in the SAME transaction that returns the bytes.
     There is no path to the picture that does not write the row, because
     there is no other path to the picture.

     A desk with no server keeps the old behaviour — a local `src` and a
     local log line — because that is what it had yesterday and losing the
     scan would be worse than logging it locally.

     It re-covers when it unmounts, so walking away from the screen does
     not leave a document uncovered on it. */
  function IdScan({ src, alt, height, who, what, log, clientId, documentId, hasScan }) {
    const [shown, setShown] = useState(false);
    const [fetched, setFetched] = useState(null);
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState('');
    const api = (window.CDOS.Backend && window.CDOS.Backend.Clients) || null;
    const fromServer = !!(api && clientId && documentId && (hasScan !== false));
    const picture = fetched || src;
    if (!fromServer && !src) return null;

    const box = { border: `1px solid ${CD.line}`, borderRadius: 8, display: 'block', maxHeight: height || 120 };
    const reveal = async () => {
      if (!fromServer) {
        setShown(true);
        log && log('Identity document viewed', `${who || ''}${what ? ' · ' + what : ''}`.trim());
        return;
      }
      setBusy(true); setErr('');
      try {
        const opened = await api.revealDocument(clientId, documentId, what || '');
        setFetched(opened.dataUrl);
        setShown(true);
        /* The desk's own activity list still gets a line, because a
           teller watching that list should see this happen. The RECORD,
           though, is the server's row — this is a courtesy copy. */
        log && log('Identity document viewed', `${who || ''}${what ? ' · ' + what : ''} · recorded on the server`.trim());
      } catch (e) {
        setErr((e && e.message) || 'CurrencyDesk could not open that document.');
      } finally { setBusy(false); }
    };

    if (!shown) {
      return (<span className="inline-flex flex-col items-start gap-1">
        <button
          type="button"
          disabled={busy}
          title={fromServer
            ? 'Covered. Click to view — the desk records who opened it, and when.'
            : 'Covered. Click to view — the desk records that it was opened.'}
          onClick={reveal}
          className="relative grid place-items-center cursor-pointer"
          style={{ ...box, width: 168, height: height || 120, overflow: 'hidden', background: CD.panel }}>
          {/* Only a LOCAL scan can be blurred behind the cover — a
              server-held one is not in this browser yet, which is
              exactly the property that makes the audit row honest. */}
          {src && <img src={src} alt="" aria-hidden="true" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', filter: 'blur(14px)', opacity: 0.55 }} />}
          <span className="relative flex items-center gap-1.5 px-2 py-1 text-[10.5px] font-semibold" style={{ background: CD.panel, color: CD.mute, borderRadius: 7, fontFamily: 'Space Mono, monospace' }}>
            <Ic n="lock" s={11} c={CD.mute} /> {busy ? 'Opening…' : 'Show ID'}
          </span>
        </button>
        {err && <span className="text-[10.5px]" style={{ color: CD.flag, maxWidth: 220 }}>{err}</span>}
      </span>);
    }
    return (<span className="inline-flex flex-col items-start gap-1">
      <img src={picture} alt={alt || 'Identity document'} style={box} />
      <span className="flex items-center gap-2">
        <button type="button" onClick={() => { setShown(false); setFetched(null); }} className="text-[10.5px]" style={{ color: CD.mute, fontFamily: 'Space Mono, monospace' }}>Hide</button>
        {fromServer && <span className="text-[10.5px]" style={{ color: CD.faint }}>opening recorded</span>}
      </span>
    </span>);
  }

  /* ---- the same document, from anywhere else in the desk ----------------

     The owner wants a teller to be able to open a customer's ID from the
     TRANSACTION screen, not only from the client file — which is where
     they actually are when the question comes up.

     This is that, as one component. It takes the only thing the till has
     to hand — the customer's NAME — and resolves it to a client record
     through `lookup`, which searches aliases too, so a customer whose
     name was corrected last month still resolves from a transaction
     filed under the old spelling.

     More than one match is shown as more than one match. Two people
     share a name; picking one and rendering their passport beside
     somebody else's deal is the exact defect this whole change exists to
     end, and it would be a much worse version of it.

     Drop-in from cdos-txmodal.jsx, immediately after the CustomerCard:

       {customer && window.CDOS.ClientIdViewer && React.createElement(window.CDOS.ClientIdViewer, { name: customer, rec: clients[customer], log })}
     */
  function ClientIdViewer({ name, rec, log, height, compact }) {
    const api = (window.CDOS.Backend && window.CDOS.Backend.Clients) || null;
    const [state, setState] = useState({ status: 'idle', clients: [] });
    useEffect(() => {
      let live = true;
      if (!api || !name || !String(name).trim()) { setState({ status: 'none', clients: [] }); return; }
      setState({ status: 'loading', clients: [] });
      api.lookup(String(name).trim())
        .then(body => { if (live) setState({ status: 'ready', clients: body.clients || [] }); })
        /* A desk with no server, or a till whose session has gone, shows
           nothing here rather than an error beside a deal in progress —
           the client file is one click away and this is a convenience. */
        .catch(() => { if (live) setState({ status: 'none', clients: [] }); });
      return () => { live = false; };
    }, [name]);

    if (state.status !== 'ready' || !state.clients.length) return null;
    const withScans = state.clients
      .map(c => ({ client: c, documents: (c.documents || []).filter(d => d.hasScan) }))
      .filter(entry => entry.documents.length);
    if (!withScans.length) return null;
    const ambiguous = state.clients.length > 1;

    return (<div className="mt-2 p-3" style={{ border: `1px solid ${CD.line}`, borderRadius: 11, background: 'var(--cd-panel)' }}>
      <div className="flex items-center gap-2 mb-2">
        <Ic n="id" s={13} c={CD.mute} />
        <span className="text-[10px] uppercase tracking-widest" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>Identity documents on file</span>
      </div>
      {/* Said plainly, because a teller about to hand over cash is the
          person who needs to know it. */}
      {ambiguous && <div className="text-[11px] mb-2 px-2 py-1.5" style={{ background: CD.amberSoft, color: CD.ink, borderRadius: 7 }}>
        This desk has {state.clients.length} customers named {name}. Check you are looking at the right file before you open a document.
      </div>}
      <div className="flex flex-wrap gap-3">
        {withScans.map(entry => entry.documents.map(document => (
          <div key={document.documentId} className="flex flex-col gap-1">
            <IdScan
              clientId={entry.client.clientId}
              documentId={document.documentId}
              hasScan
              height={height || (compact ? 72 : 110)}
              who={entry.client.legalName}
              what={document.docType}
              log={log} />
            <span className="text-[10px]" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>
              {document.docType}{document.expiresOn ? ` · exp ${document.expiresOn}` : ''}
            </span>
          </div>
        )))}
      </div>
    </div>);
  }

  /* Where this customer is, in the words the till already uses.
     The number is the desk's own line — the pack, then what the desk
     set — never a figure typed into this screen. A utility bill in the
     folder below does not move this. */
  /* The check Persona is running for this client. The words are the
     status the server stored. The ID image and the name Persona read
     are not on this desk. */
  function IdentityCheck({ clientId, canEdit }) {
    if (window.CDOS.IdCheck) return <window.CDOS.IdCheck.Panel clientId={clientId} canEdit={canEdit} />;
    return null;
  }

  function ProcessStanding({ rec, settings, standing }) {
    const idLine = window.CDOS.identificationLimit(settings);
    const reportLine = window.CDOS.reportingLimit(settings);
    const stated = idLine.amount != null && idLine.currency && reportLine.amount != null && reportLine.currency;
    const article = reportLine.code === 'LCTR' || /^[AEIOU]/i.test(reportLine.code || '') ? 'an' : 'a';
    const rule = stated
      ? `This desk asks for identification at ${idLine.label} and ${article} ${reportLine.code} at ${reportLine.label}.`
      : 'This desk has no identification or reporting line stated, so neither number is shown here.';
    const fail = rec && rec.idCheckError;
    if (fail) {
      return (<div data-tour="identification" data-testid="client-where" className="client-where mb-3 p-3.5 min-w-0 max-w-full" style={{ background: CD.panel, border: `1px solid ${CD.line}`, borderRadius: 12 }}>
        <div className="text-[10px] uppercase tracking-widest mb-1.5" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>Where they are</div>
        <div className="flex items-start gap-2 min-w-0 max-w-full">
          <Pill text="Not identified" c={CD.mute} bg={CD.lineSoft} />
          <span data-testid="client-where-line" className="client-where-line text-[12.5px] min-w-0 flex-1 break-words" style={{ color: CD.ink }}>{rec.idCheckError}</span>
        </div>
        <div className="text-[11.5px] mt-1.5" style={{ color: CD.mute }}>{rule}</div>
      </div>);
    }
    if (standing) {
      const on = !!standing.onFile;
      const checked = window.CDOS.idBadgeTone('checked');
      const tone = on ? checked.c : CD.flag;
      const soft = on ? checked.bg : CD.flagSoft;
      return (<div data-tour="identification" data-testid="client-where" className="client-where mb-3 p-3.5 min-w-0 max-w-full" style={{ background: CD.panel, border: `1px solid ${CD.line}`, borderRadius: 12 }}>
        <div className="text-[10px] uppercase tracking-widest mb-1.5" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>Where they are</div>
        <div className="flex items-start gap-2 min-w-0 max-w-full">
          <Pill text={standing.title} c={tone} bg={soft} />
          <span data-testid="client-where-line" className="client-where-line text-[12.5px] min-w-0 flex-1 break-words" style={{ color: CD.ink }}>{standing.line}</span>
        </div>
        <div className="text-[11.5px] mt-1.5" style={{ color: CD.mute }}>{rule}</div>
      </div>);
    }
    const state = window.CDOS.idFileKyc ? window.CDOS.idFileKyc(rec) : 'Checking ID';
    const title = state === 'ID expired' ? 'ID expired' : state === 'ok' ? 'Identified' : state === 'Checking ID' ? 'Checking ID' : 'Not identified';
    const line = (rec && rec.idStanding && rec.idStanding.line) || (state === 'Checking ID' ? 'Checking ID' : 'No identity-document number is on this file yet.');
    const on = state === 'ok';
    const checked = window.CDOS.idBadgeTone('checked');
    const tone = on ? checked.c : CD.flag;
    const soft = on ? checked.bg : CD.flagSoft;
    return (<div data-tour="identification" data-testid="client-where" className="mb-3 p-3.5" style={{ background: CD.panel, border: `1px solid ${CD.line}`, borderRadius: 12 }}>
      <div className="text-[10px] uppercase tracking-widest mb-1.5" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>Where they are</div>
      <div className="flex items-start gap-2 min-w-0 max-w-full">
        <Pill text={title} c={tone} bg={soft} />
        <span data-testid="client-where-line" className="client-where-line text-[12.5px] min-w-0 flex-1 break-words" style={{ color: CD.ink }}>{line}</span>
      </div>
      <div className="text-[11.5px] mt-1.5" style={{ color: CD.mute }}>{rule}</div>
    </div>);
  }

  /* The papers filed for this customer. Search is over the label and
     the file name the desk gave them — not the bytes. A file the server
     holds is opened by asking for it, which is recorded. A file that is
     still only in this browser says so. */
  function FileFolder({ rec, canEdit, writer, log, name }) {
    const [q, setQ] = useState('');
    const [err, setErr] = useState('');
    const docs = rec.docs || [];
    const needle = q.trim().toLowerCase();
    const shown = needle
      ? docs.filter(d => `${d.label || ''} ${d.fileName || ''}`.toLowerCase().includes(needle))
      : docs;
    const open = async (doc) => {
      setErr('');
      if (doc.file && !doc.onServer) {
        window.open(doc.file, '_blank', 'noopener');
        log && log('File opened', `${name} · ${doc.label || 'file'} · this browser`);
        return;
      }
      const api = (window.CDOS.Backend && window.CDOS.Backend.Clients) || null;
      if (!api || !doc.fileId) { setErr('That file is not on the customer record.'); return; }
      try {
        const body = await api.revealFile(rec.clientId, doc.fileId);
        const opened = window.open(body.dataUrl, '_blank', 'noopener');
        if (!opened) setErr('The browser blocked the new tab. Allow pop-ups for this desk to open the file.');
        log && log('File opened', `${name} · ${doc.label || 'file'}`);
      } catch (e) {
        setErr((e && e.message) || 'CurrencyDesk could not open that file.');
      }
    };
    return (<div data-tour="file-folder" className="mb-5 p-4" style={{ background: CD.panel, border: `1px solid ${CD.line}`, borderRadius: 12 }}>
      <div className="flex items-center justify-between gap-3 mb-2">
        <div>
          <div className="text-sm font-semibold" style={{ color: CD.ink }}>Files{docs.length ? <span style={{ color: CD.mute, fontWeight: 500 }}> · {docs.length}</span> : null}</div>
          <div className="text-[11px] mt-0.5" style={{ color: CD.mute, maxWidth: 420 }}>Proof of address, source of funds, corporate filings, kept with this customer, not in this browser.</div>
        </div>
        {canEdit && <label className="flex items-center gap-1 text-[12px] font-medium cursor-pointer flex-none" style={{ color: CD.ink }}><Ic n="upload" s={13} c={CD.ink} /> Add file<input type="file" aria-label="Add a file to this customer" accept="image/*,application/pdf" className="hidden" onChange={e => { const f = e.target.files && e.target.files[0]; e.target.value = ''; if (f) writer.addFile(f); }} /></label>}
      </div>
      {docs.length > 0 && <div data-tour="file-search" className="flex items-center gap-2 px-2.5 py-1.5 mb-2" style={{ border: `1px solid ${CD.line}`, borderRadius: 8, background: 'var(--cd-panel)' }}>
        <Ic n="search" s={13} c={CD.mute} />
        <input value={q} onChange={e => setQ(e.target.value)} aria-label="Search files" placeholder="Search files" className="w-full outline-none text-[12.5px] bg-transparent" style={{ color: CD.ink }} />
      </div>}
      {err && <div className="text-[12px] mb-2" style={{ color: CD.flag }}>{err}</div>}
      {shown.length ? <div className="space-y-2">{shown.map((d, i) => (
        <div key={d.fileId || i} className="flex items-center gap-3 p-2.5" style={{ border: `1px solid ${CD.line}`, borderRadius: 10 }}>
          <span className="grid place-items-center flex-none" style={{ width: 34, height: 34, borderRadius: 7, background: CD.lineSoft }}><Ic n="filetext" s={15} c={CD.mute} /></span>
          <div className="flex-1 min-w-0">
            {canEdit
              ? <input defaultValue={d.label || ''} key={(d.fileId || i) + ':' + (d.label || '')} aria-label="File label" onBlur={e => writer.renameFile(d, e.target.value)} className="w-full text-[13px] font-medium px-2 py-1 outline-none" style={{ border: `1px solid ${CD.line}`, borderRadius: 7, background: 'var(--cd-panel)', color: CD.ink }} placeholder="What this file is" />
              : <div className="text-[13px] font-medium truncate" style={{ color: CD.ink }}>{d.label || d.fileName || 'File'}</div>}
            <div className="text-[10.5px] mt-1 truncate" style={{ color: CD.faint }}>{d.fileName || 'file'}{d.addedAt ? ` · added ${d.addedAt}` : ''}{!d.onServer && d.file ? ' · only on this browser' : ''}</div>
          </div>
          <button type="button" onClick={() => open(d)} className="text-[12px] font-medium flex-none" style={{ color: CD.ink }} aria-label={`Open ${d.label || d.fileName || 'file'}`}>Open</button>
          {!d.onServer && d.file && canEdit && <button type="button" onClick={() => writer.keepFile(d)} className="text-[12px] font-medium flex-none" style={{ color: CD.ink }}>Keep with customer</button>}
          {canEdit && <button type="button" onClick={() => writer.removeFile(d)} className="grid place-items-center flex-none" aria-label={`Remove ${d.label || 'file'}`} style={{ width: 26, height: 26, borderRadius: 7, color: CD.flag }}><Ic n="x" s={14} c={CD.flag} /></button>}
        </div>
      ))}</div> : <div className="text-[12px] py-3 text-center" style={{ color: CD.faint }}>{docs.length ? 'No files match that search.' : 'No files on this customer yet.'}</div>}
    </div>);
  }

  /* ---------- FULL PROFILE (double click) ---------- */
  function Profile({ name, rec, rows, clients, setClients, settings, me, canEdit, canExport, beneficiaries, setBeneficiaries, corridors, onOpenLedger, onClose, log, highlightTx, reload }) {
    const [edit, setEdit] = useState(false);   // always open read-only; Edit button enters edit mode
    const [fixId, setFixId] = useState(false);
    const [intakeErr, setIntakeErr] = useState('');
    /* Every editor below writes through here, and where it lands — the
       person, an identity document, or a picture of one — is decided in
       one place rather than in each control. See clientWriter. */
    const writer = clientWriter({ name, rec, setClients, reload, onError: setIntakeErr });
    const set = (k, v) => writer.field(k, v);
    const upload = async (k, file) => {
      const taken = await window.CDOS.intakeIdImage(file);
      if (!taken.ok) { setIntakeErr(taken.why); return; }
      setIntakeErr(''); set(k, taken.dataUrl);
      log && log(k === 'photo' ? 'ID scan saved' : 'Photo added', name);
    };
    const addGallery = async (file) => {
      const taken = await window.CDOS.intakeIdImage(file);
      if (!taken.ok) { setIntakeErr(taken.why); return; }
      setIntakeErr('');
      setClients(c => { const cur = c[name] || {}; const g = (cur.gallery || []).concat(taken.dataUrl); return { ...c, [name]: { ...cur, gallery: g } }; });
      log && log('Photo added', name);
    };
    const rmGallery = (i) => setClients(c => { const cur = c[name] || {}; const g = (cur.gallery || []).slice(); g.splice(i, 1); return { ...c, [name]: { ...cur, gallery: g } }; });
    /* Additional identity documents. Each is a ROW of its own now — the
       old shape had a "primary" ID as loose fields and the rest in an
       array, so the first one was structurally different from every
       other and every screen had to special-case it. */
    const addId = () => writer.addId();
    const setId = (i, k, v) => writer.setId(i, k, v);
    const rmId = (i) => writer.rmId(i);
    const uploadId = async (i, file) => {
      const taken = await window.CDOS.intakeIdImage(file);
      if (!taken.ok) { setIntakeErr(taken.why); return; }
      setIntakeErr(''); setId(i, 'photo', taken.dataUrl);
      log && log('ID document added', name);
    };
    const flags = useMemo(() => computeFlags(rows, clients, settings), [rows, clients, settings]);
    const mine = useMemo(() => rows.filter(r => r.customer === name).sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time)), [rows, name]);
    const st = clientStats(rows, name);
    const [standing, setStanding] = useState(null);
    const [readError, setReadError] = useState('');
    useEffect(() => {
      const api = window.CDOS.Backend && window.CDOS.Backend.IdCheck;
      const clientId = rec && rec.clientId;
      if (!api || !clientId) return undefined;
      let live = true;
      const pull = () => {
        api.checks(clientId).then((body) => {
          if (!live) return;
          setReadError('');
          setStanding(body && body.standing ? body.standing : null);
        }).catch(() => { if (live) { setStanding(null); setReadError('Could not read the ID check. Try again.'); } });
      };
      const onStanding = (event) => { if (!event.detail || event.detail.clientId !== clientId) return; pull(); };
      const onReread = (event) => { if (!event.detail || event.detail.clientId !== clientId) return; pull(); };
      pull();
      window.addEventListener("cdos-id-standing", onStanding);
      window.addEventListener("cdos-id-reread", onReread);
      return () => { live = false; window.removeEventListener("cdos-id-standing", onStanding); window.removeEventListener("cdos-id-reread", onReread); };
    }, [rec && rec.clientId]);
    const shown = readError ? { ...rec, idCheckError: readError } : rec;
    const [fallbackStat, fallbackCol, fallbackBg] = kycStatus(shown);
    const failedRead = !!(readError || (rec && rec.idCheckError));
    const handTyped = !failedRead && standing && standing.chip === 'ID typed by hand, not checked';
    const stat = failedRead ? (readError || rec.idCheckError) : handTyped ? 'ID typed by hand, not checked' : (standing ? standing.chip : fallbackStat);
    const checkedTone = window.CDOS.idBadgeTone('checked');
    const handTone = window.CDOS.idBadgeTone('hand');
    const col = failedRead || handTyped ? handTone.c : (standing ? (standing.onFile ? checkedTone.c : CD.flag) : fallbackCol);
    const bg = failedRead || handTyped ? handTone.bg : (standing ? (standing.onFile ? checkedTone.bg : CD.flagSoft) : fallbackBg);
    const corp = rec.kind === 'corporate';
    const reportable = mine.filter(r => (flags[r.id] || {}).single).length;
    const addr = fullAddr(rec);

    return (<div className="fixed inset-0 flex items-center justify-center p-3 md:p-6" style={{ background: 'var(--cd-scrim)', zIndex: 8000 }} onClick={onClose}>
      <div onClick={e => e.stopPropagation()} className="client-file w-full flex flex-col" style={{ maxWidth: 880, height: '92%', background: CD.paper, borderRadius: 16, boxShadow: '0 30px 70px -20px var(--cd-scrim)', overflow: 'hidden' }}>
        {/* header */}
        <div className="client-file-head flex items-start gap-4 px-6 py-5 flex-none" style={{ background: CD.panel, borderBottom: `1px solid ${CD.line}` }}>
          <div className="relative flex-none">
            <Avatar rec={rec} name={name} size={64} />
            {canEdit && <span className="absolute -bottom-1 -right-1"><PhotoCaptureMenu onPhoto={(data) => { set('avatar', data); log && log('Photo added', name); }} title="Set contact photo" badge={{ width: 24, height: 24, borderRadius: '50%', background: CD.ink, border: `2px solid ${CD.panel}` }} /></span>}
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap"><span className="client-file-name text-[20px] font-bold min-w-0" style={{ color: CD.ink }}>{name}</span><Pill text={corp ? 'Corporate' : 'Individual'} c={CD.mute} bg={CD.lineSoft} /><span data-testid="client-standing"><Pill text={stat} c={col} bg={bg} /></span>{failedRead && (rec.idCheckTries || 0) >= 3 && <button type="button" data-testid="id-check-try-again" onClick={() => window.dispatchEvent(new CustomEvent("cdos-id-reread", { detail: { clientId: rec.clientId } }))} className="text-[12px] font-medium" style={{ minHeight: 44, padding: "0 12px", border: `1px solid ${CD.line}`, borderRadius: 8, color: CD.ink, background: "var(--cd-panel)" }}>Try again</button>}{normalizeRisk(rec.risk) !== 'Normal' && <Pill text={normalizeRisk(rec.risk) + ' risk'} c={riskTone(rec.risk).c} bg={riskTone(rec.risk).bg} />}<window.CDOS.InfoTip title="Status & risk" body="Two independent reads on this contact: the KYC status is the ID you hold on file; the risk rating is the tier you've assigned for your own compliance." lines={[{k:'Verified',v:'ID on file and valid'},{k:'Missing ID',v:'no ID captured yet'},{k:'ID expiring',v:'expires soon, re-collect'},{k:'Risk tier',v:'Normal · Low · Medium · High'}]} /></div>
            <div className="flex flex-wrap gap-x-4 gap-y-0.5 mt-1.5 text-[12.5px]" style={{ color: CD.mute }}>
              {rec.email && <span className="flex items-center gap-1.5"><Ic n="mail" s={12} c={CD.faint} /> {rec.email}</span>}
              {rec.phone && <span className="flex items-center gap-1.5"><Ic n="phone" s={12} c={CD.faint} /> {rec.phone}</span>}
              {settings && settings.requireClientEmail && !rec.email && <span className="flex items-center gap-1 px-1.5 py-0.5 text-[10.5px] font-semibold" style={{ color: CD.amber, background: CD.amberSoft, borderRadius: 5 }}><Ic n="mail" s={11} c={CD.amber} /> email required</span>}
              {settings && settings.requireClientPhone && !rec.phone && <span className="flex items-center gap-1 px-1.5 py-0.5 text-[10.5px] font-semibold" style={{ color: CD.amber, background: CD.amberSoft, borderRadius: 5 }}><Ic n="phone" s={11} c={CD.amber} /> phone required</span>}
              {(corp ? rec.jurisdiction : rec.occupation) && <span className="flex items-center gap-1.5"><Ic n={corp ? 'mappin' : 'briefcase'} s={12} c={CD.faint} /> {corp ? rec.jurisdiction : rec.occupation}</span>}
            </div>
          </div>
          <div className="client-file-actions flex items-center gap-2 flex-none">
            {canEdit && <button onClick={() => setEdit(e => !e)} className="flex items-center gap-1.5 px-3 py-2 text-[13px] font-medium" style={{ border: `1px solid ${edit ? CD.ink : CD.line}`, background: edit ? CD.ink : 'transparent', color: edit ? 'var(--cd-on-ink)' : CD.ink, borderRadius: 8 }}><Ic n={edit ? 'check' : 'pencil'} s={14} c={edit ? 'var(--cd-on-ink)' : CD.ink} /> {edit ? 'Done' : 'Edit'}</button>}
            {canExport && <button onClick={() => exportClientReport(name, rec, rows, flags, settings)} className="flex items-center gap-1.5 px-3 py-2 text-[13px] font-semibold text-white" style={{ background: CD.ink, borderRadius: 8 }}><Ic n="filetext" s={14} c="var(--cd-on-ink)" /> Export report</button>}
            <button onClick={onClose} className="grid place-items-center" style={{ width: 34, height: 34, borderRadius: 8, color: CD.mute }}><Ic n="x" s={18} /></button>
          </div>
        </div>

        {/* body */}
        <div className="flex-1 overflow-auto px-6 py-5 min-w-0 max-w-full">
          {/* THE COLLISION, SAID OUT LOUD.

              The old store keyed customers by name, so two people called
              David Chen were one file and nobody was ever told. They are
              two records now — which is correct — and the desk is told
              every time it opens either of them, because the moment that
              matters is the one where somebody is about to hand cash to
              the wrong person's compliance history.

              `possibleDuplicate` is the migration's flag on a file whose
              SHAPE says it may already be two people merged: two
              documents of one type with different numbers. Nothing was
              split on the strength of it — splitting on a guess invents
              a customer who never existed — so it asks for a human. */}
          {(rec.possibleDuplicate || (rec.sameNameClientIds || []).length > 0) && (
            <div className="mb-4 flex items-start gap-2.5 px-3.5 py-3" style={{ background: CD.amberSoft, border: `1px solid ${CD.amber}`, borderRadius: 11 }}>
              <Ic n="users" s={16} c={CD.amber} />
              <div className="text-[12.5px]" style={{ color: CD.ink }}>
                {(rec.sameNameClientIds || []).length > 0 && (
                  <div><b>This desk has {(rec.sameNameClientIds || []).length + 1} customers called {name}.</b> They are separate files with separate histories. Check you are on the right one.</div>
                )}
                {rec.duplicateReason && <div className="mt-1" style={{ color: CD.mute }}>{rec.duplicateReason}</div>}
              </div>
            </div>
          )}
          {/* COMPLIANCE — first thing the owner sees, mirrors the menu-bar bell */}
          <ClientCompliance name={name} rec={shown} mine={mine} flags={flags} settings={settings} canEdit={canEdit} onOpenLedger={onOpenLedger} onFixId={() => setFixId(true)} standing={readError ? null : standing} />
          {/* Then the two things an operator came in for: where this
              customer is in identification, and the papers filed for them. */}
          <ProcessStanding rec={shown} settings={settings} standing={readError ? null : standing} />
          {rec && rec.clientId ? <IdentityCheck clientId={rec.clientId} canEdit={canEdit} /> : null}
          <FileFolder rec={rec} canEdit={canEdit} writer={writer} log={log} name={name} />
          {/* risk rating — always visible on the profile, set inline without entering edit mode */}
          <div className="flex items-center justify-between gap-3 flex-wrap mb-5 p-3.5" style={{ background: CD.panel, border: `1px solid ${CD.line}`, borderRadius: 12 }}>
            <div className="flex items-center gap-2.5"><span className="grid place-items-center flex-none" style={{ width: 32, height: 32, borderRadius: 9, background: CD.lineSoft }}><Ic n="shield" s={16} c={CD.mute} /></span><div><div className="flex items-center gap-1.5"><div className="text-[13px] font-semibold" style={{ color: CD.ink }}>Risk rating</div><window.CDOS.InfoTip title="Risk rating" body="Your own read on how much scrutiny a client needs. Setting it puts your judgment on the file — proof to examiners you run an active, risk-based program. It sharpens what the desk recommends, but never replaces the checks themselves: you still verify ID and file the reports required by law. You do your part — CurrencyDesk does the rest." lines={[{k:'Low · Normal',v:'standard handling'},{k:'Medium',v:'a closer watch'},{k:'High',v:'auto-deepens the ID check'}]} /></div><div className="text-[11px]" style={{ color: CD.mute }}>Your own compliance rating for this profile.</div></div></div>
            <div className="inline-flex items-stretch flex-none" style={{ border: `1px solid ${CD.line}`, borderRadius: 999, overflow: 'hidden', opacity: canEdit ? 1 : 0.65 }}>{RISK.map((r, i) => { const on = normalizeRisk(rec.risk) === r; const tn = riskTone(r); return <button key={r} type="button" disabled={!canEdit} onClick={() => set('risk', r)} className="flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium" style={{ background: on ? tn.bg : 'transparent', color: on ? tn.c : CD.mute, borderLeft: i ? `1px solid ${CD.line}` : 'none', cursor: canEdit ? 'pointer' : 'default' }}><span style={{ width: 6, height: 6, borderRadius: 999, background: tn.c, flex: 'none' }} />{r}</button>; })}</div>
          </div>
          {/* identity section. The line names the provider, or says checks are off. */}
          {/* A refused scan has to say so. The whole reason the ceiling
              exists is that oversized images used to be accepted and then
              silently lost when the desk's state would not save. */}
          {intakeErr && (
            <div className="flex items-start gap-2 px-3 py-2.5 mb-4 text-[12px]" style={{ background: CD.flagSoft, color: CD.flag, borderRadius: 9 }}>
              <Ic n="alert" s={14} c={CD.flag} />
              <span style={{ color: CD.ink }}>{intakeErr}</span>
              <button onClick={() => setIntakeErr('')} className="ml-auto text-[11px]" style={{ color: CD.mute }}>Dismiss</button>
            </div>
          )}
          <div className="mb-5">
            {window.CDOS.KYC ? <window.CDOS.KYC.SubjectPanel name={name} kind={rec.kind || 'individual'} rec={rec} clientId={rec && rec.clientId} by={me && me.name} setClients={setClients} settings={settings} /> : null}
          </div>
          {/* KPI strip */}
          <div className="grid grid-cols-4 gap-px mb-5" style={{ background: CD.line, border: `1px solid ${CD.line}`, borderRadius: 10, overflow: 'hidden' }}>
            {[['Transactions', String(st.n)], ['Lifetime volume', fmtHome(st.vol)], ['Fees paid', fmtHome(st.fees)], ['Reportable', String(reportable)]].map(([l, v], i) => (
              <div key={i} className="px-4 py-3" style={{ background: CD.panel }}><div className="text-[10px] uppercase tracking-wide" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>{l}</div><div className="text-[18px] font-semibold mt-0.5" style={{ color: CD.ink, fontVariantNumeric: 'tabular-nums' }}>{v}</div></div>
            ))}
          </div>

          {edit ? (
            <div className="space-y-5">
              <div className="p-4" style={{ background: CD.panel, border: `1px solid ${CD.line}`, borderRadius: 12 }}>
                <div className="flex items-center justify-between mb-3"><div className="text-sm font-semibold" style={{ color: CD.ink }}>Contact details</div>
                  <div className="inline-flex" style={{ border: `1px solid ${CD.line}`, borderRadius: 8, overflow: 'hidden' }}>{['individual', 'corporate'].map(k => <button key={k} onClick={() => set('kind', k)} className="px-3 py-1.5 text-xs capitalize" style={{ background: (rec.kind || 'individual') === k ? CD.ink : 'transparent', color: (rec.kind || 'individual') === k ? 'var(--cd-on-ink)' : CD.mute }}>{k}</button>)}</div>
                </div>
                <ContactEditor rec={rec} set={set} kind={rec.kind || 'individual'} />
              </div>
              <div className="p-4" style={{ background: CD.panel, border: `1px solid ${CD.line}`, borderRadius: 12 }}>
                <div className="flex items-center justify-between mb-3"><div className="text-sm font-semibold" style={{ color: CD.ink }}>Identity documents</div>{canEdit && <button type="button" onClick={addId} className="flex items-center gap-1 text-[12px] font-medium" style={{ color: CD.ink }}><Ic n="plus" s={13} c={CD.ink} /> Add ID</button>}</div>
                <div className="text-[10px] uppercase tracking-widest mb-2" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>Primary ID · drives KYC status</div>
                <KycEditor rec={rec} set={set} kind={rec.kind || 'individual'} onUpload={upload} canEdit={canEdit} who={name} log={log} />
                {(rec.ids || []).length > 0 && <div className="mt-3 space-y-3">{(rec.ids || []).map((d, i) => <IdEditorRow key={d.documentId || i} doc={d} i={i} kind={rec.kind || 'individual'} setId={setId} rmId={rmId} uploadId={uploadId} canEdit={canEdit} clientId={rec.clientId} who={name} log={log} />)}</div>}
              </div>
              <div className="p-4" style={{ background: CD.panel, border: `1px solid ${CD.line}`, borderRadius: 12 }}>
                <div className="text-sm font-semibold mb-2" style={{ color: CD.ink }}>Notes</div>
                <textarea value={rec.notes || ''} onChange={e => set('notes', e.target.value)} rows={3} className="w-full text-sm px-3 py-2 outline-none" style={{ border: `1px solid ${CD.line}`, borderRadius: 8, resize: 'vertical' }} placeholder="Source of funds, relationship, anything the next teller should know…" />
              </div>
            </div>
          ) : (
            <div className="grid md:grid-cols-2 gap-4">
              <div className="p-4" style={{ background: CD.panel, border: `1px solid ${CD.line}`, borderRadius: 12 }}>
                <div className="text-[10px] uppercase tracking-widest mb-1" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>{corp ? 'Corporate details' : 'Identity'}</div>
                {corp ? (<>
                  <KV icon="building" label="Legal name" value={name} />
                  <KV icon="calendar" label="Incorporated" value={rec.incorpDate} />
                  <KV icon="globe" label="Jurisdiction" value={rec.jurisdiction} />
                  <KV icon="briefcase" label="Nature of business" value={rec.business} />
                  <KV icon="users" label="Primary contact" value={[rec.contactName, rec.contactTitle].filter(Boolean).join(' · ')} />
                </>) : (<>
                  <KV icon="cake" label="Date of birth" value={rec.dob ? rec.dob + (ageFrom(rec.dob) != null ? `  ·  age ${ageFrom(rec.dob)}` : '') : ''} />
                  <KV icon="briefcase" label="Occupation" value={rec.occupation} />
                </>)}
              </div>
              <div className="p-4" style={{ background: CD.panel, border: `1px solid ${CD.line}`, borderRadius: 12 }}>
                <div className="text-[10px] uppercase tracking-widest mb-1" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>Contact</div>
                <KV icon="mail" label="Email" value={rec.email} />
                <KV icon="phone" label="Phone" value={rec.phone} />
                <KV icon="mappin" label="Address" value={addr} />
              </div>
              <div className="p-4" style={{ background: CD.panel, border: `1px solid ${CD.line}`, borderRadius: 12 }}>
                <div className="text-[10px] uppercase tracking-widest mb-1" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>Identification (KYC){(rec.ids || []).length > 0 && <span style={{ color: CD.mute }}> · {1 + (rec.ids || []).length} on file</span>}</div>
                <KV icon="id" label={corp ? 'Document' : 'ID type'} value={IDT.shownIdType(rec.idType)} />
                <SwitchedOffNote text={rec.idNotice} />
                {!isHealthType(rec.idType) && <KV icon="scroll" label="Number" value={rec.idNum ? <IdNumber num={rec.idNum} who={name} what={IDT.shownIdType(rec.idType) || 'primary ID'} log={log} /> : ''} mono />}
                <KV icon="calendar" label="Expiry" value={rec.idExpiry} />
                {(rec.photo || rec.primaryHasScan) && <div className="mt-2"><IdScan src={rec.photo} clientId={rec.clientId} documentId={rec.primaryDocumentId} hasScan={rec.primaryHasScan} height={120} who={name} what={rec.idType || 'primary ID'} log={log} /></div>}
                {(rec.ids || []).map((d, i) => (<div key={i} className="mt-3 pt-3" style={{ borderTop: `1px solid ${CD.lineSoft}` }}>
                  <div className="text-[10px] uppercase tracking-widest mb-1" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>Additional ID {i + 1}</div>
                  <KV icon="id" label="Type" value={IDT.shownIdType(d.type)} />
                  <SwitchedOffNote text={d.notice} />
                  {!isHealthType(d.type) && <KV icon="scroll" label="Number" value={d.num ? <IdNumber num={d.num} who={name} what={IDT.shownIdType(d.type) || 'additional ID'} log={log} /> : ''} mono />}
                  <KV icon="calendar" label="Expiry" value={d.expiry} />
                  {(d.photo || d.hasScan) && <div className="mt-2"><IdScan src={d.photo} clientId={rec.clientId} documentId={d.documentId} hasScan={d.hasScan} height={100} who={name} what={d.type || "additional ID"} log={log} /></div>}
                </div>))}
              </div>
              <div className="p-4" style={{ background: CD.panel, border: `1px solid ${CD.line}`, borderRadius: 12 }}>
                <div className="flex items-center justify-between mb-2"><div className="text-[10px] uppercase tracking-widest" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>Photos</div>
                  {canEdit && <label className="flex items-center gap-1 text-[11px] cursor-pointer" style={{ color: CD.mute }}><Ic n="camera" s={12} /> Add<input type="file" accept="image/*" className="hidden" onChange={e => e.target.files[0] && addGallery(e.target.files[0])} /></label>}
                </div>
                {(rec.gallery && rec.gallery.length) ? <div className="flex flex-wrap gap-2">{rec.gallery.map((g, i) => (<div key={i} className="relative group"><img src={g} alt="" style={{ width: 64, height: 64, objectFit: 'cover', borderRadius: 8, border: `1px solid ${CD.line}` }} />{canEdit && <button onClick={() => rmGallery(i)} className="absolute -top-1.5 -right-1.5 grid place-items-center" style={{ width: 18, height: 18, borderRadius: '50%', background: CD.flag, color: 'var(--cd-on-ink)' }}><Ic n="x" s={10} c="var(--cd-on-ink)" /></button>}</div>))}</div>
                  : <div className="text-[12px] py-3 text-center" style={{ color: CD.faint }}>No extra photos. {canEdit ? 'Add photos of the client or documents.' : ''}</div>}
                {rec.notes && <div className="mt-3 pt-3 text-[12px]" style={{ borderTop: `1px solid ${CD.lineSoft}`, color: CD.mute }}><b style={{ color: CD.ink }}>Notes:</b> {rec.notes}</div>}
              </div>
            </div>
          )}

          {/* beneficiaries — nested under this client */}
          <div className="mt-5">
            <ClientBeneficiaries name={name} beneficiaries={beneficiaries} setBeneficiaries={setBeneficiaries} corridors={corridors} canEdit={canEdit} log={log} />
          </div>

          {/* transactions */}
          <div className="mt-5">
            <div className="flex items-center justify-between mb-2">
              <div className="text-[10px] uppercase tracking-widest" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>Transaction history · {mine.length}</div>
              <button onClick={() => onOpenLedger(name)} className="text-[12px] font-medium flex items-center gap-1" style={{ color: CD.ink }}>Open in ledger <Ic n="chev" s={12} /></button>
            </div>
            <TxnList rows={mine} flags={flags} onOpen={() => onOpenLedger(name)} highlightRef={highlightTx} />
          </div>
        </div>
        {/* Inside the file's panel, which stops clicks. The sheet is a portal,
            but React still passes its clicks up through this tree, and the
            backdrop below closes the whole file on a click (#835). */}
        {fixId && window.CDOS.RecordIdSheet && React.createElement(window.CDOS.RecordIdSheet, { name, rec, setClients, log, onClose: () => setFixId(false), onDone: () => setFixId(false) })}
      </div>
    </div>);
  }

  /* ---------- NEW CONTACT ---------- */
  function NewContact({ onCreate, onClose, existing }) {
    const [name, setName] = useState('');
    const [kind, setKind] = useState('individual');
    const dupe = name.trim() && existing.includes(name.trim());
    return (<div className="fixed inset-0 flex items-center justify-center p-4" style={{ background: 'var(--cd-scrim)', zIndex: 8100 }} onClick={onClose}>
      <div onClick={e => e.stopPropagation()} className="w-full p-5" style={{ maxWidth: 380, background: CD.panel, borderRadius: 14, boxShadow: '0 24px 60px -16px var(--cd-scrim)' }}>
        <div className="flex items-center justify-between mb-3"><div className="text-[15px] font-semibold" style={{ color: CD.ink }}>New contact</div><button onClick={onClose} style={{ color: CD.mute }}><Ic n="x" s={16} /></button></div>
        <div className="inline-flex w-full mb-3" style={{ border: `1px solid ${CD.line}`, borderRadius: 8, overflow: 'hidden' }}>{['individual', 'corporate'].map(k => <button key={k} onClick={() => setKind(k)} className="flex-1 px-3 py-2 text-sm capitalize" style={{ background: kind === k ? CD.ink : 'transparent', color: kind === k ? 'var(--cd-on-ink)' : CD.mute }}>{k}</button>)}</div>
        <EditField label={kind === 'corporate' ? 'Legal / business name' : 'Full name'}><input autoFocus value={name} onChange={e => setName(e.target.value)} className={inCls} style={inSty} placeholder={kind === 'corporate' ? 'Acme Imports Ltd.' : 'Jane Doe'} onKeyDown={e => { if (e.key === 'Enter' && name.trim() && !dupe) onCreate(name.trim(), kind); }} /></EditField>
        {dupe && <div className="text-[11px] mt-1.5" style={{ color: CD.flag }}>A contact with this name already exists.</div>}
        <button disabled={!name.trim() || dupe} onClick={() => onCreate(name.trim(), kind)} className="w-full mt-4 py-2.5 text-sm font-semibold text-white" style={{ background: !name.trim() || dupe ? CD.mute : CD.ink, borderRadius: 9, opacity: !name.trim() || dupe ? 0.7 : 1 }}>Create contact</button>
      </div>
    </div>);
  }

  /* ---------- MAIN ---------- */
  function Clients({ rows, clients, setClients, settings, me, perms, log, openLedgerForClient, openProfileSignal, beneficiaries, setBeneficiaries, corridors }) {
    const can = (k) => me.role === 'Owner' ? true : !!perms.Teller[k];
    const canEdit = can('canEditKYC');
    const canExport = can('canExport');
    const store = useClientRecords();
    /* The ID pickers below offer this shop's accepted types; redraw
       when that list arrives or the owner changes it. */
    window.CDOS.useAcceptedIdTypes();
    const [saveErr, setSaveErr] = useState('');

    /* Pull the desk's customer files from the server and lay them over
       whatever this browser had, in the old shape, so that every screen
       which has not moved yet — the Ledger, the transaction modal,
       compliance, reports — keeps reading the object it always read.

       `setClients` is only called when the projection actually differs,
       because it feeds a localStorage write and a replication cycle; a
       projection that re-fires on every load would keep the desk saving
       forever. */
    const projected = useRef('');
    const reload = React.useCallback(async (force) => {
      await ClientRecords.load(force);
      setClients(previous => {
        const next = ClientRecords.project(previous);
        const signature = JSON.stringify(next);
        if (signature === projected.current) return previous;
        projected.current = signature;
        return next;
      });
    }, [setClients]);
    useEffect(() => { reload(true); }, [reload]);

    const [q, setQ] = useState('');
    const [filter, setFilter] = useState('all');   // all | individual | corporate | verified | attention
    const [quick, setQuick] = useState(null);
    const [profile, setProfile] = useState(null);
    const [highlightTx, setHighlightTx] = useState(null);
    const [adding, setAdding] = useState(false);
    const clickTimer = useRef(null);
    // external request (e.g. from a ledger transaction's KYC flag) to open a profile
    const lastSig = useRef(0);
    useEffect(() => { if (openProfileSignal && openProfileSignal.n && openProfileSignal.n !== lastSig.current) { lastSig.current = openProfileSignal.n; setQuick(null); setProfile(openProfileSignal.name); setHighlightTx(openProfileSignal.txRef || null); } }, [openProfileSignal]);

    const list = useMemo(() => {
      const m = {};
      rows.filter(r => r.status !== 'void').forEach(x => { const k = x.customer || '—'; if (!m[k]) m[k] = { name: k }; });
      Object.keys(clients).forEach(k => { if (!m[k]) m[k] = { name: k }; });
      return Object.values(m).map(c => ({ ...c, rec: clients[c.name] || {}, st: clientStats(rows, c.name) }))
        .sort((a, b) => b.st.vol - a.st.vol || a.name.localeCompare(b.name));
    }, [rows, clients]);

    const counts = useMemo(() => {
      let ind = 0, corp = 0, ver = 0, att = 0;
      list.forEach(c => { if ((c.rec.kind || 'individual') === 'corporate') corp++; else ind++; const [s] = kycStatus(c.rec, settings, c.name); if (c.rec.idStanding ? c.rec.idStanding.onFile : isVerified(s)) ver++; if (c.rec.idStanding ? !c.rec.idStanding.onFile : !isVerified(s)) att++; });
      return { all: list.length, individual: ind, corporate: corp, verified: ver, attention: att };
    }, [list, settings]);

    const shown = useMemo(() => list.filter(c => {
      const r = c.rec;
      if (filter === 'individual' && (r.kind || 'individual') !== 'individual') return false;
      if (filter === 'corporate' && r.kind !== 'corporate') return false;
      const [s] = kycStatus(r, settings, c.name);
      if (filter === 'verified' && !(r.idStanding ? r.idStanding.onFile : isVerified(s))) return false;
      if (filter === 'attention' && (r.idStanding ? r.idStanding.onFile : isVerified(s))) return false;
      if (!q) return true;
      const files = (r.docs || []).map(d => `${d.label || ''} ${d.fileName || ''}`).join(' ');
      /* A health number is never searched, even one still cached. */
      const idNum = isHealthType(r.idType) ? '' : (r.idNum || '');
      const blob = `${c.name} ${r.email || ''} ${r.phone || ''} ${idNum} ${r.occupation || ''} ${r.business || ''} ${r.contactName || ''} ${files}`.toLowerCase();
      return blob.includes(q.toLowerCase());
    }), [list, q, filter, settings]);

    const onClick = (name) => { setQuick(null); setHighlightTx(null); setProfile(name); };
    const onDbl = (name) => { setProfile(name); };
    const setField = (name, k, v) =>
      clientWriter({ name, rec: clients[name], setClients, reload, onError: setSaveErr }).field(k, v);
    /* Through the same ceiling as every other intake. An oversized scan
       used to be accepted here with a bare FileReader and then silently
       lost when the desk's state would not save — see intakeIdImage in
       cdos-base.jsx and tests/e2e/id-intake-seam.spec.ts. */
    const upload = async (name, k, file) => {
      const taken = await window.CDOS.intakeIdImage(file);
      if (!taken.ok) { setSaveErr(taken.why); return; }
      setSaveErr('');
      setField(name, k, taken.dataUrl);
      log && log('ID scan saved', name);
    };
    const createContact = async (name, kind) => {
      const api = (window.CDOS.Backend && window.CDOS.Backend.Clients) || null;
      if (api && ClientRecords.serverBacked()) {
        try {
          /* A name COLLISION is not refused. Two people called David
             Chen are two customers, and a product that will not let the
             second one exist is the same defect as one that merges them
             wearing a warning label. The record comes back saying who
             else shares the name, and the profile says so on screen. */
          await api.create({ legalName: name, kind: kind === 'corporate' ? 'business' : 'individual' });
          await reload(true);
        } catch (e) {
          setSaveErr((e && e.message) || 'CurrencyDesk could not create that contact. Nothing was saved.');
          return;
        }
      } else {
        setClients(c => ({ ...c, [name]: { ...(c[name] || {}), kind, createdAt: stampToday() } }));
      }
      log && log('Contact created', `${name} · ${kind}`);
      setAdding(false);
      setProfile(name);
    };

    const quickRec = quick ? (clients[quick] || {}) : null;
    const profileRec = profile ? (clients[profile] || {}) : null;
    const FILTERS = [['all', 'All', counts.all], ['individual', 'People', counts.individual], ['corporate', 'Businesses', counts.corporate], ['verified', 'Verified', counts.verified], ['attention', 'Needs attention', counts.attention]];

    return (<div className="flex flex-col" style={{ height: '100%' }}>
      {/* toolbar */}
      <div data-tour="clients" className="flex items-center gap-2 px-4 py-3 flex-none" style={{ borderBottom: `1px solid ${CD.line}`, background: CD.panel }}>
        <div className="flex items-center gap-2 px-3 py-2 flex-1 min-w-0" style={{ background: CD.paper, border: `1px solid ${CD.line}`, borderRadius: 8 }}><Ic n="search" s={15} c={CD.mute} /><input value={q} onChange={e => setQ(e.target.value)} placeholder="Search name, phone, or a file on their record…" className="w-full outline-none text-sm bg-transparent" />{q && <button onClick={() => setQ('')} style={{ color: CD.mute }}><Ic n="x" s={13} /></button>}</div>
        {canEdit && <button onClick={() => setAdding(true)} className="flex items-center gap-1.5 px-3.5 py-2 text-sm font-semibold text-white flex-none" style={{ background: CD.ink, borderRadius: 8 }}><Ic n="userplus" s={15} c="var(--cd-on-ink)" /> New contact</button>}
      </div>
      {/* A save that failed, or a shared record that quietly is not one.
          Both are said out loud: a teller who believes a file is updated
          when the next till still sees the old one is the failure this
          whole change exists to end. */}
      {(saveErr || store.trouble()) && (
        <div className="flex items-start gap-2 px-4 py-2.5 flex-none text-[12px]" style={{ background: CD.flagSoft }}>
          <Ic n="alert" s={14} c={CD.flag} />
          <span style={{ color: CD.ink }}>{saveErr || store.trouble()}</span>
          {saveErr && <button onClick={() => setSaveErr('')} className="ml-auto text-[11px]" style={{ color: CD.mute }}>Dismiss</button>}
        </div>
      )}
      {/* filter chips */}
      <div className="flex flex-wrap items-center gap-1.5 px-4 py-2.5 flex-none" style={{ borderBottom: `1px solid ${CD.lineSoft}` }}>
        {FILTERS.map(([id, label, n]) => (
          <button key={id} data-testid={`client-filter-${id}`} onClick={() => setFilter(id)} className="text-[12px] px-2.5 py-1.5 font-medium flex items-center gap-1.5" style={{ borderRadius: 999, background: filter === id ? CD.ink : 'transparent', color: filter === id ? 'var(--cd-on-ink)' : CD.mute, border: `1px solid ${filter === id ? CD.ink : CD.line}` }}>
            {label}<span style={{ opacity: 0.7, fontVariantNumeric: 'tabular-nums' }}>{n}</span>
          </button>
        ))}
        <span className="ml-auto text-[11.5px]" style={{ color: CD.faint }}>{shown.length} of {list.length} contacts</span>
      </div>
      {/* grid */}
      <div className="flex-1 overflow-auto p-4">
        {shown.length === 0 ? (
          <div className="flex flex-col items-center justify-center text-center py-16" style={{ color: CD.mute }}>
            <Ic n="users" s={28} c={CD.faint} /><div className="mt-3 text-sm font-medium" style={{ color: CD.ink }}>No contacts match</div>
            <div className="text-[12px] mt-1">{q ? 'Try a different search.' : 'Add your first contact or post a transaction.'}</div>
          </div>
        ) : (
          <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))' }}>
            {shown.map(c => { const [st, col, bg] = kycStatus(c.rec, settings, c.name); const corp = c.rec.kind === 'corporate'; const verified = isVerified(st); const risk = normalizeRisk ? normalizeRisk(c.rec.risk) : (c.rec.risk || 'Normal'); const rt = riskTone ? riskTone(risk) : { c: CD.mute, bg: CD.lineSoft }; const attention = /expir|no id|missing/i.test(st); const accent = attention ? CD.flag : verified ? CD.green : CD.line; return (
              <div key={c.name} onClick={() => onClick(c.name)} onDoubleClick={() => onDbl(c.name)} role="button" tabIndex={0}
                className="cursor-pointer select-none" style={{ background: CD.panel, border: `1px solid ${CD.line}`, borderRadius: 13, overflow: 'hidden', transition: 'border-color .12s, box-shadow .12s, transform .08s' }}
                onMouseEnter={e => { e.currentTarget.style.borderColor = CD.ink; e.currentTarget.style.boxShadow = '0 8px 22px -12px var(--cd-shade)'; e.currentTarget.style.transform = 'translateY(-1px)'; }}
                onMouseLeave={e => { e.currentTarget.style.borderColor = CD.line; e.currentTarget.style.boxShadow = 'none'; e.currentTarget.style.transform = 'none'; }}>
                {/* header — dossier style, accent keyed to KYC standing */}
                <div className="flex items-start gap-3 p-3.5" style={{ borderLeft: `3px solid ${accent}` }}>
                  <Avatar rec={c.rec} name={c.name} size={44} ring />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="font-semibold truncate" style={{ color: CD.ink, fontSize: 14 }}>{c.name}</span>
                      {verified && <Ic n="checkcircle" s={13} c={CD.green} />}
                    </div>
                    <div className="flex items-center gap-1.5 mt-1">
                      <span className="inline-flex items-center gap-1 text-[9.5px] px-1.5 py-0.5" style={{ background: CD.lineSoft, color: CD.mute, borderRadius: 5, fontFamily: 'Space Mono, monospace', letterSpacing: '.03em' }}><Ic n={corp ? 'building' : 'users'} s={10} c={CD.mute} />{corp ? 'BUSINESS' : 'INDIVIDUAL'}</span>
                      <span className="text-[9.5px] px-1.5 py-0.5 font-semibold" style={{ background: rt.bg, color: rt.c, borderRadius: 5 }}>{risk}</span>
                    </div>
                    {(c.rec.docs || []).length > 0 && <div className="text-[11px] mt-1" style={{ color: CD.mute }}>{(c.rec.docs || []).length} {(c.rec.docs || []).length === 1 ? 'file' : 'files'} on file</div>}
                  </div>
                  <Pill text={st} c={col} bg={bg} />
                </div>
                {/* rate-board readout: the numbers that matter, in mono */}
                <div className="grid" style={{ borderTop: `1px solid ${CD.lineSoft}`, gridTemplateColumns: 'auto minmax(7.6rem, 1.7fr) minmax(0, 1fr)' }}>
                  {[['TXNS', String(c.st.n)], ['VOLUME', c.st.vol == null ? 'None yet' : fmtHome(c.st.vol)], ['LAST SEEN', c.st.last || 'Not set']].map(([l, v], i) => (
                    <div key={l} className="px-2.5 py-2.5" style={{ borderLeft: i ? `1px solid ${CD.lineSoft}` : 'none', minWidth: 0 }}>
                      <div className="text-[8.5px] uppercase tracking-widest" style={{ color: CD.faint, fontFamily: 'Space Mono, monospace' }}>{l}</div>
                      <div className="text-[12.5px] font-bold" style={{ color: CD.ink, fontFamily: 'Space Mono, monospace', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>{v}</div>
                    </div>
                  ))}
                </div>
              </div>); })}
          </div>
        )}
        <p className="mt-3 text-[11px] flex items-center gap-1.5" style={{ color: CD.faint }}><Ic n="id" s={12} /> Click a contact to open their full profile. Contacts created at the till appear here automatically.</p>
      </div>

      {quick && <Portal><QuickCard name={quick} rec={quickRec} rows={rows} flags={computeFlags(rows, clients, settings)} settings={settings} me={me} canEdit={canEdit} beneficiaries={beneficiaries} corridors={corridors} setField={(k, v) => setField(quick, k, v)} onUpload={(k, f) => upload(quick, k, f)} onExpand={() => { setProfile(quick); setQuick(null); }} onOpenLedger={(n) => { setQuick(null); openLedgerForClient(n); }} onClose={() => setQuick(null)} /></Portal>}
      {profile && <Portal><Profile name={profile} rec={profileRec} rows={rows} clients={clients} setClients={setClients} settings={settings} me={me} canEdit={canEdit} canExport={canExport} beneficiaries={beneficiaries} setBeneficiaries={setBeneficiaries} corridors={corridors} onOpenLedger={(n) => { setProfile(null); openLedgerForClient(n); }} onClose={() => { setProfile(null); setHighlightTx(null); }} log={log} highlightTx={highlightTx} reload={reload} /></Portal>}
      {/* The reload below is AWAITED before the profile opens. It was fired
          and forgotten, so the file that came up was whatever the browser
          happened to be holding — and the one fact a brand-new file has
          that the browser cannot know is that somebody else on this desk
          already has that name. A teller opened a second David Chen and
          was not told there was a first, which is the whole reason these
          records moved to the server. */}
      {adding && (window.CDOS.KYC && window.CDOS.KYC.NewContactFlow
        ? <window.CDOS.KYC.NewContactFlow by={me && me.name} setClients={setClients} onClose={() => setAdding(false)} onDone={async (n) => { setAdding(false); try { await reload(true); } catch (e) { /* the file still opens; it just opens on what the browser has */ } setProfile(n); }} />
        : <Portal><NewContact existing={Object.keys(clients)} onCreate={createContact} onClose={() => setAdding(false)} /></Portal>)}
    </div>);
  }

  /* The transaction sheet's "Record the ID" opens THIS editor — the same
     type, number, issued, expiry, and scan the client file uses — and
     the save goes through the client document API. A deal must not be
     able to call a customer identified from fields that never left the
     browser. */
  function RecordIdSheet({ name, rec, setClients, log, onClose, onDone }) {
    window.CDOS.useAcceptedIdTypes();
    const [phase, setPhase] = useState('loading');
    const [file, setFile] = useState(rec || {});
    const startsFresh = !!(rec && isHealthType(rec.idType));
    const [draft, setDraft] = useState({
      idType: (!startsFresh && rec && rec.idType) || '',
      idNum: (!startsFresh && rec && rec.idNum) || '',
      idIssued: (!startsFresh && rec && rec.idIssued) || '',
      idExpiry: (!startsFresh && rec && rec.idExpiry) || '',
      photo: (!startsFresh && rec && rec.photo) || null,
    });
    const [err, setErr] = useState('');
    const [leaving, setLeaving] = useState(false);
    const set = (k, v) => setDraft(d => ({ ...d, [k]: v }));
    const upload = async (k, fileIn) => {
      const taken = await window.CDOS.intakeIdImage(fileIn);
      if (!taken.ok) { setErr(taken.why); return; }
      setErr('');
      set(k, taken.dataUrl);
    };
    useEffect(() => {
      let live = true;
      (async () => {
        const shared = window.CDOS.ClientRecords;
        if (!shared) {
          if (!live) return;
          setFile(rec || {});
          setPhase('edit');
          return;
        }
        try {
          /* The client list is fetched when the Clients screen mounts.
             A deal opened from the till has not mounted it, so the store
             is still unknown and serverBacked() is false. Treating that
             as "this desk has no server" writes the document into this
             browser and nowhere else. Load first, then decide. */
          await shared.load(true);
          if (!live) return;
          if (!shared.serverBacked()) {
            setFile(rec || {});
            setPhase('edit');
            return;
          }
          let serverRec = rec && rec.clientId ? shared.byId(rec.clientId) : null;
          if (!serverRec) {
            const matches = shared.byName(name);
            if (matches.length > 1) {
              if (!live) return;
              setErr('More than one customer has this name. Open their file and record the ID there.');
              setPhase('error');
              return;
            }
            serverRec = matches[0] || null;
          }
          if (!live) return;
          if (serverRec) {
            const api = window.CDOS.Backend && window.CDOS.Backend.Clients;
            const desk = api && api.toDeskRecord ? api.toDeskRecord(serverRec, rec || {}) : Object.assign({}, rec || {}, { clientId: serverRec.clientId });
            setClients(prev => shared.project(prev));
            setFile(desk);
            /* A health card on file is not the ID being recorded. Its
               dates are not carried into the new one. */
            const fresh = isHealthType(desk.idType);
            setDraft({
              idType: fresh ? '' : (desk.idType || ''),
              idNum: fresh ? '' : (desk.idNum || ''),
              idIssued: fresh ? '' : (desk.idIssued || ''),
              idExpiry: fresh ? '' : (desk.idExpiry || ''),
              photo: fresh ? null : (desk.photo || null),
            });
          } else {
            setFile(rec || {});
          }
          setPhase('edit');
        } catch (e) {
          if (!live) return;
          setErr((e && e.message) || 'CurrencyDesk could not open this customer.');
          setPhase('error');
        }
      })();
      return () => { live = false; };
    }, [name]);
    const ready = !!(draft.idType && String(draft.idNum || '').trim() && draft.idExpiry);
    const save = async () => {
      if (leaving || phase !== 'edit') return;
      if (!ready) { setErr('Type, number, and expiry are required.'); return; }
      if (isHealthType(draft.idType)) { setErr(IDT.HEALTH_CARD_REFUSAL); return; }
      setLeaving(true);
      setErr('');
      const payload = {
        idType: draft.idType,
        idNum: String(draft.idNum).trim(),
        idIssued: draft.idIssued || null,
        idExpiry: draft.idExpiry,
        photo: draft.photo || null,
        kind: (file && file.kind) || (rec && rec.kind) || 'individual',
      };
      try {
        const shared = window.CDOS.ClientRecords;
        if (shared && !shared.serverBacked()) await shared.load(true);
        if (shared && shared.serverBacked()) {
          let clientId = file && file.clientId;
          const api = window.CDOS.Backend && window.CDOS.Backend.Clients;
          if (!clientId) {
            const created = await shared.open(name, payload);
            if (!created || !created.clientId) throw new Error('CurrencyDesk could not open a file for this customer.');
            clientId = created.clientId;
          } else if (file.primaryDocumentId && api && !isHealthType(file.idType)) {
            await api.updateDocument(clientId, file.primaryDocumentId, {
              docType: payload.idType,
              docNumber: payload.idNum,
              issuedOn: payload.idIssued,
              expiresOn: payload.idExpiry,
              ...(payload.photo ? { scanDataUrl: payload.photo } : {}),
            });
            await shared.load(true);
          } else {
            await shared.record(clientId, payload);
          }
          setClients(prev => shared.project(prev));
          if (clientId) window.dispatchEvent(new CustomEvent('cdos-id-standing', { detail: { clientId } }));
        } else {
          const today = stampToday();
          setClients(c => ({ ...c, [name]: { ...(c[name] || {}), idType: payload.idType, idNum: payload.idNum, idIssued: payload.idIssued || '', idExpiry: payload.idExpiry, photo: payload.photo, updatedAt: today } }));
        }
        log && log('ID document recorded', name + ' · ' + payload.idType);
        onDone();
      } catch (e) {
        setErr((e && e.message) || 'CurrencyDesk could not save that ID. Nothing was saved.');
        setLeaving(false);
      }
    };
    const shown = phase === 'edit' ? Object.assign({}, file, draft) : file;
    /* The "no longer accepts" line is about the type on file. Once a
       different type is picked here it no longer applies. */
    if (shown && file && shown.idType !== file.idType) shown.idNotice = '';
    return (
      <Portal>
        <div className="cd-tx-record fixed inset-0 flex items-center justify-center p-4" style={{ background: 'var(--cd-scrim)', zIndex: 9400 }} onMouseDown={onClose}>
          <div role="dialog" aria-label="Record the ID" onMouseDown={e => e.stopPropagation()} className="cd-tx-record-card w-full flex flex-col" style={{ maxWidth: 520, maxHeight: '92%', background: CD.paper, borderRadius: 16, boxShadow: '0 24px 70px var(--cd-scrim)', overflow: 'hidden' }}>
            <div className="flex items-center gap-3 px-5 py-4 flex-none" style={{ background: CD.panel, borderBottom: `1px solid ${CD.line}` }}>
              <span className="grid place-items-center flex-none" style={{ width: 38, height: 38, background: CD.ink, borderRadius: 10 }}><Ic n="id" s={18} c="var(--cd-on-ink)" /></span>
              <div className="flex-1 min-w-0">
                <div className="text-[15px] font-semibold leading-tight" style={{ color: CD.ink }}>Record the ID</div>
                <div className="cd-tx-record-sub min-w-0" style={{ color: CD.mute }}>
                  <div className="cd-tx-record-sub-long text-[11.5px] truncate">{name} · type, number, and expiry go on their file</div>
                  <div className="cd-tx-record-sub-short text-[11.5px]">Type, number and expiry</div>
                </div>
              </div>
              <button type="button" onClick={onClose} aria-label="Back to the deal" className="grid place-items-center flex-none" style={{ width: 44, height: 44, borderRadius: 8, color: CD.mute }}><Ic n="x" s={18} /></button>
            </div>
            <div className="flex-1 overflow-auto px-5 py-4">
              {phase === 'loading' && <div className="text-[13px] py-6 text-center" style={{ color: CD.mute }}>Opening the customer file…</div>}
              {phase === 'error' && <div className="text-[13px] py-4" style={{ color: CD.flag }}>{err}</div>}
              {phase === 'edit' && isHealthType(file && file.idType) && <div className="text-[12.5px] mb-3" style={{ color: CD.ink }}>{IDT.HEALTH_CARD_SHOWN}. {IDT.HEALTH_CARD_REFUSAL}</div>}
              {phase === 'edit' && (
                <KycEditor rec={shown} set={set} kind={(file && file.kind) || 'individual'} onUpload={upload} canEdit={!leaving} who={name} log={log} />
              )}
              {phase === 'edit' && err && <div role="alert" className="text-[12px] mt-3" style={{ color: CD.flag }}>{err}</div>}
            </div>
            <div className="flex items-center gap-2 px-5 py-3.5 flex-none" style={{ borderTop: `1px solid ${CD.line}`, background: CD.panel }}>
              <button type="button" onClick={onClose} className="px-3.5 py-2.5 text-sm font-medium" style={{ border: `1px solid ${CD.line}`, borderRadius: 9, color: CD.mute, minHeight: 44 }}>Back to the deal</button>
              <div className="flex-1" />
              <button type="button" onClick={save} disabled={!ready || leaving || phase !== 'edit'} className="px-4 py-2.5 text-sm font-semibold" style={{ background: (ready && !leaving && phase === 'edit') ? CD.ink : CD.lineSoft, color: (ready && !leaving && phase === 'edit') ? 'var(--cd-on-ink)' : CD.faint, borderRadius: 9, minHeight: 44 }}>{leaving ? 'Saving…' : 'Save and return'}</button>
            </div>
          </div>
        </div>
      </Portal>
    );
  }

  /* `ClientIdViewer` is exported so the TRANSACTION screen can open a
     customer's ID without opening their file — which is where a teller
     actually is when the question comes up. One line, and the reveal it
     performs writes the same server audit row as the client file's:

       {customer && window.CDOS.ClientIdViewer && React.createElement(window.CDOS.ClientIdViewer, { name: customer, rec: clients[customer], log })}

     `ClientRecords` is exported for the new-contact flow in
     cdos-kyc.jsx, which can run from screens that never mount this
     one. `RecordIdSheet` is that same identity editor, opened from a
     deal that needs a document on the server. */
  window.CDOS = Object.assign(window.CDOS || {}, { Clients, ClientIdViewer, ClientRecords, IdScan, RecordIdSheet });
})();
