/* Kiosko · Alta de pedido más clara (Alex, 2026-11-13: "para una persona ajena no es intuitivo").
   Lo que pasó con las 24 mesas: puso el total en el campo grande de arriba y el alta no avanzaba porque faltaba
   "Precio después de promociones, por pieza", cuyo ejemplo "105.00" parecía un dato ya puesto, y el botón gris no
   decía qué faltaba. Cambios (solo en nueva/):
   1. Pasos en el orden en que se piensa: ① qué compraste (renglones) y ② cuánto se cobró a tu tarjeta (abajo).
   2. Ejemplos que se ven como ejemplos ("Ej. 105", tenues) y textos claros.
   3. "Dar de alta" siempre se puede tocar: si falta algo, lo marca en rojo, dice qué es y lleva a ese campo.
   4. Con UN solo producto, el precio por pieza sale solo (total ÷ piezas): con un producto el costo real es
      exactamente eso. Si se escribe a mano, se respeta. Con dos o más productos se pide en cada uno.
   armar-nueva.py lo copia a ocosingo/nueva/ y pone los ganchos en el alta de analisis.html. */
(function () {
  'use strict';
  var K = window.KIOSKO;
  if (!K) return;
  var $ = function (id) { return document.getElementById(id); };
  var num = function (v) { var n = parseFloat(String(v == null ? '' : v).replace(/[^0-9.\-]/g, '')); return isFinite(n) ? n : 0; };
  var filas = function () { return K.alta && K.alta.filas ? K.alta.filas() : []; };

  var css = document.createElement('style');
  css.textContent = [
    '#p-alta input::placeholder{opacity:.4;font-style:italic}',
    '#p-alta .falta{outline:2px solid var(--rojo,#d1342f);outline-offset:2px;border-radius:var(--r-sm,8px)}',
    '#p-alta .falta-msg{color:var(--rojo-ink,#b42318);font-weight:700;font-size:13px;margin-top:4px}',
    '#p-alta .paso{display:flex;align-items:center;gap:10px;margin:26px 0 4px}',
    '#p-alta .paso:first-of-type{margin-top:8px}',
    '#p-alta .paso b{display:grid;place-items:center;width:28px;height:28px;border-radius:50%;background:var(--verde,#1D9E75);color:#fff;font-size:14px;flex:none}',
    '#p-alta .paso h2{margin:0}',
    '#p-alta .auto-nota{color:var(--verde-ink,#0B6B4D);font-weight:600}',
    '#b-alta.incompleto{opacity:.75}',
    '#p-alta .fecha-chip input{min-width:9.5em}',
    '#b-alta.enviando{cursor:progress}',
    '#p-alta .dif-fila{font-size:12px;color:var(--tenue,#5f6368);margin-top:6px}',
    '#p-alta .dif-fila.pend{color:var(--rojo-ink,#b42318);font-weight:700}',
    '#aviso-dif{margin-top:12px;padding:12px 14px;border-radius:var(--r-sm,8px);background:#fff4e5;color:#7a3b00;font-size:14px;line-height:1.4}',
    '#aviso-dif.ok{background:transparent;color:inherit;padding:6px 0 0;font-size:13px}',
    '#aviso-dif .acc{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}',
  ].join('\n');
  document.head.appendChild(css);

  // ---- 1. Pasos y orden: el total de la tarjeta va DESPUÉS de los productos ----
  (function ordenar() {
    var cuerpo = $('alta-cuerpo'), agregar = $('agregar'), hero = cuerpo && cuerpo.querySelector('.hero');
    var h2 = cuerpo && cuerpo.querySelector('h2');
    if (!cuerpo || !agregar || !hero || !h2) return;
    var p1 = document.createElement('div');
    p1.className = 'paso'; p1.innerHTML = '<b>1</b><h2>Qué compraste</h2>';
    h2.parentNode.replaceChild(p1, h2);
    var p2 = document.createElement('div');
    p2.className = 'paso'; p2.innerHTML = '<b>2</b><h2>Cuánto se cobró a tu tarjeta</h2>';
    var ayuda = document.createElement('p');
    ayuda.className = 'tenue'; ayuda.style.margin = '0 0 12px';
    ayuda.textContent = 'El total del cargo de todo el pedido, con envío e impuestos. La diferencia con lo que dice la tienda se reparte sola entre las piezas.';
    agregar.parentNode.insertBefore(p2, agregar.nextSibling);
    p2.parentNode.insertBefore(ayuda, p2.nextSibling);
    ayuda.parentNode.insertBefore(hero, ayuda.nextSibling);
    hero.style.marginBottom = '0';
    var lb = hero.querySelector('.lb'); if (lb) lb.textContent = 'Total cobrado a tu tarjeta (todo el pedido)';
    var pg = $('pagado'); if (pg) pg.placeholder = 'Ej. 2400';
  })();

  // ---- 2. Cada renglón: textos y ejemplos ----
  function fila(f) {
    var lab = f.costo && f.costo.closest('.campo');
    var s = lab && lab.querySelector('span');
    if (s) s.textContent = 'Precio por pieza que te cobró la tienda (ya con descuentos)';
    if (f.costo) {
      f.costo.placeholder = 'Ej. 105';
      // Manual o automático lo decide autoPrecio comparando con el último valor que puso él (Codex: un aviso aquí
      // corría DESPUÉS de calcular y volvía "manual" el valor recién recalculado al borrar el campo).
    }
    if (f.lista) f.lista.placeholder = 'Ej. 149.99';
    if (f.desc) f.desc.placeholder = 'Ej. Mesa plegable 1.80 m';
    f.el.addEventListener('input', function (e) { quitarFalta(e.target); });
    f.el.addEventListener('click', function (e) { if (e.target.closest('.chip')) quitarFalta(f.chips); });
  }
  function nota(f, texto) {
    var lab = f.costo && f.costo.closest('.campo');
    if (!lab) return;
    var n = lab.querySelector('.auto-nota');
    if (!n) { n = document.createElement('small'); n.className = 'auto-nota'; lab.appendChild(n); }
    n.textContent = texto;
  }

  // ---- 4. Un solo producto: precio por pieza = total ÷ piezas (gancho al inicio de calcular) ----
  function autoPrecio() {
    var fs = filas(), pagado = num($('pagado') && $('pagado').value);
    // Si el valor ya no es el que puso el cálculo, lo escribió la persona: se respeta (calcular corre antes que
    // el aviso del campo, por eso no basta con el evento).
    fs.forEach(function (f) { if (f.costoAuto && f.costo.value !== f.costoAutoValor) { f.costoAuto = false; nota(f, ''); } });
    if (fs.length === 1) {
      var f = fs[0], q = Math.round(num(f.q.value));
      if (pagado > 0 && q > 0 && (!f.costo.value || f.costoAuto)) {
        f.costo.value = (Math.round(pagado / q * 100) / 100).toFixed(2);
        f.costoAuto = true; f.costoAutoValor = f.costo.value;
        nota(f, 'Calculado: total ÷ ' + q + (q === 1 ? ' pieza' : ' piezas') + '. Cámbialo si quieres.');
        quitarFalta(f.costo);
      } else if (f.costoAuto && !(pagado > 0 && q > 0)) {
        f.costo.value = ''; f.costoAuto = false;
      }
      if (!f.costo.value && !f.costoAuto) nota(f, 'Si es el único producto del pedido, puedes dejarlo vacío: sale del total del paso 2.');
      else if (!f.costoAuto) nota(f, '');
      return;
    }
    fs.forEach(function (f) {
      if (!f.costoAuto) return;
      f.costo.value = ''; f.costoAuto = false;
      nota(f, 'Con varios productos, escribe el precio por pieza de cada uno.');
    });
  }

  // ---- 3. Qué falta: se marca, se dice y se lleva ahí (gancho al tocar "Dar de alta") ----
  function marcar(el, faltan, texto) { if (!el) return; el.classList.add('falta'); faltan.push({ el: el, texto: texto }); }
  function quitarFalta(el) {
    if (!el || !el.classList) return;
    var c = el.closest ? (el.closest('.falta') || el) : el;
    c.classList.remove('falta');
    if (el.id === 'pagado' || (c.contains && c.contains($('pagado')))) { var h = $('p-alta').querySelector('.hero'); if (h) h.classList.remove('falta'); }
  }
  function listo() {
    document.querySelectorAll('#p-alta .falta').forEach(function (e) { e.classList.remove('falta'); });
    var faltan = [];
    filas().forEach(function (f, i) {
      var n = filas().length > 1 ? ' (producto ' + (i + 1) + ')' : '';
      if (f.modelo && !String(f.color || '').trim()) marcar(f.el.querySelector('.ac-caja'), faltan, 'Elige el color' + n);
      if (!f.desc.value.trim()) marcar(f.desc, faltan, 'Falta el nombre del producto' + n);
      if (!f.cat.value.trim()) marcar(f.chips, faltan, 'Elige la categoría' + n);
      if (!(Math.round(num(f.q.value)) > 0)) marcar(f.q.closest('.step') || f.q, faltan, 'Faltan las piezas' + n);
      if (!(num(f.costo.value) > 0)) marcar(f.costo.closest('.money') || f.costo, faltan, 'Falta el precio por pieza que te cobró la tienda' + n);
    });
    if (!(num($('pagado').value) > 0)) marcar($('p-alta').querySelector('.hero'), faltan, 'Falta el total que se cobró a tu tarjeta (paso 2)');
    else if (pendienteDif()) marcar($('p-alta').querySelector('.hero'), faltan, 'Confirma el cargo total: no coincide con la suma de los productos (paso 2)');
    if (!faltan.length) return true;
    var s = $('abot-s');
    if (s) s.textContent = faltan[0].texto + (faltan.length > 1 ? ' · y ' + (faltan.length - 1) + ' más' : '');
    var el = faltan[0].el;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    var foco = el.matches && el.matches('input') ? el : el.querySelector && el.querySelector('input:not([type=hidden]):not([readonly]),button');
    if (foco) setTimeout(function () { try { foco.focus({ preventScroll: true }); } catch (e) {} }, 350);
    return false;
  }
  var pg = $('pagado');
  if (pg) pg.addEventListener('input', function () { quitarFalta(pg); });

  // ---- 5. Cargo que no cuadra con la suma (Alex, 2026-11-22; revisado con Codex) ----
  // Caso real: 8 sillas a $234.75 (suma $1,878) y se capturó $939, el cargo de un solo set. Solo salía un aviso en
  // letra chica y el costo quedaba en $117.38. Si el cargo difiere más de LIMITE de la suma, hay que corregirlo o
  // confirmarlo; la confirmación vale solo para esa suma y ese cargo. Se dice "diferencia": la app no sabe la causa.
  var LIMITE = 0.10, confirmado = '', ultimo = { suma: 0, pagado: 0, piezas: 0 };
  var r2 = function (n) { return Math.round((Number(n) || 0) * 100) / 100; };
  var mx = function (n) { var v = r2(n), e = Math.abs(v % 1) < 0.005;
    return '$' + Math.abs(v).toLocaleString('es-MX', { minimumFractionDigits: e ? 0 : 2, maximumFractionDigits: e ? 0 : 2 }); };
  var clave = function () { return Math.round(ultimo.suma * 100) + '|' + Math.round(ultimo.pagado * 100); };
  function difGrande() { var s = ultimo.suma, p = ultimo.pagado; return s > 0 && p > 0 && Math.abs(p - s) / s > LIMITE; }
  function pendienteDif() { return difGrande() && confirmado !== clave(); }
  function cuentaSuma() {
    var fs = filas();
    if (fs.length === 1) return mx(ultimo.suma) + ' = ' + Math.round(num(fs[0].q.value)) + ' × ' + mx(num(fs[0].costo.value));
    return mx(ultimo.suma) + ' de ' + fs.length + ' productos';
  }
  function pintarAviso() {
    var hero = $('p-alta') && $('p-alta').querySelector('.hero'), lb = $('hero-lb');
    if (!hero || !lb) return;
    var av = $('aviso-dif');
    if (!difGrande()) { if (av) av.remove(); return; }
    if (!av) { av = document.createElement('div'); av.id = 'aviso-dif'; lb.parentNode.insertBefore(av, lb.nextSibling); }
    var s = ultimo.suma, p = ultimo.pagado, pct = Math.round(Math.abs(p - s) / s * 100);
    var txt = 'El cargo de ' + mx(p) + ' es ' + pct + ' % ' + (p < s ? 'menor' : 'mayor') + ' que la suma de los productos (' + cuentaSuma() + ').';
    if (!pendienteDif()) { av.className = 'ok'; av.textContent = txt + ' Confirmaste que el cargo fue ' + mx(p) + '.'; return; }
    av.className = '';
    av.innerHTML = '';
    var t = document.createElement('div'); t.textContent = txt + ' Comprueba el cargo total del pedido en tu tarjeta.'; av.appendChild(t);
    var acc = document.createElement('div'); acc.className = 'acc';
    var b1 = document.createElement('button'); b1.type = 'button'; b1.className = 'btn claro'; b1.textContent = 'Corregir el total';
    b1.addEventListener('click', function () { var pg = $('pagado'); if (pg) { pg.focus(); if (pg.select) pg.select(); } });
    var b2 = document.createElement('button'); b2.type = 'button'; b2.className = 'btn claro'; b2.textContent = 'Sí, el cargo fue ' + mx(p);
    b2.addEventListener('click', function () { confirmado = clave(); quitarFalta(hero); if (K.alta && K.alta.calcular) K.alta.calcular(); });
    acc.appendChild(b1); acc.appendChild(b2); av.appendChild(acc);
  }
  // Gancho al final de calcular() (después de estado()).
  function despues(suma, pagado, piezas, factor) {
    ultimo = { suma: suma, pagado: pagado, piezas: piezas };
    var hay = suma > 0 && pagado > 0, dif = r2(pagado - suma), dp = $('dif-pill'), lb = $('hero-lb');
    // Formulario vacío (pedido nuevo o recién dado de alta): la confirmación anterior ya no vale (Codex, 2026-11-22).
    if (!hay) confirmado = '';
    if (hay) {
      if (dp) dp.textContent = dif === 0 ? 'Sin diferencia' : (dif > 0 ? '+' : '−') + mx(dif) + ' de diferencia';
      if (lb) lb.textContent = dif === 0 ? 'El cargo coincide con la suma de los productos.'
        : 'La diferencia de ' + mx(dif) + ' se reparte entre las ' + piezas + (piezas === 1 ? ' pieza' : ' piezas') + ', en proporción al precio de cada una.';
    }
    var pend = pendienteDif();
    filas().forEach(function (f) {
      var c = num(f.costo.value);
      if (!hay || !(c > 0) || !f.calculo || f.calculo.classList.contains('vacio')) return;
      var d = document.createElement('div'); d.className = 'dif-fila' + (pend ? ' pend' : '');
      d.textContent = 'Precio de la plataforma: ' + mx(c) + ' por pieza · costo repartido: ' + mx(c * factor) + ' por pieza' + (pend ? ' · pendiente de confirmar el cargo' : '');
      f.calculo.appendChild(d);
    });
    pintarAviso();
    if (pend && !($('b-alta') && $('b-alta').disabled)) {
      var b = $('b-alta'), s = $('abot-s');
      if (b) b.classList.add('incompleto');
      if (s) s.textContent = 'Falta confirmar el cargo total';
    }
  }

  // Mientras se envía (el botón solo se deshabilita al enviar), avisar antes de cerrar o recargar la página:
  // las fotos que falten no se suben.
  window.addEventListener('beforeunload', function (e) {
    var b = $('b-alta');
    if (b && b.disabled && b.textContent === 'Guardando…') { e.preventDefault(); e.returnValue = ''; }
  });

  K.altaClaro = { fila: fila, autoPrecio: autoPrecio, listo: listo, despues: despues };
})();
