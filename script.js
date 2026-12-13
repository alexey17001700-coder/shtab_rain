'use strict';

/* =========================================================================
   «Кинематографичный дождь на стекле ночью»
   Чистый Canvas 2D + requestAnimationFrame.
   Без видеофайлов, без внешних картинок, без библиотек.

   ИДЕАЛЬНЫЙ ЦИКЛ 10 СЕКУНД:
   любая величина в кадре — функция от (t mod LOOP), поэтому кадр на 10.000s
   повторяет кадр на 0.000s точь-в-точь. Признак замкнутости: все периоды
   движения (T капель = 5 или 10, фаза боке = 10, расписание молний = 10)
   делят 10 нацело.
   ========================================================================= */

var LOOP = 10;                     // период зацикливания, секунд
var TAU = Math.PI * 2;

var canvas = document.getElementById('rain');
var ctx = canvas.getContext('2d', { alpha: false });

var W = 1, H = 1, DPR = 1;
var city = null;                   // предрассчитанный фон (боке ночного города)
var drops = [];                    // стекающие капли
var beads = [];                    // неподвижные капли-«бусины» на стекле
var strikes = [];                  // расписание вспышек молний
var resizeTimer = 0;
var startTime = 0;

/* ------------------------- детерминированный PRNG ------------------------ */
function mulberry32(seed) {
  var a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    var t = a;
    t = Math.imul(t ^ (t >>> 15), 1 | t);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ============================= ФИЗИКА КАПЛИ ==============================
   Фаза капли u (0..1) — доля пройденного пути по стеклу:
       u(t) = ((t / T) + phase) mod 1

   Вертикаль — ускоренное стекание с сопротивлением (степенной закон):
       y(u) = -r + u^gamma * (H + 2r)          gamma = 1.8 .. 3.7

   Скорость — производная y по времени (нужна для сплющивания капли):
       v(u) = gamma * u^(gamma-1) * (H + 2r) / T

   Горизонталь — «петляние» по микронеровностям стекла (синусоида):
       x(u) = x0 + A * sin(2*PI*k*u + phi)

   Слияние капель — закон сохранения площади (масса при постоянной плотности):
       r_new = sqrt(r1^2 + k * r2^2),   k = 1 - dist/(r1+r2) — степень перекрытия
   ========================================================================= */

function dropPhase(d, tm) {
  return ((tm / d.T + d.phase) % 1 + 1) % 1;
}

function posAt(d, u) {
  var uu = u < 0 ? 0 : (u > 1 ? 1 : u);
  var y = -d.r + Math.pow(uu, d.gamma) * (H + 2 * d.r);
  var x = d.x0 + Math.sin(TAU * d.k * uu + d.phi) * d.amp;
  return { x: x, y: y };
}

function speedAt(d, u) {
  var uu = u < 0.002 ? 0.002 : u;
  return d.gamma * Math.pow(uu, d.gamma - 1) * (H + 2 * d.r) / d.T;
}

/* ============================ ФОН: БОКЕ ГОРОДА ===========================
   Генерируется ОДИН раз в offscreen-canvas: размытые пятна света
   (radial-gradient + canvas filter blur), ядрышки ламп, отблески на асфальте
   и царапины стекла. В кадре только сдвигается на пару пикселей (параллакс),
   поэтому рендер дешёвый.
   ========================================================================= */

function buildCity() {
  var cw = Math.max(2, Math.round(W));
  var ch = Math.max(2, Math.round(H));
  city = document.createElement('canvas');
  city.width = cw;
  city.height = ch;
  var c = city.getContext('2d');
  var rnd = mulberry32(20260101);

  var g = c.createLinearGradient(0, 0, 0, ch);
  g.addColorStop(0.00, '#04060d');
  g.addColorStop(0.42, '#08101e');
  g.addColorStop(0.72, '#050a14');
  g.addColorStop(1.00, '#02030a');
  c.fillStyle = g;
  c.fillRect(0, 0, cw, ch);

  var palette = [
    '255,178,80',   // натриевый фонарь
    '255,96,132',   // розовый неон
    '92,190,255',   // холодный лёд
    '68,255,196',   // бирюза
    '255,222,130',  // тёплая лампа
    '186,120,255',  // фиолет
    '120,255,140'   // витрина
  ];

  var i, col, x, y, rad, a, rg;

  /* 1. крупные расфокусированные пятна боке */
  try { c.filter = 'blur(22px)'; } catch (e) { /* старый браузер — градиенты и так мягкие */ }
  var blobs = Math.round((cw * ch) / 19000);
  if (blobs < 24) blobs = 24;
  if (blobs > 260) blobs = 260;
  for (i = 0; i < blobs; i++) {
    col = palette[Math.floor(rnd() * palette.length)];
    x = rnd() * cw;
    y = ch * (0.20 + rnd() * 0.80);
    rad = 14 + Math.pow(rnd(), 2) * 150;
    a = 0.16 + rnd() * 0.50;
    rg = c.createRadialGradient(x, y, 0, x, y, rad);
    rg.addColorStop(0, 'rgba(' + col + ',' + a.toFixed(3) + ')');
    rg.addColorStop(0.55, 'rgba(' + col + ',' + (a * 0.34).toFixed(3) + ')');
    rg.addColorStop(1, 'rgba(' + col + ',0)');
    c.fillStyle = rg;
    c.beginPath();
    c.arc(x, y, rad, 0, TAU);
    c.fill();
  }

  /* 2. ядрышки самих ламп */
  try { c.filter = 'blur(6px)'; } catch (e) {}
  var cores = Math.round(blobs * 1.7);
  for (i = 0; i < cores; i++) {
    col = palette[Math.floor(rnd() * palette.length)];
    x = rnd() * cw;
    y = ch * (0.24 + rnd() * 0.76);
    rad = 2 + rnd() * 9;
    c.fillStyle = 'rgba(' + col + ',' + (0.26 + rnd() * 0.50).toFixed(3) + ')';
    c.beginPath();
    c.arc(x, y, rad, 0, TAU);
    c.fill();
  }

  /* 3. вертикальные отблески мокрого асфальта */
  try { c.filter = 'blur(10px)'; } catch (e) {}
  for (i = 0; i < 16; i++) {
    col = palette[Math.floor(rnd() * palette.length)];
    x = rnd() * cw;
    y = ch * (0.70 + rnd() * 0.28);
    var w = 3 + rnd() * 11;
    var h = 40 + rnd() * 210;
    var lg = c.createLinearGradient(0, y, 0, y + h);
    lg.addColorStop(0, 'rgba(' + col + ',0.28)');
    lg.addColorStop(1, 'rgba(' + col + ',0)');
    c.fillStyle = lg;
    c.fillRect(x, y, w, h);
  }
  try { c.filter = 'none'; } catch (e) {}

  /* 4. царапины на стекле */
  c.globalAlpha = 0.05;
  c.strokeStyle = '#cfe9ff';
  c.lineWidth = 0.6;
  for (i = 0; i < 44; i++) {
    var x1 = rnd() * cw;
    var y1 = rnd() * ch;
    var ang = rnd() * Math.PI;
    var len = 40 + rnd() * 260;
    c.beginPath();
    c.moveTo(x1, y1);
    c.lineTo(x1 + Math.cos(ang) * len, y1 + Math.sin(ang) * len);
    c.stroke();
  }
  c.globalAlpha = 1;
}

/* ============================ ГЕНЕРАЦИЯ КАПЕЛЬ ===========================
   Все капли создаются с фиксированным seed -> одна и та же картина при каждом
   запуске. Периоды T строго 5 или 10 секунд, чтобы цикл был замкнут.
   ========================================================================= */

function buildDrops() {
  var rnd = mulberry32(424242);
  var area = W * H;
  var slideCount = Math.round(area / 21000);
  if (slideCount < 30) slideCount = 30;
  if (slideCount > 150) slideCount = 150;

  drops = [];
  var i;
  for (i = 0; i < slideCount; i++) {
    var r = 1.3 + Math.pow(rnd(), 1.8) * 5.4;
    var slow = rnd() < 0.35;
    drops.push({
      x0: rnd() * W,
      r: r,
      T: slow ? LOOP : (rnd() < 0.45 ? 5 : LOOP),
      phase: rnd(),
      gamma: slow ? 3.1 + rnd() * 0.6 : 1.8 + rnd() * 0.6,
      amp: 2 + rnd() * 15,
      k: 1 + Math.floor(rnd() * 3),
      phi: rnd() * TAU,
      alpha: 0.50 + rnd() * 0.45,
      _x: 0, _y: 0, _u: 0, _v: 0, _k: 1, _absorb: 1
    });
  }

  /* сидящие капли-бусины: дрожат на месте, оставляя короткий мокрый след */
  var beadCount = Math.round(slideCount * 0.55);
  beads = [];
  for (i = 0; i < beadCount; i++) {
    beads.push({
      x: rnd() * W,
      y: rnd() * H,
      r: 0.9 + Math.pow(rnd(), 2) * 3.4,
      ph: rnd() * TAU,
      alpha: 0.32 + rnd() * 0.50
    });
  }

  /* расписание молний — внутри цикла, значит повторяется каждые 10 секунд */
  var s = mulberry32(909);
  var times = [2.35, 6.10, 8.45];
  strikes = [];
  for (i = 0; i < times.length; i++) {
    strikes.push({
      t0: times[i] + s() * 0.25,
      amp: 0.55 + s() * 0.45,
      ph: s() * TAU,
      decay: 2.6 + s() * 3.2
    });
  }
}

/* ============================== МОЛНИЯ ====================================
   Яркость вспышки — сумма двух затухающих экспонент (двойной разряд):
       I(dt) = amp * max( exp(-dt*3*decay), 0.85*exp(-(dt-0.09)*5*decay) )
               * (0.6 + 0.4*sin(dt*90 + phase))
   ========================================================================= */

function lightning(tm) {
  var best = 0;
  for (var i = 0; i < strikes.length; i++) {
    var s = strikes[i];
    var dt = tm - s.t0;
    if (dt >= 0 && dt < 0.45) {
      var e1 = Math.exp(-dt * s.decay * 3.0);
      var e2 = dt > 0.09 ? Math.exp(-(dt - 0.09) * s.decay * 5.0) * 0.85 : 0;
      var flick = 0.6 + 0.4 * Math.sin(dt * 90 + s.ph);
      var val = s.amp * Math.max(e1, e2) * flick;
      if (val > best) best = val;
    }
  }
  if (best < 0) best = 0;
  if (best > 1) best = 1;
  return best;
}

/* ============================== РИСОВАНИЕ ================================ */

function drawBeads(tm, flash) {
  for (var i = 0; i < beads.length; i++) {
    var b = beads[i];
    var x = b.x + Math.sin(tm / 5 * TAU + b.ph) * 0.9;
    var y = b.y + Math.cos(tm / 10 * TAU + b.ph) * 0.6;
    var glow = 0.75 + 0.25 * Math.sin(tm / 5 * TAU + b.ph * 1.7);

    /* короткий мокрый след над каплей */
    var tg = ctx.createLinearGradient(x, y - b.r * 7, x, y);
    tg.addColorStop(0, 'rgba(150,195,235,0)');
    tg.addColorStop(1, 'rgba(150,195,235,' + (0.14 * b.alpha).toFixed(3) + ')');
    ctx.strokeStyle = tg;
    ctx.lineWidth = Math.max(0.7, b.r * 0.55);
    ctx.beginPath();
    ctx.moveTo(x, y - b.r * 7);
    ctx.lineTo(x, y - b.r * 0.5);
    ctx.stroke();

    var rg = ctx.createRadialGradient(x - b.r * 0.35, y - b.r * 0.45, b.r * 0.1, x, y, b.r * 1.35);
    rg.addColorStop(0, 'rgba(240,252,255,' + (0.92 * b.alpha * glow).toFixed(3) + ')');
    rg.addColorStop(0.45, 'rgba(160,205,240,' + (0.42 * b.alpha * glow).toFixed(3) + ')');
    rg.addColorStop(1, 'rgba(70,120,180,0)');
    ctx.fillStyle = rg;
    ctx.beginPath();
    ctx.ellipse(x, y, b.r, b.r * 1.08, 0, 0, TAU);
    ctx.fill();

    ctx.fillStyle = 'rgba(255,255,255,' + (0.5 * b.alpha * (0.4 + 0.6 * flash)).toFixed(3) + ')';
    ctx.beginPath();
    ctx.ellipse(x - b.r * 0.34, y - b.r * 0.42, b.r * 0.26, b.r * 0.20, 0, 0, TAU);
    ctx.fill();
  }
}

function drawTrail(d) {
  if (d._u < 0.008) return;
  var steps = 11;
  var span = Math.min(d._u, 0.16);
  var prev = posAt(d, d._u);
  for (var s = 1; s <= steps; s++) {
    var uu = d._u - span * (s / steps);
    if (uu <= 0) break;
    var p = posAt(d, uu);
    var fade = 1 - s / steps;
    ctx.strokeStyle = 'rgba(168,205,238,' + (0.17 * fade * d.alpha).toFixed(3) + ')';
    ctx.lineWidth = Math.max(0.6, d.r * (0.22 + 0.58 * fade));
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(prev.x, prev.y);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
    prev = p;
  }
}

function drawBody(d, flash) {
  var a = d.alpha * d._absorb;
  if (a < 0.02) return;

  var r = d.r * (1 + d._k * 0.55);
  var sq = d._v / 700;
  if (sq > 0.42) sq = 0.42;
  var rx = r * (1 - sq * 0.45);
  var ry = r * (1 + sq);
  var x = d._x;
  var y = d._y;

  var rg = ctx.createRadialGradient(x - rx * 0.4, y - ry * 0.5, rx * 0.1, x, y, Math.max(rx, ry) * 1.3);
  rg.addColorStop(0, 'rgba(236,250,255,' + (0.94 * a).toFixed(3) + ')');
  rg.addColorStop(0.40, 'rgba(162,206,240,' + (0.44 * a).toFixed(3) + ')');
  rg.addColorStop(0.82, 'rgba(92,142,202,' + (0.12 * a).toFixed(3) + ')');
  rg.addColorStop(1, 'rgba(60,100,160,0)');
  ctx.fillStyle = rg;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
  ctx.fill();

  ctx.fillStyle = 'rgba(255,255,255,' + (0.55 * a * (0.45 + 0.55 * flash)).toFixed(3) + ')';
  ctx.beginPath();
  ctx.ellipse(x - rx * 0.35, y - ry * 0.45, rx * 0.28, ry * 0.22, 0, 0, TAU);
  ctx.fill();
}

function drawSliding(flash) {
  var i, j, d, dx, dy, dist, rr, k;

  /* 1. позиции и скорости */
  for (i = 0; i < drops.length; i++) {
    d = drops[i];
    d._u = dropPhase(d, _tm);
    var p = posAt(d, d._u);
    d._x = p.x;
    d._y = p.y;
    d._v = speedAt(d, d._u);
    d._k = 1;
    d._absorb = 1;
  }

  /* 2. слияние: при перекрытии меньшая капля впитывается в большую */
  for (i = 0; i < drops.length; i++) {
    var a = drops[i];
    for (j = i + 1; j < drops.length; j++) {
      var b = drops[j];
      dx = a._x - b._x;
      dy = a._y - b._y;
      dist = Math.sqrt(dx * dx + dy * dy);
      rr = a.r + b.r;
      if (dist < rr && dist > 0.001) {
        k = 1 - dist / rr;
        if (a.r >= b.r) {
          if (k > a._k) a._k = k;
          if (1 - k < b._absorb) b._absorb = 1 - k;
        } else {
          if (k > b._k) b._k = k;
          if (1 - k < a._absorb) a._absorb = 1 - k;
        }
      }
    }
  }

  /* 3. мокрые следы (под каплями) */
  for (i = 0; i < drops.length; i++) drawTrail(drops[i]);

  /* 4. тела капель */
  for (i = 0; i < drops.length; i++) drawBody(drops[i], flash);
}

/* ============================== КАДР ===================================== */

var _tm = 0;

function render(t) {
  _tm = ((t % LOOP) + LOOP) % LOOP;                 // время внутри цикла
  var phase = _tm / LOOP;
  var flash = lightning(_tm);

  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  ctx.globalCompositeOperation = 'source-over';

  ctx.fillStyle = '#02030a';
  ctx.fillRect(0, 0, W, H);

  /* фон с параллаксом (период 10s) */
  if (city) {
    var ox = Math.sin(phase * TAU) * 9;
    var oy = Math.cos(phase * TAU) * 6;
    var dw = W * 1.05;
    var dh = H * 1.05;
    ctx.drawImage(city, -(dw - W) / 2 + ox, -(dh - H) / 2 + oy, dw, dh);
  }

  /* подсветка фона молнией */
  if (flash > 0.001) {
    ctx.globalCompositeOperation = 'lighter';
    var lg = ctx.createRadialGradient(W * 0.62, H * 0.08, 0, W * 0.62, H * 0.08, Math.max(W, H));
    lg.addColorStop(0, 'rgba(198,220,255,' + (0.55 * flash).toFixed(3) + ')');
    lg.addColorStop(0.45, 'rgba(120,160,255,' + (0.22 * flash).toFixed(3) + ')');
    lg.addColorStop(1, 'rgba(40,70,140,0)');
    ctx.fillStyle = lg;
    ctx.fillRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'source-over';
  }

  /* капли */
  drawBeads(_tm, flash);
  drawSliding(flash);

  /* дымка на стекле (постоянная, чтоб не рвать цикл) */
  var mg = ctx.createRadialGradient(W * 0.5, H * 0.55, 0, W * 0.5, H * 0.55, Math.max(W, H) * 0.75);
  mg.addColorStop(0, 'rgba(120,165,210,0.045)');
  mg.addColorStop(1, 'rgba(120,165,210,0)');
  ctx.fillStyle = mg;
  ctx.fillRect(0, 0, W, H);

  /* финальная вспышка поверх капель */
  if (flash > 0.001) {
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = 'rgba(170,205,255,' + (0.16 * flash).toFixed(3) + ')';
    ctx.fillRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'source-over';
  }
}

/* ============================== ЦИКЛ ===================================== */

function frame(now) {
  if (!startTime) startTime = now;
  render((now - startTime) / 1000);
  requestAnimationFrame(frame);
}

function resize() {
  DPR = Math.min(window.devicePixelRatio || 1, 2);
  W = Math.max(320, window.innerWidth);
  H = Math.max(240, window.innerHeight);

  canvas.width = Math.round(W * DPR);
  canvas.height = Math.round(H * DPR);
  canvas.style.width = W + 'px';
  canvas.style.height = H + 'px';
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);

  buildCity();
  buildDrops();
}

window.addEventListener('resize', function () {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(resize, 180);
});

resize();
requestAnimationFrame(frame);