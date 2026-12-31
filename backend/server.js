const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');

const app = express();
app.use(cors());
app.use(express.json());

const MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/mediqueue';
mongoose.connect(MONGO_URI).catch(err => console.log('DB standby:', err.message));

const Appointment = mongoose.model('Appointment', new mongoose.Schema({
  patientName: String,
  doctor: String,
  tokenNumber: { type: Number, unique: true },
  status: { type: String, default: 'Waiting' },
  startedAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now }
}));

const SLOT_DURATION_SECS = 30;
const SLOT_DURATION_MS = SLOT_DURATION_SECS * 1000;
let fallbackQueue = [];

async function syncAndRecalculateMongo() {
  let list = await Appointment.find().sort({ tokenNumber: 1 });
  const now = Date.now();

  // Auto-complete active consultation once 30 seconds have elapsed
  for (let doc of list) {
    if (
      doc.status === 'In Consultation' &&
      doc.startedAt &&
      now - new Date(doc.startedAt).getTime() >= SLOT_DURATION_MS
    ) {
      doc.status = 'Completed';
      await doc.save();
    }
  }

  // Re-fetch and promote Next Up -> In Consultation, Waiting -> Next Up
  list = await Appointment.find().sort({ tokenNumber: 1 });
  let activeIndex = 0;
  const result = [];

  for (let doc of list) {
    const obj = doc.toObject();
    if (doc.status === 'Completed') {
      obj.estimatedWaitSecs = 0;
      result.push(obj);
      continue;
    }

    if (activeIndex === 0) {
      if (doc.status !== 'In Consultation' || !doc.startedAt) {
        doc.status = 'In Consultation';
        doc.startedAt = new Date();
        await doc.save();
      }
      obj.status = 'In Consultation';
      obj.startedAt = doc.startedAt;
      obj.estimatedWaitSecs = 0;
    } else if (activeIndex === 1) {
      if (doc.status !== 'Next Up') {
        doc.status = 'Next Up';
        await doc.save();
      }
      obj.status = 'Next Up';
      obj.estimatedWaitSecs = SLOT_DURATION_SECS;
    } else {
      if (doc.status !== 'Waiting') {
        doc.status = 'Waiting';
        await doc.save();
      }
      obj.status = 'Waiting';
      obj.estimatedWaitSecs = activeIndex * SLOT_DURATION_SECS;
    }
    activeIndex++;
    result.push(obj);
  }
  return result;
}

function syncFallbackQueue() {
  const now = Date.now();
  fallbackQueue = fallbackQueue.map(p => {
    if (
      p.status === 'In Consultation' &&
      p.startedAt &&
      now - new Date(p.startedAt).getTime() >= SLOT_DURATION_MS
    ) {
      return { ...p, status: 'Completed' };
    }
    return p;
  });

  let activeIndex = 0;
  fallbackQueue = fallbackQueue.map(p => {
    if (p.status === 'Completed') return { ...p, estimatedWaitSecs: 0 };
    if (activeIndex === 0) {
      const updated = {
        ...p,
        status: 'In Consultation',
        startedAt: p.startedAt || new Date(),
        estimatedWaitSecs: 0
      };
      activeIndex++;
      return updated;
    }
    if (activeIndex === 1) {
      activeIndex++;
      return { ...p, status: 'Next Up', estimatedWaitSecs: SLOT_DURATION_SECS };
    }
    const wait = activeIndex * SLOT_DURATION_SECS;
    activeIndex++;
    return { ...p, status: 'Waiting', estimatedWaitSecs: wait };
  });
  return fallbackQueue;
}

app.post('/api/appointments', async (req, res) => {
  try {
    if (mongoose.connection.readyState === 1) {
      // Safely generate next sequential token number without duplicate collisions
      let saved = null;
      let attempts = 0;
      while (!saved && attempts < 5) {
        const last = await Appointment.findOne().sort({ tokenNumber: -1 });
        const nextToken = last && last.tokenNumber ? last.tokenNumber + 1 : 101;
        try {
          saved = await Appointment.create({
            patientName: req.body.patientName,
            doctor: req.body.doctor,
            tokenNumber: nextToken,
            status: 'Waiting'
          });
        } catch (dupErr) {
          if (dupErr.code === 11000) attempts++;
          else throw dupErr;
        }
      }
      const updated = await syncAndRecalculateMongo();
      const created = updated.find(u => u._id.toString() === saved._id.toString()) || saved;
      return res.status(201).json(created);
    }

    const nextToken = fallbackQueue.length > 0 ? fallbackQueue[fallbackQueue.length - 1].tokenNumber + 1 : 101;
    fallbackQueue.push({
      _id: Date.now().toString() + nextToken,
      patientName: req.body.patientName,
      doctor: req.body.doctor,
      tokenNumber: nextToken,
      status: 'Waiting',
      startedAt: null
    });
    const updated = syncFallbackQueue();
    res.status(201).json(updated[updated.length - 1]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/queue', async (req, res) => {
  try {
    if (mongoose.connection.readyState === 1) {
      const updated = await syncAndRecalculateMongo();
      return res.status(200).json(updated);
    }
    res.status(200).json(syncFallbackQueue());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/appointments/:id/complete', async (req, res) => {
  try {
    if (mongoose.connection.readyState === 1) {
      await Appointment.findByIdAndUpdate(req.params.id, { status: 'Completed' });
      const updated = await syncAndRecalculateMongo();
      return res.status(200).json(updated);
    }
    fallbackQueue = fallbackQueue.map(p => (p._id === req.params.id ? { ...p, status: 'Completed' } : p));
    res.status(200).json(syncFallbackQueue());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Optional: Clear old demo tokens before starting presentation
app.delete('/api/queue/reset', async (req, res) => {
  try {
    if (mongoose.connection.readyState === 1) {
      await Appointment.deleteMany({});
    }
    fallbackQueue = [];
    res.status(200).json({ message: 'Queue reset to #101' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.listen(5000, () => console.log('MediQueue Backend running on port 5000'));