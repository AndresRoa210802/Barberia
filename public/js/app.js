// ── Configuración ────────────────────────────
const BASE_URL = 'https://clinicapsicologia-340v.onrender.com';

// ── Estado global ────────────────────────────
var dentistas = [];
var pacientes = [];
var citas = [];
var usuarios = [];
var seccionActual = 'agenda';
var historialPacienteId = null;

// ── Sesión con rol ────────────────────────────
var sesionUsuario = null; // { rol: 'admin'|'dentista', dentistaId, nombre }
 
function guardarSesionRol(datos) {
  try { localStorage.setItem(SESION_KEY, JSON.stringify(datos)); } catch(e) {}
  sesionUsuario = datos;
}

function cargarSesionRol() {
  try {
    var raw = localStorage.getItem(SESION_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch(e) { return null; }
}

function esAdmin() { return sesionUsuario && sesionUsuario.rol === 'admin'; }
function esDentista() { return sesionUsuario && sesionUsuario.rol === 'dentista'; }

// ════════════════════════════════════════════
// LOGIN / SESIÓN
// ════════════════════════════════════════════
var SESION_KEY = 'clinica_sesion';

function sesionActiva() {
  try { return !!localStorage.getItem(SESION_KEY); } catch(e) { return false; }
}

function borrarSesion() {
  try { localStorage.removeItem(SESION_KEY); } catch(e) {}
  sesionUsuario = null;
}

async function hacerLogin() {
  var usuario = document.getElementById('loginUsuario').value.trim();
  var password = document.getElementById('loginPassword').value;
  var errEl = document.getElementById('loginError');
  errEl.classList.add('oculto');

  if (!usuario || !password) {
    errEl.textContent = 'Ingresa usuario y contraseña';
    errEl.classList.remove('oculto');
    return;
  }

  try {
    // 1. Intentar login en colección de usuarios
    var listaUsuarios = [];
    try { listaUsuarios = await api('/api/usuarios'); } catch(e) { listaUsuarios = []; }

    var i, u;
    for (i = 0; i < listaUsuarios.length; i++) {
      u = listaUsuarios[i];
      if (!u.activo) continue; // usuarios desactivados no pueden entrar
      if (u.loginUsuario === usuario && u.loginPassword === password) {
        guardarSesionRol({ rol: u.rol, dentistaId: u.dentistaId || null, nombre: u.nombre });
        entrarAApp();
        return;
      }
    }

    // 2. Fallback: admin legacy en config (para no perder acceso si no hay usuarios)
    var cfg = await api('/api/config');
    var userAdmin = (cfg && cfg.loginUsuario) ? cfg.loginUsuario : 'admin';
    var passAdmin = (cfg && cfg.loginPassword) ? cfg.loginPassword : '1234';
    if (usuario === userAdmin && password === passAdmin) {
      guardarSesionRol({ rol: 'admin', nombre: 'Administrador' });
      entrarAApp();
      return;
    }

    // 3. Fallback: dentistas con login propio (retrocompatibilidad)
    var listaDentistas = await api('/api/dentistas');
    var d;
    for (i = 0; i < listaDentistas.length; i++) {
      d = listaDentistas[i];
      if (d.loginUsuario && d.loginPassword &&
          usuario === d.loginUsuario && password === d.loginPassword) {
        guardarSesionRol({ rol: 'dentista', dentistaId: d.id, nombre: d.nombre });
        entrarAApp();
        return;
      }
    }

    // 4. Credenciales incorrectas
    errEl.textContent = 'Usuario o contraseña incorrectos';
    errEl.classList.remove('oculto');
    document.getElementById('loginPassword').value = '';

  } catch(e) {
    errEl.textContent = 'Error de conexión. Verifica tu internet.';
    errEl.classList.remove('oculto');
  }
}

async function entrarAApp() {
  document.getElementById('pantallaLogin').classList.add('oculto');
  document.getElementById('appPrincipal').classList.remove('oculto');
  await cargarDatos();
  aplicarRestriccionesRol();
  mostrarSeccion('agenda');
}

function aplicarRestriccionesRol() {
  var esAdm = esAdmin();
  var seccAdminOnly = ['pacientes','dentistas','resumen','usuarios','config'];
  var i, btn;

  if (!esAdm) {
    // Dentista: ocultar todo menos agenda
    for (i = 0; i < seccAdminOnly.length; i++) {
      var btns = document.querySelectorAll('[data-sec="' + seccAdminOnly[i] + '"]');
      for (var j = 0; j < btns.length; j++) btns[j].style.display = 'none';
    }
    // Mostrar nombre del dentista en header
    var span = document.getElementById('clinicaNombre');
    if (span && sesionUsuario) span.textContent += ' — ' + sesionUsuario.nombre;
  } else {
    // Admin: todo visible
    for (i = 0; i < seccAdminOnly.length; i++) {
      var btnsA = document.querySelectorAll('[data-sec="' + seccAdminOnly[i] + '"]');
      for (var k = 0; k < btnsA.length; k++) btnsA[k].style.display = '';
    }
  }
}

function cerrarSesion() {
  if (!confirm('¿Cerrar sesión?')) return;
  borrarSesion();
  document.getElementById('appPrincipal').classList.add('oculto');
  document.getElementById('loginUsuario').value = '';
  document.getElementById('loginPassword').value = '';
  document.getElementById('loginError').classList.add('oculto');
  document.getElementById('pantallaLogin').classList.remove('oculto');
  document.getElementById('splash').classList.add('oculto');
  document.getElementById('formLogin').classList.remove('oculto');
  // Restaurar nav por si el dentista cerró sesión
  var btns = document.querySelectorAll('[data-sec]');
  for (var i = 0; i < btns.length; i++) btns[i].style.display = '';
}

// Enter en campo de password dispara login
document.addEventListener('DOMContentLoaded', function() {
  var inp = document.getElementById('loginPassword');
  if (inp) inp.addEventListener('keydown', function(e) { if (e.key === 'Enter') hacerLogin(); });
  var inp2 = document.getElementById('loginUsuario');
  if (inp2) inp2.addEventListener('keydown', function(e) { if (e.key === 'Enter') inp.focus(); });
});

// ── Arranque ─────────────────────────────────
document.addEventListener('DOMContentLoaded', async function() {
  // Cargar nombre de clínica en la pantalla de login
  try {
    var cfg = await api('/api/config');
    if (cfg && cfg.clinicaNombre) {
      var el = document.getElementById('loginClinicaNombre');
      if (el) el.textContent = cfg.clinicaNombre;
    }
  } catch(e) {}

  // Mostrar splash 2 segundos, luego login (o directo a app si hay sesión)
  if (sesionActiva()) {
    // Sesión guardada: restaurar rol y entrar
    sesionUsuario = cargarSesionRol();
    setTimeout(async function() {
      document.getElementById('splash').classList.add('oculto');
      document.getElementById('pantallaLogin').classList.add('oculto');
      document.getElementById('appPrincipal').classList.remove('oculto');
      await cargarDatos();
      aplicarRestriccionesRol();
      mostrarSeccion('agenda');
    }, 1500);
  } else {
    // Sin sesión: splash y luego formulario de login
    setTimeout(function() {
      document.getElementById('splash').classList.add('oculto');
      document.getElementById('formLogin').classList.remove('oculto');
    }, 2000);
  }
});

async function cargarDatos() {
  try {
    [dentistas, pacientes, citas] = await Promise.all([
      api('/api/dentistas'),
      api('/api/pacientes'),
      api('/api/citas')
    ]);
    // Cargar usuarios solo si es admin (puede fallar si el endpoint no existe aún)
    if (esAdmin()) {
      try { usuarios = await api('/api/usuarios'); } catch(e) { usuarios = []; }
    }
    const cfg = await api('/api/config');
    if (cfg && cfg.clinicaNombre) document.getElementById('clinicaNombre').textContent = cfg.clinicaNombre;
    poblarSelectDentistas();
  } catch(e) {
    mostrarToast('Error al conectar con el servidor', true);
    console.error('Error cargarDatos:', e);
  }
}

// ── API helper ───────────────────────────────
async function api(url, opts) {
  if (!opts) opts = {};
  var headers = { 'Content-Type': 'application/json' };
  if (opts.headers) {
    var k;
    for (k in opts.headers) headers[k] = opts.headers[k];
  }
  opts.headers = headers;
  var r = await fetch(BASE_URL + url, opts);
  if (!r.ok) throw new Error(await r.text());
  return r.json();
}

// ── Secciones ────────────────────────────────
function mostrarSeccion(sec) {
  seccionActual = sec;
  var secciones = document.querySelectorAll('.seccion');
  var i;
  for (i = 0; i < secciones.length; i++) secciones[i].classList.add('oculto');
  document.getElementById('sec-' + sec).classList.remove('oculto');
  var btns = document.querySelectorAll('[data-sec]');
  for (i = 0; i < btns.length; i++) {
    btns[i].classList.toggle('activo', btns[i].dataset.sec === sec);
  }
  if (sec === 'agenda') { renderCalendario(); renderCitas(); }
  if (sec === 'pacientes') renderPacientes();
  if (sec === 'dentistas') renderDentistas();
  if (sec === 'resumen') renderResumen();
  if (sec === 'usuarios') renderUsuarios();
  if (sec === 'config') cargarConfig();
}

// ════════════════════════════════════════════
// CALENDARIO
// ════════════════════════════════════════════
var calMes = new Date().getMonth();
var calAnio = new Date().getFullYear();
var CITAS_LLENO = 4; // ¿cuántas citas = día "lleno"?

function renderCalendario() {
  var hoy = new Date();
  var primerDia = new Date(calAnio, calMes, 1);
  var diasEnMes = new Date(calAnio, calMes + 1, 0).getDate();
  var nombresMes = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];
  var diasSem = ['Dom','Lun','Mar','Mié','Jue','Vie','Sáb'];

  document.getElementById('calTitulo').textContent = nombresMes[calMes] + ' ' + calAnio;

  // Contar citas por día — usamos el texto de la fecha para evitar
  // el desfase de zona horaria (UTC vs México UTC-6)
  var mesStr0 = (calMes + 1 < 10 ? '0' : '') + (calMes + 1);
  var prefijo = calAnio + '-' + mesStr0 + '-'; // ej. "2026-11-"
  var citasPorDia = {};
  var i;
  for (i = 0; i < citas.length; i++) {
    var c = citas[i];
    if (!c.fecha || c.estado === 'cancelada') continue;
    // Si es dentista solo cuenta sus citas
    if (esDentista() && c.dentistaId !== sesionUsuario.dentistaId) continue;
    // c.fecha viene como "2026-11-12T..." — tomamos solo los primeros 10 chars
    var fechaTexto = c.fecha.substring(0, 10); // "2026-11-12"
    if (fechaTexto.indexOf(prefijo) !== 0) continue;
    var dia = parseInt(fechaTexto.substring(8, 10), 10);
    citasPorDia[dia] = (citasPorDia[dia] || 0) + 1;
  }

  var html = '';
  // Encabezado días semana
  for (i = 0; i < 7; i++) html += '<div class="cal-dia-hdr">' + diasSem[i] + '</div>';

  // Espacios vacíos antes del primer día
  var inicioSem = primerDia.getDay(); // 0=Dom
  for (i = 0; i < inicioSem; i++) html += '<div class="cal-dia cal-vacio"></div>';

  // Días del mes
  var filtroActual = document.getElementById('filtroFecha').value;
  for (i = 1; i <= diasEnMes; i++) {
    var num = citasPorDia[i] || 0;
    var cls = 'cal-dia';
    if (num >= CITAS_LLENO) cls += ' cal-lleno';
    else if (num > 0) cls += ' cal-ocupado';
    else cls += ' cal-libre';

    // Marcar hoy
    var esHoy = (hoy.getDate() === i && hoy.getMonth() === calMes && hoy.getFullYear() === calAnio);
    if (esHoy) cls += ' cal-hoy';

    // Marcar día seleccionado
    var mesStr = (calMes + 1 < 10 ? '0' : '') + (calMes + 1);
    var diaStr = (i < 10 ? '0' : '') + i;
    var fechaStr = calAnio + '-' + mesStr + '-' + diaStr;
    if (filtroActual === fechaStr) cls += ' cal-seleccionado';

    var tooltip = num === 0 ? 'Libre' : (num === 1 ? '1 cita' : num + ' citas');
    if (num >= CITAS_LLENO) tooltip += ' — Lleno';

    html += '<div class="' + cls + '" onclick="selDia(\'' + fechaStr + '\')" title="' + tooltip + '">';
    html += '<span class="cal-num">' + i + '</span>';
    if (num > 0) html += '<span class="cal-punto">' + num + '</span>';
    html += '</div>';
  }

  document.getElementById('calGrid').innerHTML = html;
}

function selDia(fecha) {
  document.getElementById('filtroFecha').value = fecha;
  renderCitas();
  renderCalendario();
}

function limpiarFiltroFecha() {
  document.getElementById('filtroFecha').value = '';
  renderCitas();
  renderCalendario();
}

function cambiarMes(delta) {
  calMes += delta;
  if (calMes > 11) { calMes = 0; calAnio++; }
  if (calMes < 0) { calMes = 11; calAnio--; }
  renderCalendario();
}

// ════════════════════════════════════════════
// AGENDA
// ════════════════════════════════════════════
function renderCitas() {
  var filtroFecha = document.getElementById('filtroFecha').value;
  var filtroDentista = document.getElementById('filtroDentista').value;
  var lista = citas.slice().sort(function(a, b) { return new Date(a.fecha) - new Date(b.fecha); });
  if (filtroFecha) lista = lista.filter(function(c) { return c.fecha && c.fecha.indexOf(filtroFecha) === 0; });
  if (filtroDentista) lista = lista.filter(function(c) { return c.dentistaId === filtroDentista; });
  // Si es dentista, solo sus citas
  if (esDentista()) lista = lista.filter(function(c) { return c.dentistaId === sesionUsuario.dentistaId; });

  var el = document.getElementById('listaCitas');
  if (!lista.length) {
    el.innerHTML = '<p style="color:var(--gris);text-align:center;padding:30px">No hay citas para los filtros aplicados.</p>';
    return;
  }

  var html = '';
  var i;
  for (i = 0; i < lista.length; i++) {
    var c = lista[i];
    var p = null, d = null, j;
    for (j = 0; j < pacientes.length; j++) if (pacientes[j].id === c.pacienteId) { p = pacientes[j]; break; }
    for (j = 0; j < dentistas.length; j++) if (dentistas[j].id === c.dentistaId) { d = dentistas[j]; break; }
    var fecha = '';
    try { fecha = new Date(c.fecha).toLocaleString('es-MX', { weekday:'short', day:'2-digit', month:'short', hour:'2-digit', minute:'2-digit' }); } catch(e) { fecha = c.fecha || ''; }
    var estado = c.estado || 'activa';
    var bdg = estado === 'cancelada' ? 'badge-rojo' : 'badge-verde';
    html += '<div class="card">';
    html += '<div class="card-titulo">' + fecha + ' — ' + (p ? p.nombre : 'Paciente') + '</div>';
    html += '<div class="card-sub">Dr. ' + (d ? d.nombre : '—') + ' · ' + (c.motivo || 'Consulta') + ' <span class="badge ' + bdg + '">' + estado + '</span></div>';
    if (c.notas) html += '<div style="font-size:.82rem;color:var(--gris);margin-bottom:6px">' + c.notas + '</div>';
    html += '<div class="card-acciones">';
    html += '<button class="btn-llegada" onclick="confirmarLlegada(\'' + c.id + '\')">✅ Llegó</button>';
    html += '<button class="btn-avisar" onclick="avisarPaciente(\'' + c.id + '\')">📱 Avisar</button>';
    html += '<button class="btn-editar" onclick="editarCita(\'' + c.id + '\')">✏️ Editar</button>';
    html += '<button class="btn-borrar" onclick="borrarCita(\'' + c.id + '\')">🗑️</button>';
    html += '</div></div>';
  }
  el.innerHTML = html;
}

function poblarSelectDentistas() {
  var selFiltro = document.getElementById('filtroDentista');
  var html = '<option value="">Todos los dentistas</option>';
  var i;
  for (i = 0; i < dentistas.length; i++) {
    html += '<option value="' + dentistas[i].id + '">' + dentistas[i].nombre + '</option>';
  }
  selFiltro.innerHTML = html;
}

async function confirmarLlegada(citaId) {
  try {
    await api('/api/notificar/' + citaId, { method: 'POST', body: JSON.stringify({ tipo: 'llegada' }) });
    mostrarToast('✅ Notificación de llegada enviada');
  } catch(e) { mostrarToast('Error al notificar', true); }
}

async function avisarPaciente(citaId) {
  try {
    var data = await api('/api/wa-link/' + citaId);
    document.getElementById('waMsg').textContent = 'Enviar recordatorio a ' + data.nombre;
    document.getElementById('waLink').href = data.link;
    abrirModal('modalWA');
  } catch(e) { mostrarToast('Error al obtener link WA', true); }
}

async function borrarCita(id) {
  if (!confirm('¿Eliminar esta cita?')) return;
  await api('/api/citas/' + id, { method: 'DELETE' });
  citas = await api('/api/citas');
  renderCitas();
}

// ════════════════════════════════════════════
// MODAL CITA
// ════════════════════════════════════════════
function abrirModalCita() {
  document.getElementById('citaId').value = '';
  document.getElementById('modalCitaTitulo').textContent = 'Nueva cita';
  document.getElementById('citaFecha').value = '';
  document.getElementById('citaMotivo').value = '';
  document.getElementById('citaNotas').value = '';
  poblarSelectsModal('', '');
  abrirModal('modalCita');
}

function editarCita(id) {
  var c = null, i;
  for (i = 0; i < citas.length; i++) if (citas[i].id === id) { c = citas[i]; break; }
  if (!c) return;
  document.getElementById('citaId').value = id;
  document.getElementById('modalCitaTitulo').textContent = 'Editar cita';
  var d = new Date(c.fecha);
  var local = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0,16);
  document.getElementById('citaFecha').value = local;
  document.getElementById('citaMotivo').value = c.motivo || '';
  document.getElementById('citaNotas').value = c.notas || '';
  poblarSelectsModal(c.pacienteId, c.dentistaId);
  abrirModal('modalCita');
}

