// ─── Estado global ────────────────────────────────────────────────────────────
let yo = null; // { rol, nombre, psicologoId }
let psicolocos = [];
let pacientes = [];
let citas = [];
let configMsg = {};
let filtro = 'todas';
let editCitaId = null;
let editPacId = null;
let editPsiId = null;

// ─── Init ─────────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', async () => {
  initFecha();
  // Sin login — entrar directo como admin
  yo = { rol: 'admin', nombre: 'Administrador', psicologoId: null };
  mostrarApp();
});

// Sin login en esta versión

async function mostrarApp() {
  document.getElementById('pantalla-app').classList.remove('hidden');

  // Sidebar info
  document.getElementById('sb-nombre').textContent = yo.nombre;
  document.getElementById('sb-rol').textContent = yo.rol === 'admin' ? 'Administrador' : 'Psicólogo/a';
  const ini = yo.nombre.split(' ').map(x => x[0]).slice(0, 2).join('').toUpperCase();
  document.getElementById('sb-avatar').textContent = ini;

  // Mostrar/ocultar items de admin
  document.querySelectorAll('.admin-only').forEach(el => {
    el.style.display = yo.rol === 'admin' ? '' : 'none';
  });
  document.querySelectorAll('.admin-only-field').forEach(el => {
    el.style.display = yo.rol === 'admin' ? '' : 'none';
  });

  // Navegación
  document.querySelectorAll('.nav-item').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.nav-item').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.tab-section').forEach(s => s.classList.remove('active'));
      btn.classList.add('active');
      const tab = btn.dataset.tab;
      document.getElementById('tab-' + tab).classList.add('active');
      if (tab === 'pacientes') renderPacientes();
      if (tab === 'psicolocos') renderPsicolocos();
      if (tab === 'resumen') renderResumen();
      
      if (tab === 'config') cargarConfig();
    });
  });

  await cargarTodo();
  renderCitas();
}

