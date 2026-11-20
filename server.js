const express = require('express');
const cors = require('cors');
const cron = require('node-cron');
const https = require('https');
const { MongoClient, ObjectId } = require('mongodb');

const app = express();
app.use(express.json());
app.use(cors({ origin: true, credentials: true }));
app.use(express.static('public'));

// ─── MongoDB ──────────────────────────────────────────────────────────────────
const MONGO_URI = process.env.MONGO_URI || '';
let db;

async function conectarDB() {
  if (!MONGO_URI) {
    console.error('❌ Falta la variable MONGO_URI en las variables de entorno');
    process.exit(1);
  }
  try {
    const client = new MongoClient(MONGO_URI);
    await client.connect();
    db = client.db('clinica');
    console.log('✅ Conectado a MongoDB Atlas');

    // Crear config inicial si no existe
    const cfg = await db.collection('config').findOne({ _id: 'principal' });
    if (!cfg) {
      await db.collection('config').insertOne({
        _id: 'principal',
        clinica: { nombre: 'Clínica Dental', direccion: '', telefono: '' },
        loginUsuario: 'admin',
        loginPassword: 'admin123',
        msg_dentista: '📅 Recordatorio: Tienes cita con *{paciente}* hoy a las *{hora}* ({minutos} min)',
        msg_paciente: 'Hola {nombre} 👋 Te recuerdo tu cita con {dentista} hoy {fecha} a las {hora}. ¡Te esperamos!',
        msg_llegada: '✅ Tu paciente *{paciente}* ya llegó para la cita de las {hora}.',
        minutos_aviso_dentista: 30,
        minutos_aviso_paciente: 60
      });
      console.log('📋 Configuración inicial creada');
    }
  } catch (err) {
    console.error('❌ Error conectando MongoDB:', err.message);
    process.exit(1);
  }
}

// ─── CallMeBot WhatsApp ───────────────────────────────────────────────────────
function enviarWA(telefono, apikey, mensaje) {
  return new Promise((resolve) => {
    if (!telefono || !apikey) return resolve({ ok: false, error: 'Sin teléfono o apikey' });
    const tel = telefono.replace(/\D/g, '');
    const url = `https://api.callmebot.com/whatsapp.php?phone=${tel}&apikey=${apikey}&text=${encodeURIComponent(mensaje)}`;
    https.get(url, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        console.log(`[WA] ✓ Enviado a ${telefono} (status ${res.statusCode})`);
        resolve({ ok: res.statusCode === 200 });
      });
    }).on('error', (err) => {
      console.error(`[WA] Error:`, err.message);
      resolve({ ok: false, error: err.message });
    });
  });
}

function linkWA(telefono, mensaje) {
  return `https://wa.me/${telefono.replace(/\D/g,'')}?text=${encodeURIComponent(mensaje)}`;
}

// ─── Scheduler ────────────────────────────────────────────────────────────────
// Corre cada minuto. Las fechas de cita se guardan como "YYYY-MM-DD" y hora como "HH:MM"
// Se construye la fecha en hora local del servidor (Render usa UTC).
// Para que coincida con México (UTC-6), restamos 6 horas al comparar,
// es decir: hora_cita_mexico = hora_cita_guardada, ahora_mexico = Date.now() - 6h
// Usamos offset fijo -6 (Zacatecas no usa horario de verano desde 2022).

const OFFSET_MEXICO_MS = 6 * 60 * 60 * 1000; // UTC-6

