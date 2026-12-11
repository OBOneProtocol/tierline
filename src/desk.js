// The desk: holds tickets and moves each one through the roles in order.
// One ticket is worked at a time so a small machine stays responsive.
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const { CATEGORIES } = require('./roles');
const { findPrivilegedStep } = require('./privileged');
const { acquireLock } = require('./lock');

const STATUS = {
  QUEUED: 'queued', WORKING: 'working', AWAITING_APPROVAL: 'awaiting_approval',
  RESOLVED: 'resolved', ESCALATED: 'escalated', HUMAN: 'human', STOPPED: 'stopped',
};

// After a fix fails review, the resolver gets up to this many revised fixes.
// Each one is built on the reviewer's note about the last failure: the
// problem, the likely cause, and the change the next fix needs. A failed
// review with no note gives the resolver nothing to go on, so it goes to a person.
const MAX_REVISIONS = 3;

// Model calls one ticket may use over its whole life, hand-backs included.
// A full run is at most 10 (intake, triage, then four fix-and-review rounds),
// so this leaves room for one partial retry before a person has to step in.
const MAX_STEPS = 12;

// Model output is untrusted: only plain strings count, and each is capped
// because it goes back into the next prompt.
const text = v => (typeof v === 'string' ? v.trim().slice(0, 500) : '');

function reviewNoteOf(review) {
  const n = review.reviewNote && typeof review.reviewNote === 'object' ? review.reviewNote : {};
  const problem = text(n.problem) || text(review.notes);
  return problem ? { problem, likelyCause: text(n.likelyCause), requiredChange: text(n.requiredChange) } : null;
}

function describe(note, n) {
  return `Review note ${n}: ${note.problem}` + (note.likelyCause ? `. Likely cause: ${note.likelyCause}` : '')
    + (note.requiredChange ? `. Required change: ${note.requiredChange}` : '');
}

const sameNote = (a, b) => a && b && a.problem === b.problem && a.likelyCause === b.likelyCause && a.requiredChange === b.requiredChange;

class Desk extends EventEmitter {
  constructor({ engine, file = null, lock = false }) {
    super();
    // Opt-in: the server locks its data file; tests and the seed script reopen files freely.
    this.unlock = lock && file ? acquireLock(file) : () => {};
    this.engine = engine;
    this.file = file;
    this.tickets = [];
    this.seq = 0;
    this.queue = [];
    this.busy = false;
    this.active = {};   // role id -> ticket id while that role is working
    this.demo = false;      // true when the file was written by the demo seed
    this.recovered = null;  // where an unreadable tickets file was moved to
    this.firstRun = false;  // true when a data file was asked for but doesn't exist yet
    this.load();
    // Tickets that were mid-flight when the app stopped start again on their own.
    if (this.queue.length) setImmediate(() => this.pump());
  }

  load() {
    if (!this.file) return;
    if (!fs.existsSync(this.file)) { this.firstRun = true; return; }
    let data;
    try {
      data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (!data || typeof data !== 'object' || !Array.isArray(data.tickets)) throw new Error('no ticket list');
    } catch (e) {
      // A half-written or hand-edited file shouldn't stop the desk from
      // starting. Keep the bad copy for a person to look at and start empty.
      this.recovered = `${this.file}.corrupt-${Date.now()}`;
      fs.renameSync(this.file, this.recovered);
      return;
    }
    this.demo = data.demo === true;
    this.tickets = data.tickets.filter(t => t && typeof t === 'object' && typeof t.id === 'string');
    this.seq = Number.isInteger(data.seq) ? data.seq : this.tickets.length;
    for (const t of this.tickets) if (!Array.isArray(t.timeline)) t.timeline = [];
    // Anything waiting or mid-flight when the app stopped goes back in the queue.
    for (const t of this.tickets) {
      if (t.status === STATUS.WORKING || t.status === STATUS.QUEUED) { t.status = STATUS.QUEUED; this.queue.push(t.id); }
    }
  }

