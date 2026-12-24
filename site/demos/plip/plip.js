/* RULES
   Pure functions over one plain JSON object. No page, no clock, no Math.random, so the same code can
   run on a server or inside a native app, and a saved game always replays the same way. */
const Rules = (() => {
  const SEATS = 4, PADS = 24, FROGS = 3, BANK = -1, LAST = PADS + FROGS - 1;
  // A frog's place is one number: -1 on its bank, 0 to 23 hops from its own starting pad, 24 to 26 on its flowers.

  const clone = s => JSON.parse(JSON.stringify(s));
  const rand = s => { // mulberry32; its state travels with the game
    s.rng = (s.rng + 0x6D2B79F5) | 0;
    let t = Math.imul(s.rng ^ s.rng >>> 15, 1 | s.rng);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
  const padOf = (seat, place) => place >= 0 && place < PADS ? (seat * PADS / SEATS + place) % PADS : -1;
  const onPad = (s, pad) => {
    for (let seat = 0; seat < SEATS; seat++) if (s.seats[seat])
      for (let frog = 0; frog < FROGS; frog++) if (padOf(seat, s.frogs[seat][frog]) === pad) return { seat, frog };
    return null;
  };
  const resettle = s => { // the dragonfly picks a random empty pad that is nobody's starting pad
    const free = [];
    for (let p = 0; p < PADS; p++) if (p !== s.fly && p % (PADS / SEATS) && !onPad(s, p)) free.push(p);
    s.fly = free[Math.floor(rand(s) * free.length)];
  };

  // seats: four entries, each 'person', 'bot' or ''. first: who pops first, or leave it out for a random seat.
  const create = (seats, seed, first = -1) => {
    const s = { seats: [...seats], frogs: seats.map(k => k ? [0, BANK, BANK] : [BANK, BANK, BANK]), turn: first,
      phase: 'pop', die: 0, fly: -1, rng: seed | 0, winner: -1, pops: 0, knocks: [0, 0, 0, 0] };
    if (!s.seats[first]) { const on = seats.flatMap((k, i) => k ? [i] : []); s.turn = on[Math.floor(rand(s) * on.length)]; }
    resettle(s);
    return s;
  };

  // Every place a frog touches on a count of n, or null if it cannot go.
  const hops = (s, seat, frog, n) => {
    const own = s.frogs[seat], path = [];
    let at = own[frog];
    if (at >= PADS) return null;                         // on a flower: home for good
    if (at === BANK) { if (n !== 1 && n !== 6) return null; n = 1; }
    while (n--) {
      do at++; while (at <= LAST && own.includes(at));   // your own frogs don't use up a hop
      if (at > LAST) break;                              // more than enough: stay on the last flower reached
      path.push(at);
    }
    return path;
  };
  const moves = s => s.phase !== 'move' ? [] : s.frogs[s.turn].flatMap((from, frog) => {
    const path = hops(s, s.turn, frog, s.die);
    if (!path) return [];
    const to = path[path.length - 1], pad = padOf(s.turn, to);
    return [{ frog, from, to, path, knocks: pad < 0 ? null : onPad(s, pad), fly: pad >= 0 && pad === s.fly, home: to >= PADS }];
  });

  const next = s => { do s.turn = (s.turn + 1) % SEATS; while (!s.seats[s.turn]); s.phase = 'pop'; };
  const pop = old => { const s = clone(old); s.die = 1 + Math.floor(rand(s) * 6); s.pops++; s.phase = 'move'; return s; };
  const pass = old => { const s = clone(old); next(s); return s; };
  const play = (old, frog) => {
    const move = moves(old).find(m => m.frog === frog);
    if (!move) throw new Error('That frog cannot move');
    const s = clone(old), me = s.turn, again = s.die === 6 || move.fly;
    s.frogs[me][frog] = move.to;
    if (move.knocks) { s.frogs[move.knocks.seat][move.knocks.frog] = BANK; s.knocks[me]++; }
    if (move.fly) resettle(s);
    if (s.frogs[me].every(p => p >= PADS)) { s.phase = 'over'; s.winner = me; }
    else if (again) s.phase = 'pop';
    else next(s);
    return { state: s, move, again: again && s.phase !== 'over' };
  };

  // The bot looks one move ahead: gain ground, knock rivals back, and don't park where the next pop can hit you.
  const risk = (s, seat, place) => {
    const pad = padOf(seat, place); let hits = 0;
    if (pad >= 0) for (let n = 1; n <= 6; n++) hits += s.seats.some((k, t) => k && t !== seat && s.frogs[t].some((_, f) => {
      const path = hops(s, t, f, n); return path && padOf(t, path[path.length - 1]) === pad; }));
    return hits / 6;
  };
  const choose = s => {
    let best = null, top = -Infinity;
    for (const m of moves(s)) {
      const value = m.to - m.from + (m.knocks ? 6 + s.frogs[m.knocks.seat][m.knocks.frog] : 0) + (m.home ? 10 : 0) + (m.from === BANK ? 9 : 0) + (m.fly ? 5 : 0)
        + risk(s, s.turn, m.from) * (Math.max(0, m.from) + 3) - risk(s, s.turn, m.to) * (m.to + 3);
      if (value > top) { top = value; best = m; }
    }
    return best;
  };
  return { SEATS, PADS, FROGS, BANK, create, pop, pass, play, moves, choose, padOf };
})();

/* SOUND
   Everything is synthesised on the spot: short pitched rings and filtered puffs of noise. No audio files. */
const Sound = (() => {
  let ac = null, bus, room, hiss, bed, on = true;
  const boot = ctx => {
    ac = ctx;
    const rate = ac.sampleRate, squash = ac.createDynamicsCompressor();
    squash.threshold.value = -4; squash.knee.value = 4; squash.ratio.value = 12; squash.attack.value = .001; squash.release.value = .08; // only catches pile ups
    bus = ac.createGain(); bus.gain.value = on ? .9 : 0; bus.connect(squash).connect(ac.destination);
    const tail = ac.createBuffer(2, rate * .8 | 0, rate); // a small wet room
    for (let c = 0; c < 2; c++) { const d = tail.getChannelData(c); let l = 0; for (let i = 0; i < d.length; i++) { const k = 1 - i / d.length; l += (Math.random() * 2 - 1 - l) * (.12 + .6 * k); d[i] = l * k ** 4; } }
    const verb = ac.createConvolver(); verb.buffer = tail; room = ac.createGain(); room.gain.value = .5; room.connect(verb).connect(bus);
    hiss = ac.createBuffer(1, rate * 4, rate); const h = hiss.getChannelData(0); for (let i = 0; i < h.length; i++) h[i] = Math.random() * 2 - 1;
  };
  const wake = () => { // browsers only allow sound after a touch
    if (!ac) { const A = window.AudioContext || window.webkitAudioContext; if (!A) return; boot(new A({ latencyHint: 'interactive' })); water(); }
    if (ac.state !== 'running') ac.resume().catch(() => {});
  };
  const send = (node, wet) => { node.connect(bus); if (wet) { const g = ac.createGain(); g.gain.value = wet; node.connect(g).connect(room); } };
  const ring = (t, f0, f1, len, vol, wet = .2, type = 'sine') => {
    const o = ac.createOscillator(), g = ac.createGain(); o.type = type;
    o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + len * .55);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(vol, t + .0015); g.gain.exponentialRampToValueAtTime(.0002, t + len);
    o.connect(g); send(g, wet); o.start(t); o.stop(t + len + .02);
  };
  const puff = (t, f0, f1, q, len, vol, wet = .15) => {
    const s = ac.createBufferSource(), b = ac.createBiquadFilter(), g = ac.createGain(); s.buffer = hiss; b.type = 'bandpass'; b.Q.value = q;
    b.frequency.setValueAtTime(f0, t); b.frequency.exponentialRampToValueAtTime(f1, t + len);
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(.0002, t + len);
    s.connect(b).connect(g); send(g, wet); s.start(t, Math.random() * 3); s.stop(t + len + .02);
  };
  const water = () => { // barely there: slow lapping under everything
    bed = ac.createBufferSource(); bed.buffer = hiss; bed.loop = true;
    const low = ac.createBiquadFilter(), g = ac.createGain(), sway = ac.createOscillator(), depth = ac.createGain();
    low.type = 'lowpass'; low.frequency.value = 340; g.gain.value = .035; sway.frequency.value = .13; depth.gain.value = .016;
    sway.connect(depth).connect(g.gain); bed.connect(low).connect(g).connect(bus); bed.start(); sway.start();
  };
  const go = fn => (...a) => { if (ac && on && (ac.state === 'running' || ac.length)) fn(ac.currentTime + .001, ...a); };
  const scale = [0, 2, 4, 7, 9, 12, 14, 16, 19], key = n => 392 * 2 ** (n / 12);
  const pluck = (t, f, vol, len = .9) => { ring(t, f, f, len, vol, .5); ring(t, f * 2.99, f * 2.99, len * .3, vol * .22, .3); puff(t, 2400, 1500, 1, .012, vol * .5); };
  return {
    wake, boot, get on() { return on; },
    set on(v) { on = v; if (bus) bus.gain.setTargetAtTime(v ? .9 : 0, ac.currentTime, .02); },
    pause: v => { if (ac) (v ? ac.suspend() : ac.resume()).catch(() => {}); },
    press: go(t => { puff(t, 2600, 1500, .9, .016, .8, .05); ring(t, 175, 112, .07, .5, .05); ring(t, 830, 790, .026, .26, .06); ring(t + .002, 1460, 1420, .014, .14, .06); }),
    pop: go(t => { // plastic snapping back: a click, a hollow knock, a thump and a breath of air
      puff(t, 3800, 2600, .6, .008, 1.6, .1); ring(t, 610, 430, .075, .62, .14); ring(t, 1190, 1130, .032, .34, .12); ring(t, 1740, 1690, .022, .24, .1); ring(t, 2680, 2620, .013, .18, .08);
      ring(t, 215, 78, .15, .8, .1); puff(t + .003, 1100, 320, .8, .06, .9, .25); }),
    hit: go((t, power, floor) => { const v = Math.min(1, power) ** .7, r = .92 + Math.random() * .16;
      if (floor) { ring(t, 640 * r, 560 * r, .045, .42 * v, .12); ring(t, 1730 * r, 1650 * r, .022, .24 * v, .1, 'triangle'); puff(t, 2300, 1400, 1.4, .014, .34 * v); }
      else { ring(t, 1980 * r, 1900 * r, .034, .3 * v, .16); ring(t, 3350 * r, 3300 * r, .02, .2 * v, .12); puff(t, 4800, 3600, 1.2, .01, .3 * v); } }),
    hop: go((t, i) => { const f = key(scale[Math.min(i, 8)]); ring(t, f * .8, f * 1.28, .13, .4, .4); ring(t, f * 1.9, f * 2.6, .05, .07, .3); puff(t, 620, 320, .7, .045, .4, .1); }),
    leap: go(t => { ring(t, 300, 1080, .2, .4, .4); ring(t + .02, 600, 2160, .16, .1, .3); }),
    croak: go((t, seat) => { const f = [168, 205, 142, 188][seat]; for (const [d, n, up] of [[0, 5, 1], [.15, 7, 1.22]]) for (let i = 0; i < n; i++) {
      const a = t + d + i * .021, v = .2 * Math.sin(Math.PI * (i + 1) / (n + 1)); ring(a, f * 4.1 * up, f * 3.7 * up, .03, v, .25, 'triangle'); ring(a, f * 1.6 * up, f * 1.5 * up, .034, v * 1.1, .2); } }),
    splash: go(t => { puff(t, 700, 2600, .5, .5, .8, .35); puff(t + .02, 420, 160, .6, .32, .7, .15); ring(t, 190, 70, .2, .6, .2);
      for (let i = 0; i < 6; i++) { const f = 380 + Math.random() * 520; ring(t + .09 + i * .055 + Math.random() * .04, f, f * 1.9, .09, .16, .5); } }),
    wings: go(t => { for (let i = 0; i < 12; i++) puff(t + i * .026, 900 + i * 60, 700, 1.6, .03, .16 * (1 - i / 14), .2); pluck(t, key(12), .13); pluck(t + .08, key(19), .13); }),
    home: go(t => [0, 4, 7, 12, 16].forEach((n, i) => pluck(t + i * .07, key(n), .17))),
    win: go(t => [0, 7, 4, 12, 7, 16, 12, 19, 24].forEach((n, i) => pluck(t + i * .115, key(n), .18, 1.4))),
    dud: go(t => { ring(t, 300, 210, .16, .22, .2); ring(t + .13, 240, 160, .22, .22, .2); }),
  };
})();

/* SCENE
   A small WebGL2 renderer: lily pads, frogs, flowers, water that ripples, and a die that tumbles inside a dome.
   It knows where things are and how they look. It knows nothing about turns. */
