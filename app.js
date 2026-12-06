const APP_VERSION='14.10';const APP_BUILD='06/12/2026 12:57';
/* Kiosko · lógica de la app. El markup vive en index.html y los estilos en styles.css.
   Este archivo debe cargarse después de config.js (OC_CONFIG). */

/* ---------- API (Apps Script como backend JSON) ---------- */
/* La URL y el token viven en config.js (no en este archivo) para que
   actualizar index.html nunca obligue a volver a pegar el token. */
const API_URL=(window.OC_CONFIG||{}).API_URL||'';
/* VERSIÓN NUEVA (prueba): Worker de Cloudflare + D1. Ya no hay token: la sesión la da el PIN (verificarPin). */
const SES_KEY='kn:sesion';
const sesionGuardada=()=>{try{return localStorage.getItem(SES_KEY)||'';}catch(e){return '';}};
if(!API_URL)console.error('Falta config.js con OC_CONFIG.API_URL');

async function apiUnaVez(accion,params={},body=null,ms=20000){
  if(!API_URL){const e=new Error('Falta config.js en el repo (URL)');e.api=true;e.tipo='config';throw e;}
  const url=new URL(API_URL);
  const ctrl=new AbortController(),reloj=setTimeout(()=>ctrl.abort(),ms);
  const opts={redirect:'follow',signal:ctrl.signal};
  if(body){
    opts.method='POST';
    opts.headers={'Content-Type':'text/plain;charset=utf-8'}; // text/plain = sin preflight CORS
    opts.body=JSON.stringify({sesion:sesionGuardada(),accion,...body});
  }else{
    url.search=new URLSearchParams({sesion:sesionGuardada(),accion,...params}).toString();
  }
  let r;
  try{r=await fetch(url,opts);}
  catch(err){
    clearTimeout(reloj);
    const lento=err&&err.name==='AbortError';
    const e=new Error(lento?('El servidor tardó más de '+Math.round(ms/1000)+' s'):'No se pudo conectar con el servidor');
    e.tipo=lento?'lento':'red';throw e;
  }
  if(!r.ok){clearTimeout(reloj);const e=new Error('El servidor respondió '+r.status);e.api=true;e.tipo='http';e.status=r.status;throw e;}
  let txt;
  try{txt=await r.text();}
  catch(err){const e=new Error('El servidor tardó más de '+Math.round(ms/1000)+' s');e.tipo='lento';throw e;}
  finally{clearTimeout(reloj);}
  let j;
  try{j=JSON.parse(txt);}
  catch(err){
    // Apps Script contesta HTML cuando el despliegue perdió el acceso público o truena al arrancar
    const login=/accounts\.google|iniciar sesión|Sign in/i.test(txt);
    const e=new Error(login?'La app no tiene permiso de entrar al servidor (revisa el acceso del despliegue)':'El servidor no devolvió datos válidos');
    e.api=true;e.tipo='formato';e.muestra=txt.slice(0,200);throw e;
  }
  if(!j.ok&&j.codigo==='sin_sesion'&&accion!=='verificarPin'){try{localStorage.removeItem(SES_KEY);}catch(e){}if(state.usuario)setTimeout(cerrarSesion,0);}
  if(!j.ok){const e=new Error(j.error||'Error del servidor');e.api=true;e.tipo='api';e.codigo=j.codigo;throw e;}
  return j.data;
}

/* ---------- Reintentos ante los hipos de Google -----------------------------
   Apps Script a veces ejecuta el código perfecto y falla al ENTREGAR la
   respuesta (404 o 5xx desde googleusercontent). Antes, ese parpadeo le pintaba
   a Irene un error rojo a media venta. Ahora se reintenta 2 veces más, con
   0.4 s y 1.2 s de espera. Si los tres intentos fallan sale el MISMO error de
   siempre y la venta se va a la bandeja de salida como hasta hoy: no se oculta
   nada y no se pierde nada.

   Solo se reintenta lo que NO puede duplicarse:
     - lecturas (catalogo, inicio, ventas, analisis…): siempre seguras.
     - registrarVenta: manda ventaID único y el backend rechaza duplicados
       dentro del LockService.
     - verificarPin y guardarMeta: escriben el mismo valor, no acumulan.
   NO se reintentan agregarProducto, subirFoto, registrarPago, cerrarCorte,
   anularVenta ni eliminarProducto: repetirlas crearía filas, fotos, pagos o
   cortes de más. Esas se comportan exactamente igual que antes.

   Tampoco se reintenta un timeout (haría esperar a Irene el triple) ni una
   caída de red sin internet: para eso ya existe la bandeja de salida. */
const REINTENTABLES=new Set(['catalogo','inicio','ventas','analisis','dashboard','imagenes','fotoProducto','cortes','metas','registrarVenta','verificarPin','guardarMeta']);
const TRANSITORIOS=new Set([404,429,500,502,503,504]);
const pausa=ms=>new Promise(ok=>setTimeout(ok,ms));

async function api(accion,params={},body=null,ms=20000){
  const puede=!body||REINTENTABLES.has(accion);
  const esperas=[400,1200];
  for(let i=0;;i++){
    try{return await apiUnaVez(accion,params,body,ms);}
    catch(e){
      const transitorio=(e.tipo==='http'&&TRANSITORIOS.has(e.status))
                      ||(e.tipo==='red'&&navigator.onLine!==false);
      if(!puede||!transitorio||i>=esperas.length)throw e;
      await pausa(esperas[i]);
    }
  }
}

const apiPost=(accion,body)=>api(accion,{},body);

/* Caché stale-while-revalidate:
   1) si hay copia local (y no está marcada sucia) la pinta al instante,
   2) pide datos frescos y vuelve a pintar,
   3) si no hay red, se queda con la copia local y avisa. */
const cacheKey=(a,p)=>'kn:'+a+':'+JSON.stringify(p||{});
function leerCache(k){try{const c=localStorage.getItem(k);return c?JSON.parse(c):null;}catch(e){return null;}}
function apiCached(accion,params,onData,onFail){
  const key=cacheKey(accion,params);
  const c=state.dirty?null:leerCache(key);
  if(c&&Date.now()-c.t<60000){onData(c.d,{stale:false});return;}   // fresco de hace <1 min: no gastes datos ni cuota
  if(c)onData(c.d,{stale:true});
  api(accion,params).then(d=>{
    try{localStorage.setItem(key,JSON.stringify({t:Date.now(),d}));}catch(e){}
    state.dirty=false;
    onData(d,{stale:false});
  }).catch(err=>{
    if(err.api){toast(err.message,'err');if(!c)onFail&&onFail(err);return;}
    const old=c||leerCache(key);
    // El motivo real, no siempre "sin conexión": puede ser lentitud del servidor o un error suyo.
    const motivo=(err&&err.tipo==='lento')?'El servidor tardó demasiado'
                :(navigator.onLine===false||!err||err.tipo==='red')?'Sin conexión'
                :(err.message||'No se pudo actualizar');
    if(old){if(!c)onData(old.d,{stale:true});toast(motivo+' · datos de '+relTime(old.t),'err');return;}
    onFail&&onFail(err);
  });
}
function relTime(t){const m=Math.round((Date.now()-t)/60000);return m<1?'hace un momento':m<60?`hace ${m} min`:m<1440?`hace ${Math.round(m/60)} h`:`hace ${Math.round(m/1440)} días`;}

/* Mismo producto: por ProductoID si ambos lo tienen; si no, por nombre. */
const mismoProd=(a,b)=>!!a&&!!b&&((a.pid&&b.pid)?(a.pid===b.pid&&(a.origen||'Alex')===(b.origen||'Alex')):a.descripcion===b.descripcion);

/* ---------- ICONOS / TEXTOS ---------- */
const ICONS = {
  cash:'<svg viewBox="0 0 24 24"><rect x="3" y="6" width="18" height="12" rx="3"/><circle cx="12" cy="12" r="2.5"/></svg>',
  box:'<svg viewBox="0 0 24 24"><path d="M3 7.5 12 3l9 4.5-9 4.5z"/><path d="M3 7.5V17l9 4 9-4V7.5"/></svg>',
  up:'<svg viewBox="0 0 24 24"><path d="M4 17l6-6 4 4 6-7"/><path d="M15 8h5v5"/></svg>',
  user:'<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4-6 8-6s7 2 8 6"/></svg>',
  moto:'<svg viewBox="0 0 24 24"><circle cx="6" cy="17" r="3"/><circle cx="18" cy="17" r="3"/><path d="M6 17h6l3-7h3M9 10h4"/></svg>',
  sum:'<svg viewBox="0 0 24 24"><path d="M18 5H6l6 7-6 7h12"/></svg>',
  clock:'<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  cal:'<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>'
};
const ILLU = {
  box:'<svg viewBox="0 0 64 64"><path d="M10 24 32 14l22 10-22 10z"/><path d="M10 24v20l22 10 22-10V24"/><path d="M32 34v20"/><path d="M21 19l22 10"/></svg>',
  leaf:'<svg viewBox="0 0 64 64"><path d="M14 50C14 26 30 14 52 12c0 24-12 38-36 40z"/><path d="M14 50c8-12 18-20 30-26"/></svg>',
  search:'<svg viewBox="0 0 64 64"><circle cx="28" cy="28" r="16"/><path d="m40 40 12 12"/><path d="M22 28h12"/></svg>',
  wifi:'<svg viewBox="0 0 64 64"><path d="M8 26c14-12 34-12 48 0"/><path d="M16 36c9-8 23-8 32 0"/><path d="M24 46c4-4 12-4 16 0"/><circle cx="32" cy="54" r="1.5"/></svg>'
};
const HELP = {
  hoy:'Ventas de hoy pendientes de transferir.',
  tAlex:'Ganancia de Alex en sus ventas que Irene cobró en efectivo y aún no transfiere: precio + cobro extra − motomandado (el costo lo puso Alex, así que todo eso es suyo).',
  tCosto:'Ventas de Irene o Mamá aún no liquidadas (en efectivo o a su cuenta): a Alex solo se le transfiere el costo del producto.',
  tMoto:'En ventas de Alex que el cliente pagó por transferencia, Irene puso el motomandado de su bolsa. Se descuenta de lo que transfiere.',
  gIrene:'Lo que Irene se queda de sus ventas pendientes: precio + cobro extra − costo − motomandado. No se transfiere.',
  gMama:'Lo que Mamá se queda de sus ventas pendientes: precio + cobro extra − costo − motomandado. No se transfiere.',
  moto:'Lo gastado en motomandado en las ventas de este mes, transferidas o no. Es un gasto, no dinero por transferir.',
  totalMes:'Total vendido este mes, incluidas las transferidas. La línea muestra los últimos 7 días.',
  artMes:'Artículos vendidos este mes, transferidos o no.',
  pend:'Número de ventas pendientes de liquidar.'
};
const CAT_ICONS=[
  [/aud[ií]fono|auricular|earbud|tws/,'<svg viewBox="0 0 24 24"><path d="M4 14v-3a8 8 0 0 1 16 0v3"/><rect x="3" y="13" width="4" height="7" rx="2"/><rect x="17" y="13" width="4" height="7" rx="2"/></svg>'],
  [/altavoz|bocina|speaker|parlante/,'<svg viewBox="0 0 24 24"><rect x="6" y="3" width="12" height="18" rx="3"/><circle cx="12" cy="14" r="3.5"/><circle cx="12" cy="7.5" r="1"/></svg>'],
  [/watch|reloj/,'<svg viewBox="0 0 24 24"><rect x="7" y="6" width="10" height="12" rx="3"/><path d="M9 6V3h6v3M9 18v3h6v-3"/><path d="M12 10v3l2 1"/></svg>'],
  [/herramienta|desarmador|destornillador|corta|kit/,'<svg viewBox="0 0 24 24"><path d="M14 4l6 6-9 9H5v-6z"/><path d="M12 6l6 6"/></svg>'],
  [/incubadora|huevo|pollo/,'<svg viewBox="0 0 24 24"><path d="M12 3c4 4 6 8 6 12a6 6 0 0 1-12 0c0-4 2-8 6-12z"/></svg>'],
  [/mesa|silla|mueble/,'<svg viewBox="0 0 24 24"><path d="M3 9h18M5 9v10M19 9v10M8 9v6M16 9v6"/></svg>'],
  [/tv|pantalla|tele/,'<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="12" rx="2"/><path d="M8 21h8M12 17v4"/></svg>'],
  [/bater[ií]a|power|cargador|cable/,'<svg viewBox="0 0 24 24"><path d="M13 2 4 14h7l-1 8 9-12h-7z"/></svg>'],
  [/espejo|maquillaje|belleza/,'<svg viewBox="0 0 24 24"><circle cx="12" cy="9" r="6"/><path d="M12 15v6M8 21h8"/></svg>'],
  [/wifi|repetidor|router/,'<svg viewBox="0 0 24 24"><path d="M3 9c5-5 13-5 18 0M6.5 12.5c3-3 8-3 11 0M10 16c1-1 3-1 4 0"/><circle cx="12" cy="19" r="1"/></svg>'],
];
const ICON_BOX='<svg viewBox="0 0 24 24"><path d="M3 7.5 12 3l9 4.5-9 4.5z"/><path d="M3 7.5V17l9 4 9-4V7.5"/><path d="M12 12v9"/></svg>';
function catIcon(cat){const c=String(cat||'').toLowerCase();for(const [re,svg] of CAT_ICONS)if(re.test(c))return svg;return ICON_BOX;}
const PH_COLORS=['#1D9E75','#F59E0B','#3B82F6','#A855F7','#E5484D','#0EA5E9','#10B981','#F97316'];
function phColor(cat){let h=0;for(const c of String(cat||''))h=(h*31+c.charCodeAt(0))>>>0;return PH_COLORS[h%PH_COLORS.length];}
/* Miniatura: si hay URL la carga en segundo plano; si falla o no hay, queda la inicial con color de categoría. */
const esDeIrene=p=>p&&p.origen==='Irene';
const tagIrene=p=>esDeIrene(p)?'<span class="tag-irene">de Irene</span>':'';
function thumb(p,cls='',src){
  const url=src!==undefined?src:p.imagen;
  const img=url?`<img src="${esc(url)}" alt="" loading="lazy" decoding="async" onload="this.classList.add('ok')" onerror="this.remove()">`:'';
  return`<div class="thumb ${cls}" style="--ph:${phColor(p.categoria)}">${catIcon(p.categoria).replace('<svg','<svg class="ph"')}${img}</div>`;
}
function vacio(illu,titulo,texto){return`<div class="empty">${ILLU[illu]||''}<b>${titulo}</b>${texto||''}</div>`;}

let state={usuario:null,vista:'catalogo',filtro:'todo',pin:'',producto:null,vendedor:null,metodo:null,catalogo:[],filtrado:[],ventas:[],busy:false,cat:'Todas',dueno:'todos',grid:true,paso:1,dirty:false,recientes:[],topMes:[],detalle:[],operacion:null,npN:1};

document.addEventListener('DOMContentLoaded',()=>{
  buildKeypad();
  let _sT;document.getElementById('search').addEventListener('input',()=>{clearTimeout(_sT);_sT=setTimeout(renderCatalogo,120);});
  document.getElementById('qsearch').addEventListener('input',renderQuick);
  pintarToggle();
  document.querySelectorAll('.nav button').forEach(b=>b.addEventListener('click',()=>{if(b.dataset.view!=='nueva'){buzz();cambiarVista(b.dataset.view);return;}
    if(state.vista==='catalogo'){buzz(12);window.scrollTo({top:0,behavior:'smooth'});setTimeout(()=>document.getElementById('search').focus(),250);}else abrirQuick();}));
  document.querySelectorAll('#filtros button').forEach(b=>b.addEventListener('click',()=>{
    document.querySelectorAll('#filtros button').forEach(x=>x.classList.remove('on'));b.classList.add('on');state.filtro=b.dataset.f;renderVentas();
  }));
  setupPullToRefresh();
  setupSwipeSheets();
  setupArrastre();
  entrarRecordado();
  renderOutbox();enviarPendientes();
  window.addEventListener('online',()=>enviarPendientes());
  setInterval(enviarPendientes,60000);
});

/* Deslizar la hoja hacia abajo para cerrarla (solo cuando está arriba del todo y el gesto es vertical). */
function setupSwipeSheets(){
  const cierres={'sheet-color':()=>document.getElementById('sheet-color').classList.add('hidden'),'sheet-venta':()=>cerrarVenta(),'sheet-quick':()=>cerrarQuick(),'sheet-usuario':()=>cerrarUsuarios(),'sheet-detalle':()=>cerrarDetalle(),'sheet-exp':()=>cerrarExp(),'sheet-alta':()=>cerrarAlta(),'sheet-meta':()=>cerrarMeta(),'sheet-outbox':()=>cerrarOutbox(),'sheet-corte':()=>cerrarCorteSheet(),'sheet-cerrar':()=>cerrarCerrar(),'sheet-cats':()=>cerrarCats(),'sheet-analisis':()=>cerrarAnalisis()};
  document.querySelectorAll('.overlay .sheet').forEach(sh=>{
    const id=sh.parentElement.id;let y0=null,x0=0,dy=0,activo=false,decidido=false;
    sh.addEventListener('touchstart',e=>{if(sh.scrollTop>2)return;y0=e.touches[0].clientY;x0=e.touches[0].clientX;dy=0;activo=false;decidido=false;},{passive:true});
    sh.addEventListener('touchmove',e=>{
      if(y0===null)return;
      const t=e.touches[0],ddy=t.clientY-y0,ddx=t.clientX-x0;
      if(!decidido){if(Math.abs(ddy)<8&&Math.abs(ddx)<8)return;decidido=true;activo=ddy>0&&Math.abs(ddy)>Math.abs(ddx)*1.2;if(activo){sh.classList.add('drag');sh.classList.remove('snap');}}
      if(!activo)return;
      dy=Math.max(0,ddy);
      sh.style.transform=`translateY(${dy*0.85}px)`;
      sh.parentElement.style.background=`rgba(15,18,34,${Math.max(.05,.4-dy/600)})`;
      if(dy>110&&!sh.dataset.armed){sh.dataset.armed='1';buzz(10);}
      if(dy<=110)delete sh.dataset.armed;
    },{passive:true});
    const fin=()=>{
      if(y0===null)return;y0=null;
      if(!activo)return;
      sh.classList.remove('drag');sh.classList.add('snap');delete sh.dataset.armed;
      if(dy>110){buzz(18);sh.style.transform='translateY(110%)';setTimeout(()=>{cierres[id]();sh.style.transform='';sh.parentElement.style.background='';sh.classList.remove('snap');},220);}
      else{sh.style.transform='';sh.parentElement.style.background='';setTimeout(()=>sh.classList.remove('snap'),300);}
    };
    sh.addEventListener('touchend',fin);sh.addEventListener('touchcancel',fin);
  });
}


/* Arrastrar con el mouse las tiras horizontales (en el teléfono se deslizan con el dedo;
   en escritorio no había forma de llegar a las categorías de más allá del borde). */
function setupArrastre(){
  const SEL='.cats,.strip-h,.logros,.seg,.gal-track';
  let el=null,x0=0,sl0=0,movido=false;
  document.addEventListener('pointerdown',e=>{
    if(e.pointerType==='touch')return;
    const t=e.target.closest(SEL);
    if(!t||t.scrollWidth<=t.clientWidth+2)return;
    el=t;x0=e.clientX;sl0=t.scrollLeft;movido=false;t.classList.add('arrastrando');
  });
  document.addEventListener('pointermove',e=>{
    if(!el)return;
    const d=e.clientX-x0;
    if(!movido&&Math.abs(d)<4)return;
    movido=true;e.preventDefault();el.scrollLeft=sl0-d;
  });
  const fin=e=>{
    if(!el)return;
    el.classList.remove('arrastrando');
    if(movido&&e){const s=e.target.closest('button,.row.tap,.cat,.mini,.lgc');if(s){const tragar=ev=>{ev.stopPropagation();ev.preventDefault();};s.addEventListener('click',tragar,{capture:true,once:true});setTimeout(()=>s.removeEventListener('click',tragar,{capture:true}),0);}}
    el=null;
  };
  document.addEventListener('pointerup',fin);document.addEventListener('pointercancel',fin);
  document.addEventListener('pointerleave',fin);
}

const buzz=(ms=8)=>{try{navigator.vibrate&&navigator.vibrate(ms)}catch(e){}};

/* ---------- NÚMEROS QUE RUEDAN ---------- */
/* Anima desde el último valor pintado (data-val) hasta el nuevo. */
function tick(el,val,{prefix='$',fmt=pesos,dur=800}={}){
  if(!el)return;
  const from=Number(el.dataset.val)||0,to=Number(val)||0;el.dataset.val=to;
  if(from===to||matchMedia('(prefers-reduced-motion:reduce)').matches){el.textContent=prefix+fmt(to);return;}
  const t0=performance.now();
  const step=t=>{const p=Math.min(1,(t-t0)/dur),e=1-Math.pow(1-p,3);el.textContent=prefix+fmt(from+(to-from)*e);if(p<1)requestAnimationFrame(step);};
  requestAnimationFrame(step);
}
const entero=x=>String(Math.round(x));

