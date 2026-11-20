# 🧠 Clínica de Psicología — Sistema Multi-Psicólogo

Sistema completo para clínicas con varios psicólogos, gestión de pacientes y avisos automáticos a WhatsApp individuales.

---

## Instalación

1. Descarga y extrae la carpeta `clinica`
2. Abre la carpeta en VS Code
3. En la terminal (`Ctrl + Ñ`):
```bash
npm install
npm start
```
4. Abre: **http://localhost:3000**

---

## Primer acceso

| Campo | Valor |
|-------|-------|
| Usuario | `admin` |
| Contraseña | `admin123` |

⚠️ **Cambia la contraseña** en Configuración al entrar por primera vez.

---

## Flujo de uso

### Admin:
1. Entra con admin/admin123
2. Ve a **Psicólogos** → agrega cada psicólogo con nombre, teléfono y usuario/contraseña
3. Ve a **WhatsApp** → da clic en "Escanear QR" para cada psicólogo
4. Cada psicólogo abre WhatsApp en su celular → Dispositivos vinculados → escanea el QR
5. Ya puede registrar pacientes y agendar citas seleccionando psicólogo y paciente

### Psicólogo (vista propia):
1. Entra con su usuario y contraseña
2. Ve solo sus citas y sus pacientes asignados
3. Puede agendar citas, marcar llegadas y enviar avisos

---

## WhatsApp — cómo conectar cada psicólogo

Cada psicólogo tiene su propio QR:

```
http://localhost:3000/qr/[ID_DEL_PSICOLOGO]
```

El admin ve todos los estados en la pestaña **WhatsApp**.

Los mensajes de aviso salen **desde el WhatsApp del psicólogo** al que pertenece la cita.

---

## Tipos de aviso automático

| Cuándo | A quién | Desde |
|--------|---------|-------|
| X min antes de la cita | Al psicólogo | Su propio WA |
| X min antes de la cita | Al paciente | WA del psicólogo asignado |
| Botón "Llegó" en la app | Al psicólogo | Su propio WA |

---

## Variables en los mensajes

| Variable | Valor |
|----------|-------|
| `{paciente}` | Nombre del paciente |
| `{nombre}` | Nombre del paciente |
| `{psicologo}` | Nombre del psicólogo |
| `{hora}` | Hora de la cita |
| `{fecha}` | Fecha de la cita |
| `{minutos}` | Minutos de anticipación |

---

## Estructura del proyecto

```
clinica/
├── server.js          ← Servidor Node.js + auth + scheduler
├── package.json
├── data/
│   ├── db.json               ← Base de datos
│   ├── wa-session-[ID]/      ← Sesión WA de cada psicólogo
├── public/
│   ├── index.html
│   ├── css/style.css
│   └── js/app.js
```