function poblarSelectsModal(pacienteId, dentistaId) {
  if (!pacienteId) pacienteId = '';
  if (!dentistaId) dentistaId = '';
  var i, html;
  html = '<option value="">— Seleccionar —</option>';
  for (i = 0; i < pacientes.length; i++) {
    html += '<option value="' + pacientes[i].id + '"' + (pacientes[i].id === pacienteId ? ' selected' : '') + '>' + pacientes[i].nombre + '</option>';
  }
  document.getElementById('citaPaciente').innerHTML = html;
  html = '<option value="">— Seleccionar —</option>';
  for (i = 0; i < dentistas.length; i++) {
    html += '<option value="' + dentistas[i].id + '"' + (dentistas[i].id === dentistaId ? ' selected' : '') + '>' + dentistas[i].nombre + '</option>';
  }
  document.getElementById('citaDentista').innerHTML = html;
}

async function guardarCita() {
  var id = document.getElementById('citaId').value;
  var fechaSeleccionada = document.getElementById('citaFecha').value;
  if (!document.getElementById('citaPaciente').value || !document.getElementById('citaDentista').value || !fechaSeleccionada) {
    mostrarToast('Completa paciente, dentista y fecha', true);
    return;
  }
  var fechaLocal = new Date(fechaSeleccionada);
  if (isNaN(fechaLocal.getTime())) {
    mostrarToast('La fecha de la cita no es válida', true);
    return;
  }
  var body = {
    pacienteId: document.getElementById('citaPaciente').value,
    dentistaId: document.getElementById('citaDentista').value,
    fecha: fechaLocal.toISOString(),
    motivo: document.getElementById('citaMotivo').value,
    notas: document.getElementById('citaNotas').value,
    estado: 'activa'
  };
  try {
    if (id) {
      await api('/api/citas/' + id, { method: 'PUT', body: JSON.stringify(body) });
    } else {
      await api('/api/citas', { method: 'POST', body: JSON.stringify(body) });
    }
    citas = await api('/api/citas');
    cerrarModal('modalCita');
    renderCitas();
    mostrarToast('Cita guardada');
  } catch(e) {
    console.error('Error al guardar la cita:', e);
    mostrarToast('No se pudo guardar la cita', true);
  }
}