const Scene = (() => {
  const cv = document.getElementById('pond');
  const gl = cv.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'high-performance' });
  if (!gl) return null;

  const { PADS, FROGS } = Rules, TAU = Math.PI * 2, { sin, cos, abs, min, max, hypot, sign, sqrt } = Math;
  const clamp = (x, a, b) => min(b, max(a, x)), mix = (a, b, t) => a + (b - a) * t;
  const hex = h => [1, 3, 5].map(i => (parseInt(h.slice(i, i + 2), 16) / 255) ** 2.2);
  const EL = 57 * Math.PI / 180, DIST = 31;                   // camera: how steeply it looks down, and how far back it sits
  const PAD = .65, BANK = 1.08, DOME = 1.92, FLOOR = .13, HALF = .52, FROG = 1.0;

  const SKIN = [ // strawberry with blue legs, golden, azure with black spots, mint with black bands
    { body: hex('#e8213c'), mark: hex('#27449f') }, { body: hex('#ffc400'), mark: hex('#ef8a00') },
    { body: hex('#2f74ff'), mark: hex('#0b1740') }, { body: hex('#8df3cb'), mark: hex('#0c2a26') }];
  const GREEN = hex('#1d6b47'), LEAF = hex('#2a8253'), PALE = hex('#8fcf86'), IVORY = hex('#fff3e0'), WINE = hex('#8c2347'), GOLD = hex('#ffb81f'), CYAN = hex('#22b8cf');

  /* ---- meshes: position, normal, and two spare numbers the shader reads ---- */
  const mesh = () => ({ p: [], n: [], m: [], i: [] });
  const vert = (g, p, n, a = 0, b = 0) => { const l = hypot(...n) || 1; g.p.push(...p); g.n.push(n[0] / l, n[1] / l, n[2] / l); g.m.push(a, b); return g.p.length / 3 - 1; };
  const sheet = (g, nu, nv, f, { flip = 1, normal, tag = () => [0, 0] } = {}) => { // any surface given as f(u, v)
    const base = g.p.length / 3, e = 1e-3;
    for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
      const u = i / nu, v = j / nv; let n = normal && normal(u, v);
      if (!n) { const a = f(u + e, v), b = f(u - e, v), c = f(u, min(1, v + e)), d = f(u, max(0, v - e)), x = a.map((q, k) => q - b[k]), y = c.map((q, k) => q - d[k]);
        n = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]].map(q => q * flip); }
      vert(g, f(u, v), n, ...tag(u, v));
    }
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) { const a = base + j * (nu + 1) + i, b = a + nu + 1; g.i.push(a, b, a + 1, a + 1, b, b + 1); }
    return g;
  };
  const ball = (g, c, r, nu, nv, a, b) => sheet(g, nu, nv, (u, v) => { const t = u * TAU, q = v * Math.PI; return [c[0] + r[0] * sin(q) * sin(t), c[1] + r[1] * cos(q), c[2] + r[2] * sin(q) * cos(t)]; },
    { normal: (u, v) => { const t = u * TAU, q = v * Math.PI; return [sin(q) * sin(t) / r[0], cos(q) / r[1], sin(q) * cos(t) / r[2]]; }, tag: () => [a, b] });
  const lathe = (pts, seg, tag) => { const L = pts.length - 1, at = v => { const q = clamp(v, 0, 1) * L, i = min(L - 1, q | 0), t = q - i; return [mix(pts[i][0], pts[i + 1][0], t), mix(pts[i][1], pts[i + 1][1], t)]; };
    return sheet(mesh(), seg, L, (u, v) => { const [r, y] = at(v), t = u * TAU; return [r * sin(t), y, r * cos(t)]; }, {
      normal: (u, v) => { const a = at(v - .5 / L), b = at(v + .5 / L), dr = b[0] - a[0], dy = b[1] - a[1], t = u * TAU; return [-dy * sin(t), dr, -dy * cos(t)]; }, tag: (u, v) => [tag(v * L), 0] }); };

  const lilyPad = () => { // a round leaf with its notch, and an edge that curls up a little
    const g = mesh(), gap = .17, top = (u, v) => { const r = v, t = gap + (TAU - 2 * gap) * u; return [r * sin(t), .02 * r * r + .06 * max(0, r - .8) * 5 * max(0, r - .8) * 5 + .012 * r * sin(t * 5), r * cos(t)]; };
    sheet(g, 44, 9, top, { flip: 1 });
    sheet(g, 44, 1, (u, v) => { const [x, y, z] = top(u, 1), k = 1 - .05 * v; return [x * k, y - .09 * v, z * k]; }, { normal: u => { const t = gap + (TAU - 2 * gap) * u; return [sin(t), .15, cos(t)]; }, tag: () => [1, 0] });
    return g;
  };
  const tray = () => lathe([[0, 0], [.35, 0], [.7, 0], [.88, 0], [.94, .015], [.975, .06], [.99, .13], [1.0, .19], [1.02, .21], [1.045, .19], [1.04, .11], [1.02, .02], [.99, -.05]], 64, q => q < 4.5 ? 0 : q < 7.5 ? 1 : 2);
  const torus = (r, nu = 56, nv = 10) => sheet(mesh(), nu, nv, (u, v) => { const t = u * TAU, q = v * TAU, k = 1 + r * cos(q); return [k * sin(t), r * sin(q), k * cos(t)]; }, { normal: (u, v) => { const t = u * TAU, q = v * TAU; return [cos(q) * sin(t), sin(q), cos(q) * cos(t)]; } });
  const cube = () => { // rounded corners: push each point out from an inner box
    const g = mesh(), r = .24, k = [-1, -.93, -.86, -.78, -.76, 0, .76, .78, .86, .93, 1], N = k.length - 1;
    for (let ax = 0; ax < 3; ax++) for (const s of [-1, 1]) sheet(g, N, N, (u, v) => {
      const q = []; q[ax] = s; q[(ax + 1) % 3] = k[Math.round(clamp(u, 0, 1) * N)]; q[(ax + 2) % 3] = k[Math.round(clamp(v, 0, 1) * N)];
      const c = q.map(x => clamp(x, r - 1, 1 - r)), d = q.map((x, i) => x - c[i]), l = hypot(...d); return c.map((x, i) => x + d[i] / l * r); }, {
      normal: (u, v) => { const q = []; q[ax] = s; q[(ax + 1) % 3] = k[Math.round(u * N)]; q[(ax + 2) % 3] = k[Math.round(v * N)]; return q.map(x => x - clamp(x, r - 1, 1 - r)); } });
    return g;
  };
  const petal = (g, len, wide, az, layer) => sheet(g, 6, 8, (u, v) => { const x = u * 2 - 1, w = wide * sin(Math.PI * v ** .85) ** .8 * (1 - .15 * v) + .012; return [x * w, .5 * w * x * x + .16 * v * v * len, v * len]; }, { flip: -1, tag: () => [az, layer] });
  const lotus = () => { const g = mesh(); for (let i = 0; i < 9; i++) petal(g, .74, .25, i * TAU / 9, 0); for (let i = 0; i < 8; i++) petal(g, .58, .2, (i + .5) * TAU / 8, 1); return ball(g, [0, .07, 0], [.17, .09, .17], 16, 8, 0, 2); };
  const dragonfly = () => { const g = mesh(); ball(g, [0, .12, .27], [.085, .075, .075], 12, 8, 0, 0); ball(g, [0, .12, .13], [.075, .085, .13], 12, 8, 0, 0);
    ball(g, [0, .115, -.2], [.036, .04, .32], 10, 8, 0, 0); ball(g, [0, .115, -.5], [.05, .045, .06], 10, 8, 0, 0);
    for (const s of [-1, 1]) for (const [z, a, l] of [[.18, .16, .56], [.07, -.24, .5]]) sheet(g, 2, 8, (u, v) => { const w = (u - .5) * .2 * sin(Math.PI * min(1, v * .93 + .07)) ** .6, d = v * l; return [s * (.03 + d * cos(a)), .15, z + d * sin(a) + w]; }, { normal: () => [0, 1, 0], tag: () => [1, s] });
    return g; };

  /* Frogs are modelled as a blend of soft blobs, then skinned with a surface nets mesher. */
  const smin = (a, b, k) => { const h = max(k - abs(a - b), 0) / k; return min(a, b) - h * h * k * .25; };
  const bone = (x, y, z, a, b, ra, rb) => { const bx = b[0] - a[0], by = b[1] - a[1], bz = b[2] - a[2], px = x - a[0], py = y - a[1], pz = z - a[2], h = clamp((px * bx + py * by + pz * bz) / (bx * bx + by * by + bz * bz), 0, 1);
    return hypot(px - bx * h, py - by * h, pz - bz * h) - mix(ra, rb, h); };
  const blob = (x, y, z, c, r, tilt = 0) => { let py = y - c[1], pz = z - c[2]; const px = x - c[0], s = sin(tilt), k = cos(tilt); [py, pz] = [py * k - pz * s, py * s + pz * k];
    const a = hypot(px / r[0], py / r[1], pz / r[2]), b = hypot(px / r[0] ** 2, py / r[1] ** 2, pz / r[2] ** 2); return b ? a * (a - 1) / b : -r[1]; };
  const POSE = {
    sit: { body: [[0, .25, -.08], [.27, .205, .35], .38], head: [[0, .345, .2], [.265, .17, .225], .12], eye: [.17, .475, .205],
      legs: [[[.15, .17, -.26], [.36, .23, -.05], .115, .095], [[.36, .23, -.05], [.27, .06, -.33], .08, .05], [[.27, .05, -.33], [.47, .03, -.16], .048, .034], [[.27, .05, -.33], [.38, .03, -.06], .045, .032],
        [[.19, .24, .15], [.31, .14, .2], .068, .052], [[.31, .14, .2], [.3, .035, .36], .05, .04], [[.3, .035, .36], [.4, .025, .42], .034, .03], [[.3, .035, .36], [.27, .025, .47], .034, .03]] },
    leap: { body: [[0, .25, -.02], [.225, .175, .4], .1], head: [[0, .31, .33], [.24, .155, .21], 0], eye: [.16, .425, .335],
      legs: [[[.13, .21, -.3], [.27, .22, -.52], .105, .08], [[.27, .22, -.52], [.15, .19, -.82], .07, .045], [[.15, .19, -.82], [.26, .17, -1.02], .042, .032], [[.15, .19, -.82], [.1, .17, -1.06], .04, .03],
        [[.18, .22, .2], [.33, .17, .16], .06, .048], [[.33, .17, .16], [.42, .14, -.04], .046, .036]] } };
  const frog = pose => {
    const { body, head, eye, legs } = POSE[pose];
    const trunk = (x, y, z) => smin(smin(blob(x, y, z, ...body), blob(x, y, z, ...head), .16), hypot(x - eye[0], y - eye[1] + .02, z - eye[2]) - .1, .07);
    const limbs = (x, y, z) => legs.reduce((d, l) => smin(d, bone(x, y, z, ...l), .025), 9);
    const f = (x, y, z) => { x = abs(x); return smin(trunk(x, y, z), limbs(x, y, z), .055); };
    const g = mesh(), c = .026, lo = [-.6, -.03, pose === 'sit' ? -.48 : -1.14], hi = [.6, .62, .62], n = lo.map((l, k) => Math.ceil((hi[k] - l) / c) + 1), at = (i, j, k) => i + n[0] * (j + n[1] * k);
    const v = new Float32Array(n[0] * n[1] * n[2]), id = new Int32Array(v.length).fill(-1), d = [];
    for (let k = 0; k < n[2]; k++) for (let j = 0; j < n[1]; j++) for (let i = 0; i < n[0]; i++) v[at(i, j, k)] = f(lo[0] + i * c, lo[1] + j * c, lo[2] + k * c);
    for (let k = 0; k < n[2] - 1; k++) for (let j = 0; j < n[1] - 1; j++) for (let i = 0; i < n[0] - 1; i++) {
      let inside = 0; for (let q = 0; q < 8; q++) { d[q] = v[at(i + (q & 1), j + (q >> 1 & 1), k + (q >> 2))]; inside += d[q] < 0; }
      if (!inside || inside === 8) continue;
      let s = 0, x = 0, y = 0, z = 0;
      for (let a = 0; a < 8; a++) for (const bit of [1, 2, 4]) { const b = a | bit; if (b !== a && (d[a] < 0) !== (d[b] < 0)) { const t = d[a] / (d[a] - d[b]); x += (a & 1) + (bit === 1 ? t : 0); y += (a >> 1 & 1) + (bit === 2 ? t : 0); z += (a >> 2) + (bit === 4 ? t : 0); s++; } }
      x = lo[0] + (i + x / s) * c; y = lo[1] + (j + y / s) * c; z = lo[2] + (k + z / s) * c;
      const e = .004, X = abs(x);
      id[at(i, j, k)] = vert(g, [x, y, z], [f(x + e, y, z) - f(x - e, y, z), f(x, y + e, z) - f(x, y - e, z), f(x, y, z + e) - f(x, y, z - e)], clamp(.5 + (trunk(X, y, z) - limbs(X, y, z)) * 14, 0, 1), 0);
    }
    const quad = (a, b, e, h) => g.i.push(a, b, e, a, e, h);
    for (let k = 1; k < n[2] - 1; k++) for (let j = 1; j < n[1] - 1; j++) for (let i = 1; i < n[0] - 1; i++) { const s = v[at(i, j, k)] < 0;
      if (s !== v[at(i + 1, j, k)] < 0) quad(id[at(i, j - 1, k - 1)], id[at(i, j, k - 1)], id[at(i, j, k)], id[at(i, j - 1, k)]);
      if (s !== v[at(i, j + 1, k)] < 0) quad(id[at(i - 1, j, k - 1)], id[at(i, j, k - 1)], id[at(i, j, k)], id[at(i - 1, j, k)]);
      if (s !== v[at(i, j, k + 1)] < 0) quad(id[at(i - 1, j - 1, k)], id[at(i, j - 1, k)], id[at(i, j, k)], id[at(i - 1, j, k)]); }
    for (const s of [-1, 1]) ball(g, [s * (eye[0] + .022), eye[1] + .004, eye[2] + .018], [.092, .092, .092], 16, 12, 2, s);
    return g;
  };
  const SHAPES = { pad: lilyPad(), tray: tray(), hoop: torus(.05), collar: torus(.055, 72, 12), sit: frog('sit'), leap: frog('leap'), die: cube(), lotus: lotus(), fly: dragonfly(), drop: ball(mesh(), [0, 0, 0], [1, 1, 1], 10, 7, 0, 0), petal: petal(mesh(), .5, .16, 0, 0),
    dome: sheet(mesh(), 64, 24, (u, v) => { const t = u * TAU, q = v * Math.PI / 2; return [sin(q) * sin(t), cos(q), sin(q) * cos(t)]; }, { normal: (u, v) => { const t = u * TAU, q = v * Math.PI / 2; return [sin(q) * sin(t), cos(q), sin(q) * cos(t)]; } }) };

  /* ---- shaders ---- */
  const K = { PAD: 0, TRAY: 1, FROG: 2, DIE: 3, LOTUS: 4, FLY: 5, GLOW: 6, DROP: 7, PETAL: 8 };
  const KIND = Object.entries(K).map(([k, v]) => `#define ${k} ${v}`).join('\n');
  const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler2DShadow;
