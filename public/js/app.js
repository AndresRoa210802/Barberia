
var BASE_URL    = '';           // misma origin
var SESION_KEY  = 'vb_sesion';
var TOKEN_KEY   = 'vb_token';
var SELLOS_MAX  = 10;

var sesionUsuario = null;
var barberosList  = [];
var clientesList  = [];
var citasHoy      = [];
var fechaAgenda   = '';
var barberoFiltro = '';


function borrarSesion() {
  try { localStorage.removeItem(SESION_KEY); } catch(e) {}
  try { localStorage.removeItem(TOKEN_KEY);  } catch(e) {}
  sesionUsuario = null;
}

function guardarSesion(data) {
  try { localStorage.setItem(SESION_KEY, JSON.stringify(data)); } catch(e) {}
  if (data.token) {
    try { localStorage.setItem(TOKEN_KEY, data.token); } catch(e) {}
  }
  sesionUsuario = data;
}

function cargarSesion() {
  try {
    var s = localStorage.getItem(SESION_KEY);
    if (s) sesionUsuario = JSON.parse(s);
  } catch(e) {}
}

function cerrarSesion() {
  borrarSesion();
  mostrarPantalla('login');
}


async function api(url, opts) {
  if (!opts) opts = {};
  var headers = { 'Content-Type': 'application/json' };
  var token = '';
  try { token = localStorage.getItem(TOKEN_KEY) || ''; } catch(e) {}
  if (token) headers['Authorization'] = 'Bearer ' + token;
  if (opts.headers) {
    for (var k in opts.headers) headers[k] = opts.headers[k];
  }
  opts.headers = headers;
  var r = await fetch(BASE_URL + url, opts);
  if (r.status === 401) {
    borrarSesion();
    mostrarPantalla('login');
    throw new Error('Sesión expirada');
  }
  if (!r.ok) {
    var txt = await r.text();
    throw new Error(txt || 'Error ' + r.status);
  }
  return r.json();
}

// ── Pantallas ────────────────────────────────────────────────
function mostrarPantalla(nombre) {
  document.querySelectorAll('.pantalla').forEach(p => p.classList.add('oculto'));
  var el = document.getElementById('pantalla-' + nombre);
  if (el) el.classList.remove('oculto');
  // nav activo
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('activo'));
  var nb = document.querySelector('[data-nav="' + nombre + '"]');
  if (nb) nb.classList.add('activo');
}

// ── Login ────────────────────────────────────────────────────
async function hacerLogin() {
  var usuario  = document.getElementById('inp-usuario').value.trim();
  var password = document.getElementById('inp-password').value;
  var btn      = document.getElementById('btn-login');
  var err      = document.getElementById('login-error');
  err.textContent = '';
  btn.disabled = true;
  btn.textContent = 'Entrando...';
  try {
    var data = await fetch(BASE_URL + '/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ usuario, password })
    }).then(r => r.json());

    if (!data.ok) throw new Error(data.error || 'Error');
    guardarSesion(data);
    await iniciarApp();
  } catch(e) {
    err.textContent = e.message || 'Usuario o contraseña incorrectos';
  }
  btn.disabled = false;
  btn.textContent = 'Entrar';
}

// ── Iniciar app tras login ───────────────────────────────────
async function iniciarApp() {
  if (!sesionUsuario) return mostrarPantalla('login');

  document.getElementById('nombre-usuario-nav').textContent =
    sesionUsuario.nombre || 'Usuario';
  document.getElementById('nav-principal').classList.remove('oculto');

  // Fecha hoy
  var hoy = new Date();
  fechaAgenda = hoy.toISOString().slice(0,10);
  document.getElementById('inp-fecha-agenda').value = fechaAgenda;

  await Promise.all([
    cargarBarberos(),
    cargarClientes()
  ]);
  await cargarAgenda();
  mostrarPantalla('agenda');
}

