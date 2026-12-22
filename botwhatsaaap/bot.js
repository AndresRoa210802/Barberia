/**
 * VillanosBarber — Bot de WhatsApp
 * Usa Baileys (WhatsApp Web Multi-Device) para recibir mensajes
 * y agendar citas en el sistema via API REST.
 */

const { default: makeWASocket, DisconnectReason, useMultiFileAuthState, fetchLatestBaileysVersion } = require('@whiskeysockets/baileys');
const qrcode = require('qrcode-terminal');
const axios  = require('axios');
const fs     = require('fs');
const path   = require('path');
const crypto = require('crypto');

// Lee el archivo .env (si existe) sin necesitar ningún paquete extra.
// En el servidor en la nube normalmente las variables se ponen en el panel del hosting.
try {
  fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/).forEach(function (l) {
    var m = l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  });
} catch (e) { /* sin .env: se usan las variables del sistema */ }

const { iniciarPanel } = require('./panel-qr');

// Baileys a veces lanza errores sueltos (p. ej. "bad-request" al pedir reintento de un mensaje
// que no se pudo descifrar). Sin esto Node cierra el programa y Render lo reinicia.
process.on('unhandledRejection', function (e) { console.error('⚠️ Error no controlado (el bot sigue encendido):', (e && e.message) || e); });
process.on('uncaughtException',  function (e) { console.error('⚠️ Excepción no controlada (el bot sigue encendido):', (e && e.message) || e); });

// ── Configuración ────────────────────────────────────────────
const CONFIG = {
  API_URL:  process.env.API_URL  || 'https://barberia-t06s.onrender.com',
  API_TOKEN: '',
  BOT_NAME: 'VillanosBarber',
  // En un servidor, apunta AUTH_DIR a un disco/volumen que NO se borre al reiniciar
  AUTH_DIR: process.env.AUTH_DIR || './auth_session',
};

// ── Estado que muestra el panel web del QR ───────────────────
const estado = {
  activo: false,      // el bot está encendido (se prende/apaga desde la app o el panel)
  conectado: false,   // WhatsApp vinculado y en línea
  qr: null,           // texto del QR vigente (null si no hay)
  numero: null,       // número vinculado
  aviso: null,        // mensaje de advertencia para el panel
  reconectable: false // true si el bot se detuvo y hay que reintentar a mano
};
let sockActual = null;
let reiniciando = false;

// El «encendido/apagado» se guarda junto a la sesión para que sobreviva a reinicios del servidor
const ARCHIVO_ESTADO = path.join(path.resolve(CONFIG.AUTH_DIR, '..'), 'bot-config.json');
function guardarActivo(valor) {
  estado.activo = valor;
  try { fs.writeFileSync(ARCHIVO_ESTADO, JSON.stringify({ activo: valor })); } catch (e) {
    console.error('No se pudo guardar el estado del bot:', e.message);
  }
}
function leerActivoInicial() {
  try { return JSON.parse(fs.readFileSync(ARCHIVO_ESTADO, 'utf8')).activo === true; } catch (e) {}
  // Sin archivo: si ya existe una sesión vinculada (instalaciones anteriores), arranca como siempre;
  // si es una instalación nueva, espera a que lo actives desde la app.
  return fs.existsSync(path.join(CONFIG.AUTH_DIR, 'creds.json'));
}

// ── Contactos conocidos: telefono (10 digitos) → JID con el que nos escribio ──
// Sirve para avisar a los barberos: WhatsApp solo deja escribir seguro a quien ya nos escribio.
const ARCHIVO_CONTACTOS = path.join(path.resolve(CONFIG.AUTH_DIR, '..'), 'contactos.json');
var contactos = {};
try { contactos = JSON.parse(fs.readFileSync(ARCHIVO_CONTACTOS, 'utf8')) || {}; } catch (e) {}
function recordarContacto(tel10, jid) {
  if (!tel10 || tel10.length !== 10 || !jid || contactos[tel10] === jid) return;
  contactos[tel10] = jid;
  try { fs.writeFileSync(ARCHIVO_CONTACTOS, JSON.stringify(contactos)); } catch (e) {}
}

// ── Estado de conversaciones ─────────────────────────────────
const conversaciones = new Map();

setInterval(() => {
  var ahora = Date.now();
  for (var [jid, conv] of conversaciones) {
    if (ahora - conv.timestamp > 30 * 60 * 1000) conversaciones.delete(jid);
  }
}, 10 * 60 * 1000);

// ── Helpers de API ───────────────────────────────────────────
async function obtenerToken() {
  if (CONFIG.API_TOKEN) return CONFIG.API_TOKEN;
  var r = await axios.post(CONFIG.API_URL + '/api/login', {
    usuario: process.env.ADMIN_USER || 'admin',
    password: process.env.ADMIN_PASS || 'admin123'
  });
  if (r.data.ok) { CONFIG.API_TOKEN = r.data.token; return CONFIG.API_TOKEN; }
  throw new Error('No se pudo obtener token');
}

// El token de la barberia dura 8 h: si vence (401) se pide otro y se reintenta una vez.
// El timeout largo da tiempo a que Render despierte la barberia si estaba dormida.
async function llamarApi(metodo, endpoint, body) {
  for (var intento = 0; intento < 2; intento++) {
    var token = await obtenerToken();
    try {
      var r = await axios({
        method: metodo, url: CONFIG.API_URL + endpoint, data: body,
        headers: { Authorization: 'Bearer ' + token }, timeout: 60000
      });
      return r.data;
    } catch (e) {
      if (e.response && e.response.status === 401 && intento === 0) { CONFIG.API_TOKEN = ''; continue; }
      throw e;
    }
  }
}
async function apiGet(endpoint) { return llamarApi('get', endpoint); }
async function apiPost(endpoint, body) { return llamarApi('post', endpoint, body); }

// Hora de Mexico (UTC-6 fija). Render corre en UTC: de noche "hoy" ya caia en el dia siguiente.
// Devuelve un Date cuyos campos locales (getDate, getDay...) son los de Mexico.
function ahoraMX() {
  var d = new Date(Date.now() - 6 * 3600 * 1000);
  return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes());
}

