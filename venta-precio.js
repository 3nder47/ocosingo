/* Kiosko 14.10 · Hoja de venta: precio acordado, cantidad, entrega y resumen (Alex, 2026-12-06; diseño y plan revisados
   por Codex: cerebro/.../kiosko-revision-hoja-codex-2026-12-06.md).
   - Precio por pieza: "Precio vigente", "Al costo" u "Otro precio" (siempre visible; antes desaparecía si costo ≥ precio).
   - Cantidad (− n +) hasta la existencia de la variante. Una venta de N piezas: el servidor registra N filas o ninguna.
   - Entrega: "Recoge en tienda" (sin envío ni moto) o "Envío" (aparecen el cobro de envío y el costo del motomandado).
   - Resumen al momento: total al cliente, lo que le toca a Alex (su costo, cuando vende otra persona) y la ganancia.
   Regla de Alex (2026-12-06): cuando su hermana vende mercancía de Alex, a Alex solo le paga el costo; el precio lo pone
   ella. Por debajo del costo se avisa y se vuelve a confirmar.
   Se carga al final (después de inicio-simple.js) y envuelve funciones globales, como los demás módulos de pagina/.
   armar-nueva.py pone los ganchos en app.js (datos de la venta, descuento local de la existencia y deshacer). */
(function () {
  'use strict';
  if (typeof state === 'undefined' || typeof pintarVenta !== 'function') return;

  var MAX = 50;
  var c100 = function (x) { return Math.round((Number(x) || 0) * 100) / 100; };
  var num = function (s) { var x = Number(coma(s)); return isFinite(x) ? x : 0; };
  var signo = function (x) { return (x < 0 ? '−$' : '$') + money(Math.abs(x)); };
  function tope() { var p = state.producto; return Math.max(1, Math.min(MAX, Number(p && p.stock) || 1)); }
  function piezas() { return Math.max(1, Math.min(Math.round(Number(state.cantidad) || 1), tope())); }
  function costo() { return Number(state.producto && state.producto.costoFinal) || 0; }
  // Mercancía de Alex vendida por otra persona: a Alex le toca el costo por pieza (regla 2 del servidor).
  function aAlex() { var p = state.producto; return !!p && !esDeIrene(p) && state.vendedor && state.vendedor !== 'Alex'; }
  function tipoApi() { return state.precioTipo === 'costo' ? 'costo' : state.precioTipo === 'otro' ? 'acordado' : 'vigente'; }

  // ---- Cálculos (por pieza y totales) ----
  precioVenta = function () {
    var p = state.producto;
    if (state.precioTipo === 'costo') return costo();
    if (state.precioTipo === 'otro') return c100(num(state.precioOtro));
    return Number(p && p.precio) || 0;
  };
  gananciaEst = function () {
    var extra = Number(state.cobro) || 0, g = Number(state.gastos) || 0;
    return c100(piezas() * (precioVenta() - costo()) + extra - g);
  };
  transferEst = function () {
    var p = state.producto, extra = Number(state.cobro) || 0, g = Number(state.gastos) || 0;
    if (esDeIrene(p) || state.vendedor !== 'Alex' || state.metodo !== 'Efectivo a Irene') return null;
    return c100(piezas() * precioVenta() + extra - g);
  };
  // Lo que confirmarVenta agrega a la venta (gancho en armar-nueva.py). El precio va siempre: se honra el que se vio.
  window.knVentaExtra = function () {
    return { cantidad: piezas(), tipoPrecio: tipoApi(), entrega: state.entrega || '', precioVenta: precioVenta() };
  };
  window.knPiezas = piezas;

  // ---- Estado de la hoja: se reinicia al abrir (no al cerrar: confirmarVenta cierra antes de mostrar el resultado) ----
  var abrirBase = abrirVenta;
  abrirVenta = function () {
    if (!state._knReg) { state.cantidad = 1; state.entrega = null; state.precioOtro = ''; }
    return abrirBase.apply(this, arguments);
  };

  // ---- Bloque de precio, cantidad y entrega (paso 1) ----
  function opt(on, onclick, texto) {
    return '<button type="button" class="opt' + (on ? ' on' : '') + '" onclick="' + onclick + '">' + texto + '</button>';
  }
  function bloqueHTML() {
    var p = state.producto, t = state.precioTipo, n = piezas(), max = tope();
    var h = '<div class="field" id="kn-vp-precio"><label>Precio por pieza</label><div class="opts kn-opts3" data-p="1">' +
      opt(t !== 'costo' && t !== 'otro', "knTipo('normal')", 'Precio vigente · $' + precio(p.precio)) +
      opt(t === 'costo', "knTipo('costo')", 'Al costo · $' + precio(costo())) +
      opt(t === 'otro', "knTipo('otro')", 'Otro precio') + '</div>';
    if (t === 'otro') {
      h += '<div class="money kn-otro"><span>$</span><input id="kn-otro" type="text" inputmode="decimal" autocomplete="off" ' +
        'placeholder="Ej. 950" aria-label="Precio acordado por pieza" value="' + esc(state.precioOtro || '') + '" oninput="knOtro(this.value)"></div>' +
        '<small class="kn-ayuda">Precio acordado con el cliente. Aplica solo a esta venta.</small>';
    }
    h += '</div>';
    h += '<div class="field" id="kn-vp-cant"><label>Cantidad</label><div class="kn-cant">' +
      '<button type="button" class="kn-cant-b" aria-label="Una pieza menos" onclick="knCant(-1)"' + (n <= 1 ? ' disabled' : '') + '>−</button>' +
      '<b class="num" id="kn-cant-n" aria-live="polite">' + n + '</b>' +
      '<button type="button" class="kn-cant-b" aria-label="Una pieza más" onclick="knCant(1)"' + (n >= max ? ' disabled' : '') + '>+</button>' +
      '<small>' + (Number(p.stock) || 0) + (Number(p.stock) === 1 ? ' disponible' : ' disponibles') + '</small></div></div>';
    h += '<div class="field" id="kn-vp-ent"><label>Entrega</label><div class="opts" data-p="1">' +
      opt(state.entrega === 'recoge', "knEntrega('recoge')", 'Recoge en tienda') +
      opt(state.entrega === 'envio', "knEntrega('envio')", 'Envío') + '</div></div>';
    return h;
  }
  function campoDe(id) { var i = document.getElementById(id); return i && i.closest('.field'); }
  function pintarBloque() {
    var b = document.getElementById('kn-vp');
    if (b) b.innerHTML = bloqueHTML();
    var envio = state.entrega === 'envio';
    var et = { cobro: 'Cobro de envío al cliente (opcional)', gastos: 'Costo del motomandado (opcional)' };
    ['cobro', 'gastos'].forEach(function (id) {
      var f = campoDe(id);
      if (!f) return;
      f.classList.toggle('kn-oculto', !envio);
      var l = f.querySelector('label'); if (l) l.textContent = et[id];
    });
  }
  function decorarPaso1(body) {
    var viejo = body.querySelector('.opts[data-p]:not(.kn-opts3)');
    if (viejo && viejo.closest('.field')) viejo.closest('.field').remove();   // el selector de precio de la base
    var metodo = body.querySelector('button[onclick^="setMetodo"]'), fm = metodo && metodo.closest('.field');
    var cont = document.createElement('div');
    cont.id = 'kn-vp';
    if (fm && fm.parentNode) fm.parentNode.insertBefore(cont, fm.nextSibling);
    else { var c = document.getElementById('calc'); body.insertBefore(cont, c || null); }
    pintarBloque();
    pintarCalc();
  }

  window.knTipo = function (t) {
    buzz(); state.precioTipo = t; pintarBloque(); pintarCalc();
    if (t === 'otro') { var i = document.getElementById('kn-otro'); if (i) i.focus(); }
  };
  setPrecioTipo = function (t) { window.knTipo(t === 'costo' ? 'costo' : 'normal'); };
  window.knOtro = function (v) {
    state.precioOtro = v;
    var i = document.getElementById('kn-otro'); if (i) i.classList.remove('kn-falta');
    pintarCalc();
  };
  window.knCant = function (d) {
    var n = Math.max(1, Math.min(tope(), piezas() + d));
    if (n === piezas()) return;
    buzz(); state.cantidad = n;
    var i = document.getElementById('kn-otro'), foco = document.activeElement === i;
    pintarBloque(); pintarCalc();
    if (foco) { i = document.getElementById('kn-otro'); if (i) i.focus(); }
  };
  window.knEntrega = function (e) {
    buzz(); state.entrega = e;
    if (e === 'recoge') {
      state.cobro = ''; state.gastos = '';
      ['cobro', 'gastos'].forEach(function (id) { var i = document.getElementById(id); if (i) i.value = ''; });
    }
    var f = document.getElementById('kn-vp-ent'); if (f) f.classList.remove('kn-falta-f');
    pintarBloque(); pintarCalc();
  };

  // ---- Resumen (sustituye "Ganancia estimada") ----
  function fila(et, val, cls) { return '<div class="kn-r' + (cls ? ' ' + cls : '') + '"><span>' + et + '</span><b class="num">' + val + '</b></div>'; }
  function resumenHTML() {
    var p = state.producto, n = piezas(), pv = precioVenta(), cs = costo();
    var extra = Number(state.cobro) || 0, g = Number(state.gastos) || 0, gan = gananciaEst(), t = transferEst();
    var h = fila(n > 1 ? 'Productos · ' + n + ' × $' + money(pv) : 'Precio', '$' + money(c100(n * pv)));
    if (extra) h += fila('Cobro de envío', '+$' + money(extra));
    if (extra || n > 1) h += fila('Total al cliente', '$' + money(c100(n * pv + extra)), 'kn-r-fuerte');
    if (g) h += fila('Motomandado', '−$' + money(g));
    if (aAlex()) h += fila('A Alex (costo) · ' + n + ' × $' + money(cs), '$' + money(c100(n * cs)));
    if (t != null) h += fila('Irene te pasa (con tu costo)', '$' + money(t));
    h += fila((state.vendedor === 'Alex' || esDeIrene(p) ? 'Ganancia' : 'Tu ganancia') + ' estimada', signo(gan), 'kn-r-total' + (gan < 0 ? ' kn-neg' : ''));
    if (pv > 0 && pv < cs) {
      h += '<div class="kn-bajo" role="alert"><b>Precio menor al costo</b>' +
        'Precio por pieza: $' + money(pv) + ' · Costo por pieza: $' + money(cs) + '. Pérdida: $' + money(c100(cs - pv)) + ' por pieza.' +
        (aAlex() ? ' A Alex le corresponde el costo: $' + money(cs) + ' por pieza.' : '') + '</div>';
    }
    return h;
  }
  pintarCalc = function () {
    var c = document.getElementById('calc');
    if (!c || !state.vendedor || !state.producto) return;
    c.className = 'calc kn-resumen';
    c.innerHTML = '<div class="kn-r-t">Resumen de la venta</div>' + resumenHTML();
  };

  // ---- Paso 2: la revisión con cantidad, tipo de precio, entrega y reparto ----
  var ETIQ = { costo: 'al costo · familia', otro: 'precio acordado' };
  function decorarPaso2(body) {
    var rv = body.querySelector('.review');
    if (!rv) return;
    var p = state.producto, n = piezas(), pv = precioVenta(), cs = costo(), gan = gananciaEst(), t = transferEst();
    var extra = Number(state.cobro) || 0, g = Number(state.gastos) || 0;
    var r = function (a, b, cls) { return '<div class="row ' + (cls || '') + '"><div class="t"><b>' + a + '</b></div><div class="v num">' + b + '</div></div>'; };
    var et = ETIQ[state.precioTipo] ? ' <small style="font-weight:700;color:var(--mango)">' + ETIQ[state.precioTipo] + '</small>' : '';
    rv.innerHTML =
      r('Precio por pieza', '$' + money(pv) + et) +
      r('Cantidad', n + (n === 1 ? ' pieza' : ' piezas')) +
      (n > 1 ? r('Productos', '$' + money(c100(n * pv))) : '') +
      r('Entrega', state.entrega === 'envio' ? 'Envío' : 'Recoge en tienda') +
      (extra ? r('Cobro de envío', '+$' + money(extra)) : '') +
      (extra || n > 1 ? r('Total al cliente', '$' + money(c100(n * pv + extra))) : '') +
      (g ? r('Motomandado', '−$' + money(g)) : '') +
      r('Costo', n > 1 ? n + ' × $' + money(cs) : '$' + money(cs)) +
      r('Vendedor', esc(state.vendedor)) +
      r('Pago', esc(state.metodo === 'Efectivo a Irene' ? (esDeIrene(p) ? 'Efectivo' : 'Efectivo a Irene') : (esDeIrene(p) ? 'Transferencia a Irene' : 'Transferencia a Alex'))) +
      (aAlex() ? r('A Alex (costo)', '$' + money(c100(n * cs))) : '') +
      (t != null ? r('Irene te transfiere', '$' + money(t) + ' <small style="font-weight:600;color:var(--muted)">incluye tu costo</small>') : '') +
      r((state.vendedor === 'Alex' || esDeIrene(p) ? 'Ganancia ' + (esDeIrene(p) ? 'Irene' : state.vendedor) : 'Tu ganancia'), signo(gan), 'total' + (gan < 0 ? ' kn-neg' : ''));
    if (pv > 0 && pv < cs && !body.querySelector('.kn-bajo')) {
      rv.insertAdjacentHTML('beforebegin', '<div class="kn-bajo" role="alert"><b>Precio menor al costo</b>Precio por pieza: $' + money(pv) +
        ' · Costo por pieza: $' + money(cs) + '. Pérdida: $' + money(c100(cs - pv)) + ' por pieza.' +
        (aAlex() ? ' A Alex le corresponde el costo: $' + money(cs) + ' por pieza.' : '') + '</div>');
      var hb = document.querySelector('#hold span'); if (hb) hb.textContent = 'Confirmar precio y registrar';
    }
    body.querySelectorAll('p').forEach(function (pp) {
      if (pp.textContent.indexOf('Se descuenta 1 pieza') < 0) return;
      pp.textContent = pp.textContent.replace(/Se descuenta 1 pieza del inventario( \(es la última\))?/,
        n === 1 ? 'Se descuenta 1 pieza del inventario' + (Number(p.stock) === 1 ? ' (es la última)' : '')
          : 'Se descuentan ' + n + ' piezas del inventario' + (n === Number(p.stock) ? ' (son las últimas)' : ''));
    });
  }

  var pintarBase = pintarVenta;
  pintarVenta = function () {
    var r = pintarBase.apply(this, arguments);
    if (state._knReg || !state.producto) return r;
    var body = document.getElementById('venta-body');
    if (!body) return r;
    if (state.paso === 1) decorarPaso1(body); else decorarPaso2(body);
    if (typeof knMarcarNegativo === 'function') knMarcarNegativo();
    return r;
  };

  // ---- Revisar: entrega elegida, precio acordado válido y cantidad disponible ----
  function falta(el, txt) {
    toast(txt, 'err');
    if (el) { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
  }
  var revisarBase = revisar;
  revisar = function () {
    if (!state.vendedor || !state.metodo) return revisarBase.apply(this, arguments);
    // Pesos con hasta 2 centavos, como los guarda el servidor (Codex: "1.005" se redondeaba distinto aquí y allá).
    if (state.precioTipo === 'otro' && (!/^\d+(\.\d{1,2})?$/.test(coma(state.precioOtro)) || !(precioVenta() > 0))) {
      var i = document.getElementById('kn-otro'); if (i) { i.classList.add('kn-falta'); i.focus(); }
      return falta(i, 'Escribe el precio por pieza, con máximo 2 decimales');
    }
    if (piezas() > (Number(state.producto.stock) || 0)) return falta(document.getElementById('kn-vp-cant'), 'No hay piezas suficientes');
    if (!state.entrega) {
      var f = document.getElementById('kn-vp-ent'); if (f) f.classList.add('kn-falta-f');
      return falta(f, 'Elige cómo se entrega');
    }
    state.cantidad = piezas();
    return revisarBase.apply(this, arguments);
  };
})();