/* ---------- LOGIN ---------- */
function buildKeypad(){
  const k=document.getElementById('keypad');
  ['1','2','3','4','5','6','7','8','9','','0','⌫'].forEach(d=>{
    const b=document.createElement('button');
    b.className='key'+(d===''||d==='⌫'?' ghost':'');b.textContent=d;
    if(d!=='')b.onclick=e=>{b.classList.remove('hit');void b.offsetWidth;b.classList.add('hit');
      const r=b.getBoundingClientRect(),w=document.createElement('i');w.className='rip';w.style.left=((e.clientX||r.left+r.width/2)-r.left)+'px';w.style.top=((e.clientY||r.top+r.height/2)-r.top)+'px';b.appendChild(w);setTimeout(()=>w.remove(),600);
      tecla(d);};
    k.appendChild(b);
  });
}
function tecla(d){
  if(state.busy)return;buzz();
  if(d==='⌫')state.pin=state.pin.slice(0,-1);else if(state.pin.length<4)state.pin+=d;
  document.getElementById('login-err').textContent='';
  pintarDots();
  if(state.pin.length===4)validarPin();
}
function pintarDots(){document.querySelectorAll('#dots span').forEach((s,i)=>s.classList.toggle('on',i<state.pin.length));}
function validarPin(){
  state.busy=true;
  apiPost('verificarPin',{pin:state.pin}).then(res=>{
    state.busy=false;
    if(res.valido){try{localStorage.setItem(SES_KEY,res.sesion||'');localStorage.setItem('kn:sesionDe',JSON.stringify({v:knIdSesion(res.sesion),n:res.vendedor}));}catch(e){}entrar(res.vendedor);}
    else{fallo(res.error||'PIN incorrecto');}   // el servidor explica si es bloqueo por intentos
  }).catch(err=>{state.busy=false;fallo(err.api?err.message:'Sin conexión ('+(err&&err.message||err)+')');});
}
function fallo(msg){
  const d=document.getElementById('dots');d.classList.add('shake');setTimeout(()=>d.classList.remove('shake'),400);
  document.getElementById('login-err').textContent=msg;state.pin='';pintarDots();
}
function entrar(u){
  state.usuario=u;
  const lg=document.getElementById('login'),app=document.getElementById('app');
  document.getElementById('dots').classList.add('ok');buzz([15,30,15]);
  lg.classList.add('bye');
  setTimeout(()=>{
    lg.classList.add('hidden');lg.classList.remove('bye');document.getElementById('dots').classList.remove('ok');
    state.pin='';pintarDots();
    app.classList.remove('hidden');app.classList.add('hello');setTimeout(()=>app.classList.remove('hello'),600);
    setUsuario(u);cambiarVista('catalogo');
  },420);
  try{localStorage.setItem('kn:usuario',u);}catch(e){}
}
/* Si este teléfono ya entró antes, salta el login */
function entrarRecordado(){
  let u=null;try{u=localStorage.getItem('kn:usuario');}catch(e){}
  if(!u||!sesionGuardada())return false;
  state.usuario=u;
  document.getElementById('login').classList.add('hidden');
  const app=document.getElementById('app');app.classList.remove('hidden');app.classList.add('hello');setTimeout(()=>app.classList.remove('hello'),600);
  setUsuario(u);cambiarVista('catalogo');return true;
}
async function buscarActualizacion(){
  toast('Buscando versión nueva…');
  try{
    const reg=await navigator.serviceWorker.getRegistration();
    if(reg){await reg.update();if(reg.waiting){reg.waiting.postMessage({type:'SKIP_WAITING'});return;}}
  }catch(e){}
  try{const r=await fetch('app.js?nc='+Date.now(),{cache:'reload'});const t=await r.text();const m=t.match(/APP_VERSION='([^']+)'/);
    if(m&&m[1]!==APP_VERSION){location.reload();return;}
  }catch(e){}
  toast('Ya tienes la última versión (v'+APP_VERSION+'). Si acabas de subir cambios, GitHub tarda unos minutos.');
}
function cerrarSesion(){
  try{localStorage.removeItem('kn:usuario');localStorage.removeItem(SES_KEY);}catch(e){}
  cerrarUsuarios();state.usuario=null;state.ventas=[];state.ventFirma='';
  document.getElementById('app').classList.add('hidden');
  const lg=document.getElementById('login');lg.classList.remove('hidden');state.pin='';pintarDots();
}
const claseUsuario=u=>({Irene:'u-irene','Mamá':'u-mama',Alex:'u-alex'})[u]||'';
function saludo(){const h=new Date().getHours();return h<12?'Buenos días':h<19?'Buenas tardes':'Buenas noches';}
function setUsuario(u){
  state.usuario=u;setupInstall();
  document.getElementById('greeting').textContent=`${saludo()}, ${u}`;
  const a=document.getElementById('avatar');a.textContent=u[0];a.className='avatar '+claseUsuario(u);
  document.getElementById('header-date').textContent=formatDate(new Date());
}

/* ---------- NAV ---------- */
const ORDEN=['catalogo','calc','ventas'];
function cambiarVista(v){
  const prev=state.vista;state.vista=v;
  document.querySelectorAll('.nav button').forEach(b=>b.classList.toggle('on',b.dataset.view===v));
  const dir=ORDEN.indexOf(v)>=ORDEN.indexOf(prev)?'slide-l':'slide-r';
  ORDEN.forEach(x=>{const el=document.getElementById('view-'+x);el.classList.toggle('hidden',x!==v);el.classList.remove('slide-l','slide-r');if(x===v&&prev!==v){void el.offsetWidth;el.classList.add(dir);}});
  window.scrollTo({top:0});
  ({catalogo:cargarCatalogo,ventas:cargarDinero,calc:calcMe})[v]();
  enviarPendientes();
  const fab=document.getElementById('fab-add');if(fab){const enCat=(v==='catalogo'),esAlex=(state.usuario==='Alex');fab.style.display=enCat?'':'none';if(enCat){fab.innerHTML='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>'+(esAlex?'Dar de alta un pedido':'Agregar producto');fab.onclick=esAlex?function(){location.href='alta.html';}:abrirAlta;}}
}
/* El teclado de Android en espanol escribe coma decimal. Los campos de dinero
   son type="text" para que la deje pasar, y aqui se normaliza a punto. */
function coma(v){return String(v==null?'':v).replace(/,/g,'.').replace(/[^0-9.\-]/g,'');}

/* ---------- ¿ME CONVIENE? — calculadora previa a la compra ----------
   Pura aritmetica: no toca la hoja ni el servidor, asi que funciona sin senal.
   Vive aqui y no en su propia pantalla para que Irene la tenga a un toque. */
const cMx=n=>'$'+Math.round(Number(n)||0).toLocaleString('es-MX');
const cNum=v=>{const n=parseFloat(coma(v));return isFinite(n)?n:0;};
let cFilas=[{p:'',n:1,c:'',v:''}];

/* Un renglon por producto. Las plataformas piden un minimo de compra para el
   envio gratis, pero ese minimo varia por vendedor y no es fiable calcularlo:
   por eso solo se avisa, no se estima. */
function cFila(f,i){
  return `<article class="calc-card" data-i="${i}">
    <div class="calc-cab"><span>Producto ${i+1}</span>${cFilas.length>1?`<button class="calc-x" data-q="${i}" aria-label="Quitar">&times;</button>`:''}</div>
    <div class="calc-duo">
      <label><span>Precio de compra por pieza</span><span class="money"><i>$</i><input data-c="p" type="text" inputmode="decimal" placeholder="120" value="${esc(f.p)}"></span></label>
      <label><span>Piezas</span><input data-c="n" type="number" inputmode="numeric" min="1" step="1" value="${f.n}"></label>
    </div>
    <label><span>Precio de la competencia</span><span class="money"><i>$</i><input data-c="c" type="text" inputmode="decimal" placeholder="opcional" value="${esc(f.c)}"></span></label>
    <div class="calc-res"></div>
  </article>`;
}
function cPintaFilas(){
  const w=document.getElementById('c-lista');if(!w)return;
  w.innerHTML=cFilas.map(cFila).join('');
}
/* Recalcula lo que depende del precio de venta sin tocar el campo que se esta
   escribiendo. */
function cSoloVenta(el,i){
  const d=cFilas[i],$$=x=>document.getElementById(x);
  const f=cNum($$('c-origen').value)||1,moto=cNum($$('c-moto').value),cobro=cNum($$('c-cobro').value);
  const p=cNum(d.p);if(!(p>0))return;
  const cuesta=Math.round(p*f),sug=Math.ceil(cuesta*2/10)*10,
        propio=cNum(d.v),vende=propio>0?propio:sug,gana=vende+cobro-cuesta-moto;
  const ay=el.querySelector('.calc-hero .ay');
  if(ay)ay.innerHTML='Ganancia estimada: <b>'+cMx(gana)+'</b> por pieza · Ver desglose';
  const det=el.querySelector('.calc-det');
  if(det){
    const ls=det.querySelectorAll('.l b');
    if(ls[0])ls[0].textContent=cMx(vende);
    if(ls[4])ls[4].textContent=cMx(gana);
  }
  const et=el.querySelector('.calc-hero .et');
  if(et)et.innerHTML='Precio de venta <em>('+(propio>0&&propio!==sug?'tuyo':'sugerido')+')</em>'+
    (propio>0&&propio!==sug?' <button class="calc-volver" data-sug="'+sug+'">Usar precio sugerido</button>':'');
}

function calcPinta(){
  const $$=i=>document.getElementById(i),out=$$('c-out');if(!out)return;
  const f=cNum($$('c-origen').value)||1,
        moto=cNum($$('c-moto').value),cobro=cNum($$('c-cobro').value);

  let gastas=0,hay=false;

  document.querySelectorAll('.calc-card').forEach(el=>{
    const i=+el.dataset.i,d=cFilas[i];
    const p=cNum(d.p),pz=Math.max(1,Math.round(cNum(d.n))||1),comp=cNum(d.c);
    const caja=el.querySelector('.calc-res');
    if(!(p>0)){caja.innerHTML='';return;}
    hay=true;
    const imp=Math.round(p*(f-1)),cuesta=Math.round(p*f),piso=cuesta+moto-cobro,
          sug=Math.ceil(cuesta*2/10)*10,
          propio=cNum(d.v),vende=propio>0?propio:sug,
          gana=vende+cobro-cuesta-moto;
    gastas+=p*pz;
    let h='';
    h+='<div class="calc-row"><span>Te cuesta <em>(estimado)</em></span><b>'+cMx(cuesta)+'</b></div>'+
       '<div class="calc-sub">Precio '+cMx(p)+(imp>0?' + impuestos '+cMx(imp):' · sin impuestos')+
       (pz>1?' · '+pz+' piezas: '+cMx(cuesta*pz):'')+'</div>';

    h+='<div class="calc-hero"><div class="et">Precio de venta <em>('+(propio>0&&propio!==sug?'tuyo':'sugerido')+')</em>'+
       (propio>0&&propio!==sug?' <button class="calc-volver" data-sug="'+sug+'">Usar precio sugerido</button>':'')+'</div>'+
       '<div class="calc-edit"><span>$</span><input data-c="v" type="text" inputmode="decimal" value="'+vende+'"></div>'+
       '<div class="ay" data-ctap="1">Ganancia estimada: <b>'+cMx(gana)+'</b> por pieza · Ver desglose</div></div>'+
       '<div class="calc-det">'+
         '<div class="l"><span>Precio de venta</span><b>'+cMx(vende)+'</b></div>'+
         '<div class="l"><span>Cobro por envío</span><b>+'+cMx(cobro)+'</b></div>'+
         '<div class="l"><span>Costo estimado del producto</span><b>−'+cMx(cuesta)+'</b></div>'+
         '<div class="l"><span>Costo del motomandado</span><b>−'+cMx(moto)+'</b></div>'+
         '<div class="l tot"><span>Ganancia estimada</span><b>'+cMx(gana)+'</b></div></div>';

    h+='<div class="calc-row bajo"><span>Precio mínimo para cubrir costos</span><b>'+cMx(piso)+'</b></div>'+
       '<div class="calc-sub">'+cMx(cuesta)+' + '+cMx(moto)+' de motomandado − '+cMx(cobro)+' de cobro por envío.</div>';

    if(comp>0){
      const gc=comp+cobro-cuesta-moto;let cl='',t='';
      if(comp<=piso){cl=' no';t='<b>Ese precio no genera ganancia.</b> El precio mínimo para cubrir costos es '+cMx(piso)+'.';}
      else if(comp<vende){t='A ese precio, la ganancia estimada es de '+cMx(gc)+' por pieza, menor que con tu precio de venta.';}
      else{cl=' si';t='Ese precio es igual o mayor que tu precio de venta. La ganancia estimada sería de '+cMx(gc)+' por pieza.';}
      h+='<div class="calc-nota'+cl+'">Si otros lo venden en '+cMx(comp)+': '+t+'</div>';
    }
    caja.innerHTML=h;
  });

  if(!hay){out.innerHTML='<p class="calc-vacio">Ingresa el precio para estimar el costo y la ganancia.</p>';return;}
  const total=Math.round(gastas*f);
  out.innerHTML='<div class="calc-total"><div class="et">Total estimado de compra <em>(estimado)</em></div>'+
    '<div class="n">'+cMx(total)+'</div>'+
    '<div class="ay">'+cMx(Math.round(gastas))+' en productos + '+cMx(total-Math.round(gastas))+' de impuestos.<br>'+
    'Considera posibles gastos de envío no incluidos.</div></div>';
}
let calcListo=false;
function calcMe(){
  if(!calcListo){
    calcListo=true;
    cPintaFilas();
    ['c-moto','c-cobro'].forEach(i=>{const e=document.getElementById(i);if(e)e.addEventListener('input',calcPinta);});
    const o=document.getElementById('c-origen');if(o)o.addEventListener('change',calcPinta);
    const l=document.getElementById('c-lista');
    if(l){
      l.addEventListener('input',e=>{
        const c=e.target.dataset.c;if(!c)return;
        const el=e.target.closest('.calc-card'),i=+el.dataset.i;
        cFilas[i][c]=e.target.value;
        /* Si solo cambia el precio de venta, NO se redibuja el renglon: se
           actualizan las cifras en su lugar. Redibujar mata el foco y en el
           telefono no se podria escribir mas de un digito. */
        if(c==='v'){cSoloVenta(el,i);return;}
        calcPinta();
      });
      l.addEventListener('click',e=>{
        const t=e.target.closest('[data-ctap]');if(t){t.classList.toggle('abierto');return;}
        const v=e.target.closest('[data-sug]');
        if(v){cFilas[+v.closest('.calc-card').dataset.i].v='';calcPinta();return;}
        const q=e.target.closest('[data-q]');
        if(q){cFilas.splice(+q.dataset.q,1);cPintaFilas();calcPinta();}
      });
    }
    const lim=document.getElementById('c-limpiar');
    if(lim)lim.addEventListener('click',()=>{cFilas=[{p:'',n:1,c:'',v:''}];cPintaFilas();calcPinta();window.scrollTo({top:0,behavior:'smooth'});});
    const m=document.getElementById('c-mas');
    if(m)m.addEventListener('click',()=>{
      if(cFilas.length>=10)return;
      cFilas.push({p:'',n:1,c:'',v:''});cPintaFilas();calcPinta();
      const ul=document.querySelector('.calc-card:last-child input');if(ul)ul.focus();
    });
  }
  calcPinta();
}

/* ---------- PULL TO REFRESH ---------- */
function sheetAbierta(){return[...document.querySelectorAll('.overlay')].some(o=>!o.classList.contains('hidden'))||!document.getElementById('login').classList.contains('hidden');}
function setupPullToRefresh(){
  const el=document.getElementById('ptr');let y0=null,d=0,armed=false;
  document.addEventListener('touchstart',e=>{if(window.scrollY>2||sheetAbierta()){y0=null;return;}y0=e.touches[0].clientY;d=0;armed=false;},{passive:true});
  document.addEventListener('touchmove',e=>{
    if(y0===null)return;d=e.touches[0].clientY-y0;
    if(d<=0){el.style.transform='';return;}
    const y=Math.min(d*.6,90);
    el.style.transform=`translate(-50%,${y}px) rotate(${d*1.6}deg)`;
    if(d>110&&!armed){armed=true;buzz(12);}
  },{passive:true});
  const fin=()=>{
    if(y0===null)return;
    if(d>110){el.style.setProperty('--ptr-y','70px');el.style.transform='translate(-50%,70px)';el.classList.add('spin');refrescar(()=>{el.classList.remove('spin');el.style.transform='';});}
    else el.style.transform='';
    y0=null;d=0;
  };
  document.addEventListener('touchend',fin);document.addEventListener('touchcancel',fin);
}
let _refrescando=null;
function refrescar(done){
  state.dirty=true;_refrescando=done;
  ({catalogo:cargarCatalogo,ventas:cargarDinero})[state.vista]();
}
function listo(){if(_refrescando){const f=_refrescando;_refrescando=null;setTimeout(f,350);}}

/* ---------- DINERO (fusión del dashboard y Mis ventas) ---------- */
/* VERSIÓN NUEVA: gráfica por mes, sugerencias, racha y operación de Irene llegan en una segunda llamada
   (inicioExtras) para que ninguna pase del límite de CPU del plan gratis. Lo esencial para vender llega primero. */