var intentosInit = 0;   // reinicios seguidos por fallo de sincronizacion inicial
var barberosCache = null, barberosCacheTime = 0, barberosTotal = 0;
// Solo los barberos que estan "Disponibles" (cada uno lo enciende o apaga en la app)
async function obtenerBarberos() {
  var ahora = Date.now();
  if (barberosCache && ahora - barberosCacheTime < 60 * 1000) return barberosCache;
  var todos = await apiGet('/api/barberos');
  barberosTotal = Array.isArray(todos) ? todos.length : 0;
  barberosCache = (Array.isArray(todos) ? todos : []).filter(function (b) { return b.disponible !== false; });
  barberosCacheTime = ahora;
  return barberosCache;
}

async function obtenerOCrearCliente(nombre, telefono, barberoId) {
  try {
    var clientes = await apiGet('/api/clientes?q=' + encodeURIComponent(nombre));
    var encontrado = clientes.find(c =>
      c.nombre.toLowerCase() === nombre.toLowerCase() ||
      (telefono && c.telefono && c.telefono.replace(/\D/g,'').endsWith(telefono.slice(-8)))
    );
    if (encontrado) return encontrado;
  } catch(e) {}
  return await apiPost('/api/clientes', { nombre, telefono, barberoId: barberoId || null });
}

async function crearCita(datos) {
  return await apiPost('/api/citas', {
    clienteId: datos.clienteId,
    clienteNombre: datos.clienteNombre,
    barberoId: datos.barberoId,
    fecha: datos.fecha,
    hora: datos.hora,
    servicio: datos.servicio || 'Corte',
    notas: datos.notas || 'Agendado por WhatsApp'
  });
}

// ── Parsear fecha ─────────────────────────────────────────────
function parsearFecha(texto) {
  texto = texto.toLowerCase().trim();
  var hoy = ahoraMX();
  var man = ahoraMX(); man.setDate(man.getDate() + 1);
  if (texto === 'hoy') return formatFecha(hoy);
  if (texto === 'manana' || texto === 'mañana') return formatFecha(man);

  var diasMap = { domingo:0, lunes:1, martes:2, 'miércoles':3, miercoles:3, jueves:4, viernes:5, 'sábado':6, sabado:6 };
  for (var [dia, num] of Object.entries(diasMap)) {
    if (texto.includes(dia)) {
      var diff = (num - hoy.getDay() + 7) % 7 || 7;
      var f = new Date(hoy); f.setDate(f.getDate() + diff);
      return formatFecha(f);
    }
  }

  var meses = ['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic',
               'enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];
  for (var i = 0; i < meses.length; i++) {
    if (texto.includes(meses[i])) {
      var mesNum = (i % 12) + 1;
      var diaM = texto.match(/\d+/);
      if (diaM) {
        var anio = hoy.getFullYear();
        var fs = anio + '-' + String(mesNum).padStart(2,'0') + '-' + String(diaM[0]).padStart(2,'0');
        if (fs < formatFecha(hoy)) fs = (anio+1) + '-' + String(mesNum).padStart(2,'0') + '-' + String(diaM[0]).padStart(2,'0');
        return fs;
      }
    }
  }

  var slash = texto.match(/(\d{1,2})[\/\-](\d{1,2})/);
  if (slash) {
    var anio = hoy.getFullYear();
    var fs = anio + '-' + String(slash[2]).padStart(2,'0') + '-' + String(slash[1]).padStart(2,'0');
    if (fs < formatFecha(hoy)) fs = (anio+1) + '-' + String(slash[2]).padStart(2,'0') + '-' + String(slash[1]).padStart(2,'0');
    return fs;
  }
  return null;
}

function parsearHora(texto) {
  texto = texto.toLowerCase().trim();
  var m12 = texto.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)/);
  if (m12) {
    var h = parseInt(m12[1]), m = parseInt(m12[2]||'0'), p = m12[3].replace(/\./g,'');
    if (p==='pm' && h!==12) h+=12;
    if (p==='am' && h===12) h=0;
    return String(h).padStart(2,'0')+':'+String(m).padStart(2,'0');
  }
  var m24 = texto.match(/^(\d{1,2}):(\d{2})$/);
  if (m24) return String(parseInt(m24[1])).padStart(2,'0')+':'+m24[2];
  var aLas = texto.match(/(?:a las?|las?)\s*(\d{1,2})/);
  if (aLas) { var h=parseInt(aLas[1]); if(h<7)h+=12; return String(h).padStart(2,'0')+':00'; }
  var solo = texto.match(/^(\d{1,2})$/);
  if (solo) { var h=parseInt(solo[1]); if(h>=1&&h<=6)h+=12; return String(h).padStart(2,'0')+':00'; }
  return null;
}

function formatFecha(d) {
  return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
}

