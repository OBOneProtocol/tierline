// Browser side: one state object, re-rendered on every server event.
const state = { tickets: [], roles: [], stats: {}, active: {}, selected: location.hash.slice(1) || null, admin: false };
const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const time = ts => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const LABELS = { queued: 'Queued', working: 'Working', awaiting_approval: 'Waiting for approval', resolved: 'Resolved',
  escalated: 'Needs a technician', human: 'With a technician', stopped: 'Stopped' };
const label = s => LABELS[s] || s.replace(/_/g, ' ');
const WITH_PERSON = ['escalated', 'human', 'stopped'];
// Open work first, highest priority first, oldest first within a priority.
const RANK = { P1: 1, P2: 2, P3: 3, P4: 4 };
const DONE = ['resolved'];
const NEEDS = ['awaiting_approval', 'escalated'];
const order = (a, b) => (DONE.includes(a.status) - DONE.includes(b.status))
  || (NEEDS.includes(b.status) - NEEDS.includes(a.status))
  || ((RANK[a.priority] || 5) - (RANK[b.priority] || 5))
  || (DONE.includes(a.status) ? b.updated - a.updated : a.created - b.created);

try { state.admin = localStorage.getItem('tierline.admin') === '1'; } catch {}

async function api(path, body) {
  const res = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

function renderStats() {
  const s = state.stats;
  const cells = [['Open', s.open], ['Awaiting approval', s.awaitingApproval], ['With a technician', s.withPerson],
    ['Resolved', s.resolved], ['Avg minutes to resolve', s.avgMinutes], ['Resolved with no person involved', `${s.firstPassRate || 0}%`]];
  $('stats').innerHTML = cells.map(([k, v]) => `<div class="stat"><b>${esc(v ?? 0)}</b><span>${k}</span></div>`).join('');
}

function renderQueue() {
  const list = [...state.tickets].sort(order);
  $('queue').innerHTML = list.length ? list.map(t => `
    <button class="tk ${t.id === state.selected ? 'sel' : ''}" data-id="${t.id}" ${t.id === state.selected ? 'aria-current="true"' : ''}>
      <div class="id">${t.id} ${t.priority ? '· ' + t.priority : ''} <span class="badge s-${t.status}">${label(t.status)}</span></div>
      <div>${esc(t.title)}</div>
    </button>`).join('') : '<p class="muted">No tickets yet.</p>';
  $('attention').innerHTML = state.tickets.filter(t => ['awaiting_approval', 'escalated', 'human'].includes(t.status))
    .map(t => `<button class="tk" data-id="${t.id}"><div class="id">${t.id} <span class="badge s-${t.status}">${label(t.status)}</span></div><div>${esc(t.title)}</div></button>`)
    .join('') || '<p class="muted">Nothing waiting.</p>';
  document.querySelectorAll('.tk').forEach(b => b.onclick = () => { state.selected = b.dataset.id; history.replaceState(null, '', '#' + b.dataset.id); render(); });
}

function renderOrg() {
  const node = r => {
    const busy = state.active[r.id];
    return `<div class="node ${busy ? 'busy' : ''} ${r.human ? 'human' : ''}" title="${esc(r.job)}">
      <span class="dot"></span><div>${esc(r.name)}${r.human ? ' (you)' : ''}<small>${busy ? 'working on ' + busy : esc(r.job)}</small></div></div>`;
  };
  const get = id => state.roles.find(r => r.id === id);
  if (!state.roles.length) return;
  $('org').innerHTML = `${node(get('approver'))}<div class="stem"></div>${node(get('dispatcher'))}<div class="stem"></div>
    <div class="team">${['intake', 'triage', 'resolver', 'reviewer'].map(id => node(get(id))).join('')}</div>`;
}

function renderDetail() {
  const t = state.tickets.find(x => x.id === state.selected);
  if (!t) { $('detail').innerHTML = '<p class="muted">Pick a ticket from the queue.</p>'; return; }
  const fix = t.fix ? `<div class="box"><b>Proposed fix</b><ol>${t.fix.steps.map(s => `<li>${esc(s)}</li>`).join('')}</ol>
    ${t.fix.reply ? `<div class="muted">Reply to requester: ${esc(t.fix.reply)}</div>` : ''}</div>` : '';
  const held = t.fix && /^Held by the desk/.test(t.fix.privilegedAction || '');
  const gate = t.status === 'awaiting_approval' ? `<div class="box gate"><b>Sign-off needed</b>
    <p style="margin:6px 0">${esc(t.fix.privilegedAction)}</p>
    <div class="muted">For ${esc(t.requester || 'an unnamed requester')} · ${held ? 'The desk held this step; the resolver did not flag it.' : 'The resolver flagged this as privileged.'}</div>
    <div class="muted">Approving records your sign-off. Tierline does not carry out the change yet; do it in your admin tools.</div>
    <label class="sr" for="declineReason">Reason for declining</label>
    <input id="declineReason" placeholder="Reason for declining (optional)" maxlength="500" style="margin-top:8px">
    <div class="row"><button data-act="approve">Approve</button><button class="ghost" data-act="reject">Decline</button></div></div>` : '';
  const open = t.status !== 'resolved';
  const withPerson = WITH_PERSON.includes(t.status);
  const tech = withPerson ? `<div class="box techbox"><b>${t.status === 'escalated' ? 'This ticket needs a technician' : 'Technician'}</b>
    <label class="sr" for="manual">Resolution</label>
    <textarea id="manual" rows="2" placeholder="Write the resolution" style="margin-top:8px"></textarea>
    <div class="row"><button data-act="resolve">Resolve</button><button class="ghost" data-act="release">Hand back to the desk (it will try again)</button></div>
  </div>` : '';
  const admin = state.admin && open && !withPerson ? `<div class="box adminbox"><b>Admin</b>
    <div class="row" style="margin:8px 0">
      <button class="bad" data-act="takeover">Take over</button>
      <button class="ghost" data-act="stop">Stop</button>
    </div>
  </div>` : '';
  $('detail').innerHTML = `
    <div class="id muted">${t.id} · ${esc(t.requester || 'no requester')} · ${t.category || 'uncategorized'} ${t.priority ? '· ' + t.priority : ''}</div>
    <h3 style="margin:4px 0">${esc(t.title)} <span class="badge s-${t.status}">${label(t.status)}</span></h3>
    ${t.details ? `<p>${esc(t.details)}</p>` : ''}
    ${t.summary ? `<p class="muted">Summary: ${esc(t.summary)}</p>` : ''}
    ${t.missing && t.missing.length ? `<div class="box"><b>Requester left out</b><ul>${t.missing.map(m => `<li>${esc(m)}</li>`).join('')}</ul></div>` : ''}
    ${gate}${fix}
    ${t.reviewNotes && t.reviewNotes.length ? `<div class="box notes"><b>Review notes (${t.reviewNotes.length})</b><ol>${t.reviewNotes.map(x => `<li>${esc(x.problem)}${x.likelyCause ? `<div class="muted">Likely cause: ${esc(x.likelyCause)}</div>` : ''}${x.requiredChange ? `<div class="muted">Required change: ${esc(x.requiredChange)}</div>` : ''}</li>`).join('')}</ol></div>` : ''}
    ${t.resolution ? `<div class="box"><b>Resolution</b><div>${esc(t.resolution)}</div></div>` : ''}
    <ul class="timeline">${t.timeline.map(e => `<li class="k-${e.kind}"><span class="t">${time(e.ts)}</span>
      <span class="who">${esc(e.from)}</span>${e.to ? ' → <span class="who">' + esc(e.to) + '</span>' : ''}: ${esc(e.text)}</li>`).join('')}</ul>
    ${tech}${admin}`;
  document.querySelectorAll('[data-act]').forEach(b => b.onclick = () => act(t.id, b.dataset.act));
}

function flash(msg, bad) {
  const el = $('flash');
  el.textContent = msg;
  el.className = bad ? 'flash bad' : 'flash';
}

const CONFIRM = {
  takeover: 'Take this ticket over? The desk stops working on it and it stays with you.',
  stop: 'Stop this ticket? The desk drops it until someone hands it back.',
};

async function act(id, action) {
  if (CONFIRM[action] && !confirm(CONFIRM[action])) return;
  if (action === 'resolve' && !(($('manual') || {}).value || '').trim()) {
    flash('Write the resolution before resolving.', true);
    if ($('manual')) $('manual').focus();
    return;
  }
  const body = { by: action === 'approve' || action === 'reject' ? 'Approver' : 'Technician' };
  if (action === 'reject') body.reason = ($('declineReason') || {}).value || '';
  if (action === 'resolve') body.text = ($('manual') || {}).value || '';
  try {
    await api(`/api/tickets/${id}/${action}`, body);
    flash(`${id}: ${{ approve: 'approved', reject: 'declined', takeover: 'taken over', stop: 'stopped', release: 'handed back to the desk', resolve: 'resolved' }[action]}`);
  } catch (e) { flash(e.message, true); }
}

let emptyDismissed = false;
$('dismissEmpty').addEventListener('click', () => { emptyDismissed = true; $('emptyBanner').hidden = true; });

function render() {
  $('engine').textContent = `engine: ${state.engine || '?'}`;
  $('demoBanner').hidden = !state.demo;
  $('emptyBanner').hidden = !state.firstRun || emptyDismissed;
  $('admin').checked = state.admin;
  $('adminWrap').classList.toggle('on', state.admin);
  // Live updates re-render the detail pane; keep what the person was typing and where.
  // Only for the same ticket: switching tickets starts with empty boxes.
  const same = state.rendered === state.selected;
  const keep = same ? ['manual', 'declineReason'].map(id => [id, $(id) && $(id).value]) : [];
  const el = same ? document.activeElement : null;
  const focused = el && el.id;
  const caret = focused && typeof el.selectionStart === 'number' ? [el.selectionStart, el.selectionEnd, el.selectionDirection] : null;
  renderStats(); renderQueue(); renderOrg(); renderDetail();
  state.rendered = state.selected;
  for (const [id, v] of keep) if (v && $(id)) $(id).value = v;
  if (focused && $(focused)) {
    $(focused).focus();
    if (caret && $(focused).setSelectionRange) $(focused).setSelectionRange(...caret);
  }
}

$('admin').onchange = e => {
  state.admin = e.target.checked;
  try { localStorage.setItem('tierline.admin', state.admin ? '1' : '0'); } catch {}
  render();
};

$('newTicket').onsubmit = async e => {
  e.preventDefault();
  const f = new FormData(e.target);
  try {
    const t = await api('/api/tickets', Object.fromEntries(f));
    state.selected = t.id;
    e.target.reset();
    flash(`${t.id} created`);
  } catch (err) { flash(err.message, true); }
};

async function boot() {
  Object.assign(state, await api('/api/state'));
  render();
  const es = new EventSource('/api/events');
  es.addEventListener('ticket', ev => {
    const { ticket, stats } = JSON.parse(ev.data);
    const i = state.tickets.findIndex(t => t.id === ticket.id);
    if (i >= 0) state.tickets[i] = ticket; else state.tickets.push(ticket);
    state.stats = stats;
    render();
  });
  es.addEventListener('roles', ev => { state.active = JSON.parse(ev.data); renderOrg(); });
}
boot().catch(e => { $('detail').textContent = `Could not reach the server: ${e.message}`; });