// ── Barberos ─────────────────────────────────────────────────
async function cargarBarberos() {
  barberosList = await api('/api/barberos');
  renderizarSelectBarberos();
}

function renderizarSelectBarberos() {
  var selects = document.querySelectorAll('.select-barbero');
  selects.forEach(sel => {
    var val = sel.value;
    sel.innerHTML = '<option value="">— Todos / Sin asignar —</option>';
    barberosList.forEach(b => {
      var opt = document.createElement('option');
      opt.value = b.id;
      opt.textContent = b.nombre;
      sel.appendChild(opt);
    });
    sel.value = val;
  });

  // Lista de barberos en config
  var ul = document.getElementById('lista-barberos');
  if (!ul) return;
  ul.innerHTML = '';
  barberosList.forEach(b => {
    var li = document.createElement('li');
    li.className = 'item-lista';
    li.innerHTML = `
      <span class="dot-color" style="background:${b.color||'#3b82f6'}"></span>
      <span>${b.nombre}</span>
      <span class="tel-gris">${b.telefono||''}</span>
      <div class="acciones-item">
        <button onclick="editarBarbero('${b.id}')">✏️</button>
        <button onclick="eliminarBarbero('${b.id}')">🗑️</button>
      </div>`;
    ul.appendChild(li);
  });
}

async function guardarBarbero() {
  var id      = document.getElementById('barbero-id').value;
  var nombre  = document.getElementById('barbero-nombre').value.trim();
  var tel     = document.getElementById('barbero-tel').value.trim();
  var usuario = document.getElementById('barbero-usuario').value.trim();
  var pass    = document.getElementById('barbero-pass').value;
  var color   = document.getElementById('barbero-color').value;
  if (!nombre) return alert('Escribe el nombre del barbero');
  var payload = { nombre, telefono: tel, usuario, color };
  if (pass) payload.password = pass;
  if (id) {
    await api('/api/barberos/' + id, { method: 'PUT', body: JSON.stringify(payload) });
  } else {
    await api('/api/barberos', { method: 'POST', body: JSON.stringify(payload) });
  }
  cerrarModal('modal-barbero');
  await cargarBarberos();
}

function editarBarbero(id) {
  var b = barberosList.find(x => x.id === id);
  if (!b) return;
  document.getElementById('barbero-id').value       = b.id;
  document.getElementById('barbero-nombre').value   = b.nombre;
  document.getElementById('barbero-tel').value      = b.telefono || '';
  document.getElementById('barbero-usuario').value  = b.usuario  || '';
  document.getElementById('barbero-pass').value     = '';
  document.getElementById('barbero-color').value    = b.color || '#3b82f6';
  abrirModal('modal-barbero');
}

async function eliminarBarbero(id) {
  if (!confirm('¿Eliminar este barbero?')) return;
  await api('/api/barberos/' + id, { method: 'DELETE' });
  await cargarBarberos();
}

function nuevoBarbero() {
  document.getElementById('barbero-id').value      = '';
  document.getElementById('barbero-nombre').value  = '';
  document.getElementById('barbero-tel').value     = '';
  document.getElementById('barbero-usuario').value = '';
  document.getElementById('barbero-pass').value    = '';
  document.getElementById('barbero-color').value   = '#3b82f6';
  abrirModal('modal-barbero');
}

// ── Clientes ─────────────────────────────────────────────────
async function cargarClientes(q) {
  var url = '/api/clientes' + (q ? '?q=' + encodeURIComponent(q) : '');
  clientesList = await api(url);
  renderizarClientes();
}