function formatFechaBonita(fs) {
  if (!fs) return '';
  var parts = fs.split('-');
  var y = parts[0], m = parts[1], d = parts[2];
  var meses = ['','Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];
  var dias = ['Domingo','Lunes','Martes','Miercoles','Jueves','Viernes','Sabado'];
  var fecha = new Date(parseInt(y), parseInt(m)-1, parseInt(d));
  return dias[fecha.getDay()]+' '+parseInt(d)+' de '+meses[parseInt(m)];
}

// ── Tarjeta de lealtad ───────────────────────────────────────
async function enviarTarjeta(sock, jid) {
  try {
    var telRaw = jid.split('@')[0].replace(/\D/g,'');
    var tel = telRaw.length > 10 ? telRaw.slice(-10) : telRaw;

    var clientes = await apiGet('/api/clientes?q=' + tel);
    var cliente = null;

    if (Array.isArray(clientes) && clientes.length > 0) {
      cliente = clientes.find(c =>
        c.telefono && c.telefono.replace(/\D/g,'').endsWith(tel.slice(-8))
      ) || null;
    }

    if (cliente) {
      var id = cliente._id || cliente.id;
      var sellosData = await apiGet('/api/clientes/' + id + '/sellos');
      var sellos = sellosData.sellos || 0;
      var max = sellosData.sellosParaPremio || 10;
      var restantes = Math.max(0, max - sellos);
      var url = CONFIG.API_URL + '/tarjeta/' + id;
      return enviar(sock, jid,
        '💈 *Tu Tarjeta de Lealtad — VillanosBarber*\n\n' +
        '⭐ Sellos acumulados: *' + sellos + '/' + max + '*\n' +
        '🎯 Te faltan *' + restantes + '* sellos para tu corte GRATIS\n\n' +
        '🔗 Ver tu tarjeta:\n' + url
      );
    } else {
      return enviar(sock, jid,
        '💈 *Tarjeta de Lealtad VillanosBarber*\n\n' +
        'Aun no tienes tarjeta registrada.\n' +
        'Visitanos y te la creamos en el momento!\n\n' +
        'Acumula *10 sellos* y gana un corte GRATIS 🎁'
      );
    }
  } catch(e) {
    console.error('Error tarjeta:', e.message);
    return enviar(sock, jid,
      '💈 *Tarjeta de Lealtad VillanosBarber*\n\nAcumula 10 sellos y gana un corte GRATIS 🎁\nPide tu tarjeta en la barberia.'
    );
  }
}

// ── Lógica principal ─────────────────────────────────────────
async function procesarMensaje(sock, jid, texto) {
  texto = texto.trim();
  var conv = conversaciones.get(jid) || { paso:'inicio', datos:{}, timestamp:Date.now() };
  conv.timestamp = Date.now();
  var tl = texto.toLowerCase();

  if (['cancelar','cancel','salir','menu','inicio'].some(p => tl.includes(p))) {
    conversaciones.delete(jid);
    return enviar(sock, jid, (await avisoCerrado()) + '💈 *VillanosBarber*\n\n¿En que te puedo ayudar?\n\n1️⃣ Agendar cita\n2️⃣ Ver mis citas\n3️⃣ Mi tarjeta de lealtad\n\nEscribe el numero 😊');
  }

  if (conv.paso === 'inicio') {
    if (/1|agenda|agendar|cita|corte|reserva|quiero/i.test(texto)) {
      conv.paso = 'pedir_nombre';
      conversaciones.set(jid, conv);
      return enviar(sock, jid, (await avisoCerrado()) + '✂️ ¡Con gusto te agendo!\n\n¿A que *nombre* la registramos?');
    }
    if (/2|mis citas|tengo cita/i.test(texto)) return enviar(sock, jid, (await avisoCerrado()) + '📅 Escribenos y te confirmamos tus citas.');
    if (/3|tarjeta|sello|puntos|lealtad/i.test(texto)) return enviarTarjeta(sock, jid);
    return enviar(sock, jid, (await avisoCerrado()) + '💈 *¡Bienvenido a VillanosBarber!* 💈\n\n¿En que te puedo ayudar?\n\n1️⃣ Agendar una cita\n2️⃣ Ver mis citas\n3️⃣ Mi tarjeta de lealtad\n\nEscribe el numero 😊');
  }

  if (conv.paso === 'pedir_nombre') {
    if (texto.length < 2) return enviar(sock, jid, '¿Puedes decirme tu nombre? 😊');
    conv.datos.nombre = texto.trim();
    conv.paso = 'pedir_fecha';
    conversaciones.set(jid, conv);
    var man = ahoraMX(); man.setDate(man.getDate()+1);
    return enviar(sock, jid, '👤 ¡Hola *' + conv.datos.nombre + '*!\n\n📅 ¿Para que *fecha*?\n\n• _hoy_\n• _manana_ (' + formatFechaBonita(formatFecha(man)) + ')\n• _lunes_, _martes_...\n• _5 de diciembre_');
  }

  if (conv.paso === 'pedir_fecha') {
    var fecha = parsearFecha(texto);
    if (!fecha) return enviar(sock, jid, 'No entendi la fecha 😅\nIntenta: _manana_, _lunes_, _5 de diciembre_');
    var hoy = ahoraMX(); hoy.setHours(0,0,0,0);
    if (new Date(fecha+'T12:00:00') < hoy) return enviar(sock, jid, 'Esa fecha ya paso 😅 ¿Puedes elegir una fecha futura?');
    var horDia = await obtenerHorario();
    var cerr = motivoCerrado(fecha, horDia);
    if (cerr) return enviar(sock, jid, '🚫 El *' + formatFechaBonita(fecha) + '* no abrimos (' + cerr + ').\n\n📅 ¿Para que otra *fecha*? (ej. _manana_, _lunes_)');
    conv.datos.fecha = fecha;
    conv.paso = 'pedir_hora';
    conversaciones.set(jid, conv);
    var horPide = await obtenerHorario();
    return enviar(sock, jid, '📅 *' + formatFechaBonita(fecha) + '*\n\n⏰ ¿A que *hora*?\n_Atendemos de ' + textoHorario(horPide) + '_\n\nEjemplos: _10am_, _2pm_, _3:30pm_, _15:00_');
  }

  if (conv.paso === 'pedir_hora') {
    var hora = parsearHora(texto);
    if (!hora) return enviar(sock, jid, 'No entendi la hora 😅\nIntenta: _10am_, _2:30pm_, _14:00_');
    var horNeg = await obtenerHorario();
    if (fueraDeHorario(hora, horNeg)) return enviar(sock, jid, mensajeHorario(horNeg));
    conv.datos.hora = hora;
    conv.paso = 'pedir_barbero';
    conversaciones.set(jid, conv);
    try {
      var barberos = await obtenerBarberos();
      if (!barberos.length && barberosTotal > 0) {
        conversaciones.delete(jid);
        return enviar(sock, jid, '😕 Por el momento no hay barberos disponibles para agendar.\nIntenta mas tarde o escribenos manana. ¡Gracias!');
      }
      if (!barberos.length) {
        conv.datos.barberoId = ''; conv.datos.barberoNombre = 'Cualquier barbero';
        return pasarAConfirmacion(sock, jid, conv);
      }
      var lista = barberos.map((b,i) => (i+1) + '️⃣ ' + b.nombre).join('\n');
      return enviar(sock, jid, '✂️ ¿Con que *barbero*?\n\n' + lista + '\n\n_(Numero o nombre)_');
    } catch(e) {
      console.error('No se pudieron cargar los barberos:', e.response ? e.response.status + ' ' + JSON.stringify(e.response.data) : e.message);
      conv.datos.barberoId = ''; conv.datos.barberoNombre = 'Sin asignar';
      return pasarAConfirmacion(sock, jid, conv);
    }
  }

  if (conv.paso === 'pedir_barbero') {
    var barberos = await obtenerBarberos();
    var sel = null;
    var num = parseInt(texto);
    if (!isNaN(num) && num >= 1 && num <= barberos.length) sel = barberos[num-1];
    if (!sel) sel = barberos.find(b => b.nombre.toLowerCase().includes(tl) || tl.includes(b.nombre.toLowerCase().split(' ')[0]));
    if (!sel && /cualquiera|no importa|el que sea/i.test(texto)) {
      conv.datos.barberoId = ''; conv.datos.barberoNombre = 'Cualquier barbero';
    } else if (sel) {
      conv.datos.barberoId = sel._id || sel.id; conv.datos.barberoNombre = sel.nombre;
    } else {
      var lista = barberos.map((b,i) => (i+1) + '️⃣ ' + b.nombre).join('\n');
      return enviar(sock, jid, 'No reconoci ese nombre 😅\n\nElige:\n' + lista);
    }
    return pasarAConfirmacion(sock, jid, conv);
  }

  // El horario pedido estaba ocupado: el cliente elige uno de los libres (numero) o escribe otra hora
  if (conv.paso === 'elegir_horario') {
    if (/otro d[ií]a|otra fecha|cambiar (la )?fecha/i.test(texto)) {
      conv.paso = 'pedir_fecha'; conversaciones.set(jid, conv);
      return enviar(sock, jid, '📅 ¿Para que *fecha*?\n\n• _hoy_\n• _manana_\n• _lunes_, _martes_...\n• _5 de diciembre_');
    }
    var opc = conv.datos.opciones || [];
    var nuevaHora = null;
    if (/^\d+$/.test(texto) && parseInt(texto) >= 1 && parseInt(texto) <= opc.length) nuevaHora = opc[parseInt(texto) - 1];
    else nuevaHora = parsearHora(texto);
    if (!nuevaHora) return enviar(sock, jid, 'No entendi 😅 Elige el *numero* de la lista o escribe otra hora (ej. _5pm_).\nTambien puedes escribir _otro dia_.');
    var horNeg2 = await obtenerHorario();
    if (fueraDeHorario(nuevaHora, horNeg2)) return enviar(sock, jid, mensajeHorario(horNeg2));
    conv.datos.hora = nuevaHora;
    return pasarAConfirmacion(sock, jid, conv);
  }

  if (conv.paso === 'confirmar') {
    if (/si|sí|ok|listo|confirmo|correcto|dale|va|yes/i.test(texto)) {
      try {
        // Volver a revisar justo antes de guardar: otra persona pudo tomar ese horario mientras confirmaba
        var barbRev = [];
        try { barbRev = await obtenerBarberos(); } catch (e) {}
        var rev = await revisarHorario(conv.datos, barbRev).catch(function () { return { ok: true }; });
        if (!rev.ok) return ofrecerHorarios(sock, jid, conv, rev, true);

        // Extraer teléfono del JID
        var telRaw = jid.split('@')[0].replace(/\D/g,'');
        var tel = telRaw.length > 10 ? telRaw.slice(-10) : telRaw;
        var cliente = await obtenerOCrearCliente(conv.datos.nombre, tel, conv.datos.barberoId);
        await crearCita({
          clienteId: cliente._id || cliente.id,
          clienteNombre: conv.datos.nombre,
          barberoId: conv.datos.barberoId,
          fecha: conv.datos.fecha,
          hora: conv.datos.hora
        });
        conversaciones.delete(jid);
        var partes = conv.datos.hora.split(':');
        var hh = parseInt(partes[0]), mm = partes[1];
        var p = hh >= 12 ? 'pm' : 'am';
        var h12 = hh > 12 ? hh - 12 : (hh || 12);
        var clienteId = cliente._id || cliente.id;
        var urlTarjeta = CONFIG.API_URL + '/tarjeta/' + clienteId;
        return enviar(sock, jid,
          '✅ *¡Cita confirmada!*\n\n💈 *' + CONFIG.BOT_NAME + '*\n' +
          '👤 *' + conv.datos.nombre + '*\n' +
          '📅 ' + formatFechaBonita(conv.datos.fecha) + '\n' +
          '⏰ ' + h12 + ':' + mm + ' ' + p + '\n' +
          (conv.datos.barberoNombre !== 'Cualquier barbero' ? '✂️ ' + conv.datos.barberoNombre + '\n' : '') +
          '\n📌 *Llega 15 minutos antes* de tu hora, por favor.\n' +
          '\n🎴 Tu tarjeta de lealtad:\n' + urlTarjeta +
          '\n\n¡Te esperamos! 😊'
        );
      } catch(e) {
        console.error('Error creando cita:', e.message);
        conversaciones.delete(jid);
        return enviar(sock, jid, '❌ Hubo un problema. Por favor intentalo de nuevo.');
      }
    }
    if (/no|cambiar|modificar/i.test(texto)) {
      conversaciones.delete(jid);
      return enviar(sock, jid, 'Sin problema. Escribe *1* para agendar de nuevo.');
    }
    return mostrarConfirmacion(sock, jid, conv.datos);
  }

  conversaciones.delete(jid);
  return enviar(sock, jid, '💈 *VillanosBarber*\n\n1️⃣ Agendar cita\n2️⃣ Ver mis citas\n3️⃣ Tarjeta de lealtad');
}

// ── Disponibilidad de horarios ───────────────────────────────
// Cada cita ocupa 1 hora del barbero. Dos citas se empalman si empiezan con menos de 1 hora de diferencia.
var DURACION_CITA_MIN = 60;

// Horario de atencion: se configura en la app (Config → Horario de atencion).
// Si todavia no se ha configurado se usa 7am-9pm como antes.
var horarioCache = null, horarioCacheTime = 0;
async function obtenerHorario() {
  if (horarioCache && Date.now() - horarioCacheTime < 2 * 60 * 1000) return horarioCache;
  var h = { apertura: '07:00', cierre: '21:00', descanso: [], cerrados: {} };
  try {
    var cfg = await apiGet('/api/config');
    var ok = /^\d{1,2}:\d{2}$/;
    if (cfg && cfg.horario && ok.test(cfg.horario.apertura || '') && ok.test(cfg.horario.cierre || '')) {
      h.apertura = cfg.horario.apertura; h.cierre = cfg.horario.cierre;
    }
    if (cfg && Array.isArray(cfg.diasDescanso)) h.descanso = cfg.diasDescanso.map(Number);
    if (cfg && Array.isArray(cfg.diasCerrados)) cfg.diasCerrados.forEach(function (d) { if (d && d.fecha) h.cerrados[d.fecha] = d.motivo || true; });
  } catch (e) {
    console.error('No se pudo leer el horario de atencion:', e.response ? e.response.status : e.message);
    if (horarioCache) return horarioCache;
  }
  horarioCache = h; horarioCacheTime = Date.now();
  console.log('🕐 Horario de atencion en uso: ' + h.apertura + ' a ' + h.cierre);
  return h;
}
// ¿Ese dia (AAAA-MM-DD) no abre el negocio? Devuelve null si abre, o un texto con el motivo.
var NOMBRES_DIA = ['domingo','lunes','martes','miercoles','jueves','viernes','sabado'];
function motivoCerrado(fecha, h) {
  if (h.cerrados && h.cerrados[fecha]) return h.cerrados[fecha] === true ? 'sin servicio ese dia' : String(h.cerrados[fecha]);
  var p = String(fecha).split('-');
  var dia = new Date(parseInt(p[0]), parseInt(p[1]) - 1, parseInt(p[2])).getDay();
  if (h.descanso && h.descanso.indexOf(dia) >= 0) return 'los ' + NOMBRES_DIA[dia] + 's descansamos';
  return null;
}
// La cita (1 hora) debe empezar desde la apertura y terminar a mas tardar al cierre
function fueraDeHorario(hhmm, h) {
  var m = aMinutos(hhmm);
  return m < aMinutos(h.apertura) || m + DURACION_CITA_MIN > aMinutos(h.cierre);
}
function textoHorario(h) { return horaBonita(h.apertura) + ' a ' + horaBonita(h.cierre); }
function mensajeHorario(h) {
  return 'Atendemos de *' + textoHorario(h) + '* ⏰\nLa ultima cita empieza a las *' +
         horaBonita(deMinutos(aMinutos(h.cierre) - DURACION_CITA_MIN)) + '* (cada cita dura 1 hora).\n¿Que hora dentro de ese horario?';
}

function aMinutos(hhmm) { var p = String(hhmm || '').split(':'); return parseInt(p[0]) * 60 + (parseInt(p[1]) || 0); }
function deMinutos(m) { return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); }
function horaBonita(hhmm) {
  var hh = Math.floor(aMinutos(hhmm) / 60), mm = String(aMinutos(hhmm) % 60).padStart(2, '0');
  return (hh > 12 ? hh - 12 : (hh || 12)) + ':' + mm + ' ' + (hh >= 12 ? 'pm' : 'am');
}
function yaPaso(fecha, minutos) {
  var ahora = ahoraMX();
  return fecha === formatFecha(ahora) && minutos <= ahora.getHours() * 60 + ahora.getMinutes();
}
function barberoLibre(citas, barberoId, minutos) {
  return !citas.some(function (c) {
    if (barberoId && String(c.barberoId || '') !== String(barberoId)) return false;
    return Math.abs(aMinutos(c.hora) - minutos) < DURACION_CITA_MIN;
  });
}