${KIND}
uniform mat4 VP, LVP; uniform vec3 EYE, SUN; uniform float T;
`;
  const VERT = HEAD + `
layout(location=0) in vec3 p; layout(location=1) in vec3 n; layout(location=2) in vec2 m;
layout(location=3) in vec4 r0; layout(location=4) in vec4 r1; layout(location=5) in vec4 r2;
layout(location=6) in vec4 a; layout(location=7) in vec4 b; layout(location=8) in vec4 e;
out vec3 o, w, nn, on, lp; out vec2 mm; flat out vec4 A, B, E;
void main(){
  vec3 q = p, k = n; int kind = int(a.w + .5);
  if (kind == LOTUS && m.y < 1.5) {                               // petals fold up when the flower is closed
    float up = m.y < .5 ? mix(1.12, .16, e.x) : mix(1.38, .62, e.x), s = sin(up), c = cos(up);
    q = vec3(p.x, p.y*c + p.z*s, p.z*c - p.y*s + .05); k = vec3(n.x, n.y*c + n.z*s, n.z*c - n.y*s);
    s = sin(m.x); c = cos(m.x);
    q = vec3(q.x*c + q.z*s, q.y, q.z*c - q.x*s); k = vec3(k.x*c + k.z*s, k.y, k.z*c - k.x*s);
  }
  if (kind == FLY && m.x > .5) {                                  // wings beat
    float f = m.y*(e.x + e.y*sin(T*62. + p.z*4.)), s = sin(f), c = cos(f);
    q = vec3(p.x*c - (p.y - .15)*s, p.x*s + (p.y - .15)*c + .15, p.z); k = vec3(-s, c, 0.);
  }
  w = vec3(dot(r0, vec4(q, 1.)), dot(r1, vec4(q, 1.)), dot(r2, vec4(q, 1.)));
  nn = vec3(dot(cross(r1.xyz, r2.xyz), k), dot(cross(r2.xyz, r0.xyz), k), dot(cross(r0.xyz, r1.xyz), k));
  o = p; on = n; mm = m; A = a; B = b; E = e;
  lp = (LVP*vec4(w + normalize(nn)*.035, 1.)).xyz*.5 + .5;
  gl_Position = VP*vec4(w, 1.);
}`;
  const LIGHT = `
uniform sampler2DShadow SM;
const vec2 TAPS[8] = vec2[8](vec2(-.33,-.94), vec2(.94,-.33), vec2(.33,.94), vec2(-.94,.33), vec2(-.55,-.18), vec2(.18,-.55), vec2(.55,.18), vec2(-.18,.55));
float shade(vec3 q, float r){ // the sampling pattern turns from pixel to pixel, so edges blur instead of stepping
  float a = 6.2832*fract(52.9829*fract(dot(gl_FragCoord.xy, vec2(.06711, .00584)))), c = cos(a), n = sin(a), s = 0.;
  for (int i = 0; i < 8; i++) s += texture(SM, vec3(q.xy + mat2(c, n, -n, c)*TAPS[i]*r, q.z - .0016)); return s/8.; }
vec3 look(vec3 alb, vec3 N, vec3 V, float sh, float gloss, float shine){
  float d = clamp((dot(N, SUN) + .22)/1.22, 0., 1.);
  float s = pow(max(dot(N, normalize(SUN + V)), 0.), gloss)*shine*sh, f = pow(1. - max(dot(N, V), 0.), 3.);
  vec3 amb = mix(vec3(.42,.26,.27), vec3(.45,.43,.48), N.y*.5 + .5);
  return alb*(vec3(.92,.80,.68)*d*sh + amb) + vec3(1.,.94,.86)*s + vec3(1.,.70,.58)*f*.13;
}
vec3 show(vec3 c){ return pow(clamp(c, 0., 1.), vec3(1./2.2)); }
`;
  const FRAG = HEAD + LIGHT + `
in vec3 o, w, nn, on, lp; in vec2 mm; flat in vec4 A, B, E; out vec4 C;
float hash(vec2 p){ return fract(sin(dot(p, vec2(41.3, 289.1)))*43758.5453); }
float pips(vec2 u, int v){
  float d = 9.; const float s = .43;
  if (v == 1 || v == 3 || v == 5) d = length(u);
  if (v > 1) d = min(d, min(length(u - s), length(u + s)));
  if (v > 3) d = min(d, min(length(u - vec2(s, -s)), length(u + vec2(s, -s))));
  if (v == 6) d = min(d, min(length(u - vec2(0., s)), length(u + vec2(0., s))));
  return d;
}
void main(){
  int kind = int(A.w + .5); vec3 N = normalize(nn), V = normalize(EYE - w), alb = A.rgb;
  if (kind == GLOW) { C = vec4(show(A.rgb), 1.); return; }
  if (kind == PAD || kind == LOTUS || kind == PETAL || kind == FLY) N = dot(N, V) < 0. ? -N : N;
  float sh = shade(lp, .0016), gloss = 40., shine = .1, r = length(o.xz), th = atan(o.x, o.z)/6.2831853;
  if (kind == PAD) {
    float v = abs(fract(th*11. + .5) - .5)/11.*6.2831853*r;
    alb = mix(A.rgb*.86, A.rgb*1.28, smoothstep(.1, 1., r));
    alb = mix(alb, A.rgb*2.3 + .015, (1. - smoothstep(.012, .034, v))*smoothstep(1.02, .5, r)*.55);
    alb = mix(alb, B.rgb, B.w*smoothstep(.60, .64, r)*(1. - smoothstep(.84, .88, r)));
    if (mm.x > .5) alb = A.rgb*.62;
    gloss = 26.; shine = .1;
  } else if (kind == TRAY) {
    float v = abs(fract(th*17. + .5) - .5)/17.*6.2831853*r, c = abs(fract(r*4.6 + .06*sin(th*37.7)) - .5)/4.6;
    alb = mix(A.rgb*.8, A.rgb*1.15, r) ;
    alb = mix(alb, A.rgb*2.2 + .012, max((1. - smoothstep(.008, .026, v)), (1. - smoothstep(.004, .016, c))*.45)*.42);
    if (mm.x > .4) alb = mix(alb, B.rgb, smoothstep(.4, .9, mm.x));
    gloss = 30.; shine = .12;
  } else if (kind == FROG) {
    gloss = 46.; shine = .42;
    float leg = smoothstep(.38, .62, mm.x); int s = int(B.w + .5);
    if (mm.x > 1.5) {
      alb = mix(vec3(.004,.005,.012), A.rgb*.8, E.x); gloss = 160.; shine = .9;
      vec3 h = normalize(vec3(-.35, .8, .42)); C = vec4(show(look(alb, N, V, sh, gloss, shine) + (1. - E.x)*smoothstep(.93, .96, dot(N, h))), 1.); return;
    }
    if (s == 0) alb = mix(alb, B.rgb, leg);
    if (s == 1) alb = mix(alb, B.rgb, smoothstep(.2, .02, o.y)*.75);
    if (s == 2) {
      vec2 g = o.xz*4.3 + vec2(.5, .15), c = floor(g); float d = 9.;
      for (int y = -1; y < 2; y++) for (int x = -1; x < 2; x++) { vec2 i = c + vec2(x, y); d = min(d, length(g - i - .5 - (vec2(hash(i), hash(i + 7.)) - .5)*.5) - .17 - .15*hash(i + 3.)); }
      alb = mix(alb, A.rgb*.42, leg*.65); alb = mix(alb, B.rgb, (1. - smoothstep(-.02, .05, d))*smoothstep(.16, .24, o.y)*(1. - leg*.6));
    }
    if (s == 3) {
      float f = sin(o.x*13. + 2.1*sin(o.z*8. + 1.) + 1.57)*.6 + sin(o.z*15. + 1.5*cos(o.x*9.))*.62;
      alb = mix(alb, B.rgb, smoothstep(.14, .24, f)*smoothstep(.12, .2, o.y));
    }
    alb = mix(alb, alb*.35, smoothstep(.012, .0, abs(o.y - .315 + .9*o.x*o.x))*step(.30, o.z)*(1. - leg));
  } else if (kind == DIE) {
    vec3 q = abs(o); vec2 u; int v;
    if (q.y > q.x && q.y > q.z) { u = o.xz; v = o.y > 0. ? 1 : 6; } else if (q.x > q.z) { u = o.yz; v = o.x > 0. ? 2 : 5; } else { u = o.xy; v = o.z > 0. ? 3 : 4; }
    float big = v == 1 ? .25 : .165, d = pips(u, v), aa = fwidth(d);
    alb = mix(A.rgb, v == 1 || v == 6 ? B.rgb : vec3(.008,.035,.026), 1. - smoothstep(big - aa, big + aa, d));
    gloss = 90.; shine = .35;
  } else if (kind == LOTUS) {
    float t = clamp(o.z/(mm.y < .5 ? .74 : .58), 0., 1.);
    alb = mix(vec3(1.,.86,.70), A.rgb, smoothstep(.22, .9, t)*B.w); alb *= 1. - .16*(1. - smoothstep(.0, .022, abs(o.x)))*smoothstep(1., .5, t);
    if (mm.y > 1.5) alb = B.rgb*(.8 + .35*step(.5, hash(floor(o.xz*42.))));
    sh = mix(sh, 1., .55); C = vec4(show(look(alb, N, V, sh, 20., .05) + alb*vec3(.34,.27,.24)), 1.); return;
  } else if (kind == PETAL) { alb = mix(vec3(1.,.92,.8), A.rgb, max(smoothstep(.1, .5, o.z)*.85, B.w*smoothstep(-.12, .2, o.z))); C = vec4(show(look(alb, N, V, mix(sh, 1., .6), 20., .05) + alb*vec3(.34,.28,.25)), 1.); return;
  } else if (kind == FLY) { if (mm.x > .5) { alb = vec3(1.,.95,.86); alb *= .82 + .18*step(.2, abs(fract(length(o.xz)*9.) - .5)); shine = .3; } else { alb *= .6 + .5*step(.5, fract(o.z*11.)); shine = .6; }
  } else if (kind == DROP) { shine = 1.; gloss = 60.; sh = 1.; if (B.w > .5) { float f = pow(1. - max(dot(N, V), 0.), 1.5); C = vec4(show(mix(A.rgb, vec3(1.,.97,.93), f*.75) + pow(max(dot(N, normalize(SUN + V)), 0.), 60.)), 1.); return; } }
  C = vec4(show(look(alb, N, V, sh, gloss, shine)), 1.);
}`;
  const WATER_V = HEAD + `out vec3 w; void main(){ vec2 q = vec2(gl_VertexID & 1, gl_VertexID >> 1)*2. - 1.; w = vec3(q.x*46., 0., q.y*46. - 8.); gl_Position = VP*vec4(w, 1.); }`;
  const WATER_F = HEAD + LIGHT + `
