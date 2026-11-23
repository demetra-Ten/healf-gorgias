// ── Calls (Gorgias Voice) inside the Gorgias simulator ─────────────────────
// Every ticket is also an inbound phone call from the same customer. The trainee answers,
// talks out loud (Chrome speech recognition), and an AI customer (n8n "Healf Training - Call
// Customer") replies out loud. An open call uses the normal ticket screen: the conversation
// where the messages go, call controls where the reply box goes, and the usual customer
// sidebar (Shopify, Recharge) on the right. Hanging up -> wrap-up -> n8n "Healf Training -
// Call Scoring" -> saved on call_attempts. Shopify/Recharge actions done during the call are
// stamped with the call (call_id), so they don't also count on the ticket's email reply.
// Loaded by practice.html after its own script; uses its globals (db, trainee, tickets,
// categories, activeTicketId, renderCustomerSidebar, loadShopActions, loadRcActions, showTableView).
const CallSim = (() => {
  const CUSTOMER_HOOK = 'https://aiwellbeing.app.n8n.cloud/webhook/call-customer';
  const SCORE_HOOK = 'https://aiwellbeing.app.n8n.cloud/webhook/call-score';
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const e = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
  const ini = n => String(n || '?').split(' ').map(x => x[0]).slice(0, 2).join('').toUpperCase();
  const first = t => String(t.customer_name || '').split(' ')[0];
  const phoneOf = t => '+44 75' + String(10000000 + (Number(t.id) * 15485863) % 89999999).replace(/(\d{2})(\d{3})(\d{3})/, '$1 $2 $3');
  const PHONE = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"><path d="M6 3.5h3.5l1.7 4.4-2.3 1.5a10 10 0 0 0 5.7 5.7l1.5-2.3 4.4 1.7V18a2.5 2.5 0 0 1-2.5 2.5A15 15 0 0 1 3.5 6 2.5 2.5 0 0 1 6 3.5z"/></svg>';
  const PAUSE = '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="6.5" y="5" width="4" height="14" rx="1"/><rect x="13.5" y="5" width="4" height="14" rx="1"/></svg>';
  const MIC = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="3.5" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3"/></svg>';

  let attempts = [], call = null, rec = null, recOn = false, heard = '', silenceT = null, catFilter = '';

  // ── What the customer knows, built from the ticket ──
  function situationOf(t) {
    return stripSent(t.message || '').replace(/⟦MARKETING⟧[\s\S]*/, '')
      .replace(/\[\[LOLA\]\]/g, '\n(Earlier automated email from Healf:)\n').replace(/\[\[AGENT\]\]/g, '\n(Earlier email from a Healf agent:)\n')
      .replace(/\[\[CUSTOMER\]\]/g, '\n(Your reply:)\n').trim();
  }
  function ordersOf(t) {
    return parseOrders(t).map(o => o.number + ' (' + (o.date || 'date unknown') + ', ' + (o.value || '') + ', ' + (fulfilment(o.status) || { label: 'Unfulfilled' }).label + '): ' +
      String(o.items || '').split('\n').filter(x => x.trim()).map(l => { const s = shopLine(l); return s.title + ' x' + s.qty; }).join('; ')).join('\n');
  }
  const subscriptionOf = t => Number(t.category_id) === 5 ? rcStateText(t, []) : '';

  async function loadAttempts() {
    try { const { data, error } = await db.from('call_attempts').select('id,ticket_id,score').eq('trainee_id', trainee.id); attempts = error ? [] : (data || []); }
    catch (err) { attempts = []; }
    const n = document.getElementById('nav-calls-count'); if (n) n.textContent = callable().length;
  }
  const callable = () => (tickets || []).filter(t => String(t.message || '').trim() && t.category_id != null);

  // ── The Calls view (the queue) ──
  function show() {
    if (!leaveCall()) return;
    activeTicketId = null;
    document.getElementById('ticket-table-view').style.display = 'none';
    document.getElementById('ticket-detail').style.display = 'none';
    const v = document.getElementById('co-view'); v.style.display = 'block';
    document.querySelectorAll('.leftnav-top .nav-item, #category-nav .nav-item, #co-nav .nav-item').forEach(el => el.classList.remove('active'));
    document.getElementById('nav-calls').classList.add('active');
    drawQueue();
  }
  function drawQueue() {
    const v = document.getElementById('co-view');
    const cats = (categories || []).filter(c => callable().some(t => t.category_id === c.id));
    const rows = callable().filter(t => !catFilter || String(t.category_id) === catFilter);
    v.innerHTML = `<div class="call-q">
      <div class="call-q-head"><span class="call-q-ico">${PHONE}</span><h2>Calls</h2><span class="ttv-count">${rows.length}</span>
        <select onchange="CallSim.filter(this.value)"><option value="">All topics</option>${cats.map(c => `<option value="${c.id}"${String(c.id) === catFilter ? ' selected' : ''}>${e(c.name)}</option>`).join('')}</select></div>
      <p class="call-q-sub">Inbound practice calls from real (anonymised) customers. Put headphones on, pick a caller and answer: they talk out loud and you reply with your microphone.${SR ? '' : ' <b>Your browser can\'t listen to your microphone: use Google Chrome, or type your side of the call.</b>'}</p>
      <table class="call-q-table"><thead><tr><th>Caller</th><th>Topic</th><th>Phone</th><th>Your calls</th><th></th></tr></thead><tbody>
      ${rows.map(t => { const c = (categories || []).find(x => x.id === t.category_id), mine = attempts.filter(a => a.ticket_id === t.id), last = mine[mine.length - 1];
        return `<tr onclick="CallSim.open(${t.id})"><td><span class="call-av">${e(ini(t.customer_name))}</span>${e(t.customer_name)}</td><td>${e(c ? c.name : '')}</td><td style="white-space:nowrap">${e(phoneOf(t))}</td>
          <td>${mine.length ? mine.length + (last && last.score != null ? ' · last ' + last.score + '/3' : '') : '—'}</td><td style="white-space:nowrap"><span class="call-q-go">${PHONE} Call</span></td></tr>`; }).join('')}
      </tbody></table></div>`;
  }

  // ── An open call (uses the ticket screen) ──
  function open(id) {
    if (call && call.state === 'live' && call.t.id !== id && !leaveCall()) return;
    const t = (tickets || []).find(x => x.id === id); if (!t) return;
    call = { t, state: 'ringing', turns: [], notes: '', emails: [], macro: null, holdSecs: 0, hold: null, muted: false, busy: false };
    replyChannel = 'email'; usedMacro = null;
    activeTicketId = id;
    localStorage.setItem('shop_ctx', String(id));
    document.getElementById('co-view').style.display = 'none';
    document.getElementById('ticket-table-view').style.display = 'none';
    const d = document.getElementById('ticket-detail'); d.style.display = 'flex'; d.style.flexDirection = 'column';
    document.getElementById('td-subject').textContent = 'Phone call · ' + t.customer_name;
    badge();
    renderCustomerSidebar(t);
    shopActions = []; rcActions = [];
    loadShopActions(id).then(() => { if (activeTicketId === id) renderCustomerSidebar(t); });
    if (Number(t.category_id) === 5) loadRcActions(id).then(() => { if (activeTicketId === id) renderCustomerSidebar(t); });
    draw();
  }
  function badge() {
    const b = document.getElementById('td-status-badge'); if (!b || !call) return;
    const map = { ringing: ['Incoming call', 'badge-open'], live: [call.hold ? 'On hold' : 'On call', call.hold ? 'badge-snoozed' : 'badge-open'], ended: ['Call ended · ' + elapsed(), 'badge-submitted'] };
    const [txt, cls] = map[call.state] || map.ringing; b.textContent = txt; b.className = 'td-status-badge ' + cls;
  }
  function draw() { drawConvo(); drawControls(); badge(); }
  function drawConvo() {
    const m = document.getElementById('messages-area'); if (!m || !call) return;
    const t = call.t;
    if (call.state === 'ringing') {
      m.innerHTML = `<div class="call-ring"><div class="call-ring-av">${e(ini(t.customer_name))}</div><h3>${e(t.customer_name)}</h3><p>Incoming call · ${e(phoneOf(t))}</p>
        <div class="call-btns"><button class="call-btn" onclick="CallSim.decline()">Decline</button><button class="call-btn go" onclick="CallSim.answer()">${PHONE} Answer</button></div>
        <p class="call-hint">When you answer, greet the customer first. Their Shopify and Recharge details are on the right.</p></div>`;
      return;
    }
    m.innerHTML = `<div class="call-log${call.hideCaptions ? ' blur' : ''}">` + (call.turns.length ? '' : '<div class="call-hint" style="margin-top:30px;text-align:center">You\'re live. Greet the customer to start.</div>') +
      call.turns.map(x => x.who === 'hold' ? `<div class="call-holdline">⏸ ${e(x.text)}</div>` :
        `<div class="call-turn ${x.who}"><span class="call-av">${x.who === 'agent' ? 'You' : e(ini(t.customer_name))}</span><div><div class="call-who">${x.who === 'agent' ? 'You' : e(first(t))}</div><div class="call-bub">${e(x.text)}</div></div></div>`).join('') +
      (call.state === 'ended' ? `<div class="call-ended">Call ended · ${elapsed()}</div>` +
        (call.notes ? `<div class="call-sent note"><div class="call-sent-h">Internal note</div>${e(call.notes)}</div>` : '') +
        call.emails.map(m => `<div class="call-sent"><div class="call-sent-h">Email to ${e(t.customer_email || t.customer_name)}</div>${e(m)}</div>`).join('') : '') + '</div>';
    m.scrollTop = 1e9;
  }
  function drawControls() {
    const r = document.getElementById('reply-section'); if (!r || !call) return;
    if (call.state === 'ringing') { r.innerHTML = ''; return; }
    if (call.state === 'ended') { drawWrap(); return; }
    r.innerHTML = `<div class="call-dock">
      <div class="call-ctrl"><span class="call-timer" id="call-timer">${elapsed()}</span>
        <button class="call-btn${call.muted ? ' on' : ''}" onclick="CallSim.mute()" ${call.hold ? 'disabled' : ''}>${MIC}${call.muted ? 'Unmute' : 'Mute'}</button>
        <button class="call-btn${call.hold ? ' on' : ''}" onclick="CallSim.hold()">${PAUSE}${call.hold ? 'Resume call' : 'Hold'}</button>
        <button class="call-btn" onclick="CallSim.captions()">${call.hideCaptions ? 'Show captions' : 'Hide captions'}</button>
        <button class="call-btn end" onclick="CallSim.hangUp()">${PHONE} Hang up</button></div>
      <div class="call-mic" id="call-mic"><span class="lvl"></span><span class="st"></span><span class="interim"></span></div>
      <div class="call-type"><input id="call-typein" placeholder="${SR ? 'Or type what you\'d say and press Enter' : 'Type what you\'d say and press Enter'}" onkeydown="if(event.key==='Enter')CallSim.typed()" ${call.busy || call.hold ? 'disabled' : ''}><button class="call-btn" onclick="CallSim.typed()" ${call.busy || call.hold ? 'disabled' : ''}>Say</button></div>
      <div class="call-notes-label">Internal note · during the call</div>
      <textarea class="call-notes" id="call-notes" placeholder="Messy bullet points are fine: what they said, what you promised, what happens next" oninput="CallSim.note(this.value)">${e(call.notes)}</textarea>
    </div>`;
    mic(call.busy ? 'thinking' : recOn ? 'listening' : '');
  }
  // After the call, the wrap-up is the sim's real Gorgias composer (Email / Internal note,
  // macros, formatting). Send adds the email or note; Send & Close marks the call.
  function drawWrap() {
    if (call.result) return drawResult();
    renderReplySection(call.t, null);
    const box = document.querySelector('#reply-section .reply-box'); if (!box) return;
    const aw = box.querySelector('.actions-note-wrap'); if (aw) aw.style.display = 'none';
    box.querySelectorAll('.channel-opt').forEach(o => { const ch = /note/.test(o.getAttribute('onclick') || '') ? 'note' : 'email'; o.setAttribute('onclick', `CallSim.channel('${ch}')`); });
    const sb = box.querySelector('#submit-btn'); if (sb) sb.setAttribute('onclick', 'CallSim.send()');
    const sc = box.querySelector('.send-close-btn'); if (sc) { sc.setAttribute('onclick', 'CallSim.sendClose()'); sc.id = 'call-submit'; }
    const hint = box.querySelector('.reply-hint');
    const msg = 'Finish anything you promised in Shopify or Recharge first: only steps done in the simulators count. Send a post-call email if one is needed, then Send & Close to have the call marked.';
    if (hint) hint.textContent = msg;
    else { const tb = box.querySelector('.reply-toolbar'); if (tb) tb.insertAdjacentHTML('beforeend', `<span class="reply-hint">${msg}</span>`); }
  }
  function channel(ch) {
    const draft = replyGet();
    replyChannel = ch; drawWrap();
    if (draft) replySet(draft);
  }
  function addFromComposer() {
    const text = replyGet(); if (!text) return false;
    if (replyChannel === 'note') call.notes = (call.notes ? call.notes + '\n' : '') + text;
    else { call.emails.push(text); if (usedMacro) call.macro = usedMacro.name; }
    usedMacro = null;
    return true;
  }
  function send() {
    if (!addFromComposer()) { const i = document.getElementById('reply-input'); if (i) { i.style.border = '1px solid #ef4444'; i.dataset.ph = replyChannel === 'note' ? 'Write your internal note first.' : 'Write your email first.'; } return; }
    drawConvo(); drawWrap();
  }
  async function sendClose() { addFromComposer(); drawConvo(); await submit(); }
  function drawResult() {
    const r = document.getElementById('reply-section'), res = call.result;
    const fmt = typeof formatFeedback === 'function' ? formatFeedback : x => '<div style="white-space:pre-wrap">' + e(x) + '</div>';
    r.innerHTML = res.scoring
      ? `<div class="submitted-banner"><div><div class="submitted-title">Marking your call…</div><div class="submitted-sub">Marking against the call SOP and the ideal handling. This takes a few seconds.</div></div></div>`
      : res.error
      ? `<div class="submitted-banner"><div><div class="submitted-title">Call saved</div><div class="submitted-sub">The marking didn't come back. Try again later, or ask your trainer.</div></div></div>`
      : `<div class="feedback-wrap" id="feedback-wrap"><div class="fb-bar"><span class="fb-bar-t">Feedback</span></div>
           <div class="feedback-box" id="feedback-box"><div class="fb-section"><div class="fb-head">The call</div>${fmt(res.call_feedback)}</div>
           <div class="fb-section"><div class="fb-head">Actions</div>${fmt(res.actions_feedback)}</div></div></div>
         <div class="submitted-banner"><div><div class="submitted-title">Call marked</div><div class="submitted-sub">Scored automatically against the call SOP and the ideal handling.</div></div>
           <div class="score-display"><div class="score-val">${res.score}/3</div><div class="score-label">Score</div></div></div>`;
    r.insertAdjacentHTML('beforeend', `<div class="call-ctrl" style="padding:8px 16px 12px"><button class="call-btn" onclick="CallSim.callAgain()">Call again</button><button class="call-btn" onclick="CallSim.show()">Back to calls</button></div>`);
  }
  function elapsed() { if (!call || !call.started) return '0:00'; const s = Math.round(((call.ended || new Date()) - call.started) / 1000); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
  function mic(state, txt) {
    const m = document.getElementById('call-mic'); if (!m) return;
    m.className = 'call-mic' + (state ? ' ' + state : '');
    m.querySelector('.st').textContent = state === 'listening' ? 'Listening… speak, then pause to hand over' : state === 'speaking' ? first(call.t) + ' is talking' : state === 'thinking' ? first(call.t) + ' is about to reply…' : call && call.hold ? 'On hold: the customer can\'t hear you' : call && call.muted ? 'Muted' : '';
    m.querySelector('.interim').textContent = txt || '';
  }

  // ── Speech ──
  // Best-sounding voice first: Mac Premium/Enhanced voices (downloadable in System Settings >
  // Accessibility > Spoken Content), Edge "Natural" voices, Google's UK voices, then the classic
  // Mac UK voices. The old robotic/novelty voices are never used. Callers rotate between the
  // top few so they don't all sound the same.
  const NOVELTY = /albert|bad news|bahh|bells|boing|bubbles|cellos|good news|jester|organ|superstar|trinoids|whisper|wobble|zarvox|rocko|grandma|grandpa|eddy|flo\b|reed|sandy|shelley|fred|junior|ralph|kathy/i;
  function voiceScore(v) {
    let s = /en[-_]GB/i.test(v.lang) ? 50 : /^en/i.test(v.lang) ? 0 : -999;
    if (/premium/i.test(v.name)) s += 100;
    else if (/enhanced/i.test(v.name)) s += 80;
    else if (/natural|neural/i.test(v.name)) s += 70;
    else if (/^Google/i.test(v.name)) s += 60;
    else if (/daniel|kate|serena|stephanie|oliver|arthur|martha|jamie|libby|sonia|ryan|maisie/i.test(v.name)) s += 30;
    if (NOVELTY.test(v.name)) s -= 500;
    return s;
  }
  function voiceFor(t) {
    const vs = speechSynthesis.getVoices().map(v => ({ v, s: voiceScore(v) })).filter(x => x.s > -100).sort((a, b) => b.s - a.s);
    if (!vs.length) return null;
    const top = vs.filter(x => x.s >= vs[0].s - 20).slice(0, 4);
    return top[Number(t.id) % top.length].v;
  }
  function say(text) {
    return new Promise(res => {
      stopListening();
      const u = new SpeechSynthesisUtterance(text), v = voiceFor(call.t);
      if (v) { u.voice = v; u.lang = v.lang; } else u.lang = 'en-GB';
      u.rate = 1;
      // Chrome sometimes never fires onend; never let that freeze the call.
      let done = false; const finish = () => { if (done) return; done = true; clearTimeout(guard); mic(''); res(); };
      const guard = setTimeout(finish, 2500 + text.split(/\s+/).length * 420);
      u.onend = u.onerror = finish;
      mic('speaking'); speechSynthesis.speak(u);
    });
  }
  function startListening() {
    if (!SR || !call || call.state !== 'live' || call.hold || call.muted || call.busy) return;
    if (!rec) {
      rec = new SR(); rec.lang = 'en-GB'; rec.continuous = true; rec.interimResults = true;
      rec.onresult = ev => {
        let interim = '';
        for (let i = ev.resultIndex; i < ev.results.length; i++) { const r = ev.results[i]; if (r.isFinal) heard += (heard ? ' ' : '') + r[0].transcript.trim(); else interim += r[0].transcript; }
        mic('listening', (heard + ' ' + interim).trim());
        clearTimeout(silenceT);
        // Hand the turn to the customer after a short pause with something said.
        silenceT = setTimeout(() => { if (heard.trim() && !interim.trim()) agentSaid(heard.trim()); }, 1400);
      };
      rec.onend = () => { recOn = false; if (call && call.state === 'live' && !call.hold && !call.muted && !call.busy) setTimeout(startListening, 150); };
      rec.onerror = ev => { if (ev.error === 'not-allowed' && call) { alert('Your microphone is blocked. Allow it from the icon in the address bar, or type your side of the call.'); call.muted = true; drawControls(); } };
    }
    if (!recOn) { try { rec.start(); recOn = true; } catch (err) {} }
    mic('listening');
  }
  function stopListening() { clearTimeout(silenceT); if (rec && recOn) { try { rec.abort(); } catch (err) {} } recOn = false; }

  // ── Call flow ──
  function answer() {
    call.state = 'live'; call.started = new Date();
    speechSynthesis.cancel(); speechSynthesis.getVoices();
    draw();
    call.tick = setInterval(() => { const el = document.getElementById('call-timer'); if (el) el.textContent = elapsed(); }, 1000);
    startListening();
  }
  async function agentSaid(text) {
    if (!call || call.state !== 'live' || call.busy) return;
    heard = ''; stopListening();
    call.turns.push({ who: 'agent', text, at: Date.now() });
    drawConvo();
    call.busy = true; drawControls(); mic('thinking');
    let line = '';
    try {
      const r = await fetch(CUSTOMER_HOOK, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        customer_name: call.t.customer_name, situation: situationOf(call.t), orders: ordersOf(call.t), subscription: subscriptionOf(call.t),
        good_outcome: call.t.ideal_response || '', transcript: call.turns }) });
      line = (await r.json()).say || '';
    } catch (err) { line = ''; }
    if (!call || call.state !== 'live') return;
    if (!line) { call.busy = false; drawControls(); mic('', 'The line crackled: say that again?'); startListening(); return; }
    call.turns.push({ who: 'customer', text: line, at: Date.now() });
    drawConvo();
    await say(line);
    if (!call || call.state !== 'live') return;
    call.busy = false; drawControls(); startListening();
  }
  function hangUp(quiet) {
    if (!call || call.state !== 'live') return;
    if (call.hold) hold();
    clearInterval(call.tick); stopListening(); speechSynthesis.cancel();
    call.state = 'ended'; call.ended = new Date(); call.busy = false;
    if (!quiet) draw();
  }
  function hold() {
    if (!call || call.state !== 'live') return;
    if (!call.hold) { call.hold = Date.now(); stopListening(); speechSynthesis.cancel(); }
    else { const s = Math.round((Date.now() - call.hold) / 1000); call.holdSecs += s; call.hold = null; call.turns.push({ who: 'hold', text: 'on hold for ' + s + ' seconds', at: Date.now() }); drawConvo(); startListening(); }
    drawControls(); badge();
  }
  // Leaving the screen mid-call hangs up (after asking). Returns false to stay.
  function leaveCall() {
    if (!call || call.state !== 'live') return true;
    if (!confirm('You\'re still on a call. Hang up and leave?')) return false;
    hangUp(true); return true;
  }

  // ── Marking ──
  async function pending(table) {
    try {
      const { data, error } = await db.from(table).select('*').eq('trainee_id', trainee.id).eq('ticket_id', call.t.id)
        .is('submission_id', null).is('call_id', null).gte('created_at', call.started.toISOString()).order('created_at');
      return error ? [] : (data || []);
    } catch (err) { return []; }
  }
  async function submit() {
    call.result = { scoring: true }; drawResult();
    const [shop, rc] = await Promise.all([pending('shop_actions'), pending('recharge_actions')]);
    const list = a => a.length ? a.map((x, i) => (i + 1) + '. ' + x.summary).join('\n') : null;
    const t = call.t, cat = (categories || []).find(c => c.id === t.category_id);
    const row = { trainee_id: trainee.id, ticket_id: t.id, started_at: call.started.toISOString(), ended_at: call.ended.toISOString(),
      duration_s: Math.round((call.ended - call.started) / 1000), hold_seconds: call.holdSecs, transcript: call.turns,
      notes: call.notes || null, post_call_email: call.emails.length ? (call.macro ? '(Macro used: ' + call.macro + ')\n' : '') + call.emails.join('\n\n---\n\n') : null, shopify_actions: list(shop), recharge_actions: list(rc) };
    const { data: saved, error } = await db.from('call_attempts').insert(row).select().single();
    if (error) { call.result = null; drawWrap(); alert('Could not save the call: ' + error.message); return; }
    if (shop.length) await db.from('shop_actions').update({ call_id: saved.id }).in('id', shop.map(a => a.id));
    if (rc.length) await db.from('recharge_actions').update({ call_id: saved.id }).in('id', rc.map(a => a.id));
    attempts.push({ id: saved.id, ticket_id: t.id, score: null });
    let res = null;
    try {
      const r = await fetch(SCORE_HOOK, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({}, row, {
        customer_name: t.customer_name, category_name: cat ? cat.name : '', situation: situationOf(t), orders: ordersOf(t), subscription: subscriptionOf(t), ideal_response: t.ideal_response || '' })) });
      res = await r.json();
    } catch (err) { res = null; }
    if (!res || res.score == null) { call.result = { error: true }; drawResult(); return; }
    await db.from('call_attempts').update({ score: res.score, call_feedback: res.call_feedback, actions_feedback: res.actions_feedback, marked_at: new Date().toISOString() }).eq('id', saved.id);
    attempts[attempts.length - 1].score = res.score;
    const b = document.getElementById('td-status-badge'); if (b) { b.textContent = res.score + '/3'; b.className = 'td-status-badge ' + (typeof scoreBadgeClass === 'function' ? scoreBadgeClass(res.score) : 'badge-submitted'); }
    call.result = res; drawResult();
  }

  // Practice calls show in the left nav once the sim has loaded its tickets.
  async function boot() {
    const top = document.querySelector('.leftnav-top'); if (!top || document.getElementById('nav-calls')) return;
    const item = document.createElement('div');
    item.className = 'nav-item'; item.id = 'nav-calls'; item.onclick = show;
    item.innerHTML = `<div class="nav-item-left"><span class="nav-item-icon">${PHONE}</span><span class="nav-item-label">Calls</span></div><span class="nav-count" id="nav-calls-count">—</span>`;
    top.appendChild(item);
    // Leaving for tickets (My Tickets, a topic, Back, a ticket) asks before dropping a live call
    // and takes the highlight off Calls.
    ['showTableView', 'selectCategory', 'openTicket', 'openCoInbox'].forEach(fn => {
      const orig = window[fn]; if (typeof orig !== 'function') return;
      window[fn] = function () { if (!leaveCall()) return; item.classList.remove('active'); return orig.apply(this, arguments); };
    });
    for (let i = 0; i < 60 && !(trainee && tickets && tickets.length); i++) await new Promise(r => setTimeout(r, 250));
    if (trainee) await loadAttempts();
  }

  return {
    boot, show, open, answer, hangUp: () => hangUp(false), hold, filter: v => { catFilter = v; drawQueue(); },
    decline: () => { call = null; show(); }, callAgain: () => open(call.t.id),
    mute: () => { call.muted = !call.muted; if (call.muted) stopListening(); else startListening(); drawControls(); },
    captions: () => { call.hideCaptions = !call.hideCaptions; drawConvo(); drawControls(); },
    typed: () => { const i = document.getElementById('call-typein'); const v = i && i.value.trim(); if (!v) return; i.value = ''; agentSaid(v); },
    note: v => { if (call) call.notes = v; }, submit, channel, send, sendClose,
    isLive: () => !!(call && call.state === 'live'), leaveCall
  };
})();
window.addEventListener('beforeunload', ev => { if (CallSim.isLive()) { ev.preventDefault(); ev.returnValue = ''; } });