cron.schedule('* * * * *', async () => {
  if (!db) return;
  try {
    const cfg = await db.collection('config').findOne({ _id: 'principal' });
    if (!cfg) return;

    // "Ahora" en hora México (UTC-6)
    const ahoraMexico = new Date(Date.now() - OFFSET_MEXICO_MS);

    const citas = await db.collection('citas').find({ estado: { $ne: 'cancelada' } }).toArray();

    for (const cita of citas) {
      // La fecha está guardada como "YYYY-MM-DD" y hora como "HH:MM"
      // La construimos como si fuera hora México (sin conversión de zona)
      if (!cita.fecha || !cita.hora) continue;
      const [anio, mes, dia] = cita.fecha.split('-').map(Number);
      const [hora, minuto] = cita.hora.split(':').map(Number);
      // citaMexico es la fecha/hora de la cita interpretada en México
      const citaMexico = new Date(Date.UTC(anio, mes - 1, dia, hora, minuto, 0));

      const diffMin = Math.round((citaMexico - ahoraMexico) / 60000);

      const paciente = await db.collection('pacientes').findOne({ _id: new ObjectId(cita.pacienteId) });
      const dentista = await db.collection('dentistas').findOne({ _id: new ObjectId(cita.dentistaId) });
      if (!paciente || !dentista) continue;

      const minDen = cfg.minutos_aviso_dentista || 30;

      // ── Aviso al dentista ──────────────────────────────────────────────────
      if (diffMin >= 0 && diffMin <= minDen && !cita.aviso_dentista_enviado && dentista.telefono && dentista.callmebot_apikey) {
        const msg = (cfg.msg_dentista || '📅 Cita con *{paciente}* a las *{hora}*')
          .replace('{paciente}', paciente.nombre)
          .replace('{hora}', cita.hora)
          .replace('{fecha}', cita.fecha)
          .replace('{minutos}', diffMin)
          .replace('{dentista}', dentista.nombre);
        const r = await enviarWA(dentista.telefono, dentista.callmebot_apikey, msg);
        if (r.ok) {
          await db.collection('citas').updateOne({ _id: cita._id }, { $set: { aviso_dentista_enviado: true } });
          console.log(`[SCHEDULER] ✅ Aviso dentista → ${dentista.nombre} (${diffMin} min antes)`);
        }
      }

      // ── Aviso al paciente ──────────────────────────────────────────────────
      const minPac = cfg.minutos_aviso_paciente || 60;
      if (diffMin > 0 && diffMin <= minPac && !cita.aviso_paciente_enviado && paciente.telefono) {
        const msg = (cfg.msg_paciente || 'Hola {nombre}, tu cita es hoy a las {hora}')
          .replace('{nombre}', paciente.nombre)
          .replace('{dentista}', dentista.nombre)
          .replace('{fecha}', cita.fecha)
          .replace('{hora}', cita.hora);
        const apikey = cfg.paciente_apikey || dentista.callmebot_apikey;
        if (apikey) {
          const r = await enviarWA(paciente.telefono, apikey, msg);
          if (r.ok) {
            await db.collection('citas').updateOne({ _id: cita._id }, { $set: { aviso_paciente_enviado: true } });
            console.log(`[SCHEDULER] ✅ Aviso paciente → ${paciente.nombre} (${diffMin} min antes)`);
          }
        }
      }
    }
  } catch (err) {
    console.error('[SCHEDULER] Error:', err.message);
  }
});

// Keep-alive para Render gratuito (evita que el servidor se duerma)
cron.schedule('*/14 * * * *', () => {
  console.log('[KEEP-ALIVE] Servidor activo:', new Date().toLocaleTimeString());
});

// ─── API ──────────────────────────────────────────────────────────────────────