// ════════════════════════════════════════════
// PACIENTES
// ════════════════════════════════════════════
function renderPacientes() {
  var q = (document.getElementById('buscarPaciente').value || '').toLowerCase();
  var lista = pacientes.filter(function(p) { return p.nombre.toLowerCase().indexOf(q) !== -1; });
  var el = document.getElementById('listaPacientes');
  if (!lista.length) {
    el.innerHTML = '<p style="color:var(--gris);text-align:center;padding:30px">Sin resultados.</p>';
    return;
  }
  var html = '', i;
  for (i = 0; i < lista.length; i++) {
    var p = lista[i];
    var citasPac = 0, j;
    for (j = 0; j < citas.length; j++) if (citas[j].pacienteId === p.id) citasPac++;
    html += '<div class="card">';
    html += '<div class="card-titulo">' + p.nombre + '</div>';
    html += '<div class="card-sub">📞 ' + (p.telefono || '—') + ' · 📧 ' + (p.email || '—') + ' · ' + citasPac + ' cita(s)</div>';
    html += '<div class="card-acciones">';
    html += '<button class="btn-historial" onclick="abrirHistorial(\'' + p.id + '\')">📋 Historial clínico</button>';
    html += '<button class="btn-editar" onclick="editarPaciente(\'' + p.id + '\')">✏️ Editar</button>';
    html += '<button class="btn-borrar" onclick="borrarPaciente(\'' + p.id + '\')">🗑️</button>';
    html += '</div></div>';
  }
  el.innerHTML = html;
}