// Horas libres (en punto) de un dia: al menos un barbero libre. Si ya paso la hora, no se ofrecen.
async function libresDelDia(fecha) {
  var h = await obtenerHorario();
  if (motivoCerrado(fecha, h)) return [];
  var lista = await apiGet('/api/citas?fecha=' + fecha);
  var citas = (Array.isArray(lista) ? lista : []).filter(function (c) { return c.estado !== 'cancelado' && c.hora; });
  var barberos = [];
  try { barberos = await obtenerBarberos(); } catch (e) {}
  var libres = [];
  for (var m = aMinutos(h.apertura); m <= aMinutos(h.cierre) - DURACION_CITA_MIN; m += 60) {
    if (yaPaso(fecha, m)) continue;
    var libre = barberos.length
      ? barberos.some(function (b) { return barberoLibre(citas, b._id || b.id, m); })
      : barberoLibre(citas, '', m);
    if (libre) libres.push(deMinutos(m));
  }
  return libres;
}

// Si el negocio esta cerrado en este momento, texto de aviso con los horarios libres (hoy si aun no abre, o manana)
async function avisoCerrado() {
  try {
    var h = await obtenerHorario();
    var ahora = ahoraMX();
    var m = ahora.getHours() * 60 + ahora.getMinutes();
    var motHoy = motivoCerrado(formatFecha(ahora), h);
    if (motHoy) return '🚫 Hoy *no abrimos* (' + motHoy + '). Puedes agendar tu cita para otro dia 😊\n\n';
    if (m >= aMinutos(h.apertura) && m < aMinutos(h.cierre)) return '';   // abierto
    var cuando = 'hoy', fecha = formatFecha(ahora);
    if (m >= aMinutos(h.cierre)) {
      var man = ahoraMX(); man.setDate(man.getDate() + 1);
      cuando = 'manana'; fecha = formatFecha(man);
    }
    var motDia = motivoCerrado(fecha, h);
    var libres = await libresDelDia(fecha);
    var txt = '🕐 Por el momento *no estamos abiertos*. Atendemos de *' + textoHorario(h) + '*.\n\n' +
              '😊 Pero puedes *agendar tu cita desde ahora*.\n';
    if (motDia) {
      txt += '🚫 ' + (cuando === 'hoy' ? 'Hoy' : 'Manana') + ' no abrimos (' + motDia + '). Al agendar elige otro dia.\n';
    } else if (libres.length) {
      txt += '📅 Horarios disponibles ' + cuando + ' (' + formatFechaBonita(fecha) + '):\n' +
             libres.slice(0, 8).map(function (x) { return '• ' + horaBonita(x); }).join('\n') + '\n';
    } else {
      txt += '📅 Ya no hay horarios libres ' + cuando + '; al agendar puedes elegir otro dia.\n';
    }
    return txt + '\n';
  } catch (e) {
    console.error('No se pudo armar el aviso de cerrado:', e.response ? e.response.status : e.message);
    return '';
  }
}

