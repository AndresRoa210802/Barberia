/**
 * Panel web del bot — muestra el QR de WhatsApp y el estado de la conexión.
 *
 *   GET  /qr                  → página con el QR (pide usuario y contraseña)
 *   GET  /qr/estado           → JSON con el estado (la página lo consulta cada 2 s)
 *   POST /qr/cerrar-sesion    → desvincula el WhatsApp actual y genera un QR nuevo
 *   POST /qr/reconectar       → reintenta la conexión
 *   GET  /health              → "ok" (sin contraseña, para el monitoreo del servidor)
 *
 * Solo usa módulos de Node + el paquete "qrcode". La contraseña va por HTTP Basic.
 */

const http   = require('http');
const crypto = require('crypto');
const QRCode = require('qrcode');

function iguales(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

const PAGINA = `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex,nofollow">
<meta name="theme-color" content="#0f0f0f">
<title>WhatsApp — VillanosBarber</title>
<style>
  :root { --bg:#0f0f0f; --card:#1a1a1a; --borde:#2e2e2e; --txt:#f2efe9; --txt2:#9a958a;
          --oro:#d4a853; --ok:#3ecf8e; --mal:#ef5b5b; }
  * { box-sizing: border-box; }
  body { margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center;
         background:var(--bg); color:var(--txt);
         font-family:system-ui,-apple-system,'Segoe UI',sans-serif;
         padding:max(16px,env(safe-area-inset-top)) max(16px,env(safe-area-inset-right))
                 max(16px,env(safe-area-inset-bottom)) max(16px,env(safe-area-inset-left)); }
  .caja { width:100%; max-width:400px; background:var(--card); border:1px solid var(--borde);
          border-radius:16px; padding:28px 22px; text-align:center; }
  h1 { margin:0 0 4px; font-size:20px; color:var(--oro); }
  .sub { color:var(--txt2); font-size:14px; margin:0 0 20px; }
  .estado { display:inline-flex; align-items:center; gap:8px; padding:6px 14px; border-radius:999px;
            font-size:13px; font-weight:600; background:#262626; margin-bottom:18px; }
  .punto { width:9px; height:9px; border-radius:50%; background:var(--txt2); }
  .ok .punto { background:var(--ok); } .ok { color:var(--ok); }
  .esp .punto { background:var(--oro); animation:pulso 1.2s infinite; } .esp { color:var(--oro); }
  .mal .punto { background:var(--mal); } .mal { color:var(--mal); }
  @keyframes pulso { 50% { opacity:.3; } }
  #qr { background:#fff; border-radius:12px; padding:10px; display:inline-block; line-height:0; }
  #qr img { width:min(300px,72vw); height:min(300px,72vw); }
  ol { text-align:left; color:var(--txt2); font-size:14px; line-height:1.6; padding-left:20px; margin:18px 0 0; }
  .grande { font-size:54px; line-height:1; margin:8px 0 10px; }
  .num { font-size:18px; font-weight:600; margin:0 0 4px; }
  .aviso { background:#2a1d1d; border:1px solid #5a2e2e; color:#f0b4b4; border-radius:10px;
           padding:10px 12px; font-size:13px; margin:0 0 16px; text-align:left; }
  button { font:inherit; cursor:pointer; border-radius:10px; padding:11px 16px; border:1px solid var(--borde);
           background:#262626; color:var(--txt); margin-top:18px; width:100%; }
  button.peligro { color:var(--mal); border-color:#5a2e2e; background:transparent; }
  button.oro { background:var(--oro); color:#111; border-color:var(--oro); font-weight:700; }
  button:disabled { opacity:.5; cursor:default; }
  .pie { color:var(--txt2); font-size:12px; margin-top:14px; }
</style>
</head>
<body>
<main class="caja">
  <h1>💈 VillanosBarber</h1>
  <p class="sub">Conexión del bot de WhatsApp</p>
  <div id="vista"><div class="estado esp"><span class="punto"></span>Cargando…</div></div>
  <div class="pie" id="pie"></div>
</main>
<script>
(function () {
  var vista = document.getElementById('vista');
  var pie   = document.getElementById('pie');
  var ultimo = '';

  function pintar(e) {
    var html = '';
    if (e.aviso) html += '<div class="aviso">' + esc(e.aviso) + '</div>';

    if (e.activo === false) {
      html += '<div class="estado mal"><span class="punto"></span>Bot apagado</div>' +
              '<p class="sub">El bot no está conectado a WhatsApp.</p>' +
              '<button class="oro" id="btnActivar">Activar WhatsApp</button>';
    } else if (e.conectado) {
      html += '<div class="estado ok"><span class="punto"></span>Conectado</div>' +
              '<div class="grande">✅</div>' +
              '<p class="num">' + (e.numero ? '+' + esc(e.numero) : 'WhatsApp vinculado') + '</p>' +
              '<p class="sub">El bot está recibiendo mensajes.</p>' +
              '<button class="peligro" id="btnSalir">Desvincular / cambiar de número</button>' +
              '<button id="btnDetener">Apagar el bot</button>';
    } else if (e.qr) {
      html += '<div class="estado esp"><span class="punto"></span>Esperando que escanees el QR</div><br>' +
              '<div id="qr"><img alt="Código QR de WhatsApp" src="' + e.qr + '"></div>' +
              '<ol><li>Abre WhatsApp en el teléfono del negocio</li>' +
              '<li>Toca <b>Dispositivos vinculados</b></li>' +
              '<li>Toca <b>Vincular un dispositivo</b> y escanea este código</li></ol>' +
              '<button id="btnDetener">Cancelar</button>';
    } else if (e.reconectable) {
      html += '<div class="estado mal"><span class="punto"></span>Desconectado</div>' +
              '<button class="oro" id="btnReco">Reintentar conexión</button>';
    } else {
      html += '<div class="estado esp"><span class="punto"></span>Conectando con WhatsApp…</div>' +
              '<p class="sub">En unos segundos aparece el código QR.</p>';
    }

    // Solo se repinta si algo cambió (así no parpadea ni se pierde el clic)
    if (html !== ultimo) { vista.innerHTML = html; ultimo = html; enlazar(); }
    pie.textContent = 'Actualizado ' + new Date().toLocaleTimeString('es-MX');
  }

  function enlazar() {
    var s = document.getElementById('btnSalir');
    if (s) s.onclick = function () {
      if (!confirm('¿Desvincular este WhatsApp? El bot dejará de responder hasta que escanees un QR nuevo.')) return;
      s.disabled = true; accion('/qr/cerrar-sesion');
    };
    var r = document.getElementById('btnReco');
    if (r) r.onclick = function () { r.disabled = true; accion('/qr/reconectar'); };
    var a = document.getElementById('btnActivar');
    if (a) a.onclick = function () { a.disabled = true; accion('/qr/activar'); };
    var d = document.getElementById('btnDetener');
    if (d) d.onclick = function () { d.disabled = true; accion('/qr/detener'); };
  }

  function accion(ruta) {
    fetch(ruta, { method: 'POST', headers: { 'X-Requested-With': 'panel' } })
      .then(function () { setTimeout(consultar, 1500); })
      .catch(function () {});
  }

  function esc(t) {
    return String(t).replace(/[&<>"']/g, function (c) {
      return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c];
    });
  }

  function consultar() {
    fetch('/qr/estado', { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw 0; return r.json(); })
      .then(pintar)
      .catch(function () {
        pintar({ aviso: 'Sin conexión con el servidor del bot. Reintentando…' });
      });
  }

  consultar();
  setInterval(consultar, 2000);
})();
</script>
</body>
</html>`;

function iniciarPanel(opts) {
  const estado      = opts.estado;
  const usuario     = opts.usuario || 'admin';
  const password    = opts.password;
  const port        = opts.port || 3000;
  const onLogout    = opts.onLogout    || function () {};
  const onReconectar = opts.onReconectar || function () {};
  const onActivar   = opts.onActivar   || function () {};
  const onDetener   = opts.onDetener   || function () {};
  const onEnviar    = opts.onEnviar    || null;   // async (telefono, mensaje) para avisos a barberos
  const key         = opts.key || '';   // clave para que el servidor de la barbería controle el bot

  // Frena a quien intente adivinar la contraseña: 10 fallos / 15 min por IP
  const fallos = new Map();
  function bloqueado(ip) {
    const f = fallos.get(ip);
    if (!f) return false;
    if (Date.now() - f.desde > 15 * 60 * 1000) { fallos.delete(ip); return false; }
    return f.n >= 10;
  }
  function anotarFallo(ip) {
    const f = fallos.get(ip);
    if (!f || Date.now() - f.desde > 15 * 60 * 1000) fallos.set(ip, { n: 1, desde: Date.now() });
    else f.n++;
  }

  // Cache del PNG del QR (se regenera solo cuando WhatsApp emite uno nuevo)
  let qrTexto = null, qrImagen = null;
  async function qrComoImagen() {
    if (!estado.qr) return null;
    if (estado.qr !== qrTexto) {
      qrImagen = await QRCode.toDataURL(estado.qr, { margin: 1, width: 320, errorCorrectionLevel: 'M' });
      qrTexto = estado.qr;
    }
    return qrImagen;
  }

  // Acceso por clave (x-bot-key): lo usa el servidor de la barbería, nunca el navegador
  function porClave(req) {
    const k = req.headers['x-bot-key'];
    return !!key && typeof k === 'string' && iguales(k, key);
  }

  function autorizado(req) {
    if (porClave(req)) return true;
    const h = req.headers['authorization'] || '';
    if (!h.startsWith('Basic ')) return false;
    const txt = Buffer.from(h.slice(6), 'base64').toString('utf8');
    const i = txt.indexOf(':');
    if (i < 0) return false;
    const u = txt.slice(0, i), p = txt.slice(i + 1);
    // Se comparan los dos para que no se pueda saber cuál falló
    const okU = iguales(u, usuario), okP = iguales(p, password);
    return okU && okP;
  }

  function cabeceras(extra) {
    return Object.assign({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer'
    }, extra || {});
  }

  const servidor = http.createServer(async function (req, res) {
    try {
      const ruta = (req.url || '/').split('?')[0];
      const ip = req.headers['x-forwarded-for']
        ? String(req.headers['x-forwarded-for']).split(',')[0].trim()
        : req.socket.remoteAddress;

      // Sin contraseña: solo para que el servidor/hosting sepa que el proceso vive
      if (ruta === '/health') {
        res.writeHead(200, cabeceras({ 'Content-Type': 'text/plain' }));
        return res.end('ok');
      }

      if (bloqueado(ip)) {
        res.writeHead(429, cabeceras({ 'Content-Type': 'text/plain; charset=utf-8' }));
        return res.end('Demasiados intentos. Espera 15 minutos.');
      }
      if (!autorizado(req)) {
        if (req.headers['authorization'] || req.headers['x-bot-key']) anotarFallo(ip);
        res.writeHead(401, cabeceras({
          'WWW-Authenticate': 'Basic realm="VillanosBarber Bot", charset="UTF-8"',
          'Content-Type': 'text/plain; charset=utf-8'
        }));
        return res.end('Acceso restringido');
      }

      if (req.method === 'GET' && (ruta === '/' || ruta === '/qr')) {
        res.writeHead(200, cabeceras({ 'Content-Type': 'text/html; charset=utf-8' }));
        return res.end(PAGINA);
      }

      if (req.method === 'GET' && ruta === '/qr/estado') {
        const body = {
          activo: estado.activo !== false,
          conectado: !!estado.conectado,
          numero: estado.numero || null,
          qr: estado.conectado ? null : await qrComoImagen(),
          aviso: estado.aviso || null,
          reconectable: !!estado.reconectable
        };
        res.writeHead(200, cabeceras({ 'Content-Type': 'application/json' }));
        return res.end(JSON.stringify(body));
      }

      // Envío de un mensaje (solo servidor a servidor, con clave): recordatorios a barberos
      if (req.method === 'POST' && ruta === '/enviar') {
        if (!porClave(req) || !onEnviar) {
          res.writeHead(403, cabeceras({ 'Content-Type': 'application/json' }));
          return res.end('{"ok":false,"error":"Prohibido"}');
        }
        let cuerpo = '';
        let grande = false;
        await new Promise(function (ok) {
          req.on('data', function (c) { cuerpo += c; if (cuerpo.length > 5000) { grande = true; req.destroy(); ok(); } });
          req.on('end', ok);
          req.on('error', ok);
        });
        if (grande) return;
        let datos = {};
        try { datos = JSON.parse(cuerpo || '{}'); } catch (e) {}
        const tel = String(datos.telefono || ''), msg = String(datos.mensaje || '').slice(0, 1500);
        if (!tel || !msg) {
          res.writeHead(400, cabeceras({ 'Content-Type': 'application/json' }));
          return res.end('{"ok":false,"error":"Faltan telefono o mensaje"}');
        }
        try {
          await onEnviar(tel, msg);
          console.log('📨 Mensaje enviado a un barbero (' + tel.slice(-4).padStart(tel.length, '*') + ')');
          res.writeHead(200, cabeceras({ 'Content-Type': 'application/json' }));
          return res.end('{"ok":true}');
        } catch (e) {
          console.log('📵 No se pudo enviar el mensaje al barbero: ' + (e.message || e));
          res.writeHead(503, cabeceras({ 'Content-Type': 'application/json' }));
          return res.end(JSON.stringify({ ok: false, error: e.message || 'No se pudo enviar' }));
        }
      }

      const acciones = {
        '/qr/cerrar-sesion': onLogout,
        '/qr/reconectar': onReconectar,
        '/qr/activar': onActivar,
        '/qr/detener': onDetener
      };
      if (req.method === 'POST' && acciones[ruta]) {
        // Defensa contra CSRF: desde el navegador se exige este encabezado, que otro sitio
        // no puede mandar sin permiso. Las llamadas con clave (servidor a servidor) no lo necesitan.
        if (!porClave(req) && req.headers['x-requested-with'] !== 'panel') {
          res.writeHead(403, cabeceras({ 'Content-Type': 'text/plain' }));
          return res.end('Prohibido');
        }
        acciones[ruta]();
        res.writeHead(200, cabeceras({ 'Content-Type': 'application/json' }));
        return res.end('{"ok":true}');
      }

      res.writeHead(404, cabeceras({ 'Content-Type': 'text/plain' }));
      res.end('No encontrado');
    } catch (e) {
      console.error('Panel QR error:', e.message);
      try { res.writeHead(500, cabeceras({ 'Content-Type': 'text/plain' })); res.end('Error'); } catch (e2) {}
    }
  });

  servidor.listen(port, function () {
    console.log('🌐 Panel del QR en el puerto ' + port + '  →  /qr  (usuario: ' + usuario + ')');
  });
  return servidor;
}

module.exports = { iniciarPanel };
