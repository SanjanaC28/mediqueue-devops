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
  tokenNumber: Number,
  status: { type: String, default: 'Waiting' },
  startedAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now }
}));

let tokenCounter = 100;
let fallbackQueue = [];

function recalculateQueue(list) {
  let activeIndex = 0;
  return list.map(item => {
    const doc = item.toObject ? item.toObject() : { ...item };
    if (doc.status === 'Completed') {
      doc.estimatedWaitMins = 0;
      return doc;
    }
    if (activeIndex === 0) {
      doc.status = 'In Consultation';
      doc.startedAt = doc.startedAt || new Date();
      doc.estimatedWaitMins = 0;
    } else if (activeIndex === 1) {
      doc.status = 'Next Up';
      doc.estimatedWaitMins = 10;
    } else {
      doc.status = 'Waiting';
      doc.estimatedWaitMins = activeIndex * 10;
    }
    activeIndex++;
    return doc;
  });
}

app.post('/api/appointments', async (req, res) => {
  try {
    tokenCounter += 1;
    const item = {
      patientName: req.body.patientName,
      doctor: req.body.doctor,
      tokenNumber: tokenCounter,
      status: 'Waiting',
      startedAt: null
    };

    if (mongoose.connection.readyState === 1) {
      const existingActive = await Appointment.countDocuments({ status: { $ne: 'Completed' } });
      if (existingActive === 0) {
        item.status = 'In Consultation';
        item.startedAt = new Date();
      } else if (existingActive === 1) {
        item.status = 'Next Up';
      }
      const saved = await Appointment.create(item);
      const formatted = saved.toObject();
      formatted.estimatedWaitMins = existingActive * 10;
      return res.status(201).json(formatted);
    }

    const activeCount = fallbackQueue.filter(p => p.status !== 'Completed').length;
    const record = {
      _id: Date.now().toString() + tokenCounter,
      ...item,
      status: activeCount === 0 ? 'In Consultation' : activeCount === 1 ? 'Next Up' : 'Waiting',
      startedAt: activeCount === 0 ? new Date() : null,
      estimatedWaitMins: activeCount * 10
    };
    fallbackQueue.push(record);
    res.status(201).json(record);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/queue', async (req, res) => {
  try {
    if (mongoose.connection.readyState === 1) {
      const list = await Appointment.find().sort({ tokenNumber: 1 });
      return res.status(200).json(recalculateQueue(list));
    }
    res.status(200).json(recalculateQueue(fallbackQueue));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/appointments/:id/complete', async (req, res) => {
  try {
    if (mongoose.connection.readyState === 1) {
      await Appointment.findByIdAndUpdate(req.params.id, { status: 'Completed' });
      const active = await Appointment.find({ status: { $ne: 'Completed' } }).sort({ tokenNumber: 1 });
      if (active.length > 0) {
        active[0].status = 'In Consultation';
        active[0].startedAt = new Date();
        await active[0].save();
      }
      if (active.length > 1) {
        active[1].status = 'Next Up';
        await active[1].save();
      }
      const updatedList = await Appointment.find().sort({ tokenNumber: 1 });
      return res.status(200).json(recalculateQueue(updatedList));
    }

    fallbackQueue = fallbackQueue.map(p =>
      p._id === req.params.id ? { ...p, status: 'Completed' } : p
    );
    fallbackQueue = recalculateQueue(fallbackQueue);
    res.status(200).json(fallbackQueue);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.listen(5000, () => console.log('MediQueue Backend running on port 5000'));