async function cargarTodo() {
  const [rPsi, rPac, rCit] = await Promise.all([
    fetch('/api/psicolocos', { credentials: 'include' }),
    fetch('/api/pacientes', { credentials: 'include' }),
    fetch('/api/citas', { credentials: 'include' })
  ]);
  psicolocos = await rPsi.json();
  pacientes = await rPac.json();
  citas = await rCit.json();
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
function hoy() { return new Date().toISOString().split('T')[0]; }
function semanaStr() { const d = new Date(); d.setDate(d.getDate() + 7); return d.toISOString().split('T')[0]; }
function fmtFecha(s) {
  const [y, m, d] = s.split('-');
  return `${parseInt(d)} ${'ene,feb,mar,abr,may,jun,jul,ago,sep,oct,nov,dic'.split(',')[parseInt(m)-1]} ${y}`;
}
function iniciales(nombre) { return (nombre||'').split(' ').map(x=>x[0]).slice(0,2).join('').toUpperCase(); }
function initFecha() {
  document.getElementById('fecha-hoy').textContent = new Date().toLocaleDateString('es-MX', { weekday:'long', year:'numeric', month:'long', day:'numeric' });
}

function setFiltro(f, btn) {
  filtro = f;
  document.querySelectorAll('.chip').forEach(c => c.classList.remove('active'));
  btn.classList.add('active');
  renderCitas();
}

// ─── Render Citas ─────────────────────────────────────────────────────────────
function renderCitas() {
  const el = document.getElementById('lista-citas');
  const h = hoy(), sem = semanaStr();
  let lista = [...citas].sort((a, b) => (a.fecha+a.hora) > (b.fecha+b.hora) ? 1 : -1);
  if (filtro === 'hoy') lista = lista.filter(c => c.fecha === h);
  else if (filtro === 'semana') lista = lista.filter(c => c.fecha >= h && c.fecha <= sem);
  else if (filtro === 'pendiente') lista = lista.filter(c => c.estado === 'pendiente');

  if (!lista.length) { el.innerHTML = `<div class="empty"><i class="ti ti-calendar-off"></i>Sin citas</div>`; return; }

  el.innerHTML = lista.map(c => {
    const pac = pacientes.find(p => p.id === c.pacienteId);
    const psi = psicolocos.find(p => p.id === c.psicologoId);
    const esHoy = c.fecha === h;
    const estadoBadge = esHoy ? `<span class="badge badge-hoy">Hoy</span>` : `<span class="badge badge-${c.estado}">${c.estado}</span>`;
    const llegoBadge = c.paciente_llego ? `<span class="badge badge-confirmada">✓ Llegó</span>` : '';
    return `<div class="cita-card ${c.paciente_llego?'llegada':''}">
      <div>
        <div class="cita-nombre">${pac?.nombre||'?'}</div>
        <div class="cita-meta"><i class="ti ti-stethoscope" style="font-size:12px"></i> ${psi?.nombre||'?'} &nbsp;·&nbsp; <i class="ti ti-clock" style="font-size:12px"></i> ${fmtFecha(c.fecha)} ${c.hora}</div>
        ${c.notas?`<div class="cita-notas">${c.notas}</div>`:''}
        <div class="badge-row">${estadoBadge}${llegoBadge}</div>
      </div>
      <div class="cita-actions">
        ${pac?.telefono?`<button class="btn btn-wa btn-sm" onclick="avisarPaciente('${c.id}')"><i class="ti ti-brand-whatsapp"></i> Avisar</button>`:''}
        ${!c.paciente_llego?`<button class="btn btn-sm btn-outline" onclick="confirmarLlegada('${c.id}')"><i class="ti ti-walk"></i> Llegó</button>`:''}
        <div style="display:flex;gap:4px">
          <button class="btn btn-sm btn-outline" onclick="cambiarEstado('${c.id}')"><i class="ti ti-refresh"></i></button>
          <button class="btn btn-sm btn-danger" onclick="eliminarCita('${c.id}')"><i class="ti ti-trash"></i></button>
        </div>
      </div>
    </div>`;
  }).join('');
}

// ─── Cita CRUD ────────────────────────────────────────────────────────────────
function abrirModalCita() {
  editCitaId = null;
  document.getElementById('m-cita-titulo').textContent = 'Nueva cita';
  // Psicólogos
  const selPsi = document.getElementById('cita-psicologo');
  selPsi.innerHTML = '<option value="">— Psicólogo —</option>' + psicolocos.map(p => `<option value="${p.id}">${p.nombre}</option>`).join('');
  if (yo.rol === 'psicologo') { selPsi.value = yo.psicologoId; }
  // Pacientes
  poblarPacientesSelect();
  document.getElementById('cita-fecha').value = hoy();
  document.getElementById('cita-hora').value = '10:00';
  document.getElementById('cita-notas').value = '';
  abrir('modal-cita');
}

function filtrarPacientesPorPsi() { poblarPacientesSelect(); }

function poblarPacientesSelect() {
  const sel = document.getElementById('cita-paciente');
  sel.innerHTML = '<option value="">— Paciente —</option>' + pacientes.map(p => `<option value="${p.id}">${p.nombre}</option>`).join('');
}

async function guardarCita() {
  const psicologoId = yo.rol === 'admin' ? document.getElementById('cita-psicologo').value : yo.psicologoId;
  const pacienteId = document.getElementById('cita-paciente').value;
  const fecha = document.getElementById('cita-fecha').value;
  const hora = document.getElementById('cita-hora').value;
  if (!psicologoId || !pacienteId || !fecha || !hora) { toast('Completa todos los campos'); return; }

  const data = { psicologoId, pacienteId, fecha, hora, notas: document.getElementById('cita-notas').value };
  const url = editCitaId ? `/api/citas/${editCitaId}` : '/api/citas';
  const method = editCitaId ? 'PUT' : 'POST';
  await fetch(url, { method, credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  cerrar('modal-cita');
  await cargarTodo();
  renderCitas();
  toast(editCitaId ? 'Cita actualizada' : 'Cita guardada ✓');
}

async function cambiarEstado(id) {
  const c = citas.find(x => x.id === id);
  if (!c) return;
  const estados = ['pendiente', 'confirmada', 'cancelada'];
  const nuevo = estados[(estados.indexOf(c.estado) + 1) % 3];
  await fetch(`/api/citas/${id}`, { method: 'PUT', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ estado: nuevo }) });
  await cargarTodo(); renderCitas();
  toast(`Estado: ${nuevo}`);
}

async function eliminarCita(id) {
  if (!confirm('¿Eliminar esta cita?')) return;
  await fetch(`/api/citas/${id}`, { method: 'DELETE', credentials: 'include' });
  await cargarTodo(); renderCitas();
  toast('Cita eliminada');
}

async function confirmarLlegada(citaId) {
  const r = await fetch(`/api/notificar/${citaId}`, {
    method: 'POST', credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tipo: 'llegada' })
  });
  const d = await r.json();
  const ok = d.resultados?.find(x => x.ok);
  toast(ok ? '✅ Aviso enviado al psicólogo' : '✅ Llegada registrada');
  await cargarTodo(); renderCitas();
}