  save() {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    const data = { seq: this.seq, tickets: this.tickets };
    if (this.demo) data.demo = true;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  get(id) { return this.tickets.find(t => t.id === id); }

  log(t, from, to, kind, text) {
    t.timeline.push({ ts: Date.now(), from, to: to || null, kind, text });
    t.updated = Date.now();
    this.save();
    this.emit('update', t);
  }

  create({ title, details = '', requester = '' }) {
    title = String(title || '').trim();
    if (!title) throw new Error('title is required');
    const t = {
      id: `T-${String(++this.seq).padStart(4, '0')}`,
      title: title.slice(0, 200), details: String(details).slice(0, 4000), requester: String(requester).slice(0, 100),
      status: STATUS.QUEUED, created: Date.now(), updated: Date.now(),
      summary: '', category: '', priority: '', missing: [], fix: null, review: null, reviewNotes: [], resolution: '', modelSteps: 0, timeline: [],
    };
    this.tickets.push(t);
    this.log(t, 'Requester', 'Dispatcher', 'created', t.title);
    this.queue.push(t.id);
    this.pump();
    return t;
  }

  async pump() {
    if (this.busy) return;
    const id = this.queue.shift();
    if (!id) return;
    this.busy = true;
    const t = this.get(id);
    try {
      await this.work(t);
    } catch (e) {
      // A bug or a malformed answer must not leave the ticket stuck as working.
      try { if (t && t.status === STATUS.WORKING) this.escalate(t, 'Dispatcher', `Desk error: ${e.message}`); } catch {}
    } finally {
      this.busy = false;
      this.active = {};
      this.emit('roles', this.active);
      setImmediate(() => this.pump());
    }
  }

  // True when a person has taken the ticket or stopped it; the AI backs off.
  halted(t) { return t.status === STATUS.HUMAN || t.status === STATUS.STOPPED; }

  // Each run of a ticket gets a token. Take-over, stop, hand-back and manual
  // resolve bump it, so a run that was already waiting on the model finds out
  // it's stale when the answer arrives and drops it, instead of finishing a
  // ticket a person now owns or racing a newer run.
  stale(t, run) { return this.halted(t) || t.run !== run; }
  bump(t) { t.run = (t.run || 0) + 1; }

  async step(t, role, label, run) {
    if (this.stale(t, run)) return null;
    if ((t.modelSteps || 0) >= MAX_STEPS) {
      this.escalate(t, 'Dispatcher', `Stopped at the limit of ${MAX_STEPS} model steps for one ticket`);
      return null;
    }
    t.modelSteps = (t.modelSteps || 0) + 1;
    this.log(t, 'Dispatcher', label, 'handoff', `${label} has the ticket`);
    this.active = { [role]: t.id };
    this.emit('roles', this.active);
    try {
      const out = await this.engine.run(role, t);
      this.active = {};
      this.emit('roles', this.active);
      if (this.stale(t, run)) return null;
      if (!out || typeof out !== 'object') {
        this.escalate(t, label, `${label} returned nothing usable`);
        return null;
      }
      return out;
    } catch (e) {
      this.active = {};
      this.emit('roles', this.active);
      if (!this.stale(t, run)) this.escalate(t, label, e.message);
      return null;
    }
  }

  async work(t) {
    if (!t || this.halted(t)) return;
    this.bump(t);
    const run = t.run;
    t.status = STATUS.WORKING;
    this.log(t, 'Dispatcher', null, 'start', 'Picked up');

    const intake = await this.step(t, 'intake', 'Intake', run);
    if (!intake) return;
    t.summary = intake.summary || t.title;
    t.category = CATEGORIES.includes(intake.category) ? intake.category : 'other';
    t.missing = (Array.isArray(intake.missing) ? intake.missing : []).map(m => String(m).trim()).filter(Boolean).slice(0, 5);
    this.log(t, 'Intake', 'Dispatcher', 'result', `${t.summary} [${t.category}]`);
    if (t.missing.length) this.log(t, 'Intake', 'Resolver', 'note', `Requester left out: ${t.missing.join('; ')}`);

    const tri = await this.step(t, 'triage', 'Triage', run);
    if (!tri) return;
    t.priority = /^P[1-4]$/.test(tri.priority) ? tri.priority : 'P3';
    this.log(t, 'Triage', 'Dispatcher', 'result', `${t.priority}: ${tri.reason || ''}`);

    // Resolver proposes, reviewer checks. A failed fix gets up to MAX_REVISIONS
    // more tries, each built on the reviewer's note; then a person takes it.
    t.reviewNotes = [];
    for (let attempt = 0; attempt <= MAX_REVISIONS; attempt++) {
      const fix = await this.step(t, 'resolver', 'Resolver', run);
      if (!fix) return;
      const flaggedByModel = typeof fix.privilegedAction === 'string' ? text(fix.privilegedAction)
        : fix.privilegedAction ? JSON.stringify(fix.privilegedAction).slice(0, 500) : '';
      t.fix = {
        steps: Array.isArray(fix.steps) ? fix.steps.slice(0, 20).map(s => (typeof s === 'string' ? s : JSON.stringify(s)).slice(0, 500)) : [],
        reply: text(fix.reply),
        privilegedAction: flaggedByModel,
      };
      const label = attempt === 0 ? 'First fix' : `Revised fix ${attempt} of ${MAX_REVISIONS}`;
      this.log(t, 'Resolver', 'Dispatcher', 'result', `${label}: ${t.fix.steps.length} steps proposed`);

      const review = await this.step(t, 'reviewer', 'Reviewer', run);
      if (!review) return;
      const note = review.pass ? null : reviewNoteOf(review);
      t.review = { pass: !!review.pass, notes: note ? note.problem : '' };
      if (t.review.pass) { this.log(t, 'Reviewer', 'Dispatcher', 'result', 'Fix checks out'); break; }
      if (!note) return this.escalate(t, 'Reviewer', 'Fix failed review with no review note, so there is nothing to base the next fix on');
      const last = t.reviewNotes[t.reviewNotes.length - 1];
      t.reviewNotes.push(note);
      this.log(t, 'Reviewer', 'Resolver', 'rejected', describe(note, t.reviewNotes.length));
      // The same note twice means the resolver isn't moving; another round
      // would cost a call and change nothing.
      if (sameNote(last, note)) {
        return this.escalate(t, 'Reviewer', 'Stopped early: the reviewer gave the same note twice in a row. ' + describe(note, t.reviewNotes.length));
      }
      if (attempt === MAX_REVISIONS) {
        return this.escalate(t, 'Reviewer', `Fix still failed review after ${MAX_REVISIONS} revised fixes. ` + t.reviewNotes.map((n, i) => describe(n, i + 1)).join(' | '));
      }
    }

    // The model may forget to flag a privileged step; the desk checks too.
    // Access tickets always wait for sign-off, whatever the steps say.
    const flagged = !t.fix.privilegedAction && findPrivilegedStep(t.fix);
    if (flagged) {
      t.fix.privilegedAction = `Held by the desk: "${flagged}"`;
      this.log(t, 'Dispatcher', 'Approver', 'flagged', 'Resolver did not flag this step as privileged; holding it for sign-off');
    } else if (!t.fix.privilegedAction && t.category === 'access') {
      t.fix.privilegedAction = 'Held by the desk: access request';
      this.log(t, 'Dispatcher', 'Approver', 'flagged', 'Access tickets always wait for sign-off');
    }
    if (t.fix.privilegedAction) {
      t.status = STATUS.AWAITING_APPROVAL;
      this.log(t, 'Dispatcher', 'Approver', 'approval', `Needs sign-off: ${t.fix.privilegedAction}`);
      return;
    }
    this.resolve(t, 'Dispatcher', t.fix.reply);
  }

  resolve(t, by, text, kind = 'resolved') {
    t.status = STATUS.RESOLVED;
    t.resolution = text || '';
    this.log(t, by, 'Requester', kind, text || 'Resolved');
  }

  escalate(t, by, why) {
    t.status = STATUS.ESCALATED;
    this.log(t, by, 'Technician', 'escalated', why);
  }

  // Human actions --------------------------------------------------------

  approve(id, by = 'Approver') {
    const t = this.must(id);
    if (t.status !== STATUS.AWAITING_APPROVAL) throw new Error('ticket is not waiting for approval');
    this.log(t, by, 'Dispatcher', 'approved', `Approved: ${t.fix.privilegedAction}`);
    this.resolve(t, 'Dispatcher', t.fix.reply);
    return t;
  }

  reject(id, reason = '', by = 'Approver') {
    const t = this.must(id);
    if (t.status !== STATUS.AWAITING_APPROVAL) throw new Error('ticket is not waiting for approval');
    t.status = STATUS.HUMAN;
    this.log(t, by, 'Dispatcher', 'declined', reason ? `Declined: ${reason}` : 'Declined; a person will handle it');
    return t;
  }

  // Technician: take the ticket away from the AI. Any step in flight is discarded.
  takeOver(id, by = 'Technician') {
    const t = this.must(id);
    if (t.status === STATUS.RESOLVED) throw new Error('ticket is already resolved');
    this.bump(t);
    this.queue = this.queue.filter(q => q !== id);
    t.status = STATUS.HUMAN;
    this.log(t, by, null, 'takeover', 'Taken over; AI work paused');
    return t;
  }

  stop(id, by = 'Technician') {
    const t = this.must(id);
    if (t.status === STATUS.RESOLVED) throw new Error('ticket is already resolved');
    this.bump(t);
    this.queue = this.queue.filter(q => q !== id);
    t.status = STATUS.STOPPED;
    this.log(t, by, null, 'stopped', 'Stopped');
    return t;
  }

  // Hand a ticket back to the AI from the start.
  release(id, by = 'Technician') {
    const t = this.must(id);
    if (![STATUS.HUMAN, STATUS.STOPPED, STATUS.ESCALATED].includes(t.status)) throw new Error('ticket is not with a person');
    this.bump(t);
    t.status = STATUS.QUEUED;
    this.log(t, by, 'Dispatcher', 'released', 'Handed back to the desk');
    this.queue.push(id);
    this.pump();
    return t;
  }

  resolveManually(id, text, by = 'Technician') {
    const t = this.must(id);
    if (t.status === STATUS.RESOLVED) throw new Error('ticket is already resolved');
    if (!String(text || '').trim()) throw new Error('resolution text is required');
    this.bump(t);
    this.queue = this.queue.filter(q => q !== id);
    this.resolve(t, by, String(text).slice(0, 4000), 'resolved_manually');
    return t;
  }

  must(id) {
    const t = this.get(id);
    if (!t) throw new Error(`no ticket ${id}`);
    return t;
  }

  stats() {
    const by = s => this.tickets.filter(t => t.status === s).length;
    const done = this.tickets.filter(t => t.status === STATUS.RESOLVED);
    const mins = done.map(t => (t.updated - t.created) / 60000);
    // First pass: the desk finished it alone. Any person touching it, or any
    // failed review, takes it out.
    const touched = ['takeover', 'stopped', 'released', 'resolved_manually', 'escalated', 'rejected', 'approved', 'declined', 'flagged'];
    const firstPass = done.filter(t => !t.timeline.some(e => touched.includes(e.kind))).length;
    return {
      total: this.tickets.length,
      open: this.tickets.length - done.length,
      awaitingApproval: by(STATUS.AWAITING_APPROVAL),
      withPerson: by(STATUS.HUMAN) + by(STATUS.ESCALATED) + by(STATUS.STOPPED),
      resolved: done.length,
      avgMinutes: mins.length ? +(mins.reduce((a, b) => a + b, 0) / mins.length).toFixed(1) : 0,
      firstPassRate: done.length ? Math.round((firstPass / done.length) * 100) : 0,
    };
  }
}

module.exports = { Desk, STATUS, MAX_REVISIONS, MAX_STEPS };