function abrirModalPaciente() {
  document.getElementById('pacienteId').value = '';
  document.getElementById('modalPacienteTitulo').textContent = 'Nuevo paciente';
  var ids = ['pacienteNombre','pacienteTelefono','pacienteEmail','pacienteFechaNac','pacienteDireccion','pacienteNotas'];
  var i;
  for (i = 0; i < ids.length; i++) document.getElementById(ids[i]).value = '';
  abrirModal('modalPaciente');
}

function editarPaciente(id) {
  var p = null, i;
  for (i = 0; i < pacientes.length; i++) if (pacientes[i].id === id) { p = pacientes[i]; break; }
  if (!p) return;
  document.getElementById('pacienteId').value = id;
  document.getElementById('modalPacienteTitulo').textContent = 'Editar paciente';
  document.getElementById('pacienteNombre').value = p.nombre || '';
  document.getElementById('pacienteTelefono').value = p.telefono || '';
  document.getElementById('pacienteEmail').value = p.email || '';
  document.getElementById('pacienteFechaNac').value = p.fechaNacimiento || '';
  document.getElementById('pacienteDireccion').value = p.direccion || '';
  document.getElementById('pacienteNotas').value = p.notas || '';
  abrirModal('modalPaciente');
}

async function guardarPaciente() {
  var id = document.getElementById('pacienteId').value;
  var body = {
    nombre: document.getElementById('pacienteNombre').value.trim(),
    telefono: document.getElementById('pacienteTelefono').value.trim(),
    email: document.getElementById('pacienteEmail').value.trim(),
    fechaNacimiento: document.getElementById('pacienteFechaNac').value,
    direccion: document.getElementById('pacienteDireccion').value.trim(),
    notas: document.getElementById('pacienteNotas').value.trim()
  };
  if (!body.nombre) { mostrarToast('El nombre es obligatorio', true); return; }
  if (id) {
    await api('/api/pacientes/' + id, { method: 'PUT', body: JSON.stringify(body) });
  } else {
    await api('/api/pacientes', { method: 'POST', body: JSON.stringify(body) });
  }
  pacientes = await api('/api/pacientes');
  cerrarModal('modalPaciente');
  renderPacientes();
  mostrarToast('Paciente guardado');
}

async function borrarPaciente(id) {
  if (!confirm('¿Eliminar paciente y todo su historial?')) return;
  await api('/api/pacientes/' + id, { method: 'DELETE' });
  pacientes = await api('/api/pacientes');
  renderPacientes();
  mostrarToast('Paciente eliminado');
}

// ════════════════════════════════════════════
// HISTORIAL CLÍNICO
// ════════════════════════════════════════════
async function abrirHistorial(pacienteId) {
  historialPacienteId = pacienteId;
  var p = null, i;
  for (i = 0; i < pacientes.length; i++) if (pacientes[i].id === pacienteId) { p = pacientes[i]; break; }
  if (!p) return;

  document.getElementById('histNombre').textContent = p.nombre;
  document.getElementById('histTel').textContent = p.telefono || '—';
  document.getElementById('histEmail').textContent = p.email || '—';
  document.getElementById('histFechaNac').textContent = p.fechaNacimiento || '—';
  document.getElementById('histDir').textContent = p.direccion || '—';
  document.getElementById('histNotas').textContent = p.notas || '—';

  var bal = await api('/api/pacientes/' + pacienteId + '/balance');
  document.getElementById('balTotal').textContent = '$' + (bal.totalCosto || 0).toFixed(2);
  document.getElementById('balPagado').textContent = '$' + (bal.totalPagado || 0).toFixed(2);
  document.getElementById('balSaldo').textContent = '$' + (bal.saldo || 0).toFixed(2);

  cambiarTab('datos');
  abrirModal('modalHistorial');
}