function cargarExtras(despues){
  apiCached('inicioExtras',{usuario:state.usuario},x=>{
    if(Array.isArray(x.recientes))state.recientes=x.recientes;
    if(Array.isArray(x.ofrecer))state.ofrecer=x.ofrecer;
    if(x.operacionIrene)state.operacion=x.operacionIrene;
    if(x.impulso)state.impulso=x.impulso;
    if(Array.isArray(x.ventasMes))state._meses=x.ventasMes;
    state._extrasFalla=false;try{if(despues)despues();}catch(e){}
  },()=>{state._extrasFalla=true;try{if(despues)despues();}catch(e){}});
}
function cargarDinero(){
  const hero=document.getElementById('dinero-hero');
  if(!hero.innerHTML)hero.innerHTML='<div class="sk" style="height:180px"></div>';
  if(!document.getElementById('ventas-list').innerHTML)document.getElementById('ventas-list').innerHTML='<div class="sk" style="height:200px;margin-top:8px"></div>';
  let pendientes=2;const fin=st=>{if(!st)pendientes--;if(pendientes<=0)listo();};
  apiCached('inicio',{usuario:state.usuario,partes:'base'},(d,m)=>{
    if(d.dashboard&&d.dashboard.error){toast(d.dashboard.error,'err');return;}
    if(Array.isArray(d.catalogo))state.catalogo=aplicarOutbox(d.catalogo);
    if(Array.isArray(d.recientes))state.recientes=d.recientes;
    if(Array.isArray(d.detalle))state.detalle=d.detalle;
    if(Array.isArray(d.ofrecer))state.ofrecer=d.ofrecer;
    if(d.operacionIrene)state.operacion=d.operacionIrene;
    if(d.impulso)state.impulso=d.impulso;
    if(Array.isArray(d.cortes))state.cortes=d.cortes;
    state._dash=d.dashboard;renderDinero(d.dashboard,state._meses||[],m);fin(m.stale);
  },()=>{hero.innerHTML=vacio('wifi','No se pudo cargar','Desliza hacia abajo para reintentar.');fin(false);});
  cargarExtras(()=>{if(state._dash)renderDinero(state._dash,state._meses||[],{stale:false});});
  apiCached('misVentas',{vendedor:state.usuario},(d,m)=>{
    if(d.logros)renderLogros(d.logros);
    if(Array.isArray(d.ventas)){const firma=JSON.stringify(d.ventas);if(firma!==state.ventFirma){state.ventFirma=firma;state.ventas=d.ventas;renderVentas();}}
    fin(m.stale);
  },()=>{document.getElementById('ventas-list').innerHTML=vacio('wifi','No se pudieron cargar','Desliza hacia abajo para reintentar.');fin(false);});
}
function armarDinero(){
  const esIrene=state.usuario==='Irene';
  document.getElementById('dinero-hero').innerHTML=`
    <div class="hero" id="hero">
      <div class="top">
        <div class="hero-main">
          <div class="lbl tap" onclick="explicar('${esIrene?'negocio':'hero'}')">${esIrene?'Tu ganancia de '+mesActualNombre():state.usuario==='Alex'?'Irene te debe':'Le deben a Alex'} ›</div>
          <div class="val num tap" id="h-val" onclick="${esIrene?`explicar('negocio')`:`abrirDetalle('transferencia')`}">$0</div>
        </div>
      </div>
      <div class="sub" id="h-chips">${esIrene?'':'<span class="chip" id="h-pend">—</span><span class="chip tap" id="h-hoy" onclick="explicar(\'hoy\')">Hoy $0</span>'}</div>
      <div class="sub" id="h-cortes"></div>
      <div class="hbar tap" id="h-bar" onclick="abrirMeta()">
        <div class="hbar-h"><span id="h-bar-t">Meta de ${mesActualNombre()}</span><b class="num" id="h-bar-v">—</b></div>
        <div class="hbar-track"><i id="h-bar-i"></i></div>
        <div class="hbar-f" id="h-bar-f"></div>
      </div>
    </div>`;
  document.getElementById('dinero-cuenta').innerHTML=esIrene
    ?`<div class="group wrap" style="margin-top:14px"><div class="row tap" onclick="abrirDetalle('transferencia')"><div class="ico mango">${ICONS.cash}</div><div class="t"><b>Le debes a Alex</b><small id="tc-sub">del efectivo que guardas</small></div><div class="v num" id="tc-val">$0</div></div></div>`
    :`<div id="sec-quedan">
      <div class="section-title">Lo que ganan ellas</div>
      <div class="group wrap">
        ${fila('user','Ganancia de Irene','v-girene','pos','gIrene','','de lo que aún no liquida · es suya')}
        <div id="row-gmama">${fila('user','Ganancia de Mamá','v-gmama','pos','gMama','','de lo que aún no liquida · es suya')}</div>
      </div></div>`;
  document.getElementById('mes-wrap').innerHTML=esIrene?'':`
    <div class="section-title">Este mes</div>
    <div class="group">
      ${fila('cash','Tu ganancia del mes','v-gmes','pos','gMesAlex','','de tus ventas · es tuya')}
      ${fila('sum','Ventas del mes','v-total','','totalMes','grey','<span id="v-total-cmp"></span>','','mes')}
      ${fila('box','Artículos vendidos','v-art','','artMes','grey','piezas vendidas este mes','','mes')}
      ${fila('moto','Motomandado del mes','v-moto','neg','moto','mango','gastado en envíos este mes')}
    </div>
    ${state.usuario==='Alex'?`<button class="analisis-cta" onclick="abrirAnalisis()">
      <div class="ic"><svg viewBox="0 0 24 24"><path d="M4 19V9M10 19V5M16 19v-7M22 19H2"/></svg></div>
      <div class="t"><b>Análisis de tu negocio</b><small>Dónde está tu dinero, qué tan rápido sale y cuánto ganas de verdad</small></div>
      <span class="fl">›</span></button>`:''}
    <div class="section-title">Historial</div>
    <div class="chart-card">
      <div class="chart-head"><b>Ventas</b><div class="chart-tabs"><button class="${state.chartTab!=='semana'?'on':''}" onclick="setChartTab('mes')">12 meses</button><button class="${state.chartTab==='semana'?'on':''}" onclick="setChartTab('semana')">7 días</button></div></div>
      <div class="chart" id="chart"><div class="sk" style="height:100%"></div></div>
    </div>`;
}
function setChartTab(t){buzz();state.chartTab=t;const c=document.getElementById('chart');if(c)c.dataset.firma='';document.querySelectorAll('.chart-tabs button').forEach((b,i)=>b.classList.toggle('on',(i===0)!==(t==='semana')));renderDinero(state._dash,state._meses,{stale:true});}
/* La foto se descarga solo cuando tocan Compartir (antes se bajaba en cada apertura de hoja). */
function compartirProducto(btn){
  const p=state.producto;if(!p)return;buzz(12);
  const texto=`${p.descripcion}\nPrecio: $${precio(p.precio)}`;
  const soloTexto=()=>{if(navigator.share)navigator.share({text:texto}).catch(()=>{});else window.open('https://wa.me/?text='+encodeURIComponent(texto),'_blank');};
  if(state._shareFile&&state._shareFile._p===p){navigator.share({files:[state._shareFile],text:texto}).catch(()=>{});return;}
  if(!p.imagen||!navigator.canShare){soloTexto();return;}
  const txt=btn&&btn.tagName==='BUTTON'?btn:null;if(txt)txt.textContent='Preparando foto…';
  api('fotoProducto',{descripcion:p.descripcion}).then(f=>{
    if(txt)txt.textContent='↗ Compartir con foto';
    if(!f||!f.base64){soloTexto();return;}
    const bin=atob(f.base64),arr=new Uint8Array(bin.length);for(let k=0;k<bin.length;k++)arr[k]=bin.charCodeAt(k);
    const file=new File([arr],(p.descripcion||'producto')+'.jpg',{type:f.mime||'image/jpeg'});
    if(!navigator.canShare({files:[file]})){soloTexto();return;}
    file._p=p;state._shareFile=file;
    navigator.share({files:[file],text:texto}).catch(err=>{
      if(err&&err.name==='NotAllowedError')toast('Foto lista, toca Compartir de nuevo');
    });
  }).catch(()=>{if(txt)txt.textContent='↗ Compartir con foto';soloTexto();});
}
function renderDinero(d,meses,m){
  if(state._dinArmado!==state.usuario){armarDinero();state._dinArmado=state.usuario;}
  else if(!m.stale){const h=document.getElementById('hero');if(h){h.classList.remove('refresh');void h.offsetWidth;h.classList.add('refresh');}}
  const $=id=>document.getElementById(id);state._dash=d;state._meses=meses;
  const esIrene=state.usuario==='Irene',o=state.operacion;
  if(esIrene){
    if(o)tick($('h-val'),o.gMesTotal);else $('h-val').textContent=state._extrasFalla?'—':'…';
    $('h-chips').innerHTML=(o&&o.gMesPropio?`<span class="chip">De tu mercancía $${pesos(o.gMesPropio)}</span>`:'')+(o&&o.gMesAjeno?`<span class="chip">Vendiendo lo de Alex $${pesos(o.gMesAjeno)}</span>`:'')+(o&&state._extrasFalla?'<span class="chip">Sin actualizar · desliza para reintentar</span>':'')+rachaChip()||(o?'<span class="chip">Aún sin ventas este mes</span>':(state._extrasFalla?'<span class="chip">No se pudo cargar tu ganancia · desliza para reintentar</span>':''));
    tick($('tc-val'),d.porTransferir);
    $('tc-sub').textContent=d.cortesAbiertos?`Corte abierto: faltan $${pesos(d.saldoCortes)}${d.sinCorte>0?` · nuevas $${pesos(d.sinCorte)}`:''}`:`${d.totalVentas} venta${d.totalVentas===1?'':'s'} sin liquidar · toca para ver la cuenta`;
    renderChipsCortes(d);
  }else{
  tick($('h-val'),d.porTransferir);
  const prev=meses.length>1?meses[meses.length-2]:null,cmp=$('v-total-cmp');
  if(cmp)cmp.textContent=prev?`${mesLargo(prev.label).split(' ')[0]} $${pesos(prev.total)} → ${mesActualNombre()} $${pesos(d.ventasTotalesMes)}`:'';
  $('h-pend').textContent=`${d.totalVentas} venta${d.totalVentas===1?'':'s'} sin liquidar`;
  $('h-hoy').textContent='Hoy $'+pesos(d.ventasHoyTotal!=null?d.ventasHoyTotal:d.ventasHoy);
  const rc=$('h-racha');if(rc)rc.remove();$('h-chips').insertAdjacentHTML('beforeend',rachaChip());
  renderChipsCortes(d);
  }
  renderMeta();renderCortes();
  renderNegocio();
  if(!esIrene){
  tick($('v-girene'),d.gananciaIrene);$('row-gmama').style.display=(d.gananciaMama||0)>0?'':'none';tick($('v-gmama'),d.gananciaMama||0);
  tick($('v-moto'),d.gastoMotomandado);
  if(state.impulso)tick($('v-gmes'),state.impulso.gananciaMes||0);else $('v-gmes').textContent=state._extrasFalla?'—':'…';
  tick($('v-total'),d.ventasTotalesMes);tick($('v-art'),d.articulosMesTotal!=null?d.articulosMesTotal:d.articulosMes,{prefix:'',fmt:entero});
  }
  const c=$('chart');if(!c)return;
  if(state.chartTab==='semana'){
    const D=['dom','lun','mar','mié','jue','vie','sáb'],hoy=new Date(),sem=(d.ventasSemana||[]).map((t,i)=>{const f=new Date(hoy);f.setDate(hoy.getDate()-(6-i));return{label:(i===6?'hoy':D[f.getDay()])+' ',cantidad:0,total:t};});
    const firma='s'+JSON.stringify(sem);if(c.dataset.firma!==firma){c.dataset.firma=firma;renderChart(sem,true);}return;
  }
  if(!meses.length){c.innerHTML=vacio('leaf','Sin ventas registradas aún');return;}
  const firma=JSON.stringify(meses);
  if(c.dataset.firma!==firma){c.dataset.firma=firma;renderChart(meses);}
}
/* Anillo: ventas de este mes comparadas con el mejor mes anterior (récord). Sin metas fijas. */
function renderNegocio(){
  const w=document.getElementById('neg-wrap');if(!w)return;
  const o=state.operacion;
  if(state.usuario!=='Irene'||!o){w.innerHTML='';w.dataset.firma='';return;}
  const valorVenta=state.catalogo.filter(esDeIrene).reduce((s,p)=>s+(Number(p.precio)||0)*(Number(p.stock)||0),0),recuperado=o.inversion-o.valorStock;
  const firma=JSON.stringify(o)+'|'+valorVenta;if(w.dataset.firma===firma)return;w.dataset.firma=firma;
  w.innerHTML=`<div class="section-title">Tu negocio</div>
    <div class="group wrap">
      <div class="row tap" onclick="explicar('inversion')"><div class="ico grey">${ICONS.cash}</div><div class="t"><b>Inversión en tu mercancía</b><small>${recuperado>0?`ya recuperaste $${pesos(recuperado)} vendiendo`:'todo sigue en tu inventario'}</small></div><div class="v num">$${pesos(o.inversion)}</div></div>
      <div class="row tap" onclick="explicar('stockIrene')"><div class="ico">${ICONS.box}</div><div class="t"><b>Si vendes todo tu stock</b><small>${o.piezasStock} pieza${o.piezasStock===1?'':'s'} · te costaron $${pesos(o.valorStock)} · ganarías $${pesos(valorVenta-o.valorStock)}</small></div><div class="v num pos">$${pesos(valorVenta)}</div></div>
    </div>`;
}
/* Racha: solo se muestra cuando existe. Nunca lo contrario ("llevas N días sin vender"). */
function rachaChip(){const im=state.impulso||{},r=im.racha||0;if(r<2)return'';const u=im.rachaUnidad==='semanas'?`${r} semanas seguidas vendiendo`:`${r} días seguidos vendiendo`;return`<span class="chip" id="h-racha"><svg viewBox="0 0 24 24" style="width:13px;height:13px;stroke:currentColor;fill:none;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round;vertical-align:-2px;margin-right:4px"><path d="M12 3c1 3 4 4 4 8a4 4 0 0 1-8 0c0-1 .5-2 1-2.5 0 1.5 1 2.5 2 2.5-1-3 0-5 1-8z"/></svg>${u}</span>`;}
/* Barra del hero: la ganancia del usuario contra SU meta del mes. La distancia se dice en ventas, no solo en pesos. */
function renderMeta(){
  const $=id=>document.getElementById(id),bar=$('h-bar');if(!bar)return;
  const im=state.impulso,mes=mesActualNombre();
  if(!im){$('h-bar-t').textContent='Meta de '+mes;$('h-bar-v').textContent='—';$('h-bar-f').textContent='';return;}
  const g=im.gananciaMes||0,meta=im.meta||0;
  bar.classList.toggle('record',meta>0&&g>=meta);
  if(!meta){
    $('h-bar-t').textContent='Ponte una meta para '+mes;$('h-bar-v').textContent='›';
    $('h-bar-i').style.width='0%';
    $('h-bar-f').textContent=g>0?`Llevas $${pesos(g)} de ganancia. Una meta clara ayuda a vender más.`:'Una meta clara ayuda a vender más. Toca para elegirla.';
    return;
  }
  $('h-bar-t').textContent=`Meta de ${mes}`;
  $('h-bar-v').textContent=`$${pesos(g)} de $${pesos(meta)}`;
  $('h-bar-i').style.width=(Math.min(1,g/meta)*100)+'%';
  if(g>=meta){
    $('h-bar-f').textContent=`¡Meta cumplida! Vas $${pesos(g-meta)} arriba.`;
    const k=`oc:meta-ok:${state.usuario}:${new Date().getMonth()}`;let ya='';try{ya=localStorage.getItem(k);}catch(e){}
    if(!ya){try{localStorage.setItem(k,'1');}catch(e){}buzz([30,40,60]);confetiRapido();toast(`¡Cumpliste tu meta de ${mes}! 🎉`,'ok');}
  }else{
    const falta=meta-g,n=im.promedio>0?Math.max(1,Math.ceil(falta/im.promedio)):0;
    $('h-bar-f').textContent=`Faltan $${pesos(falta)}`+(n?` · ${n===1?'una venta más':'unas '+n+' ventas más'}`:'');
  }
}
function confetiRapido(){
  const colors=['#1D9E75','#F59E0B','#E5484D','#3B82F6','#A855F7'],w=document.createElement('div');w.className='confeti-wrap';
  w.innerHTML=Array.from({length:30},(_,i)=>`<div class="confetti" style="left:50%;top:30%;background:${colors[i%5]};--dx:${(Math.random()-.5)*420}px;--dy:${(Math.random()-.3)*420}px;animation-delay:${Math.random()*.25}s"></div>`).join('');
  document.body.appendChild(w);setTimeout(()=>w.remove(),1800);
}
/* Hoja para fijar la meta del mes */
function abrirMeta(){
  buzz();const im=state.impulso||{},mes=mesActualNombre();
  const sug=[];
  if(im.record>0){sug.push(['Igualar tu récord',Math.round(im.record)]);sug.push(['Superarlo un poco',Math.round(im.record*1.1/50)*50]);}
  else if(im.gananciaMes>0)sug.push(['El doble de lo que llevas',Math.round(im.gananciaMes*2/50)*50]);
  document.getElementById('meta-titulo').textContent=`Tu meta de ${mes}`;
  document.getElementById('meta-body').innerHTML=`
    <p class="exp-p">¿Cuánto quieres <b>ganar</b> este mes? Es tu meta, nadie más la ve. Puedes cambiarla cuando quieras.</p>
    ${sug.length?`<div class="opts" style="margin-bottom:14px">${sug.map(([t,v])=>`<button class="opt" onclick="document.getElementById('meta-monto').value=${v};buzz()">${t}<br><b>$${pesos(v)}</b></button>`).join('')}</div>`:''}
    <div class="money"><span>$</span><input id="meta-monto" type="number" inputmode="numeric" placeholder="0" value="${im.meta||''}"></div>
    ${im.gananciaMes>0?`<div class="quick-hint" style="padding-top:10px">Llevas $${pesos(im.gananciaMes)} este mes${im.promedio>0?` · ganas unos $${pesos(im.promedio)} por venta`:''}</div>`:''}
    <div style="margin-top:18px"><button class="btn primary" id="meta-btn" onclick="guardarMeta()">Guardar meta</button>${im.meta?`<button class="btn ghost" onclick="guardarMeta(0)">Quitar la meta</button>`:`<button class="btn ghost" onclick="cerrarMeta()">Ahora no</button>`}</div>`;
  document.getElementById('sheet-meta').classList.remove('hidden');
  setTimeout(()=>{const i=document.getElementById('meta-monto');if(i&&!i.value)i.focus();},350);
}
function cerrarMeta(){document.getElementById('sheet-meta').classList.add('hidden');}
function guardarMeta(v){
  const monto=v===0?0:Number(document.getElementById('meta-monto').value);
  if(!(monto>=0)){toast('Escribe un monto','err');return;}
  const b=document.getElementById('meta-btn');b.disabled=true;b.textContent='Guardando…';
  apiPost('guardarMeta',{usuario:state.usuario,monto}).then(r=>{
    if(!r.success){toast(r.error||'No se pudo guardar','err');b.disabled=false;b.textContent='Guardar meta';return;}
    state.impulso=Object.assign({},state.impulso||{},{meta:monto});state.dirty=true;
    cerrarMeta();buzz(12);toast(monto?`Meta de ${mesActualNombre()}: $${pesos(monto)}`:'Meta quitada','ok');renderMeta();
  }).catch(err=>{toast(err.api?err.message:'Sin conexión, no se guardó','err');b.disabled=false;b.textContent='Guardar meta';});
}
function fila(ico,label,id,cls,help,tone='',sub='',extra='',detalle=''){
  return `<div class="row tap" onclick="${detalle?`abrirDetalle('${detalle}')`:`explicar('${help}')`}">
    <div class="ico ${tone}">${ICONS[ico]}</div>
    <div class="t"><b>${label}</b>${sub?`<small>${sub}</small>`:''}</div>${extra}
    <div class="v ${cls} num" id="${id}">—</div></div>`;
}
function renderSpark(v){
  const s=document.getElementById('spark');if(!s)return;
  const firma=v.join(',');if(s.dataset.firma===firma)return;s.dataset.firma=firma;
  const max=Math.max(...v,1),W=72,H=26,P=3;
  const pts=v.map((x,i)=>[P+i*((W-2*P)/6),H-P-(x/max)*(H-2*P)]);
  const path=pts.map((p,i)=>{if(!i)return`M${p[0]},${p[1]}`;const q=pts[i-1],cx=(q[0]+p[0])/2;return`C${cx},${q[1]} ${cx},${p[1]} ${p[0]},${p[1]}`;}).join(' ');
  const l=pts[pts.length-1];
  s.innerHTML=`<path d="${path}"/><circle cx="${l[0]}" cy="${l[1]}" r="2.5"/>`;
}

/* ---------- CHART: barras ---------- */
function renderChart(data,semana){
  const c=document.getElementById('chart');c.innerHTML='';
  const W=c.offsetWidth||320,H=190,P={t:22,r:6,b:26,l:6};
  const cw=W-P.l-P.r,ch=H-P.t-P.b,max=Math.max(...data.map(d=>d.total),100);
  const n=data.length,slot=cw/n,bw=Math.min(28,slot*.62);
  const bars=data.map((d,i)=>({x:P.l+i*slot+(slot-bw)/2,y:P.t+ch-(d.total/max)*ch,h:(d.total/max)*ch,d}));
  const step=(n>6&&!semana)?2:1;
  let svg=`<svg viewBox="0 0 ${W} ${H}"><defs><linearGradient id="barg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--selva)" stop-opacity=".55"/><stop offset="1" stop-color="var(--selva)" stop-opacity=".2"/></linearGradient><linearGradient id="bargc" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--selva)"/><stop offset="1" stop-color="var(--hero-a)"/></linearGradient></defs>`;
  bars.forEach((b,i)=>{
    svg+=`<rect class="bar ${i===n-1?'cur':''}" data-i="${i}" x="${b.x}" y="${b.y}" width="${bw}" height="${Math.max(b.h,2)}" rx="${Math.min(6,bw/2)}" style="animation-delay:${i*45}ms"/>`;
    if((n-1-i)%step===0)svg+=`<text x="${b.x+bw/2}" y="${H-6}" text-anchor="middle" font-size="11" font-weight="600" fill="var(--muted)">${b.d.label.split(' ')[0]}</text>`;
  });
  const last=bars[n-1];
  svg+=`<text x="${last.x+bw/2}" y="${last.y-7}" text-anchor="middle" font-size="11" font-weight="800" fill="var(--selva)">$${pesos(last.d.total)}</text></svg><div class="tip" id="tip"></div>`;
  c.innerHTML=svg;
  c._bars=bars;c._bw=bw;c._W=W;   // datos vivos para los listeners (que se instalan una sola vez)
  if(!c.dataset.wired){c.dataset.wired='1';
    let hit=null;
    const show=ev=>{
      const tip=document.getElementById('tip');if(!tip||!c._bars)return;
      const r=c.getBoundingClientRect(),x=(ev.touches?ev.touches[0].clientX:ev.clientX)-r.left;
      const b=c._bars.reduce((a,q)=>Math.abs(q.x+c._bw/2-x)<Math.abs(a.x+c._bw/2-x)?q:a);
      if(hit)hit.classList.remove('hit');hit=c.querySelector(`.bar[data-i="${c._bars.indexOf(b)}"]`);if(hit)hit.classList.add('hit');
      tip.textContent=`${b.d.label.trim()} · $${pesos(b.d.total)}${b.d.cantidad?` · ${b.d.cantidad} art.`:''}`;
      tip.style.left=Math.max(90,Math.min(c._W-90,b.x+c._bw/2))+'px';tip.style.top='0px';tip.classList.add('on');
    };
    const hide=()=>{const tip=document.getElementById('tip');if(tip)tip.classList.remove('on');if(hit){hit.classList.remove('hit');hit=null;}};
    c.addEventListener('touchstart',show,{passive:true});c.addEventListener('touchmove',show,{passive:true});c.addEventListener('touchend',hide);
    c.addEventListener('mousemove',show);c.addEventListener('mouseleave',hide);
  }
}

/* ---------- CATÁLOGO ---------- */
const SVG_GRID='<svg viewBox="0 0 24 24"><rect x="4" y="4" width="6" height="6" rx="1.5"/><rect x="14" y="4" width="6" height="6" rx="1.5"/><rect x="4" y="14" width="6" height="6" rx="1.5"/><rect x="14" y="14" width="6" height="6" rx="1.5"/></svg>';
const SVG_LIST='<svg viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h16"/></svg>';
function pintarToggle(){document.getElementById('toggle').innerHTML=state.grid?SVG_LIST:SVG_GRID;}
function toggleVista(){buzz();state.grid=!state.grid;pintarToggle();renderCatalogo();}
function abrirAlta(){
  state.editando=null;prepararAlta();
  document.getElementById('np-titulo').innerHTML='Agregar producto <span class="tag-irene">de Irene</span>';
  document.getElementById('np-cant-lbl').textContent='Cantidad de piezas';
  document.getElementById('np-btn').textContent='Agregar a mi inventario';
  document.getElementById('np-del').classList.add('hidden');document.getElementById('np-del-conf').classList.add('hidden');
  document.getElementById('sheet-alta').classList.remove('hidden');
  setTimeout(()=>document.getElementById('np-desc').focus(),350);
}
/* Editar un producto de Irene: mismo formulario, relleno. Los cambios solo tocan las piezas sin vender. */
function abrirEdicion(){
  const p=state.producto;if(!p||!esDeIrene(p))return;
  if(!p.pid){toast('Este producto no tiene un identificador. Solicita a Alex que lo revise para poder editarlo.','err');return;}
  state.editando=p;cerrarVenta();prepararAlta();
  document.getElementById('np-titulo').textContent='Editar producto';
  document.getElementById('np-desc').value=p.descripcion;document.getElementById('np-cat').value=p.categoria||'';
  document.getElementById('np-costo').value=p.costoFinal||'';document.getElementById('np-precio').value=p.precio||'';
  state.npN=Number(p.stock)||1;document.getElementById('np-n').textContent=state.npN;
  document.getElementById('np-cant-lbl').textContent='Piezas sin vender';
  if(p.imagen){const fb=document.getElementById('np-foto-btn');fb.classList.add('ok');fb.innerHTML=`<img src="${esc(p.imagen)}" alt=""><span id="np-foto-txt">Foto actual · toca para cambiarla</span>`;}
  document.getElementById('np-btn').textContent='Guardar cambios';
  document.getElementById('np-del').classList.remove('hidden');document.getElementById('np-del-conf').classList.add('hidden');
  document.getElementById('sheet-alta').classList.remove('hidden');
}
function prepararAlta(){
  buzz();state.npN=1;document.getElementById('np-n').textContent='1';npFotoData=null;npFotos=[];
  const fb=document.getElementById('np-foto-btn');fb.classList.remove('ok');fb.innerHTML='<svg viewBox="0 0 24 24"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg><span id="np-foto-txt">Tomar o elegir fotos</span>';document.getElementById('np-foto').value='';
  ['np-desc','np-cat','np-costo','np-precio'].forEach(id=>document.getElementById(id).value='');
  document.getElementById('cats-list').innerHTML=[...new Set(state.catalogo.map(p=>p.categoria))].sort().map(c=>`<option value="${esc(c)}">`).join('');
  document.getElementById('np-btn').disabled=false;
}
function cerrarAlta(){document.getElementById('sheet-alta').classList.add('hidden');}
let npFotoData=null,npFotos=[];   // npFotos: todas las fotos elegidas (la 1a es la principal)
/* Comprime la foto en el teléfono (máx 1280px, JPEG) antes de mandarla. */
/* Encoge una foto y la devuelve como base64. Igual que antes, pero para una sola
   pieza, para poder repetirlo con todas las que elija. */