in vec3 w; out vec4 C; uniform sampler2D RIP; uniform vec2 DOM, SPAN; uniform float SWELL; uniform vec4 KOI[3];
float hash(vec2 p){ return fract(sin(dot(p, vec2(41.3, 289.1)))*43758.5453); }
float soft(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3. - 2.*f); return mix(mix(hash(i), hash(i + vec2(1,0)), f.x), mix(hash(i + vec2(0,1)), hash(i + 1.), f.x), f.y); }
vec4 koi(vec2 p, vec4 k, float seed){                                      // a carp seen from above through moving water
  vec2 d = p - k.xy; float c = cos(k.z), s = sin(k.z); d = vec2(d.x*c - d.y*s, d.x*s + d.y*c);
  float back = clamp((.35 - d.y)/1.7, 0., 1.); d.x += sin(d.y*2.4 + k.w)*.26*back*back;
  float body = length(vec2(d.x/(.27*(1. - .55*back)), d.y/1.08)) - 1.;
  float tail = max(abs(d.x) - (-d.y - .9)*.42, abs(d.y + 1.28) - .34)*2.4, fins = length(vec2((abs(d.x) - .30)/.24, (d.y - .28 + abs(d.x)*.5)/.12)) - 1.;
  float m = 1. - smoothstep(-.25, .3, min(body, min(tail, fins*.8)));
  vec3 skin = mix(vec3(1.,.90,.80), vec3(.95,.20,.06), smoothstep(.46, .56, soft(d*vec2(3.2, 1.9) + seed)));
  return vec4(skin, m);
}
void main(){
  float t = T*SWELL; vec2 g = texture(RIP, w.xz/DOM*.5 + .5).rg;
  vec2 s = vec2(cos(w.x*1.15 + w.z*.7 + t*.8) + .7*cos(w.x*2.4 - w.z*1.9 - t*1.1), cos(w.z*1.35 - w.x*.5 - t*.7) + .7*cos(w.z*2.7 + w.x*1.4 + t*.9))*.016;
  vec2 k = g + s; vec3 N = normalize(vec3(-k.x, 1., -k.y)), V = normalize(EYE - w);
  float near = smoothstep(SPAN.x, SPAN.y, w.z);
  vec3 c = mix(vec3(1.,.60,.42), vec3(.86,.235,.215), near);            // peach far away, rose up close
  vec2 f = w.xz*vec2(.075, .42) + k*vec2(1.4, 2.6); f.x += .5*soft(f*2.1 + 7.); 
  float cloud = soft(f + vec2(t*.012, 3.))*.6 + soft(f*2.3 - vec2(t*.02, 0.))*.4;
  c = mix(c, vec3(1.,.74,.57), smoothstep(.38, .85, cloud)*.40);        // the sky, broken up by ripples
  for (int i = 0; i < 3; i++) { vec4 f = koi(w.xz + k*1.1, KOI[i], float(i)*7.3 + 2.); c = mix(c, f.rgb*vec3(.98,.80,.74), f.a*.52); }
  vec3 deep = vec3(w.x + k.x*.7, -.62, w.z + k.y*.7);                       // pads throw their shadow on the pond floor
  c *= mix(vec3(.66,.46,.56), vec3(1.), shade((LVP*vec4(deep, 1.)).xyz*.5 + .5, .009));
  float slope = dot(k, normalize(vec2(SUN.x, SUN.z)));
  c += vec3(1.,.72,.55)*clamp(slope, 0., .5)*.95; c *= 1. + clamp(slope, -.4, 0.)*vec3(.75,1.1,1.);
  vec3 R = reflect(-V, N); c += vec3(1.,.93,.82)*pow(max(dot(R, normalize(vec3(-.32, 1., .1))), 0.), 260.)*.35;
  C = vec4(show(c), 1.);
}`;
  const DOME_V = HEAD + `layout(location=0) in vec3 p; layout(location=1) in vec3 n; uniform vec4 FORM; out vec3 w, N;
void main(){ vec3 s = FORM.xyx; w = p*s + vec3(0., FORM.z, 0.); N = n/s; gl_Position = VP*vec4(w, 1.); }`;
  const DOME_F = HEAD + `in vec3 w, N; out vec4 C; uniform sampler2D BG; uniform vec4 BOX; uniform vec3 RIGHT, UP, TINT; uniform float HOT;