// ¿Esta libre la hora pedida? Si no, devuelve los horarios libres (en punto) mas cercanos.
async function revisarHorario(datos, barberos) {
  var lista = await apiGet('/api/citas?fecha=' + datos.fecha);
  var citas = (Array.isArray(lista) ? lista : []).filter(function (c) { return c.estado !== 'cancelado' && c.hora; });
  var min = aMinutos(datos.hora);

  // Devuelve quien atenderia a esa hora (o null si no hay nadie libre)
  function quienLibre(m) {
    if (yaPaso(datos.fecha, m)) return null;
    if (datos.barberoId) return barberoLibre(citas, datos.barberoId, m) ? { id: datos.barberoId, nombre: datos.barberoNombre } : null;
    if (barberos && barberos.length) {
      for (var i = 0; i < barberos.length; i++) {
        var id = barberos[i]._id || barberos[i].id;
        if (barberoLibre(citas, id, m)) return { id: id, nombre: barberos[i].nombre };
      }
      return null;
    }
    return barberoLibre(citas, '', m) ? { id: '', nombre: datos.barberoNombre } : null;
  }

  var libre = quienLibre(min);
  if (libre) return { ok: true, barbero: libre };

  var libres = [];
  var hor = await obtenerHorario();
  for (var m = aMinutos(hor.apertura); m <= aMinutos(hor.cierre) - DURACION_CITA_MIN; m += 60) {
    if (m !== min && quienLibre(m)) libres.push(deMinutos(m));
  }
  libres.sort(function (a, b) { return Math.abs(aMinutos(a) - min) - Math.abs(aMinutos(b) - min); });
  libres = libres.slice(0, 6).sort();
  return { ok: false, libres: libres, pasada: yaPaso(datos.fecha, min) };
}