function npEncoge(f){
  return new Promise((ok,mal)=>{
    const img=new Image(),url=URL.createObjectURL(f);
    img.onload=()=>{
      const max=1280,k=Math.min(1,max/Math.max(img.width,img.height));
      const c=document.createElement('canvas');c.width=Math.round(img.width*k);c.height=Math.round(img.height*k);
      c.getContext('2d').drawImage(img,0,0,c.width,c.height);
      const dataUrl=c.toDataURL('image/jpeg',0.82);
      URL.revokeObjectURL(url);ok({b64:dataUrl.split(',')[1],url:dataUrl});
    };
    img.onerror=()=>{URL.revokeObjectURL(url);mal(new Error('foto ilegible'));};
    img.src=url;
  });
}
/* Acepta VARIAS fotos. La primera es la principal; las demas van como tomas extra. */
async function npFoto(inp){
  const fs=inp.files?[...inp.files].slice(0,4):[];if(!fs.length)return;
  const btn=document.getElementById('np-foto-btn'),txt=document.getElementById('np-foto-txt');
  if(txt)txt.textContent='Preparando fotos…';
  npFotos=[];
  for(const f of fs){try{npFotos.push(await npEncoge(f));}catch(e){}}
  if(!npFotos.length){if(txt)txt.textContent='No se pudieron cargar las fotos. Selecciona otras imágenes.';npFotoData=null;return;}
  npFotoData=npFotos[0].b64;
  btn.classList.add('ok');
  btn.innerHTML=npFotos.map(x=>`<img src="${x.url}" alt="">`).join('')+
    `<span>${npFotos.length===1?'Foto lista':npFotos.length+' fotos listas'} · toca para cambiar</span>`;
}
function npCant(d){buzz();state.npN=Math.min(50,Math.max(1,state.npN+d));document.getElementById('np-n').textContent=state.npN;}
function guardarProducto(){
  const v=id=>document.getElementById(id).value.trim();
  const ed=state.editando;
  const producto={origen:'Irene',pid:ed?ed.pid:'',descripcion:v('np-desc'),categoria:v('np-cat'),costo:coma(v('np-costo')),precio:coma(v('np-precio')),cantidad:state.npN};
  const etiqueta=ed?'Guardar cambios':'Agregar a mi inventario';
  if(!producto.descripcion||!producto.categoria||!(Number(producto.costo)>0)||!(Number(producto.precio)>0)){toast('Completa la descripción y la categoría e ingresa un costo y un precio mayores que cero.','err');return;}
  const b=document.getElementById('np-btn');b.disabled=true;b.textContent='Guardando…';
  apiPost(ed?'editarProducto':'agregarProducto',{producto}).then(async r=>{
    if(!r.success){toast(r.error||'No se pudo guardar','err');b.disabled=false;b.textContent=etiqueta;return;}
    if(npFotoData){
      const lote=npFotos.length?npFotos:[{b64:npFotoData}];
      let fallaron=0;
      for(let i=0;i<lote.length;i++){
        b.textContent=lote.length>1?`Subiendo foto ${i+1} de ${lote.length}…`:'Subiendo foto…';
        try{
          const rf=await apiPost('subirFoto',{descripcion:producto.descripcion,pid:r.pid||(ed&&ed.pid)||'',claveApp:lote[i].k||(lote[i].k=crypto.randomUUID()),base64:lote[i].b64,mime:'image/jpeg',principal:i===0&&!!ed});
          if(!rf.success)fallaron++;
        }catch(e){fallaron++;}
      }
      if(fallaron)toast(`Producto guardado, pero ${fallaron} foto${fallaron===1?'':'s'} no subió`,'err');
    }
    cerrarAlta();buzz([20,30,20]);
    toast(ed?`Cambios guardados en "${producto.descripcion}"`:`${r.agregados} pieza${r.agregados===1?'':'s'} de "${producto.descripcion}" en tu inventario`,'ok');
    state.editando=null;state.producto=null;
    state.dirty=true;state.catFirma='';cargarCatalogo();
  }).catch(err=>{toast(err.api?err.message:'Sin conexión, no se guardó','err');b.disabled=false;b.textContent=etiqueta;});
}
function pedirEliminar(){buzz();const p=state.editando;if(!p)return;
  document.getElementById('np-del-txt').textContent=`Se quitan ${p.stock} pieza${Number(p.stock)===1?'':'s'} sin vender de "${p.descripcion}". Las ventas ya registradas no cambian.`;
  document.getElementById('np-del').classList.add('hidden');document.getElementById('np-del-conf').classList.remove('hidden');
  document.querySelector('#sheet-alta .sheet').scrollTo({top:9999,behavior:'smooth'});}
function cancelarEliminar(){document.getElementById('np-del').classList.remove('hidden');document.getElementById('np-del-conf').classList.add('hidden');}
function eliminarProducto(){
  const p=state.editando;if(!p)return;buzz(20);
  const b=document.getElementById('np-del-si');b.disabled=true;b.textContent='Eliminando…';
  apiPost('eliminarProducto',{producto:{origen:'Irene',pid:p.pid}}).then(r=>{
    if(!r.success){toast(r.error||'No se pudo eliminar','err');b.disabled=false;b.textContent='Sí, eliminar';return;}
    state.catalogo=state.catalogo.filter(x=>x!==p);state.editando=null;state.producto=null;
    cerrarAlta();toast(`"${p.descripcion}" eliminado de tu inventario`,'ok');state.dirty=true;state.catFirma='';cargarCatalogo();
  }).catch(err=>{toast(err.api?err.message:'Sin conexión, no se eliminó','err');b.disabled=false;b.textContent='Sí, eliminar';});
}
function cargarCatalogo(){
  const l=document.getElementById('catalogo-list');
  if(state.catalogo.length){renderCats();renderCatalogo();}
  else l.innerHTML='<div class="sk" style="height:60px;margin-top:16px"></div><div class="sk" style="height:180px;margin-top:10px"></div>';
  apiCached('inicio',{usuario:state.usuario,partes:'base'},(d,m)=>{
    if(d.dashboard&&d.dashboard.error){toast(d.dashboard.error,'err');return;}
    if(Array.isArray(d.recientes))state.recientes=d.recientes;
    if(Array.isArray(d.detalle))state.detalle=d.detalle;
    if(Array.isArray(d.ofrecer))state.ofrecer=d.ofrecer;
    if(d.operacionIrene)state.operacion=d.operacionIrene;
    if(d.impulso)state.impulso=d.impulso;
    if(Array.isArray(d.cortes))state.cortes=d.cortes;
    state._dash=d.dashboard;if(Array.isArray(d.ventasMes))state._meses=d.ventasMes;
    if(Array.isArray(d.catalogo)){const firma=JSON.stringify(d.catalogo)+outboxFirma();if(firma!==state.catFirma){state.catFirma=firma;state.catalogo=aplicarOutbox(d.catalogo);renderCats();renderCatalogo();}else renderStrips(document.getElementById('search').value.trim().toLowerCase());}
    if(!m.stale)listo();
  },()=>{l.innerHTML=vacio('wifi','No se pudo cargar','Desliza hacia abajo para reintentar.');listo();});
  cargarExtras(()=>{if(state.catalogo.length)renderStrips(document.getElementById('search').value.trim().toLowerCase());});
}
function renderDuenos(){
  const w=document.getElementById('duenos');if(!w)return;
  const hayIrene=state.catalogo.some(p=>p.origen==='Irene'),hayAlex=state.catalogo.some(p=>p.origen!=='Irene');
  if(!hayIrene||!hayAlex){w.innerHTML='';if(state.dueno!=='todos')state.dueno='todos';return;}
  const yo=state.usuario;
  const ops=[['todos','Todo'],['Irene',yo==='Irene'?'Mi mercancía':'De Irene'],['Alex',yo==='Irene'?'De Alex':(yo==='Alex'?'Mi mercancía':'De Alex')]];
  w.innerHTML=ops.map(([v,l])=>`<button class="cat ${state.dueno===v?'on':''}" onclick="setDueno('${v}')">${l}</button>`).join('');
}
function setDueno(v){buzz();state.dueno=v;renderDuenos();renderCats();renderCatalogo();}
function filtroDueno(p){return state.dueno==='todos'||(state.dueno==='Irene'?p.origen==='Irene':p.origen!=='Irene');}
function renderCats(){
  renderDuenos();
  const base=state.catalogo.filter(filtroDueno);
  const counts={};base.forEach(p=>counts[p.categoria]=(counts[p.categoria]||0)+p.stock);
  const cats=['Todas',...Object.keys(counts).sort()];
  if(!cats.includes(state.cat))state.cat='Todas';
  const chips=cats.map(c=>`<button class="cat ${state.cat===c?'on':''}" data-c="${esc(c)}" onclick="setCat(this.dataset.c)">${esc(c)}<span class="n">${c==='Todas'?base.reduce((a,p)=>a+p.stock,0):counts[c]}</span></button>`).join('');
  // Con 11 categorías la tira obliga a deslizar a ciegas: este botón abre el mosaico completo.
  const ver=cats.length>4?`<button class="cat ver-cats" onclick="abrirCats()"><svg viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="7" rx="1.6"/><rect x="14" y="3" width="7" height="7" rx="1.6"/><rect x="3" y="14" width="7" height="7" rx="1.6"/><rect x="14" y="14" width="7" height="7" rx="1.6"/></svg>Ver todas</button>`:'';
  document.getElementById('cats').innerHTML=chips+ver;
}

/* ---------- MOSAICO DE CATEGORÍAS ----------
   Las 11 categorías de un vistazo, con foto y cuántas piezas hay. Evita deslizar
   la tira a ciegas para llegar a la última. Mismo lenguaje que el catálogo público. */
function abrirCats(){
  buzz();
  const base=state.catalogo.filter(filtroDueno);
  const counts={},foto={};
  base.forEach(p=>{counts[p.categoria]=(counts[p.categoria]||0)+p.stock;if(!foto[p.categoria]&&p.imagen)foto[p.categoria]=p.imagen;});
  const cats=Object.keys(counts).sort((a,b)=>counts[b]-counts[a]);
  const total=base.reduce((a,p)=>a+p.stock,0);
  const tile=(c,n,img)=>`<button class="ctile ${state.cat===c?'on':''}" data-c="${esc(c)}" onclick="elegirCat(this.dataset.c)" style="--ph:${phColor(c)}">
      ${img?`<img src="${esc(img)}" alt="" loading="lazy" onload="this.classList.add('ok')">`:catIcon(c).replace('<svg','<svg class="ph"')}
      <div class="vel"></div><div class="tx"><b>${esc(c)}</b><small>${n} pieza${n===1?'':'s'}</small></div></button>`;
  document.getElementById('cats-body').innerHTML=
    `<button class="ctile todas ${state.cat==='Todas'?'on':''}" onclick="elegirCat('Todas')"><div class="tx"><b>Todo el inventario</b><small>${total} pieza${total===1?'':'s'} · ${base.length} producto${base.length===1?'':'s'}</small></div></button>
     <div class="ctiles">${cats.map(c=>tile(c,counts[c],foto[c])).join('')}</div>`;
  document.getElementById('sheet-cats').classList.remove('hidden');
  document.querySelector('#sheet-cats .sheet').scrollTo({top:0});
}
function cerrarCats(){document.getElementById('sheet-cats').classList.add('hidden');}
function elegirCat(c){cerrarCats();setCat(c);window.scrollTo({top:0,behavior:'smooth'});}

function setCat(c){buzz();state.cat=c;renderCats();renderCatalogo();document.querySelector('.cat.on')?.scrollIntoView({inline:'center',block:'nearest',behavior:'smooth'});}
function stockDots(n,sinNum){const m=Math.min(n,5);return`<div class="stock">${Array.from({length:5},(_,i)=>`<i class="${i<m?'':'off'}"></i>`).join('')}${sinNum?'':`<small>${n}</small>`}</div>`;}
function miniCard(p,tag){
  return`<button class="mini" data-d="${esc(p.descripcion)}" data-pid="${esc(p.pid||'')}" data-o="${esc(p.origen||'')}" onclick="venderProducto(this.dataset.d,this.dataset.pid,this.dataset.o)">${thumb(p)}${tag||''}<div class="mi"><b>${esc(p.descripcion)}</b><small>${knPrecioHTML(p)}</small></div></button>`;
}
function renderStrips(q){
  const w=document.getElementById('cat-strips');if(!w)return;
  if(q||state.cat!=='Todas'||!state.catalogo.length){w.innerHTML='';w.dataset.firma='';return;}
  const baseD=state.catalogo.filter(filtroDueno);
  const bajos=baseD.filter(p=>p.stock<=2).sort((a,b)=>a.stock-b.stock||b.precio-a.precio);
  // "Sale rápido": lo que más se ha vendido en 60 días y sigue en stock (viene del backend)
  const rapidos=(state.ofrecer||[]).filter(p=>p.vendidos60>0).map(p=>baseD.find(x=>mismoProd(x,p))&&Object.assign({},baseD.find(x=>mismoProd(x,p)),{vendidos60:p.vendidos60})).filter(Boolean).slice(0,8);
  // "Recién llegados": lo comprado en los últimos 45 días, lo más nuevo primero
  const LIM=45*864e5, ahora=Date.now();
  const nuevos=baseD.filter(p=>p.agregado&&(ahora-p.agregado)<LIM).sort((a,b)=>b.agregado-a.agregado).slice(0,10);
  const diasDe=t=>{const d=Math.max(0,Math.round((ahora-t)/864e5));return d<=1?'Hoy':d<7?d+' días':d<14?'1 semana':Math.round(d/7)+' semanas';};
  const firma=JSON.stringify([bajos.map(p=>p.descripcion+p.stock+'|'+p.precio+'|'+(p.antes||0)),rapidos.map(p=>p.descripcion+p.stock+'|'+p.precio+'|'+(p.antes||0)),nuevos.map(p=>p.descripcion+p.stock+'|'+p.precio+'|'+(p.antes||0))]);
  if(w.dataset.firma===firma)return;w.dataset.firma=firma;
  w.innerHTML=(nuevos.length?`<div class="section-title">Recién llegados <span class="hint">${nuevos.length} producto${nuevos.length===1?'':'s'} nuevo${nuevos.length===1?'':'s'}</span></div>
    <div class="strip-h stagger">${nuevos.map(p=>miniCard(p,`<span class="tag n">${diasDe(p.agregado)}</span>`)).join('')}</div>`:'')+
    (rapidos.length?`<div class="section-title">Lo que más sale <span class="hint">Toca para vender o compartir</span></div>
    <div class="strip-h stagger">${rapidos.map(p=>miniCard(p,`<span class="tag n">${p.vendidos60} en 60 días</span>`)).join('')}</div>`:'')+
    (bajos.length?`<div class="section-title">Por agotarse <span class="hint">${bajos.length} producto${bajos.length===1?'':'s'}</span></div>
    <div class="strip-h stagger">${bajos.map(p=>miniCard(p,p.stock===1?'<span class="tag">Última</span>':'<span class="tag two">Quedan 2</span>')).join('')}</div>`:'')+
    ((nuevos.length||rapidos.length||bajos.length)?`<div class="section-title" style="padding-top:14px">Todo el catálogo</div>`:'');
}
function venderProducto(desc,pid,o){
  const p=pid?state.catalogo.find(x=>x.pid===pid&&(x.origen||'Alex')===(o||'Alex')):state.catalogo.find(x=>x.descripcion===desc);if(!p){toast('Sin stock','err');return;}
  buzz(12);state.producto=p;state.vendedor=state.usuario;state.metodo=null;state.paso=1;abrirVenta();
}
function renderCatalogo(){
  const q=document.getElementById('search').value.trim().toLowerCase();
  renderStrips(q);
  state.filtrado=state.catalogo.filter(p=>filtroDueno(p)&&(state.cat==='Todas'||p.categoria===state.cat)&&(p.descripcion.toLowerCase().includes(q)||p.categoria.toLowerCase().includes(q)));
  if(typeof vcRender==='function'&&vcRender(q))return;
  const l=document.getElementById('catalogo-list');
  if(!state.filtrado.length){l.innerHTML=q?vacio('search','No se encontraron productos','Prueba con otra palabra.'):vacio('box','Sin stock','No hay productos disponibles.');return;}
  if(state.grid){
    l.innerHTML=`<div class="grid stagger">${state.filtrado.map((p,i)=>`
      <button class="tile" onclick="elegir(${i})" style="text-align:left">
        ${thumb(p)}${Number(p.stock)===1?'<span class="low">Última</span>':''}${tagIrene(p)}
        <div class="info"><b>${esc(p.descripcion)}</b><span class="p num">${knPrecioHTML(p)}</span>${stockDots(p.stock)}</div>
      </button>`).join('')}</div>`;
    return;
  }
  const cats={};state.filtrado.forEach((p,i)=>{(cats[p.categoria]=cats[p.categoria]||[]).push(i);});
  l.innerHTML=Object.keys(cats).sort().map(cat=>`
    ${state.cat==='Todas'?`<div class="section-title">${esc(cat)}</div>`:'<div style="height:6px"></div>'}
    <div class="group stagger">${cats[cat].map(i=>{const p=state.filtrado[i];return`
      <div class="row plain tap" onclick="elegir(${i})">
        ${thumb(p)}<div class="t"><b>${esc(p.descripcion)}${tagIrene(p)}</b>${stockDots(p.stock)}</div>
        <div class="v pos num">${knPrecioHTML(p)}</div>
      </div>`}).join('')}</div>`).join('');
}
function elegir(i,lista){buzz(12);const p=(lista||state.filtrado)[i];state.producto=p;state.vendedor=state.usuario;state.metodo=null;state.paso=1;cerrarQuick();abrirVenta();}

/* ---------- VENTA RÁPIDA (+) ---------- */
function abrirQuick(){
  buzz();document.getElementById('qsearch').value='';
  document.getElementById('sheet-quick').classList.remove('hidden');
  const go=()=>{renderQuick();setTimeout(()=>document.getElementById('qsearch').focus(),350);};
  if(state.catalogo.length)go();else{document.getElementById('quick-list').innerHTML='<div class="sk" style="height:200px"></div>';apiCached('catalogo',{},d=>{if(!d.error){state.catalogo=aplicarOutbox(d);go();}},()=>document.getElementById('quick-list').innerHTML=vacio('wifi','Sin conexión','No se pudo cargar el catálogo.'));}
}
let quickLista=[];
function renderQuick(){
  const q=document.getElementById('qsearch').value.trim().toLowerCase();
  const l=document.getElementById('quick-list');
  const fila=(p,i)=>`<div class="row plain tap" onclick="elegir(${i},quickLista)">
      ${thumb(p)}<div class="t"><b>${esc(p.descripcion)}${tagIrene(p)}</b><small>${esc(p.categoria)} · ${p.stock} disp.</small></div>
      <div class="v pos num">${knPrecioHTML(p)}</div></div>`;
  if(q){
    quickLista=state.catalogo.filter(p=>(p.descripcion.toLowerCase().includes(q)||p.categoria.toLowerCase().includes(q))).sort((a,b)=>b.stock-a.stock).slice(0,30);
    if(!quickLista.length){l.innerHTML=vacio('search','No se encontraron productos');return;}
    l.innerHTML=`<div class="quick-hint">Resultados</div><div class="group stagger">${quickLista.map(fila).join('')}</div>`;return;
  }
  const rec=state.recientes.map(d=>state.catalogo.find(p=>p.pid===d||p.descripcion===d)).filter(Boolean);
  const masStock=[...state.catalogo].filter(p=>!rec.includes(p)).sort((a,b)=>b.stock-a.stock).slice(0,8);
  quickLista=[...rec,...masStock];
  if(!quickLista.length){l.innerHTML=vacio('box','Sin stock','No hay productos disponibles.');return;}
  l.innerHTML=(rec.length?`<div class="quick-hint">Vendidos recientemente</div><div class="group stagger">${rec.map((p,i)=>fila(p,i)).join('')}</div>`:'')+
    (masStock.length?`<div class="quick-hint" style="padding-top:14px">Con más stock</div><div class="group stagger">${masStock.map((p,i)=>fila(p,i+rec.length)).join('')}</div>`:'');
}
function cerrarQuick(){document.getElementById('sheet-quick').classList.add('hidden');}