async function avisarPaciente(citaId) {
  const r = await fetch(`/api/wa-link/${citaId}`, { credentials: 'include' });
  if (!r.ok) { toast('Sin teléfono del paciente'); return; }
  const { link, mensaje } = await r.json();
  document.getElementById('wa-preview-msg').textContent = mensaje;
  document.getElementById('wa-manual-link').href = link;
  abrir('modal-wa');
}

// ─── Pacientes ────────────────────────────────────────────────────────────────
function renderPacientes(q = '') {
  const low = (q||'').toLowerCase();
  const lista = pacientes.filter(p => p.nombre.toLowerCase().includes(low) || (p.telefono||'').includes(q||''));
  document.getElementById('total-pacientes').textContent = `${pacientes.length} registrados`;
  const el = document.getElementById('lista-pacientes');
  if (!lista.length) { el.innerHTML = `<div class="empty"><i class="ti ti-user-off"></i>Sin pacientes</div>`; return; }
  el.innerHTML = `<div class="card">` + lista.map(p => {
    const nc = citas.filter(c => c.pacienteId === p.id).length;
    const misPsi = [...new Set(citas.filter(c => c.pacienteId === p.id).map(c => c.psicologoId))].map(id => psicolocos.find(x => x.id === id)?.nombre).filter(Boolean).join(', ');
    return `<div class="cliente-item">
      <div class="cliente-left">
        <div class="cliente-avatar">${iniciales(p.nombre)}</div>
        <div>
          <div class="cliente-nombre">${p.nombre}</div>
          <div class="cliente-meta">${p.telefono||'Sin teléfono'} · ${nc} cita${nc!==1?'s':''}${misPsi?` · ${misPsi}`:''}</div>
        </div>
      </div>
      <div class="cliente-actions">
        <button class="btn btn-sm btn-outline" onclick="editarPaciente('${p.id}')"><i class="ti ti-edit"></i></button>
        ${yo.rol==='admin'?`<button class="btn btn-sm btn-danger" onclick="eliminarPaciente('${p.id}')"><i class="ti ti-trash"></i></button>`:''}
      </div>
    </div>`;
  }).join('') + `</div>`;
}

function abrirModalPaciente() {
  editPacId = null;
  document.getElementById('m-pac-titulo').textContent = 'Nuevo paciente';
  ['pac-nombre','pac-tel','pac-motivo'].forEach(id => document.getElementById(id).value = '');
  document.getElementById('pac-edad').value = '';
  document.getElementById('pac-inicio').value = hoy();
  abrir('modal-paciente');
}

function editarPaciente(id) {
  const p = pacientes.find(x => x.id === id);
  if (!p) return;
  editPacId = id;
  document.getElementById('m-pac-titulo').textContent = 'Editar paciente';
  document.getElementById('pac-nombre').value = p.nombre || '';
  document.getElementById('pac-tel').value = p.telefono || '';
  document.getElementById('pac-edad').value = p.edad || '';
  document.getElementById('pac-inicio').value = p.inicio || '';
  document.getElementById('pac-motivo').value = p.motivo || '';
  abrir('modal-paciente');
}