async function cambiarTab(tab) {
  var tabs = document.querySelectorAll('.tab');
  var tabNames = ['datos','tratamientos','radiografias'];
  var i;
  for (i = 0; i < tabs.length; i++) {
    tabs[i].classList.toggle('activo', tabNames[i] === tab);
  }
  document.getElementById('tabDatos').classList.toggle('oculto', tab !== 'datos');
  document.getElementById('tabTratamientos').classList.toggle('oculto', tab !== 'tratamientos');
  document.getElementById('tabRadiografias').classList.toggle('oculto', tab !== 'radiografias');

  if (tab === 'tratamientos') await cargarTratamientos();
  if (tab === 'radiografias') await cargarRadiografias();
}

// ── Tratamientos ─────────────────────────────
async function cargarTratamientos() {
  var lista = await api('/api/pacientes/' + historialPacienteId + '/tratamientos');
  cancelarFormTratamiento();
  var el = document.getElementById('listaTratamientos');
  if (!lista.length) {
    el.innerHTML = '<p style="color:var(--gris);font-size:.88rem;text-align:center;padding:14px">Sin tratamientos registrados.</p>';
    return;
  }
  var html = '', i;
  for (i = 0; i < lista.length; i++) {
    var t = lista[i];
    var saldo = (t.costo || 0) - (t.pagado || 0);
    var estadoBdg = t.estado === 'terminado' ? 'badge-verde' : t.estado === 'en_proceso' ? 'badge-azul' : 'badge-gris';
    var estadoLabel = (t.estado || '').replace('_', ' ');
    html += '<div class="trat-card">';
    html += '<div style="display:flex;justify-content:space-between;align-items:flex-start">';
    html += '<div class="trat-nombre">' + t.nombre + '</div>';
    html += '<span class="badge ' + estadoBdg + '">' + estadoLabel + '</span>';
    html += '</div>';
    if (t.descripcion) html += '<div class="trat-meta">' + t.descripcion + '</div>';
    html += '<div class="trat-meta">📅 ' + (t.fecha || '') + '</div>';
    html += '<div class="trat-balance">';
    html += '<span>💰 Costo: <strong>$' + (t.costo || 0).toFixed(2) + '</strong></span>';
    html += '<span>✅ Pagado: <strong class="verde">$' + (t.pagado || 0).toFixed(2) + '</strong></span>';
    html += '<span>⏳ Saldo: <strong class="' + (saldo > 0 ? 'rojo' : 'verde') + '">$' + saldo.toFixed(2) + '</strong></span>';
    html += '</div>';
    if (t.notas) html += '<div class="trat-notas">' + t.notas + '</div>';
    // Serializar sin JSON.stringify para evitar problemas con comillas en innerHTML
    html += '<div class="trat-acciones">';
    html += '<button class="btn-editar btn-sm" onclick="editarTratamientoId(\'' + t.id + '\')">✏️ Editar</button>';
    html += '<button class="btn-borrar btn-sm" onclick="borrarTratamiento(\'' + t.id + '\')">🗑️</button>';
    html += '</div></div>';
  }
  el.innerHTML = html;
  // Guardar referencia local para edición
  window._tratamientosCache = lista;
}

function abrirFormTratamiento() {
  document.getElementById('tratId').value = '';
  document.getElementById('tratNombre').value = '';
  document.getElementById('tratDesc').value = '';
  document.getElementById('tratFecha').value = new Date().toISOString().split('T')[0];
  document.getElementById('tratCosto').value = '';
  document.getElementById('tratPagado').value = '0';
  document.getElementById('tratEstado').value = 'pendiente';
  document.getElementById('tratNotas').value = '';
  document.getElementById('formTratamiento').classList.remove('oculto');
}

function editarTratamientoId(id) {
  var lista = window._tratamientosCache || [];
  var t = null, i;
  for (i = 0; i < lista.length; i++) if (lista[i].id === id) { t = lista[i]; break; }
  if (!t) return;
  document.getElementById('tratId').value = t.id;
  document.getElementById('tratNombre').value = t.nombre || '';
  document.getElementById('tratDesc').value = t.descripcion || '';
  document.getElementById('tratFecha').value = t.fecha || '';
  document.getElementById('tratCosto').value = t.costo || '';
  document.getElementById('tratPagado').value = t.pagado || '';
  document.getElementById('tratEstado').value = t.estado || 'pendiente';
  document.getElementById('tratNotas').value = t.notas || '';
  document.getElementById('formTratamiento').classList.remove('oculto');
}

function cancelarFormTratamiento() {
  document.getElementById('formTratamiento').classList.add('oculto');
}

async function guardarTratamiento() {
  var id = document.getElementById('tratId').value;
  var body = {
    nombre: document.getElementById('tratNombre').value.trim(),
    descripcion: document.getElementById('tratDesc').value.trim(),
    fecha: document.getElementById('tratFecha').value,
    costo: document.getElementById('tratCosto').value,
    pagado: document.getElementById('tratPagado').value,
    estado: document.getElementById('tratEstado').value,
    notas: document.getElementById('tratNotas').value.trim()
  };
  if (!body.nombre) { mostrarToast('El nombre es obligatorio', true); return; }
  if (id) {
    await api('/api/tratamientos/' + id, { method: 'PUT', body: JSON.stringify(body) });
  } else {
    await api('/api/pacientes/' + historialPacienteId + '/tratamientos', { method: 'POST', body: JSON.stringify(body) });
  }
  var bal = await api('/api/pacientes/' + historialPacienteId + '/balance');
  document.getElementById('balTotal').textContent = '$' + (bal.totalCosto || 0).toFixed(2);
  document.getElementById('balPagado').textContent = '$' + (bal.totalPagado || 0).toFixed(2);
  document.getElementById('balSaldo').textContent = '$' + (bal.saldo || 0).toFixed(2);
  await cargarTratamientos();
  mostrarToast('Tratamiento guardado');
}

async function borrarTratamiento(id) {
  if (!confirm('¿Eliminar este tratamiento?')) return;
  await api('/api/tratamientos/' + id, { method: 'DELETE' });
  var bal = await api('/api/pacientes/' + historialPacienteId + '/balance');
  document.getElementById('balTotal').textContent = '$' + (bal.totalCosto || 0).toFixed(2);
  document.getElementById('balPagado').textContent = '$' + (bal.totalPagado || 0).toFixed(2);
  document.getElementById('balSaldo').textContent = '$' + (bal.saldo || 0).toFixed(2);
  await cargarTratamientos();
  mostrarToast('Tratamiento eliminado');
}