/* ---------- VENTA ---------- */
/* Precio efectivo de esta venta: normal, o al costo cuando es para la familia. */
function precioVenta(){const p=state.producto;return state.precioTipo==='costo'?(Number(p.costoFinal)||0):p.precio;}
/* Ganancia = utilidad real, para todos: precio + extra − costo − moto. */
function gananciaEst(){
  const p=state.producto,extra=Number(state.cobro)||0,g=Number(state.gastos)||0;
  return precioVenta()+extra-(Number(p.costoFinal)||0)-g;
}
/* Lo que Irene le pasa a Alex por esta venta (solo ventas de Alex cobradas en efectivo): incluye el costo que él puso. */
function transferEst(){
  const p=state.producto,extra=Number(state.cobro)||0,g=Number(state.gastos)||0;
  if(esDeIrene(p)||state.vendedor!=='Alex'||state.metodo!=='Efectivo a Irene')return null;
  return precioVenta()+extra-g;
}
function abrirVenta(){
  if(!state.producto){abrirQuick();return;}
  state._shareFile=null;
  state.precioTipo='normal';state.paso=1;pintarVenta();
  document.getElementById('sheet-venta').classList.remove('hidden');
}
function stockLinea(p){
  const n=Number(p.stock)||0,low=n<=1;
  return`<div class="stock-line ${low?'low':''}">${stockDots(n,true)}<span>${n===1?'Última pieza':n+' en stock'}</span></div>`;
}
function pintarVenta(){pintarVentaBase();if(typeof vcDecorar==='function')vcDecorar();}
function pintarVentaBase(){
  const p=state.producto,body=document.getElementById('venta-body'),foot=document.getElementById('venta-foot');
  if(state.paso===1){
    document.getElementById('venta-titulo').textContent='Registrar venta';
    const fotos=[p.imagen,...(p.extras||[])].filter(Boolean);
    const gal=`<div class="gal"><div class="gal-track" id="gal" onscroll="galDots(this)">${(fotos.length?fotos:['']).map(u=>thumb(p,'',u)).join('')}</div>
        ${fotos.length>1?`<div class="gal-dots" id="gal-dots">${fotos.map((_,i)=>`<i class="${i?'':'on'}"></i>`).join('')}</div><span class="badge">${fotos.length} fotos</span>`:''}</div>`;
    const outer=document.getElementById('venta-titulo');
    outer.style.display=fotos.length?'none':'';outer.previousElementSibling.style.display=fotos.length?'none':'';
    body.innerHTML=`
      ${fotos.length?`<div class="gal-wrap" id="gal-wrap"><div class="gal-bg" id="gal-bg" style="background-image:url('${esc(fotos[0])}')"></div><div class="gal-tint"></div><div class="gal-fade"></div><div class="handle"></div><h3>Registrar venta</h3>${gal}</div>`:gal}
      <div class="prod compact"><div style="min-width:0;flex:1"><b>${esc(p.descripcion)}</b><small style="display:block;color:var(--muted);font-weight:600;font-size:0.8125rem;margin-top:2px">Costo $${money(p.costoFinal)}</small>${stockLinea(p)}<div class="prod-actions"><button class="edit-link" onclick="compartirProducto(this)">↗ Compartir con foto</button>${esDeIrene(p)&&state.usuario==='Irene'?`<button class="edit-link" onclick="abrirEdicion()">✎ Editar o eliminar</button>`:''}</div></div><span class="p num">${knPrecioHTML(p,money)}</span></div>
      ${typeof knFichaHTML==='function'?knFichaHTML(p):''}
      <div class="field"><label>Vendedor</label><div class="opts">${[state.usuario].map(v=>`<button class="opt ${state.vendedor===v?'on':''}" onclick="setVend('${v}')">${v}</button>`).join('')}</div></div>
      <div class="field"><label>Método de pago</label><div class="opts">
        <button class="opt ${state.metodo==='Efectivo a Irene'?'on':''}" onclick="setMetodo('Efectivo a Irene')">${esDeIrene(p)?'Efectivo':'Efectivo a Irene'}</button>
        <button class="opt ${state.metodo===(esDeIrene(p)?'Transferencia a Irene':'Transferencia directa a Alex')?'on':''}" onclick="setMetodo('${esDeIrene(p)?'Transferencia a Irene':'Transferencia directa a Alex'}')">Transferencia</button>
      </div></div>
      ${Number(p.costoFinal)<p.precio?`<div class="field"><label>Precio</label><div class="opts" data-p="1">
        <button class="opt ${state.precioTipo!=='costo'?'on':''}" id="pt-n" onclick="setPrecioTipo('normal')">${knConRebaja(p)?'Precio vigente':'Normal'} · $${precio(p.precio)}</button>
        <button class="opt ${state.precioTipo==='costo'?'on':''}" id="pt-c" onclick="setPrecioTipo('costo')">Al costo · $${precio(p.costoFinal)}</button>
      </div></div>`:''}
      <div class="field"><label>Cobro extra al cliente</label><div class="money"><span>$</span><input id="cobro" type="text" inputmode="decimal" placeholder="0.00" value="${state.cobro||''}" oninput="guardarInputs();pintarCalc()"></div></div>
      <div class="field"><label>Motomandado / gastos</label><div class="money"><span>$</span><input id="gastos" type="text" inputmode="decimal" placeholder="0.00" value="${state.gastos||''}" oninput="guardarInputs();pintarCalc()"></div></div>
      <div class="calc" id="calc"></div>`;
    pintarCalc();if(fotos.length)tintDesde(fotos[0],document.getElementById('gal-wrap'));
    foot.innerHTML=`<button class="btn primary" id="btn-next" onclick="revisar()" ${state.vendedor&&state.metodo?'':'disabled'}>Revisar venta</button><button class="btn ghost" onclick="cerrarVenta()">Cancelar</button>`;
  }else{
    const outer=document.getElementById('venta-titulo');outer.style.display='';outer.previousElementSibling.style.display='';outer.textContent='¿Confirmar venta?';
    const extra=Number(state.cobro)||0,g=Number(state.gastos)||0;
    const r=(a,b,cls='')=>`<div class="row ${cls}"><div class="t"><b>${a}</b></div><div class="v num">${b}</div></div>`;
    body.innerHTML=`<div class="prod compact rev-head">${thumb(p,'lg')}<div style="min-width:0;flex:1"><b>${esc(p.descripcion)}</b><small style="display:block;color:var(--muted);font-weight:600;font-size:0.8125rem;margin-top:2px">${esc(p.categoria||'')}</small></div><span class="p num">$${money(precioVenta())}</span></div>
    <div class="review">
      ${r('Precio','$'+money(precioVenta())+(state.precioTipo==='costo'?' <small style="font-weight:700;color:var(--mango)">al costo</small>':''))}
      ${extra?r('Cobro extra','+$'+money(extra)):''}
      ${g?r('Motomandado','−$'+money(g)):''}
      ${r('Costo','$'+money(p.costoFinal))}
      ${r('Vendedor',state.vendedor)}
      ${r('Pago',state.metodo==='Efectivo a Irene'?(esDeIrene(p)?'Efectivo':'Efectivo a Irene'):(esDeIrene(p)?'Transferencia a Irene':'Transferencia a Alex'))}
      ${transferEst()!=null?r('Irene te transfiere','$'+money(transferEst())+' <small style="font-weight:600;color:var(--muted)">incluye tu costo</small>'):''}
      ${r('Ganancia '+(esDeIrene(p)?'Irene':state.vendedor),'$'+money(gananciaEst()),'total')}
    </div>
    <p style="font-size:0.8125rem;color:var(--muted);font-weight:600;text-align:center;margin-top:14px">${esDeIrene(p)?'La ganancia de este producto corresponde a Irene y no modifica el saldo con Alex. ':''}Se descuenta 1 pieza del inventario${Number(p.stock)===1?' (es la última)':''}. Tendrás 10 segundos para deshacer.</p>`;
    foot.innerHTML=`<button class="btn primary" id="hold"><span>Registrar venta</span></button><button class="btn ghost" onclick="state.paso=1;pintarVenta()">← Corregir</button>`;
    setupHold();
  }
}
function galDots(t){const i=Math.round(t.scrollLeft/t.clientWidth);document.querySelectorAll('#gal-dots i').forEach((d,k)=>d.classList.toggle('on',k===i));const bg=document.getElementById('gal-bg'),img=t.children[i]&&t.children[i].querySelector('img');if(bg&&img&&bg.dataset.src!==img.src){bg.dataset.src=img.src;bg.style.backgroundImage=`url('${img.src}')`;tintDesde(img.src,document.getElementById('gal-wrap'));}}
/* Color dominante de la foto (si el servidor permite leerla desde canvas); si no, no pasa nada. */
const tintCache={};
function tintDesde(url,el){
  if(!el)return;
  if(tintCache[url]){el.style.setProperty('--tint',tintCache[url]);return;}
  try{
    const im=new Image();im.crossOrigin='anonymous';
    im.onload=()=>{try{
      const c=document.createElement('canvas');c.width=c.height=24;const x=c.getContext('2d');x.drawImage(im,0,0,24,24);
      const d=x.getImageData(0,0,24,24).data;let r=0,g=0,b=0,n=0;
      for(let i=0;i<d.length;i+=4){const R=d[i],G=d[i+1],B=d[i+2],mx=Math.max(R,G,B),mn=Math.min(R,G,B);const sat=mx?(mx-mn)/mx:0,lum=mx/255;const w=0.05+sat*sat*2*(lum>0.12?1:0.2);r+=R*w;g+=G*w;b+=B*w;n+=w;}
      if(!n)return;const col=`rgb(${r/n|0},${g/n|0},${b/n|0})`;tintCache[url]=col;if(document.body.contains(el))el.style.setProperty('--tint',col);
    }catch(e){}};
    im.src=url;
  }catch(e){}
}
function pintarCalc(){const c=document.getElementById('calc');if(!c||!state.vendedor)return;const t=transferEst();c.innerHTML=`<span>Ganancia estimada</span><b class="num" id="calc-v"></b>`+(t!=null?`</div><div class="calc"><span>Irene te pasa (con tu costo)</span><b class="num">$${money(t)}</b>`:'');tick(document.getElementById('calc-v'),gananciaEst(),{dur:350});}
function guardarInputs(){state.cobro=coma(document.getElementById('cobro')?.value||'');state.gastos=coma(document.getElementById('gastos')?.value||'');}
/* Cambios de vendedor / método: solo actualizan lo afectado, sin reconstruir la hoja (evita reflash de la galería). */
function setVend(v){buzz();state.vendedor=v;refrescarOpciones();}
function setMetodo(m){buzz();state.metodo=m;refrescarOpciones();}
function setPrecioTipo(t){buzz();state.precioTipo=t;const n=document.getElementById('pt-n'),c=document.getElementById('pt-c');if(n)n.classList.toggle('on',t!=='costo');if(c)c.classList.toggle('on',t==='costo');pintarCalc();}
function refrescarOpciones(){
  document.querySelectorAll('#venta-body .opts:not([data-p])').forEach((g,gi)=>{
    g.querySelectorAll('.opt').forEach(b=>{
      const val=gi===0?b.textContent.trim():(b.textContent.trim()==='Transferencia'?(esDeIrene(state.producto)?'Transferencia a Irene':'Transferencia directa a Alex'):'Efectivo a Irene');
      b.classList.toggle('on',gi===0?state.vendedor===val:state.metodo===val);
    });
  });
  pintarCalc();
  const n=document.getElementById('btn-next');if(n)n.disabled=!(state.vendedor&&state.metodo);
}
function revisar(){if(!state.vendedor||!state.metodo)return;buzz(12);guardarInputs();state.paso=2;pintarVenta();document.querySelector('#sheet-venta .sheet').scrollTo({top:0});}
function cerrarVenta(){const o=document.getElementById('venta-titulo');o.style.display='';o.previousElementSibling.style.display='';document.getElementById('sheet-venta').classList.add('hidden');state.cobro='';state.gastos='';state.paso=1;state.precioTipo='normal';}
function setupHold(fn,id){
  fn=fn||confirmarVenta;const b=document.getElementById(id||'hold');if(!b)return;let t,tics=[];
  const down=e=>{e.preventDefault();if(b.disabled)return;buzz(15);b.classList.add('go');
    tics=[300,600].map(ms=>setTimeout(()=>buzz(6),ms));
    t=setTimeout(()=>{b.disabled=true;buzz(45);fn();},900);};
  const up=()=>{clearTimeout(t);tics.forEach(clearTimeout);b.classList.remove('go');};
  b.addEventListener('pointerdown',down);b.addEventListener('pointerup',up);b.addEventListener('pointerleave',up);b.addEventListener('pointercancel',up);
  // Bloquea el menú contextual del navegador (Samsung Internet / Chrome) al mantener presionado
  b.addEventListener('contextmenu',e=>e.preventDefault());
  b.addEventListener('touchstart',e=>e.preventDefault(),{passive:false});
}
function confirmarVenta(){
  if(state._knReg)return;state._knReg=true;
  const b=document.getElementById('hold');b.querySelector('span').textContent='Registrando…';
  const knN=typeof knPiezas==='function'?knPiezas():1;const resumen={precio:Math.round((precioVenta()*knN+(Number(state.cobro)||0))*100)/100,ganancia:gananciaEst(),n:knN};resumen.hito=hitoVenta(resumen.ganancia);
  const venta={ventaID:uuid(),descripcion:state.producto.descripcion,pid:state.producto.pid||'',precioVenta:state.precioTipo==='costo'?(Number(state.producto.costoFinal)||0):(Number(state.producto.precio)||''),vendedor:state.vendedor,metodoPago:state.metodo,cobroExtra:state.cobro||'',gastosExt:state.gastos||'',origen:state.producto.origen||'Alex'};if(typeof knVentaExtra==='function')Object.assign(venta,knVentaExtra());
  const galImg=document.querySelector('#gal .thumb img.ok')||document.querySelector('#venta-body .thumb img.ok');
  const origen=galImg?{rect:galImg.getBoundingClientRect(),src:galImg.src}:null;
  const restaurar=()=>{state._knReg=false;b.disabled=false;b.classList.remove('go');b.querySelector('span').textContent='Registrar venta';};
  const exito=(id,ventaID,pendiente)=>{
    state._knReg=false;cerrarVenta();
    const vendido=state.producto;if(origen)vendido._fly=origen;vendido._n=Number(venta.cantidad)||1;
    state.dirty=true;state.catFirma='';   // fuerza datos frescos en la siguiente carga
    // descuenta 1 localmente para que el catálogo se vea al día aunque tarde la red
    const it=state.catalogo.find(x=>mismoProd(x,state.producto)&&x.categoria===state.producto.categoria);
    if(it){it.stock-=(Number(venta.cantidad)||1);if(it.stock<=0)state.catalogo=state.catalogo.filter(x=>x!==it);}
    celebrar(id,vendido,ventaID,pendiente,resumen);state.producto=null;state.vendedor=null;state.metodo=null;
  };
  apiPost('registrarVenta',{venta}).then(r=>{
    if(r.success&&knCantOk(venta,r))exito(r.detalle.id,r.detalle.ventaID||venta.ventaID,false);
    else{restaurar();toast(r.error||(r.success?'La venta no se registró completa. Revisa Mis ventas antes de repetirla.':'No se pudo registrar'),'err');}
  }).catch(err=>{
    // El servidor la rechazó a propósito (sin stock, datos mal): no se guarda, se avisa.
    if(err.api&&err.tipo==='api'){restaurar();toast(err.message,'err');return;}
    // Sin señal o servidor caído: se guarda en el teléfono y se manda sola después.
    outboxAgregar(venta,state.producto);
    exito('',venta.ventaID,true);
  });
}

/* Una sola línea para la pantalla de éxito: lo más fuerte que aplique a ESTA venta.
   state.impulso trae el estado de ANTES de la venta, así que se le suma la ganancia nueva. */
function hitoVenta(g){
  const im=state.impulso;if(!im)return'';
  const mes=mesActualNombre(),antes=Number(im.gananciaMes)||0,ahora=antes+(Number(g)||0),n=(Number(im.ventasMes)||0)+1;
  const meta=Number(im.meta)||0,rec=Number(im.record)||0;
  if(meta>0&&antes<meta&&ahora>=meta)return`Alcanzaste tu meta de ${mes}`;
  if(rec>0&&antes<=rec&&ahora>rec)return`Superaste tu mayor ganancia mensual`;
  if(meta>0)return`Ganancia acumulada: $${pesos(ahora)} · Meta: $${pesos(meta)}`;
  if(n===1)return`Primera venta de ${mes}`;
  if(ahora>0)return`Ganancia acumulada del mes: $${pesos(ahora)}`;
  return'';
}
function celebrar(id,p,ventaID,pendiente,resumen){
  const s=document.getElementById('success');
  const visual=p?`${thumb(p,'hero-img')}<div class="badge-ok"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7"/></svg></div>`
    :`<div class="check"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7"/></svg></div>`;
  s.classList.toggle('pend',!!pendiente);s.style.removeProperty('--tint');
  if(p&&p.imagen)tintDesde(p.imagen,s);   // la tercera esfera toma el color de la foto del producto
  s.innerHTML=`<div class="orb"><i class="o1"></i><i class="o2"></i><i class="o3"></i></div>`+(p?'<i class="halo"></i><i class="halo b"></i>':'')+
    `${visual}<h3>${pendiente?'Venta guardada en el teléfono':'Venta registrada'}</h3>
    ${p?`<p class="s-name">${esc(p.descripcion)}</p>`:''}
    ${resumen?`<div class="s-gain">$${money(resumen.precio)}${resumen.ganancia!=null?` · <b>+$${money(resumen.ganancia)}</b> ganancia`:''}</div>`:''}
    ${resumen&&resumen.hito?`<p class="s-hito">${esc(resumen.hito)}</p>`:''}
    <p class="s-sub">${pendiente?'Se enviará sola cuando haya señal':esc(id)}</p>
    <div class="undo-row"><button class="btn ghost" id="btn-undo" onclick="deshacerVenta()">Deshacer · <span id="undo-n">10</span></button><button class="btn primary" onclick="cerrarExito()">Listo</button></div>`;
  s.classList.remove('hidden');buzz([30,40,60]);
  if(p&&p.imagen)tintDesde(p.imagen,s);   // la esfera toma el color del producto
  // la foto "vuela" desde la hoja de venta hasta su lugar en la pantalla de éxito
  const fly=p&&p._fly,dest=s.querySelector('.hero-img');
  if(fly&&dest&&!matchMedia('(prefers-reduced-motion:reduce)').matches){
    delete p._fly;dest.classList.add('wait');
    const f=document.createElement('div');f.className='fly';const a=fly.rect;
    Object.assign(f.style,{left:a.left+'px',top:a.top+'px',width:a.width+'px',height:a.height+'px',backgroundImage:`url('${fly.src}')`});
    document.body.appendChild(f);
    requestAnimationFrame(()=>{const b=dest.getBoundingClientRect();Object.assign(f.style,{left:b.left+'px',top:b.top+'px',width:b.width+'px',height:b.height+'px',borderRadius:'28px'});});
    setTimeout(()=>{dest.classList.remove('wait');f.remove();},520);
  }
  // ventana de 10 s para deshacer; al terminar se cierra sola
  let n=10;state._exito={id,p,ventaID,pendiente,timer:setInterval(()=>{n--;const e=document.getElementById('undo-n');if(e)e.textContent=n;if(n<=0)cerrarExito();},1000)};
}
function cerrarExito(){
  const x=state._exito;if(x){clearInterval(x.timer);state._exito=null;}
  document.getElementById('success').classList.add('hidden');cambiarVista(state.vista||'catalogo');
}
function deshacerVenta(){
  const x=state._exito;if(!x)return;clearInterval(x.timer);buzz(12);
  const b=document.getElementById('btn-undo');b.disabled=true;b.textContent='Deshaciendo…';
  // Venta que todavía no salió del teléfono: se borra de la bandeja y listo, sin red.
  if(x.pendiente&&outboxLeer().some(y=>y.ventaID===x.ventaID)){
    outboxQuitar(x.ventaID);
    if(x.p){x.p.stock=(Number(x.p.stock)||0)+(x.p._n||1);if(!state.catalogo.includes(x.p))state.catalogo.push(x.p);}
    state.dirty=true;state.catFirma='';
    state._exito=null;document.getElementById('success').classList.add('hidden');
    toast('Venta deshecha, '+(x.p&&x.p._n>1?'las piezas volvieron':'la pieza volvió')+' al inventario','ok');cambiarVista(state.vista||'catalogo');return;
  }
  apiPost('anularVenta',{id:x.id,ventaID:x.ventaID||'',origen:(x.p&&x.p.origen)||'Alex'}).then(r=>{
    if(!r.success){toast(r.error||'No se pudo deshacer','err');b.disabled=false;b.textContent='Deshacer';return;}
    if(x.p){x.p.stock=(Number(x.p.stock)||0)+(x.p._n||1);if(!state.catalogo.includes(x.p))state.catalogo.push(x.p);}
    state.dirty=true;state.catFirma='';state.ventFirma='';
    state._exito=null;document.getElementById('success').classList.add('hidden');
    toast('Venta deshecha, '+(x.p&&x.p._n>1?'las piezas volvieron':'la pieza volvió')+' al inventario','ok');cambiarVista(state.vista||'catalogo');
  }).catch(err=>{toast(err.api?err.message:'Sin conexión, no se pudo deshacer','err');b.disabled=false;b.textContent='Deshacer';});
}


/* ---------- BANDEJA DE SALIDA (ventas sin señal) ----------
   Si no hay red al confirmar, la venta se guarda en el teléfono con su propio ventaID y se
   envía sola cuando vuelve la señal. El backend rechaza duplicados por ventaID, así que
   reintentar nunca descuenta dos piezas. Las ventas que el servidor rechaza a propósito
   (sin stock, etc.) se quedan esperando a que la persona decida: reintentar o descartar. */
const OUTBOX_KEY='kn:outbox';
function uuid(){
  if(window.crypto&&crypto.randomUUID)return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{const r=Math.random()*16|0;return(c==='x'?r:(r&3|8)).toString(16);});
}
function knCantOk(v,r){const n=Number(v&&v.cantidad)||1;return n===1||!!(r&&r.detalle&&r.detalle.cantidad===n);}
function outboxLeer(){try{return JSON.parse(localStorage.getItem(OUTBOX_KEY)||'[]');}catch(e){return[];}}
function outboxGuardar(l){try{localStorage.setItem(OUTBOX_KEY,JSON.stringify(l));}catch(e){}renderOutbox();}
function outboxQuitar(ventaID){outboxGuardar(outboxLeer().filter(x=>x.ventaID!==ventaID));}
const outboxFirma=()=>outboxLeer().map(x=>x.ventaID).join(',');
function outboxAgregar(venta,p){
  const l=outboxLeer();
  l.push({ventaID:venta.ventaID,venta,creada:Date.now(),intentos:0,error:'',
    prod:{descripcion:p.descripcion,pid:p.pid||'',origen:p.origen||'Alex',categoria:p.categoria||'',imagen:p.imagen||'',precio:p.precio,costoFinal:p.costoFinal}});
  outboxGuardar(l);
}
/* El catálogo que llega del servidor o del caché no sabe de las ventas que aún no salen del teléfono. */
function aplicarOutbox(catalogo){
  const l=outboxLeer();if(!l.length)return catalogo;
  const out=catalogo.map(p=>Object.assign({},p));
  l.forEach(x=>{const it=out.find(p=>mismoProd(p,x.prod)&&p.categoria===x.prod.categoria);if(it)it.stock-=(Number(x.venta&&x.venta.cantidad)||1);});
  return out.filter(p=>p.stock>0);
}
let _enviando=false;
async function enviarPendientes(){
  if(_enviando||navigator.onLine===false)return;
  const l=outboxLeer();if(!l.length)return;
  _enviando=true;let ok=0;
  try{
    for(const x of l){
      if(x.error)continue;                       // rechazada: espera a que la persona decida
      if(x.venta&&x.venta.vendedor&&x.venta.vendedor!==state.usuario)continue;   // de otra persona: espera su sesión
      if(state._exito&&state._exito.pendiente&&state._exito.ventaID===x.ventaID)continue;   // con su hoja abierta se puede deshacer: no se manda aún
      if(Date.now()-x.creada<12000)continue;      // respeta la ventana de "Deshacer"
      try{
        const r=await apiPost('registrarVenta',{venta:Object.assign({},x.venta,{creada:x.creada})});
        if(r.success&&knCantOk(x.venta,r)){outboxQuitar(x.ventaID);ok++;}
        else if(r.success)marcarError_(x.ventaID,'La venta no se registró completa. Revisa Mis ventas antes de repetirla.');
        else marcarError_(x.ventaID,r.error||'El servidor no aceptó la venta');
      }catch(err){
        if(err.api&&err.tipo==='api')marcarError_(x.ventaID,err.message);
        else break;                              // sin red o servidor caído: se intenta luego, en orden
      }
    }
  }finally{_enviando=false;}
  if(ok){
    state.dirty=true;state.catFirma='';state.ventFirma='';
    toast(ok===1?'Venta enviada al servidor':ok+' ventas enviadas al servidor','ok');
    if(!sheetAbierta()&&state.usuario)({catalogo:cargarCatalogo,ventas:cargarDinero})[state.vista]();
  }
  renderOutbox();
}
function marcarError_(ventaID,msg){const l=outboxLeer();const x=l.find(y=>y.ventaID===ventaID);if(x){x.error=msg;x.intentos=(x.intentos||0)+1;}outboxGuardar(l);}
function renderOutbox(){
  const el=document.getElementById('outbox-bar');if(!el)return;
  const l=outboxLeer();
  if(!l.length){el.classList.add('hidden');return;}
  const conError=l.filter(x=>x.error).length,pend=l.length-conError;
  el.classList.remove('hidden');el.classList.toggle('err',conError>0);
  el.innerHTML=conError
    ?`<span><b>${conError} venta${conError===1?'':'s'} no se pudo enviar</b><small>Toca para ver qué pasó</small></span>`
    :`<span><b>${pend} venta${pend===1?'':'s'} por enviar</b><small>${navigator.onLine===false?'Sin señal · se enviará sola':'Se envía en cuanto se pueda'}</small></span>`;
}
function abrirOutbox(){
  buzz();const l=outboxLeer();
  const hh=t=>new Date(t).toLocaleTimeString('es-MX',{hour:'2-digit',minute:'2-digit'});
  document.getElementById('outbox-body').innerHTML=l.length?l.map(x=>`
    <div class="group" style="margin-bottom:10px">
      <div class="row plain" style="align-items:flex-start">${thumb(x.prod)}<div class="t"><b>${esc(x.prod.descripcion)}${Number(x.venta.cantidad)>1?' × '+Number(x.venta.cantidad):''}</b><small>${esc(x.venta.vendedor)} · ${diaLabel(x.creada)} ${hh(x.creada)}${x.venta.metodoPago?' · '+esc(x.venta.metodoPago):''}</small>${x.error?`<small style="color:var(--danger);font-weight:700;white-space:normal">${esc(x.error)}</small>`:'<small>Esperando señal</small>'}</div><div class="v num">$${pesos(x.venta.precioVenta||x.prod.precio||0)}</div></div>
      ${x.error?`<div class="det-btn" style="padding:0 14px 12px;margin:0"><button class="btn primary" onclick="reintentarPendiente('${x.ventaID}')">Reintentar</button><button class="btn ghost" style="color:var(--danger)" onclick="descartarPendiente('${x.ventaID}')">Descartar</button></div>`:''}
    </div>`).join('')
  :vacio('leaf','Nada pendiente','Todas las ventas ya están en el servidor.');
  document.getElementById('sheet-outbox').classList.remove('hidden');
}
function cerrarOutbox(){document.getElementById('sheet-outbox').classList.add('hidden');}
function reintentarPendiente(id){buzz();const l=outboxLeer();const x=l.find(y=>y.ventaID===id);if(x){x.error='';x.creada=Math.min(x.creada,Date.now()-13000);}outboxGuardar(l);cerrarOutbox();toast('Reintentando…');enviarPendientes();}
function descartarPendiente(id){buzz(15);outboxQuitar(id);cerrarOutbox();state.dirty=true;state.catFirma='';toast('Venta descartada · la pieza sigue en el inventario','ok');if(state.vista==='catalogo')cargarCatalogo();}