async function guardarPaciente() {
  const nombre = document.getElementById('pac-nombre').value.trim();
  if (!nombre) { toast('Escribe el nombre'); return; }
  const data = { nombre, telefono: document.getElementById('pac-tel').value.trim(), edad: document.getElementById('pac-edad').value, inicio: document.getElementById('pac-inicio').value, motivo: document.getElementById('pac-motivo').value };
  const url = editPacId ? `/api/pacientes/${editPacId}` : '/api/pacientes';
  const method = editPacId ? 'PUT' : 'POST';
  await fetch(url, { method, credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  cerrar('modal-paciente');
  await cargarTodo();
  renderPacientes(document.getElementById('buscador-pac').value);
  toast(editPacId ? 'Paciente actualizado' : 'Paciente registrado ✓');
}

async function eliminarPaciente(id) {
  if (!confirm('¿Eliminar este paciente y sus citas?')) return;
  await fetch(`/api/pacientes/${id}`, { method: 'DELETE', credentials: 'include' });
  await cargarTodo(); renderPacientes();
  toast('Paciente eliminado');
}

// ─── Psicólogos ───────────────────────────────────────────────────────────────
function renderPsicolocos() {
  document.getElementById('total-psis').textContent = `${psicolocos.length} registrados`;
  const el = document.getElementById('lista-psicolocos');
  if (!psicolocos.length) { el.innerHTML = `<div class="empty"><i class="ti ti-stethoscope"></i>Sin psicólogos registrados</div>`; return; }
  el.innerHTML = psicolocos.map(p => {
    const nc = citas.filter(c => c.psicologoId === p.id).length;
    const wa = ''; // status shown in WA tab
    return `<div class="psi-card">
      <div class="psi-left">
        <div class="psi-avatar">${iniciales(p.nombre)}</div>
        <div>
          <div class="psi-nombre">${p.nombre}</div>
          <div class="psi-meta">${p.especialidad||'General'} · ${p.telefono||'Sin teléfono'} · ${nc} cita${nc!==1?'s':''}</div>
          <div class="psi-meta" style="margin-top:2px">Usuario: <code>${p.usuario}</code></div>
        </div>
      </div>
      <div style="display:flex;gap:6px">
        ${p.callmebot_apikey ? '<span class="badge badge-confirmada">WA activo</span>' : '<span class="badge badge-pendiente">Sin ApiKey</span>'}
        <button class="btn btn-sm btn-danger" onclick="eliminarPsicologo('${p.id}')"><i class="ti ti-trash"></i></button>
      </div>
    </div>`;
  }).join('');
}

function abrirModalPsicologo() {
  editPsiId = null;
  document.getElementById('m-psi-titulo').textContent = 'Nuevo psicólogo';
  ['psi-nombre','psi-especialidad','psi-tel','psi-usuario','psi-password','psi-apikey'].forEach(id => { const el=document.getElementById(id); if(el) el.value=''; });
  const apikeyEl = document.getElementById('psi-apikey'); if(apikeyEl) apikeyEl.value = '';
  abrir('modal-psicologo');
}

async function guardarPsicologo() {
  const nombre = document.getElementById('psi-nombre').value.trim();
  const usuario = document.getElementById('psi-usuario').value.trim();
  const password = document.getElementById('psi-password').value;
  if (!nombre || !usuario || !password) { toast('Nombre, usuario y contraseña son obligatorios'); return; }
  const data = { nombre, usuario, password, telefono: document.getElementById('psi-tel').value.trim(), especialidad: document.getElementById('psi-especialidad').value.trim(), callmebot_apikey: (document.getElementById('psi-apikey')?.value||'').trim() };
  const r = await fetch('/api/psicolocos', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const d = await r.json();
  if (!r.ok) { toast(d.error || 'Error al guardar'); return; }
  cerrar('modal-psicologo');
  await cargarTodo(); renderPsicolocos();
  toast(`Psicólogo registrado. Para conectar su WhatsApp: /qr/${d.id}`);
}

async function eliminarPsicologo(id) {
  if (!confirm('¿Eliminar este psicólogo? Sus citas se conservarán.')) return;
  await fetch(`/api/psicolocos/${id}`, { method: 'DELETE', credentials: 'include' });
  await cargarTodo(); renderPsicolocos();
  toast('Psicólogo eliminado');
}

// ─── Resumen ──────────────────────────────────────────────────────────────────
function renderResumen() {
  const h = hoy(), sem = semanaStr(), mes = h.substring(0, 7);
  const stats = [
    { num: pacientes.length, lbl: 'Pacientes' },
    { num: psicolocos.length, lbl: 'Psicólogos' },
    { num: citas.filter(c => c.fecha === h).length, lbl: 'Citas hoy' },
    { num: citas.filter(c => c.fecha.startsWith(mes)).length, lbl: 'Este mes' }
  ];
  document.getElementById('stats-grid').innerHTML = stats.map(s => `<div class="stat-card"><div class="stat-num">${s.num}</div><div class="stat-lbl">${s.lbl}</div></div>`).join('');
  const prox = [...citas].filter(c => c.fecha >= h && c.estado !== 'cancelada').sort((a,b) => (a.fecha+a.hora)>(b.fecha+b.hora)?1:-1).slice(0, 8);
  const el = document.getElementById('proximas-lista');
  if (!prox.length) { el.innerHTML = '<p style="font-size:13px;color:var(--muted)">Sin citas próximas</p>'; return; }
  el.innerHTML = prox.map(c => {
    const pac = pacientes.find(p => p.id === c.pacienteId);
    const psi = psicolocos.find(p => p.id === c.psicologoId);
    return `<div class="prox-item"><span>${pac?.nombre||'?'} <span style="color:var(--muted);font-size:12px">— ${psi?.nombre||'?'}</span></span><span style="color:var(--muted)">${c.fecha===h?'<strong>Hoy</strong>':fmtFecha(c.fecha)} ${c.hora}</span></div>`;
  }).join('');
}

// ─── WhatsApp status ──────────────────────────────────────────────────────────
async function renderWA() {
  const r = await fetch('/api/wa-status', { credentials: 'include' });
  const lista = await r.json();
  const el = document.getElementById('wa-cards');
  if (!lista.length) { el.innerHTML = `<div class="empty"><i class="ti ti-brand-whatsapp"></i>Agrega psicólogos primero</div>`; return; }
  el.innerHTML = lista.map(p => {
    const dotClass = p.conectado ? 'on' : p.esperandoQR ? 'qr' : 'off';
    const estado = p.conectado ? '✅ Conectado' : p.esperandoQR ? '⏳ Esperando QR' : '❌ Desconectado';
    return `<div class="wa-card">
      <div style="display:flex;align-items:center;gap:12px">
        <div class="wa-dot ${dotClass}"></div>
        <div><div style="font-size:15px;font-weight:500">${p.nombre}</div><div style="font-size:13px;color:var(--muted)">${estado}</div></div>
      </div>
      ${!p.conectado ? `<a href="/qr/${p.id}" target="_blank" class="btn btn-wa btn-sm"><i class="ti ti-qrcode"></i> Escanear QR</a>` : '<span style="font-size:22px">📱</span>'}
    </div>`;
  }).join('');
}

// ─── Config ───────────────────────────────────────────────────────────────────
async function cargarConfig() {
  const [rc, rm] = await Promise.all([
    fetch('/api/clinica', { credentials: 'include' }),
    fetch('/api/config-mensajes', { credentials: 'include' })
  ]);
  const clinica = await rc.json();
  configMsg = await rm.json();
  document.getElementById('cfg-clinica-nombre').value = clinica.nombre || '';
  document.getElementById('cfg-clinica-tel').value = clinica.telefono || '';
  document.getElementById('cfg-clinica-dir').value = clinica.direccion || '';
  document.getElementById('cfg-min-psi').value = configMsg.minutos_aviso_psicologo || 30;
  document.getElementById('cfg-min-pac').value = configMsg.minutos_aviso_paciente || 60;
  document.getElementById('cfg-msg-psi').value = configMsg.msg_psicologo || '';
  document.getElementById('cfg-msg-pac').value = configMsg.msg_paciente || '';
  document.getElementById('cfg-msg-llegada').value = configMsg.msg_llegada || '';
}

async function guardarClinica() {
  await fetch('/api/clinica', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nombre: document.getElementById('cfg-clinica-nombre').value, telefono: document.getElementById('cfg-clinica-tel').value, direccion: document.getElementById('cfg-clinica-dir').value }) });
  toast('Datos de clínica guardados ✓');
}