function renderizarClientes() {
  var ul = document.getElementById('lista-clientes');
  if (!ul) return;
  ul.innerHTML = '';
  if (!clientesList.length) {
    ul.innerHTML = '<li class="sin-datos">Sin clientes registrados</li>';
    return;
  }
  clientesList.forEach(c => {
    var li = document.createElement('li');
    li.className = 'item-lista cliente-item';
    li.innerHTML = `
      <div class="cliente-info">
        <strong>${c.nombre}</strong>
        <span class="tel-gris">${c.telefono||''}</span>
      </div>
      <div class="acciones-item">
        <button class="btn-sello" onclick="abrirSellos('${c.id}', '${c.nombre.replace(/'/g,"\\'")}', '${c.telefono||''}')">💈 Sellos</button>
        <button onclick="editarCliente('${c.id}')">✏️</button>
        <button onclick="eliminarCliente('${c.id}')">🗑️</button>
      </div>`;
    ul.appendChild(li);
  });
}

async function guardarCliente() {
  var id     = document.getElementById('cliente-id').value;
  var nombre = document.getElementById('cliente-nombre').value.trim();
  var tel    = document.getElementById('cliente-tel').value.trim();
  var notas  = document.getElementById('cliente-notas').value.trim();
  if (!nombre) return alert('Escribe el nombre del cliente');
  var payload = { nombre, telefono: tel, notas };
  if (id) {
    await api('/api/clientes/' + id, { method: 'PUT', body: JSON.stringify(payload) });
  } else {
    await api('/api/clientes', { method: 'POST', body: JSON.stringify(payload) });
  }
  cerrarModal('modal-cliente');
  await cargarClientes();
}

function editarCliente(id) {
  var c = clientesList.find(x => x.id === id);
  if (!c) return;
  document.getElementById('cliente-id').value     = c.id;
  document.getElementById('cliente-nombre').value = c.nombre;
  document.getElementById('cliente-tel').value    = c.telefono || '';
  document.getElementById('cliente-notas').value  = c.notas    || '';
  abrirModal('modal-cliente');
}

async function eliminarCliente(id) {
  if (!confirm('¿Eliminar este cliente?')) return;
  await api('/api/clientes/' + id, { method: 'DELETE' });
  await cargarClientes();
}

function nuevoCliente() {
  document.getElementById('cliente-id').value     = '';
  document.getElementById('cliente-nombre').value = '';
  document.getElementById('cliente-tel').value    = '';
  document.getElementById('cliente-notas').value  = '';
  abrirModal('modal-cliente');
}

// ── Registro rápido walk-in ──────────────────────────────────
async function registrarWalkIn() {
  var nombre = document.getElementById('walkin-nombre').value.trim();
  var tel    = document.getElementById('walkin-tel').value.trim();
  var barbId = document.getElementById('walkin-barbero').value;
  if (!nombre) return alert('Escribe el nombre del cliente');

  // Crear cliente si no existe
  var clienteId = null;
  var existente = clientesList.find(c =>
    c.nombre.toLowerCase() === nombre.toLowerCase() ||
    (tel && c.telefono === tel)
  );
  if (existente) {
    clienteId = existente.id;
  } else {
    var nuevo = await api('/api/clientes', {
      method: 'POST',
      body: JSON.stringify({ nombre, telefono: tel })
    });
    clienteId = nuevo.id;
    await cargarClientes();
  }

  // Agregar sello
  var res = await api('/api/clientes/' + clienteId + '/sellos/agregar', {
    method: 'POST',
    body: JSON.stringify({ cantidad: 1, barberoId: barbId, nota: 'Walk-in' })
  });

  var msg = `✅ Sello agregado a ${nombre}\n💈 Sellos: ${res.sellos}/${SELLOS_MAX}`;
  if (res.premioGanado) msg += '\n🎉 ¡PREMIO GANADO!';

  document.getElementById('walkin-resultado').innerHTML =
    `<div class="walkin-ok ${res.premioGanado ? 'premio' : ''}">
      ${msg.replace(/\n/g,'<br>')}
      <br><br>
      <button onclick="compartirTarjeta('${clienteId}','${tel}')">📲 Enviar tarjeta por WhatsApp</button>
    </div>`;

  // Limpiar form
  document.getElementById('walkin-nombre').value = '';
  document.getElementById('walkin-tel').value    = '';
}

