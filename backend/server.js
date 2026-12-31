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
  status: { type: String, default: 'Waiting' }
}));

let tokenCounter = 100;

app.post('/api/appointments', async (req, res) => {
  try {
    tokenCounter += 1;
    const item = {
      patientName: req.body.patientName,
      doctor: req.body.doctor,
      tokenNumber: tokenCounter,
      status: 'Waiting'
    };
    if (mongoose.connection.readyState === 1) {
      const saved = await Appointment.create(item);
      return res.status(201).json(saved);
    }
    res.status(201).json({ _id: Date.now().toString(), ...item });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/queue', async (req, res) => {
  try {
    const list = mongoose.connection.readyState === 1
      ? await Appointment.find()
      : [{ patientName: 'Demo Patient', doctor: 'Dr. Rao', tokenNumber: 101, status: 'Waiting' }];
    res.status(200).json(list);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.listen(5000, () => console.log('MediQueue Backend running on port 5000'));