float streak(vec2 q, float r, float wd, float a, float half_, float soft_){ float d = abs(length(q) - r), t = atan(q.y, q.x) - a; t = abs(mod(t + 3.14159, 6.28318) - 3.14159); return (1. - smoothstep(wd*.55, wd, d))*(1. - smoothstep(half_ - soft_, half_, t)); }
void main(){
  vec3 M = normalize(N), V = normalize(EYE - w); float nv = max(dot(M, V), 0.), rim = 1. - nv;
  vec2 q = vec2(dot(M, RIGHT), dot(M, UP)), at = (gl_FragCoord.xy - BOX.xy)/BOX.zw;
  vec2 bend = q*(.012 + .075*rim*rim*rim);                                  // thick clear plastic bends what is behind it
  vec3 c = vec3(texture(BG, at - bend*1.02).r, texture(BG, at - bend).g, texture(BG, at - bend*.98).b);
  c = mix(c, c*vec3(1.02,.985,.98) + .02, .8);
  vec3 sky = mix(vec3(1.,.78,.68), vec3(1.,.95,.90), smoothstep(-.2, 1., M.y));
  c = mix(c, sky, pow(rim, 3.)*.78 + .03 + .16*smoothstep(.15, 1., q.y)*smoothstep(1., .6, rim));
  c *= 1. - .16*smoothstep(-.35, -1., q.y)*(1. - rim);
  c = mix(c, TINT, pow(rim, 2.4)*HOT*.55);
  float win = streak(q, .70, .105, 2.25, .50, .10) + .85*streak(q, .705, .10, 1.50, .11, .05);   // window light, top left
  c = mix(c, vec3(1.,.985,.96), clamp(win, 0., 1.)*.88);
  c = mix(c, vec3(1.,.93,.88), streak(q, .86, .05, -.72, .42, .25)*.55);
  C = vec4(c, 1.);
}`;
  const FLAT_F = HEAD + `void main(){}`;

  let prog, vao, buf, shadow, ripTex, bgTex;
  const SM = 2048;
  const program = (vs, fs) => { const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s)); gl.attachShader(p, s); }
    gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(p));
    const u = {}; for (let i = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i--;) { const n = gl.getActiveUniform(p, i).name; u[n] = gl.getUniformLocation(p, n); } return { p, u }; };
  const build = () => { // everything the GPU holds; run again if the phone takes the context away
    prog = { main: program(VERT, FRAG), cast: program(VERT, FLAT_F), water: program(WATER_V, WATER_F), dome: program(DOME_V, DOME_F) };
    vao = {}; buf = {};
    for (const [name, g] of Object.entries(SHAPES)) {
      const v = gl.createVertexArray(); gl.bindVertexArray(v);
      [[g.p, 3], [g.n, 3], [g.m, 2]].forEach(([d, n], i) => { gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(d), gl.STATIC_DRAW); gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, 0, 0); });
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(g.i), gl.STATIC_DRAW);
      const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b);
      if (name !== 'dome') for (let i = 0; i < 6; i++) { gl.enableVertexAttribArray(3 + i); gl.vertexAttribPointer(3 + i, 4, gl.FLOAT, false, 96, i * 16); gl.vertexAttribDivisor(3 + i, 1); }
      vao[name] = v; buf[name] = b; g.count = g.i.length;
    }
    gl.bindVertexArray(null); vao.none = gl.createVertexArray();
    const tex = (filter, wrap = gl.CLAMP_TO_EDGE) => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, filter], [gl.TEXTURE_MAG_FILTER, filter], [gl.TEXTURE_WRAP_S, wrap], [gl.TEXTURE_WRAP_T, wrap]]) gl.texParameteri(gl.TEXTURE_2D, k, v); return t; };
    shadow = { t: tex(gl.LINEAR), f: gl.createFramebuffer() };
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, SM, SM); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    gl.bindFramebuffer(gl.FRAMEBUFFER, shadow.f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, shadow.t, 0); gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    ripTex = tex(gl.LINEAR); bgTex = tex(gl.LINEAR); gl.enable(gl.DEPTH_TEST); bgSize = 0; ripSize = '';
  };
  let bgSize = 0, ripSize = '';

  /* ---- layout: the ring takes the shape of the screen, tall on a phone and wide on a desk ---- */
  let W = 1, H = 1, dpr = 1, sharp = 2, pads = [], banks = [], flowers = [], view = null, span = [-8, 8], reach = [5, 6];
  const mul = (a, b) => { const r = new Float32Array(16); for (let c = 0; c < 4; c++) for (let i = 0; i < 4; i++) r[c * 4 + i] = a[i] * b[c * 4] + a[4 + i] * b[c * 4 + 1] + a[8 + i] * b[c * 4 + 2] + a[12 + i] * b[c * 4 + 3]; return r; };
  const unit = v => { const l = hypot(...v); return v.map(x => x / l); }, cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const frameOf = (eye, z, x) => { const y = cross(z, x); return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1]); };
  const SUN = unit([-.52, 1, -.3]);

  const arrange = aspect => {
    const n = 2.3, N = 1440, curve = i => { const t = i / N * TAU, s = sin(t), c = cos(t); return [sign(s) * abs(s) ** (2 / n), -sign(c) * abs(c) ** (2 / n)]; };
    const k = clamp(aspect * .97, .5, 1.75), length = (a, b) => { let L = 0, q = curve(0); const cum = [0]; for (let i = 1; i <= N; i++) { const p = curve(i); L += hypot((p[0] - q[0]) * a, (p[1] - q[1]) * b); cum.push(L); q = p; } return cum; };
    let a = 4.6, b = 4.6; k < 1 ? b = min(7.5, a / k) : a = min(7.8, b * k); const grow = max(1, PADS * 1.43 / length(a, b)[N]); a *= grow; b *= grow; const cum = length(a, b); // never let the pads touch
    reach = [a + .3, b + .5];
    const walk = f => { const want = (f % 1) * cum[N]; let lo = 0, hi = N; while (hi - lo > 1) { const m = lo + hi >> 1; cum[m] <= want ? lo = m : hi = m; } const t = (want - cum[lo]) / (cum[hi] - cum[lo] || 1), p = curve(lo), q = curve(hi); return [mix(p[0], q[0], t) * a, mix(p[1], q[1], t) * b]; };
    const old = pads; pads = [...Array(PADS)].map((_, i) => { const [x, z] = walk(5 / 8 + i / PADS); return { x, z, y: 0, gx: 0, gz: 0, yaw: old[i] ? old[i].yaw : Math.random() * TAU, tone: old[i] ? old[i].tone : .86 + Math.random() * .3 }; });
    banks = [[-1, 1], [-1, -1], [1, -1], [1, 1]].map(([sx, sz]) => { let x = sx * (a + PAD - BANK + .16), z = sz * (b + PAD - BANK + .16); const tall = k < 1.02, clear = (x, z) => pads.every(p => hypot(p.x - x, p.z - z) > PAD + BANK + .1);
      if (tall) { z = sz * (b + 3); while (clear(x, z - sz * .03)) z -= sz * .03; } else { x = sx * (a + 3); while (clear(x - sx * .03, z)) x -= sx * .03; } return { x, z }; });
    const rx = 3.02 + clamp((a - b) * .3, 0, .6), rz = 3.05 + clamp((b - a) * .25, 0, .6);
    flowers = [0, 1, 2, 3].map(s => [0, 1, 2].map(i => { const t = (225 + 90 * s - 15 + 30 * i) / 360 * TAU; return { x: rx * sin(t), z: -rz * cos(t) }; }));
  };
  const EYE = [0, DIST * sin(EL), DIST * cos(EL)], BACK = [0, sin(EL), cos(EL)], RIGHT = [1, 0, 0], UP = [0, cos(EL), -sin(EL)];
  const frameView = inset => { // scale and slide the picture so the board fills the space the controls leave free
    const q = []; for (const b of banks) q.push([b.x - BANK * 1.06, .1, b.z], [b.x + BANK * 1.06, .1, b.z], [b.x, .5, b.z - BANK], [b.x, 0, b.z + BANK * 1.05]); for (const p of pads) q.push([p.x - PAD, 0, p.z], [p.x + PAD, 0, p.z], [p.x, .5, p.z - PAD], [p.x, 0, p.z + PAD]);
    let x0 = 9, x1 = -9, y0 = 9, y1 = -9; for (const p of q) { const d = p.map((v, i) => v - EYE[i]), z = -dot(BACK, d), x = d[0] / z, y = dot(UP, d) / z; x0 = min(x0, x); x1 = max(x1, x); y0 = min(y0, y); y1 = max(y1, y); }
    const w = max(80, W - inset.l - inset.r), h = max(80, H - inset.t - inset.b), f = min(w / (x1 - x0), h / (y1 - y0), 1500);
    const sx = 2 * f / W, sy = 2 * f / H, ox = 2 * (inset.l + w / 2) / W - 1 - sx * (x0 + x1) / 2, oy = 1 - 2 * (inset.t + h / 2) / H - sy * (y0 + y1) / 2, N = 8, F = 90;
    const P = new Float32Array([sx, 0, 0, 0, 0, sy, 0, 0, -ox, -oy, (F + N) / (N - F), -1, 0, 0, 2 * F * N / (N - F), 0]);
    view = { VP: mul(P, frameOf(EYE, BACK, RIGHT)), sx, sy, ox, oy };
    const X = unit(cross([0, 0, -1], SUN)), Y = cross(SUN, X); let ex = 0, ey = 0; for (const p of q) { ex = max(ex, abs(dot(X, p))); ey = max(ey, abs(dot(Y, p))); } ex += 1; ey += 1;
    view.LVP = mul(new Float32Array([1 / ex, 0, 0, 0, 0, 1 / ey, 0, 0, 0, 0, -1 / 14, 0, 0, 0, 0, 1]), frameOf([0, 0, 0], SUN, X));
    const tl = ground(0, 0), br = ground(W, H), tr = ground(W, 0), bl = ground(0, H); span = [tl[1], br[1]];
    pond(max(abs(tl[0]), abs(tr[0]), abs(bl[0]), abs(br[0])) + .6, max(abs(tl[1]), abs(br[1])) + .6);
  };
  const screen = (x, y, z) => { const m = view.VP, w = m[3] * x + m[7] * y + m[11] * z + m[15]; return [(m[0] * x + m[4] * y + m[8] * z + m[12]) / w * W / 2 + W / 2, H / 2 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / w * H / 2, view.sx * W / 2 / w]; };
  const ground = (sx, sy) => { const x = (sx / W * 2 - 1 - view.ox) / view.sx, y = (1 - sy / H * 2 - view.oy) / view.sy, d = [x, UP[1] * y - BACK[1], UP[2] * y - BACK[2]], t = -EYE[1] / min(-.05, d[1]); return [d[0] * t, EYE[2] + d[2] * t]; };
  const resize = (inset, keep) => { W = cv.clientWidth || innerWidth; H = cv.clientHeight || innerHeight; dpr = min(devicePixelRatio || 1, sharp); const w = Math.round(W * dpr), h = Math.round(H * dpr); if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    if (!keep) arrange((W - inset.l - inset.r) / max(200, H - inset.t - inset.b) * sin(EL)); frameView(inset); };

  /* ---- water: a grid of heights that passes waves along ---- */
  const CELL = .13; let GW = 0, GH = 0, DX = 1, DZ = 1, h0, h1, slope;
  const pond = (x, z) => { const w = Math.ceil(2 * min(x, 17) / CELL), h = Math.ceil(2 * min(z, 15) / CELL); if (w === GW && h === GH) return; GW = w; GH = h; DX = w * CELL / 2; DZ = h * CELL / 2; h0 = new Float32Array(w * h); h1 = new Float32Array(w * h); slope = new Float32Array(w * h * 2); };
  const drip = (x, z, amp, rad, hole = 0) => { // hole: a ring of that radius instead of a dot
    const cx = (x + DX) / CELL, cz = (z + DZ) / CELL, r = rad / CELL, k = hole / CELL, R = Math.ceil(r + k);
    for (let j = max(1, cz - R | 0); j <= min(GH - 2, cz + R); j++) for (let i = max(1, cx - R | 0); i <= min(GW - 2, cx + R); i++) { const d = abs(hypot(i - cx, j - cz) - k) / r; if (d < 1) h1[j * GW + i] += amp * (.5 + .5 * cos(Math.PI * d)); } };
  const ripple = () => { const w = GW; for (let j = 1; j < GH - 1; j++) for (let i = j * w + 1, e = i + w - 2; i < e; i++) h0[i] = (2 * h1[i] - h0[i] + .2 * (h1[i - 1] + h1[i + 1] + h1[i - w] + h1[i + w] - 4 * h1[i])) * .9925; [h0, h1] = [h1, h0]; };
  const lap = () => { const w = GW, k = 1 / (2 * CELL); for (let j = 1; j < GH - 1; j++) for (let i = j * w + 1, e = i + w - 2; i < e; i++) { slope[i * 2] = (h1[i + 1] - h1[i - 1]) * k; slope[i * 2 + 1] = (h1[i + w] - h1[i - w]) * k; } };
  const level = (x, z) => { const i = clamp((x + DX) / CELL | 0, 1, GW - 2) + GW * clamp((z + DZ) / CELL | 0, 1, GH - 2); return [h1[i], slope[i * 2], slope[i * 2 + 1]]; };

  /* ---- the die: a real rigid body in a round dome. We throw it until one throw lands on the number the rules drew ---- */
  const TOP = [[2, 5], [1, 6], [3, 4]]; // value on the + and - side of each axis, as painted in the shader
  const spinOf = ([x, y, z, w]) => [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)];
  const hand = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
  const topOf = q => { const m = spinOf(q); let ax = 0; for (let i = 1; i < 3; i++) if (abs(m[3 + i]) > abs(m[3 + ax])) ax = i; return { ax, up: m[3 + ax], value: TOP[ax][m[3 + ax] > 0 ? 0 : 1] }; };
  const toss = (p0, q0) => {
    const R = Math.random, dt = 1 / 240, rc = .12, e = HALF - rc, wall = DOME - .1, iI = 1.5 / (HALF * HALF), p = [...p0], a = R() * TAU, push = 1 + R() * 2.4, v = [cos(a) * push - p[0] * 1.6, 9.6 + R() * 2.6, sin(a) * push - p[2] * 1.6];
    let q = [...q0]; const ax = unit([R() - .5, R() - .5, R() - .5]), s = 13 + R() * 12, w = ax.map(k => k * s), out = [], hits = []; let calm = 0, lastHit = -1;
    for (let step = 0; step < 340; step++) {
      const t = step * dt; v[1] -= 34 * dt; for (let i = 0; i < 3; i++) p[i] += v[i] * dt;
      const dq = hand([w[0], w[1], w[2], 0], q); q = q.map((k, i) => k + dq[i] * .5 * dt); const l = hypot(...q); q = q.map(k => k / l);
      const m = spinOf(q); let hard = 0, floorHit = false;
      for (let c = 0; c < 8; c++) {
        const x = c & 1 ? e : -e, y = c & 2 ? e : -e, z = c & 4 ? e : -e, r = [m[0] * x + m[1] * y + m[2] * z, m[3] * x + m[4] * y + m[5] * z, m[6] * x + m[7] * y + m[8] * z];
        for (let k = 0; k < 2; k++) {
          let n, depth; if (k === 0) { depth = FLOOR + rc - p[1] - r[1]; n = [0, 1, 0]; } else { const d = [p[0] + r[0], p[1] + r[1] - FLOOR, p[2] + r[2]], L = hypot(...d); depth = L + rc - wall; n = d.map(g => -g / L); }
          if (depth <= 0) continue;
          const at = r.map((g, i) => g - n[i] * rc), wx = cross(w, at), u = v.map((g, i) => g + wx[i]), un = dot(u, n);
          if (un < 0) {
            const rn = cross(at, n), j = -(1 + (un < -.9 ? (k ? .5 : .36) : 0)) * un / (1 + iI * dot(rn, rn)); for (let i = 0; i < 3; i++) { v[i] += n[i] * j; w[i] += rn[i] * iI * j; }
            const ut = u.map((g, i) => g - n[i] * un), lt = hypot(...ut); if (lt > 1e-5) { const T = ut.map(g => g / lt), rt = cross(at, T), jt = min(lt / (1 + iI * dot(rt, rt)), .32 * j); for (let i = 0; i < 3; i++) { v[i] -= T[i] * jt; w[i] -= rt[i] * iI * jt; } }
            if (j > hard) { hard = j; floorHit = !k; }
          }
          for (let i = 0; i < 3; i++) p[i] += n[i] * depth * .35;
        }
      }
      if (hard > .35 && t - lastHit > .016) { hits.push({ t, power: hard / 6, floor: floorHit }); lastHit = t; }
      const drag = 1 - (t > .4 ? 3.4 : .5) * dt; for (let i = 0; i < 3; i++) { w[i] *= drag; if (i !== 1) v[i] *= drag; }
      if (step % 2 === 0) out.push([...p, ...q]);
      if (t > .45 && dot(v, v) < .05 && dot(w, w) < .5 && abs(topOf(q).up) > .9992) { if (++calm > 5) return { out, hits, time: t, ...topOf(q), p, q }; } else calm = 0;
    }
    return null;
  };
  const tumble = want => {
    let best = null; const began = performance.now(); for (let i = 0; i < 900 && !(best && performance.now() - began > 10); i++) { const r = toss(die.p, die.q); if (!r || r.value !== want) continue; if (hypot(r.p[0], r.p[2]) < .8 && r.time > .68 && r.time < 1.2) { best = r; break; } best = best || r; }
    if (!best) return null;
    const m = spinOf(best.q), up = [0, 3, 6].map(i => m[i + best.ax] * sign(best.up)), axis = cross(up, [0, 1, 0]), flat = unit([...axis, 1 + up[1]]), q = hand(flat, best.q), p = [best.p[0], FLOOR + HALF, best.p[2]], n = best.out.length;
    for (let i = max(0, n - 14); i < n; i++) { const t = (i - (n - 14) + 1) / 14, f = best.out[i]; for (let k = 0; k < 3; k++) f[k] = mix(f[k], p[k], t); let s = 0; for (let k = 0; k < 4; k++) s += f[3 + k] * q[k]; for (let k = 0; k < 4; k++) f[3 + k] = mix(f[3 + k] * sign(s || 1), q[k], t); }
    return best;
  };
  const die = { p: [.1, FLOOR + HALF, .1], q: unit([0, .22, 0, 1]) };
  const showFace = n => { const h = Math.SQRT1_2, turn = { 1: [0, 0, 0, 1], 6: [1, 0, 0, 0], 2: [0, 0, h, h], 5: [0, 0, -h, h], 3: [-h, 0, 0, h], 4: [h, 0, 0, h] }[n]; if (turn) { die.q = unit(hand([0, .19, 0, .98], turn)); die.p = [.1, FLOOR + HALF, .1]; } };
  const setDie = (run, t) => { const n = run.out.length - 1, x = clamp(t * 120, 0, n), i = min(n - 1, x | 0), a = run.out[i], b = run.out[i + 1], k = x - i; let s = 0; for (let j = 3; j < 7; j++) s += a[j] * b[j]; die.p = [0, 1, 2].map(j => mix(a[j], b[j], k)); die.q = unit([3, 4, 5, 6].map(j => mix(a[j] * sign(s || 1), b[j], k))); };

  /* ---- what is on the pond right now ---- */
  const S = {
    frogs: SKIN.map((_, seat) => [...Array(FROGS)].map((_, i) => ({ seat, i, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, sq: 0, sv: 0, leap: 0, pad: -1, ready: false, scared: false, shut: 0, next: 1 + Math.random() * 5, off: Math.random() * 9 }))),
    live: [true, true, true, true], open: SKIN.map(() => [0, 0, 0]), fly: { x: 0, y: 0, z: 0, yaw: .6, pad: -1, air: 0, show: true },
    dome: { x: 0, v: 0, to: 0, hot: 0 }, turn: -1, glow: [...IVORY], aims: [], trail: [], bits: [], time: 0, calm: false };
  const spot = (seat, place, i) => { // where a frog sits, and which way it looks
    if (place < 0) { const b = banks[seat], t = Math.atan2(-b.x, -b.z), a = t + (i - 1) * 2.1; return { x: b.x + sin(a) * .5, y: .1, z: b.z + cos(a) * .5, pad: -1, yaw: t * .75 }; }
    if (place >= PADS) { const f = flowers[seat][place - PADS]; return { x: f.x, y: .2, z: f.z, pad: -1, yaw: clamp(-f.x * .16, -.5, .5) }; }
    const n = Rules.padOf(seat, place), p = pads[n], q = place === PADS - 1 ? flowers[seat][0] : pads[(n + 1) % PADS]; return { x: p.x, y: .11, z: p.z, pad: n, yaw: Math.atan2(q.x - p.x, q.z - p.z) }; };
  const burst = (x, y, z, color, count, type) => { for (let i = 0; i < count; i++) { const a = Math.random() * TAU, r = type === 'drop' ? 1.2 + Math.random() * 2.6 : .6 + Math.random() * 1.9; S.bits.push({ type, color, x, y, z, vx: cos(a) * r, vy: type === 'drop' ? 2.6 + Math.random() * 5.6 : 3 + Math.random() * 3, vz: sin(a) * r, s: type === 'drop' ? .025 + Math.random() ** 2 * .085 : .7 + Math.random() * .5, a: Math.random() * TAU, b: Math.random() * TAU, w: 2 + Math.random() * 5, age: 0 }); } };

  // Three koi wander the pond and bolt when the dome pops.
  const koi = [0, 2.1, 4.4].map((o, i) => ({ t: o * 9, o, rate: [.115, .092, .104][i], beat: o, x: 0, z: 0, yaw: 0 })), school = new Float32Array(12); let fright = 0;
  const swim = dt => { fright = max(0, fright - dt * 1.5); koi.forEach((k, i) => { const go = dt * (1 + fright * 5), [X, Z] = reach; k.t += go; k.beat -= go * 5.2;
      const at = t => [X * sin(t * k.rate + k.o), Z * sin(t * k.rate * .73 + k.o * 1.7)], a = at(k.t), b = at(k.t + .05); school.set([a[0], a[1], Math.atan2(b[0] - a[0], b[1] - a[1]), k.beat], i * 4); }); };

  let owed = 0;
  const step = dt => {
    S.time += dt; if (!S.calm || !school[0]) swim(dt); owed = min(owed + dt * 120, 6); while (owed >= 1) { ripple(); owed--; } lap();
    const d = S.dome; for (let i = 0; i < 4; i++) { const h = dt / 4; d.v += ((d.to - d.x) * (d.to ? 1500 : 900) - d.v * (d.to ? 62 : 17)) * h; d.x += d.v * h; }
    d.hot += ((S.turn >= 0 && d.ask ? 1 : 0) - d.hot) * min(1, dt * 8);
    const want = S.turn < 0 ? IVORY : SKIN[S.turn].body; for (let i = 0; i < 3; i++) S.glow[i] += (want[i] - S.glow[i]) * min(1, dt * 9);
    for (const p of pads) { const [h, gx, gz] = level(p.x, p.z); p.y += (h * .55 - p.y) * min(1, dt * 26); p.gx += (gx * .5 - p.gx) * min(1, dt * 20); p.gz += (gz * .5 - p.gz) * min(1, dt * 20); }
    for (const f of S.frogs.flat()) { const n = 3; for (let i = 0; i < n; i++) { f.sv += (-f.sq * 520 - f.sv * 17) * dt / n; f.sq += f.sv * dt / n; } f.sq = clamp(f.sq, -.4, .5); f.next -= dt; f.shut = f.next < .11 ? 1 : 0; if (f.next < 0) f.next = 1.6 + Math.random() * 5; }
    S.bits = S.bits.filter(b => { b.age += dt; b.vy -= (b.type === 'drop' ? 17 : 5) * dt; if (b.type === 'petal') { const k = 1 - 1.9 * dt; b.vx *= k; b.vz *= k; b.vy = max(b.vy, -1.1); b.a += b.w * dt; b.b += b.w * .7 * dt; } b.x += b.vx * dt; b.y += b.vy * dt; b.z += b.vz * dt; if (b.y < 0) { if (b.type === 'drop') { drip(b.x, b.z, -.035, .3); return false; } b.y = .02; b.vx = b.vy = b.vz = b.w = 0; return b.age < 3.4; } return true; });
  };

  /* ---- drawing ---- */
  const box = Object.fromEntries(Object.keys(SHAPES).map(k => [k, []]));
  const pose = (x, y, z, yaw = 0, pitch = 0, roll = 0, sx = 1, sy = sx, sz = sx) => { const c = cos(yaw), s = sin(yaw), d = cos(pitch), t = sin(pitch), e = cos(roll), u = sin(roll);
    return [(c * e + s * t * u) * sx, (s * t * e - c * u) * sy, s * d * sz, x, d * u * sx, d * e * sy, -t * sz, y, (c * t * u - s * e) * sx, (s * u + c * t * e) * sy, c * d * sz, z]; };
  const put = (name, m, a, kind, b = a, p = 0, e = 0, f = 0) => box[name].push(...m, a[0], a[1], a[2], kind, b[0], b[1], b[2], p, e, f, 0, 0);
  const tint = (c, k) => [c[0] * k, c[1] * k, c[2] * k];
  const gather = () => {
    for (const k in box) box[k].length = 0;
    const T = S.time, d = S.dome, DIM = hex('#6d8f79');
    pads.forEach((p, i) => { const home = i % (PADS / 4) ? -1 : i / (PADS / 4), c = cos(p.yaw), s = sin(p.yaw), lit = home >= 0 && S.live[home]; put('pad', pose(p.x, .05 + p.y, p.z, p.yaw, p.gz * c + p.gx * s, p.gz * s - p.gx * c, PAD), tint(GREEN, p.tone), K.PAD, lit ? SKIN[home].body : GREEN, lit ? 1 : 0); });
    banks.forEach((b, s) => { const [h, gx, gz] = level(b.x, b.z), now = S.turn === s, k = now && !S.calm ? 1 + .012 * sin(T * 5) : 1; put('tray', pose(b.x, .04 + h * .2, b.z, s * 1.3, gz * .15, -gx * .15, BANK * k), S.live[s] ? LEAF : tint(LEAF, .8), K.TRAY, S.live[s] ? SKIN[s].body : DIM); });
    flowers.forEach((row, s) => row.forEach((f, i) => { const open = S.open[s][i], bob = level(f.x, f.z)[0] * .4; put('lotus', pose(f.x, .05 + bob, f.z, i * .5 + s, 0, 0, 1 + .12 * open), S.live[s] ? SKIN[s].body : IVORY, K.LOTUS, GOLD, S.live[s] ? .92 : .2, .42 + .58 * open + .02 * sin(T * 1.3 + i + s)); }));
    flowers.forEach((row, s) => { // a trail of petals shows where each colour leaves the ring for its flowers
      if (!S.live[s]) return; const p = pads[Rules.padOf(s, PADS - 1)], dx = row[0].x - p.x, dz = row[0].z - p.z, L = hypot(dx, dz), a = PAD + .3, b = L - .8, n = max(2, Math.round((b - a) / .5) + 1), yaw = Math.atan2(dx, dz);
      for (let i = 0; i < n; i++) { const t = (mix(a, b, i / (n - 1)) - .2) / L, x = p.x + dx * t, z = p.z + dz * t; put('petal', pose(x, .06 + level(x, z)[0] * .5, z, yaw, -.12, 0, .92, .92, .84), SKIN[s].body, K.PETAL, SKIN[s].body, 1); }
    });
    put('tray', pose(0, .06, 0, .3, 0, 0, DOME + .42), LEAF, K.TRAY, WINE);
    put('collar', pose(0, .16, 0, 0, 0, 0, DOME + .06, DOME * 1.5, DOME + .06), S.glow, K.DROP);
    { const m = spinOf(die.q), dip = -.07 * d.x; put('die', [m[0] * HALF, m[1] * HALF, m[2] * HALF, die.p[0], m[3] * HALF, m[4] * HALF, m[5] * HALF, die.p[1] + dip, m[6] * HALF, m[7] * HALF, m[8] * HALF, die.p[2]], IVORY, K.DIE, WINE); }
    for (const f of S.frogs.flat()) if (S.live[f.seat]) {
      const k = SKIN[f.seat], up = f.ready && !S.calm ? abs(sin(T * 5.2 + f.i * .9)) * .2 : 0, shake = f.scared && !S.calm ? sin(T * 46 + f.i) * .025 : 0, breath = S.calm ? 0 : sin(T * 2.3 + f.off) * .014, sq = f.sq, wide = FROG * (1 + sq * .4);
      put(f.leap ? 'leap' : 'sit', pose(f.x + shake, f.y + up + (f.pad >= 0 ? pads[f.pad].y : 0), f.z, f.yaw, f.pitch, f.roll, wide, FROG * (1 - sq + breath), wide), k.body, K.FROG, k.mark, f.seat, f.shut);
    }
    if (S.fly.show) { const f = S.fly, rest = f.air ? 0 : max(0, sin(T * .9) - .75) * 1.6; put('fly', pose(f.x, f.y + (f.pad >= 0 ? pads[f.pad].y + .1 : 0), f.z, f.yaw, f.air * -.25, 0, 1.06), CYAN, K.FLY, IVORY, 0, .1 + f.air * .1, f.air * .75 + rest * .35); }
    for (const a of S.trail) put('drop', pose(a.x, .15 + (a.pad >= 0 ? pads[a.pad].y : .28), a.z, 0, 0, 0, .1, .03, .1), IVORY, K.GLOW);
    for (const a of S.aims) { const k = S.calm ? 1 : 1 + .05 * sin(T * 6); put('hoop', pose(a.x, .15 + (a.pad >= 0 ? pads[a.pad].y : 0), a.z, 0, 0, 0, (a.r || PAD) * 1.06 * k, .7, (a.r || PAD) * 1.06 * k), a.color || IVORY, K.GLOW); }
    for (const b of S.bits) b.type === 'drop' ? put('drop', pose(b.x, b.y, b.z, 0, 0, 0, b.s, b.s * (1.1 + .05 * abs(b.vy)), b.s), b.color, K.DROP, b.color, 1) : put('petal', pose(b.x, b.y, b.z, b.a, b.b, 0, b.s * min(1, (3.4 - b.age) * 3)), b.color, K.PETAL);
  };
  const upload = () => { for (const k in box) if (box[k].length) { gl.bindBuffer(gl.ARRAY_BUFFER, buf[k]); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(box[k]), gl.DYNAMIC_DRAW); } };
  const all = skip => { for (const k in box) if (box[k].length && k !== skip) { gl.bindVertexArray(vao[k]); gl.drawElementsInstanced(gl.TRIANGLES, SHAPES[k].count, gl.UNSIGNED_INT, 0, box[k].length / 24); } };
  const use = (g, vp, eye) => { gl.useProgram(g.p); gl.uniformMatrix4fv(g.u.VP, false, vp); if (g.u.LVP) gl.uniformMatrix4fv(g.u.LVP, false, view.LVP); if (g.u.EYE) gl.uniform3fv(g.u.EYE, eye); if (g.u.SUN) gl.uniform3fv(g.u.SUN, SUN); if (g.u.T) gl.uniform1f(g.u.T, S.time % 600); if (g.u.SM) gl.uniform1i(g.u.SM, 0); };
  const casts = () => { gl.bindFramebuffer(gl.FRAMEBUFFER, shadow.f); gl.viewport(0, 0, SM, SM); gl.clear(gl.DEPTH_BUFFER_BIT); use(prog.cast, view.LVP, EYE); all('hoop'); gl.bindFramebuffer(gl.FRAMEBUFFER, null); };
  const draw = () => {
    if (!view || gl.isContextLost()) return;
    gather(); upload(); casts();
    gl.viewport(0, 0, cv.width, cv.height); gl.clear(gl.DEPTH_BUFFER_BIT | gl.COLOR_BUFFER_BIT);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, shadow.t);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, ripTex);
    if (ripSize !== GW + 'x' + GH) { ripSize = GW + 'x' + GH; gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG16F, GW, GH, 0, gl.RG, gl.FLOAT, slope); } else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, GW, GH, gl.RG, gl.FLOAT, slope);
    use(prog.water, view.VP, EYE); gl.uniform1i(prog.water.u.RIP, 1); gl.uniform2f(prog.water.u.DOM, DX, DZ); gl.uniform2f(prog.water.u.SPAN, ...span); gl.uniform1f(prog.water.u.SWELL, S.calm ? 0 : 1); gl.uniform4fv(prog.water.u['KOI[0]'], school);
    gl.depthMask(false); gl.bindVertexArray(vao.none); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); gl.depthMask(true); // water first: a tilting pad never sinks into it
    use(prog.main, view.VP, EYE); all();
    // the dome: copy what is behind it, then draw the plastic with that picture bent inside
    const [cx, cy, u] = screen(0, .8, 0), half = Math.ceil(DOME * 1.24 * u * dpr), size = half * 2, bx = Math.round(cx * dpr) - half, by = cv.height - Math.round(cy * dpr) - half;
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, bgTex); if (bgSize !== size) { bgSize = size; gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, size, size, 0, gl.RGB, gl.UNSIGNED_BYTE, null); }
    gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, bx, by, size, size);
    const d = S.dome, g = prog.dome; use(g, view.VP, EYE); gl.uniform1i(g.u.BG, 1); gl.uniform4f(g.u.BOX, bx, by, size, size); gl.uniform3fv(g.u.RIGHT, RIGHT); gl.uniform3fv(g.u.UP, UP); gl.uniform3fv(g.u.TINT, S.glow.map(v => v ** (1 / 2.2))); gl.uniform1f(g.u.HOT, d.hot * (S.calm ? 1 : .75 + .25 * sin(S.time * 5)));
    gl.uniform4f(g.u.FORM, DOME * (1 + .04 * d.x), DOME * (1 - .37 * d.x), FLOOR - .03 * d.x, 0);
    gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK); gl.bindVertexArray(vao.dome); gl.drawElements(gl.TRIANGLES, SHAPES.dome.count, gl.UNSIGNED_INT, 0); gl.disable(gl.CULL_FACE); gl.bindVertexArray(null);
  };
  const portraits = size => SKIN.map((k, s) => { // each seat's picture is its own frog, drawn once at start
    cv.width = cv.height = size; for (const n in box) box[n].length = 0;
    put('sit', pose(0, -.02, 0, -.32, 0, 0, 1), k.body, K.FROG, k.mark, s); put('pad', pose(0, -.03, 0, 2.4, 0, 0, .0001), GREEN, K.PAD); upload();
    const keep = view, back = unit([0, .62, 1]), eye = back.map(v => v * 6), f = 8.3, P = new Float32Array([f, 0, 0, 0, 0, f, 0, 0, 0, 0, -1.6, -1, 0, 0, -10, 0]); // a long lens on a single frog
    view = { VP: mul(P, frameOf([eye[0], eye[1] + .25, eye[2]], back, RIGHT)), LVP: view.LVP }; casts();
    gl.viewport(0, 0, size, size); gl.clearColor(0x17 / 255, 0x57 / 255, 0x3f / 255, 1); gl.clear(gl.DEPTH_BUFFER_BIT | gl.COLOR_BUFFER_BIT); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, shadow.t); use(prog.main, view.VP, eye); all('pad'); view = keep;
    const c = document.createElement('canvas'); c.width = c.height = size; c.getContext('2d').drawImage(cv, 0, 0); return c.toDataURL(); });

  build();
  cv.addEventListener('webglcontextlost', e => e.preventDefault());
  cv.addEventListener('webglcontextrestored', build);
  return { startle: () => { fright = 1; }, get sharp() { return min(sharp, devicePixelRatio || 1); }, set sharp(v) { sharp = v; }, S, SKIN, IVORY, PAD, DOME, step, draw, resize, frameView, screen, ground, drip, burst, spot, tumble, setDie, showFace, topOf, die, portraits, get pads() { return pads; }, get banks() { return banks; }, get flowers() { return flowers; }, tint };
})();

/* GAME
   Turns, touch, and the choreography between the rules and the scene. */
const Game = (() => {
  const $ = id => document.getElementById(id), NAMES = ['Strawberry', 'Golden', 'Azure', 'Mint'], KINDS = ['person', 'bot', ''], WORD = { person: 'Person', bot: 'Bot', '': 'Out' };
  const WORDS = ['', 'one', 'two', 'three'];
  if (!Scene) { document.body.className = ''; $('setup').innerHTML = '<p style="font-weight:700">This browser can\'t draw the pond. Plip needs WebGL 2, which current versions of Safari, Chrome and Firefox have.</p>'; $('help').onclick = () => $('rules').showModal(); $('close').onclick = () => $('rules').close(); return null; }
  const { S } = Scene, { PADS, FROGS } = Rules, SAVE = 'plip.v1';
  S.calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

  let G = null, seats = ['person', 'bot', 'bot', 'bot'], run = 0, held = false, waiting = null, rolling = false, keys = false, faces = [];
  const me = () => { const p = G.seats.flatMap((k, i) => k === 'person' ? [i] : []); return p.length === 1 ? p[0] : -1; };
  const who = s => s === me() ? 'You' : NAMES[s], whom = s => s === me() ? 'you' : NAMES[s];

  /* ---- a clock everything moves to, so holding the screen can speed it all up ---- */
  const tweens = new Set();
  const tween = (len, fn = () => {}) => new Promise(done => tweens.add({ t: 0, len, fn, done }));
  const step = dt => {
    if (held && G && G.phase !== 'over' && G.seats[G.turn] === 'bot') dt *= 3.2;
    for (const k of [...tweens]) { k.t += dt; const u = Math.min(1, k.t / k.len); k.fn(u); if (u === 1) { tweens.delete(k); k.done(); } }
    for (let left = dt; left > 1e-6; left -= 1 / 60) Scene.step(Math.min(left, 1 / 60));
  };
  const ease = u => u * u * (3 - 2 * u), mix = (a, b, t) => a + (b - a) * t;
  const near = (a, b) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)); // turn the short way round
  const nudge = (() => { // iPhones have no vibrate(), but flipping a native switch taps back on the ones that support it
    if (navigator.vibrate || !/iP(hone|ad|od)/.test(navigator.userAgent)) return null; const l = document.createElement('label'), i = document.createElement('input');
    i.type = 'checkbox'; i.setAttribute('switch', ''); i.tabIndex = -1; l.append(i); l.setAttribute('aria-hidden', 'true'); l.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none'; document.body.append(l); return l; })();
  const buzz = ms => { try { navigator.vibrate ? navigator.vibrate(ms) : nudge && nudge.click(); } catch {} };

  /* ---- the dome ---- */
  const press = () => { S.dome.to = 1; Sound.press(); buzz(8); };
  const release = () => { S.dome.to = 0; Sound.pop(); buzz(22); Scene.drip(0, 0, .16, .5, Scene.DOME + .5); Scene.startle(); };
  const roll = async throwIt => {
    rolling = true;
    if (S.calm) { Scene.setDie(throwIt, 9); await tween(.25); rolling = false; return; }
    let h = 0;
    await tween(throwIt.time, u => { const t = u * throwIt.time; Scene.setDie(throwIt, t); while (h < throwIt.hits.length && throwIt.hits[h].t <= t) { const k = throwIt.hits[h++]; Sound.hit(k.power, k.floor); if (k.power > .5) buzz(5); } });
    rolling = false;
  };
  const showNumber = n => { const [x, y] = Scene.screen(0, 2.3, 0), e = $('num'); e.textContent = n; e.style.left = x + 'px'; e.style.top = y + 'px'; e.classList.remove('go'); void e.offsetWidth; e.classList.add('go'); };

  /* ---- frogs in motion ---- */
  const still = () => !tweens.size || waiting || pickAgain;
  const land = (f, to) => { Object.assign(f, { x: to.x, y: to.y, z: to.z, pad: to.pad, leap: 0, pitch: 0, roll: 0 }); f.sv += 6.5; };
  const hop = async (f, to, { up = .8, len = .17, note = 0, over = false } = {}) => {
    const a = { x: f.x, y: f.y + (f.pad >= 0 ? Scene.pads[f.pad].y : 0), z: f.z }, dx = to.x - a.x, dz = to.z - a.z, y0 = f.yaw, y1 = near(y0, Math.atan2(dx, dz));
    if (S.calm) { await tween(.14, u => { f.x = mix(a.x, to.x, u); f.z = mix(a.z, to.z, u); f.yaw = mix(y0, y1, u); f.pad = -1; }); land(f, to); f.sv = 0; Sound.hop(note); return; }
    f.sv += 3; await tween(.045, u => { f.yaw = mix(y0, y1, u); });
    f.pad = -1; f.leap = 1; f.sv -= 9; if (over) Sound.leap();
    await tween(len, u => { f.x = a.x + dx * u; f.z = a.z + dz * u; f.y = mix(a.y, to.y, u) + up * 4 * u * (1 - u); f.pitch = -(1 - 2 * u) * .75; });
    land(f, to); Sound.hop(note); Scene.drip(to.x, to.z, -.075, .62); buzz(4);
  };
  const flung = async (f, to) => { // knocked off a pad: a high tumbling arc back to the bank
    const a = { x: f.x, y: f.y, z: f.z }, y0 = f.yaw; f.pad = -1; f.leap = 1; f.shut = 1; f.scared = false;
    await tween(S.calm ? .3 : .95, u => { f.x = mix(a.x, to.x, u); f.z = mix(a.z, to.z, u); f.y = mix(a.y, to.y, u) + (S.calm ? .4 : 3.6) * 4 * u * (1 - u); if (!S.calm) { f.pitch = -u * Math.PI * 4; f.yaw = near(y0, to.yaw) * u + y0 * (1 - u); } });
    land(f, to); f.yaw = to.yaw; Sound.hop(0); Scene.drip(to.x, to.z, -.07, 1);
  };
  const moveFly = async pad => { const f = S.fly, p = Scene.pads[pad], a = { x: f.x, y: f.y + .12, z: f.z }, yaw = Math.atan2(p.x - a.x, p.z - a.z); f.pad = -1; f.yaw = near(f.yaw, yaw); f.air = 1;
    await tween(S.calm ? .3 : 1.1, u => { const k = ease(u); f.x = mix(a.x, p.x, k); f.z = mix(a.z, p.z, k); f.y = mix(a.y, .02, k) + Math.sin(Math.PI * u) * 1.9; }); f.y = .02; f.pad = pad; f.air = 0; };
  const rest = f => { const t = Scene.spot(f.seat, G.frogs[f.seat][f.i], f.i), y = f.yaw, z = near(y, t.yaw); tween(.18, u => { if (!f.leap) f.yaw = mix(y, z, u); }); };

  const act = async ({ move, state }, before) => {
    const seat = before.turn, f = S.frogs[seat][move.frog]; let at = move.from;
    if (move.from < 0) Sound.croak(seat);
    for (let i = 0; i < move.path.length; i++) {
      const place = move.path[i], over = place - at > 1 && at >= 0, to = Scene.spot(seat, place, move.frog);
      if (over) for (const g of S.frogs[seat]) if (g !== f && before.frogs[seat][g.i] > at && before.frogs[seat][g.i] < place) tween(.09).then(() => { g.sv += 7; });
      await hop(f, to, { up: over ? 1.55 : move.from < 0 ? 1.2 : .8, len: over ? .26 : move.from < 0 ? .3 : .17, note: i, over }); at = place;
    }
    const to = Scene.spot(seat, move.to, move.frog), extras = [];
    if (move.knocks) { const v = S.frogs[move.knocks.seat][move.knocks.frog]; Sound.splash(); buzz([30, 30, 50]); Scene.drip(to.x, to.z, -.34, .9); if (!S.calm) Scene.burst(to.x, .15, to.z, [1, .66, .52], 34, 'drop'); extras.push(flung(v, Scene.spot(v.seat, -1, v.i))); }
    if (move.fly) { Sound.wings(); extras.push(moveFly(state.fly)); }
    if (move.home) { const k = move.to - PADS; Sound.home(); buzz([12, 40, 12]); extras.push(tween(.45, u => { S.open[seat][k] = 1 - Math.pow(1 - u, 3) * Math.cos(u * 7); })); if (!S.calm) Scene.burst(to.x, .4, to.z, Scene.SKIN[seat].body, 9, 'petal'); }
    rest(f); await Promise.all(extras);
  };

  /* ---- words ---- */
  const say = (text, seat = G ? G.turn : 0) => { const p = $('say'); if (p.dataset.t === seat + text) return; p.dataset.t = seat + text; p.replaceChildren(Object.assign(new Image(), { src: faces[seat], alt: '' }), Object.assign(document.createElement('span'), { textContent: text })); };
  const tags = () => { $('tags').replaceChildren(...(G ? G.seats : []).flatMap((k, s) => { if (!k) return []; const b = Scene.banks[s], low = b.z > 0, [x, y] = Scene.screen(b.x, 0, b.z + (low ? 1.12 : -1.12)), e = document.createElement('span'); e.textContent = who(s); if (s === G.turn && G.phase !== 'over') e.className = 'now'; e.style.transform = `translate(${x}px,${y + (low ? 13 : -16)}px) translate(-50%,-50%)`; return [e]; })); };

  /* ---- one game, start to finish ---- */
  const save = () => { try { localStorage.setItem(SAVE, JSON.stringify({ G: G || kept, seats, sound: Sound.on })); } catch {} };
  const popped = () => new Promise(r => { waiting = r; if (onDome) push(); else if (early) { push(); tween(.09).then(letGo); } early = false; }); // a press just before your turn still counts
  const pick = moves => new Promise(done => {
    const seat = G.turn, box = $('picks'), end = m => { box.replaceChildren(); S.aims = S.trail = []; S.frogs.flat().forEach(f => { f.ready = f.scared = false; }); pickAgain = null; done(m); };
    const lay = () => { box.replaceChildren(); S.aims = []; S.trail = moves.flatMap(m => m.path.slice(0, -1).map(p => Scene.spot(seat, p, m.frog)));
      for (const m of moves) {
        const f = S.frogs[seat][m.frog], to = Scene.spot(seat, m.to, m.frog); f.ready = true;
        S.aims.push({ x: to.x, z: to.z, pad: to.pad, r: m.home ? .74 : 0, color: Scene.IVORY }); if (m.knocks) S.frogs[m.knocks.seat][m.knocks.frog].scared = true;
        [[f.x, .35, f.z], [to.x, .1, to.z]].forEach((p, i) => { const b = document.createElement('button'), [x, y] = Scene.screen(...p); b.style.transform = `translate(${x}px,${y}px)`; b.onclick = () => { Sound.wake(); end(m); };
          if (i) { b.tabIndex = -1; b.setAttribute('aria-hidden', 'true'); } else b.setAttribute('aria-label', `Frog ${m.frog + 1}: ${m.from < 0 ? 'leave the bank' : m.home ? 'hop onto a flower' : `hop ${G.die}`}${m.knocks ? `, knocks ${whom(m.knocks.seat)} back` : ''}${m.fly ? ', lands on the dragonfly' : ''}`);
          box.append(b); });
      }
      if (keys) box.querySelector('button').focus(); };
    pickAgain = lay; lay();
  });
  let pickAgain = null;

  const race = async () => {
    const mine = ++run, live = () => mine === run; let note = '';
    while (live() && G.phase !== 'over') {
      if (stale) place(true);
      const s = G.turn, person = G.seats[s] === 'person'; S.turn = s; tags();
      if (G.phase === 'pop') {
        const next = Rules.pop(G), throwIt = Scene.tumble(next.die); // worked out before the press, so letting go is instant
        if (person) { S.dome.ask = true; say(note || (s === me() ? G.pops ? 'Your turn. Press the dome.' : 'Press the dome, then let go.' : `${NAMES[s]}'s turn. Press the dome.`)); await popped(); S.dome.ask = false; if (!live()) return; }
        else { await tween(note ? .5 : .3); if (!live()) return; press(); await tween(.12); if (!live()) return; release(); }
        note = ''; G = next; save(); await roll(throwIt); if (!live()) return; showNumber(G.die);
      }
      const moves = Rules.moves(G), alike = new Set(moves.map(m => m.from)).size < 2;
      if (!moves.length) { say(person ? `A ${G.die}. A frog needs a 1 or a 6 to leave the bank.` : `${who(s)} popped a ${G.die}. No frog can move.`); Sound.dud(); await tween(person ? 1.25 : .55); if (!live()) return; G = Rules.pass(G); save(); continue; }
      let m;
      if (!person) { say(`${who(s)} popped a ${G.die}.`); await tween(.32); m = Rules.choose(G); }
      else if (alike) { say(`${who(s)} popped a ${G.die}.`); await tween(.38); m = moves[0]; }
      else { say(`${who(s)} popped a ${G.die}. Pick a frog.`); m = await pick(moves); }
      if (!live()) return;
      const before = G, done = Rules.play(G, m.frog); G = done.state; save(); await act(done, before); if (!live()) return;
      const home = G.frogs[s].filter(p => p >= PADS).length, left = FROGS - home;
      if (done.again) note = m.fly ? (s === me() ? 'The dragonfly gives you another pop.' : `The dragonfly gives ${NAMES[s]} another pop.`) : (person ? 'A 6! Pop again.' : '');
      const news = m.knocks ? `${who(s)} knocked ${whom(m.knocks.seat)} back!` : m.home && left ? `${who(s)} got a frog home. ${WORDS[left][0].toUpperCase() + WORDS[left].slice(1)} to go.` : done.again && !person ? `${who(s)} popped a ${G.die} and goes again.` : '';
      if (news && G.phase !== 'over') { say(news, s); await tween(m.knocks || m.home ? .75 : .35); if (!live()) return; }
    }
    if (live() && G.phase === 'over') finish();
  };
  const finish = async () => {
    const mine = run, w = G.winner; S.turn = w; tags(); Sound.win(); buzz([20, 60, 20, 60, 60]);
    $('won').textContent = w === me() ? 'You win' : `${NAMES[w]} wins`;
    const n = G.knocks.reduce((a, b) => a + b, 0); $('tally').textContent = `${G.pops} pops and ${n} ${n === 1 ? 'frog' : 'frogs'} knocked back.`;
    $('bar').hidden = true; $('end').hidden = false; glide(); if (keys) $('again').focus();
    await tween(.45); for (let i = 0; i < 12 && mine === run && !S.calm; i++) { const f = S.frogs[w][i % 3], y = Scene.spot(w, G.frogs[w][i % 3], i % 3).y; f.sv -= 12; tween(.36, u => { f.y = y + Math.sin(Math.PI * u) * .7; }).then(() => { f.sv += 6; }); const p = Scene.flowers[w][i % 3]; Scene.burst(p.x, .5, p.z, i % 2 ? Scene.SKIN[w].body : Scene.IVORY, 10, 'petal'); await tween(.24); }
  };

  const settle = () => { // put every piece where the game says it is
    S.live = G ? G.seats.map(Boolean) : seats.map(Boolean);
    for (const f of S.frogs.flat()) { const p = G && !intro ? G.frogs[f.seat][f.i] : -1; Object.assign(f, Scene.spot(f.seat, p, f.i), { leap: 0, pitch: 0, roll: 0, ready: false, scared: false }); if (p >= PADS) S.open[f.seat][p - PADS] = 1; }
    const pad = G ? G.fly : 3, p = Scene.pads[pad]; Object.assign(S.fly, { x: p.x, y: .02, z: p.z, pad, air: 0 });
  };
  const clear = game => { G = game; run++; waiting = pickAgain = null; S.aims = S.trail = []; S.bits = []; S.dome.ask = false; $('picks').replaceChildren(); S.open.forEach(o => o.fill(0)); };
  const begin = async (game, fresh) => {
    clear(game); const mine = run; early = false; intro = fresh && !S.calm; document.body.className = ''; $('setup').hidden = $('end').hidden = true; $('bar').hidden = $('restart').hidden = false; S.turn = G.turn;
    say(G.seats[G.turn] !== 'person' ? `${NAMES[G.turn]} pops first.` : G.turn === me() ? 'Press the dome, then let go.' : `${NAMES[G.turn]} pops first. Press the dome.`); save();
    settle(); if (shown) await glide(); if (mine !== run) return;
    if (intro) { // one frog from each bank hops out to start
      await Promise.all(G.seats.map((k, s) => k && tween(.02 + s * .1).then(() => mine === run && hop(S.frogs[s][0], Scene.spot(s, 0, 0), { up: 1.2, len: .28, note: s })))); if (mine !== run) return;
    }
    if (!fresh && G.die) Scene.showFace(G.die);
    intro = false; place(true); race();
  };
  let kept = null; // a race you stepped out of
  const title = game => { kept = game && game.phase !== 'over' ? game : null; $('back').hidden = !kept; clear(null); intro = false; S.turn = -1; document.body.className = 'title'; $('bar').hidden = $('end').hidden = $('restart').hidden = true; $('setup').hidden = false; chairs(); settle(); glide(); save(); };
  const chairs = () => { $('seats').replaceChildren(...seats.map((k, s) => { const b = document.createElement('button'); b.type = 'button'; b.dataset.kind = k; b.id = 'seat' + s; b.setAttribute('aria-label', `${NAMES[s]}: ${WORD[k]}`); const img = new Image(); img.src = faces[s]; img.alt = ''; b.append(img, WORD[k]);
      b.onclick = () => { Sound.wake(); seats[s] = KINDS[(KINDS.indexOf(seats[s]) + 1) % 3]; S.live = seats.map(Boolean); if (seats[s]) { Sound.croak(s); S.frogs[s].forEach(f => { f.sv += 7; }); } else Sound.hop(0); chairs(); $('seat' + s).focus({ preventScroll: true }); save(); }; return b; }));
    const n = seats.filter(Boolean).length; $('start').disabled = n < 2; $('hint').textContent = n < 2 ? 'Pick at least two frogs to race.' : 'Tap a frog to change who plays it.'; };

  /* ---- fitting the board between the controls ---- */
  let stale = false, intro = false, gliding = 0, shown = null; // shown: the margins the board is drawn with right now
  const inset = () => { const flat = innerHeight < 520 && innerWidth > innerHeight; if (flat) return { l: 150, r: Math.min(innerWidth * .37, 320) + 24, t: 26, b: 26 };
    const head = document.querySelector('header').getBoundingClientRect().bottom, panel = $(['setup', 'end'].find(id => !$(id).hidden) || 'bar'), foot = innerHeight - panel.getBoundingClientRect().top; return { l: 8, r: 8, t: head + (G ? 26 : 12), b: Math.max(foot || 96, 60) + (G ? 26 : 14) }; };
  const place = (reset, box) => {
    shown = box || inset(); Scene.resize(shown); if (reset) { settle(); stale = false; } const [x, y, u] = Scene.screen(0, .72, 0), r = Scene.DOME * u * 1.03, d = $('dome'); d.style.width = d.style.height = r * 2 + 'px'; d.style.transform = `translate(${x - r}px,${y - r}px)`; tags(); if (pickAgain) pickAgain();
  };
  const glide = async () => { const a = shown, b = inset(), mine = run; if (!a || S.calm) return place(true); gliding = mine; await tween(.42, u => { if (mine === run) place(true, Object.fromEntries(Object.keys(b).map(k => [k, mix(a[k], b[k], ease(u))]))); }); if (mine === run) { gliding = 0; place(true); } };

  /* ---- touch and keys ---- */
  const dome = $('dome'); let down = false, onDome = false, early = false; // early: tapped while the frogs were still hopping out
  const push = () => { if (down || rolling) return; if (intro && G && G.seats[G.turn] === 'person') early = true; if (G && !waiting) return; down = true; press(); };
  const letGo = async () => { if (!down) return; down = false; const answer = waiting, toy = !G; waiting = null; rolling = toy; await tween(.05); release(); // on the title screen the dome is a toy
    if (answer) answer(); else if (toy) { const n = 1 + Math.floor(Math.random() * 6); await roll(Scene.tumble(n)); if (!G) showNumber(n); } };
  dome.addEventListener('pointerdown', e => { keys = false; Sound.wake(); held = onDome = true; try { dome.setPointerCapture(e.pointerId); } catch {} push(); });
  for (const t of ['pointerup', 'pointercancel']) dome.addEventListener(t, () => { Sound.wake(); held = onDome = false; letGo(); });
  dome.addEventListener('keydown', e => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); keys = true; Sound.wake(); push(); } });
  dome.addEventListener('keyup', e => { if (e.key === ' ' || e.key === 'Enter') letGo(); });
  dome.addEventListener('contextmenu', e => e.preventDefault());
  const pondEl = $('pond');
  pondEl.addEventListener('pointerdown', e => { Sound.wake(); held = true; keys = false; const [x, z] = Scene.ground(e.clientX, e.clientY); Scene.drip(x, z, -.16, .5); });
  addEventListener('pointerup', () => { held = false; Sound.wake(); }); addEventListener('pointercancel', () => { held = false; });
  const fresh = who => { const people = who.flatMap((k, i) => k === 'person' ? [i] : []); begin(Rules.create(who, Date.now(), people.length === 1 ? people[0] : -1), true); if (keys) dome.focus(); }; // alone you pop first, otherwise it is drawn
  $('start').onclick = () => { Sound.wake(); fresh(seats); };
  $('again').onclick = () => { Sound.wake(); fresh(G.seats); };
  $('change').onclick = $('restart').onclick = () => { Sound.wake(); title(G); }; $('back').onclick = () => { Sound.wake(); begin(kept, false); };
  $('help').onclick = () => $('rules').showModal(); $('close').onclick = () => $('rules').close(); $('rules').addEventListener('click', e => { if (e.target === $('rules')) $('rules').close(); });
  const speaker = () => { $('sound').setAttribute('aria-pressed', Sound.on); $('waves').style.display = Sound.on ? '' : 'none'; $('mute').style.display = Sound.on ? 'none' : ''; };
  $('sound').onclick = () => { Sound.on = !Sound.on; Sound.wake(); speaker(); save(); };
  addEventListener('keydown', e => { if (e.key === 'Tab') keys = true; });
  const fit = new ResizeObserver(() => { if (gliding === run) return; const quiet = !G || still(); if (!quiet) stale = true; place(quiet); }); for (const e of [pondEl, document.querySelector('header'), $('bar'), $('setup'), $('end')]) fit.observe(e);

  /* ---- boot: carry on with a saved game if there is one ---- */
  const start = data => {
    let old = data && data.seats ? data : null; if (!old) try { old = JSON.parse(localStorage.getItem(SAVE)); } catch {}
    if (old) { if (Array.isArray(old.seats) && old.seats.length === 4) seats = old.seats; if (old.sound === false) Sound.on = false; }
    speaker(); Scene.resize({ l: 8, r: 8, t: 60, b: 90 }); faces = Scene.portraits(256);
    if (old && old.G && old.G.phase !== 'over' && old.G.frogs) begin(old.G, false); else title();
    let last = 0, slow = 0;
    const frame = t => {
      requestAnimationFrame(frame); const real = (t - last) / 1000; last = t; if (document.hidden) return;
      slow = real > .04 && real < .5 ? slow + real : Math.max(0, slow - real); if (slow > 2 && Scene.sharp > 1) { Scene.sharp = Math.max(1, Scene.sharp * .75); slow = 0; place(); } // an older phone gets a softer picture, not a slower one
      ($('rules').open ? Scene.step : step)(Math.min(.05, real)); Scene.draw(); // reading the rules pauses the race
    };
    requestAnimationFrame(frame);
    document.addEventListener('visibilitychange', () => Sound.pause(document.hidden));
  };
  const hot = window.claude && window.claude.hot;
  if (hot && hot.snapshot) hot.snapshot(() => ({ G: G || kept, seats, sound: Sound.on }));
  if (hot && hot.ready) hot.ready(start); else start(hot && hot.data);
  return { step, begin, title, get state() { return G; }, get waiting() { return !!waiting; }, get picking() { return !!pickAgain; }, tweens };
})();