async function ofrecerHorarios(sock, jid, conv, r, seOcupo) {
  var d = conv.datos;
  var con = (d.barberoId && d.barberoNombre) ? ' con *' + d.barberoNombre + '*' : '';
  if (!r.libres.length) {
    conv.paso = 'pedir_fecha'; conversaciones.set(jid, conv);
    return enviar(sock, jid, '😕 Ese dia ya no hay horarios libres' + con + '.\n\n📅 ¿Quieres otra *fecha*? (ej. _manana_, _lunes_)');
  }
  conv.paso = 'elegir_horario';
  conv.datos.opciones = r.libres;
  conversaciones.set(jid, conv);
  var motivo = r.pasada ? 'Esa hora (*' + horaBonita(d.hora) + '*) ya paso ⏳'
                        : (seOcupo ? 'Ese horario (*' + horaBonita(d.hora) + '*) se acaba de ocupar 😕'
                                   : 'A las *' + horaBonita(d.hora) + '* ya esta ocupado' + con + ' 😕');
  var lista = r.libres.map(function (h, i) { return (i + 1) + '️⃣ ' + horaBonita(h); }).join('\n');
  return enviar(sock, jid,
    motivo + '\n\n✅ Horarios libres' + con + ':\n' + lista +
    '\n\nResponde con el *numero* o escribe otra hora.\n_Cada cita dura 1 hora._\nSi prefieres otro dia, escribe *otro dia*.');
}

// Revisa que la hora este libre; si lo esta muestra el resumen, si no ofrece otras horas
async function pasarAConfirmacion(sock, jid, conv) {
  var barberos = [];
  try { barberos = await obtenerBarberos(); } catch (e) {}
  var r;
  try {
    r = await revisarHorario(conv.datos, barberos);
  } catch (e) {
    // Si no se pudo consultar la agenda no se bloquea la cita
    console.error('No se pudo revisar la disponibilidad:', e.response ? e.response.status : e.message);
    r = { ok: true };
  }
  if (!r.ok) return ofrecerHorarios(sock, jid, conv, r, false);
  // "Cualquier barbero": se asigna el primero que este libre a esa hora
  if (r.barbero && r.barbero.id && !conv.datos.barberoId) {
    conv.datos.barberoId = r.barbero.id; conv.datos.barberoNombre = r.barbero.nombre;
  }
  conv.paso = 'confirmar'; conversaciones.set(jid, conv);
  return mostrarConfirmacion(sock, jid, conv.datos);
}

async function mostrarConfirmacion(sock, jid, datos) {
  var partes = datos.hora.split(':');
  var hh = parseInt(partes[0]), mm = partes[1];
  var p = hh >= 12 ? 'pm' : 'am';
  var h12 = hh > 12 ? hh - 12 : (hh || 12);
  return enviar(sock, jid,
    '📋 *Resumen:*\n\n' +
    '👤 *' + datos.nombre + '*\n' +
    '📅 ' + formatFechaBonita(datos.fecha) + '\n' +
    '⏰ ' + h12 + ':' + mm + ' ' + p + '\n' +
    '✂️ ' + (datos.barberoNombre || 'Sin asignar') + '\n' +
    '🕐 Duracion: 1 hora\n\n' +
    '¿Todo bien? Escribe *Si* para confirmar o *No* para cambiar.'
  );
}

async function enviar(sock, jid, texto) {
  try {
    console.log('📤 Enviando a:', jid);
    await sock.sendMessage(jid, { text: texto });
    console.log('✅ Enviado OK');
  } catch(e) {
    console.error('❌ Error al enviar:', e.message);
    // Intentar con formato alternativo
    try {
      var jidAlt = jid.replace('@s.whatsapp.net', '@lid');
      console.log('🔄 Reintentando con:', jidAlt);
      await sock.sendMessage(jidAlt, { text: texto });
      console.log('✅ Enviado OK (formato lid)');
    } catch(e2) {
      console.error('❌ Error también con lid:', e2.message);
    }
  }
}

// ── Iniciar bot ──────────────────────────────────────────────
let timerReconexion = null;
function reconectarEn(ms) {
  clearTimeout(timerReconexion);
  timerReconexion = setTimeout(function () { iniciarBot().catch(console.error); }, ms);
}