// ── Sellos / Tarjeta de lealtad ──────────────────────────────
var sellosClienteActual = null;

async function abrirSellos(clienteId, nombre, telefono) {
  sellosClienteActual = { id: clienteId, nombre, telefono };
  document.getElementById('sellos-cliente-nombre').textContent = nombre;
  await refrescarSellos(clienteId);
  abrirModal('modal-sellos');
}

async function refrescarSellos(clienteId) {
  var id = clienteId || sellosClienteActual?.id;
  if (!id) return;
  var data = await api('/api/clientes/' + id + '/sellos');
  SELLOS_MAX = data.sellosParaPremio || 10;
  renderizarTarjeta(data);
}

function renderizarTarjeta(data) {
  var sellos  = data.sellos || 0;
  var premios = data.premiosGanados || 0;
  var html = '<div class="tarjeta-sellos">';
  for (var i = 0; i < SELLOS_MAX; i++) {
    html += `<div class="sello ${i < sellos ? 'activo' : ''}">
      ${i < sellos ? '💈' : '○'}
    </div>`;
  }
  html += '</div>';
  html += `<p class="sellos-contador">${sellos} / ${SELLOS_MAX} sellos</p>`;
  if (premios > 0) {
    html += `<div class="premio-banner">🎉 ${premios} premio(s) pendiente(s) de canjear</div>`;
  }
  document.getElementById('contenido-tarjeta').innerHTML = html;
  document.getElementById('btn-canjear-premio').style.display = premios > 0 ? 'block' : 'none';
}

async function agregarSello() {
  if (!sellosClienteActual) return;
  var barbId = document.getElementById('sellos-barbero').value;
  var cant   = parseInt(document.getElementById('sellos-cantidad').value) || 1;
  var res = await api('/api/clientes/' + sellosClienteActual.id + '/sellos/agregar', {
    method: 'POST',
    body: JSON.stringify({ cantidad: cant, barberoId: barbId })
  });
  if (res.premioGanado) alert('🎉 ¡' + sellosClienteActual.nombre + ' ganó un premio!');
  await refrescarSellos();
}

async function canjearPremio() {
  if (!sellosClienteActual) return;
  if (!confirm('¿Canjear 1 premio para ' + sellosClienteActual.nombre + '?')) return;
  await api('/api/clientes/' + sellosClienteActual.id + '/sellos/canjear', {
    method: 'POST', body: JSON.stringify({})
  });
  await refrescarSellos();
}

function compartirTarjeta(clienteId, telefono) {
  var id  = clienteId || sellosClienteActual?.id;
  var tel = (telefono || sellosClienteActual?.telefono || '').replace(/\D/g,'');
  var url = window.location.origin + '/tarjeta/' + id;
  var msg = encodeURIComponent('💈 Tu tarjeta de lealtad VillanosBarber:\n' + url);
  if (tel) {
    window.open('https://wa.me/' + tel + '?text=' + msg, '_blank');
  } else {
    if (navigator.clipboard) navigator.clipboard.writeText(url);
    alert('Enlace copiado: ' + url);
  }
}

// ── Agenda ───────────────────────────────────────────────────
async function cargarAgenda() {
  var fecha = document.getElementById('inp-fecha-agenda').value;
  if (!fecha) return;
  fechaAgenda = fecha;
  var url = '/api/citas?fecha=' + fecha;
  if (barberoFiltro) url += '&barberoId=' + barberoFiltro;
  citasHoy = await api(url);
  renderizarAgenda();
}

