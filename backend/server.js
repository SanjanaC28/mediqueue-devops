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
  pausedRemainingSecs: { type: Number, default: null },
  createdAt: { type: Date, default: Date.now }
}));

const Settings = mongoose.model('Settings', new mongoose.Schema({
  key: { type: String, unique: true },
  slotDurationSecs: { type: Number, default: 30 },
  isStopped: { type: Boolean, default: false }
}));

let fallbackQueue = [];
let fallbackSettings = { slotDurationSecs: 30, isStopped: false };

async function getClinicSettings() {
  if (mongoose.connection.readyState === 1) {
    let cfg = await Settings.findOne({ key: 'clinic' });
    if (!cfg) {
      cfg = await Settings.create({ key: 'clinic', slotDurationSecs: 30, isStopped: false });
    }
    return cfg;
  }
  return fallbackSettings;
}

async function syncAndRecalculateMongo() {
  const cfg = await getClinicSettings();
  const slotSecs = cfg.slotDurationSecs || 30;
  const slotMs = slotSecs * 1000;

  let list = await Appointment.find().sort({ tokenNumber: 1 });
  const now = Date.now();

  // Only auto-complete when doctor has NOT stopped/paused consultations
  if (!cfg.isStopped) {
    for (let doc of list) {
      if (
        doc.status === 'In Consultation' &&
        doc.startedAt &&
        now - new Date(doc.startedAt).getTime() >= slotMs
      ) {
        doc.status = 'Completed';
        doc.pausedRemainingSecs = null;
        await doc.save();
      }
    }
  }

  list = await Appointment.find().sort({ tokenNumber: 1 });
  let activeIndex = 0;
  const queue = [];

  for (let doc of list) {
    const obj = doc.toObject();
    if (doc.status === 'Completed') {
      obj.estimatedWaitSecs = 0;
      queue.push(obj);
      continue;
    }

    if (activeIndex === 0) {
      if (doc.status !== 'In Consultation' || (!doc.startedAt && !cfg.isStopped)) {
        doc.status = 'In Consultation';
        if (!cfg.isStopped) {
          doc.startedAt = new Date();
        }
        await doc.save();
      }
      obj.status = 'In Consultation';
      obj.startedAt = doc.startedAt;
      obj.pausedRemainingSecs = doc.pausedRemainingSecs;
      obj.estimatedWaitSecs = 0;
    } else if (activeIndex === 1) {
      if (doc.status !== 'Next Up') {
        doc.status = 'Next Up';
        await doc.save();
      }
      obj.status = 'Next Up';
      obj.estimatedWaitSecs = slotSecs;
    } else {
      if (doc.status !== 'Waiting') {
        doc.status = 'Waiting';
        await doc.save();
      }
      obj.status = 'Waiting';
      obj.estimatedWaitSecs = activeIndex * slotSecs;
    }
    activeIndex++;
    queue.push(obj);
  }

  return {
    settings: {
      slotDurationSecs: slotSecs,
      isStopped: cfg.isStopped
    },
    queue
  };
}

function syncFallbackState() {
  const slotSecs = fallbackSettings.slotDurationSecs || 30;
  const slotMs = slotSecs * 1000;
  const now = Date.now();

  if (!fallbackSettings.isStopped) {
    fallbackQueue = fallbackQueue.map(p => {
      if (
        p.status === 'In Consultation' &&
        p.startedAt &&
        now - new Date(p.startedAt).getTime() >= slotMs
      ) {
        return { ...p, status: 'Completed', pausedRemainingSecs: null };
      }
      return p;
    });
  }

  let activeIndex = 0;
  fallbackQueue = fallbackQueue.map(p => {
    if (p.status === 'Completed') return { ...p, estimatedWaitSecs: 0 };
    if (activeIndex === 0) {
      const updated = {
        ...p,
        status: 'In Consultation',
        startedAt: fallbackSettings.isStopped ? p.startedAt : (p.startedAt || new Date()),
        estimatedWaitSecs: 0
      };
      activeIndex++;
      return updated;
    }
    if (activeIndex === 1) {
      activeIndex++;
      return { ...p, status: 'Next Up', estimatedWaitSecs: slotSecs };
    }
    const wait = activeIndex * slotSecs;
    activeIndex++;
    return { ...p, status: 'Waiting', estimatedWaitSecs: wait };
  });

  return {
    settings: { ...fallbackSettings },
    queue: fallbackQueue
  };
}