// ── Config ────────────────────────────────────────────────────────────────────
app.get('/api/config', async (req, res) => {
  try {
    const cfg = await db.collection('config').findOne({ _id: 'principal' });
    if (!cfg) return res.json({});
    // Devolver todo excepto _id interno de Mongo
    res.json({ ...cfg });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/config', async (req, res) => {
  try {
    await db.collection('config').updateOne(
      { _id: 'principal' },
      { $set: req.body },
      { upsert: true }
    );
    res.json({ ok: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Alias para compatibilidad con versión anterior
app.get('/api/config-mensajes', async (req, res) => {
  const cfg = await db.collection('config').findOne({ _id: 'principal' });
  res.json(cfg || {});
});
app.post('/api/config-mensajes', async (req, res) => {
  await db.collection('config').updateOne({ _id: 'principal' }, { $set: req.body }, { upsert: true });
  res.json({ ok: true });
});

// ── Dentistas ─────────────────────────────────────────────────────────────────
app.get('/api/dentistas', async (req, res) => {
  try {
    const lista = await db.collection('dentistas').find().toArray();
    res.json(lista.map(d => ({ ...d, id: d._id.toString() })));
  } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/dentistas', async (req, res) => {
  try {
    const { nombre, telefono, especialidad, callmebot_apikey, loginUsuario, loginPassword } = req.body;
    if (!nombre) return res.status(400).json({ error: 'Falta el nombre' });
    const result = await db.collection('dentistas').insertOne({
      nombre,
      telefono: telefono || '',
      especialidad: especialidad || '',
      callmebot_apikey: callmebot_apikey || '',
      loginUsuario: loginUsuario || '',
      loginPassword: loginPassword || '',
      activo: true,
      creado: new Date()
    });
    const nuevo = await db.collection('dentistas').findOne({ _id: result.insertedId });
    res.json({ ...nuevo, id: nuevo._id.toString() });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/dentistas/:id', async (req, res) => {
  try {
    const update = { ...req.body };
    if (!update.loginPassword) delete update.loginPassword;
    await db.collection('dentistas').updateOne({ _id: new ObjectId(req.params.id) }, { $set: update });
    const upd = await db.collection('dentistas').findOne({ _id: new ObjectId(req.params.id) });
    res.json({ ...upd, id: upd._id.toString() });
  } catch(e) { res.status(404).json({ error: 'No encontrado' }); }
});

app.delete('/api/dentistas/:id', async (req, res) => {
  try {
    await db.collection('dentistas').deleteOne({ _id: new ObjectId(req.params.id) });
    res.json({ ok: true });
  } catch(e) { res.status(404).json({ error: 'No encontrado' }); }
});

// ── Usuarios ──────────────────────────────────────────────────────────────────
app.get('/api/usuarios', async (req, res) => {
  try {
    const lista = await db.collection('usuarios').find({}).toArray();
    res.json(lista.map(u => ({
      id: u._id.toString(),
      nombre: u.nombre,
      loginUsuario: u.loginUsuario,
      loginPassword: u.loginPassword, // necesario para validar login en el cliente
      rol: u.rol,
      dentistaId: u.dentistaId ? u.dentistaId.toString() : null,
      activo: u.activo !== false
    })));
  } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/usuarios', async (req, res) => {
  try {
    const { nombre, loginUsuario, loginPassword, rol, dentistaId, activo } = req.body;
    if (!nombre || !loginUsuario || !loginPassword)
      return res.status(400).json({ error: 'nombre, loginUsuario y loginPassword son obligatorios' });
    const existe = await db.collection('usuarios').findOne({ loginUsuario });
    if (existe) return res.status(400).json({ error: 'Ese nombre de usuario ya existe' });
    const doc = {
      nombre,
      loginUsuario,
      loginPassword,
      rol: rol || 'dentista',
      dentistaId: dentistaId || null,
      activo: activo !== false,
      creadoEn: new Date()
    };
    const result = await db.collection('usuarios').insertOne(doc);
    res.json({ id: result.insertedId.toString(), ...doc });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/usuarios/:id', async (req, res) => {
  try {
    const update = { ...req.body };
    delete update.id;
    if (!update.loginPassword) delete update.loginPassword;
    await db.collection('usuarios').updateOne({ _id: new ObjectId(req.params.id) }, { $set: update });
    res.json({ ok: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/usuarios/:id', async (req, res) => {
  try {
    await db.collection('usuarios').deleteOne({ _id: new ObjectId(req.params.id) });
    res.json({ ok: true });
  } catch(e) { res.status(404).json({ error: 'No encontrado' }); }
});

// ── Pacientes ─────────────────────────────────────────────────────────────────
app.get('/api/pacientes', async (req, res) => {
  try {
    const lista = await db.collection('pacientes').find().toArray();
    res.json(lista.map(p => ({ ...p, id: p._id.toString() })));
  } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/pacientes', async (req, res) => {
  try {
    const result = await db.collection('pacientes').insertOne({ ...req.body, creado: new Date() });
    const nuevo = await db.collection('pacientes').findOne({ _id: result.insertedId });
    res.json({ ...nuevo, id: nuevo._id.toString() });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/pacientes/:id', async (req, res) => {
  try {
    await db.collection('pacientes').updateOne({ _id: new ObjectId(req.params.id) }, { $set: req.body });
    const upd = await db.collection('pacientes').findOne({ _id: new ObjectId(req.params.id) });
    res.json({ ...upd, id: upd._id.toString() });
  } catch(e) { res.status(404).json({ error: 'No encontrado' }); }
});

app.delete('/api/pacientes/:id', async (req, res) => {
  try {
    await db.collection('pacientes').deleteOne({ _id: new ObjectId(req.params.id) });
    await db.collection('citas').deleteMany({ pacienteId: req.params.id });
    res.json({ ok: true });
  } catch(e) { res.status(404).json({ error: 'No encontrado' }); }
});

// ── Citas ─────────────────────────────────────────────────────────────────────
app.get('/api/citas', async (req, res) => {
  try {
    const lista = await db.collection('citas').find().toArray();
    res.json(lista.map(c => ({ ...c, id: c._id.toString() })));
  } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/citas', async (req, res) => {
  try {
    const result = await db.collection('citas').insertOne({
      ...req.body,
      estado: req.body.estado || 'pendiente',
      aviso_dentista_enviado: false,
      aviso_paciente_enviado: false,
      paciente_llego: false,
      creado: new Date()
    });
    const nueva = await db.collection('citas').findOne({ _id: result.insertedId });
    res.json({ ...nueva, id: nueva._id.toString() });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/citas/:id', async (req, res) => {
  try {
    await db.collection('citas').updateOne({ _id: new ObjectId(req.params.id) }, { $set: req.body });
    const upd = await db.collection('citas').findOne({ _id: new ObjectId(req.params.id) });
    res.json({ ...upd, id: upd._id.toString() });
  } catch(e) { res.status(404).json({ error: 'No encontrada' }); }
});

app.delete('/api/citas/:id', async (req, res) => {
  try {
    await db.collection('citas').deleteOne({ _id: new ObjectId(req.params.id) });
    res.json({ ok: true });
  } catch(e) { res.status(404).json({ error: 'No encontrada' }); }
});

// ── Tratamientos ──────────────────────────────────────────────────────────────
app.get('/api/tratamientos/:pacienteId', async (req, res) => {
  try {
    const lista = await db.collection('tratamientos').find({ pacienteId: req.params.pacienteId }).toArray();
    res.json(lista.map(t => ({ ...t, id: t._id.toString() })));
  } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/tratamientos', async (req, res) => {
  try {
    const result = await db.collection('tratamientos').insertOne({ ...req.body, creado: new Date() });
    const nuevo = await db.collection('tratamientos').findOne({ _id: result.insertedId });
    res.json({ ...nuevo, id: nuevo._id.toString() });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/tratamientos/:id', async (req, res) => {
  try {
    await db.collection('tratamientos').updateOne({ _id: new ObjectId(req.params.id) }, { $set: req.body });
    const upd = await db.collection('tratamientos').findOne({ _id: new ObjectId(req.params.id) });
    res.json({ ...upd, id: upd._id.toString() });
  } catch(e) { res.status(404).json({ error: 'No encontrado' }); }
});

app.delete('/api/tratamientos/:id', async (req, res) => {
  try {
    await db.collection('tratamientos').deleteOne({ _id: new ObjectId(req.params.id) });
    res.json({ ok: true });
  } catch(e) { res.status(404).json({ error: 'No encontrado' }); }
});

// ── Radiografías ──────────────────────────────────────────────────────────────
app.get('/api/radiografias/:pacienteId', async (req, res) => {
  try {
    const lista = await db.collection('radiografias').find({ pacienteId: req.params.pacienteId }).toArray();
    res.json(lista.map(r => ({ ...r, id: r._id.toString() })));
  } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/radiografias', async (req, res) => {
  try {
    const result = await db.collection('radiografias').insertOne({ ...req.body, subido: new Date() });
    const nuevo = await db.collection('radiografias').findOne({ _id: result.insertedId });
    res.json({ ...nuevo, id: nuevo._id.toString() });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/radiografias/:id', async (req, res) => {
  try {
    await db.collection('radiografias').deleteOne({ _id: new ObjectId(req.params.id) });
    res.json({ ok: true });
  } catch(e) { res.status(404).json({ error: 'No encontrado' }); }
});

// ── Notificaciones manuales ───────────────────────────────────────────────────
app.post('/api/notificar/:citaId', async (req, res) => {
  try {
    const cita = await db.collection('citas').findOne({ _id: new ObjectId(req.params.citaId) });
    if (!cita) return res.status(404).json({ error: 'No encontrada' });
    const paciente = await db.collection('pacientes').findOne({ _id: new ObjectId(cita.pacienteId) });
    const dentista = await db.collection('dentistas').findOne({ _id: new ObjectId(cita.dentistaId) });
    const cfg = await db.collection('config').findOne({ _id: 'principal' });
    const tipo = req.body.tipo || 'llegada';
    const resultados = [];

    if (tipo === 'llegada' && dentista?.telefono && dentista?.callmebot_apikey) {
      const msg = (cfg.msg_llegada || '✅ *{paciente}* llegó para la cita de las {hora}')
        .replace('{paciente}', paciente?.nombre || 'Paciente')
        .replace('{hora}', cita.hora)
        .replace('{dentista}', dentista.nombre);
      const r = await enviarWA(dentista.telefono, dentista.callmebot_apikey, msg);
      resultados.push({ destino: 'dentista', ...r });
      await db.collection('citas').updateOne({ _id: cita._id }, { $set: { paciente_llego: true } });
    }

    if (tipo === 'recordatorio_dentista' && dentista?.telefono && dentista?.callmebot_apikey) {
      const msg = (cfg.msg_dentista || '📅 Cita con *{paciente}* a las *{hora}*')
        .replace('{paciente}', paciente?.nombre || 'Paciente')
        .replace('{hora}', cita.hora).replace('{fecha}', cita.fecha)
        .replace('{minutos}', 'Manual').replace('{dentista}', dentista.nombre);
      const r = await enviarWA(dentista.telefono, dentista.callmebot_apikey, msg);
      resultados.push({ destino: 'dentista', ...r });
    }

    if (tipo === 'recordatorio_paciente' && paciente?.telefono) {
      const msg = (cfg.msg_paciente || 'Hola {nombre}, tu cita es hoy a las {hora}')
        .replace('{nombre}', paciente.nombre)
        .replace('{dentista}', dentista?.nombre || 'tu dentista')
        .replace('{fecha}', cita.fecha).replace('{hora}', cita.hora);
      const apikey = cfg.paciente_apikey || dentista?.callmebot_apikey;
      if (apikey) {
        const r = await enviarWA(paciente.telefono, apikey, msg);
        resultados.push({ destino: 'paciente', ...r });
      } else {
        resultados.push({ destino: 'paciente_manual', ok: true, link: linkWA(paciente.telefono, msg), mensaje: msg });
      }
    }

    res.json({ ok: true, resultados });
  } catch(err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/wa-link/:citaId', async (req, res) => {
  try {
    const cita = await db.collection('citas').findOne({ _id: new ObjectId(req.params.citaId) });
    if (!cita) return res.status(404).json({ error: 'No encontrada' });
    const paciente = await db.collection('pacientes').findOne({ _id: new ObjectId(cita.pacienteId) });
    const dentista = await db.collection('dentistas').findOne({ _id: new ObjectId(cita.dentistaId) });
    const cfg = await db.collection('config').findOne({ _id: 'principal' });
    if (!paciente?.telefono) return res.status(400).json({ error: 'Sin teléfono' });
    const msg = (cfg.msg_paciente || 'Hola {nombre}, tu cita es hoy a las {hora}')
      .replace('{nombre}', paciente.nombre)
      .replace('{dentista}', dentista?.nombre || 'tu dentista')
      .replace('{fecha}', cita.fecha).replace('{hora}', cita.hora);
    res.json({ link: linkWA(paciente.telefono, msg), mensaje: msg });
  } catch(err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Exportar CSV ──────────────────────────────────────────────────────────────
app.get('/api/export', async (req, res) => {
  try {
    const citas = await db.collection('citas').find().toArray();
    const pacientes = await db.collection('pacientes').find().toArray();
    const dentistas = await db.collection('dentistas').find().toArray();
    let csv = 'Fecha,Hora,Paciente,Dentista,Estado,Llegó,Notas\n';
    citas.forEach(c => {
      const pac = pacientes.find(p => p._id.toString() === c.pacienteId);
      const den = dentistas.find(d => d._id.toString() === c.dentistaId);
      csv += `"${c.fecha}","${c.hora}","${pac?.nombre||'?'}","${den?.nombre||'?'}","${c.estado}","${c.paciente_llego?'Sí':'No'}","${(c.notas||'').replace(/"/g,"'")}"\n`;
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="clinica.csv"');
    res.send('﻿' + csv);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ─── Arranque ─────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
conectarDB().then(() => {
  app.listen(PORT, () => {
    console.log(`\n${'═'.repeat(50)}`);
    console.log(`  ✅  Clínica Dental en: http://localhost:${PORT}`);
    console.log(`  🗄️   Base de datos: MongoDB Atlas`);
    console.log(`  📱  WhatsApp: CallMeBot`);
    console.log(`  ⏰  Scheduler activo (UTC-6 México)`);
    console.log(`${'═'.repeat(50)}\n`);
  });
});