async function iniciarBot() {
  clearTimeout(timerReconexion);
  if (!estado.activo) return;     // apagado: no se conecta a WhatsApp

  // Nunca debe haber dos conexiones vivas: se cierra la anterior (sin que dispare reconexiones)
  if (sockActual) {
    try {
      sockActual.ev.removeAllListeners('connection.update');
      sockActual.ev.removeAllListeners('messages.upsert');
    } catch (e) {}
    try { sockActual.end(undefined); } catch (e) {}
    sockActual = null;
  }

  if (!fs.existsSync(CONFIG.AUTH_DIR)) fs.mkdirSync(CONFIG.AUTH_DIR, { recursive: true });

  const { state, saveCreds } = await useMultiFileAuthState(CONFIG.AUTH_DIR);
  const { version } = await fetchLatestBaileysVersion();
  console.log('Usando Baileys version:', version.join('.'));

  const sock = makeWASocket({
    version,
    auth: state,
    printQRInTerminal: false,   // el QR se imprime abajo (consola) y se muestra en el panel web
    logger: {
      level: 'silent',
      trace(){}, debug(){}, info(){}, warn(){},
      error(o, m) {
        if (typeof m === 'string' && /decrypt/i.test(m)) return;
        // Tras reconectar, si falla la sincronizacion inicial la conexion queda "viva" pero sin recibir
        // mensajes (el bot parece conectado y no contesta). Se reinicia la conexion, maximo 3 veces seguidas.
        if (typeof m === 'string' && /init queries/i.test(m)) {
          console.error('⚠️ Falló la sincronización inicial de WhatsApp.');
          if (intentosInit < 3 && estado.activo) {
            intentosInit++;
            console.log('🔄 Reiniciando la conexión (' + intentosInit + '/3) para que vuelva a recibir mensajes...');
            var s = sockActual;
            setTimeout(function () { try { if (s && s === sockActual) s.end(new Error('init-queries')); } catch (e) {} }, 1500);
          }
          return;
        }
        console.error(o, m);
      }, fatal: console.error,
      child(){ return this; }
    },
    browser: ['VillanosBarber', 'Chrome', '110.0'],
    connectTimeoutMs: 60000,
    defaultQueryTimeoutMs: 60000,
    keepAliveIntervalMs: 10000,
  });

  sockActual = sock;

  sock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
    if (sock !== sockActual) return;   // evento de un socket viejo

    if (qr) {
      estado.qr = qr;
      estado.conectado = false;
      if (!estado.qrDesde) estado.qrDesde = Date.now();
      console.log('\n📱 Escanea este QR con WhatsApp del negocio (o ábrelo en la página /qr):\n');
      qrcode.generate(qr, { small: true });
    }
    if (connection === 'close') {
      estado.conectado = false;
      var code = lastDisconnect?.error?.output?.statusCode;
      console.log('Conexion cerrada. Codigo:', code);

      if (!estado.activo) return;   // lo apagaron a propósito: no reconectar

      // Si nadie escanea el QR en 10 minutos, se apaga solo (evita intentos de vinculación sin fin)
      if (!state.creds.registered && estado.qrDesde && Date.now() - estado.qrDesde > 10 * 60 * 1000) {
        console.log('Nadie escaneó el QR en 10 minutos. Bot apagado.');
        detenerBot('Se apagó porque nadie escaneó el QR en 10 minutos. Pulsa «Activar» para intentarlo de nuevo.');
        return;
      }

      if (code === DisconnectReason.loggedOut) {
        // Se desvinculó desde el teléfono (o desde el panel): se borra la sesión y sale un QR nuevo
        console.log('Sesion cerrada. Se borra la sesion y se genera un QR nuevo...');
        reiniciarDesdeCero();
      } else if (code === DisconnectReason.connectionReplaced) {
        // Hay OTRO bot usando esta misma sesión (por ejemplo el de tu PC). No se pelean por ella.
        estado.qr = null;
        estado.aviso = 'Este WhatsApp se abrió en otro lugar (¿sigue encendido el bot de tu computadora?). ' +
                       'Apaga el otro y pulsa «Reintentar conexión».';
        estado.reconectable = true;
        console.log('⚠️ ' + estado.aviso);
      } else {
        console.log('Reconectando en 5 segundos...');
        reconectarEn(5000);
      }
    }
    if (connection === 'open') {
      estado.conectado = true;
      estado.qr = null;
      estado.qrDesde = null;
      estado.aviso = null;
      estado.reconectable = false;
      estado.numero = ((sock.user && sock.user.id) || '').split(':')[0].split('@')[0] || null;
      console.log('\n✅ Bot conectado — VillanosBarber listo!' + (estado.numero ? ' (+' + estado.numero + ')' : '') + '\n');
    }
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    intentosInit = 0;   // llegan mensajes: la conexión funciona
    if (type !== 'notify') return;
    for (var msg of messages) {
      if (msg.key.fromMe) continue;
      if (msg.key.remoteJid === 'status@broadcast') continue;
      if (msg.key.remoteJid.endsWith('@g.us')) continue;

      // Obtener JID real — @lid es ID interno, buscar número real en participant o pushName
      var jidRaw = msg.key.remoteJid;
      var jid = jidRaw;

      // Si es @lid, intentar obtener el número real del mensaje
      if (jidRaw.endsWith('@lid')) {
        // El número real puede estar en message.senderKeyDistributionMessage o en otros campos
        var numRaw = msg.key.participant ||
                     msg.message?.senderKeyDistributionMessage?.groupId ||
                     null;
        if (numRaw && !numRaw.endsWith('@lid')) {
          jid = numRaw;
        } else {
          // Extraer dígitos del lid y construir JID con código México
          var digits = jidRaw.replace('@lid','').replace(/\D/g,'');
          // El lid no es el número — necesitamos el número del pushName/notify
          var notify = msg.pushName || '';
          console.log('⚠️ JID @lid detectado. pushName:', notify, '| msg.key:', JSON.stringify(msg.key));
          // Mantener @lid por ahora para ver qué hay en los logs
        }
      }

      try {
        var numReal = ((msg.key.senderPn || '').split('@')[0] || (jidRaw.endsWith('@s.whatsapp.net') ? jidRaw.split('@')[0] : '')).replace(/\D/g, '');
        if (numReal.length >= 10) recordarContacto(numReal.slice(-10), jidRaw);
      } catch (e) {}

      var texto =
        msg.message?.conversation ||
        msg.message?.extendedTextMessage?.text || '';
      if (!texto) continue;

      console.log('📩 [' + jid + ']: ' + texto);
      try {
        await procesarMensaje(sock, jid, texto);
      } catch(e) {
        console.error('Error:', e);
        try { await enviar(sock, jid, '❌ Error interno. Intenta de nuevo.'); } catch(e2){}
      }
    }
  });
}