/* ---------- LISTA DE VENTAS (dentro de Dinero) ---------- */
const LG_ICONS={
  cal:'<svg class="ic" viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>',
  trophy:'<svg class="ic" viewBox="0 0 24 24"><path d="M8 4h8v5a4 4 0 0 1-8 0z"/><path d="M8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4"/><path d="M12 13v4M8 21h8M9 17h6"/></svg>',
  rocket:'<svg class="ic" viewBox="0 0 24 24"><path d="M12 3c4 2 6 6 6 10l-3 3H9l-3-3c0-4 2-8 6-10z"/><circle cx="12" cy="10" r="2"/><path d="M9 16l-2 5M15 16l2 5"/></svg>',
  sun:'<svg class="ic" viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4"/></svg>'
};
const MESES_LARGO={Ene:'enero',Feb:'febrero',Mar:'marzo',Abr:'abril',May:'mayo',Jun:'junio',Jul:'julio',Ago:'agosto',Sep:'septiembre',Oct:'octubre',Nov:'noviembre',Dic:'diciembre'};
function mesLargo(label){if(!label)return'';const [m,y]=String(label).split(' ');return (MESES_LARGO[m]||m.toLowerCase())+(y?' '+y:'');}
function mesActualNombre(){return MESES_LARGO[['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic'][new Date().getMonth()]];}
const pz=n=>`${n} pieza${n===1?'':'s'}`;
function renderLogros(L){
  const w=document.getElementById('logros');if(!w)return;
  const firma=JSON.stringify(L)+state.usuario;if(w.dataset.firma===firma)return;w.dataset.firma=firma;
  if(!L||!L.total||!L.total.cantidad){w.innerHTML='';return;}
  const c=[],mesA=mesActualNombre();
  const card=(cls,ico,k,cuerpo,ayuda)=>`<div class="lgc ${cls} tap" onclick="explicarAyuda(${(state._ayudas=state._ayudas||[]).push({t:k,p:ayuda})-1})">${ico||''}<div class="k">${k}</div><div class="d big">${cuerpo}</div></div>`;
  state._ayudas=[];
  if(L.mejorMes)c.push(card('selva',LG_ICONS.trophy,'Tu récord',
    `Tu mejor mes fue <b>${mesLargo(L.mejorMes.label)}</b>: <b class="num" data-v="${L.mejorMes.ganancia}">$0</b> de ganancia con ${pz(L.mejorMes.cantidad)}.`,
    `El mes en que más ganancia has tenido desde que empezaste a vender.`));
  c.push(card('tinta',LG_ICONS.rocket,'Tu trayectoria',
    `Vendes desde <b>${mesLargo(L.total.desde)||'el inicio'}</b>. Llevas <b class="num" data-v="${L.total.cantidad}" data-int="1">0</b> piezas vendidas y <b>$${pesos(L.total.ganancia)}</b> de ganancia en ${L.total.meses} mes${L.total.meses===1?'':'es'}.`,
    `Todo lo que has vendido y ganado desde tu primera venta registrada.`));
  w.innerHTML=`<div class="logros-title"><div class="section-title">Tus logros</div><small>Toca para saber más</small></div><div class="logros stagger">${c.join('')}</div>`;
  w.querySelectorAll('.num[data-v]').forEach(el=>tick(el,Number(el.dataset.v),el.dataset.int?{prefix:'',fmt:entero,dur:900}:{dur:900}));
}
function diaLabel(ts){
  const d=new Date(ts),h=new Date();h.setHours(0,0,0,0);
  const diff=Math.round((h-new Date(d.getFullYear(),d.getMonth(),d.getDate()))/864e5);
  if(diff===0)return'Hoy';if(diff===1)return'Ayer';
  const D=['dom','lun','mar','mié','jue','vie','sáb'],M=['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'];
  return`${D[d.getDay()]} ${d.getDate()} ${M[d.getMonth()]}${d.getFullYear()!==h.getFullYear()?' '+d.getFullYear():''}`;
}
function renderVentas(){
  const l=document.getElementById('ventas-list');
  const m0=new Date();m0.setDate(1);m0.setHours(0,0,0,0);
  let v=state.ventas;
  if(state.filtro==='pendiente')v=v.filter(x=>x.estatusTransferencia==='No transferido');
  if(state.filtro==='transferido')v=v.filter(x=>x.estatusTransferencia==='Transferido');
  if(state.filtro==='mes')v=v.filter(x=>x.fechaTimestamp>=m0.getTime());
  if(!v.length){l.innerHTML=vacio('leaf','Nada por aquí','No hay ventas con este filtro.');return;}
  const grupos={};v.forEach(x=>{const k=x.fechaTimestamp?new Date(x.fechaTimestamp).toDateString():'sin';(grupos[k]=grupos[k]||[]).push(x);});
  l.innerHTML=Object.keys(grupos).map(k=>{const g=grupos[k],tot=g.reduce((a,x)=>a+x.precio+x.cobroExtra,0);return`
    <div class="day"><b>${k==='sin'?'Sin fecha':diaLabel(g[0].fechaTimestamp)}</b><span class="num">${g.length} · $${pesos(tot)}</span></div>
    <div class="group stagger">${g.map(x=>{const ok=x.estatusTransferencia==='Transferido';const hh=x.fechaTimestamp?new Date(x.fechaTimestamp).toLocaleTimeString('es-MX',{hour:'2-digit',minute:'2-digit'}):'';return`
      <div class="vrow tap" onclick="knVerVenta('${esc(x.id)}')">
        ${thumb(x)}<div class="name">${esc(x.descripcion)}</div>
        <div class="amt num">$${pesos(x.precio+x.cobroExtra)}</div>
        <div class="meta"><span class="status ${x.estatusTransferencia==='No aplica'?'selva':ok?'selva':'mango'}">${x.estatusTransferencia==='No aplica'?'Tuya':ok?'Liquidada':'Sin liquidar'}</span><span>${hh}</span><span>${x.id}</span>${x.gastoExt?`<span>moto $${pesos(x.gastoExt)}</span>`:''}</div>
        <div class="gain num">+$${pesos(x.ganancia)}</div>
      </div>`}).join('')}</div>`}).join('');
}

/* ---------- EXPLICACIONES VISUALES ---------- */
const ficha=(v,lbl,cls='')=>`<span class="f ${cls}">${v}${lbl?`<small>${lbl}</small>`:''}</span>`;
const op=o=>`<span class="op">${o}</span>`;
function formulaVenta(v,mini){ // fichas con números reales de una venta
  const $=x=>'$'+money(x);const partes=[ficha($(v.precio),'precio')];
  if(v.cobroExtra)partes.push(op('+'),ficha($(v.cobroExtra),'extra'));
  partes.push(op('−'),ficha($(v.costoFinal),'costo','neg'));
  if(v.gastoExt)partes.push(op('−'),ficha($(v.gastoExt),'moto','neg'));
  partes.push(op('='),ficha($(v.ganancia),'ganancia','res'));
  return`<div class="formula ${mini?'mini':''}">${partes.join('')}</div>`;
}
function ejemploVenta(f){return(state.detalle||[]).find(f)||null;}
const EXPLICA={
  tAlex:{t:'Ventas de Alex en efectivo',p:'Cuando <b>Alex</b> vende y el cliente paga en efectivo, Irene guarda ese dinero. Alex puso el costo del producto, así que <b>todo lo que queda después del moto se le transfiere</b> (su costo de vuelta + su ganancia).',
    f:()=>[ficha('precio','pagó el cliente'),op('+'),ficha('extra'),op('−'),ficha('moto','envío','neg'),op('='),ficha('a Alex','se transfiere','res')],ej:null},
  tCosto:{t:'Costo de mercancía vendida por otras personas',p:'Cuando vende <b>Irene o Mamá</b>, la ganancia es de quien vendió. A Alex solo le regresan <b>el costo del producto</b>, que fue lo que él invirtió.',
    f:()=>[ficha('precio','pagó el cliente'),op('−'),ficha('ganancia','de ella','neg'),op('−'),ficha('moto','envío','neg'),op('='),ficha('costo','a Alex','res')],ej:v=>v.vendedor!=='Alex'},
  tMoto:{t:'Moto que puso Irene',p:'Si el cliente le pagó a <b>Alex por transferencia</b>, Irene pagó el envío de su bolsa. Ese monto <b>se le descuenta</b> a Alex en la siguiente transferencia.',
    f:()=>[ficha('$0','Irene ya no cobra nada'),op('−'),ficha('moto','lo puso Irene','neg'),op('='),ficha('−moto','se descuenta','res')],ej:v=>v.vendedor==='Alex'&&v.metodoPago!=='Efectivo a Irene'},
  gIrene:{t:'Ganancia de Irene',p:'Lo que Irene <b>se queda</b> de sus ventas que aún no liquida. Es suya.',
    f:()=>[ficha('precio'),op('+'),ficha('extra'),op('−'),ficha('costo','a Alex','neg'),op('−'),ficha('moto','envío','neg'),op('='),ficha('ganancia','de Irene','res')],ej:v=>v.vendedor==='Irene'},
  gMama:{t:'Ganancia de Mamá',p:'Igual que Irene: Mamá <b>se queda</b> la ganancia de lo que vende y a Alex le regresa el costo.',
    f:()=>[ficha('precio'),op('+'),ficha('extra'),op('−'),ficha('costo','a Alex','neg'),op('−'),ficha('moto','envío','neg'),op('='),ficha('ganancia','de Mamá','res')],ej:v=>v.vendedor==='Mamá'},
  hoy:{t:'Hoy',p:'Todo lo vendido <b>hoy</b> en la tienda (precio + extra), liquidado o no, de cualquier vendedor.',f:null},
  gMesAlex:{t:'Tu ganancia del mes',p:'Lo que <b>tú</b> has ganado este mes con tus propias ventas: precio + extra − costo − moto. Es la misma cifra que se compara contra tu meta.',f:null},
  moto:{t:'Motomandado del mes',p:'Todo lo gastado en envíos este mes. <b>Es un gasto</b>: ese dinero ya se le pagó al repartidor.',f:null},
  totalMes:{t:'Ventas del mes',p:'Todo lo vendido este mes (precio + extra), liquidado o no. La línea muestra los últimos 7 días. <b>Toca la fila para ver la lista.</b>',f:null},
  artMes:{t:'Artículos vendidos',p:'Cuántas piezas se vendieron este mes, liquidadas o no.',f:null},
  ring:{t:'Tu meta del mes',p:'Tu ganancia de este mes comparada con la meta que tú elegiste. "Unas N ventas más" se calcula con lo que sueles ganar por venta.',f:null},
  negocio:{t:'Tu ganancia del mes',p:'Suma de <b>tu mercancía</b> (precio + extra − costo − moto, porque el costo lo pagaste tú) más lo que ganas <b>vendiendo la mercancía de Alex</b> (precio + extra − costo − moto; el costo se le regresa a él). Todo esto es tuyo.',f:null},
  inversion:{t:'Inversión en tu mercancía',p:'La suma de lo que <b>has pagado</b> por todos tus productos, vendidos o en stock. Cada vez que vendes una pieza recuperas lo que te costó; lo demás es ganancia.',f:null},
  stockIrene:{t:'Si vendes todo tu stock',p:'Lo que cobrarías vendiendo <b>todas</b> tus piezas al precio que les pusiste. Abajo dice cuánto te costaron y cuánto ganarías: la diferencia entre las dos.',f:null},
  corte:{t:'Cortes',p:'Un <b>corte</b> congela las ventas pendientes bajo un número. Lo cierra Alex cuando ya se juntó una cantidad. Desde ese momento, lo que se venda entra al siguiente corte. Cada corte se paga con uno o varios <b>abonos</b>; cuando queda pagado, sus ventas se marcan como liquidadas solas.',f:null},
  hero:{t:()=>state.usuario==='Alex'?'Irene te debe':'Le debes a Alex',p:'Es la suma de: ganancia de Alex en sus ventas en efectivo <b>+</b> costo de lo que vendieron Irene y Mamá <b>−</b> moto que puso Irene. <b>Toca el monto</b> para ver venta por venta.',f:()=>[ficha('ganancia Alex','efectivo'),op('+'),ficha('costo','Irene y Mamá'),op('−'),ficha('moto','puso Irene','neg'),op('='),ficha('total','por transferir','res')]}
};
function explicar(k){
  const e=EXPLICA[k];if(!e){return;}buzz();
  document.getElementById('exp-titulo').textContent=typeof e.t==='function'?e.t():e.t;
  const ej=e.ej?ejemploVenta(e.ej):null;
  document.getElementById('exp-body').innerHTML=`<p class="exp-p">${typeof e.p==='function'?e.p():e.p}</p>${e.f?`<div class="formula">${e.f().join('')}</div>`:''}${ej?`<div class="exp-ej">Ejemplo real · ${esc(ej.descripcion)}</div>${formulaVenta(ej)}`:''}`;
  document.getElementById('sheet-exp').classList.remove('hidden');
}
function cerrarExp(){document.getElementById('sheet-exp').classList.add('hidden');}
/* Explicación de texto simple (tarjetas de logros). Antes era un toast que desaparecía a los 2.8 s: ilegible para un lector lento. */
function explicarTexto(t,p){buzz();document.getElementById('exp-titulo').textContent=t;document.getElementById('exp-body').innerHTML=`<p class="exp-p">${p}</p>`;document.getElementById('sheet-exp').classList.remove('hidden');}
function explicarAyuda(i){const a=(state._ayudas||[])[i];if(a)explicarTexto(a.t,a.p);}

/* ---------- HOJAS DE DETALLE ---------- */
function aporte(v){ // cuánto aporta una venta pendiente a "por transferir" y por qué
  const efectivo=v.metodoPago==='Efectivo a Irene';
  if(v.vendedor==='Alex')return efectivo?{tipo:'a',monto:v.precio+v.cobroExtra-v.gastoExt}:{tipo:'c',monto:-v.gastoExt};
  return{tipo:'b',monto:v.costoFinal};
}
function filaVenta(v,monto,sub,fichas,gan){
  return`<div class="row plain" style="align-items:flex-start">${thumb(v)}<div class="t"><b>${esc(v.descripcion)}</b><small>${esc(sub)}</small>${fichas||''}</div><div class="v num ${monto<0?'neg':''}">${monto<0?'−':''}$${pesos(Math.abs(monto))}${gan!=null?`<small class="gan">+$${pesos(gan)} ganancia</small>`:''}</div></div>`;
}
function fichasAporte(v){ // qué se transfiere de esta venta, en fichas
  const $=x=>'$'+pesos(x),p=[];
  if(v.vendedor==='Alex'&&v.metodoPago==='Efectivo a Irene'){p.push(ficha($(v.precio+v.cobroExtra)+' cobrado'));if(v.gastoExt)p.push(op('−'),ficha($(v.gastoExt)+' moto','','neg'));}
  else if(v.vendedor==='Alex'){p.push(ficha('cobrado por Alex'),op('−'),ficha($(v.gastoExt)+' moto','','neg'));}
  else{p.push(ficha($(v.precio+v.cobroExtra)+' cobrado'),op('−'),ficha($(v.ganancia)+' ganancia','','neg'));if(v.gastoExt)p.push(op('−'),ficha($(v.gastoExt)+' moto','','neg'));}
  return`<div class="formula mini">${p.join('')}</div>`;
}
function donutHTML(A,B,C,T){
  const L=251.3,base=(A+B+C)||1;let off=0;
  const seg=(v,cls)=>{const len=Math.max(0,v/base*L-(v?2:0));const h=`<circle class="${cls}" cx="50" cy="50" r="40" stroke-dasharray="${len} ${L-len}" stroke-dashoffset="${-off}"/>`;off+=v/base*L;return h;};
  const it=(cls,t,sub,v,k,neg)=>`<div class="it ${neg?'neg':''}" onclick="explicar('${k}')"><span class="sw" style="background:var(${cls})"></span><div class="t">${t}<small>${sub}</small></div><div class="v num">${neg?'−':''}$${pesos(v)}</div></div>`;
  return`<div class="donut-card"><div class="donut"><svg viewBox="0 0 100 100"><circle class="bg" cx="50" cy="50" r="40"/>${seg(A,'s1')}${seg(B,'s2')}${seg(C,'s3')}</svg><div class="ctr"><b class="num">$${pesos(T)}</b><small>total</small></div></div>
    <div class="dleg">${A?it('--selva','Ventas de Alex en efectivo','cobro menos motomandado',A,'tAlex'):''}${B?it('--ink','Costo de mercancía vendida por otras personas','la ganancia es de quien vendió',B,'tCosto'):''}${C?it('--mango','Motomandados pagados por Irene','se descuentan',C,'tMoto',true):''}</div></div>
    <div style="font-size:0.7188rem;font-weight:600;color:var(--muted);text-align:center;margin:8px 0 4px">Toca un concepto para ver cómo se calcula</div>`;
}
function abrirDetalle(tipo,copiar){
  buzz();const body=document.getElementById('detalle-body'),t=document.getElementById('detalle-titulo');
  const L=state.detalle||[];
  if(tipo==='transferencia'){
    const todasPend=L.filter(v=>v.estatusTransferencia==='No transferido');
    const abiertos=(state.cortes||[]).filter(c=>c.estado!=='Pagado');
    const pend=todasPend.filter(v=>!v.corte);   // solo las nuevas, sin corte: es lo que formaría el siguiente corte
    const g={a:[],b:[],c:[]};pend.forEach(v=>{const x=aporte(v);if(x.monto||x.tipo!=='c')g[x.tipo].push({v,monto:x.monto});});
    const sum=k=>g[k].reduce((s,x)=>s+x.monto,0);const A=sum('a'),B=sum('b'),C=-sum('c'),T=A+B-C,base=A+B+C||1;
    const esAlex=state.usuario==='Alex';
    t.textContent=esAlex?'Irene te debe':'Le debes a Alex';
    const grupo=(k,titulo,sub,fn)=>g[k].length?`<div class="det-sub">${titulo}<b>${k==='c'?'−':''}$${pesos(Math.abs(sum(k)))}</b></div><div class="group">${g[k].map(x=>filaVenta(x.v,x.monto,fn(x.v),fichasAporte(x.v))).join('')}</div>`:'';
    const saldoC=abiertos.reduce((s,c)=>s+c.saldo,0),deuda=T+saldoC;
    body.innerHTML=`
      <div class="det-total"><div><small>${abiertos.length?`${abiertos.length} corte${abiertos.length===1?'':'s'} abierto${abiertos.length===1?'':'s'} · faltan $${pesos(saldoC)}${pend.length?` · ${pend.length} venta${pend.length===1?'':'s'} nueva${pend.length===1?'':'s'}`:''}`:`${pend.length} venta${pend.length===1?'':'s'} sin liquidar`}</small>Total</div><b class="num">$${pesos(deuda)}</b></div>
      ${abiertos.length?`<div class="det-sub">Cortes abiertos <span class="tap" onclick="explicar('corte')" style="text-transform:none;letter-spacing:0;font-weight:600">¿qué es? ›</span></div><div class="group">${abiertos.map(filaCorte).join('')}</div>`:''}
      ${pend.length?`<div class="det-sub" style="padding-top:14px">${abiertos.length?'Nuevas desde el corte':'Pendiente'}<b>$${pesos(T)}</b></div>`:''}
      ${pend.length?donutHTML(A,B,C,T):''}
      <div class="det-btn">${esAlex&&pend.length?`<button class="btn primary" onclick="abrirCerrar()">Cerrar corte</button>`:''}<button class="btn ${esAlex&&pend.length?'ghost':'primary'}" onclick="copiarResumen()">Copiar resumen</button></div>
      ${grupo('a','Ventas de Alex en efectivo','',v=>`${v.vendedor} · ${diaLabel(v.fechaTimestamp)}`)}
      ${grupo('b','Costo de mercancía vendida por otras personas','',v=>`${v.vendedor} · ${diaLabel(v.fechaTimestamp)}`)}
      ${grupo('c','Motomandados pagados por Irene · se descuentan','',v=>`Alex · pagado por transferencia · ${diaLabel(v.fechaTimestamp)}`)}
      ${pend.length||abiertos.length?'':vacio('leaf','Nada pendiente','Todo está liquidado.')}`;
    state._resumen={A,B,C,T,n:pend.length,g,abiertos};
    if(copiar){copiarResumen();return;}
  }else{
    const m0=new Date();m0.setDate(1);m0.setHours(0,0,0,0);
    const mes=L.filter(v=>v.fechaTimestamp>=m0.getTime()).sort((a,b)=>b.fechaTimestamp-a.fechaTimestamp);
    t.textContent='Ventas de '+mesActualNombre();
    const por={};mes.forEach(v=>{(por[v.vendedor]=por[v.vendedor]||[]).push(v);});
    const tot=mes.reduce((s,v)=>s+v.precio+v.cobroExtra,0);
    const prev=(state._meses||[]).length>1?state._meses[state._meses.length-2]:null;
    const totAlex=mes.filter(v=>v.origen!=='Irene').reduce((s,v)=>s+v.precio+v.cobroExtra,0);
    const totIrene=tot-totAlex;
    body.innerHTML=`<div class="det-total"><div><small>${mes.length} artículo${mes.length===1?'':'s'}${totIrene?` · incluye $${pesos(totIrene)} de mercancía de Irene`:''}${prev?` · ${mesLargo(prev.label).split(' ')[0]}: $${pesos(prev.total)}`:''}</small>Total vendido</div><b class="num">$${pesos(tot)}</b></div>`+
      (['Irene','Alex','Mamá'].filter(u=>por[u]).map(u=>{const l=por[u],tv=l.reduce((s,v)=>s+v.precio+v.cobroExtra,0),tg=l.reduce((s,v)=>s+v.ganancia,0);return`
        <div class="vend-head"><div class="avatar ${claseUsuario(u)}">${u[0]}</div><div class="vh"><b>${u}</b><small>${l.length} artículo${l.length===1?'':'s'}</small></div><div class="vt"><b class="num">$${pesos(tv)}</b><small>+$${pesos(tg)} ganancia</small></div></div>
        <div class="group">${l.map(v=>filaVenta(v,v.precio+v.cobroExtra,`${diaLabel(v.fechaTimestamp)} · ${v.origen==='Irene'?'mercancía de Irene':v.estatusTransferencia==='Transferido'?'liquidada':'sin liquidar'}`,'',v.ganancia)).join('')}</div>`;}).join('')||vacio('leaf','Sin ventas este mes'));
  }
  document.getElementById('sheet-detalle').classList.remove('hidden');document.querySelector('#sheet-detalle .sheet').scrollTo({top:0});
}
function cerrarDetalle(){document.getElementById('sheet-detalle').classList.add('hidden');}
function copiarResumen(){
  const r=state._resumen;if(!r)return;
  const lin=(k,tit)=>r.g[k].length?`\n${tit}:\n`+r.g[k].map(x=>`• ${x.v.descripcion} (${x.v.vendedor}) ${x.monto<0?'−':''}$${money(Math.abs(x.monto))}`).join('\n'):'';
  const cab=(r.abiertos||[]).map(c=>`• ${c.id} (${diaLabel(c.fecha)}): faltan $${money(c.saldo)} de $${money(c.total)}`).join('\n');
  const txt=`Kiosko · ${formatDate(new Date())}`+(cab?`\nCortes abiertos:\n${cab}\n`:'')+`\n${cab?'Nuevas sin corte':'Por transferir a Alex'}: $${money(r.T)} (${r.n} ventas)`+lin('a','Ventas de Alex en efectivo')+lin('b','Costo de mercancía vendida por otras personas')+lin('c','Moto que puso Irene (se descuenta)');
  (navigator.clipboard?navigator.clipboard.writeText(txt):Promise.reject()).then(()=>{buzz(12);toast('Resumen copiado, pégalo en WhatsApp');}).catch(()=>toast('No se pudo copiar','err'));
}