function renderizarAgenda() {
  var contenedor = document.getElementById('columnas-agenda');
  if (!contenedor) return;
  contenedor.innerHTML = '';

  var barbs = barberoFiltro
    ? barberosList.filter(b => b.id === barberoFiltro)
    : barberosList;

  if (!barbs.length) {
    contenedor.innerHTML = '<p class="sin-datos">No hay barberos registrados.</p>';
    return;
  }

  barbs.forEach(barb => {
    var citas = citasHoy.filter(c => c.barberoId === barb.id);
    var col = document.createElement('div');
    col.className = 'col-barbero';
    col.style.borderTop = '3px solid ' + (barb.color || '#3b82f6');

    var html = `<div class="col-header">
      <span class="dot-color" style="background:${barb.color||'#3b82f6'}"></span>
      ${barb.nombre}
      <button class="btn-mini" onclick="nuevaCita('${barb.id}')">+ Cita</button>
    </div>`;

    if (!citas.length) {
      html += '<p class="sin-citas">Sin citas</p>';
    } else {
      citas.sort((a,b) => a.hora > b.hora ? 1 : -1).forEach(c => {
        var estadoClass = 'estado-' + (c.estado || 'pendiente');
        html += `<div class="tarjeta-cita ${estadoClass}">
          <div class="cita-hora">${c.hora}</div>
          <div class="cita-cliente">${c.clienteNombre}</div>
          <div class="cita-servicio">${c.servicio||''}</div>
          <div class="cita-acciones">
            <button onclick="marcarLlegada('${c.id}')" title="Llegó">✅</button>
            <button onclick="editarCita('${c.id}')" title="Editar">✏️</button>
            <button onclick="eliminarCita('${c.id}')" title="Cancelar">🗑️</button>
          </div>
        </div>`;
      });
    }
    col.innerHTML = html;
    contenedor.appendChild(col);
  });
}

async function guardarCita() {
  var id            = document.getElementById('cita-id').value;
  var clienteId     = document.getElementById('cita-cliente-id').value;
  var clienteNombre = document.getElementById('cita-cliente-nombre').value.trim();
  var barberoId     = document.getElementById('cita-barbero').value;
  var hora          = document.getElementById('cita-hora').value;
  var servicio      = document.getElementById('cita-servicio').value.trim();
  var notas         = document.getElementById('cita-notas').value.trim();
  if (!hora)         return alert('Selecciona la hora');
  if (!barberoId)    return alert('Selecciona el barbero');
  if (!clienteNombre) return alert('Escribe el nombre del cliente');

  var payload = { clienteId, clienteNombre, barberoId,
    fecha: fechaAgenda, hora, servicio, notas };

  if (id) {
    await api('/api/citas/' + id, { method: 'PUT', body: JSON.stringify(payload) });
  } else {
    await api('/api/citas', { method: 'POST', body: JSON.stringify(payload) });
  }
  cerrarModal('modal-cita');
  await cargarAgenda();
}

function nuevaCita(barberoId) {
  document.getElementById('cita-id').value             = '';
  document.getElementById('cita-cliente-id').value     = '';
  document.getElementById('cita-cliente-nombre').value = '';
  document.getElementById('cita-barbero').value        = barberoId || '';
  document.getElementById('cita-hora').value           = '';
  document.getElementById('cita-servicio').value       = '';
  document.getElementById('cita-notas').value          = '';
  document.getElementById('modal-cita-titulo').textContent = 'Nueva cita';
  abrirModal('modal-cita');
}

function editarCita(id) {
  var c = citasHoy.find(x => x.id === id);
  if (!c) return;
  document.getElementById('cita-id').value             = c.id;
  document.getElementById('cita-cliente-id').value     = c.clienteId || '';
  document.getElementById('cita-cliente-nombre').value = c.clienteNombre;
  document.getElementById('cita-barbero').value        = c.barberoId || '';
  document.getElementById('cita-hora').value           = c.hora;
  document.getElementById('cita-servicio').value       = c.servicio || '';
  document.getElementById('cita-notas').value          = c.notas || '';
  document.getElementById('modal-cita-titulo').textContent = 'Editar cita';
  abrirModal('modal-cita');
}

