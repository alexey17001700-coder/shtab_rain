/* ============================================================
   «Кинематографичный дождь на стекле ночью» — v3 / Senior
   Чистый Canvas 2D. Никаких библиотек, видео и внешних картинок.
   Всё рисуется кодом. Цикл: 10.000 c. Анимация на delta time.

   Слои (снизу вверх):
     1. Ночной город за стеклом — процедурные силуэты + огни окон,
        генерируется ОДИН раз в offscreen canvas и размывается
        каскадом уменьшений (эффект расфокуса / боке).
     2. Дождь в воздухе — косые штрихи, наклон = вектор ветра.
     3. Капли на стекле — линзы с преломлением, следами и слиянием.
     4. Вспышка молнии — освещает город, даёт блики на каплях.
     5. Пост-обработка — film grain + виньетка.
   ============================================================ */

(function () {
  "use strict";

  var TAU = Math.PI * 2;
  var LOOP = 10;                 // длина идеального цикла, секунд

  var canvas = document.getElementById("rain");
  if (!canvas) { return; }
  var ctx = canvas.getContext("2d", { alpha: false });

  var W = 0, H = 0, DPR = 1;

  /* ---------------------------------------------------------
     Детерминированный ГПСЧ — картинка одинакова при каждом
     запуске и, главное, воспроизводима между кадрами цикла.
     --------------------------------------------------------- */
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  var rng = mulberry32(20261213);
  function rnd(a, b) { return a + (b - a) * rng(); }
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }

  /* Поддержка ctx.filter (в части браузеров отсутствует) */
  var FILTER_OK = (function () {
    try {
      var c = document.createElement("canvas").getContext("2d");
      c.filter = "blur(1px)";
      return c.filter === "blur(1px)";
    } catch (e) { return false; }
  })();

  /* ---------- offscreen-слои ---------- */
  var cityRaw = document.createElement("canvas");   // резкий город
  var cityBlur = document.createElement("canvas");  // размытый город (боке)
  var cityPad = 150;
  var cityW = 0, cityH = 0;
  var cityX = 0, cityY = 0;                         // где cityBlur лежит на экране

  var grainTiles = [];
  var grainPatterns = [];

  var beads = [];
  var airLines = [];

  var flashGrad = null;
  var vignetteGrad = null;

  /* =========================================================
     1. ГОРОД: процедурная генерация + однократное размытие
     ========================================================= */

  /* Каскадное уменьшение->увеличение = расфокус.
     Работает в любом браузере, не зависит от ctx.filter. */
  function softBlur(src, dst, steps) {
    var cur = src;
    for (var i = 0; i < steps.length; i++) {
      var w = Math.max(1, Math.round(cur.width / steps[i]));
      var h = Math.max(1, Math.round(cur.height / steps[i]));
      var tmp = document.createElement("canvas");
      tmp.width = w; tmp.height = h;
      var tc = tmp.getContext("2d");
      tc.imageSmoothingEnabled = true;
      if ("imageSmoothingQuality" in tc) { tc.imageSmoothingQuality = "high"; }
      tc.drawImage(cur, 0, 0, w, h);
      cur = tmp;
    }
    dst.width = src.width;
    dst.height = src.height;
    var dc = dst.getContext("2d");
    dc.imageSmoothingEnabled = true;
    if ("imageSmoothingQuality" in dc) { dc.imageSmoothingQuality = "high"; }
    dc.clearRect(0, 0, dst.width, dst.height);
    if (FILTER_OK) { dc.filter = "blur(2px)"; }
    dc.drawImage(cur, 0, 0, dst.width, dst.height);
    if (FILTER_OK) { dc.filter = "none"; }
  }

  function buildCity() {
    cityW = Math.ceil(W + cityPad * 2);
    cityH = Math.ceil(H + cityPad * 2);

    cityRaw.width = cityW;
    cityRaw.height = cityH;
    var c = cityRaw.getContext("2d");

    /* небо: холодный градиент ночи */
    var sky = c.createLinearGradient(0, 0, 0, cityH);
    sky.addColorStop(0, "#04060f");
    sky.addColorStop(0.40, "#080c18");
    sky.addColorStop(0.70, "#0b1020");
    sky.addColorStop(1, "#06090f");
    c.fillStyle = sky;
    c.fillRect(0, 0, cityW, cityH);

    /* городское свечение / смог над крышами */
    var smog = c.createRadialGradient(
      cityW * 0.5, cityH * 0.82, 0,
      cityW * 0.5, cityH * 0.82, cityW * 0.62
    );
    smog.addColorStop(0, "rgba(30, 62, 118, 0.34)");
    smog.addColorStop(0.45, "rgba(52, 34, 96, 0.20)");
    smog.addColorStop(1, "rgba(0, 0, 0, 0)");
    c.fillStyle = smog;
    c.fillRect(0, 0, cityW, cityH);

    /* три плана зданий: дальний -> ближний */
    var layers = [
      { base: 0.90, hMin: 0.16, hMax: 0.34, wMin: 22, wMax: 58,
        body: "#080c18", top: "#0d1424", winP: 0.34, winA: 0.42 },
      { base: 0.96, hMin: 0.20, hMax: 0.44, wMin: 30, wMax: 78,
        body: "#05080f", top: "#0a1020", winP: 0.42, winA: 0.60 },
      { base: 1.02, hMin: 0.26, hMax: 0.56, wMin: 40, wMax: 104,
        body: "#02040a", top: "#070b14", winP: 0.50, winA: 0.82 }
    ];

    for (var li = 0; li < layers.length; li++) {
      var L = layers[li];
      var x = -rnd(10, 90);

      while (x < cityW + 40) {
        var bw = Math.round(rnd(L.wMin, L.wMax));
        var bh = Math.round(cityH * rnd(L.hMin, L.hMax));
        var top = Math.round(cityH * L.base - bh);

        /* корпус здания */
        var bg = c.createLinearGradient(x, top, x + bw, top + bh);
        bg.addColorStop(0, L.body);
        bg.addColorStop(0.55, L.top);
        bg.addColorStop(1, L.body);
        c.fillStyle = bg;
        c.fillRect(x, top, bw, bh);

        /* окна: сетка с вероятностью «горит свет» */
        var cols = Math.max(1, Math.floor(bw / 13));
        var rows = Math.max(1, Math.floor(bh / 16));
        var gw = bw / cols, gh = bh / rows;

        for (var cy = 0; cy < rows; cy++) {
          for (var cx = 0; cx < cols; cx++) {
            if (rng() > L.winP) { continue; }
            var wx = x + cx * gw + gw * 0.28;
            var wy = top + cy * gh + gh * 0.24;
            var ww = Math.max(2, gw * 0.42);
            var wh = Math.max(2, gh * 0.44);

            var pick = rng();
            var col;
            if (pick < 0.62)      { col = "255, 214, 150"; }  /* тёплый */
            else if (pick < 0.86) { col = "206, 230, 255"; }  /* белый */
            else                  { col = "150, 226, 255"; }  /* циан  */

            var a = L.winA * rnd(0.35, 1);
            c.fillStyle = "rgba(" + col + "," + a.toFixed(3) + ")";
            c.fillRect(wx, wy, ww, wh);
          }
        }

        /* изредка — антенна на крыше */
        if (rng() < 0.16) {
          c.fillStyle = "#0a0f1a";
          var ax = x + bw * rnd(0.30, 0.70);
          c.fillRect(ax, top - bh * 0.10, Math.max(1.5, bw * 0.02), bh * 0.10);
        }

        x += bw + rnd(2, 12);
      }
    }

    /* яркие источники света — после размытия станут боке-кругами */
    for (var i = 0; i < 26; i++) {
      var gx = rnd(0, cityW);
      var gy = rnd(cityH * 0.52, cityH * 0.98);
      var gr = rnd(8, 26);
      var hue = rng();
      var gcol = hue < 0.55 ? "255, 196, 120"
               : hue < 0.82 ? "140, 200, 255"
               : "220, 140, 255";
      var rg = c.createRadialGradient(gx, gy, 0, gx, gy, gr);
      rg.addColorStop(0, "rgba(" + gcol + ",0.85)");
      rg.addColorStop(0.35, "rgba(" + gcol + ",0.35)");
      rg.addColorStop(1, "rgba(" + gcol + ",0)");
      c.fillStyle = rg;
      c.beginPath();
      c.arc(gx, gy, gr, 0, TAU);
      c.fill();
    }

    /* ОДИН раз при генерации — расфокус. В кадре уже не считаем. */
    softBlur(cityRaw, cityBlur, [3, 3]);
  }

  /* =========================================================
     ВЕТЕР И МОЛНИИ — чистые функции времени, период = LOOP
     ========================================================= */
  function windAt(t) {
    /* два порыва, оба с периодом 10 с -> зациклено */
    return 0.55 * Math.sin(TAU * t / LOOP) +
           0.22 * Math.sin(TAU * 2 * t / LOOP + 1.1);
  }

  function flashAt(t) {
    /* три разряда внутри цикла; каждый — сумма двух затухающих
       экспонент (основной удар + повторный), с мерцанием */
    var starts = [1.35, 4.80, 7.90];
    var sum = 0;
    for (var i = 0; i < starts.length; i++) {
      var dt = t - starts[i];
      if (dt < 0) { continue; }
      var a = Math.exp(-3.4 * dt);
      var b = 0.85 * Math.exp(-6.0 * dt);
      var flick = 0.62 + 0.38 * Math.abs(Math.sin(62 * dt));
      sum += Math.max(a, b) * flick;
    }
    return Math.min(1, sum);
  }

  /* =========================================================
     3. КАПЛИ: аналитическая траектория (u = фаза падения)
     ========================================================= */
  function buildBeads() {
    beads.length = 0;
    var n = Math.round(clamp((W * H) / 24000, 26, 64));
    for (var i = 0; i < n; i++) {
      beads.push({
        x0: rnd(-20, W + 20),
        r0: rnd(1.8, 6.8),
        period: rng() < 0.5 ? 5 : 10,       /* 5 и 10 делят LOOP */
        phase: rng(),
        gamma: rnd(1.55, 3.2),              /* ускорение стекания */
        wobA: rnd(1.2, 6.5),                /* петляние по стеклу */
        wobK: rnd(1.0, 3.0),
        wobP: rnd(0, TAU),
        drift: rnd(12, 46)                  /* снос ветром */
      });
    }
  }

  /* Позиция капли для фазы u (0..1). Чистая функция -> цикл цел.
     y(u) = -r + u^gamma * span        (медленный старт, разгон)
     x(u) = x0 + A*sin(2pi*k*u+p) + drift*wind*u^1.25 */
  function beadState(b, u, wind) {
    var grow = 1 + 0.55 * Math.min(1, u * 1.35);
    var r = b.r0 * grow;
    var span = H + r * 2.6;
    var y = -r + Math.pow(u, b.gamma) * span;
    var wob = b.wobA * Math.sin(TAU * b.wobK * u + b.wobP);
    var x = b.x0 + wob + b.drift * wind * Math.pow(u, 1.25);
    var speed = b.gamma * Math.pow(u, b.gamma - 1) * span / b.period;
    var off = (y < -r * 4) || (y > H + r * 4);
    return { src: b, u: u, x: x, y: y, r: r, speed: speed, off: off, hidden: false };
  }

  function collectBeads(t, wind) {
    var list = [];
    var i, j;

    for (i = 0; i < beads.length; i++) {
      var b = beads[i];
      var u = ((t / b.period) + b.phase) % 1;
      list.push(beadState(b, u, wind));
    }

    /* Слияние капель с сохранением площади:
       r_new = sqrt(r1^2 + k * r2^2),  k = 1 - dist/(r1+r2)
       Позиции — чистые функции времени, значит и слияния
       периодичны: на 10.000 c картинка та же, что на 0.000 c. */
    for (i = 0; i < list.length; i++) {
      var A = list[i];
      if (A.hidden || A.off) { continue; }
      for (j = i + 1; j < list.length; j++) {
        var B = list[j];
        if (B.hidden || B.off) { continue; }
        var dx = A.x - B.x;
        var dy = A.y - B.y;
        var lim = (A.r + B.r) * 0.78;
        var d2 = dx * dx + dy * dy;
        if (d2 > lim * lim) { continue; }

        var dist = Math.sqrt(d2);
        var big = A.r >= B.r ? A : B;
        var small = A.r >= B.r ? B : A;
        var k = 1 - dist / (A.r + B.r + 0.001);
        big.r = Math.sqrt(big.r * big.r + Math.max(0.15, k) * small.r * small.r);
        small.hidden = true;   /* растворилась в большой */
      }
    }

    list.sort(function (p, q) { return p.r - q.r; });   /* крупные — сверху */
    return list;
  }

  /* =========================================================
     2. ДОЖДЬ В ВОЗДУХЕ (за стеклом), наклон от ветра
     ========================================================= */
  function buildAirLines() {
    airLines.length = 0;
    var n = Math.round(clamp(W / 16, 30, 150));
    for (var i = 0; i < n; i++) {
      airLines.push({
        x0: rnd(-90, W + 90),
        len: rnd(10, 34),
        period: rng() < 0.5 ? 2.5 : 5,   /* оба делят LOOP */
        phase: rng(),
        speedK: rnd(0.7, 1.4),
        alpha: rnd(0.05, 0.16),
        wide: rnd(0.6, 1.6)
      });
    }
  }

  function drawAirRain(t, wind) {
    ctx.save();
    ctx.lineCap = "round";
    for (var i = 0; i < airLines.length; i++) {
      var L = airLines[i];
      var u = ((t / L.period) + L.phase) % 1;
      var y = -60 + u * (H + 120);
      var x = L.x0 + wind * 240 * (y / H);
      var ex = x + wind * L.len * 1.9;
      var ey = y + L.len * L.speedK;

      ctx.strokeStyle = "rgba(190,220,255," + L.alpha.toFixed(3) + ")";
      ctx.lineWidth = L.wide;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(ex, ey);
      ctx.stroke();
    }
    ctx.restore();
  }

  /* =========================================================
     1-бис. ГОРОД НА ЭКРАНЕ + подсветка молнией
     ========================================================= */
  function drawCity(flash, panX, panY) {
    cityX = -cityPad + panX;
    cityY = -cityPad + panY;

    ctx.drawImage(cityBlur, cityX, cityY);

    if (flash > 0.001) {
      /* молния освещает здания и зажигает окна сильнее */
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      ctx.globalAlpha = Math.min(1, flash * 0.85);
      ctx.drawImage(cityBlur, cityX, cityY);
      ctx.restore();
    }
  }

  /* =========================================================
     3-бис. СЛЕДЫ КАПЕЛЬ (мокрая дорожка над каплей)
     ========================================================= */
  function drawTrails(list, wind) {
    ctx.save();
    ctx.lineCap = "round";

    for (var i = 0; i < list.length; i++) {
      var st = list[i];
      if (st.hidden || st.off || st.u < 0.06) { continue; }

      var b = st.src;
      var pts = [];
      for (var s = 1; s <= 6; s++) {
        var uu = st.u - s * 0.014;
        if (uu <= 0) { break; }
        pts.push(beadState(b, uu, wind));
      }
      if (pts.length < 2) { continue; }

      /* тонкий след */
      for (var p = 0; p < pts.length - 1; p++) {
        var A = pts[p];
        var B = pts[p + 1];
        var fade = 1 - p / pts.length;
        ctx.beginPath();
        ctx.moveTo(A.x, A.y);
        ctx.lineTo(B.x, B.y);
        ctx.lineWidth = Math.max(0.7, st.r * 1.15 * fade);
        ctx.strokeStyle = "rgba(176,208,240," + (0.10 * fade).toFixed(3) + ")";
        ctx.stroke();
      }

      /* широкая размытая «мокрая полоса» */
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (var q = 1; q < pts.length; q++) { ctx.lineTo(pts[q].x, pts[q].y); }
      ctx.strokeStyle = "rgba(140,180,220,0.045)";
      ctx.lineWidth = Math.max(1.4, st.r * 2.6);
      ctx.stroke();
    }
    ctx.restore();
  }

  /* =========================================================
     ПРЕЛОМЛЕНИЕ: капля = линза
     Вырезаем кусок размытого города (окно sw = 2r/mag),
     переворачиваем (scale(-1,-1)) и растягиваем на 2r.
     ========================================================= */
  function drawBead(st, flash) {
    var x = st.x, y = st.y, r = st.r;
    if (r < 0.6) { return; }

    var stretch = clamp(st.speed / 1400, 0, 0.6);
    var rx = r * (1 - stretch * 0.28);
    var ry = r * (1 + stretch * 0.34);

    var sx = x - cityX;
    var sy = y - cityY;
    var mag = 2.1;
    var sw = (2 * rx) / mag;
    var sh = (2 * ry) / mag;

    /* тело линзы */
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
    ctx.clip();
    ctx.translate(x, y);
    ctx.scale(-1, -1);   /* линза даёт обратное (перевёрнутое) изображение */
    ctx.drawImage(cityBlur, sx - sw * 0.5, sy - sh * 0.5, sw, sh,
                  -rx, -ry, rx * 2, ry * 2);
    ctx.restore();

    /* стеклянный объём + кромка */
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
    var lg = ctx.createRadialGradient(
      x - rx * 0.36, y - ry * 0.42, Math.max(0.4, r * 0.12),
      x, y, Math.max(rx, ry) * 1.05
    );
    lg.addColorStop(0, "rgba(255,255,255," + (0.34 + flash * 0.42).toFixed(3) + ")");
    lg.addColorStop(0.42, "rgba(196,224,255,0.10)");
    lg.addColorStop(1, "rgba(90,140,210," + (0.05 + flash * 0.14).toFixed(3) + ")");
    ctx.fillStyle = lg;
    ctx.fill();

    ctx.lineWidth = Math.max(0.5, r * 0.16);
    ctx.strokeStyle = "rgba(190,226,255," + (0.30 + flash * 0.45).toFixed(3) + ")";
    ctx.stroke();
    ctx.restore();

    /* острый блик — при молнии вспыхивает */
    if (r > 1.6) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(x - rx * 0.34, y - ry * 0.40, Math.max(0.35, r * 0.17), 0, TAU);
      ctx.fillStyle = "rgba(255,255,255," + (0.50 + flash * 0.50).toFixed(3) + ")";
      ctx.fill();
      ctx.restore();
    }
  }

  /* =========================================================
     5. ПОСТ-ОБРАБОТКА: film grain + виньетка
     ========================================================= */
  function buildGrain() {
    grainTiles.length = 0;
    grainPatterns.length = 0;
    var size = 96;

    for (var i = 0; i < 4; i++) {
      var cv = document.createElement("canvas");
      cv.width = size;
      cv.height = size;
      var g = cv.getContext("2d");
      var img = g.createImageData(size, size);
      var d = img.data;
      for (var p = 0; p < d.length; p += 4) {
        var v = 128 + Math.round((rng() - 0.5) * 150);
        d[p] = v; d[p + 1] = v; d[p + 2] = v; d[p + 3] = 46;
      }
      g.putImageData(img, 0, 0);
      grainTiles.push(cv);
    }

    for (var k = 0; k < grainTiles.length; k++) {
      grainPatterns.push(ctx.createPattern(grainTiles[k], "repeat"));
    }
  }

  function drawGrain(t) {
    if (!grainPatterns.length) { return; }

    /* 40 «щелчков» зерна за цикл -> 10 c замыкается ровно (40 % 4 === 0) */
    var idx = Math.floor((t / LOOP) * 40) % grainPatterns.length;

    ctx.save();
    ctx.globalCompositeOperation = "overlay";
    ctx.globalAlpha = 0.55;
    ctx.scale(2, 2);                     /* укрупняем зерно */
    ctx.fillStyle = grainPatterns[idx];
    ctx.fillRect(0, 0, W / 2, H / 2);
    ctx.restore();
  }

  function drawVignette() {
    if (!vignetteGrad) { return; }
    ctx.save();
    ctx.fillStyle = vignetteGrad;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }

  /* =========================================================
     КАДР
     ========================================================= */
  function render(t) {
    var wind = windAt(t);
    var flash = flashAt(t);
    var panX = 20 * Math.sin(TAU * t / LOOP);
    var panY = 10 * Math.sin(TAU * 2 * t / LOOP + 0.7);

    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";

    /* 1. город за стеклом (уже размытый, 1 drawImage) */
    drawCity(flash, panX, panY);

    /* 2. дождь в воздухе */
    drawAirRain(t, wind);

    /* 3. капли на стекле: следы -> линзы */
    var list = collectBeads(t, wind);
    drawTrails(list, wind);
    for (var i = 0; i < list.length; i++) {
      if (list[i].hidden || list[i].off) { continue; }
      drawBead(list[i], flash);
    }

    /* 4. вспышка по стеклу */
    if (flash > 0.001 && flashGrad) {
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      ctx.globalAlpha = Math.min(0.30, flash * 0.24);
      ctx.fillStyle = flashGrad;
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
    }

    /* 5. зерно + виньетка */
    drawGrain(t);
    drawVignette();
  }

  /* =========================================================
     DELTA TIME: анимация не зависит от FPS
     simTime += dt  — при 60 Гц и 120 Гц время идёт одинаково,
     картинка на экране одна и та же.
     ========================================================= */
  var simTime = 0;
  var lastNow = 0;

  function frame(now) {
    if (!lastNow) { lastNow = now; }
    var dt = (now - lastNow) / 1000;
    lastNow = now;

    if (!(dt > 0)) { dt = 0; }
    if (dt > 0.1) { dt = 0.1; }   /* защита от «замирания» вкладки */

    simTime += dt;
    render(simTime % LOOP);       /* 10.000 c === 0.000 c */

    requestAnimationFrame(frame);
  }

  /* =========================================================
     RESIZE
     ========================================================= */
  function resize() {
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    W = Math.max(1, Math.floor(window.innerWidth));
    H = Math.max(1, Math.floor(window.innerHeight));

    canvas.width = Math.floor(W * DPR);
    canvas.height = Math.floor(H * DPR);
    canvas.style.width = W + "px";
    canvas.style.height = H + "px";
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);

    /* градиенты зависят от размера — пересоздаём */
    flashGrad = ctx.createLinearGradient(0, 0, 0, H);
    flashGrad.addColorStop(0, "rgba(150,192,255,0.95)");
    flashGrad.addColorStop(0.55, "rgba(110,150,220,0.35)");
    flashGrad.addColorStop(1, "rgba(40,60,110,0)");

    vignetteGrad = ctx.createRadialGradient(
      W * 0.5, H * 0.46, Math.min(W, H) * 0.28,
      W * 0.5, H * 0.46, Math.max(W, H) * 0.78
    );
    vignetteGrad.addColorStop(0, "rgba(0,0,0,0)");
    vignetteGrad.addColorStop(0.62, "rgba(0,0,0,0.28)");
    vignetteGrad.addColorStop(1, "rgba(0,0,0,0.82)");

    buildCity();
    buildBeads();
    buildAirLines();
    buildGrain();
  }

  var resizeTimer = 0;
  window.addEventListener("resize", function () {
    if (resizeTimer) { clearTimeout(resizeTimer); }
    resizeTimer = setTimeout(resize, 160);
  });

  resize();
  requestAnimationFrame(frame);
})();