// ── Radiografías ─────────────────────────────
async function cargarRadiografias() {
  var lista = await api('/api/pacientes/' + historialPacienteId + '/radiografias');
  var el = document.getElementById('listaRadiografias');
  if (!lista.length) {
    el.innerHTML = '<p style="color:var(--gris);font-size:.88rem;text-align:center;padding:14px">Sin imágenes cargadas.</p>';
    return;
  }
  var html = '', i;
  for (i = 0; i < lista.length; i++) {
    var r = lista[i];
    var esPDF = r.mimeType === 'application/pdf';
    var imgUrl = BASE_URL + '/api/radiografias/' + r.id;
    var thumb = esPDF
      ? '<div class="rx-thumb-pdf" onclick="window.open(\'' + imgUrl + '\',\'_blank\')">📄</div>'
      : '<img class="rx-thumb" src="' + imgUrl + '" alt="' + r.nombre + '" onclick="window.open(\'' + imgUrl + '\',\'_blank\')"/>';
    html += '<div class="rx-card">' + thumb;
    html += '<div class="rx-info">';
    html += '<div class="rx-nombre" title="' + r.nombre + '">' + r.nombre + '</div>';
    if (r.notas) html += '<div class="rx-notas">' + r.notas + '</div>';
    html += '</div>';
    html += '<button class="rx-del" onclick="borrarRadiografia(\'' + r.id + '\')">🗑️ Eliminar</button>';
    html += '</div>';
  }
  el.innerHTML = html;
}

async function subirRadiografia() {
  var input = document.getElementById('archivoRx');
  var file = input.files[0];
  if (!file) return;
  var fd = new FormData();
  fd.append('archivo', file);
  fd.append('nombre', document.getElementById('rxNombre').value || file.name);
  fd.append('notas', document.getElementById('rxNotas').value);
  try {
    mostrarToast('Subiendo imagen…');
    var r = await fetch(BASE_URL + '/api/pacientes/' + historialPacienteId + '/radiografias', { method: 'POST', body: fd });
    if (!r.ok) throw new Error(await r.text());
    input.value = '';
    document.getElementById('rxNombre').value = '';
    document.getElementById('rxNotas').value = '';
    await cargarRadiografias();
    mostrarToast('Imagen subida ✅');
  } catch(e) { mostrarToast('Error: ' + e.message, true); }
}

async function borrarRadiografia(id) {
  if (!confirm('¿Eliminar imagen?')) return;
  await api('/api/radiografias/' + id, { method: 'DELETE' });
  await cargarRadiografias();
  mostrarToast('Imagen eliminada');
}

// ════════════════════════════════════════════
// DENTISTAS
// ════════════════════════════════════════════
function abrirModalDentista() {
  document.getElementById('dentistaId').value = '';
  document.getElementById('modalDentistaTitulo').textContent = 'Nuevo dentista';
  var ids = ['dentistaNombre','dentistaTelefono','dentistaApikey','dentistaEspecialidad','dentistaLoginUsuario','dentistaLoginPassword'];
  var i;
  for (i = 0; i < ids.length; i++) document.getElementById(ids[i]).value = '';
  abrirModal('modalDentista');
}

function editarDentista(id) {
  var d = null, i;
  for (i = 0; i < dentistas.length; i++) if (dentistas[i].id === id) { d = dentistas[i]; break; }
  if (!d) return;
  document.getElementById('dentistaId').value = id;
  document.getElementById('modalDentistaTitulo').textContent = 'Editar dentista';
  document.getElementById('dentistaNombre').value = d.nombre || '';
  document.getElementById('dentistaTelefono').value = d.telefono || '';
  document.getElementById('dentistaApikey').value = d.apikey || '';
  document.getElementById('dentistaEspecialidad').value = d.especialidad || '';
  document.getElementById('dentistaLoginUsuario').value = d.loginUsuario || '';
  document.getElementById('dentistaLoginPassword').value = ''; // nunca mostrar contraseña
  abrirModal('modalDentista');
}

// En la lista de dentistas mostrar si tiene acceso configurado
function renderDentistas() {
  var el = document.getElementById('listaDentistas');
  if (!dentistas.length) {
    el.innerHTML = '<p style="color:var(--gris);text-align:center;padding:30px">Sin dentistas registrados.</p>';
    return;
  }
  var html = '', i;
  for (i = 0; i < dentistas.length; i++) {
    var d = dentistas[i];
    var waActivo = d.telefono && d.apikey;
    var tieneAcceso = d.loginUsuario && d.loginPassword;
    html += '<div class="card">';
    html += '<div class="card-titulo">🩺 ' + d.nombre + '</div>';
    html += '<div class="card-sub">' + (d.especialidad || 'General') + ' · ';
    html += waActivo ? '<span class="badge badge-verde">WA activo</span>' : '<span class="badge badge-rojo">Sin ApiKey</span>';
    html += ' · ';
    html += tieneAcceso ? '<span class="badge badge-verde">🔐 Con acceso</span>' : '<span class="badge" style="background:#eee;color:#888">Sin acceso</span>';
    html += '</div>';
    html += '<div class="card-sub">📞 ' + (d.telefono || '—') + (d.loginUsuario ? ' · Usuario: ' + d.loginUsuario : '') + '</div>';
    html += '<div class="card-acciones">';
    html += '<button class="btn-editar" onclick="editarDentista(\'' + d.id + '\')">✏️ Editar</button>';
    html += '<button class="btn-borrar" onclick="borrarDentista(\'' + d.id + '\')">🗑️</button>';
    html += '</div></div>';
  }
  el.innerHTML = html;
}

