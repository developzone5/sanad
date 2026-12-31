// The page of a plan opens and closes what stands in it. Without this script all of it is open.
(() => {
  const all = (what, from = document) => [...from.querySelectorAll(what)], one = (what, from = document) => from.querySelector(what);
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const press = (buttons, chosen) => buttons.forEach((b) => b.setAttribute('aria-pressed', b === chosen));
  const only = (those, chosen) => those.forEach((it) => { it.hidden = it !== chosen; });
  const move = (to) => to?.scrollIntoView({ behavior: calm ? 'auto' : 'smooth' });

  /** Copies a text. A window that keeps the clipboard shut still copies what is marked in it. */
  const copyText = async (text) => {
    try { await navigator.clipboard.writeText(text); return true; } catch {
      const box = document.createElement('textarea');
      box.value = text; document.body.append(box); box.select();
      const did = document.execCommand('copy');
      box.remove();
      return did;
    }
  };

  const tabs = all('.tabs button'), scenes = all('.scene'), when = (i) => { press(tabs, tabs[i]); only(scenes, scenes[i]); };
  tabs.forEach((b, i) => b.addEventListener('click', () => when(i)));
  when(0);

  // The stops of the request. The one with the fault holds the steps of the solution.
  const stops = all('.metro button'), shown = all('.stop'), steps = all('.step'), names = all('.steps button');
  const stop = (i) => { press(stops, stops[i]); only(shown, shown[i]); };
  const step = (n) => { press(names, names.find((b) => b.dataset.step === n)); only(steps, steps.find((it) => it.dataset.step === n)); };
  only(shown);
  if (names.length) step(names[0].dataset.step);
  stops.forEach((b, i) => b.addEventListener('click', () => { if (b.matches('.fault')) b.classList.add('seen'); stop(i); }));
  const toFault = () => stops.find((b) => b.matches('.fault'))?.click();
  toFault();

  document.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.matches('.word')) {
      const row = b.closest('.row'), old = one('.gloss', row), same = old?.dataset.of === b.textContent;
      old?.remove();
      if (same) return;
      const gloss = document.createElement('p');
      gloss.className = 'gloss'; gloss.dataset.of = b.textContent; gloss.textContent = b.dataset.means;
      one('code', row).after(gloss);
    } else if (b.matches('.take')) {
      const say = b.textContent;
      copyText(b.dataset.take).then((did) => { if (did && say !== b.dataset.taken) { b.textContent = b.dataset.taken; setTimeout(() => { b.textContent = say; }, 1600); } });
    } else if (b.matches('.final')) {
      const say = b.textContent;
      b.closest('.step').classList.toggle('clean');
      b.textContent = b.dataset.other; b.dataset.other = say;
    } else if (b.dataset.step) {
      if (b.matches('.to')) { toFault(); move(one('#way')); }
      step(b.dataset.step);
      if (b.matches('.next')) move(one('.steps'));
    } else if (b.dataset.question) move(document.getElementById('q' + b.dataset.question));
  });

  all('.quiz').forEach((quiz) => { const own = all('button', quiz); own.forEach((b) => b.addEventListener('click', () => { press(own, b); one('.said', quiz).textContent = b.dataset.say; })); });

  // The answers write the reply by themselves.
  const asks = all('.q'), given = asks.map(() => ''), reply = one('.send pre'), go = one('.go'), copy = go.textContent;
  const write = () => {
    const left = given.filter((it) => !it).length;
    reply.textContent = (left ? '' : 'go\n') + [...asks.map((q, i) => `Q${q.dataset.id}: ${given[i] || '...'}`), ...all('.add[aria-pressed=true]').map((b) => `Also: ${b.dataset.reply}`)].join('\n');
    go.disabled = left > 0;
    go.textContent = left ? `${go.dataset.left}: ${left}` : copy;
  };
  asks.forEach((q, i) => { const own = all('.choice button', q); own.forEach((b) => b.addEventListener('click', () => { press(own, b); given[i] = b.dataset.reply; write(); })); });
  all('.add').forEach((b) => b.addEventListener('click', () => {
    const say = b.textContent;
    b.setAttribute('aria-pressed', b.getAttribute('aria-pressed') !== 'true');
    b.textContent = b.dataset.other; b.dataset.other = say;
    write();
  }));
  if (asks.length) write(); // without a question the text that stands there is whole, as in a review
  go.addEventListener('click', async () => {
    const did = await copyText(reply.textContent.trim());
    if (!did) getSelection().selectAllChildren(reply);
    go.textContent = did ? go.dataset.copied : go.dataset.marked;
  });

  // Where the reader is. What a decision costs is counted when it comes into view.
  const links = all('nav a'), see = new IntersectionObserver((seen) => seen.forEach((s) => { if (s.isIntersecting) links.forEach((a) => a.classList.toggle('on', a.hash === '#' + s.target.id)); }), { rootMargin: '-35% 0px -60%' });
  all('main > section').forEach((s) => see.observe(s));
  const count = (race) => {
    const costs = all('.cost', race).map((cost) => ({ dots: all('i', cost), number: one('strong', cost) })).filter((it) => it.number).map((it) => ({ ...it, end: Number(it.number.textContent) }));
    const most = Math.max(0, ...costs.map((it) => it.end));
    let n = calm ? most : 0;
    const draw = () => costs.forEach(({ dots, number, end }) => { number.textContent = Math.min(n, end); dots.forEach((dot, i) => dot.classList.toggle('on', i < n)); });
    draw();
    const timer = setInterval(() => { n += Math.max(1, Math.round(most / 40)); draw(); if (n >= most) clearInterval(timer); }, 70);
  };
  all('.race').forEach((race) => { const once = new IntersectionObserver(([s]) => { if (s.isIntersecting) { once.disconnect(); count(race); } }, { threshold: 0.3 }); once.observe(race); });
})();