app.post('/api/appointments', async (req, res) => {
  try {
    if (mongoose.connection.readyState === 1) {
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
      const state = await syncAndRecalculateMongo();
      const created = state.queue.find(u => u._id.toString() === saved._id.toString()) || saved;
      return res.status(201).json(created);
    }

    const nextToken = fallbackQueue.length > 0 ? fallbackQueue[fallbackQueue.length - 1].tokenNumber + 1 : 101;
    fallbackQueue.push({
      _id: Date.now().toString() + nextToken,
      patientName: req.body.patientName,
      doctor: req.body.doctor,
      tokenNumber: nextToken,
      status: 'Waiting',
      startedAt: null,
      pausedRemainingSecs: null
    });
    const state = syncFallbackState();
    res.status(201).json(state.queue[state.queue.length - 1]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/queue', async (req, res) => {
  try {
    if (mongoose.connection.readyState === 1) {
      const state = await syncAndRecalculateMongo();
      return res.status(200).json(state);
    }
    res.status(200).json(syncFallbackState());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/appointments/:id/complete', async (req, res) => {
  try {
    if (mongoose.connection.readyState === 1) {
      await Appointment.findByIdAndUpdate(req.params.id, {
        status: 'Completed',
        pausedRemainingSecs: null
      });
      const state = await syncAndRecalculateMongo();
      return res.status(200).json(state);
    }
    fallbackQueue = fallbackQueue.map(p =>
      p._id === req.params.id ? { ...p, status: 'Completed', pausedRemainingSecs: null } : p
    );
    res.status(200).json(syncFallbackState());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Doctor Control: Stop/Pause or Resume Consultation
app.put('/api/doctor/toggle-stop', async (req, res) => {
  try {
    if (mongoose.connection.readyState === 1) {
      const cfg = await getClinicSettings();
      const active = await Appointment.findOne({ status: 'In Consultation' }).sort({ tokenNumber: 1 });

      if (!cfg.isStopped) {
        // Stopping consultation: freeze remaining seconds
        cfg.isStopped = true;
        await cfg.save();
        if (active && active.startedAt) {
          const elapsed = Math.floor((Date.now() - new Date(active.startedAt).getTime()) / 1000);
          active.pausedRemainingSecs = Math.max(1, cfg.slotDurationSecs - elapsed);
          await active.save();
        }
      } else {
        // Resuming consultation: shift startedAt so countdown continues smoothly
        cfg.isStopped = false;
        await cfg.save();
        if (active) {
          const rem = active.pausedRemainingSecs != null ? active.pausedRemainingSecs : cfg.slotDurationSecs;
          const alreadyElapsedMs = (cfg.slotDurationSecs - rem) * 1000;
          active.startedAt = new Date(Date.now() - alreadyElapsedMs);
          active.pausedRemainingSecs = null;
          await active.save();
        }
      }
      const state = await syncAndRecalculateMongo();
      return res.status(200).json(state);
    }

    fallbackSettings.isStopped = !fallbackSettings.isStopped;
    res.status(200).json(syncFallbackState());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Doctor Control: Change Consultation Slot Duration (in seconds)
app.put('/api/doctor/duration', async (req, res) => {
  try {
    const newSecs = Math.max(5, Math.min(3600, parseInt(req.body.slotDurationSecs, 10) || 30));

    if (mongoose.connection.readyState === 1) {
      const cfg = await getClinicSettings();
      cfg.slotDurationSecs = newSecs;
      await cfg.save();

      // Reset current active patient's timer to the new duration
      const active = await Appointment.findOne({ status: 'In Consultation' }).sort({ tokenNumber: 1 });
      if (active) {
        if (cfg.isStopped) {
          active.pausedRemainingSecs = newSecs;
        } else {
          active.startedAt = new Date();
          active.pausedRemainingSecs = null;
        }
        await active.save();
      }
      const state = await syncAndRecalculateMongo();
      return res.status(200).json(state);
    }

    fallbackSettings.slotDurationSecs = newSecs;
    res.status(200).json(syncFallbackState());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/queue/reset', async (req, res) => {
  try {
    if (mongoose.connection.readyState === 1) {
      await Appointment.deleteMany({});
      const cfg = await getClinicSettings();
      cfg.isStopped = false;
      await cfg.save();
    }
    fallbackQueue = [];
    fallbackSettings.isStopped = false;
    res.status(200).json({ message: 'Queue reset to #101' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.listen(5000, () => console.log('MediQueue Backend running on port 5000'));