async function guardarDentista() {
  var id = document.getElementById('dentistaId').value;
  var loginPass = document.getElementById('dentistaLoginPassword').value.trim();
  var body = {
    nombre: document.getElementById('dentistaNombre').value.trim(),
    telefono: document.getElementById('dentistaTelefono').value.trim(),
    apikey: document.getElementById('dentistaApikey').value.trim(),
    especialidad: document.getElementById('dentistaEspecialidad').value.trim(),
    loginUsuario: document.getElementById('dentistaLoginUsuario').value.trim()
  };
  // Solo actualizar contraseña si se ingresó una nueva
  if (loginPass) {
    if (loginPass.length < 4) { mostrarToast('La contraseña debe tener al menos 4 caracteres', true); return; }
    body.loginPassword = loginPass;
  }
  if (!body.nombre) { mostrarToast('El nombre es obligatorio', true); return; }
  if (id) {
    await api('/api/dentistas/' + id, { method: 'PUT', body: JSON.stringify(body) });
  } else {
    await api('/api/dentistas', { method: 'POST', body: JSON.stringify(body) });
  }
  dentistas = await api('/api/dentistas');
  poblarSelectDentistas();
  cerrarModal('modalDentista');
  renderDentistas();
  mostrarToast('Dentista guardado');
}

async function borrarDentista(id) {
  if (!confirm('¿Eliminar dentista?')) return;
  await api('/api/dentistas/' + id, { method: 'DELETE' });
  dentistas = await api('/api/dentistas');
  poblarSelectDentistas();
  renderDentistas();
  mostrarToast('Dentista eliminado');
}

// ════════════════════════════════════════════
// RESUMEN
// ════════════════════════════════════════════
async function renderResumen() {
  var hoy = new Date().toISOString().split('T')[0];
  var citasHoy = 0, i;
  for (i = 0; i < citas.length; i++) if (citas[i].fecha && citas[i].fecha.indexOf(hoy) === 0) citasHoy++;
  var citasTotal = citas.length;

  var totalCosto = 0, totalPagado = 0;
  for (i = 0; i < pacientes.length; i++) {
    try {
      var bal = await api('/api/pacientes/' + pacientes[i].id + '/balance');
      totalCosto += bal.totalCosto || 0;
      totalPagado += bal.totalPagado || 0;
    } catch(e) {}
  }
  var saldoPendiente = totalCosto - totalPagado;

  document.getElementById('contenidoResumen').innerHTML =
    '<div class="resumen-grid">' +
    '<div class="stat-card"><div class="stat-num">' + citasHoy + '</div><div class="stat-lbl">Citas hoy</div></div>' +
    '<div class="stat-card"><div class="stat-num">' + citasTotal + '</div><div class="stat-lbl">Citas totales</div></div>' +
    '<div class="stat-card"><div class="stat-num">' + pacientes.length + '</div><div class="stat-lbl">Pacientes</div></div>' +
    '<div class="stat-card"><div class="stat-num">' + dentistas.length + '</div><div class="stat-lbl">Dentistas</div></div>' +
    '<div class="stat-card"><div class="stat-num" style="font-size:1.4rem">$' + totalPagado.toFixed(0) + '</div><div class="stat-lbl">Total cobrado</div></div>' +
    '<div class="stat-card"><div class="stat-num rojo" style="font-size:1.4rem">$' + saldoPendiente.toFixed(0) + '</div><div class="stat-lbl">Saldo pendiente</div></div>' +
    '</div>';
}

// ════════════════════════════════════════════
// USUARIOS
// ════════════════════════════════════════════
function renderUsuarios() {
  var el = document.getElementById('listaUsuarios');
  if (!usuarios.length) {
    el.innerHTML = '<p style="color:var(--gris);text-align:center;padding:30px">Sin usuarios creados. El acceso admin usa las credenciales de Config.</p>';
    return;
  }
  var html = '', i;
  for (i = 0; i < usuarios.length; i++) {
    var u = usuarios[i];
    var rolBadge = u.rol === 'admin'
      ? '<span class="badge badge-verde">Admin</span>'
      : '<span class="badge" style="background:#e3f2fd;color:#1565c0">Dentista</span>';
    var estadoBadge = u.activo
      ? '<span class="badge badge-verde">Activo</span>'
      : '<span class="badge badge-rojo">Inactivo</span>';
    var dNombre = '';
    if (u.dentistaId) {
      var j;
      for (j = 0; j < dentistas.length; j++) {
        if (dentistas[j].id === u.dentistaId) { dNombre = ' · 🩺 ' + dentistas[j].nombre; break; }
      }
    }
    html += '<div class="card">';
    html += '<div class="card-titulo">👤 ' + u.nombre + '</div>';
    html += '<div class="card-sub">' + rolBadge + ' ' + estadoBadge + dNombre + '</div>';
    html += '<div class="card-sub" style="color:var(--gris)">Usuario: <strong>' + u.loginUsuario + '</strong></div>';
    html += '<div class="card-acciones">';
    html += '<button class="btn-editar" onclick="editarUsuario(\'' + u.id + '\')">✏️ Editar</button>';
    if (u.activo) {
      html += '<button class="btn-secondary btn-sm" onclick="toggleUsuario(\'' + u.id + '\', false)">🚫 Desactivar</button>';
    } else {
      html += '<button class="btn-secondary btn-sm" onclick="toggleUsuario(\'' + u.id + '\', true)">✅ Activar</button>';
    }
    html += '<button class="btn-borrar" onclick="borrarUsuario(\'' + u.id + '\')">🗑️</button>';
    html += '</div></div>';
  }
  el.innerHTML = html;
}

function abrirModalUsuario() {
  document.getElementById('usuarioId').value = '';
  document.getElementById('modalUsuarioTitulo').textContent = 'Nuevo usuario';
  document.getElementById('usuarioNombre').value = '';
  document.getElementById('usuarioLogin').value = '';
  document.getElementById('usuarioPassword').value = '';
  document.getElementById('usuarioRol').value = 'admin';
  document.getElementById('usuarioActivo').checked = true;
  poblarSelectDentistasUsuario();
  document.getElementById('wrapDentistaVinculado').classList.add('oculto');
  abrirModal('modalUsuario');
}

function editarUsuario(id) {
  var u = null, i;
  for (i = 0; i < usuarios.length; i++) if (usuarios[i].id === id) { u = usuarios[i]; break; }
  if (!u) return;
  document.getElementById('usuarioId').value = id;
  document.getElementById('modalUsuarioTitulo').textContent = 'Editar usuario';
  document.getElementById('usuarioNombre').value = u.nombre || '';
  document.getElementById('usuarioLogin').value = u.loginUsuario || '';
  document.getElementById('usuarioPassword').value = '';
  document.getElementById('usuarioRol').value = u.rol || 'admin';
  document.getElementById('usuarioActivo').checked = !!u.activo;
  poblarSelectDentistasUsuario();
  document.getElementById('usuarioDentistaId').value = u.dentistaId || '';
  toggleDentistaVinculado();
  abrirModal('modalUsuario');
}