async function guardarConfigMsg() {
  await fetch('/api/config-mensajes', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ minutos_aviso_psicologo: parseInt(document.getElementById('cfg-min-psi').value), minutos_aviso_paciente: parseInt(document.getElementById('cfg-min-pac').value), msg_psicologo: document.getElementById('cfg-msg-psi').value, msg_paciente: document.getElementById('cfg-msg-pac').value, msg_llegada: document.getElementById('cfg-msg-llegada').value }) });
  toast('Mensajes guardados ✓');
}

async function cambiarPassword() {
  const nueva = document.getElementById('cfg-nueva-pass').value;
  const conf = document.getElementById('cfg-conf-pass').value;
  if (nueva !== conf) { toast('Las contraseñas no coinciden'); return; }
  if (nueva.length < 6) { toast('Mínimo 6 caracteres'); return; }
  const r = await fetch('/api/admin/cambiar-password', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nueva }) });
  if (r.ok) { toast('Contraseña cambiada ✓'); document.getElementById('cfg-nueva-pass').value = ''; document.getElementById('cfg-conf-pass').value = ''; }
  else toast('Error al cambiar contraseña');
}

// ─── Modales ──────────────────────────────────────────────────────────────────
function abrir(id) { document.getElementById(id).classList.add('open'); }
function cerrar(id) { document.getElementById(id).classList.remove('open'); }
document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('.overlay').forEach(o => o.addEventListener('click', e => { if (e.target === o) o.classList.remove('open'); }));
});

