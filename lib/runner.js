// Runs the print queue on your printers.
//
// Every so often (Settings > Print queue, default 60 s) it asks each printer what it is doing, then:
//   - notices when the job MeshHub sent has finished (or failed) and marks it in the queue,
//   - remembers that the plate now has a print on it, until you press "Plate cleared",
//   - with auto-start on, sends the next ready job to any printer that is free and has a clear plate.
// A Bambu printer can't clear its own plate, so by default MeshHub waits for you to press
// "Plate cleared" before it starts the next job. You can turn that off in Settings (only do that
// if your plate really clears itself), and MeshHub then starts the next job as soon as one finishes.
//
// Prints started from the printer's own screen, Bambu Studio or Handy are noticed too: MeshHub
// won't send anything while one runs, and asks for "Plate cleared" after it ends.

const BUSY = new Set(['RUNNING', 'PREPARE', 'SLICING', 'PAUSE']);
const FREE = new Set(['IDLE', 'FINISH', 'FAILED']);
const START_GRACE_MS = 4 * 60 * 1000; // a printer can take a few minutes (heating, levelling) to report RUNNING
const MAX_TRIES = 3;

function createRunner(deps) {
  const { queue, printers, status, print, isPrintable, notify = async () => {}, now = () => Date.now(), options } = deps;
  let chain = Promise.resolve();
  let timer = null; let lastViewed = 0; let polling = false;
  const opt = () => ({ autoAdvance: false, requireBedClear: true, pollSeconds: 60, ...(options ? options() : {}) });
  const say = (text) => Promise.resolve().then(() => notify(text)).catch((e) => console.error('Phone alert failed: ' + e.message));

  // One thing at a time: polls and button presses never overlap, so a job is never sent twice.
  const serial = (fn) => { const r = chain.then(fn, fn); chain = r.catch(() => {}); return r; };

  async function read(p) {
    try { return await status(printers.cfg(p)); } catch (e) { return { connected: false, error: String(e.message || e) }; }
  }

  // Record what the printer says and react to a job starting or ending.
  function observe(p, st) {
    if (!st.connected) { printers.setRuntime(p.id, { lastError: st.error || 'Printer not reachable', lastSeen: p.lastSeen || null }); return printers.get(p.id); }
    const state = st.state || 'UNKNOWN'; const busy = BUSY.has(state);
    const firstLook = !p.state; const t = now();
    printers.setRuntime(p.id, { state, percent: st.percent ?? null, remainingMin: st.remainingMin ?? null, job: st.job || null, lastSeen: new Date(t).toISOString(), lastError: null });
    // Once the printer has left the old failure, the next FAILED is a new one.
    if (p.currentItemId && state !== 'FAILED') printers.setRuntime(p.id, { failedBefore: false });
    p = printers.get(p.id);

    if (p.currentItemId) {
      const item = queue.get(p.currentItemId);
      if (busy) {
        printers.setRuntime(p.id, { sawBusy: true });
        if (item && item.status === 'sending') queue.update(item.id, { status: 'printing' });
      } else if (FREE.has(state)) {
        const started = p.sawBusy;
        const inGrace = t - (p.dispatchedAt || 0) < START_GRACE_MS;
        // Still warming up. A FAILED left over from the print before doesn't count against this one.
        if (!started && inGrace && (state !== 'FAILED' || p.failedBefore)) return p;
        let printed = true; let msg;
        if (state === 'FAILED') {
          if (item) queue.update(item.id, { status: 'failed', error: 'The printer reported that this print failed.', finishedAt: new Date(t).toISOString() });
          msg = `${item ? '"' + item.title + '"' : 'The print'} failed on ${p.name}.`;
        } else if (started || (state === 'FINISH' && p.dispatchJob && st.job === p.dispatchJob)) {
          // (a very short print can start and finish between two checks: the printer then
          // shows FINISH with our job's name)
          if (item) queue.update(item.id, { status: 'done', error: null, finishedAt: new Date(t).toISOString() });
          msg = `${item ? '"' + item.title + '"' : 'The print'} finished on ${p.name}.`;
        } else {
          printed = false;
          if (item) giveBack(item, 'The printer took the file but never started it. Check the printer screen.');
          msg = `${p.name} did not start ${item ? '"' + item.title + '"' : 'the print'}. Check the printer screen.`;
        }
        printers.setRuntime(p.id, { currentItemId: null, dispatchedAt: null, dispatchJob: null, sawBusy: false, needsClear: printed ? true : p.needsClear });
        const o = opt();
        say(printed && o.requireBedClear ? `${msg} Clear the plate, then press "Plate cleared" in MeshHub${o.autoAdvance && queue.nextFor(p.id, isPrintable) ? ' to start the next job' : ''}.` : msg);
      }
    } else if (busy) {
      if (!p.outsideJob) printers.setRuntime(p.id, { outsideJob: true });
    } else if (FREE.has(state)) {
      if (p.outsideJob) {
        printers.setRuntime(p.id, { outsideJob: false, needsClear: true });
        if (opt().requireBedClear) say(`A print finished on ${p.name}. Clear the plate, then press "Plate cleared" in MeshHub.`);
      } else if (firstLook && (state === 'FINISH' || state === 'FAILED')) {
        printers.setRuntime(p.id, { needsClear: true }); // a finished print may still be on the plate
      }
    }
    return printers.get(p.id);
  }

  function giveBack(item, error) {
    const tries = (item.tries || 0) + 1;
    const hold = tries >= MAX_TRIES;
    queue.update(item.id, { status: 'ready', startedOn: null, tries, hold: hold || item.hold, error: hold ? `${error} On hold after ${tries} tries; press Resume to try again.` : error });
  }

  // Why this printer can't take a job right now (null = it can).
  function blocker(p) {
    if (!p.enabled) return `${p.name} is turned off in MeshHub.`;
    if (p.lastError) return `${p.name}: ${p.lastError}`;
    if (p.currentItemId) return `${p.name} is busy with a job MeshHub sent.`;
    if (!p.state || p.state === 'UNKNOWN') return `${p.name} has not reported its state yet.`;
    if (BUSY.has(p.state)) return `${p.name} is busy (${p.state}${p.job ? ': ' + p.job : ''}).`;
    if (p.needsClear && opt().requireBedClear) return `${p.name} needs its plate cleared. Clear it, then press "Plate cleared".`;
    return null;
  }

  async function dispatch(p, item) {
    const t = now();
    queue.update(item.id, { status: 'sending', startedOn: p.id, sentAt: new Date(t).toISOString(), error: null });
    printers.setRuntime(p.id, { currentItemId: item.id, dispatchedAt: t, sawBusy: false, failedBefore: p.state === 'FAILED' });
    try {
      const r = await print(p, item);
      // The time allowed for starting counts from when the printer has the whole file.
      printers.setRuntime(p.id, { dispatchedAt: now(), needsClear: false, dispatchJob: r && r.uploaded ? String(r.uploaded).replace(/\.3mf$/i, '') : null });
      return queue.update(item.id, { result: r });
    } catch (e) {
      printers.setRuntime(p.id, { currentItemId: null, dispatchedAt: null, sawBusy: false });
      giveBack(queue.get(item.id), String(e.message || e));
      throw e;
    }
  }

  // Jobs still marked as on a printer that no longer tracks them (printer removed, data restored).
  function tidy() {
    const ps = printers.list();
    for (const q of queue.list()) {
      if (!queue.ACTIVE.has(q.status)) continue;
      const p = ps.find((x) => x.id === q.startedOn);
      if (!p || p.currentItemId !== q.id) queue.update(q.id, { status: 'failed', error: 'MeshHub lost track of this job. Check the printer, then press Print again if it did not print.' });
    }
  }

  const poll = () => serial(async () => {
    tidy();
    const ps = printers.list().filter((p) => p.enabled !== false);
    await Promise.all(ps.map(async (p) => observe(p, await read(p))));
    const o = opt();
    if (!o.autoAdvance) return;
    for (const p0 of printers.list()) {
      const p = printers.get(p0.id);
      if (blocker(p)) continue;
      const item = queue.nextFor(p.id, isPrintable);
      if (!item) continue;
      try { await dispatch(p, item); say(`Started "${item.title}" on ${p.name}.`); }
      catch (e) { say(`Could not start "${item.title}" on ${p.name}: ${e.message}`); }
    }
  });

  function pickPrinter(printerId) {
    const ps = printers.list();
    if (!ps.length) throw new Error('Add your printer first (Settings > Printers).');
    if (printerId) { const p = printers.get(printerId); if (!p) throw new Error('That printer is not set up any more.'); return [p]; }
    return ps.filter((p) => p.enabled !== false);
  }

  // "Print next" (printerId optional: any free printer) and "Print now" on one job (itemId).
  // plateCleared: the person just said the plate is clear.
  const start = ({ printerId, itemId, plateCleared } = {}) => serial(async () => {
    let item = null;
    if (itemId) {
      item = queue.get(itemId);
      if (!item) throw new Error('That job is not in the queue any more.');
      if (queue.ACTIVE.has(item.status)) throw new Error(`"${item.title}" is already on a printer.`);
      if (item.status !== 'ready' || !item.libraryId) throw new Error(`"${item.title}" is not downloaded yet. Press Download all first.`);
      if (!isPrintable(item)) throw new Error(`"${item.title}" is not a sliced 3MF. Slice it in Bambu Studio (Export plate sliced file) and add that file instead.`);
      if (item.printerId && printerId && item.printerId !== printerId) throw new Error(`"${item.title}" is set to print on another printer.`);
      printerId = printerId || item.printerId;
    }
    const candidates = pickPrinter(printerId);
    const reasons = [];
    for (let p of candidates) {
      p = observe(p, await read(p));
      if (plateCleared && p.needsClear) p = printers.setRuntime(p.id, { needsClear: false });
      const why = blocker(p);
      if (why) { reasons.push(why); continue; }
      const job = item ? queue.get(item.id) : queue.nextFor(p.id, isPrintable);
      if (!job) { reasons.push(queue.whyNothing(p.id, isPrintable)); continue; }
      if (job.hold && item) queue.setHold(job.id, false);
      const sent = await dispatch(p, job);
      return { item: sent, printer: printers.publicView(printers.get(p.id)) };
    }
    throw new Error([...new Set(reasons)].join(' ') || 'No printer is free.');
  });

  // Send a library file straight to a printer (not from the queue). The printer is marked busy
  // so auto-start won't send a second job on top of it.
  const direct = (printerId, fn, { plateCleared: cleared } = {}) => serial(async () => {
    const reasons = [];
    for (const p0 of pickPrinter(printerId)) {
      let p = observe(p0, await read(p0));
      if (cleared && p.needsClear && !BUSY.has(p.state)) p = printers.setRuntime(p.id, { needsClear: false });
      const why = blocker(p); if (why) { reasons.push(why); continue; }
      printers.setRuntime(p.id, { currentItemId: 'direct:' + now(), dispatchedAt: now(), sawBusy: false, failedBefore: p.state === 'FAILED' });
      try { const r = await fn(p); printers.setRuntime(p.id, { dispatchedAt: now(), needsClear: false }); return { ...r, printer: p.name }; }
      catch (e) { printers.setRuntime(p.id, { currentItemId: null, dispatchedAt: null }); throw e; }
    }
    throw new Error(reasons.join(' ') || 'Every printer is turned off in MeshHub.');
  });

  // Look at the printer first, so a print that ended since the last check is counted before the
  // plate is marked clear (otherwise that check would mark it full again).
  const plateCleared = (printerId) => serial(async () => {
    const p0 = printers.get(printerId);
    if (!p0) throw new Error('That printer is not set up any more.');
    const p = observe(p0, await read(p0));
    if (BUSY.has(p.state)) throw new Error(`${p.name} is still printing (${p.state}). Press Plate cleared after it finishes.`);
    return printers.setRuntime(printerId, { needsClear: false });
  });

  // Polls on a timer. Printers are only asked while there is a reason: auto-start is on, a job is
  // running, a print started elsewhere is being watched, or the queue page was opened recently.
  function startTimer() {
    const tick = async () => {
      const o = opt(); const ps = printers.list();
      const reason = ps.length && (o.autoAdvance || ps.some((p) => p.currentItemId || p.outsideJob) || now() - lastViewed < 3 * 60 * 1000);
      if (reason && !polling) { polling = true; try { await poll(); } catch (e) { console.error('Print queue check failed: ' + e.message); } polling = false; }
      timer = setTimeout(tick, Math.max(15, Number(o.pollSeconds) || 60) * 1000);
      if (timer.unref) timer.unref();
    };
    timer = setTimeout(tick, 5000); if (timer.unref) timer.unref();
  }
  const stopTimer = () => clearTimeout(timer);
  const viewed = () => { lastViewed = now(); };

  return { poll, start, direct, plateCleared, observe, blocker, startTimer, stopTimer, viewed, BUSY, START_GRACE_MS };
}

module.exports = { createRunner, BUSY, FREE, START_GRACE_MS, MAX_TRIES };