async function eliminarCita(id) {
  if (!confirm('¿Cancelar esta cita?')) return;
  await api('/api/citas/' + id, { method: 'DELETE' });
  await cargarAgenda();
}

async function marcarLlegada(id) {
  var cita = citasHoy.find(x => x.id === id);
  var nombre = cita ? cita.clienteNombre : 'el cliente';
  var res = await api('/api/citas/' + id + '/llegada', { method: 'POST', body: '{}' });
  var msg = '✅ ' + nombre + ' marcado como atendido.';
  if (res.sellosInfo) {
    msg += '\n💈 Sellos: ' + res.sellosInfo.sellos + '/' + SELLOS_MAX;
    if (res.sellosInfo.premioGanado) msg += '\n🎉 ¡PREMIO GANADO!';
  }
  alert(msg);
  await cargarAgenda();
}

// Autocompletar cliente en modal-cita
function buscarClienteEnCita() {
  var q = document.getElementById('cita-cliente-nombre').value.trim();
  var sugs = document.getElementById('sugerencias-cita');
  sugs.innerHTML = '';
  if (q.length < 2) return;
  var matches = clientesList.filter(c =>
    c.nombre.toLowerCase().includes(q.toLowerCase()) ||
    (c.telefono && c.telefono.includes(q))
  ).slice(0, 5);
  matches.forEach(c => {
    var div = document.createElement('div');
    div.className = 'sugerencia-item';
    div.textContent = c.nombre + (c.telefono ? ' — ' + c.telefono : '');
    div.onclick = function() {
      document.getElementById('cita-cliente-nombre').value = c.nombre;
      document.getElementById('cita-cliente-id').value     = c.id;
      sugs.innerHTML = '';
    };
    sugs.appendChild(div);
  });
}

// ── Modales ──────────────────────────────────────────────────
function abrirModal(id) {
  var m = document.getElementById(id);
  if (m) { m.classList.remove('oculto'); m.classList.add('modal-abierto'); }
}

function cerrarModal(id) {
  var m = document.getElementById(id);
  if (m) { m.classList.add('oculto'); m.classList.remove('modal-abierto'); }
}

// ── Búsqueda de clientes ─────────────────────────────────────
var busquedaTimeout;
function buscarCliente() {
  clearTimeout(busquedaTimeout);
  var q = document.getElementById('inp-buscar-cliente').value;
  busquedaTimeout = setTimeout(() => cargarClientes(q), 300);
}

// ── Cambiar fecha agenda ─────────────────────────────────────
function cambiarFecha(dias) {
  var d = new Date(fechaAgenda + 'T12:00:00');
  d.setDate(d.getDate() + dias);
  fechaAgenda = d.toISOString().slice(0,10);
  document.getElementById('inp-fecha-agenda').value = fechaAgenda;
  cargarAgenda();
}

// ── DOMContentLoaded ─────────────────────────────────────────
document.addEventListener('DOMContentLoaded', async function() {
  // Nombre del negocio en login
  try {
    var data = await fetch(BASE_URL + '/api/nombre-negocio').then(r => r.json());
    var el = document.getElementById('login-nombre-negocio');
    if (el) el.textContent = data.negocioNombre || 'VillanosBarber';
  } catch(e) {}

  // Verificar sesión guardada
  cargarSesion();
  if (sesionUsuario) {
    await iniciarApp();
  } else {
    mostrarPantalla('login');
  }

  // Enter en login
  document.getElementById('inp-password')?.addEventListener('keydown', e => {
    if (e.key === 'Enter') hacerLogin();
  });

  // Cambio de fecha agenda
  document.getElementById('inp-fecha-agenda')?.addEventListener('change', cargarAgenda);

  // Filtro barbero agenda
  document.getElementById('sel-barbero-agenda')?.addEventListener('change', e => {
    barberoFiltro = e.target.value;
    cargarAgenda();
  });
});