/* ---------- ANÁLISIS (solo Alex) ----------
   No celebra: explica. Cada tarjeta trae el número, la lectura en español y un
   "¿qué significa?" que enseña el concepto detrás. Solo la mercancía de Alex. */
const AN_COLORES=['#1D9E75','#F59E0B','#3B82F6','#A855F7','#E5484D','#0EA5E9','#F97316','#14B8A6','#8B5CF6','#EC4899','#64748B'];
const anColor=(i)=>AN_COLORES[i%AN_COLORES.length];
const anMoney=n=>'$'+pesos(n);
function anDias(d){
  if(!d)return '—';
  if(d<45)return d+' días';
  const m=Math.round(d/30.4);
  if(m<24)return m+' meses';
  return (Math.round(d/365*10)/10)+' años';
}
const AN_EXPLICA={
  margen:{t:'Margen',p:'De cada $100 que entran, cuántos te quedas después de pagar el producto, el envío y el motomandado. Un margen del 40% quiere decir que de $100 vendidos, $40 son tuyos y $60 eran costos.<br><br>El margen no es la ganancia: puedes tener margen alto y ganar poco si vendes pocas piezas. Por eso al lado siempre va cuánto ganas <b>por venta</b> y cuántas ventas fueron.'},
  capital:{t:'Capital detenido',p:'Es el dinero que ya pagaste y que sigue en cajas, sin venderse. No lo perdiste, pero tampoco lo tienes: no puedes usarlo para comprar otra cosa hasta que se venda.<br><br>Los negocios sanos buscan que este número sea <b>bajo respecto a lo que venden</b>. Mucho capital detenido significa que compraste cosas que salen despacio, o de más.'},
  rotacion:{t:'Rotación',p:'Cuántos días pasan, en promedio, desde que compras una pieza hasta que se vende.<br><br>La comparación importante es contra <b>cuánto lleva parado lo que tienes ahora</b>. Si una categoría se vende en 90 días pero tu stock lleva 340, no es que sea lenta: es que las piezas que te quedan son justamente las que no salen. Esas son las candidatas a rematar.'},
  costos:{t:'Evolución de costos',p:'Lo que te ha costado el mismo producto en cada compra. Los proveedores suben y bajan precios, y eso cambia tu ganancia sin que lo notes.<br><br>Sirve para dos cosas: saber si te conviene reponer ahora, y darte cuenta de que una pieza vieja comprada cara <b>ya no deja el margen que crees</b>, porque el precio de venta lo marca el mercado de hoy, no lo que pagaste ayer.'},
  utilidad:{t:'Utilidad',p:'Lo que te queda de verdad: precio + cobro extra − costo del producto − motomandado. Es tu ganancia limpia, no lo que entró a la bolsa.<br><br>La diferencia entre "vendí $285,000" y "gané $108,000" es exactamente esto, y confundirlas es el error más común de quien empieza.'}
};
function anExp(k){const e=AN_EXPLICA[k];if(!e)return;explicarTexto(e.t,e.p);}

function abrirAnalisis(){
  buzz();state.anRango=state.anRango||'todo';state.anSec=null;
  document.getElementById('sheet-analisis').classList.remove('hidden');
  document.querySelector('#sheet-analisis .sheet').scrollTo({top:0});
  cargarAnalisis();
}
function cerrarAnalisis(){document.getElementById('sheet-analisis').classList.add('hidden');state.anSec=null;}
function anRango(r){if(state.anRango===r)return;buzz();state.anRango=r;cargarAnalisis();}
function cargarAnalisis(){
  const b=document.getElementById('analisis-body');
  b.innerHTML='<div class="sk" style="height:120px"></div><div class="sk" style="height:220px;margin-top:12px"></div><div class="sk" style="height:220px;margin-top:12px"></div>';
  apiCached('analisis',{rango:state.anRango},d=>pintarAnalisis(d),
    ()=>{b.innerHTML=vacio('wifi','No se pudo cargar','Revisa la conexión y desliza para reintentar.');});
}

function pintarAnalisis(d){
  state._an=d;
  const b=document.getElementById('analisis-body');
  b.innerHTML=state.anSec?anSeccion(d,state.anSec):anPortada(d);
  anAnimar(b);
  document.querySelector('#sheet-analisis .sheet').scrollTo({top:0});
}
function anAnimar(b){
  b.querySelectorAll('.num[data-v]').forEach(el=>tick(el,Number(el.dataset.v),el.dataset.int?{prefix:'',fmt:entero,dur:900}:{dur:900}));
  requestAnimationFrame(()=>b.querySelectorAll('.an-bar i,.an-fill').forEach(el=>{el.style.width=el.dataset.w;}));
}
function anIr(sec){buzz();state.anSec=sec||null;pintarAnalisis(state._an);}

/* ---------- portada: resumen + menú ---------- */
function anPortada(d){
  const R=d.resumen,esTodo=d.rango!=='12m';
  const cap=d.capital||[],rot=d.rotacion||[],mar=d.margen||[],cos=d.costos||[];
  const viejo=cap.slice().sort((a,b)=>b.diasStock-a.diasStock).filter(x=>x.diasStock>365)[0];
  const atoradas=rot.filter(x=>x.piezas>0&&x.ventas>=3&&x.diasStock>x.diasVenta*2);
  const mejor=mar.filter(x=>x.ventas>=5).sort((a,b)=>b.margen-a.margen)[0];
  const sube=cos.filter(x=>x.cambio>10).length,baja=cos.filter(x=>x.cambio<-10).length;
  const chip=cap.slice(0,4).map((x,k)=>`<i style="background:${anColor(k)}" data-w="${(x.capital/(d.capitalTotal||1)*100).toFixed(1)}%"></i>`).join('');
  return `<div class="an-seg"><button class="${esTodo?'on':''}" onclick="anRango('todo')">Todo el historial</button><button class="${esTodo?'':'on'}" onclick="anRango('12m')">Últimos 12 meses</button></div>
  <div class="bento">

    <div class="bt w2 dark">
      <div class="bk">Tu negocio${R.desde?' · desde '+diaLabel(R.desde):''}</div>
      <div class="an-tres">
        <div><small>Vendido</small><b class="num" data-v="${R.vendido}">$0</b></div>
        <div><small>Ganancia</small><b class="num pos" data-v="${R.utilidad}">$0</b></div>
        <div><small>Margen</small><b>${Math.round(R.margen)}%</b></div>
      </div>
      <p class="an-lee">De cada $100 que entraron, <b>$${Math.round(R.margen)} se quedaron contigo</b>. Son ${R.ventas} ventas, ${anMoney(R.porVenta)} de ganancia por venta.</p>
      <button class="an-que" onclick="anExp('utilidad')">¿Qué es la ganancia? ›</button>
    </div>

    <button class="bt ${viejo?'mango':''}" onclick="anIr('capital')">
      <div class="bk">Dinero detenido</div>
      <b class="bnum num" data-v="${d.capitalTotal}">$0</b>
      <small class="bs">${d.piezasTotal} piezas sin vender${viejo?' · lo más viejo: '+esc(viejo.categoria)+', '+anDias(viejo.diasStock):''}</small>
      <div class="bmix">${chip}</div>
      <span class="bfl">Ver desglose ›</span>
    </button>

    <button class="bt ${atoradas.length?'mango':''}" onclick="anIr('rotacion')">
      <div class="bk">Rotación</div>
      <b class="bnum">${atoradas.length||'✓'}</b>
      <small class="bs">${atoradas.length?'categoría'+(atoradas.length===1?'':'s')+' con stock atorado':'nada se está quedando'}</small>
      <span class="bfl">Ver tiempos ›</span>
    </button>

    <button class="bt" onclick="anIr('margen')">
      <div class="bk">Mejor margen</div>
      <b class="bnum">${mejor?Math.round(mejor.margen)+'%':'—'}</b>
      <small class="bs">${mejor?esc(mejor.categoria):'sin datos suficientes'}</small>
      <span class="bfl">Ver todos ›</span>
    </button>

    <button class="bt w2" onclick="anIr('costos')">
      <div class="bk">Cómo se movió tu costo</div>
      <div class="bcos"><span class="up">${sube} subieron</span><span class="down">${baja} bajaron</span><span class="eq">${Math.max(0,cos.length-sube-baja)} estables</span></div>
      <small class="bs">de ${cos.length} productos que has comprado 3 veces o más</small>
      <span class="bfl">Ver producto por producto ›</span>
    </button>

  </div>`;
}

function anSeccion(d,sec){
  const T={capital:'Dónde está tu dinero',rotacion:'Qué tan rápido sale cada cosa',margen:'Cuánto ganas de verdad',costos:'Cómo se movió tu costo'};
  const body={capital:anSecCapital,rotacion:anSecRotacion,margen:anSecMargen,costos:anSecCostos}[sec];
  return `<button class="an-volver" onclick="anIr()"><svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>Análisis</button>
    <div class="an-tit"><h2>${T[sec]}</h2><small>${d.rango==='12m'?'Últimos 12 meses':'Todo el historial'}</small></div>
    ${body(d)}`;
}

/* ---------- sección: capital ---------- */
function anSecCapital(d){
  const L=d.capital;if(!L.length)return vacio('leaf','Sin stock','No hay piezas sin vender.');
  const T=d.capitalTotal||1;
  const viejo=L.slice().sort((a,b)=>b.diasStock-a.diasStock).filter(x=>x.diasStock>365)[0];
  const V=(d.viejos||[]).filter(x=>x.dias>180).slice(0,12);
  const dormido=V.reduce((s,x)=>s+x.capital,0);
  return `<div class="an-card">
      <b class="an-big num" data-v="${d.capitalTotal}">$0</b>
      <small class="an-sub">detenidos en ${d.piezasTotal} piezas sin vender</small>
      ${anDona(L.map((x,i)=>({v:x.capital,c:anColor(i)})),T)}
      <div class="an-lista">${L.map((x,i)=>`<div class="an-row">
        <span class="an-dot" style="background:${anColor(i)}"></span>
        <div class="an-t"><b>${esc(x.categoria)}</b><small>${x.piezas} pieza${x.piezas===1?'':'s'} · parado ${anDias(x.diasStock)}</small></div>
        <div class="an-v">${anMoney(x.capital)}<small>${Math.round(x.capital/T*100)}%</small></div>
      </div><div class="an-bar"><i data-w="${(x.capital/T*100).toFixed(1)}%" style="background:${anColor(i)}"></i></div>`).join('')}</div>
      ${viejo?`<p class="an-lee alerta"><b>${esc(viejo.categoria)}</b> es lo más viejo: ${anMoney(viejo.capital)} en ${viejo.piezas} pieza${viejo.piezas===1?'':'s'} que llevan ${anDias(viejo.diasStock)} ahí. Rematarlas te devuelve ese dinero.</p>`:''}
      <button class="an-que" onclick="anExp('capital')">¿Por qué importa esto? ›</button>
    </div>
    ${V.length?`<div class="an-card">
      <div class="an-k">Lo que lleva más tiempo parado</div>
      <p class="an-sub2">${anMoney(dormido)} en ${V.reduce((s,x)=>s+x.piezas,0)} piezas con más de 6 meses en el inventario. Son las candidatas a rematar.</p>
      <div class="an-lista">${V.map(x=>`<div class="an-prod">
        <div class="an-t"><b>${esc(x.descripcion)}</b><small>${esc(x.categoria)} · ${x.piezas} pieza${x.piezas===1?'':'s'} · precio ${anMoney(x.precio)}</small></div>
        <div class="an-v">${anMoney(x.capital)}<small class="mango">${anDias(x.dias)}</small></div></div>`).join('')}</div>
    </div>`:''}`;
}

/* ---------- sección: rotación ---------- */
function anSecRotacion(d){
  const L=d.rotacion.filter(x=>x.ventas>0||x.piezas>0);if(!L.length)return vacio('leaf','Sin datos');
  const max=Math.max(...L.map(x=>Math.max(x.diasVenta,x.diasStock)),1);
  const atoradas=L.filter(x=>x.piezas>0&&x.ventas>=3&&x.diasStock>x.diasVenta*2);
  const rapidas=L.filter(x=>x.ventas>=5).sort((a,b)=>a.diasVenta-b.diasVenta).slice(0,3);
  return `<div class="an-card">
    <div class="an-leyenda"><span class="l1">Tarda en venderse</span><span class="l2">Lleva parado hoy</span></div>
    <div class="an-lista">${L.map(x=>`<div class="an-rot">
      <div class="an-t"><b>${esc(x.categoria)}</b><small>${x.ventas} venta${x.ventas===1?'':'s'}${x.piezas?' · '+x.piezas+' en stock':''}</small></div>
      <div class="an-dob">
        <div class="an-bar sm"><i class="v" data-w="${(x.diasVenta/max*100).toFixed(1)}%"></i></div><span>${anDias(x.diasVenta)}</span>
        <div class="an-bar sm"><i class="s ${x.piezas&&x.diasStock>x.diasVenta*2?'mal':''}" data-w="${(x.diasStock/max*100).toFixed(1)}%"></i></div><span>${anDias(x.diasStock)}</span>
      </div></div>`).join('')}</div>
    ${atoradas.length?`<p class="an-lee alerta">En <b>${atoradas.map(x=>esc(x.categoria)).join('</b>, <b>')}</b> lo que queda lleva parado más del doble de lo que tarda en venderse. No es que la categoría sea lenta: son esas piezas las que no salen.</p>`
      :'<p class="an-lee">Tu stock está dentro de los tiempos normales. Nada se está atorando.</p>'}
    ${rapidas.length?`<p class="an-lee">Lo que más rápido sale: <b>${rapidas.map(x=>esc(x.categoria)+' ('+anDias(x.diasVenta)+')').join('</b>, <b>')}</b>. Ahí tu dinero da la vuelta más veces al año.</p>`:''}
    <button class="an-que" onclick="anExp('rotacion')">¿Cómo se lee esto? ›</button>
  </div>`;
}

/* ---------- sección: margen ---------- */
function anSecMargen(d){
  const L=d.margen;if(!L.length)return vacio('leaf','Sin ventas en este periodo');
  const P=d.productos||[],F=d.productosFlojos||[];
  const mejor=L.filter(x=>x.ventas>=5).sort((a,b)=>b.margen-a.margen)[0];
  const peor=L.filter(x=>x.ventas>=5).sort((a,b)=>a.margen-b.margen)[0];
  return `<div class="an-card">
    <div class="an-k">Por categoría</div>
    <div class="an-lista">${L.map((x,i)=>`<div class="an-row">
      <div class="an-t"><b>${esc(x.categoria)}</b><small>${x.ventas} venta${x.ventas===1?'':'s'} · ${anMoney(x.porVenta)} por venta</small></div>
      <div class="an-v pos">${anMoney(x.utilidad)}<small>${Math.round(x.margen)}% margen</small></div>
    </div><div class="an-bar"><i class="an-fill" data-w="${Math.min(100,x.margen).toFixed(1)}%" style="background:${anColor(i)}"></i></div>`).join('')}</div>
    ${mejor&&peor&&mejor!==peor?`<p class="an-lee">Tu mejor margen está en <b>${esc(mejor.categoria)}</b> (${Math.round(mejor.margen)}%) y el más bajo en <b>${esc(peor.categoria)}</b> (${Math.round(peor.margen)}%). Margen alto con pocas ventas puede dejar menos dinero que margen bajo con muchas.</p>`:''}
    <button class="an-que" onclick="anExp('margen')">¿Qué es el margen? ›</button>
  </div>
  ${P.length?`<div class="an-card"><div class="an-k">Los que más ganancia te han dejado</div>
    <div class="an-lista">${P.slice(0,12).map((x,i)=>`<div class="an-prod">
      <span class="an-pos">${i+1}</span>
      <div class="an-t"><b>${esc(x.descripcion)}</b><small>${x.ventas} venta${x.ventas===1?'':'s'} · ${Math.round(x.margen)}% margen</small></div>
      <div class="an-v pos">${anMoney(x.utilidad)}<small>${anMoney(x.porVenta)} c/u</small></div></div>`).join('')}</div></div>`:''}
  ${F.length?`<div class="an-card"><div class="an-k">Los de margen más bajo</div>
    <p class="an-sub2">Con 3 ventas o más. Aquí es donde subir el precio o dejar de reponer cambia más tu ganancia.</p>
    <div class="an-lista">${F.map(x=>`<div class="an-prod">
      <div class="an-t"><b>${esc(x.descripcion)}</b><small>${esc(x.categoria)} · ${x.ventas} ventas</small></div>
      <div class="an-v"><span class="an-chg ${x.margen<25?'up':'down'}">${Math.round(x.margen)}%</span><small>${anMoney(x.porVenta)} c/u</small></div></div>`).join('')}</div></div>`:''}`;
}

/* ---------- sección: costos ---------- */
function anSecCostos(d){
  const L=d.costos;if(!L.length)return vacio('leaf','Sin historial suficiente','Hacen falta productos comprados 3 veces o más.');
  state._anCostos=L;
  const sube=L.filter(x=>x.cambio>10),baja=L.filter(x=>x.cambio<-10);
  const fila=(x)=>`<button class="an-cst" onclick="anVerCosto(${L.indexOf(x)})">
      <div class="an-t"><b>${esc(x.descripcion)}</b><small>${x.compras} compras · ${anMoney(x.primero)} → ${anMoney(x.ultimo)}</small></div>
      ${anSpark(x.serie)}<span class="an-chg ${x.cambio>0?'up':'down'}">${x.cambio>0?'+':''}${Math.round(x.cambio)}%</span></button>`;
  return `<div class="an-card">
      <p class="an-sub2">${L.length} productos comprados 3 veces o más. Toca uno para ver su historia completa.</p>
      <div class="an-dosk"><div><b class="up">${sube.length}</b><small>se encarecieron<br>más de 10%</small></div>
        <div><b class="down">${baja.length}</b><small>se abarataron<br>más de 10%</small></div></div>
      <button class="an-que" onclick="anExp('costos')">¿Para qué me sirve? ›</button>
    </div>
    ${sube.length?`<div class="an-card"><div class="an-k">Se encarecieron</div>
      <p class="an-sub2">Si repones alguno, revisa que tu precio siga dejándote margen.</p>
      <div class="an-lista">${sube.map(fila).join('')}</div></div>`:''}
    ${baja.length?`<div class="an-card"><div class="an-k">Se abarataron</div>
      <p class="an-sub2">Si tienes piezas viejas de estos compradas caro, tu ganancia en ellas es menor de la que crees.</p>
      <div class="an-lista">${baja.map(fila).join('')}</div></div>`:''}
    <div class="an-card"><div class="an-k">Estables</div>
      <div class="an-lista">${L.filter(x=>x.cambio<=10&&x.cambio>=-10).map(fila).join('')||'<p class="an-sub2">Ninguno.</p>'}</div></div>`;
}