function poblarSelectDentistasUsuario() {
  var sel = document.getElementById('usuarioDentistaId');
  var html = '<option value="">— Sin vincular —</option>';
  var i;
  for (i = 0; i < dentistas.length; i++) {
    html += '<option value="' + dentistas[i].id + '">' + dentistas[i].nombre + '</option>';
  }
  sel.innerHTML = html;
}

function toggleDentistaVinculado() {
  var rol = document.getElementById('usuarioRol').value;
  var wrap = document.getElementById('wrapDentistaVinculado');
  if (rol === 'dentista') wrap.classList.remove('oculto');
  else wrap.classList.add('oculto');
}

async function guardarUsuario() {
  var id = document.getElementById('usuarioId').value;
  var pass = document.getElementById('usuarioPassword').value;
  var body = {
    nombre: document.getElementById('usuarioNombre').value.trim(),
    loginUsuario: document.getElementById('usuarioLogin').value.trim(),
    rol: document.getElementById('usuarioRol').value,
    dentistaId: document.getElementById('usuarioDentistaId').value || null,
    activo: document.getElementById('usuarioActivo').checked
  };
  if (!body.nombre) { mostrarToast('El nombre es obligatorio', true); return; }
  if (!body.loginUsuario) { mostrarToast('El usuario es obligatorio', true); return; }
  if (!id && !pass) { mostrarToast('La contraseña es obligatoria para nuevos usuarios', true); return; }
  if (pass) {
    if (pass.length < 4) { mostrarToast('La contraseña debe tener al menos 4 caracteres', true); return; }
    body.loginPassword = pass;
  }
  try {
    if (id) {
      await api('/api/usuarios/' + id, { method: 'PUT', body: JSON.stringify(body) });
    } else {
      await api('/api/usuarios', { method: 'POST', body: JSON.stringify(body) });
    }
    usuarios = await api('/api/usuarios');
    cerrarModal('modalUsuario');
    renderUsuarios();
    mostrarToast('Usuario guardado ✅');
  } catch(e) { mostrarToast('Error: ' + e.message, true); }
}

async function toggleUsuario(id, activar) {
  try {
    await api('/api/usuarios/' + id, { method: 'PUT', body: JSON.stringify({ activo: activar }) });
    usuarios = await api('/api/usuarios');
    renderUsuarios();
    mostrarToast(activar ? 'Usuario activado' : 'Usuario desactivado');
  } catch(e) { mostrarToast('Error al cambiar estado', true); }
}

async function borrarUsuario(id) {
  if (!confirm('¿Eliminar este usuario permanentemente?')) return;
  try {
    await api('/api/usuarios/' + id, { method: 'DELETE' });
    usuarios = await api('/api/usuarios');
    renderUsuarios();
    mostrarToast('Usuario eliminado');
  } catch(e) { mostrarToast('Error al eliminar', true); }
}

// ════════════════════════════════════════════
// CONFIG
// ════════════════════════════════════════════
async function cargarConfig() {
  try {
    var cfg = await api('/api/config');
    document.getElementById('cfgNombre').value = (cfg && cfg.clinicaNombre) ? cfg.clinicaNombre : '';
    document.getElementById('cfgMinutos').value = (cfg && cfg.recordatorioMinutos) ? cfg.recordatorioMinutos : 30;
    document.getElementById('cfgPacienteApikey').value = (cfg && cfg.pacienteApikey) ? cfg.pacienteApikey : '';
    document.getElementById('cfgUsuario').value = (cfg && cfg.loginUsuario) ? cfg.loginUsuario : 'admin';
    document.getElementById('cfgPassword').value = '';
    document.getElementById('cfgPasswordConfirm').value = '';
  } catch(e) {}
}

async function guardarConfig() {
  var body = {
    clinicaNombre: document.getElementById('cfgNombre').value,
    recordatorioMinutos: parseInt(document.getElementById('cfgMinutos').value) || 30,
    pacienteApikey: document.getElementById('cfgPacienteApikey').value.trim()
  };
  await api('/api/config', { method: 'PUT', body: JSON.stringify(body) });
  document.getElementById('clinicaNombre').textContent = body.clinicaNombre || 'Clínica Dental';
  mostrarToast('Configuración guardada ✅');
}

async function guardarCredenciales() {
  var usuario = document.getElementById('cfgUsuario').value.trim();
  var pass = document.getElementById('cfgPassword').value;
  var passConfirm = document.getElementById('cfgPasswordConfirm').value;

  if (!usuario) { mostrarToast('El usuario no puede estar vacío', true); return; }

  // Si ingresó contraseña, validar que coincidan
  if (pass || passConfirm) {
    if (pass !== passConfirm) { mostrarToast('Las contraseñas no coinciden', true); return; }
    if (pass.length < 4) { mostrarToast('La contraseña debe tener al menos 4 caracteres', true); return; }
  }

  try {
    var cfg = await api('/api/config');
    var body = {
      clinicaNombre: cfg ? cfg.clinicaNombre : '',
      recordatorioMinutos: cfg ? cfg.recordatorioMinutos : 30,
      pacienteApikey: cfg ? cfg.pacienteApikey : '',
      loginUsuario: usuario,
      loginPassword: pass ? pass : (cfg ? cfg.loginPassword : '1234')
    };
    await api('/api/config', { method: 'PUT', body: JSON.stringify(body) });
    document.getElementById('cfgPassword').value = '';
    document.getElementById('cfgPasswordConfirm').value = '';
    mostrarToast('Credenciales actualizadas ✅');
  } catch(e) { mostrarToast('Error al guardar credenciales', true); }
}

// ════════════════════════════════════════════
// UTILIDADES
// ════════════════════════════════════════════
function abrirModal(id) { document.getElementById(id).classList.remove('oculto'); }
function cerrarModal(id) { document.getElementById(id).classList.add('oculto'); }

// Cerrar modal al clic en fondo
document.addEventListener('click', function(e) {
  if (e.target.classList.contains('modal')) cerrarModal(e.target.id);
});

var toastTimer;
function mostrarToast(msg, error) {
  var el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.style.cssText = 'position:fixed;bottom:90px;left:50%;transform:translateX(-50%);background:#333;color:#fff;padding:10px 20px;border-radius:20px;font-size:.88rem;z-index:9999;transition:opacity .3s;pointer-events:none;';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.style.background = error ? '#d9534f' : '#333';
  el.style.opacity = '1';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function() { el.style.opacity = '0'; }, 2500);
}