// ── Sesión: borrar y pedir un QR nuevo ───────────────────────
function reiniciarDesdeCero() {
  if (reiniciando) return;
  reiniciando = true;
  estado.conectado = false;
  estado.qr = null;
  estado.numero = null;
  estado.aviso = null;
  estado.reconectable = false;
  estado.qrDesde = null;
  try { fs.rmSync(CONFIG.AUTH_DIR, { recursive: true, force: true }); } catch (e) {}
  setTimeout(function () {
    reiniciando = false;
    iniciarBot().catch(console.error);   // solo arranca si el bot sigue activo
  }, 2000);
}

// Botón «Activar»: prende el bot (si no hay WhatsApp vinculado, aparece el QR)
function activarBot() {
  if (estado.activo && sockActual && (estado.conectado || estado.qr)) return;
  estado.aviso = null;
  estado.reconectable = false;
  estado.qrDesde = null;
  guardarActivo(true);
  iniciarBot().catch(console.error);
}

// Botón «Apagar»: cierra la conexión sin desvincular (al activar de nuevo entra sin QR)
function detenerBot(aviso) {
  guardarActivo(false);
  estado.conectado = false;
  estado.qr = null;
  estado.qrDesde = null;
  estado.reconectable = false;
  estado.aviso = typeof aviso === 'string' ? aviso : null;
  try { if (sockActual) sockActual.end(undefined); } catch (e) {}
}

// Botón «Desvincular» del panel
async function cerrarSesionWhatsApp() {
  try {
    if (sockActual && estado.conectado) await sockActual.logout();   // dispara loggedOut → reiniciarDesdeCero()
    else reiniciarDesdeCero();
  } catch (e) {
    console.error('Error al desvincular:', e.message);
    reiniciarDesdeCero();
  }
}

// Botón «Reintentar conexión» del panel
function reintentarConexion() {
  estado.aviso = null;
  estado.reconectable = false;
  estado.qrDesde = null;
  guardarActivo(true);
  iniciarBot().catch(console.error);
}

// ── Panel web del QR ─────────────────────────────────────────
var panelPassword = process.env.PANEL_PASSWORD;
if (!panelPassword) {
  panelPassword = crypto.randomBytes(9).toString('base64url');
  console.log('⚠️  No definiste PANEL_PASSWORD. Contraseña temporal del panel: ' + panelPassword);
  console.log('    (define PANEL_PASSWORD en tus variables de entorno para que no cambie)');
}
if (!process.env.BOT_KEY) {
  console.log('⚠️  No definiste BOT_KEY: la app de la barbería no podrá activar el bot ni mostrar el QR.');
}
// Envía un mensaje a un número cualquiera (recordatorios a barberos)
async function enviarATelefono(telefono, mensaje) {
  if (!estado.conectado || !sockActual) throw new Error('El bot no está conectado a WhatsApp');
  var d = String(telefono).replace(/\D/g, '');
  if (d.length < 10) throw new Error('El telefono "' + telefono + '" tiene menos de 10 digitos');
  var diez = d.slice(-10);                       // los 10 digitos del numero, sin lada de pais
  var variantes = ['521' + diez, '52' + diez];   // Mexico: con y sin el 1 de celular
  var jids = [];
  if (contactos[diez]) jids.push(contactos[diez]);   // el JID con el que ya nos escribio: el mas seguro
  for (var i = 0; i < variantes.length; i++) {
    try {
      var r = await sockActual.onWhatsApp(variantes[i]);
      if (r && r[0] && r[0].exists && jids.indexOf(r[0].jid) < 0) jids.push(r[0].jid);
    } catch (e) { console.log('⚠️ onWhatsApp(' + variantes[i] + ') fallo: ' + (e.message || e)); }
  }
  variantes.forEach(function (v) { var j = v + '@s.whatsapp.net'; if (jids.indexOf(j) < 0) jids.push(j); });
  var ultimo = null;
  for (var k = 0; k < jids.length; k++) {
    try {
      await sockActual.sendMessage(jids[k], { text: mensaje });
      console.log('📨 Mensaje a barbero enviado a ' + jids[k]);
      return;
    } catch (e) {
      ultimo = e;
      console.log('⚠️ No se pudo enviar a ' + jids[k] + ': ' + (e.message || e));
    }
  }
  throw new Error('WhatsApp rechazo el numero ' + diez + ' (' + (ultimo && ultimo.message || 'error') + '). Pidele al barbero que le escriba "hola" al bot desde ese WhatsApp y revisa que el numero sea correcto.');
}

iniciarPanel({
  estado: estado,
  usuario: process.env.PANEL_USER || 'admin',
  password: panelPassword,
  key: process.env.BOT_KEY || '',
  port: process.env.PORT || 3000,
  onLogout: cerrarSesionWhatsApp,
  onReconectar: reintentarConexion,
  onActivar: activarBot,
  onDetener: function () { detenerBot(); },
  onEnviar: enviarATelefono
});

// Arranque: se reconecta solo si estaba encendido antes del reinicio
estado.activo = leerActivoInicial();
console.log(estado.activo ? '🟢 Bot activo: conectando a WhatsApp…' : '⚪ Bot apagado: actívalo desde la app de la barbería (WhatsApp).');
iniciarBot().catch(console.error);

// Diagnostico al arrancar: confirma a que barberia se conecta el bot y que ve en ella
(async function diagnostico() {
  try {
    console.log('🔎 Diagnóstico: API_URL =', CONFIG.API_URL, '| usuario =', process.env.ADMIN_USER || 'admin (por defecto)');
    var bs = await apiGet('/api/barberos');
    console.log('🔎 Barberos que ve el bot:', Array.isArray(bs) ? bs.length + ' → ' + bs.map(function (b) { return b.nombre; }).join(', ') : 'respuesta rara: ' + String(bs).slice(0, 80));
    var hoy = formatFecha(ahoraMX());
    var cs = await apiGet('/api/citas?fecha=' + hoy);
    console.log('🔎 Fecha de hoy (México):', hoy, '| citas hoy en el sistema:', Array.isArray(cs) ? cs.length : '?');
  } catch (e) {
    console.error('🔎 Diagnóstico FALLÓ:', e.response ? e.response.status + ' ' + JSON.stringify(e.response.data) : e.message);
  }
})();