/* Miniatura de la evolución del costo: se lee de un vistazo sin abrir el detalle. */
function anSpark(serie){
  if(!serie||serie.length<2)return '';
  const W=54,H=20,P=2.5;
  const v=serie.map(x=>x.costo),mn=Math.min(...v),mx=Math.max(...v),rg=(mx-mn)||1;
  const pts=v.map((x,i)=>[P+i*((W-2*P)/(v.length-1)),H-P-((x-mn)/rg)*(H-2*P)]);
  return `<svg class="an-spark ${v[v.length-1]>v[0]?'up':'down'}" viewBox="0 0 ${W} ${H}" aria-hidden="true">
    <path d="${pts.map((q,i)=>(i?'L':'M')+q[0].toFixed(1)+','+q[1].toFixed(1)).join(' ')}"/>
    <circle cx="${pts[pts.length-1][0].toFixed(1)}" cy="${pts[pts.length-1][1].toFixed(1)}" r="2.2"/></svg>`;
}
/* Historia completa de un producto: línea grande, tabla de compras y qué hacer con eso. */
function anVerCosto(i){
  const p=(state._anCostos||[])[i];if(!p)return;buzz();
  const s=p.serie,W=300,H=120,P={t:14,b:24,l:8,r:8};
  const min=Math.min(...s.map(x=>x.costo)),max=Math.max(...s.map(x=>x.costo)),rg=(max-min)||1;
  const px=k=>P.l+(s.length<2?0:k*((W-P.l-P.r)/(s.length-1)));
  const py=v=>P.t+(H-P.t-P.b)*(1-(v-min)/rg);
  const pts=s.map((x,k)=>[px(k),py(x.costo)]);
  const linea=pts.map((q,k)=>(k?'L':'M')+q[0].toFixed(1)+','+q[1].toFixed(1)).join(' ');
  const area=linea+` L${pts[pts.length-1][0].toFixed(1)},${H-P.b} L${pts[0][0].toFixed(1)},${H-P.b} Z`;
  const f=t=>{const dt=new Date(t);return ['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'][dt.getMonth()]+" '"+String(dt.getFullYear()).slice(2);};
  document.getElementById('exp-titulo').textContent=p.descripcion;
  document.getElementById('exp-body').innerHTML=
    `<p class="exp-p">${p.compras} compras · de <b>${anMoney(p.primero)}</b> a <b>${anMoney(p.ultimo)}</b> (<b class="${p.cambio>0?'neg':'pos'}">${p.cambio>0?'+':''}${Math.round(p.cambio)}%</b>)</p>
     <div class="an-linea"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
       <path class="ar" d="${area}"/><path class="ln" d="${linea}"/>
       ${pts.map(q=>`<circle cx="${q[0].toFixed(1)}" cy="${q[1].toFixed(1)}" r="3"/>`).join('')}
     </svg><div class="an-ejes"><span>${f(s[0].t)}</span><span>${f(s[s.length-1].t)}</span></div></div>
     <div class="an-tabla">${s.map(x=>`<div><span>${f(x.t)}</span><b>${anMoney(x.costo)}</b></div>`).join('')}</div>
     <p class="exp-p" style="margin-top:14px">${p.cambio<-10
       ?'Hoy te cuesta menos que antes. Si tienes piezas viejas de este producto compradas caro, tu ganancia en ellas es menor de la que crees.'
       :p.cambio>10?'Se encareció. Si repones, revisa que tu precio de venta siga dejándote margen.'
       :'El costo se ha mantenido estable.'}</p>`;
  document.getElementById('sheet-exp').classList.remove('hidden');
}

/* Dona de composición */
function anDona(seg,total){
  const L=universo=>2*Math.PI*42;
  const C=2*Math.PI*42;let off=0;
  const arcos=seg.filter(x=>x.v>0).map(x=>{
    const len=Math.max(0,x.v/total*C-1.5);
    const h=`<circle cx="50" cy="50" r="42" stroke="${x.c}" stroke-dasharray="${len} ${C-len}" stroke-dashoffset="${-off}"/>`;
    off+=x.v/total*C;return h;}).join('');
  return `<div class="an-dona"><svg viewBox="0 0 100 100"><circle class="bg" cx="50" cy="50" r="42"/>${arcos}</svg></div>`;
}

/* ---------- CORTES ----------
   Alex cierra un corte: las ventas pendientes de su mercancía se congelan bajo un número.
   Luego registra pagos (abonos o total). Al completarse, las ventas pasan a liquidadas solas. */
const ESTADO_CORTE={'Por pagar':['mango','Por pagar'],'Parcial':['mango','Parcial'],'Pagado':['selva','Pagado']};
function filaCorte(c){
  const [cls,txt]=ESTADO_CORTE[c.estado]||['grey',c.estado];
  return`<div class="row tap" onclick="abrirCorte('${c.id}')"><div class="ico ${c.estado==='Pagado'?'':'mango'}">${ICONS.cash}</div><div class="t"><b>${c.id} · ${diaLabel(c.fecha)}</b><small>${c.n} venta${c.n===1?'':'s'} · <span class="status ${cls}">${txt}</span>${c.estado==='Parcial'?` · pagado $${pesos(c.pagado)}`:''}</small></div><div class="v num ${c.estado==='Pagado'?'':'pos'}">${c.estado==='Pagado'?'$'+pesos(c.total):'$'+pesos(c.saldo)}</div></div>`;
}
function renderChipsCortes(d){
  const w=document.getElementById('h-cortes');if(!w)return;
  const abiertos=(state.cortes||[]).filter(c=>c.estado!=='Pagado');
  if(!abiertos.length){w.innerHTML='';w.style.display='none';return;}
  w.style.display='';
  w.innerHTML=abiertos.map(c=>`<span class="chip tap" onclick="abrirCorte('${c.id}')">${c.id} · faltan $${pesos(c.saldo)}</span>`).join('')+(d&&d.sinCorte>0?`<span class="chip tap" onclick="abrirDetalle('transferencia')">Nuevas $${pesos(d.sinCorte)}</span>`:'');
}
function renderCortes(){
  const w=document.getElementById('cortes-wrap');if(!w)return;
  const L=state.cortes||[];
  const firma=JSON.stringify(L.map(c=>c.id+c.estado+c.pagado))+state.usuario;if(w.dataset.firma===firma)return;w.dataset.firma=firma;
  if(!L.length){w.innerHTML='';return;}
  w.innerHTML=`<div class="section-title">Cortes <span class="hint tap" onclick="explicar('corte')">¿Qué es un corte? ›</span></div><div class="group">${L.slice(0,5).map(filaCorte).join('')}</div>`;
}
function abrirCorte(id){
  buzz();const body=document.getElementById('corte-body'),t=document.getElementById('corte-titulo');
  t.textContent='Corte '+id;body.innerHTML='<div class="sk" style="height:120px"></div><div class="sk" style="height:200px;margin-top:10px"></div>';
  document.getElementById('sheet-corte').classList.remove('hidden');document.querySelector('#sheet-corte .sheet').scrollTo({top:0});
  apiCached('cortes',{id},(L)=>{const c=(L||[]).find(x=>x.id===id);if(!c){body.innerHTML=vacio('search','No se encontró el corte');return;}pintarCorte(c);},()=>{body.innerHTML=vacio('wifi','No se pudo cargar','Revisa la conexión.');});
}
function pintarCorte(c){
  const body=document.getElementById('corte-body'),esAlex=state.usuario==='Alex';
  const [cls,txt]=ESTADO_CORTE[c.estado]||['grey',c.estado];
  const hh=t=>new Date(t).toLocaleTimeString('es-MX',{hour:'2-digit',minute:'2-digit'});
  const pagos=(c.pagos||[]).slice().sort((a,b)=>b.fecha-a.fecha);
  body.innerHTML=`
    <div class="det-total"><div><small>${c.n} venta${c.n===1?'':'s'} · cerrado ${diaLabel(c.fecha)} · <span class="status ${cls}">${txt}</span></small>${c.estado==='Pagado'?'Total':'Falta por pagar'}</div><b class="num">$${pesos(c.estado==='Pagado'?c.total:c.saldo)}</b></div>
    ${c.estado!=='Pagado'?`<div class="review" style="margin-bottom:12px"><div class="row"><div class="t"><b>Total del corte</b></div><div class="v num">$${money(c.total)}</div></div><div class="row"><div class="t"><b>Pagado</b></div><div class="v num">$${money(c.pagado)}</div></div><div class="row total"><div class="t"><b>Saldo</b></div><div class="v num">$${money(c.saldo)}</div></div></div>`:''}
    ${esAlex&&c.saldo>0?`<div class="field" style="margin-top:0"><label>Registrar pago</label><div class="money"><span>$</span><input id="pago-monto" type="number" inputmode="decimal" step="0.01" placeholder="${money(c.saldo)}" value="${c.saldo}"></div><input id="pago-nota" class="pago-nota" placeholder="Nota (opcional): 'mis papás tomaron $500'" autocomplete="off"><button class="btn primary" id="pago-btn" onclick="guardarPago('${c.id}')">Registrar pago</button><div class="quick-hint" style="text-align:center">Regístralo cuando veas el dinero en tu cuenta. Si es menor al saldo, queda como abono.</div></div>`:''}
    ${pagos.length?`<div class="det-sub">Pagos<b>$${pesos(c.pagado)}</b></div><div class="group">${pagos.map(p=>`<div class="row"><div class="ico">${ICONS.cash}</div><div class="t"><b>$${money(p.monto)}</b><small>${diaLabel(p.fecha)} ${hh(p.fecha)}${p.nota?' · '+esc(p.nota):''}</small></div></div>`).join('')}</div>`:''}
    <div class="det-sub" style="padding-top:14px">Ventas del corte<b>$${pesos(c.total)}</b></div>
    ${(c.ventas||[]).length?`<div class="group">${c.ventas.map(v=>filaVenta(v,v.aporte!=null?v.aporte:aporte(v).monto,`${v.vendedor} · ${diaLabel(v.fechaTimestamp)}`,fichasAporte(v))).join('')}</div>`:vacio('leaf','Sin detalle','No se encontraron las ventas de este corte.')}
    <button class="btn ghost" onclick="cerrarCorteSheet()">Cerrar</button>`;
}
function cerrarCorteSheet(){document.getElementById('sheet-corte').classList.add('hidden');}
/* VERSIÓN NUEVA (Codex 2026-11-08): un abono cuya respuesta se perdió queda guardado en el teléfono con su clave
   (kn:pagoPend:CORTE) hasta que el servidor conteste. Reintentar manda la MISMA clave: no se registra dos veces,
   aunque se cierre la hoja. Mientras esté pendiente no se acepta otro monto para ese corte. */
const pagoPendKey=id=>'kn:pagoPend:'+id;
function pagoPendLeer(id){try{return JSON.parse(localStorage.getItem(pagoPendKey(id))||'null');}catch(e){return null;}}
function pagoPendBorrar(id,pid){try{const pp=pagoPendLeer(id);if(pp&&pp.pid===pid)localStorage.removeItem(pagoPendKey(id));}catch(e){}}
function pagoClave(id,monto){const pp=pagoPendLeer(id);if(pp&&pp.monto===monto)return pp.pid;const pid=uuid();try{localStorage.setItem(pagoPendKey(id),JSON.stringify({pid,monto}));}catch(e){}const ok=pagoPendLeer(id);return ok&&ok.pid===pid?pid:null;}
function guardarPago(id){
  {const pp=pagoPendLeer(id),mi=document.getElementById('pago-monto');if(pp&&mi&&Number(mi.value)!==pp.monto){mi.value=pp.monto;toast(`Quedó sin confirmar un abono de $${money(pp.monto)}. Tócalo otra vez con ese monto: si ya entró, no se repite`,'err');return;}const m0=Number(mi&&mi.value);if(m0>0&&!pagoClave(id,m0)){toast('El teléfono no dejó guardar el abono (¿modo incógnito?). No se mandó nada.','err');return;}}
  const monto=Number(document.getElementById('pago-monto').value),nota=(document.getElementById('pago-nota').value||'').trim();
  if(!(monto>0)){toast('Escribe el monto que recibiste','err');return;}
  const b=document.getElementById('pago-btn');b.disabled=true;b.textContent='Guardando…';
  const pidEnv=(pagoPendLeer(id)||{}).pid;
  apiPost('registrarPago',{usuario:state.usuario,corteID:id,monto,nota,pagoID:pidEnv}).then(r=>{pagoPendBorrar(id,pidEnv);
    if(!r.success){toast(r.error||'No se pudo registrar','err');b.disabled=false;b.textContent='Registrar pago';return;}
    buzz([20,30,20]);state.dirty=true;state.ventFirma='';
    toast(r.corte.estado==='Pagado'?`${id} pagado por completo · ${r.liquidadas} venta${r.liquidadas===1?'':'s'} liquidada${r.liquidadas===1?'':'s'}`:`Abono registrado · faltan $${pesos(r.corte.saldo)}`,'ok');
    state.cortes=(state.cortes||[]).map(c=>c.id===id?Object.assign({},c,r.corte):c);
    try{Object.keys(localStorage).filter(k=>k.startsWith('kn:cortes:')).forEach(k=>localStorage.removeItem(k));}catch(e){}
    cerrarCorteSheet();cerrarDetalle();cargarDinero();
  }).catch(err=>{if(err.tipo==='api'&&(err.codigo==='sin_sesion'||err.codigo==='sin_permiso'))pagoPendBorrar(id,pidEnv);toast(err.api?err.message:'No se sabe si se guardó. Toca otra vez: si ya entró, no se registra dos veces','err');b.disabled=false;b.textContent='Registrar pago';});
}
/* Hoja para cerrar el corte: resume lo que se va a congelar y pide mantener presionado. */
function abrirCerrar(){
  buzz();const r=state._resumen;if(!r||!r.n){toast('No hay ventas nuevas que cortar','err');return;}
  document.getElementById('cerrar-body').innerHTML=`
    <p class="exp-p">Se congelan <b>${r.n} venta${r.n===1?'':'s'}</b> bajo un número de corte. Lo que se venda después entra al siguiente. Queda guardado con su número de corte.</p>
    <div class="review">
      ${r.A?`<div class="row"><div class="t"><b>Ventas de Alex en efectivo</b></div><div class="v num">$${money(r.A)}</div></div>`:''}
      ${r.B?`<div class="row"><div class="t"><b>Costo de mercancía vendida por otras personas</b></div><div class="v num">$${money(r.B)}</div></div>`:''}
      ${r.C?`<div class="row"><div class="t"><b>Moto que puso Irene</b></div><div class="v num neg">−$${money(r.C)}</div></div>`:''}
      <div class="row total"><div class="t"><b>Total del corte</b></div><div class="v num">$${money(r.T)}</div></div>
    </div>
    <div style="margin-top:18px"><button class="hold" id="hold-corte"><div class="fill"></div><svg class="hold-ring" viewBox="0 0 24 24"><circle class="a" cx="12" cy="12" r="10"/><circle class="b" cx="12" cy="12" r="10"/></svg><span>Mantén presionado para cerrar</span></button><button class="btn ghost" onclick="cerrarCerrar()">Cancelar</button></div>`;
  document.getElementById('sheet-cerrar').classList.remove('hidden');
  setupHold(confirmarCerrar,'hold-corte');
}
function cerrarCerrar(){document.getElementById('sheet-cerrar').classList.add('hidden');}
function confirmarCerrar(){
  const b=document.getElementById('hold-corte');b.querySelector('span').textContent='Cerrando…';
  apiPost('cerrarCorte',{usuario:state.usuario}).then(r=>{
    if(!r.success){toast(r.error||'No se pudo cerrar','err');b.disabled=false;b.classList.remove('go');b.querySelector('span').textContent='Mantén presionado para cerrar';return;}
    buzz([30,40,60]);state.dirty=true;state.ventFirma='';
    state.cortes=[r.corte].concat(state.cortes||[]);
    try{Object.keys(localStorage).filter(k=>k.startsWith('kn:cortes:')).forEach(k=>localStorage.removeItem(k));}catch(e){}   // que abrirCorte no lea una lista vieja
    cerrarCerrar();cerrarDetalle();toast(`Corte ${r.corte.id} cerrado · $${pesos(r.corte.total)}`,'ok');cargarDinero();
    setTimeout(()=>abrirCorte(r.corte.id),400);
  }).catch(err=>{toast(err.api?err.message:'Sin conexión, no se cerró el corte','err');b.disabled=false;b.classList.remove('go');b.querySelector('span').textContent='Mantén presionado para cerrar';});
}

/* ---------- USUARIO ---------- */
function abrirUsuarios(){
  const u=[[state.usuario,state.usuario==='Alex'?'Administrador':state.usuario==='Irene'?'Vendedora principal':'Vendedor']];
  document.getElementById('user-list').innerHTML=u.map(([n,d])=>`
    <button class="user ${state.usuario===n?'on':''}" onclick="cerrarUsuarios()" style="width:100%;text-align:left">
      <div class="avatar ${claseUsuario(n)}">${n[0]}</div><div><b>${n}</b><small>${d}</small></div></button>`).join('')+
    `${state.usuario==='Alex'?'<a class="btn ghost" style="margin-top:8px;display:flex;justify-content:center;text-decoration:none" href="analisis.html">Panel de administración</a>':''}<button class="btn ghost" style="margin-top:8px" onclick="cerrarSesion()">Cerrar sesión en este teléfono</button>
     <div class="ver">Kiosko v${APP_VERSION} · ${APP_BUILD}<button onclick="buscarActualizacion()">Buscar actualización</button></div>`;
  document.getElementById('sheet-usuario').classList.remove('hidden');
}
function cambiarUsuario(u){if(u!==state.usuario){cerrarUsuarios();return;}buzz();state.impulso=null;state._dinArmado='';try{localStorage.setItem('kn:usuario',u);}catch(e){}setUsuario(u);state.ventas=[];state.ventFirma='';const lw=document.getElementById('logros');if(lw){lw.innerHTML='';lw.dataset.firma='';}cerrarUsuarios();cambiarVista('catalogo');}
function cerrarUsuarios(){document.getElementById('sheet-usuario').classList.add('hidden');}

/* ---------- UTILS ---------- */
function knConRebaja(p){return Number(p&&p.antes)>Number(p&&p.precio);}
function knPrecioHTML(p,fmt){fmt=fmt||precio;return '$'+fmt(p.precio)+(knConRebaja(p)?' <s class="kn-antes">$'+fmt(p.antes)+'</s>'+knPillDesc(p):'');}
function knPillDesc(p){return knConRebaja(p)?' <span class="kn-pill-desc">−$'+precio(Number(p.antes)-Number(p.precio))+'</span>':'';}
function money(n){return(Number(n)||0).toLocaleString('es-MX',{minimumFractionDigits:2,maximumFractionDigits:2});}
/* Resúmenes sin centavos: menos dígitos, lectura más rápida. Los centavos quedan solo en el detalle de cada venta. */
function pesos(n){return Math.round(Number(n)||0).toLocaleString('es-MX',{maximumFractionDigits:0});}
/* Precio de producto: quita solo el .00 (un precio con centavos reales se respeta). */
function precio(n){return money(n).replace(/\.00$/,'');}
function formatDate(d){const D=['domingo','lunes','martes','miércoles','jueves','viernes','sábado'],M=['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'];return`${D[d.getDay()]} ${d.getDate()} ${M[d.getMonth()]}`;}
function esc(s){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
let toastT;
function toast(msg,type=''){const t=document.getElementById('toast');t.textContent=msg;t.className='toast '+type;clearTimeout(toastT);toastT=setTimeout(()=>t.classList.add('hidden'),2800);}

/* ---------- PWA ---------- */
if('serviceWorker' in navigator){
  window.addEventListener('load',()=>navigator.serviceWorker.register('sw.js').then(reg=>{
    reg.addEventListener('updatefound',()=>{
      const nuevo=reg.installing;if(!nuevo)return;
      nuevo.addEventListener('statechange',()=>{
        if(nuevo.state==='installed'&&navigator.serviceWorker.controller)avisarActualizacion(reg);
      });
    });
  }).catch(()=>{}));
  let _recargando=false;
  navigator.serviceWorker.addEventListener('controllerchange',()=>{if(!_recargando){_recargando=true;location.reload();}});
}
function avisarActualizacion(reg){
  const t=document.getElementById('toast');
  t.textContent='Versión nueva lista · toca aquí para actualizar';t.className='toast ok';
  clearTimeout(toastT);toastT=setTimeout(()=>t.classList.add('hidden'),10000);
  t.onclick=()=>{t.onclick=null;t.classList.add('hidden');if(reg.waiting)reg.waiting.postMessage({type:'SKIP_WAITING'});};
}

/* ---------- INSTALAR COMO APP ----------
   Si se abre en el navegador (no instalada), sugiere instalarla una vez iniciada sesión.
   Chrome/Edge dan el diálogo nativo (beforeinstallprompt); otros navegadores ven instrucciones. */
let _bip=null,_installListo=false;
window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();_bip=e;if(state.usuario)mostrarInstall();});
window.addEventListener('appinstalled',()=>{cerrarInstall(true);toast('Kiosko instalada, búscala en tu pantalla de inicio','ok');});
function instalada(){return matchMedia('(display-mode:standalone)').matches||navigator.standalone===true;}
function setupInstall(){
  if(_installListo||instalada())return;_installListo=true;
  let hasta=0,visitas=0;try{hasta=Number(localStorage.getItem('kn:install-no')||0);visitas=Number(localStorage.getItem('kn:visitas')||0)+1;localStorage.setItem('kn:visitas',String(visitas));}catch(e){}
  if(Date.now()<hasta||visitas<2)return;   // en la primera visita, cero interrupciones
  setTimeout(mostrarInstall,3000);   // deja que cargue el inicio antes de pedir algo
}
function mostrarInstall(){
  if(instalada())return;
  const el=document.getElementById('install');if(!el||!el.classList.contains('hidden'))return;
  document.getElementById('install-btn').textContent=_bip?'Instalar':'Cómo';
  el.classList.remove('hidden');
}
function instalar(){
  buzz();
  if(_bip){_bip.prompt();_bip.userChoice.then(r=>{if(r.outcome!=='accepted')cerrarInstall();});return;}
  const ua=navigator.userAgent,ios=/iPhone|iPad/.test(ua),samsung=/SamsungBrowser/.test(ua);
  explicarTexto('Cómo instalar Kiosko',
    ios?'En Safari toca el botón de <b>compartir</b> (el cuadrito con la flecha) y luego <b>"Agregar a pantalla de inicio"</b>.':
    samsung?'Samsung Internet no deja instalarla bien. Abre esta misma dirección en <b>Chrome</b>, toca el menú <b>⋮</b> y elige <b>"Instalar app"</b> o <b>"Agregar a la pantalla principal"</b>.':
    'Toca el menú <b>⋮</b> del navegador y elige <b>"Instalar app"</b> o <b>"Agregar a la pantalla principal"</b>.');
}
function cerrarInstall(silencio){
  document.getElementById('install').classList.add('hidden');
  if(!silencio)try{localStorage.setItem('kn:install-no',String(Date.now()+7*864e5));}catch(e){}  // vuelve a preguntar en una semana
}