// ─── Toast ────────────────────────────────────────────────────────────────────
let toastTimer;
function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg; el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
}

// ─── PWA: Service Worker + Banner de instalación ──────────────────────────────
let deferredInstallPrompt = null;

// Registrar service worker
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js')
      .then(reg => console.log('[PWA] Service Worker registrado:', reg.scope))
      .catch(err => console.error('[PWA] Error SW:', err));
  });
}

// Capturar evento de instalación (Android Chrome)
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  mostrarBannerInstalar();
});

function mostrarBannerInstalar() {
  // No mostrar si ya está instalada
  if (window.matchMedia('(display-mode: standalone)').matches) return;
  
  const banner = document.createElement('div');
  banner.id = 'install-banner';
  banner.innerHTML = `
    <div style="display:flex;align-items:center;gap:12px;flex:1">
      <img src="/icons/icon-72x72.png" width="40" height="40" style="border-radius:8px">
      <div>
        <p style="font-size:14px;font-weight:500;margin:0">Instalar app</p>
        <p style="font-size:12px;color:rgba(255,255,255,0.8);margin:0">Agrega Clínica Psi a tu pantalla</p>
      </div>
    </div>
    <div style="display:flex;gap:8px">
      <button onclick="instalarApp()" style="background:#fff;color:#185FA5;border:none;padding:7px 14px;border-radius:6px;font-weight:600;font-size:13px;cursor:pointer">Instalar</button>
      <button onclick="cerrarBanner()" style="background:transparent;color:#fff;border:1px solid rgba(255,255,255,0.4);padding:7px 10px;border-radius:6px;font-size:13px;cursor:pointer">✕</button>
    </div>`;
  banner.style.cssText = 'position:fixed;bottom:0;left:0;right:0;background:#185FA5;color:#fff;padding:14px 16px;display:flex;align-items:center;gap:12px;z-index:1000;box-shadow:0 -4px 20px rgba(0,0,0,0.15)';
  document.body.appendChild(banner);
}

async function instalarApp() {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  const { outcome } = await deferredInstallPrompt.userChoice;
  console.log('[PWA] Instalación:', outcome);
  deferredInstallPrompt = null;
  cerrarBanner();
}

function cerrarBanner() {
  const b = document.getElementById('install-banner');
  if (b) b.remove();
}

// Detectar si ya se instaló
window.addEventListener('appinstalled', () => {
  console.log('[PWA] App instalada correctamente');
  cerrarBanner();
  toast('✅ App instalada en tu pantalla');
});
